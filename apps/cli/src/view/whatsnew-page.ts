import type { ColorName, Line, Span } from "../ui/theme"
import { buttonRow } from "./button-row"
import { boxPanel, clip, fit, lineWidth, spread } from "./deck"
import { closedSearch, pageSearchKey, pageSearchRow, SEARCH_HINT, searchMatches, type PageSearch } from "./page-search"
import { summaryFor } from "./picker-frame"
import { asciiGlyphs } from "./tool-frame"
import { textWidth, wrap } from "./wrap"

/**
 * `/whatsnew` (docs/whats-new.md): a short list of highlights on the left, the picked one on the right with an example and its
 * buttons, and "Everything", one more row whose right side is the whole changelog with the page standard's `/` box. Under
 * `WIDE` columns the two sides take turns. `/whatsnew all` is that changelog alone. Pure: the controller saves and runs.
 */

/** A highlight, or a suggestion of the model (no `id`). `patch` is the validated settings change behind `diff`; `done` says what it did once applied. */
export type WhatsNewPick = { text: string; id?: string; title?: string; headline?: string; example?: string[]; reason?: string; fixed?: boolean; seen?: boolean; patch?: Record<string, unknown> | undefined; diff?: string[] | undefined; command?: string | undefined; dropped?: string | undefined; done?: string | undefined }
/** `current` marks the changes of the running version: the header counts those, and they come first. */
export type WhatsNewChange = { id?: string; section: string; text: string; fresh: boolean; /** New, Fixed or Changed. */ group?: string | undefined; current?: boolean }
export type WhatsNewCost = { model: string; estimate: number; cached?: boolean | undefined; usage?: { input: number; output: number; costMicros?: number | undefined } | undefined }
/** What a click on the cells `[from, to)` of `row` is for. */
export type WhatsNewHit = { row: number; from: number; to: number; target: { row: number } | { button: number } | { change: number } | { search: true } }
export type WhatsNewState = {
  all: boolean
  version: string
  /** `loading` while the model call the user asked for runs, `error` when it failed. */
  status: "loading" | "ready" | "error"
  error: string
  picks: WhatsNewPick[]
  changes: WhatsNewChange[]
  cost?: WhatsNewCost | undefined
  /** The estimate is on screen: the next `p` asks the model. */
  personalizing?: boolean
  /** The row of the list: a pick, or `picks.length` for Everything. */
  selected: number
  /** On a narrow screen, the picked one is open over the list. */
  detail: boolean
  /** The keyboard is in the list of every change. */
  browsing: boolean
  button: number
  detailScroll: number
  /** The pick whose settings change is shown for confirmation. */
  confirm?: number | undefined
  search: PageSearch
  /** The row among the changes the search leaves, and the one shown in full (an index of `changes`). */
  at: number
  open?: number | undefined
  /** Written by the drawing: whether both sides show, and what a click lands on. */
  wide?: boolean
  hits?: WhatsNewHit[]
  /** A click on its way to `whatsNewKey`. */
  clicked?: WhatsNewHit["target"] | undefined
}

export type WhatsNewAction = { type: "none" } | { type: "close" } | { type: "personalize" } | { type: "mark-all" } | { type: "seen"; ids: string[] } | { type: "dismiss" | "read" | "apply" | "command"; pick: number }

/** From this width the list and the picked one show side by side. */
export const WIDE = 100

export function createWhatsNewState(input: { all: boolean; version?: string; changes: WhatsNewChange[]; picks?: WhatsNewPick[] }): WhatsNewState {
  return { all: input.all, version: input.version ?? "", status: "ready", error: "", picks: input.picks ?? [], changes: input.changes, selected: 0, detail: false, browsing: input.all, button: 0, detailScroll: 0, search: closedSearch(), at: 0 }
}

/** The changes the search leaves, as indexes of `changes`. */
export function whatsNewMatches(state: WhatsNewState): number[] {
  return state.changes.flatMap((change, index) => searchMatches(state.search.query, [change.text, change.section, change.group ?? ""]) ? [index] : [])
}

type Button = { label: string; kind: "confirm" | "command" | "read" | "dismiss" }
/** The buttons of a pick, the one Enter runs first. A suggestion of the model is already whole on screen: no `read more`. */
export function whatsNewButtons(pick: WhatsNewPick): Button[] {
  return [
    ...(pick.done ? [] : pick.diff?.length ? [{ label: "▸ apply it", kind: "confirm" } as const] : pick.command ? [{ label: "▸ try it now", kind: "command" } as const] : []),
    ...(pick.id ? [{ label: "read more", kind: "read" } as const] : []),
    { label: "not for me", kind: "dismiss" },
  ]
}

const UP = new Set(["\x1b[A", "\x1bOA", "\x10", "k"])
const DOWN = new Set(["\x1b[B", "\x1bOB", "\x0e", "j"])
const LEFT = new Set(["\x1b[D", "\x1bOD", "\x1b[Z"])
const RIGHT = new Set(["\x1b[C", "\x1bOC", "\t"])
const HOME = new Set(["g", "\x1b[H"])
const END = new Set(["G", "\x1b[F"])
const PAGE = 10

type Step = { state: WhatsNewState; action: WhatsNewAction }
const still = (state: WhatsNewState): Step => ({ state, action: { type: "none" } })
const seenStep = (state: WhatsNewState, ids: Array<string | undefined>): Step => {
  const known = ids.filter((id): id is string => Boolean(id))
  return { state, action: known.length ? { type: "seen", ids: known } : { type: "none" } }
}

/** Moves to a row of the list. Side by side, its detail opens with it: that one and the one just read count as seen. */
function choose(state: WhatsNewState, row: number): Step {
  const selected = Math.max(0, Math.min(state.picks.length, row))
  const next = { ...state, selected, button: 0, detailScroll: 0, detail: false, browsing: false }
  return selected === state.selected || !state.wide ? still(next) : seenStep(next, [state.picks[state.selected]?.id, state.picks[selected]?.id])
}

/** Enter on a row: Everything takes the keyboard, a highlight opens (narrow) or runs its button. */
function enter(state: WhatsNewState): Step {
  const pick = state.picks[state.selected]
  if (!pick) return still({ ...state, browsing: true, detail: true })
  if (!state.wide && !state.detail) return seenStep({ ...state, detail: true, detailScroll: 0 }, [pick.id])
  const buttons = whatsNewButtons(pick)
  const kind = buttons[Math.min(state.button, buttons.length - 1)]!.kind
  if (kind === "confirm") return seenStep({ ...state, confirm: state.selected }, [pick.id])
  return { state, action: { type: kind, pick: state.selected } }
}

function toggleChange(state: WhatsNewState, index: number | undefined): Step {
  if (index === undefined) return still(state)
  return state.open === index ? still({ ...state, open: undefined }) : seenStep({ ...state, open: index }, [state.changes[index]?.id])
}

function click(state: WhatsNewState, target: WhatsNewHit["target"]): Step {
  if ("search" in target) return still({ ...state, selected: state.picks.length, browsing: true, detail: true, search: { ...state.search, open: true } })
  if ("change" in target) return toggleChange({ ...state, selected: state.picks.length, browsing: true, detail: true, at: Math.max(0, whatsNewMatches(state).indexOf(target.change)) }, target.change)
  if ("button" in target) return enter({ ...state, button: target.button })
  const moved = choose(state, target.row)
  if (!state.wide) return enter(moved.state)
  return target.row < state.picks.length ? seenStep(moved.state, [state.picks[state.selected]?.id, state.picks[target.row]?.id]) : enter(moved.state)
}

function browseKey(state: WhatsNewState, key: string): Step {
  const matches = whatsNewMatches(state)
  const last = Math.max(0, matches.length - 1)
  const at = Math.min(state.at, last)
  const to = (row: number) => still({ ...state, at: Math.max(0, Math.min(last, row)) })
  if (UP.has(key)) return to(at - 1)
  if (DOWN.has(key)) return to(at + 1)
  if (key === "\x1b[5~") return to(at - PAGE)
  if (key === "\x1b[6~") return to(at + PAGE)
  if (HOME.has(key)) return to(0)
  if (END.has(key)) return to(last)
  if (key === "\r" || key === " ") return toggleChange(state, matches[at])
  if (key === "\x1b" || key === "q" || LEFT.has(key)) {
    if (state.search.query && !LEFT.has(key)) return still({ ...state, search: closedSearch(), at: 0 })
    if (!state.all) return still({ ...state, browsing: false, detail: false })
    if (!LEFT.has(key)) return { state, action: { type: "close" } }
  }
  return still(state)
}

export function whatsNewKey(from: WhatsNewState, key: string): Step {
  if (from.personalizing && key === "p") return { state: from, action: { type: "personalize" } }
  // Any other key answers the estimate with a no, and takes an error off the screen.
  const state: WhatsNewState = { ...from, clicked: undefined, personalizing: false, error: "", status: from.status === "error" ? "ready" : from.status }
  if (from.clicked) return click({ ...state, confirm: undefined }, from.clicked)
  if (from.personalizing && key === "\x1b") return still(state)
  if (state.confirm !== undefined) {
    if (key === "\r") return { state: { ...state, confirm: undefined }, action: { type: "apply", pick: state.confirm } }
    return still(key === "\x1b" || key === "q" || key === "n" ? { ...state, confirm: undefined } : state)
  }
  const searched = state.search.open || key === "/" ? pageSearchKey(state.search, key) : undefined
  if (searched) {
    const next = { ...state, search: searched.search, selected: state.picks.length, browsing: true, detail: true }
    return still(searched.event === "submitted" ? next : { ...next, at: 0, open: undefined })
  }
  if (!state.search.open) {
    if (key === "m") return { state, action: { type: "mark-all" } }
    if (key === "p" && !state.all) return { state, action: { type: "personalize" } }
  }
  if (state.browsing) return browseKey(state, key)
  if (UP.has(key)) return choose(state, state.selected - 1)
  if (DOWN.has(key)) return choose(state, state.selected + 1)
  if (HOME.has(key)) return choose(state, 0)
  if (END.has(key)) return choose(state, state.picks.length)
  if (key === "\r" || key === " ") return enter(state)
  const pick = state.picks[state.selected]
  const shown = state.wide || state.detail
  if (shown && (key === "\x1b[5~" || key === "\x1b[6~")) return still({ ...state, detailScroll: Math.max(0, state.detailScroll + (key === "\x1b[6~" ? 5 : -5)) })
  if (shown && (RIGHT.has(key) || LEFT.has(key))) {
    if (!pick) return RIGHT.has(key) ? enter(state) : still(state)
    const count = whatsNewButtons(pick).length
    return still({ ...state, button: (Math.min(state.button, count - 1) + (RIGHT.has(key) ? 1 : count - 1)) % count })
  }
  if (key === "\x1b" || key === "q") return state.detail ? still({ ...state, detail: false, button: 0 }) : { state, action: { type: "close" } }
  return still(state)
}

const tokens = (count: number) => count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)

/** What the model call costs: the estimate before and while it runs, then what the provider counted. */
export function whatsNewCostText(cost: WhatsNewCost | undefined, status: WhatsNewState["status"]): string {
  if (!cost) return status === "loading" ? "reading your setup…" : ""
  if (cost.cached) return `saved summary · ${cost.model}`
  if (!cost.usage) return status === "loading" ? `asking ${cost.model} · about ${tokens(cost.estimate)} tokens` : `${cost.model} · about ${tokens(cost.estimate)} tokens`
  const price = cost.usage.costMicros !== undefined ? ` · $${(cost.usage.costMicros / 1_000_000).toFixed(cost.usage.costMicros < 10_000 ? 4 : 2)}` : ""
  return `${cost.model} · ${tokens(cost.usage.input)} in · ${tokens(cost.usage.output)} out${price}`
}

/** The changes of the running version by kind, as the header says them; items the changelog gives no kind are `more`. */
export function whatsNewCounts(changes: readonly WhatsNewChange[]): string[] {
  const current = changes.filter((change) => change.current)
  const kinds = [["New", "new"], ["Fixed", "fixed"], ["Changed", "changed"]] as const
  const counted = kinds.map(([group, word]) => [current.filter((change) => change.group === group).length, word] as const)
  const more = current.length - counted.reduce((sum, [count]) => sum + count, 0)
  return [...counted, [more, "more"] as const].filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`)
}

type Marks = { fresh: string; seen: string; ok: string; rule: string }
const MARKS: Record<"ascii" | "unicode", Marks> = { ascii: { fresh: "*", seen: "o", ok: "+", rule: "|" }, unicode: { fresh: "●", seen: "○", ok: "✓", rule: "│" } }

/** The marks an example line may start with, and their color. */
const LEADS: Readonly<Record<string, ColorName>> = { "✓": "success", "✗": "error", "●": "info", "○": "muted", "◌": "muted", "◎": "primary", "◆": "primary", "›": "primary" }

/**
 * One line of an example, colored as the screen would: a command (`$ …` or `/…`) and the picked row (`› …`) in bold, a leading
 * mark in its color, `[label]` as a button, and what follows two spaces in the muted color of a second column.
 */
export function exampleLine(text: string, ascii = false): Line {
  if (/^(\$ |\/[a-z])/.test(text)) return [{ text, fg: "text", bold: true }]
  const lead = LEADS[text[0] ?? ""]
  const rest = lead ? text.slice(1) : text
  const bold = text[0] === "›"
  const mark = ascii ? ({ "✓": "+", "✗": "x", "●": "*", "○": "o", "◌": "o", "◎": "*", "◆": "*", "›": ">" } as Record<string, string>)[text[0]!] : text[0]
  const line: Line = lead ? [{ text: mark!, fg: lead }] : []
  const indent = /^ */.exec(rest)![0]
  if (indent) line.push({ text: indent })
  const body = rest.slice(indent.length)
  if (/\[[^\]]+\]/.test(body)) {
    for (const part of body.split(/(\[[^\]]+\])/)) if (part) line.push(part.startsWith("[") ? { text: ` ${part.slice(1, -1)} `, fg: "text", bg: "element" } : { text: part, fg: "muted" })
    return line
  }
  const column = body.search(/ {2,}/)
  line.push({ text: column < 0 ? body : body.slice(0, column), fg: "text", bold })
  if (column >= 0) line.push({ text: body.slice(column), fg: "muted" })
  return line
}

/** A row of a side with what a click on it does: the whole row, or only the cells of `buttons`. */
type Row = { line: Line; target?: WhatsNewHit["target"]; buttons?: Array<{ from: number; to: number; action: number }> }
const plain = (line: Line = []): Row => ({ line })
const filled = (line: Line, width: number): Line => fit(line, width).map((span): Span => ({ ...span, bg: "element" }))

/** The list: sections in muted capitals, a mark per row, and the picked one filled from edge to edge. */
function listRows(state: WhatsNewState, width: number, pad: number, marks: Marks): { rows: Row[]; focus: number } {
  const rows: Row[] = []
  const room = Math.max(1, width - pad - 3)
  let heading = ""
  let focus = 0
  const section = (title: string) => {
    if (title === heading) return
    heading = title
    if (rows.length) rows.push(plain())
    rows.push(plain(clip([{ text: `${" ".repeat(pad)}${title}`, fg: "muted" }], width)))
  }
  const add = (index: number, spans: Line) => {
    const on = index === state.selected
    if (on) focus = rows.length
    const line: Line = [{ text: " ".repeat(pad) }, ...spans]
    rows.push({ line: on ? filled(line, width) : fit(line, width), target: { row: index } })
  }
  state.picks.forEach((pick, index) => {
    section(!pick.id ? "SUGGESTED FOR YOU" : pick.fixed ? "FIXED FOR YOU" : "FOR YOU")
    const on = index === state.selected
    const mark: Span = pick.fixed || pick.done ? { text: marks.ok, fg: "success" } : pick.seen ? { text: marks.seen, fg: "muted" } : { text: marks.fresh, fg: "info" }
    add(index, [mark, { text: ` ${summaryFor(pick.title ?? pick.text, room)}`, fg: on || !pick.seen ? "text" : "muted", bold: on }])
  })
  section("EVERYTHING")
  const on = state.selected === state.picks.length
  add(state.picks.length, [{ text: `  ${state.changes.filter((change) => change.current).length} changes`, fg: "text", bold: on }, { text: "  / search", fg: "muted" }])
  return { rows, focus }
}

/** Lines longer than this are tiring to read, however wide the screen. */
const READING = 96

function detailRows(state: WhatsNewState, pick: WhatsNewPick, width: number, ascii: boolean): Row[] {
  const room = Math.max(8, Math.min(READING, width))
  const frame = Math.max(8, width)
  const prose = (text: string, style: Omit<Span, "text">) => wrap(text, room).map((part) => plain([{ text: part, ...style }]))
  const rows: Row[] = [...prose(pick.headline ?? pick.title ?? "Suggested for your setup", { fg: "text", bold: true }), ...prose(pick.text, { fg: "text" }), plain()]
  if (pick.example?.length) rows.push(...boxPanel({ title: "how it looks", titleTone: "muted", borderTitle: true, compact: true, width: frame, body: pick.example.map((line) => exampleLine(line, ascii)) }).map(plain), plain())
  if (pick.diff?.length) rows.push(...boxPanel({ title: state.confirm === state.selected ? "change MendCode settings?" : "settings", titleTone: state.confirm === state.selected ? "warning" : "muted", borderTitle: true, compact: true, width: frame, body: pick.diff.flatMap((change) => wrap(change, frame - 4)).map((text): Line => [{ text, fg: "text" }]) }).map(plain), plain())
  if (pick.done) rows.push(...prose(pick.done, { fg: "success" }), plain())
  if (pick.dropped) rows.push(...prose(`No action: ${pick.dropped}`, { fg: "muted" }), plain())
  const buttons = whatsNewButtons(pick)
  const bar = buttonRow(buttons.map(({ label }, index) => ({ label: ascii ? label.replace("▸ ", "") : label, action: index, on: index === Math.min(state.button, buttons.length - 1) })), 0)
  rows.push({ line: bar.spans, buttons: bar.regions })
  const why = pick.reason ? `Why you see this: ${pick.reason}.` : !pick.id ? whatsNewCostText(state.cost, state.status) : ""
  if (why) rows.push(plain(), ...prose(why, { fg: "muted" }))
  return rows
}

/** Every change, one row each and the opened one whole: the running version by kind, then the earlier ones. Only the rows in view are drawn. */
function changeRows(state: WhatsNewState, width: number, height: number, marks: Marks): Row[] {
  const matches = whatsNewMatches(state)
  const at = Math.min(state.at, Math.max(0, matches.length - 1))
  const search = pageSearchRow(state.search, matches.length, width)
  const head: Row[] = [{ line: search ?? [{ text: "/ ", fg: "primary" }, { text: "search every version", fg: "muted" }], target: { search: true } }, plain()]
  if (!matches.length) return [...head, plain([{ text: "no matching changes", fg: "muted" }])]
  const rows: Array<{ heading: string } | { index: number; position: number; part?: string; first: boolean }> = []
  let heading = ""
  let focus = 0
  matches.forEach((index, position) => {
    const change = state.changes[index]!
    const title = change.current ? (change.group ?? "").toUpperCase() : `${change.section}${change.group ? ` · ${change.group.toUpperCase()}` : ""}`
    if (title !== heading) {
      if (rows.length) rows.push({ heading: "" })
      rows.push({ heading: heading = title })
    }
    if (position === at) focus = rows.length
    if (state.open === index) wrap(change.text, Math.max(1, Math.min(READING, width - 3))).forEach((part, line) => rows.push({ index, position, part, first: line === 0 }))
    else rows.push({ index, position, first: true })
  })
  const view = Math.max(1, height - head.length)
  const start = Math.max(0, Math.min(focus - Math.floor(view / 3), rows.length - view))
  return [...head, ...rows.slice(start, start + view).map((row): Row => {
    if ("heading" in row) return plain(clip([{ text: row.heading, fg: "muted" }], width))
    const change = state.changes[row.index]!
    const on = state.browsing && row.position === at
    const mark: Span = !row.first ? { text: " " } : change.group === "Fixed" ? { text: marks.ok, fg: "success" } : change.fresh ? { text: marks.fresh, fg: "info" } : { text: marks.seen, fg: "muted" }
    const line: Line = [mark, { text: ` ${row.part ?? summaryFor(change.text, Math.max(1, width - 3))}`, fg: on || change.fresh ? "text" : "muted", bold: on && row.part === undefined }]
    return { line: on ? filled(line, width) : line, target: { change: row.index } }
  })]
}

/** The keys that fit, the last one (the way out) always among them. */
function keysFor(keys: readonly string[], width: number): string {
  let shown = keys.slice(0, -1)
  const text = () => [...shown, keys.at(-1)!].join(" · ")
  while (shown.length && textWidth(text()) > width) shown = shown.slice(0, -1)
  return text()
}

function footer(state: WhatsNewState, width: number, marks: Marks): Line {
  const local = state.picks.filter((pick) => pick.id && !pick.fixed)
  const seen = local.filter((pick) => pick.seen).length
  const dots: Line = local.length && !state.all ? [{ text: `${local.map((_, index) => index < seen ? marks.fresh : marks.seen).join(" ")}  ${seen} of ${local.length} seen`, fg: "muted" }] : []
  if (state.personalizing || state.status === "loading" || state.error) {
    const [text, fg] = state.error ? [state.error, "warning"] as const
      : state.status === "loading" ? [whatsNewCostText(state.cost, state.status), "primary"] as const
      : [`${whatsNewCostText(state.cost, state.status)} · p asks the model · esc cancels`, "text"] as const
    return fit([{ text: summaryFor(text, width), fg }], width)
  }
  const room = width - lineWidth(dots) - (dots.length ? 2 : 0)
  const pick = state.picks[state.selected]
  const first = pick ? whatsNewButtons(pick)[Math.min(state.button, whatsNewButtons(pick).length - 1)]!.label.replace("▸ ", "").replace(" now", "").replace(" it", "") : ""
  const keys = state.confirm !== undefined ? ["enter apply", "esc keep"]
    : state.search.open ? SEARCH_HINT.split(" · ")
    : state.browsing ? ["↑↓ choose", "enter read", "/ search", "m all seen", state.all ? "esc exit" : "esc back"]
    : !pick ? ["↑↓ choose", "enter read the list", "/ search", "m all seen", "esc exit"]
    : state.wide || state.detail ? ["↑↓ choose", `enter ${first}`, "tab button", "/ search", "p ask a model", "m all seen", state.detail ? "esc back" : "esc exit"]
    : ["↑↓ choose", "enter open", "/ search", "esc exit"]
  return spread([{ text: keysFor(keys, room), fg: "muted" }], dots, width)
}

function header(state: WhatsNewState, width: number): Line {
  const title = state.all ? "What's new · all" : "What's new"
  const counts = whatsNewCounts(state.changes)
  // The kinds are what the header is for: the product's name gives way first, then the changes of no kind.
  for (const name of state.version ? [`MendCode ${state.version}`, state.version] : [""]) for (const shown of [counts, counts.filter((count) => !count.endsWith(" more"))]) {
    const left: Line = [{ text: title, fg: "text", bold: true }, { text: name ? `   ${name}` : "", fg: "muted" }]
    const right: Line = [{ text: shown.join(" · "), fg: "muted" }]
    if (lineWidth(left) + lineWidth(right) + 2 <= width) return spread(left, right, width)
  }
  return fit([{ text: title, fg: "text", bold: true }, { text: state.version ? `   ${state.version}` : "", fg: "muted" }], width)
}

/** Exactly `width` × `height`; writes `wide` and the click cells into the state it draws. */
export function renderWhatsNewPage({ state, width, height, ascii = asciiGlyphs() }: { state: WhatsNewState; width: number; height: number; ascii?: boolean }): Line[] {
  const marks = MARKS[ascii ? "ascii" : "unicode"]
  const pad = width < 70 ? 1 : 2
  const margin: Span = { text: " ".repeat(pad) }
  const inner = Math.max(1, width - pad * 2)
  // Title, a blank row, the two sides, a blank row and the keys.
  const room = Math.max(0, height - 4)
  const wide = !state.all && width >= WIDE
  state.wide = wide
  state.hits = []
  const everything = state.all || state.selected === state.picks.length
  const listWidth = wide ? Math.min(40, Math.floor(width * 0.34)) : width
  const place = (rows: readonly Row[], from: number, to: number) => rows.forEach((row, index) => {
    if (row.target) state.hits!.push({ row: index + 2, from, to, target: row.target })
    for (const button of row.buttons ?? []) state.hits!.push({ row: index + 2, from: from + button.from, to: from + button.to, target: { button: button.action } })
  })
  const right = (from: number, sideWidth: number): Line[] => {
    const pick = state.picks[state.selected]
    const all = everything || !pick ? changeRows(state, sideWidth, room, marks) : detailRows(state, pick, sideWidth, ascii)
    const start = everything ? 0 : Math.min(state.detailScroll, Math.max(0, all.length - room))
    const shown = all.slice(start, start + room)
    place(shown, from, from + sideWidth)
    return shown.map((row) => fit(row.line, sideWidth))
  }
  const left = (): Line[] => {
    const { rows, focus } = listRows(state, listWidth, pad, marks)
    const start = Math.max(0, Math.min(focus - Math.floor(room / 2), rows.length - room))
    const shown = rows.slice(start, start + room)
    place(shown, 0, listWidth)
    return shown.map((row) => row.line)
  }
  let body: Line[]
  if (wide) {
    const list = left()
    const from = listWidth + 2
    const side = right(from, Math.max(1, width - from - pad))
    // The rule goes on through the blank row, down to the keys.
    body = Array.from({ length: room + 1 }, (_, index) => [...fit(list[index] ?? [], listWidth), { text: `${marks.rule} `, fg: "border" as const }, ...(side[index] ?? [])])
  } else body = state.all || state.detail ? right(pad, inner).map((line) => [margin, ...line]) : left()
  const rows: Line[] = [[margin, ...header(state, inner)], [], ...body]
  return Array.from({ length: Math.max(0, height) }, (_, index) => fit(index === height - 1 ? [margin, ...footer(state, inner, marks)] : rows[index] ?? [], width))
}
