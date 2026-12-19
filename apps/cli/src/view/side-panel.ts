import type { AsideThread } from "@mendcode/protocol"
import type { Line, Span } from "../ui/theme"
import { fit } from "./deck"
import { markGutter } from "./line-meta"
import { onColor } from "./panel-box"
import { textWidth } from "./wrap"

/**
 * The parts of the side chat (docs/btw.md) around its exchange: the buttons of the header, the suggested first questions, what a
 * tool printed and the actions under the last answer. Pure: state in, rows and the cells that answer a click out.
 */

export type SideAction = { kind: "new" | "history" | "size" | "close" | "insert" | "copy" | "again" } | { kind: "ask"; text: string } | { kind: "fold"; message: number }
/** The cells `[from, to)` of a row that run `action`. */
export type SideRegion = { from: number; to: number; action: SideAction }
export type SideRow = { line: Line; regions: SideRegion[] }

const hits = new WeakMap<Line, readonly SideRegion[]>()
/** Keeps the click cells of an exchange row beside it, like its copy buttons (`line-meta.ts`). */
export const markActions = (row: Line, regions: readonly SideRegion[]): Line => (hits.set(row, regions), row)
export const actionsOf = (row: Line): readonly SideRegion[] | undefined => hits.get(row)

/** The first questions an empty side chat offers. */
export const SIDE_SUGGESTIONS = ["Where is it at, and what is left?", "Which files changed, and why?", "What could go wrong with this?"] as const

/** What Tab walks over under the last answer, in order. */
export const ANSWER_ACTIONS = ["insert", "copy", "again"] as const
const ANSWER_LABELS: Record<(typeof ANSWER_ACTIONS)[number], readonly [string, string]> = { insert: ["↗ to chat", "to chat"], copy: ["copy", "copy"], again: ["ask again", "ask again"] }

/** Output lines a tool shows before it is opened, and after. */
export const OUTPUT_FOLDED = 3
export const OUTPUT_OPEN = 12

/** Buttons side by side with a blank cell between them, starting at `from`. */
function buttons(list: ReadonlyArray<{ label: string; action: SideAction; on?: boolean }>, from: number): { spans: Span[]; regions: SideRegion[]; width: number } {
  const spans: Span[] = []
  const regions: SideRegion[] = []
  let col = from
  for (const [index, button] of list.entries()) {
    if (index) { spans.push({ text: " " }); col++ }
    const text = ` ${button.label} `
    spans.push(button.on ? { text, ...onColor("primary"), bold: true } : { text, fg: "text", bg: "element" })
    regions.push({ from: col, to: col + textWidth(text), action: button.action })
    col += textWidth(text)
  }
  return { spans, regions, width: col - from }
}

/** `◆ btw  luna` and, at the right edge, the buttons: new, earlier chats (with how many), size and close. */
export function sideHeader({ title, note, model, history, wide, ascii, width }: { title: string; note?: string; model?: string; history: number; wide: boolean; ascii: boolean; width: number }): SideRow & { modelShown: boolean } {
  const bar = buttons([
    { label: "+", action: { kind: "new" } },
    { label: `${ascii ? "=" : "≡"}${history ? ` ${history}` : ""}`, action: { kind: "history" } },
    { label: ascii ? (wide ? "><" : "<>") : wide ? "→←" : "↔", action: { kind: "size" } },
    { label: ascii ? "x" : "×", action: { kind: "close" } },
  ], 0)
  const name = `${ascii ? "*" : "◆"} ${title}${note ? ` · ${note}` : ""}`
  const label = model ? ` · ${model}` : ""
  const room = width - bar.width - 1
  const modelShown = !!model && textWidth(name) + textWidth(label) <= room
  const left = fit([{ text: name, fg: "primary", bold: true }, ...(modelShown ? [{ text: label, fg: "muted" as const }] : [])], Math.max(0, room + 1))
  const start = width - bar.width
  if (start < 1) return { line: fit([{ text: name, fg: "primary", bold: true }], width), regions: [], modelShown: false }
  return { line: [...left, ...bar.spans], regions: bar.regions.map((region) => ({ ...region, from: region.from + start, to: region.to + start })), modelShown }
}

/** An empty side chat: what it is, and questions to start with (`pick` is the one Enter asks). */
export function sideWelcome(pick: number, focused: boolean, inner: number): Line[] {
  const rows: Line[] = [
    fit([{ text: "Ask on the side, the work goes on", fg: "text", bold: true }], inner),
    fit([{ text: "Sees this chat, reads files, changes nothing.", fg: "muted" }], inner),
    [],
  ]
  for (const [index, text] of SIDE_SUGGESTIONS.entries()) {
    const on = focused && index === pick
    const line = fit([{ text: on ? "› " : "  ", fg: "primary" }, { text, fg: on ? "text" : "muted", bold: on }], inner)
    rows.push(markActions(on ? line.map((span) => ({ ...span, bg: "element" as const })) : line, [{ from: 0, to: inner, action: { kind: "ask", text } }]))
  }
  return rows
}

/** What a tool printed, hanging from a thin rule: its first lines, more once opened, and how many are left out. All chrome: a selection copies the talk. */
export function sideOutput({ message, index, open, inner, ascii }: { message: AsideThread["messages"][number]; index: number; open: boolean; inner: number; ascii: boolean }): Line[] {
  if (!message.output) return []
  const all = message.output.split("\n")
  const total = Math.max(message.lines ?? 0, all.length)
  const shown = all.slice(0, open ? OUTPUT_OPEN : OUTPUT_FOLDED)
  const fold: SideRegion[] = [{ from: 0, to: inner, action: { kind: "fold", message: index } }]
  const row = (text: string) => {
    const line = fit([{ text: `   ${ascii ? "|" : "│"} `, fg: "border" }, { text, fg: "muted" }], inner)
    markGutter(line, 1000)
    return markActions(line, fold)
  }
  const rows = shown.map((text) => row(text.replace(/\t/g, "  ").replace(/[\x00-\x1f\x7f-\x9f]/g, "")))
  const left = total - shown.length
  if (left > 0) rows.push(row(`${ascii ? "..." : "…"} +${left} line${left === 1 ? "" : "s"}${!open && all.length > shown.length ? " · click to open" : ""}`))
  return rows
}

/** The actions under the last answer; `pick` is the one Tab stands on. */
export function sideActions(pick: number | undefined, inner: number, ascii: boolean): Line {
  const bar = buttons(ANSWER_ACTIONS.map((kind, index) => ({ label: ANSWER_LABELS[kind][ascii ? 1 : 0], action: { kind }, on: index === pick })), 2)
  const line = fit([{ text: "  " }, ...bar.spans], inner)
  markGutter(line, 1000)
  return markActions(line, bar.regions.filter((region) => region.to <= inner))
}
