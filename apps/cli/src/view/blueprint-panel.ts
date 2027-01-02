import type { Blueprint } from "@mendcode/protocol"
import type { Line, Span } from "../ui/theme"
import { buttonRow, type RowButton } from "./button-row"
import { fit, spread } from "./deck"
import { relativeTime } from "./session-list"
import { truncateEnd, wrap } from "./wrap"

export type BlueprintAction = { kind: "close" } | { kind: "back" } | { kind: "plan" } | { kind: "build" } | { kind: "resume" } | { kind: "open"; index: number }
export type BlueprintHit = { row: number; from: number; to: number; action: BlueprintAction }
export type BlueprintView = {
  /** `draft`: the one open in this chat; `list`: the project's; `read`: one of the list. */
  view: "draft" | "list" | "read"
  blueprint?: Blueprint | undefined
  list?: readonly Blueprint[] | undefined
  selected: number
  scroll: number
  error?: string | undefined
  /** The daemon left a document out because it does not fit in one reply. */
  more?: boolean | undefined
}
type Draw = BlueprintView & { width: number; height: number; focused: boolean; now: number; ascii?: boolean; /** The key that gives the panel the keyboard, as shown. */ focusKey?: string | undefined }

const span = (text: string, fg: Span["fg"] = "text", bold = false): Span => ({ text, fg, ...(bold ? { bold: true } : {}) })
/** Text from a model or a file: one line, no control characters. */
const plain = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").trim()

const left = (count: number) => `${count} left to decide`
export const blueprintStatus = (blueprint: Blueprint): string =>
  blueprint.status === "building" ? "Building" : blueprint.status === "planned" ? "Planned" : blueprint.open.length ? left(blueprint.open.length) : "Ready"

/** What a document says, as rows `width` cells wide: an empty section is left out. */
export function blueprintRows(blueprint: Blueprint, width: number, ascii = false): Line[] {
  const rows: Line[] = wrap(plain(blueprint.title), width).map((text) => [span(text, "text", true)])
  if (blueprint.idea) rows.push(...wrap(plain(blueprint.idea), width).map((text): Line => [span(text, "muted")]))
  const section = (title: string, entries: ReadonlyArray<{ text: string; why?: string }>, mark: string, tone: Span["fg"], fg: Span["fg"]) => {
    if (!entries.length) return
    rows.push([], [span(title, "muted")])
    for (const entry of entries) {
      wrap(plain(entry.text), Math.max(1, width - 2)).forEach((text, index) => rows.push([span(index ? "  " : `${mark} `, tone), span(text, fg)]))
      if (entry.why) rows.push(...wrap(plain(entry.why), Math.max(1, width - 2)).map((text): Line => [span(`  ${text}`, "muted")]))
    }
  }
  section("Decided", blueprint.decided.map((text) => ({ text })), ascii ? "+" : "✓", "success", "text")
  section("Left to decide", blueprint.open.map((text) => ({ text })), ascii ? "o" : "○", "warning", "text")
  section("Dropped", blueprint.dropped.map((entry) => ({ text: entry.what, why: entry.why })), ascii ? "x" : "✕", "muted", "muted")
  return rows
}

/** The right slot while a Blueprint is open in the chat, or the project's list of them (docs/blueprints.md). Exactly `height` rows. */
export function blueprintPanel(input: Draw): { rows: Line[]; hits: BlueprintHit[]; scroll: number; maxScroll: number } {
  const { width, height, focused, ascii = false } = input
  const inner = Math.max(1, width - 2)
  const edge = span(ascii ? "| " : "│ ", focused ? "primary" : "border")
  const hits: BlueprintHit[] = []
  const close = ascii ? "x" : "✕"
  const title = input.view === "list" ? "Blueprints" : "Blueprint"
  const back = input.view === "read" ? (ascii ? "< " : "‹ ") : ""
  const unlisted = input.view === "list" && input.more && input.list?.length ? `${ascii ? " - " : " · "}more not listed` : ""
  const head = spread([span(`${back}${title}`, "text", true), ...(unlisted ? [span(unlisted, "muted")] : [])], [span(close, "muted")], inner)
  if (back) hits.push({ row: 0, from: 2, to: 2 + back.length + title.length, action: { kind: "back" } })
  // The mark is one cell; the cell beside it closes too, as a click seldom lands on one.
  hits.push({ row: 0, from: width - 2, to: width, action: { kind: "close" } })

  const blueprint = input.view === "list" ? undefined : input.blueprint
  const buttons: RowButton<BlueprintAction>[] = []
  let status = ""
  if (input.view === "draft") {
    if (!blueprint) status = "Draft"
    else if (blueprint.open.length) status = `Draft, ${left(blueprint.open.length)}`
    else buttons.push({ label: "Make a plan", action: { kind: "plan" } }, { label: "Build", action: { kind: "build" }, on: true })
  } else if (input.view === "read" && blueprint) {
    buttons.push({ label: "Keep thinking", action: { kind: "resume" } })
    if (!blueprint.open.length) buttons.push({ label: "Make a plan", action: { kind: "plan" } }, { label: "Build", action: { kind: "build" }, on: true })
  }
  const keys = input.view === "list" ? "↑↓ enter · esc" : [...(input.view === "read" ? ["k keep thinking"] : []), ...(buttons.some((button) => button.action.kind === "build") ? ["p plan", "b build"] : []), "x close", "esc"].join(" · ")
  const hint = focused ? (ascii ? keys.replace("↑↓", "up/down") : keys).replaceAll(" · ", ascii ? " - " : " · ") : buttons.length && input.focusKey ? `${input.focusKey} for the keys` : ""
  const foot: Line[] = []
  if (input.error) foot.push(...wrap(plain(input.error), inner).slice(0, 2).map((text): Line => [span(text, "error")]))
  if (buttons.length) foot.push(buttonRow(buttons, 0, ascii).spans)
  else if (status) foot.push([span(status, "muted")])
  if (hint && height >= 8) foot.push([span(truncateEnd(hint, inner), "muted")])

  const gap = height >= 12 ? 1 : 0
  const room = Math.max(0, height - 1 - gap - foot.length - (foot.length ? gap : 0))
  let body: Line[]
  let scroll = input.scroll
  if (input.view === "list") {
    const list = input.list ?? []
    body = list.map((entry, index) => {
      const chosen = focused && index === input.selected
      const right = `${blueprintStatus(entry)}  ${relativeTime(input.now, entry.updatedAt)}`
      return spread([span(truncateEnd(`${chosen ? (ascii ? "> " : "› ") : "  "}${plain(entry.title)}`, Math.max(1, inner - right.length - 2)), "text", chosen)], [span(right, "muted")], inner)
    })
    if (!list.length) body = [...wrap(input.more ? "Too long to show here: read each idea.md." : input.list ? "No Blueprints yet. Say you want to think an idea through, in any chat." : "Reading…", inner).map((text): Line => [span(text, "muted")])]
    // The selected row stays in sight.
    if (list.length) scroll = Math.min(Math.max(scroll, input.selected - room + 1), input.selected)
  } else body = blueprint ? blueprintRows(blueprint, inner, ascii) : wrap(input.more ? "Too long to show here. Its idea.md has it all." : "It fills in as you talk. Nothing is built meanwhile.", inner).map((text): Line => [span(text, "muted")])
  const maxScroll = Math.max(0, body.length - room)
  scroll = Math.max(0, Math.min(maxScroll, scroll))
  const shown = body.slice(scroll, scroll + room)
  if (input.view === "list" && input.list?.length) shown.forEach((_, index) => hits.push({ row: 1 + gap + index, from: 0, to: width, action: { kind: "open", index: scroll + index } }))
  while (shown.length < room) shown.push([])

  const all: Line[] = [head, ...(gap ? [[]] : []), ...shown, ...(foot.length && gap ? [[]] : []), ...foot]
  const lines = all.slice(0, height)
  // The buttons' row, above the hint: cut off with the rest on a very short panel, and then nothing there is clickable.
  const row = all.length - 1 - (hint && height >= 8 ? 1 : 0)
  if (buttons.length && row < lines.length) {
    for (const region of buttonRow(buttons, 2, ascii).regions) hits.push({ row, from: region.from, to: region.to, action: region.action })
  }
  while (lines.length < height) lines.push([])
  return { rows: lines.map((line) => fit([edge, ...line], width)), hits, scroll, maxScroll }
}
