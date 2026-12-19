import { readdirSync } from "node:fs"
import { join } from "node:path"
import { graphemes } from "./editor"
import type { MentionEntry, MentionToken } from "./mentions"

/** The shortcode table: every `:name:` and the emoji it stands for, in the order the names were listed. */
export type EmojiTable = { names: readonly string[]; glyphs: ReadonlyMap<string, string> }

let table: EmojiTable | undefined
let loading: Promise<EmojiTable> | undefined

/** The table once it has been loaded, else nothing; reading it never loads it. */
export const loadedEmojiTable = (): EmojiTable | undefined => table

/** Parses the generated data (one `emoji name name…` line per emoji). */
export function parseEmojiTable(data: string): EmojiTable {
  const glyphs = new Map<string, string>()
  for (const line of data.split("\n")) {
    const [glyph, ...names] = line.split(" ")
    if (glyph) for (const name of names) glyphs.set(name, glyph)
  }
  return { names: [...glyphs.keys()], glyphs }
}

/** Loads the data on first use (about 30 KB): nothing of it is evaluated or held until someone types a `:`. */
export function loadEmojiTable(): Promise<EmojiTable> {
  return (loading ??= import("./emoji-data").then((module) => (table = parseEmojiTable(module.default))))
}

const NAME = "[a-z0-9_+-]"
/** What may stand right before the opening colon: nothing, a space, an opening bracket or quote, or another emoji. Never a letter, digit or colon, so `http://`, `C:\` and `12:30` are never shortcodes. */
const BEFORE = "(?:^|[\\s(\\[{\"'>]|\\p{Extended_Pictographic}\\uFE0F?)"
const OPEN = new RegExp(`(${BEFORE}):(${NAME}{0,31})$`, "iu")
const CLOSED = new RegExp(`(${BEFORE}):(${NAME}{1,32}):$`, "iu")

/** True when `lines[row]` at grapheme `col` sits inside an inline code span or a fenced code block. */
export function insideCode(lines: readonly string[], row: number, col: number, from = col): boolean {
  // A fence ends only at its own marker, as long as the one that opened it or longer, with nothing after it.
  let fence: string | undefined
  for (let index = 0; index < row; index++) {
    const line = lines[index] ?? ""
    const marker = /^\s*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1]
    if (!fence) fence = marker
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined
  }
  if (fence || /^\s*(```|~~~)/.test(lines[row] ?? "")) return true
  const before = graphemes(lines[row] ?? "").slice(0, Math.max(0, from)).join("")
  // A code span ends at a run of as many backticks as opened it; other runs inside it are text.
  let span: string | undefined
  for (const [run] of before.matchAll(/`+/g)) span = span === undefined ? run : span === run ? undefined : span
  return span !== undefined && col >= 0
}

/** The `:query` being typed at the cursor (`:fi`, `:thumb`), when it names something worth suggesting: two or more characters, outside code. */
export function findEmojiToken(lines: readonly string[], row: number, col: number): MentionToken | undefined {
  const chars = graphemes(lines[row] ?? "")
  const upto = chars.slice(0, Math.max(0, Math.min(col, chars.length))).join("")
  const match = OPEN.exec(upto)
  if (!match || match[2]!.length < 2) return undefined
  const start = graphemes(upto.slice(0, upto.length - match[2]!.length - 1)).length
  if (insideCode(lines, row, col, start)) return undefined
  return { start, query: match[2]!.toLowerCase(), emoji: true }
}

/** The names that start with the query first, then those that contain it, as popup entries. */
export function emojiMentions(emoji: EmojiTable, query: string, limit = 50, custom: readonly string[] = []): MentionEntry[] {
  const needle = query.toLowerCase()
  const mine = [...custom.filter((name) => name.startsWith(needle)), ...custom.filter((name) => !name.startsWith(needle) && name.includes(needle))].map((name): MentionEntry => ({ path: name, kind: "emoji", custom: true }))
  const starts: string[] = []
  const inside: string[] = []
  for (const name of emoji.names) {
    if (name.startsWith(needle)) starts.push(name)
    else if (name.includes(needle)) inside.push(name)
    if (starts.length >= limit) break
  }
  return [...mine, ...[...starts, ...inside].slice(0, limit).map((name): MentionEntry => ({ path: name, kind: "emoji", glyph: emoji.glyphs.get(name)! }))].slice(0, limit)
}

/** True when the text before the cursor ends in a complete `:name:` shaped like a shortcode (the table is not asked yet). */
export const endsInShortcode = (before: string): boolean => before.endsWith(":") && CLOSED.test(before)

/**
 * A `:name:` that was just completed at the cursor: where it starts (graphemes) and the emoji it becomes. Nothing for an unknown name,
 * code, a URL or a path.
 */
export function completedShortcode(emoji: EmojiTable, lines: readonly string[], row: number, col: number): { start: number; glyph: string } | undefined {
  const chars = graphemes(lines[row] ?? "")
  const upto = chars.slice(0, Math.max(0, Math.min(col, chars.length))).join("")
  const match = CLOSED.exec(upto)
  if (!match) return undefined
  const glyph = emoji.glyphs.get(match[2]!.toLowerCase())
  if (!glyph) return undefined
  const start = graphemes(upto.slice(0, upto.length - match[2]!.length - 2)).length
  if (insideCode(lines, row, col, start)) return undefined
  return { start, glyph }
}

/** The names of the custom emoji in a data directory (`<dir>/emojis/<name>.png|anim`); a folder listing, read when a `:` is typed. */
export function customEmojiNames(dataDir: string | undefined): string[] {
  if (!dataDir) return []
  try { return readdirSync(join(dataDir, "emojis")).flatMap((file) => /^([a-z0-9_]{2,32})\.(?:png|anim)$/.exec(file)?.[1] ?? []).sort() } catch { return [] }
}
