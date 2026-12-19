import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { PetImage } from "../pets/decode"
import type { ImagePlacement } from "../ui/image-layer"
import type { Line, Span } from "../ui/theme"
import { textWidth } from "../view/wrap"
import { decodeStored, type EmojiImage } from "./image"

const TOKEN = /:([a-z0-9_]{2,32}):/g
/** Animated emoji drawn moving at once; any beyond this show their first frame. */
export const MAX_ANIMATED_ON_SCREEN = 8
const MAX_LOADED = 128

/** `col` is where the picture is drawn; `from` and `to` are the cells its `:name:` takes in the row as it was laid out. */
type Site = { col: number; from: number; to: number; emoji: EmojiImage }
type Entry = { version: number; pictures: boolean; line: Line; sites: Site[] }

export type EmojiScene = ReturnType<typeof createEmojiScene>

/** The stored emoji `name`, decoded; undefined when its file is missing or damaged. */
function readEmoji(dataDir: string, name: string): EmojiImage | undefined {
  for (const ext of ["png", "anim"]) {
    const file = path.join(dataDir, "emojis", `${name}.${ext}`)
    if (!existsSync(file)) continue
    try { return decodeStored(readFileSync(file)) } catch { return undefined }
  }
  return undefined
}

/** Which frame of an emoji shows at `at` (ms): frames follow their own delays in a loop. */
export function frameAt(emoji: EmojiImage, at: number): number {
  if (emoji.frames.length < 2) return 0
  const total = emoji.delays.reduce((sum, delay) => sum + delay, 0)
  let left = at % total
  for (let index = 0; index < emoji.frames.length; index++) {
    left -= emoji.delays[index]!
    if (left < 0) return index
  }
  return 0
}

/**
 * Draws custom emoji. With a picture-capable terminal `:name:` becomes two blank cells and a picture placed over them; without, it stays
 * as typed in a muted color. A line with no custom emoji in it is remembered as such, so the next frame does not look at it again.
 */
export function createEmojiScene(options: { dataDir: string }) {
  const loaded = new Map<string, EmojiImage | null>()
  let loadedVersion: number | undefined
  const seen = new WeakMap<Line, Entry>()
  const emojiOf = (name: string): EmojiImage | undefined => {
    if (!loaded.has(name)) {
      if (loaded.size >= MAX_LOADED) loaded.delete(loaded.keys().next().value!)
      loaded.set(name, readEmoji(options.dataDir, name) ?? null)
    }
    return loaded.get(name) ?? undefined
  }

  function transform(line: Line, names: ReadonlySet<string>, pictures: boolean): { line: Line; sites: Site[] } | undefined {
    if (!line.some((span) => span.text.includes(":"))) return undefined
    const out: Span[] = []
    const sites: Site[] = []
    let col = 0
    /** Cells of the names the pictures replaced so far, over the two each picture takes. */
    let dropped = 0
    let changed = false
    for (const span of line) {
      let at = 0
      let hit = false
      if (span.text.includes(":")) {
        for (const match of span.text.matchAll(TOKEN)) {
          const emoji = names.has(match[1]!) ? emojiOf(match[1]!) : undefined
          if (!emoji) continue
          hit = changed = true
          const before = span.text.slice(at, match.index)
          if (before) { out.push({ ...span, text: before }); col += textWidth(before) }
          if (pictures) {
            out.push({ ...span, text: "  " })
            const from = col + dropped
            sites.push({ col, from, to: from + match[0].length, emoji })
            col += 2
            dropped += match[0].length - 2
          } else {
            out.push({ ...span, text: match[0], fg: "muted" })
            col += textWidth(match[0])
          }
          at = match.index! + match[0].length
        }
      }
      if (!hit) { out.push(span); col += textWidth(span.text); continue }
      const rest = span.text.slice(at)
      if (rest) { out.push({ ...span, text: rest }); col += textWidth(rest) }
    }
    return changed ? { line: out, sites } : undefined
  }

  const entryOf = (line: Line, input: { names: ReadonlySet<string>; version: number; pictures: boolean }): Entry => {
    // The folder changed: a picture removed and added again under its name is read again, and so is one that could not be read.
    if (loadedVersion !== input.version) { loadedVersion = input.version; loaded.clear() }
    let entry = seen.get(line)
    if (!entry || entry.version !== input.version || entry.pictures !== input.pictures) {
      const made = transform(line, input.names, input.pictures)
      entry = { version: input.version, pictures: input.pictures, line: made?.line ?? line, sites: made?.sites ?? [] }
      seen.set(line, entry)
    }
    return entry
  }

  return {
    /** The cells of `line` (as laid out) that pictures stand for, each drawn as two cells. */
    pictures: (line: Line, input: { names: ReadonlySet<string>; version: number }): ReadonlyArray<{ from: number; to: number }> => entryOf(line, { ...input, pictures: true }).sites,
    lines(input: { lines: Line[]; names: ReadonlySet<string>; version: number; pictures: boolean; at: number }): { lines: Line[]; placements: (top: number) => ImagePlacement[]; animated: boolean } {
      const found: Array<{ row: number; site: Site }> = []
      const lines = input.lines.map((line, row) => {
        const entry = entryOf(line, input)
        for (const site of entry.sites) found.push({ row, site })
        return entry.line
      })
      let animating = 0
      const placements = (top: number): ImagePlacement[] => found.map(({ row, site }, index): ImagePlacement => {
        const moves = site.emoji.frames.length > 1 && animating++ < MAX_ANIMATED_ON_SCREEN
        const frame = moves ? frameAt(site.emoji, input.at) : 0
        const image: PetImage = site.emoji.frames[frame]!
        return { slot: `emoji:${index}`, key: `emoji:${frame}:${imageKey(image)}`, image, row: top + row, col: site.col, cols: 2, rows: 1 }
      })
      const animated = found.filter(({ site }) => site.emoji.frames.length > 1).length > 0
      return { lines, placements, animated }
    },
  }
}

/** A short identity of a picture's pixels, so the layer uploads each distinct frame once. */
const keys = new WeakMap<PetImage, string>()
function imageKey(image: PetImage): string {
  let key = keys.get(image)
  if (!key) {
    key = `${image.width}x${image.height}:${Bun.hash(image.rgba).toString(36)}`
    keys.set(image, key)
  }
  return key
}
