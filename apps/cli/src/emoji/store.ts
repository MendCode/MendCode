import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { decodeStored, emojiKind, encodeEmoji, MAX_EMOJI_BYTES, normalizeEmoji } from "./image"
import { checkUrl, fetchBytes, IMAGE_TYPES, ZIP_TYPES } from "../../../../packages/tools/src/emoji-fetch"
import { MAX_ZIP_ENTRIES, readZip, writeZip, type ZipEntry } from "./zip"

/** Discord's rule for an emoji name. */
export const NAME_RULE = /^[a-z0-9_]{2,32}$/
export const PACK_RULE = /^[a-z0-9_-]{2,32}$/
/** A downloaded pack zip is read up to this many bytes. */
export const MAX_PACK_BYTES = 16 * 1024 * 1024
const PICTURE_EXT = /\.(png|jpe?g|gif|webp|anim)$/i

export type CustomEmoji = { name: string; ext: "png" | "anim"; animated: boolean; bytes: number; pack?: string }
export type PackInfo = { name: string; emojis: string[] }

/** Where the custom emoji of a data directory live: `<data dir>/emojis/<name>.png|anim` and `packs/<pack>.json`. */
export const emojiRoot = (dataDir: string) => path.join(dataDir, "emojis")
const packFile = (dataDir: string, pack: string) => path.join(emojiRoot(dataDir), "packs", `${pack}.json`)

function readPack(dataDir: string, pack: string): PackInfo | undefined {
  if (!PACK_RULE.test(pack)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(packFile(dataDir, pack), "utf8")) as { emojis?: unknown }
    return { name: pack, emojis: Array.isArray(parsed.emojis) ? parsed.emojis.filter((name): name is string => typeof name === "string" && NAME_RULE.test(name)) : [] }
  } catch { return undefined }
}

/** The emoji and packs stored, by name. Reads file names and sizes only. */
export function listEmojis(dataDir: string): { emojis: CustomEmoji[]; packs: PackInfo[] } {
  const root = emojiRoot(dataDir)
  if (!existsSync(root)) return { emojis: [], packs: [] }
  const packs = existsSync(path.join(root, "packs")) ? readdirSync(path.join(root, "packs")).filter((file) => file.endsWith(".json")).flatMap((file) => readPack(dataDir, file.slice(0, -5)) ?? []).sort((a, b) => a.name.localeCompare(b.name)) : []
  const packOf = new Map(packs.flatMap((pack) => pack.emojis.map((name) => [name, pack.name] as const)))
  const emojis = readdirSync(root).flatMap((file): CustomEmoji[] => {
    const match = /^([a-z0-9_]{2,32})\.(png|anim)$/.exec(file)
    if (!match) return []
    const pack = packOf.get(match[1]!)
    return [{ name: match[1]!, ext: match[2] as "png" | "anim", animated: match[2] === "anim", bytes: statSync(path.join(root, file)).size, ...(pack ? { pack } : {}) }]
  }).sort((a, b) => a.name.localeCompare(b.name))
  return { emojis, packs }
}

/** The names a built-in `:name:` already uses; loaded from the shortcode table only when a name is added. */
async function builtinNames(): Promise<ReadonlySet<string>> {
  const { loadEmojiTable } = await import("../view/emoji-shortcodes")
  return new Set((await loadEmojiTable()).names)
}

/** Why `name` cannot be a new emoji name, or nothing when it can. */
export async function nameProblem(dataDir: string, name: string, builtin?: ReadonlySet<string>): Promise<string | undefined> {
  if (!NAME_RULE.test(name)) return `"${name}" is not a valid name: use 2 to 32 characters from a-z, 0-9 and _`
  if ((builtin ?? await builtinNames()).has(name)) return `:${name}: is already a built-in emoji`
  if (listEmojis(dataDir).emojis.some((emoji) => emoji.name === name)) return `:${name}: is already a custom emoji (remove it first)`
  return undefined
}

function writeNew(file: string, bytes: Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, bytes)
  renameSync(temp, file)
}

/** Normalizes `bytes` and stores them as `name`; refuses a bad or taken name. Returns the stored emoji. */
export async function addEmojiBytes(input: { dataDir: string; name: string; bytes: Uint8Array; builtin?: ReadonlySet<string> }): Promise<CustomEmoji> {
  const problem = await nameProblem(input.dataDir, input.name, input.builtin)
  if (problem) throw new RangeError(`[EMOJI]: ${problem}`)
  const stored = encodeEmoji(await normalizeEmoji(input.bytes))
  writeNew(path.join(emojiRoot(input.dataDir), `${input.name}.${stored.ext}`), stored.bytes)
  return { name: input.name, ext: stored.ext, animated: stored.ext === "anim", bytes: stored.bytes.length }
}

/** A local file's bytes, refused before reading when it is a folder or over the limit. */
function readFileLimited(file: string, limit: number): Uint8Array {
  const info = statSync(file)
  if (!info.isFile()) throw new TypeError(`[EMOJI]: ${file} is not a file`)
  if (info.size > limit) throw new RangeError(`[EMOJI]: ${path.basename(file)} is ${Math.ceil(info.size / 1024)} KB, the limit is ${Math.floor(limit / 1024)} KB`)
  return readFileSync(file)
}

/** Adds an emoji from a local picture or an https URL. */
export async function addEmoji(input: { dataDir: string; name: string; source: string; fetcher?: Parameters<typeof fetchBytes>[0]["fetcher"] }): Promise<CustomEmoji> {
  const builtin = await builtinNames()
  const problem = await nameProblem(input.dataDir, input.name, builtin)
  if (problem) throw new RangeError(`[EMOJI]: ${problem}`)
  const bytes = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.source)
    ? await fetchBytes({ url: checkUrl(input.source).href, maxBytes: MAX_EMOJI_BYTES, types: IMAGE_TYPES, ...(input.fetcher ? { fetcher: input.fetcher } : {}) })
    : readFileLimited(path.resolve(input.source), MAX_EMOJI_BYTES)
  if (!emojiKind(bytes)) throw new TypeError("[EMOJI]: not a PNG, JPEG, GIF or WebP picture")
  return addEmojiBytes({ dataDir: input.dataDir, name: input.name, bytes, builtin })
}

function dropFromPacks(dataDir: string, name: string) {
  for (const pack of listEmojis(dataDir).packs) {
    if (!pack.emojis.includes(name)) continue
    writeNew(packFile(dataDir, pack.name), Buffer.from(JSON.stringify({ name: pack.name, emojis: pack.emojis.filter((entry) => entry !== name) })))
  }
}

/** Removes one custom emoji (and its place in a pack). False when there is none of that name. */
export function removeEmoji(dataDir: string, name: string): boolean {
  const found = listEmojis(dataDir).emojis.find((emoji) => emoji.name === name)
  if (!found) return false
  rmSync(path.join(emojiRoot(dataDir), `${name}.${found.ext}`), { force: true })
  dropFromPacks(dataDir, name)
  return true
}

const stem = (file: string) => path.basename(file).replace(PICTURE_EXT, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32)

/** The files of a pack source: a folder (one level of subfolders), a zip on disk, or an https URL of a zip. */
async function packEntries(source: string, fetcher?: Parameters<typeof fetchBytes>[0]["fetcher"]): Promise<{ entries: ZipEntry[]; label: string }> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    const url = checkUrl(source)
    const bytes = await fetchBytes({ url: url.href, maxBytes: MAX_PACK_BYTES, types: ZIP_TYPES, ...(fetcher ? { fetcher } : {}) })
    if (String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0) !== "PK") throw new TypeError("[EMOJI]: the download is not a zip file")
    return { entries: readZip(bytes), label: path.basename(url.pathname) }
  }
  const absolute = path.resolve(source)
  const info = statSync(absolute)
  if (info.isDirectory()) {
    const entries: ZipEntry[] = []
    const walk = (dir: string, depth: number) => {
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name)
        if (item.isDirectory() && depth < 1) walk(file, depth + 1)
        else if (item.isFile() && (PICTURE_EXT.test(item.name) || item.name === "pack.json")) {
          if (entries.length >= MAX_ZIP_ENTRIES) throw new RangeError(`[EMOJI]: the folder holds more than ${MAX_ZIP_ENTRIES} files`)
          entries.push({ name: path.relative(absolute, file).split(path.sep).join("/"), data: readFileLimited(file, MAX_EMOJI_BYTES) })
        }
      }
    }
    walk(absolute, 0)
    return { entries, label: path.basename(absolute) }
  }
  return { entries: readZip(readFileLimited(absolute, MAX_PACK_BYTES)), label: path.basename(absolute) }
}

export type PackImport = { pack: string; added: string[]; skipped: Array<{ name: string; reason: string }> }

/**
 * Imports a pack. With a `pack.json` (`{ "name": "...", "emojis": [{ "name": "...", "file": "..." }] }`) the manifest names the emoji;
 * without one every picture's file name is its emoji name. A name that is taken or invalid is skipped and reported, never overwritten.
 */
export async function importPack(input: { dataDir: string; source: string; name?: string; fetcher?: Parameters<typeof fetchBytes>[0]["fetcher"] }): Promise<PackImport> {
  const { entries, label } = await packEntries(input.source, input.fetcher)
  const byPath = new Map(entries.map((entry) => [entry.name, entry]))
  const byBase = new Map(entries.map((entry) => [path.posix.basename(entry.name), entry]))
  const manifestEntry = byBase.get("pack.json")
  let manifest: { name?: string; emojis?: Array<{ name: string; file: string }> } = {}
  if (manifestEntry) {
    try { manifest = JSON.parse(Buffer.from(manifestEntry.data).toString("utf8")) } catch { throw new SyntaxError("[EMOJI]: pack.json is not valid JSON") }
  }
  const pack = (input.name ?? manifest.name ?? stem(label).replace(/_/g, "-")).toLowerCase()
  if (!PACK_RULE.test(pack)) throw new RangeError(`[EMOJI]: "${pack}" is not a valid pack name: use 2 to 32 characters from a-z, 0-9, - and _`)
  if (existsSync(packFile(input.dataDir, pack))) throw new RangeError(`[EMOJI]: the pack "${pack}" already exists (remove it first)`)
  const wanted = manifest.emojis?.length
    ? manifest.emojis.map((item) => ({ name: String(item.name), entry: byPath.get(String(item.file)) ?? byBase.get(path.posix.basename(String(item.file))) }))
    : entries.filter((entry) => PICTURE_EXT.test(entry.name)).map((entry) => ({ name: stem(entry.name), entry }))
  if (wanted.length > MAX_ZIP_ENTRIES) throw new RangeError(`[EMOJI]: a pack holds at most ${MAX_ZIP_ENTRIES} emoji`)
  const builtin = await builtinNames()
  const added: string[] = []
  const skipped: PackImport["skipped"] = []
  for (const { name, entry } of wanted) {
    if (!entry) { skipped.push({ name, reason: "the file is not in the pack" }); continue }
    try {
      await addEmojiBytes({ dataDir: input.dataDir, name, bytes: entry.data, builtin })
      added.push(name)
    } catch (error) {
      skipped.push({ name, reason: (error instanceof Error ? error.message : String(error)).replace(/^\[EMOJI\]: /, "") })
    }
  }
  if (added.length) writeNew(packFile(input.dataDir, pack), Buffer.from(JSON.stringify({ name: pack, emojis: added })))
  return { pack, added, skipped }
}

/** Writes the pack as a zip (`pack.json` and one picture per emoji) at `out`; never replaces a file. */
export function exportPack(input: { dataDir: string; pack: string; out: string }): { out: string; count: number } {
  const pack = readPack(input.dataDir, input.pack)
  if (!pack) throw new RangeError(`[EMOJI]: there is no pack called "${input.pack}"`)
  const out = path.resolve(input.out)
  if (existsSync(out)) throw new RangeError(`[EMOJI]: ${out} already exists`)
  const present = listEmojis(input.dataDir).emojis.filter((emoji) => pack.emojis.includes(emoji.name))
  const files = present.map((emoji): ZipEntry => ({ name: `${emoji.name}.${emoji.ext}`, data: readFileSync(path.join(emojiRoot(input.dataDir), `${emoji.name}.${emoji.ext}`)) }))
  const manifest = { name: pack.name, emojis: present.map((emoji) => ({ name: emoji.name, file: `${emoji.name}.${emoji.ext}` })) }
  writeNew(out, writeZip([{ name: "pack.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) }, ...files]))
  return { out, count: present.length }
}

/** Removes a pack and every emoji it brought. Returns the removed emoji names. */
export function removePack(dataDir: string, pack: string): string[] {
  const info = readPack(dataDir, pack)
  if (!info) throw new RangeError(`[EMOJI]: there is no pack called "${pack}"`)
  const removed = info.emojis.filter((name) => removeEmoji(dataDir, name))
  rmSync(packFile(dataDir, pack), { force: true })
  return removed
}

/** The stored emoji `name` as frames (for drawing); reads and decodes the one file. */
export function loadEmoji(dataDir: string, name: string) {
  const found = listEmojis(dataDir).emojis.find((emoji) => emoji.name === name)
  if (!found) return undefined
  return decodeStored(readFileSync(path.join(emojiRoot(dataDir), `${name}.${found.ext}`)))
}
