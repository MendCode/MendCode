import type { ColorName, Line, Span } from "../ui/theme"
import { glyph } from "../ui/theme"
import { clip } from "./deck"
import { shortenMiddle, textWidth, truncateEnd } from "./wrap"

/**
 * The common frame of a `balanced` or `full` tool card: a header row (a glyph per tool kind coloured by status, the label, the
 * target emphasised, muted facts, a duration at the right edge) over a body that hangs from a thin left rule. Pure: the marks
 * and the sizes in, rows out. `ascii` swaps every drawn mark for plain ASCII.
 */

export const INDENT = "   "

/** Fold marks of a card's rows (`line-meta`): 0 opens or closes the card, 1 turns to its next page. */
export const FOLD_CARD = 0
export const FOLD_PAGE = 1
/** Opens the file the card is about: the card holds only its first lines. */
export const FOLD_FILE = 2
/** The row that opens or closes an answer to another chat. Its own number: the answer's `<details>` blocks count from 0. */
export const FOLD_ANSWER = 1_000_000

export type Marks = { rail: string; ellipsis: string; dot: string; minus: string; dash: string; folded: string; /** The lead of a strip that shows more, and of one that shows less; its rule. */ more: string; less: string; rule: string; /** The marker of a failed call: it replaces the kind's glyph so the state reads without colour. */ failed: string }

const UNICODE: Marks = { rail: "│", ellipsis: "…", dot: "·", minus: "−", dash: "–", folded: "⋯", more: "▾", less: "▴", rule: "─", failed: "✗" }
const ASCII: Marks = { rail: "|", ellipsis: "...", dot: "-", minus: "-", dash: "-", folded: "...", more: "v", less: "^", rule: "-", failed: "x" }

export const marksOf = (ascii: boolean): Marks => (ascii ? ASCII : UNICODE)

/** The resolved `glyphs` mode (or MENDCODE_GLYPHS=ascii) turns every card's marks to ASCII, like the graph cards. */
export { asciiGlyphs } from "../ui/theme"

/** A glyph per tool kind, in the order a reader meets them: looking, searching, changing, running, reaching out. */
const GLYPHS: Readonly<Record<string, readonly [string, string]>> = {
  read: ["▤", "r"],
  ls: ["▦", "l"],
  glob: ["✲", "*"],
  grep: ["⌕", "?"],
  write: ["+", "+"],
  edit: ["✎", "~"],
  apply_patch: ["±", "%"],
  notebook_edit: ["✎", "~"],
  shell: ["$", "$"],
  shell_output: ["$", "$"],
  shell_kill: ["$", "$"],
  shell_session: ["$", "$"],
  shell_monitor: ["$", "$"],
  webfetch: ["⌁", "^"],
  web_search: ["⌁", "^"],
  websearch: ["⌁", "^"],
  task: ["◔", "@"],
  todo: ["✓", "v"],
  question: ["?", "?"],
  skill: ["◇", "o"],
  browser: ["◎", "o"],
  image_generation: ["◧", "i"],
  image_gen: ["◧", "i"],
  tool_define: ["◧", "i"],
  // A bot learning: a note kept, a skill saved, work scheduled.
  bot_note: ["✦", "*"],
  bot_skill: ["✧", "+"],
  bot_schedule: ["◴", "@"],
}

/** `glyphs` is a tool design's own per-kind glyphs (tool-design.ts): they win over the built-in ones. */
export function glyphOf({ name, ascii, glyphs }: { name: string; ascii: boolean; glyphs?: Readonly<Record<string, readonly [string, string]>> }): string {
  const own = glyphs?.[name]
  if (own) return own[ascii ? 1 : 0]
  const found = GLYPHS[name]
  if (found) return found[ascii ? 1 : 0]
  if (name.startsWith("mcp__")) return ascii ? "#" : "⊙"
  if (name.startsWith("graph_") || name.startsWith("code_")) return ascii ? "g" : "◈"
  return ascii ? "o" : glyph("tool")
}

export type StatusTone = "running" | "ok" | "failed" | "cancelled" | "awaiting"

/** The colour of a card's glyph and rule: the status says what happened, nothing else on the row is coloured to say it. */
export function toneOf(status: StatusTone): { glyph: ColorName; rule: ColorName; dim: boolean } {
  switch (status) {
    case "running":
      return { glyph: "primary", rule: "primary", dim: false }
    case "awaiting":
      return { glyph: "warning", rule: "warning", dim: false }
    case "failed":
      return { glyph: "error", rule: "error", dim: false }
    case "cancelled":
      return { glyph: "muted", rule: "border", dim: true }
    case "ok":
      return { glyph: "success", rule: "border", dim: true }
  }
}

/** A run of facts (`126 lines`, `exit 1`, a group such as `+3 −1`) as muted spans separated by two spaces. */
export const factSpans = (facts: ReadonlyArray<string | Span | Span[]>): Span[] =>
  facts.flatMap((fact, at): Span[] => [...(at ? [{ text: "  " }] : []), ...(typeof fact === "string" ? [{ text: fact, fg: "muted" as const }] : Array.isArray(fact) ? fact : [fact])])

export type HeaderInput = {
  glyph: Span
  /** The tool's name as a reader says it (`Read`); shell cards have none. */
  label?: string
  target?: string
  /** How the target is drawn: a path or pattern is plain emphasis, a shell command is the primary tone. */
  targetTone?: ColorName
  /** Muted facts after the target; dropped from the end when the row is too narrow. */
  facts?: Span[]
  /** Right-aligned at the card's edge (a duration). */
  right?: string
  width: number
  /** Cut the target in its middle (`bun test …/a.test.ts`) instead of letting it take more than one row. */
  middle?: boolean
  strike?: boolean
  /** The target is plain weight rather than bold (a call kept to one row reads behind the assistant's text). */
  plain?: boolean
  /** The label's colour (the tool design's); undefined is `muted`. */
  labelTone?: ColorName
  /** `Edit(src/a.ts)` instead of `Edit src/a.ts` (a tool design's `header.call: parens`). */
  parens?: boolean
}

/** Smallest slice of the row the target keeps before the facts start to give way. */
const MIN_TARGET = 12

/**
 * `   ▤ Read README.md  126 lines                              2.4s`. One row: the target is cut in its middle when the
 * row is short, and the facts are dropped from the end before the target goes below MIN_TARGET cells.
 */
export function headerRow(input: HeaderInput): Line {
  const { width } = input
  const edge = width - 1
  const right = input.right ? `${input.right}` : ""
  const rightWidth = right ? textWidth(right) + 2 : 0
  const target = input.target ?? ""
  const start = INDENT.length + textWidth(input.glyph.text) + 1
  const parens = input.parens === true && !!input.label && !!target
  // A label is a tool's name and keeps its room before the target; an engine's whole title can land there too, and then it ends in `…` like a target.
  const labelRoom = Math.max(1, edge - start - rightWidth - (target ? 2 : 0))
  const label = input.label ? truncateEnd(input.label, labelRoom) : ""
  const strike = input.strike ? { strike: true } : {}
  const lead: Span[] = [{ text: INDENT }, input.glyph, { text: " " }, ...(label ? [{ text: label, fg: input.labelTone ?? ("muted" as const), ...strike }] : [])]
  let used = lead.reduce((sum, span) => sum + textWidth(span.text), 0)
  let facts = input.facts ?? []
  // `Edit(target)` takes its brackets where `Edit target` takes a space.
  const space = input.label && target ? (parens ? 2 : 1) : 0
  const room = (extra: number) => edge - used - space - rightWidth - extra
  const factsWidth = (list: Span[]) => (list.length ? 2 + list.reduce((sum, span) => sum + textWidth(span.text), 0) : 0)
  // Drop facts from the end until the target keeps its minimum.
  while (facts.length && room(factsWidth(facts)) < Math.min(MIN_TARGET, textWidth(target))) facts = facts.slice(0, -1)
  const targetRoom = Math.max(1, room(factsWidth(facts)))
  const shown = input.middle ? shortenMiddle(target, targetRoom) : truncateEnd(target, targetRoom)
  const row: Line = [...lead]
  const targetSpan = (text: string): Span => ({ text, fg: input.targetTone ?? "text", ...(input.plain ? {} : { bold: true }), ...strike })
  if (shown && parens) row.push({ text: "(", fg: input.labelTone ?? "muted", ...strike }, targetSpan(shown), { text: ")", fg: input.labelTone ?? "muted", ...strike })
  else if (shown) row.push(targetSpan(`${space ? " " : ""}${shown}`))
  if (facts.length) row.push({ text: "  " }, ...facts)
  used = row.reduce((sum, span) => sum + textWidth(span.text), 0)
  if (right && edge - used - rightWidth >= 0) row.push({ text: " ".repeat(edge - used - textWidth(right)) }, { text: right, fg: "muted" })
  return row
}

/**
 * The leading cells of a body row: the card's indent, the rule in the card's colour, then the cell between the rule and the body
 * (its own span, so a tinted diff row can start its tint right after the rule). `glyph` is a tool design's rule; the default is the
 * thin rule of `marks`.
 */
export const railPrefix = ({ rule, marks, shown = true, glyph }: { rule: ColorName; marks: Marks; shown?: boolean; glyph?: string }): Span[] => [{ text: INDENT }, shown ? { text: glyph ?? marks.rail, fg: rule } : { text: " " }, { text: " " }]

/** Cells of a body row after the rule; the last column is left empty. */
export const bodyWidth = (width: number) => Math.max(1, width - INDENT.length - 2 - 1)

export type GridCell = { spans: Span[]; width: number }

/**
 * Cells in columns the way `ls` lays them out: column by column, each column as wide as its widest cell, as many columns as
 * fit, at most `maxRows` rows. Returns the rows and how many cells fit; the rest are the caller's `… +N`.
 */
export function gridRows({ cells, width, maxRows, gap = 2 }: { cells: readonly GridCell[]; width: number; maxRows: number; gap?: number }): { rows: Line[]; shown: number } {
  const count = cells.length
  if (!count) return { rows: [], shown: 0 }
  for (let columns = Math.min(count, Math.max(1, Math.floor((width + gap) / (1 + gap)))); columns >= 1; columns--) {
    const rows = Math.min(maxRows, Math.ceil(count / columns))
    const shown = Math.min(count, rows * columns)
    const used = Math.ceil(shown / rows)
    const widths = Array.from({ length: used }, (_, column) => Math.max(...cells.slice(column * rows, Math.min(shown, column * rows + rows)).map((cell) => cell.width)))
    const total = widths.reduce((sum, w) => sum + w, 0) + gap * (used - 1)
    if (total > width && columns > 1) continue
    const lines = Array.from({ length: rows }, (_, row): Line => {
      const line: Line = []
      for (let column = 0; column < used; column++) {
        const cell = cells[column * rows + row]
        if (!cell || column * rows + row >= shown) break
        const last = column === used - 1 || column * rows + rows + row >= shown
        line.push(...cell.spans, ...(last ? [] : [{ text: " ".repeat(widths[column]! - cell.width + gap) }]))
      }
      return line
    })
    return { rows: lines.map((line) => clip(line, width)), shown }
  }
  return { rows: [], shown: 0 }
}
