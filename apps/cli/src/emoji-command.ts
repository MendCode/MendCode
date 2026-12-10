import path from "node:path"
import { PROGRAM_NAME } from "@mendcode/program"

/** `mendcode emoji add|rm|list|pack …`: custom `:name:` emoji kept as files in `<data dir>/emojis`. Works on files only, so it never starts or contacts a daemon. */
export const EMOJI_USAGE = [
  `usage: ${PROGRAM_NAME} emoji <command> [options]`,
  "",
  "commands:",
  "  add NAME FILE|URL         add a picture (PNG, JPEG, GIF, WebP) as :NAME:",
  "  rm NAME                   remove an emoji",
  "  list [--json]             emoji and packs you added",
  "  pack import SRC [--name P]  add a pack from a folder, a zip or a zip URL",
  "  pack export PACK FILE.zip   write a pack as a zip",
  "  pack rm PACK              remove a pack and its emoji",
  "",
  "options:",
  "  --dir D | --data-dir D    data directory",
  "",
  "NAME is 2 to 32 characters of a-z, 0-9 and _. A name that is a built-in",
  "emoji or already added is refused. Pictures are shrunk to a small square;",
  "a GIF or animated WebP keeps up to 60 frames. URLs must be https, up to",
  "1 MB (a pack zip, 16 MB). A pack folder or zip may hold a pack.json",
  '({"name": "p", "emojis": [{"name": "n", "file": "f.png"}]}); without one',
  "each file name is its emoji name.",
  "",
].join("\n")

export type EmojiCommand =
  | { help: true }
  | { error: string }
  | { action: "add"; name: string; source: string; dir?: string }
  | { action: "rm"; name: string; dir?: string }
  | { action: "list"; json: boolean; dir?: string }
  | { action: "pack-import"; source: string; pack?: string; dir?: string }
  | { action: "pack-export"; pack: string; out: string; dir?: string }
  | { action: "pack-rm"; pack: string; dir?: string }

const VALUES = new Set(["dir", "data-dir", "name"])
const ACTIONS = new Set(["add", "rm", "remove", "list", "pack"])

/** The command in `argv`, or nothing when this is not one (`emoji` may start a prompt). */
export function parseEmojiCommand(argv: string[]): EmojiCommand | undefined {
  const words: string[] = []
  let dir: string | undefined
  let pack: string | undefined
  let json = false
  let help = false
  let error: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === "--help" || token === "-h") help = true
    else if (token === "--json") json = true
    else if (token.startsWith("--")) {
      const [name, inline] = token.slice(2).split(/=(.*)/s, 2)
      if (!VALUES.has(name!)) { error ??= `unknown flag ${token}`; continue }
      const value = inline ?? argv[++index]
      if (!value || value.startsWith("--")) error ??= `--${name} needs a value`
      else if (name === "name") pack = value
      else dir = value
    } else words.push(token)
  }
  if (words[0] !== "emoji" || !ACTIONS.has(words[1] ?? "")) return help && words[0] === "emoji" ? { help: true } : undefined
  if (help) return { help: true }
  if (error) return { error }
  const where = dir ? { dir } : {}
  const [, action, a, b, c] = words
  const need = (count: number, form: string) => words.length - 2 !== count ? { error: `usage: ${PROGRAM_NAME} emoji ${form}` } : undefined
  if (action === "add") return need(2, "add NAME FILE|URL") ?? { action: "add", name: a!, source: b!, ...where }
  if (action === "rm" || action === "remove") return need(1, "rm NAME") ?? { action: "rm", name: a!, ...where }
  if (action === "list") return need(0, "list [--json]") ?? { action: "list", json, ...where }
  if (a === "import") return words.length !== 4 ? { error: `usage: ${PROGRAM_NAME} emoji pack import FOLDER|ZIP|URL [--name PACK]` } : { action: "pack-import", source: b!, ...(pack ? { pack } : {}), ...where }
  if (a === "export") return words.length !== 5 ? { error: `usage: ${PROGRAM_NAME} emoji pack export PACK FILE.zip` } : { action: "pack-export", pack: b!, out: c!, ...where }
  if (a === "rm" || a === "remove") return words.length !== 4 ? { error: `usage: ${PROGRAM_NAME} emoji pack rm PACK` } : { action: "pack-rm", pack: b!, ...where }
  return { error: `unknown pack command ${a ?? ""}. Use import, export or rm` }
}

type Io = { dataDir: string; out: { write(text: string): unknown }; err: { write(text: string): unknown } }

/** Runs the command; the exit code is the return value. */
export async function runEmojiCommand(command: EmojiCommand, io: Io): Promise<number> {
  if ("help" in command) { io.out.write(EMOJI_USAGE); return 0 }
  if ("error" in command) { io.err.write(`error: ${command.error}\n`); return 64 }
  const dataDir = path.resolve(command.dir ?? io.dataDir)
  const store = await import("./emoji/store")
  try {
    if (command.action === "add") {
      const added = await store.addEmoji({ dataDir, name: command.name, source: command.source })
      io.out.write(`added :${added.name}: (${added.animated ? "animated" : "still"}, ${added.bytes} bytes)\n`)
    } else if (command.action === "rm") {
      if (!store.removeEmoji(dataDir, command.name)) { io.err.write(`error: there is no custom emoji called ${command.name}\n`); return 1 }
      io.out.write(`removed :${command.name}:\n`)
    } else if (command.action === "list") {
      const listing = store.listEmojis(dataDir)
      if (command.json) io.out.write(`${JSON.stringify(listing)}\n`)
      else if (!listing.emojis.length) io.out.write("no custom emoji. Add one with: emoji add NAME FILE|URL\n")
      else {
        for (const emoji of listing.emojis) io.out.write(`:${emoji.name}:`.padEnd(36) + `${emoji.animated ? "animated" : "still"}${emoji.pack ? `  pack ${emoji.pack}` : ""}\n`)
        for (const pack of listing.packs) io.out.write(`pack ${pack.name}: ${pack.emojis.length} emoji\n`)
      }
    } else if (command.action === "pack-import") {
      const result = await store.importPack({ dataDir, source: command.source, ...(command.pack ? { name: command.pack } : {}) })
      io.out.write(`pack ${result.pack}: added ${result.added.length}${result.skipped.length ? `, skipped ${result.skipped.length}` : ""}\n`)
      for (const item of result.skipped) io.err.write(`skipped ${item.name}: ${item.reason}\n`)
      if (!result.added.length) return 1
    } else if (command.action === "pack-export") {
      const result = store.exportPack({ dataDir, pack: command.pack, out: command.out })
      io.out.write(`wrote ${result.out} (${result.count} emoji)\n`)
    } else {
      const removed = store.removePack(dataDir, command.pack)
      io.out.write(`removed pack ${command.pack} and ${removed.length} emoji\n`)
    }
    return 0
  } catch (error) {
    io.err.write(`error: ${(error instanceof Error ? error.message : String(error)).replace(/^\[EMOJI\]: /, "")}\n`)
    return 1
  }
}
