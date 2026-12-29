import type { SessionSummary } from "@mendcode/protocol"
import { goToKey } from "../ui/key-labels"
import { glyphs, marksFor, type ColorName, type Line, type Span } from "../ui/theme"
import type { ShownState } from "./bot-state-mark"
import { botIcon, type BotColor, type BotShape } from "./bot-icon"
import { clip, fit, spread } from "./deck"
import { baseName, type FolderChoice } from "./folder-choices"
import { relativeTime } from "./session-list"
import { sessionActivityAt } from "./session-label"
import { botNameOf, isLoose, KIND_BOT, KIND_DEVICE, KIND_PROJECT, KIND_SESSION, marked, type SearchIndex } from "./sidebar-search"
import { markSymbol, sessionMark, waitsOnYou, type SessionMark } from "./sidebar"
import { lineWidth, truncateEnd, wrap } from "./wrap"

/**
 * The "Go to" window (docs/sidebar.md "Go to"): its rows and its card. `goSections` turns the last search of the index into rows, once
 * per key; `renderGoTo` draws only the rows in view. Loaded with the window.
 */
export const GO_TABS = ["All", "Chats", "Bots", "Projects", "Devices"] as const
export const TAB_ALL = 0
export const TAB_CHATS = 1
export const TAB_BOTS = 2
export const TAB_PROJECTS = 3
export const TAB_DEVICES = 4

export type GoKind = "chat" | "bot" | "project" | "device" | "folder"
export type GoRow = {
  id: string
  kind: GoKind
  name: string
  /** The bot a chat belongs to, in its color. */
  tag?: { text: string; fg: ColorName }
  /** The project, the path or the device of the row. */
  where: string
  /** A chat's state mark, drawn with the running spinner; the other rows bring their icon. */
  mark?: SessionMark
  icon?: Span
  state?: Span
  at?: number
  /** What the side of a wide card says of it, when the row brings its own. */
  detail?: GoDetail
}
export type GoLine = { head: string; total: number } | { row: GoRow; at: number }
export type GoList = { lines: GoLine[]; rows: GoRow[]; total: number }

/** What a project or device row says besides its name; by row id. */
export type GoPlace = { directory: string; shown: string; hub?: string; open?: boolean; at?: number; projects?: number; /** No chat was in it yet: listed only once something is typed. */ fresh?: boolean }

const KIND_OF_TAB: Record<number, number> = { [TAB_CHATS]: KIND_SESSION, [TAB_BOTS]: KIND_BOT, [TAB_PROJECTS]: KIND_PROJECT, [TAB_DEVICES]: KIND_DEVICE }
const ORDER = [KIND_SESSION, KIND_BOT, KIND_PROJECT, KIND_DEVICE]
const HEAD: Record<number, string> = { [KIND_SESSION]: "CHATS", [KIND_BOT]: "BOTS", [KIND_PROJECT]: "PROJECTS", [KIND_DEVICE]: "DEVICES" }
/** Rows of each section under All with something typed, and in a list of its own. */
const TYPED = 20
const OWN = 200

const BOT_STATE: Record<ShownState, Span> = { working: { text: "working", fg: "primary" }, waiting: { text: "needs you", fg: "warning" }, problem: { text: "problem", fg: "error" }, idle: { text: "idle", fg: "muted" }, offline: { text: "offline", fg: "muted" } }
function chatState(mark: SessionMark): Span | undefined {
  if (mark === "running") return { text: "working", fg: "primary" }
  if (waitsOnYou(mark)) return { text: "needs you", fg: "warning" }
  if (mark === "error") return { text: "failed", fg: "error" }
  return mark === "queued" ? { text: "queued", fg: "muted" } : undefined
}

export type GoSources = {
  index: SearchIndex
  tab: number
  /** Only this computer's projects, or those of the hub with this name. */
  scope?: { hub?: string } | undefined
  places: ReadonlyMap<string, GoPlace>
  /** The chat that is open. */
  current: string
  botOf(session: SessionSummary): { name: string; shape?: BotShape | undefined; color?: BotColor | undefined } | undefined
  /** How many chats a bot has, by row id. */
  botChats: ReadonlyMap<string, number>
  /** The row picked by hand: it stays in its section, last, also when better matches leave no place for it. */
  keep?: string | undefined
  ascii?: boolean | undefined
}

/**
 * The rows of the index's last query (`runSearch`). With nothing typed All previews each section; with something typed it holds
 * every section, the one of the best match first.
 */
export function goSections(input: GoSources): GoList {
  const { index, tab } = input
  const byKind = new Map<number, number[]>(ORDER.map((kind) => [kind, []]))
  const own = KIND_OF_TAB[tab]
  // Loose letters count when nothing this tab can show holds the words: a match in another tab does not empty this one.
  const loose: number[] = []
  let held = false
  for (let at = 0; at < index.scanned; at++) {
    const item = index.hits[at]!
    const kind = index.kind[item]!
    if (own !== undefined && kind !== own) continue
    if (input.scope && kind === KIND_PROJECT && input.places.get(index.id[item]!)?.hub !== input.scope.hub) continue
    if (!index.query && input.places.get(index.id[item]!)?.fresh) continue
    if (isLoose(index, item)) { loose.push(item); continue }
    held = true
    byKind.get(kind)!.push(item)
  }
  if (!held) for (const item of loose) byKind.get(index.kind[item]!)!.push(item)
  const typed = Boolean(index.query)
  for (const items of byKind.values()) items.sort((a, b) => (typed ? index.score[b]! - index.score[a]! : 0) || index.recency[b]! - index.recency[a]! || a - b)
  const kept = input.keep === undefined ? -1 : index.id.indexOf(input.keep)
  const shown = (own === undefined ? ORDER : [own]).filter((kind) => byKind.get(kind)!.length)
  if (typed && own === undefined) shown.sort((a, b) => index.score[byKind.get(b)![0]!]! - index.score[byKind.get(a)![0]!]!)
  if (kept >= 0 && !shown.includes(index.kind[kept]!) && (own === undefined || own === index.kind[kept])) shown.push(index.kind[kept]!)
  const list: GoList = { lines: [], rows: [], total: 0 }
  for (const kind of shown) {
    const items = byKind.get(kind)!
    if (kept >= 0 && index.kind[kept] === kind && !items.includes(kept)) items.push(kept)
    list.total += items.length
    const recent = !typed && kind === KIND_SESSION
    if (own === undefined) list.lines.push({ head: recent ? "RECENT CHATS" : HEAD[kind]!, total: items.length })
    const limit = own !== undefined ? OWN : typed ? TYPED : recent ? 7 : kind === KIND_BOT ? 3 : 2
    const rows = items.slice(0, limit)
    if (kept >= 0 && !rows.includes(kept) && items.includes(kept)) rows.push(kept)
    for (const item of rows) pushRow(list, rowOf(input, item))
  }
  return list
}

export function pushRow(list: GoList, row: GoRow) {
  list.lines.push({ row, at: list.rows.length })
  list.rows.push(row)
}

const many = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

function rowOf(input: GoSources, item: number): GoRow {
  const { index, ascii } = input
  const id = index.id[item]!
  const name = index.label[item]!
  const kind = index.kind[item]
  if (kind === KIND_SESSION) {
    const session = index.session[item]! as SessionSummary
    const mark = sessionMark(session as never, false)
    const bot = input.botOf(session)
    const icon = bot && botIcon({ ...bot, ascii })
    const folder = session.today ? "Today" : baseName(session.hubDirectory ?? session.directory)
    const state = chatState(mark) ?? (id === input.current ? { text: "open", fg: "success" as const } : undefined)
    return {
      id, kind: "chat", name, mark, where: session.hub ? `${session.hub} · ${folder}` : folder, at: sessionActivityAt(session),
      ...(bot && icon ? { tag: { text: bot.name, fg: icon.fg }, icon: { text: icon.text, fg: icon.fg } } : {}),
      ...(state ? { state } : {}),
    }
  }
  if (kind === KIND_BOT) {
    const look = index.botLook[item] ?? {}
    const icon = botIcon({ name: botNameOf(id) ?? name, shape: look.shape, color: look.color, ascii })
    const chats = input.botChats.get(id) ?? 0
    const origin = index.note[item]
    const where = [...(origin && origin !== "mendcode" ? [origin] : []), chats ? many(chats, "chat") : index.recency[item] ? "no chat here yet" : "no chat yet"].join(" · ")
    return { id, kind: "bot", name, where, icon: { text: icon.text, fg: icon.fg }, state: BOT_STATE[index.botState[item] ?? "idle"], ...(index.recency[item] ? { at: index.recency[item]! } : {}) }
  }
  const place = input.places.get(id)
  if (kind === KIND_DEVICE) {
    return { id, kind: "device", name, where: many(place?.projects ?? 0, "project"), icon: place?.hub ? { text: marksFor(ascii).hub, fg: "info" } : { text: ascii ? "#" : "⌂", fg: "text" }, state: place?.hub ? { text: "hub", fg: "muted" } : { text: "here", fg: "success" } }
  }
  return { id, kind: "project", name, where: place?.hub ? `${place.shown} · ${place.hub}` : place?.shown ?? "", icon: projectIcon(place?.open, ascii), ...(place?.open ? { state: { text: "open", fg: "muted" } } : {}), ...(place?.at ? { at: place.at } : {}) }
}

const projectIcon = (lit: boolean | undefined, ascii: boolean | undefined): Span => ({ text: ascii ? "-" : "▪", fg: lit ? "success" : "muted" })

/** The rows of a folder listing: a typed path, a hub's folders, or the folders a bot's chat can start in. */
export function folderRows(choices: readonly FolderChoice[], ascii: boolean | undefined): GoList {
  const list: GoList = { lines: [{ head: "FOLDERS", total: choices.length }], rows: [], total: choices.length }
  for (const choice of choices) pushRow(list, folderRow(choice, ascii))
  return list
}
export function folderRow(choice: FolderChoice, ascii: boolean | undefined): GoRow {
  const where = choice.kind === "path" ? [choice.here ? "this folder" : "", choice.git ? "git" : ""].filter(Boolean).join(" · ") : choice.detail
  return {
    id: `${choice.kind}:${choice.directory}`, kind: "folder", name: choice.label, where,
    icon: choice.kind === "create" ? { text: "+", fg: "primary" } : choice.kind === "browse" ? { text: marksFor(ascii).fold, fg: "muted" } : projectIcon(choice.git || choice.kind === "open", ascii),
    ...(choice.kind === "open" ? { state: { text: "open", fg: "muted" } } : choice.kind === "create" ? { state: { text: "new", fg: "muted" } } : {}),
  }
}

export type GoDetail = { fields: ReadonlyArray<readonly [label: string, value: string]>; message?: string | undefined; /** Every line of the message, not its start. */ whole?: boolean }
export type GoDraw = {
  query: string
  /** The picked tab; undefined hides them (the window that only asks for a folder). */
  tab: number | undefined
  /** What narrows the list, at the right of the tabs. */
  scope?: string | undefined
  list: GoList
  selected: number
  detail?: GoDetail | undefined
  /** What Enter and Ctrl+N do on the picked row. */
  actions: { enter: string; fresh?: string | undefined }
  /** A typed path is being walked. */
  browsing: boolean
  /** Replaces the keys: a folder waits for its second Enter. */
  warning?: string | undefined
  empty: string
  inner: number
  room: number
  now: number
  ascii?: boolean | undefined
  spinner?: string | undefined
}
export type GoHit = { row: number; from: number; to: number; pick?: number; tab?: number }

const MAX_LIST = 18
/** From this width on the picked row's detail sits beside the list. */
const DETAIL_FROM = 104
const DETAIL_WIDTH = 40
/** Below this width a row has no state column: its mark tells. */
const NARROW = 64
const STATE_WIDTH = 10

/** The width the card asks for on a terminal `width` wide: room for the detail on a wide one, a reading width on the others. */
export const goCardWidth = (width: number) => Math.max(2, width >= 140 ? Math.min(132, Math.floor(width * 0.72)) : Math.min(88, width - 4))

/** The tabs in `inner` cells; when they do not all fit, the ones up to the picked one. */
function tabsRow(tab: number, inner: number): { line: Line; hits: Array<Omit<GoHit, "row">> } {
  const gap = inner >= NARROW ? 2 : 1
  const wide = (from: number) => GO_TABS.slice(from).reduce((sum, name) => sum + name.length + 2 + gap, -gap)
  let from = 0
  while (from < tab && wide(from) > inner) from++
  const line: Line = []
  const hits: Array<Omit<GoHit, "row">> = []
  let at = 0
  for (let index = from; index < GO_TABS.length; index++) {
    const text = ` ${GO_TABS[index]} `
    if (at + text.length > inner) break
    line.push({ text, ...(index === tab ? { fg: "background" as const, bg: "text" as const, bold: true } : { fg: "muted" as const }) }, { text: " ".repeat(gap) })
    hits.push({ from: at, to: at + text.length, tab: index })
    at += text.length + gap
  }
  return { line: clip(line, inner), hits }
}

function listRow(input: GoDraw, row: GoRow, width: number, picked: boolean): Line {
  const narrow = input.inner < NARROW
  const icon: Span = row.mark ? markSymbol(row.mark, { g: input.ascii ? marksFor(true) : glyphs(), spinner: input.spinner, ascii: input.ascii }) : row.icon ?? { text: "" }
  const before: Line = [{ text: picked ? `${marksFor(input.ascii).pick} ` : "  ", fg: "primary" }, ...fit([icon], 3)]
  const age = row.at ? relativeTime(input.now, row.at).padStart(4) : "    "
  const right: Line = [...(narrow ? [] : fit(row.state ? [row.state] : [], STATE_WIDTH)), { text: age, fg: "muted" }]
  const room = Math.max(4, width - lineWidth(before) - lineWidth(right) - 1)
  const owner = row.kind === "chat" ? (narrow ? 0 : Math.min(16, Math.floor(room / 3))) : 0
  const tag: Line = row.tag && row.icon ? [row.icon, ...(!owner ? [] : [{ text: truncateEnd(row.tag.text, owner - 4), fg: row.tag.fg }])] : []
  const nameRoom = narrow ? room : Math.min(Math.floor((room - owner) * 0.6), 46)
  const text = Math.max(3, nameRoom - (narrow ? lineWidth(tag) : 1))
  const title: Line = input.query && !input.browsing ? marked(row.name, input.query, text, "text", picked) : [{ text: truncateEnd(row.name, text), fg: "text", ...(picked ? { bold: true } : {}) }]
  const name: Line = owner ? [...fit(title, nameRoom), ...fit(tag, owner)] : [...tag, ...title]
  const used = lineWidth(name)
  const whereRoom = narrow ? room - used - 2 : room - nameRoom - owner
  const where: Line = whereRoom > 2 && row.where ? [{ text: " ".repeat(narrow ? 2 : nameRoom + owner - used) }, { text: truncateEnd(row.where, whereRoom), fg: "muted" }] : []
  const line = fit(spread([...before, ...name, ...where], right, width), width)
  return picked ? line.map((span) => ({ ...span, bg: "element" as const })) : line
}

function detailRows(input: GoDraw, width: number): Line[] {
  const row = input.list.rows[input.selected]
  if (!row) return []
  const age = row.at ? relativeTime(input.now, row.at) : ""
  const state: Line = [...(row.state ? [row.state] : []), ...(age ? [{ text: row.state ? ` · ${age}` : age, fg: "muted" as const }] : [])]
  const rows: Line[] = [...wrap(row.name, width).slice(0, 2).map((text): Line => [{ text, fg: "text", bold: true }]), ...(row.tag ? [[{ text: row.tag.text, fg: row.tag.fg }]] : []), ...(state.length ? [state] : []), []]
  for (const [label, value] of input.detail?.fields ?? []) rows.push([{ text: label.padEnd(9), fg: "muted" }, { text: truncateEnd(value, width - 9), fg: "text" }])
  if (input.detail?.message) rows.push([], [{ text: input.detail.whole ? "In full" : "About", fg: "muted" }], ...wrap(input.detail.message, width).slice(0, input.detail.whole ? undefined : 4).map((text): Line => [{ text, fg: "text" }]))
  return rows
}

function keysLine(input: GoDraw): string {
  const { inner, ascii, actions, browsing, tab } = input
  const enter = ascii ? "enter" : "↵"
  const [left, right, move] = ascii ? ["left", "right", "up/down"] : ["←", "→", "↑↓"]
  if (inner < NARROW) return [`${enter} ${browsing ? "new chat" : actions.enter}`, ...(browsing ? [`${right} in`, `${left} up`, "tab complete"] : [...(actions.fresh ? ["^n new"] : []), ...(tab === undefined ? [] : ["tab section"]), move])].join("  ")
  return [`${enter} ${actions.enter}`, ...(browsing ? [`${right} go in`, `${left} go up`, "tab complete"] : [...(actions.fresh ? [`ctrl+n ${actions.fresh}`] : []), ...(tab === undefined ? [] : ["tab section"]), `${move} ${input.tab === undefined ? "" : `${goToKey()} `}move`])].join("   ")
}

/**
 * The body of the card, at most `room` rows of `inner` cells: the field with the count, the tabs, the list (a fixed height, so the card
 * never jumps while typing) with the picked row's detail beside it on a wide one, and the keys of that row. `hits` says where a click lands.
 */
export function renderGoTo(input: GoDraw): { body: Line[]; hits: GoHit[] } {
  const { inner, room, list, ascii } = input
  const body: Line[] = []
  const hits: GoHit[] = []
  const airy = room >= 12
  const count = { text: String(list.total), fg: input.query && !list.total ? "warning" as const : "muted" as const }
  const fieldRoom = Math.max(1, inner - count.text.length - 4)
  const prompt: Span = { text: `${marksFor(ascii).pick} `, fg: "primary" }
  const hint = input.tab === undefined ? "Type a folder or a path" : "Search chats, bots, projects, devices or type a path"
  // A long query shows its end, where the caret is.
  const typed = lineWidth([{ text: input.query }]) > fieldRoom ? `…${Array.from(input.query).slice(-(fieldRoom - 1)).join("")}` : input.query
  body.push(spread(clip([prompt, ...(input.query ? [{ text: typed, fg: "text" as const, bold: true }, { text: " ", bg: "primary" as const }] : [{ text: " ", bg: "primary" as const }, { text: truncateEnd(hint, fieldRoom), fg: "muted" as const }])], inner - count.text.length - 1), [count], inner))
  if (airy) body.push([{ text: marksFor(ascii).rule.repeat(inner), fg: "border" }])
  if (input.tab !== undefined) {
    const tabs = tabsRow(input.tab, inner)
    for (const hit of tabs.hits) hits.push({ row: body.length, ...hit })
    body.push(spread(tabs.line, [{ text: input.scope ?? "tab", fg: input.scope ? "info" : "muted" }], inner))
  }
  if (airy) body.push([])
  const height = Math.max(1, Math.min(MAX_LIST, room - body.length - (airy ? 2 : 1)))
  const beside = inner >= DETAIL_FROM
  const width = beside ? inner - DETAIL_WIDTH - 3 : inner
  const { lines } = list
  const pickedLine = Math.max(0, lines.findIndex((line) => "row" in line && line.at === input.selected))
  // The heading of the first section comes back into view with its first row.
  const anchor = pickedLine === 1 && "head" in lines[0]! ? 0 : pickedLine
  const start = Math.max(0, Math.min(Math.max(0, pickedLine - height + 1), anchor))
  const detail = beside ? detailRows(input, DETAIL_WIDTH) : []
  for (let at = 0; at < height; at++) {
    const line = lines[start + at]
    let drawn: Line = []
    if (line && "head" in line) drawn = spread([{ text: line.head, fg: "muted", bold: true }], [{ text: String(line.total), fg: "muted" }], width)
    else if (line) {
      hits.push({ row: body.length, from: 0, to: width, pick: line.at })
      drawn = listRow(input, line.row, width, line.at === input.selected)
    } else if (at === (lines.length || 0) && !list.rows.length) drawn = [{ text: truncateEnd(input.empty, width), fg: "muted" }]
    body.push(beside ? [...fit(drawn, width), { text: ` ${marksFor(ascii).track} `, fg: "border" }, ...(detail[at] ?? [])] : drawn)
  }
  if (airy) body.push([])
  body.push([{ text: truncateEnd(input.warning ?? keysLine(input), inner), fg: input.warning ? "warning" : "muted" }])
  return { body: body.slice(0, room), hits: hits.filter((hit) => hit.row < room) }
}
