import type { BotListReport, BotState, ExternalBotInfo, SessionId, SessionSummary } from "@mendcode/protocol"
import { glyphModeOf, glyphs, marksFor, type ColorName, type Glyphs, type Line, type Span } from "../ui/theme"
import type { ImagePlacement } from "../ui/image-layer"
import type { SidebarTopModel } from "@mendcode/extension-api/views"
import type { SidebarButtonModel } from "@mendcode/extension-api"
import { parseSidebarButtons, sidebarButtonExtension, SIDEBAR_BUTTONS_DEFAULT } from "@mendcode/protocol/wire"
import { layoutButtons, resolveButtonIcon, type ButtonSpan, type ButtonView } from "./sidebar-buttons"
import { botIcon, type BotIcon, type IconFaces } from "./bot-icon"
import { fit, spread } from "./deck"
import { onColor } from "./panel-box"
import { relativeTime, truncateEnd } from "./session-list"
import { botStateMark, shownState, STATE_FG, STATE_WORD, type ShownState } from "./bot-state-mark"
import { hubBadge, hubSign, labelSpans, rowLabel, sessionActivityAt, sessionOrderAt } from "./session-label"
import { buttonId, isAway, isButtonId, ICON_SIDEBAR_WIDTH, markSymbol, projectSessions, restingWorkflow, SIDEBAR_WIDTH, sessionMark, untilLabel, waitsOnYou, type SessionMark } from "./sidebar"
import { agentsSpans, elapsedLabel, goalMark, isCompacting, prSpans } from "./sidebar-marks"
import { familiesOf, familyKey, FAMILY_PREVIEW, type Families } from "./sidebar-family"
import { FRESH_MS, OPEN_MS, projectListsSession, rankProjects, typedFamilies, typedWithin, type SidebarProjectsFrom } from "./sidebar-projects"
import { sidebarWindowStart, type SidebarScroll } from "./sidebar-window"
import { QUIET_FOLDED_PROJECTS, truncateName, truncateWords, wholeParts, type SidebarStyle } from "./sidebar-quiet"
import type { SidebarSection } from "./tui-profile"
import { sidebarTabs } from "./sidebar-tabs"
import { lineWidth, textWidth, wrap } from "./wrap"

/**
 * The left sidebar of the experimental bots (docs/agents.md): sections for the projects (the opened folder's sessions, or every
 * folder's as folding groups), the bots, and the opened folder's sessions that belong to no bot; or one narrow column of icons.
 * Loaded by the first frame that needs it, never at start. The classic list (`renderSessionSidebar`) stays as it was.
 *
 * Every row that can be picked has an id: a session's own id, `group:<directory>` or `bot:<name>`.
 */
export type MultiSession = Pick<SessionSummary, "sessionId" | "title" | "state" | "queued" | "updatedAt" | "directory"> & Partial<Pick<SessionSummary, "archivedAt" | "goal" | "lifecycle" | "draft" | "parentId" | "tool" | "paused" | "lastSeq" | "agent" | "model" | "since" | "pending" | "pendingKind" | "origin" | "lastHumanAt" | "agents" | "compacting" | "named" | "createdAt" | "hub" | "launchedBy" | "later" | "backAt" | "today">> & { /** A bot's chat known only from the bot list: where it stands in the order (see `sessionOrderAt`). */ orderAt?: number | undefined }

/**
 * The rows held still while the pointer or the selection is in the list (docs/sidebar.md "A list that holds still"). The first
 * build with an empty hold keeps its rows here; every later one draws the same rows in the same places, each with what it shows
 * now (mark, title, age, counts), and leaves out rows that appeared since. Clearing `rows` takes the list as it is now.
 */
export type SidebarHold = { rows?: unknown[] | undefined; /** Written by the build: the list as it is now has other rows, or another order, than the ones held. */ behind?: boolean }

export type MultiInput = {
  sessions: readonly MultiSession[]
  current: string
  /** The opened project: its group comes first and starts open. */
  directory: string
  selected?: string
  focused: boolean
  height: number
  /** The cells the full list is drawn in, its rule included; absent, `SIDEBAR_WIDTH`. */
  width?: number
  now: number
  /** The bots, once asked for; undefined draws no bots section and no icon column. */
  bots?: BotListReport | undefined
  sections: readonly SidebarSection[]
  scope: "folder" | "all"
  icons: boolean
  /** A group the user opened (true) or folded (false) by hand; the others follow the default (every shown group is open). */
  open: ReadonlyMap<string, boolean>
  /**
   * Which folders are projects and how many show: absent, every folder with a session is listed (no cap). `canonical` names a
   * linked worktree by its main repo, so its sessions list under it.
   */
  projects?: { isProject(directory: string): boolean; canonical?(directory: string): string; /** Path-only check (no disk): a folder used in the last day lists as a project even when it is no git root. */ eligible?(directory: string): boolean; recentHome?(directory: string): boolean; /** The most projects listed before `+ N more projects`; 0 fills the sidebar's height. */ count: number; /** `sidebarProjectsFrom`: `you` lists the projects a person typed in first; absent, `all`. */ from?: SidebarProjectsFrom; /** `sidebarHiddenProjects` as a set of canonical folders; never listed, the opened one apart. */ hidden?: ReadonlySet<string> }
  /** Days of activity a project's list reaches back; older sessions wait behind `+ N older`. Absent, `DEFAULT_RECENT_DAYS`; 0 lists every age. */
  recentDays?: number
  /** Each project's rank time, kept between frames (see `rankProjects`); absent, every frame ranks from scratch. */
  rankStamps?: Map<string, number>
  chatRanks?: Map<string, number>
  /** Sessions this terminal opened, by id: when, and the activity time the session had then. */
  visits?: ReadonlyMap<string, { at: number; updatedAt: number }>
  /** The `+ N more projects` row was opened: the whole ranked list shows, ending in `show fewer`. */
  projectsExpanded?: boolean
  /** How many of the projects past the cap the `+ N more projects` row has revealed so far (a page per press); `projectsExpanded` reveals them all. */
  projectsRevealed?: number
  /** Sessions a project shows before its `+ N more` row (the profile's `sidebarPreviewCount`); absent, `DEFAULT_PREVIEW`. */
  previewCount?: number
  /** The folders whose whole list the user opened with the more row; the others show the preview. */
  expanded?: ReadonlySet<string>
  /** Per folder (or `bot:<name>` key), how many hidden rows the more row has revealed so far (a page per press). */
  revealed?: ReadonlyMap<string, number>
  /** Chats this terminal knows belong to a bot before any list says so (a blank chat started from the bot, a first message just sent): session id to the bot's name, or an external bot's row id. */
  chatBots?: ReadonlyMap<string, string>
  unread?: readonly string[]
  spinner?: string
  blink?: boolean
  ascii?: boolean
  header?: boolean
  /** How New chat draws: a filled `button` (the default) or the plain `row`. */
  newChat?: "button" | "row"
  /** Show the working and waiting count on Active and pass it to the custom top row (`sidebarWorking`). */
  working?: boolean
  /** Keep the current chat and families that work or wait for you. */
  activeOnly?: boolean
  tabStyle?: Parameters<typeof sidebarTabs>[1]
  recent?: boolean
  /** The buttons on the top row, as the profile's `sidebarButtons` text; absent, `newChat,active`. */
  buttons?: string
  /** The chats out of the list, by place: how many there are, and the ones asked for so far (none while the group is closed). */
  places?: Partial<Record<PlaceName, { count: number; rows: readonly MultiSession[] }>> | undefined
  /** What an extension's `ext:<id>` button shows now (`api.sidebarButton`); undefined while none is registered, so the button is left out. */
  button?: ((id: string) => SidebarButtonModel | undefined) | undefined
  /** The words on New chat (`sidebarNewChatLabel`); absent or empty, `New chat`. */
  newChatLabel?: string
  /** The rows of a section an extension draws (`sidebar:<id>`, `sidebarSections`), fitted to the list's width; undefined draws nothing. The rows are not pickable. */
  extension?: ((section: string, size: { width: number; height: number }) => readonly Line[] | undefined) | undefined
  /** An extension's drawing of the top row (view `sidebar.top`); undefined keeps the button or row. A span with the action `working` marks the chip a click lists the working sessions from. */
  top?: ((model: SidebarTopModel, size: { width: number }) => { line: Line; work?: { from: number; to: number } } | undefined) | undefined
  glyphs?: Glyphs
  /** The terminal draws images: bot icons become pictures (see `botIcon`); absent, the glyphs of today. */
  faces?: IconFaces | undefined
  /** Where the wheel put the list's window; the renderer reports the window it drew in it. */
  scroll?: SidebarScroll | undefined
  /** Present while the list holds still: see `SidebarHold`. */
  hold?: SidebarHold | undefined
  /** The last ask of a list failed and it shows what it had before: its heading says `stale` (a bot its app kept stale says so too). */
  stale?: { projects?: boolean; bots?: boolean } | undefined
  /** The list drawn is the copy of the last time and the real one is on its way: its heading says `loading`. */
  loading?: { projects?: boolean; bots?: boolean } | undefined
  /** How the list draws (the profile's `sidebarStyle`, see view/sidebar-quiet.ts); absent, `classic`. */
  style?: SidebarStyle | undefined
}

/** The profile's `sidebarButtons` text, parsed once while it does not change (the list is built several times a frame). */
let parsedButtons: { text: string; specs: ReturnType<typeof parseSidebarButtons> } | undefined
const buttonSpecs = (text: string) => parsedButtons?.text === text ? parsedButtons.specs : (parsedButtons = { text, specs: parseSidebarButtons(text) }).specs
/** The words of a button that names only an action: `command:usage` and `sidebar.search` read `Usage` and `Search`. */
const actionLabel = (token: string) => {
  const tail = token.split(/[:.]/).pop() || token
  return tail.charAt(0).toUpperCase() + tail.slice(1)
}

/** The words New chat shows: the profile's, else `New chat`. */
export const newChatWords = (label: string | undefined) => label?.trim() || "New chat"

const PAD_X = 2
/** The first row of the full list: opens the "New chat in…" picker. */
export const NEW_CHAT_ID = "new:"
export const isNewChatId = (id: string) => id === NEW_CHAT_ID
/** A read-only row under a bot of another app: one of the sessions it has running there (`xact:<origin>:<bot id>:<its session id>`). */
const EXTERNAL_ACTIVITY = "xact:"
export const isExternalActivityId = (id: string) => id.startsWith(EXTERNAL_ACTIVITY)
export const externalActivityId = (bot: { origin: string; id: string }, session: string) => `${EXTERNAL_ACTIVITY}${bot.origin}:${bot.id}:${session}`
/** The connector, bot and session an `xact:` row names (an origin never holds a colon; a bot id is a profile name, which holds none either). */
export function externalActivityOf(id: string): { origin: string; bot: string; session: string } | undefined {
  if (!isExternalActivityId(id)) return undefined
  const [origin, bot, ...session] = id.slice(EXTERNAL_ACTIVITY.length).split(":")
  return origin && bot && session.length ? { origin, bot, session: session.join(":") } : undefined
}
/** The most rows a working bot of another app lists for what it does there. */
const ACTIVITY_ROWS = 3
const GROUP = "group:"
const BOT = "bot:"
const MORE = "more:"
const RECENT_CLOCK_SKEW_MS = 5_000
const MORE_PROJECTS = "projects:"
const BOT_MORE = "botmore:"
/** A bot of another app (`bot.list` `external`) that a connector can chat with: `xbot:<origin>:<id>`. */
const EXTERNAL_BOT = "xbot:"
/** Folded, an app's group shows the bots at work and then the ones used last, this many in all. */
const FOLDED_BOTS = 8
/** The foldable row of the bots of one other app: `xgroup:<origin>` (also its key in `open`), with `:cloud` for the ones in the user's cloud account. */
const XGROUP = "xgroup:"
export const isExternalGroupId = (id: string) => id.startsWith(XGROUP)
/** The same foldable row for a team of the user's own bots: `xgroup:team/<team>` (an origin never holds a slash). */
const TEAM = `${XGROUP}team/`
export const isTeamId = (id: string) => id.startsWith(TEAM)
export const isExternalBotId = (id: string) => id.startsWith(EXTERNAL_BOT)
export const externalBotId = (bot: { origin: string; id: string }) => `${EXTERNAL_BOT}${bot.origin}:${bot.id}`
/** The connector and bot an `xbot:` row names (an origin never holds a colon). */
export function externalBotOf(id: string): { origin: string; id: string } | undefined {
  const rest = id.slice(EXTERNAL_BOT.length)
  const colon = rest.indexOf(":")
  return isExternalBotId(id) && colon > 0 ? { origin: rest.slice(0, colon), id: rest.slice(colon + 1) } : undefined
}
/** How many hidden projects or sessions one press of a more row reveals. */
export const REVEAL_PAGE = 8
/** Sessions every project and every bot shows before its `+ N more` row: the same for all, so opening one changes no height. */
export const DEFAULT_PREVIEW = 3
export const DEFAULT_RECENT_DAYS = 0
const DAY_MS = 24 * 60 * 60 * 1000
/** The window of `sidebarRecentDays`; 0 days is every age. */
export const recentWindow = (days = DEFAULT_RECENT_DAYS) => days > 0 ? days * DAY_MS : Number.POSITIVE_INFINITY
/** An automatic project count lists at least this many projects, whatever their groups cost in rows. */
const AUTO_MIN_PROJECTS = 6
/** An untitled session whose log holds no more than this many events (created, permission mode) was opened and left alone. */
const UNUSED_EVENTS = 2
/** A row that works or waits for you: its header counts it while it is not drawn, and it keeps its project listed. */
const busyMark = (value: SessionMark) => value === "running" || waitsOnYou(value)

/** The groups at the end of the list: the chats left for later and the ones tucked away (docs/sidebar.md "Later and Tucked away"). */
export const PLACES = [{ place: "later", title: "Later" }, { place: "tucked", title: "Tucked away" }] as const
export type PlaceName = (typeof PLACES)[number]["place"]
const PLACE = "place:"
/** The folding row of a place (also its key in `open`), and the place it names. */
export const placeId = (place: PlaceName) => `${PLACE}${place}`
export const placeOfId = (id: string): PlaceName | undefined => PLACES.find(({ place }) => id === placeId(place))?.place
/** Which of them holds this chat now; undefined while it stands in the list. */
export const awayIn = (session: { archivedAt?: number | null | undefined; later?: unknown }): PlaceName | undefined => (session.archivedAt ?? undefined) !== undefined ? "tucked" : session.later ? "later" : undefined

/** One row of a chat list as it will be drawn: a chat with its place in its family, or the `+ N more` row of a family. */
type ChatRow =
  | { session: MultiSession; depth: number; last: boolean; /** The chats under it at any depth. */ under: readonly MultiSession[]; fold?: "open" | "folded" }
  | { more: string; depth: number; hidden: number; busy: number }
/** Below a chat, a family is at most this deep: what is deeper stands in the last level. */
const FAMILY_LEVELS = 2

type Entry = { line: Line; lead?: Line; id?: string; /** A group heading's title: a held list takes the heading drawn now (its count, its stale mark) instead of the held one. */ heading?: string; fill?: boolean; /** A bot's picture over the cells `col` in from the line's start. */ picture?: { col: number; at: NonNullable<BotIcon["image"]> }; /** A folding header: its ▸/▾ glyph starts `col` cells in from the line's start. */ fold?: { col: number; open: boolean }; /** The row ends in a `+` that starts a chat. */ plus?: boolean; /** The working-sessions chip that ends the row an extension's `sidebar.top` view draws: `col` cells in from the line's start. */ work?: { col: number; width: number }; /** The buttons of the top row, each one a row stop of its own (`id` is the first). */ buttons?: ButtonSpan[] }
type Push = (line: Line, id?: string, picture?: { col: number; at: NonNullable<BotIcon["image"]> }, fold?: { col: number; open: boolean }, extra?: { /** A folded header that holds the open session carries its bar. */ holds?: boolean; plus?: boolean }) => void

export const isGroupId = (id: string) => id.startsWith(GROUP)
export const isBotId = (id: string) => id.startsWith(BOT)
export const groupDirectory = (id: string) => id.slice(GROUP.length)
/** The row under a project's preview: `+ N more` while it is short, `show less` once opened. */
export const isMoreId = (id: string) => id.startsWith(MORE)
export const moreDirectory = (id: string) => id.slice(MORE.length)
/** The row under the last project: `+ N more projects` while the list is cut, `show fewer` once it is whole. */
export const MORE_PROJECTS_ID = MORE_PROJECTS
export const isMoreProjectsId = (id: string) => id === MORE_PROJECTS
export const botName = (id: string) => id.slice(BOT.length)
/** The `+ N more` row under the preview of a bot's chats. */
export const isBotMoreId = (id: string) => id.startsWith(BOT_MORE)
export const botMoreName = (id: string) => id.slice(BOT_MORE.length)
/** The key a bot's chats use in `open` (folded or opened by hand) and `expanded` (whole list); a folder path never starts with it. */
export const botKey = (name: string) => `${BOT}${name}`
/** The same key for a chat host: a bot's name, or the row id of a bot of another app (which already starts with `xbot:`). */
export const hostKey = (host: string) => host.startsWith(EXTERNAL_BOT) ? host : botKey(host)

const plainText = (line: Line) => line.map((span) => span.text).join("")
const baseName = (directory: string) => directory.replace(/\/+$/, "").split("/").pop() || directory
/** The folder's own name, with its parent's when two listed folders share it. */
function groupLabels(directories: readonly string[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const directory of directories) counts.set(baseName(directory), (counts.get(baseName(directory)) ?? 0) + 1)
  return new Map(directories.map((directory) => {
    const parts = directory.replace(/\/+$/, "").split("/").filter(Boolean)
    return [directory, (counts.get(baseName(directory)) ?? 0) > 1 ? parts.slice(-2).join("/") : baseName(directory)]
  }))
}

/**
 * A chat nobody used: no title, no draft, nothing queued, idle, and a log that stops at its first events. The daemon already
 * leaves the structurally empty ones out of the list; this catches the ones a model choice kept alive. They stay in /sessions.
 */
const unused = (session: MultiSession) => !session.title.trim() && !session.draft && session.queued === 0 && session.state === "idle" && !session.paused && session.lifecycle === undefined && session.lastSeq !== undefined && session.lastSeq <= UNUSED_EVENTS

/** The folder's listed sessions in drawing order, without the unused ones (the open session is always kept). */
const live = (sessions: readonly MultiSession[], directory: string, input: MultiInput) => (projectSessions(sessions as readonly SessionSummary[], directory, input.current) as MultiSession[]).filter((session) => session.sessionId === input.current || !hiddenEmpty(session, input))

/**
 * A session this terminal opened within the last day that has taken part since (its activity moved past the one it had when first
 * opened here) is never an empty one, whatever its pushed summary says (a pushed session carries no event count).
 */
const usedHere = (session: MultiSession, input: Pick<MultiInput, "now" | "visits">) => {
  const visit = input.visits?.get(session.sessionId)
  return visit !== undefined && input.now - visit.at <= FRESH_MS && session.updatedAt > visit.updatedAt
}
/** Also a workflow's session at rest: the run lives on /workflows, not as a chat here (the open one still shows). */
const hiddenEmpty = (session: MultiSession, input: Pick<MultiInput, "now" | "visits">) => (unused(session) && !usedHere(session, input)) || restingWorkflow(session as never)

/**
 * The first `limit` sessions in the list's own order, and the ones a person wrote in today (`today`) past them, up to a page of
 * those in all. An open session further down takes the last place of its kind instead of adding a row, so the group is as tall
 * whichever session is open (one of another day adds a row only where every row is of today and they are a page at most); a busy one further down adds none either (its header counts it). `holds`: the
 * session is the open one, or the open one is under it.
 */
function preview(list: readonly MultiSession[], limit: number, holds: (session: MultiSession) => boolean, today: (session: MultiSession) => boolean = () => false): MultiSession[] {
  if (limit < 1) return []
  const first = list.slice(0, limit)
  const chosen = [...first, ...list.slice(limit).filter(today).slice(0, Math.max(0, REVEAL_PAGE - first.filter(today).length))]
  const open = list.find(holds)
  if (!open || chosen.includes(open)) return chosen
  const gives = chosen.findLast((session) => today(session) === today(open)) ?? (chosen.length > REVEAL_PAGE ? chosen.at(-1) : undefined)
  return list.filter((session) => session === open || (session !== gives && chosen.includes(session)))
}

/** The right side of a folding header: how many of its sessions work or wait out of sight, then how many it holds. */
const headerCount = (hiddenBusy: number, total: number): Line => hiddenBusy > 0 ? [{ text: `${hiddenBusy} active`, fg: "warning" }, { text: ` ${total}`, fg: "muted" }] : [{ text: String(total), fg: "muted" }]

/** The `shown` rows plus the next `extra` of the others, in the list's own order. */
function reveal(list: readonly MultiSession[], shown: readonly MultiSession[], extra: number): MultiSession[] {
  const have = new Set(shown.map((session) => session.sessionId))
  let left = extra
  return list.filter((session) => have.has(session.sessionId) || (left > 0 && left-- > 0))
}

/** The folders to list: the opened one first, then the busy ones, then the most recently used up to the cap; `rest` waits behind the more-projects row. */
function directoriesOf(input: MultiInput, { busy, typed, writtenAt }: { busy: (session: MultiSession) => boolean; typed: (session: MultiSession) => boolean; writtenAt: (session: MultiSession) => number }): ReturnType<typeof rankProjects> {
  if (input.scope === "folder") return { shown: [input.directory], rest: [], all: [input.directory], always: new Set([input.directory]) }
  // A sub-agent ranks no folder: it is never a row of one (see `projectSessions`).
  const listed = input.sessions.filter((session) => !session.parentId &&(session.sessionId === input.current || !hiddenEmpty(session, input)))
  return rankProjects({ typed: typed as never, writtenAt: writtenAt as never, sessions: listed, opened: input.directory, now: input.now, count: input.projects?.count || Number.POSITIVE_INFINITY, busy: busy as never, ...(input.rankStamps ? { stamps: input.rankStamps } : {}), isProject: input.projects?.isProject ?? (() => true), ...(input.projects?.eligible ? { eligible: input.projects.eligible } : {}), ...(input.projects?.from ? { from: input.projects.from } : {}), ...(input.projects?.hidden ? { hidden: input.projects.hidden } : {}) })
}

/** Every shown group starts open; a fold or an open by hand wins. */
const isOpen = (input: MultiInput, directory: string) => input.open.get(directory) ?? true

/** The agent a chat's model names, whichever of the agent's own models follows it: `acp:hermes-ana/openai:x` is `acp:hermes-ana`. */
const chatModel = (model: string) => model.startsWith("acp:") ? model.split("/", 1)[0]! : model
/** Whether a session's model reaches this external bot: the model its connector offers, or an agent the user set up that runs the same bot. */
export const reachesBot = (bot: { chat?: string | undefined; also?: readonly string[] | undefined }, model: string) => bot.chat === chatModel(model) || bot.also?.includes(chatModel(model)) === true

/** Which sections draw: the sessions without a bot only stand in for the projects, which hold them already. */
const shown = (input: MultiInput): SidebarSection[] => input.sections.filter((section) => section !== "sessions" || !input.sections.includes("projects")).filter((section) => section !== "bots" || input.bots !== undefined)

/** A linked worktree's sessions list under its main repo: only the sessions whose folder has such a name are copied. */
function canonicalized(input: MultiInput): MultiInput {
  const canonical = input.projects?.canonical
  if (!canonical || input.scope === "folder") return input
  const directory = canonical(input.directory)
  let changed = directory !== input.directory
  const sessions = input.sessions.map((session) => {
    const named = canonical(session.directory)
    if (named === session.directory) return session
    changed = true
    return { ...session, directory: named }
  })
  return changed ? { ...input, directory, sessions } : input
}

type Built = { entries: Entry[]; names: Map<string, string>; starts: Array<{ section: SidebarSection | typeof PLACE; id: string }> }

/** The list as drawn: as it is now, or, while `hold` is given, the rows it held with what each shows now. */
function build(raw: MultiInput): Built {
  const live = buildLive(raw)
  const hold = raw.hold
  if (!hold) return live
  const held = hold.rows as Entry[] | undefined
  if (!held) {
    hold.rows = live.entries
    hold.behind = false
    return live
  }
  const ids = (entries: readonly Entry[]) => entries.map((entry) => entry.id ?? "").join("\n")
  hold.behind = ids(held) !== ids(live.entries)
  // The preview of the list as it is now may leave out a held session that still exists, or add one that was not held: the sessions
  // of every group are then the held ones, so a held row shows its session as it is and a header counts what the held rows hide.
  const heldIds = new Set(held.flatMap((entry) => entry.id !== undefined ? [entry.id] : []))
  const liveIds = new Set(live.entries.flatMap((entry) => entry.id !== undefined ? [entry.id] : []))
  const same = heldIds.size === liveIds.size && [...heldIds].every((id) => liveIds.has(id))
  const current = same ? live : buildLive(raw, heldIds)
  const now = new Map<string, Entry>()
  for (const entry of current.entries) if (entry.id !== undefined && !now.has(entry.id)) now.set(entry.id, entry)
  // A held row that is gone keeps its place, without the selection's fill, until the list is taken again.
  const headings = new Map<string, Entry>()
  for (const entry of current.entries) if (entry.heading !== undefined && !headings.has(entry.heading)) headings.set(entry.heading, entry)
  const entries = held.map((entry): Entry => entry.id === undefined ? (entry.heading !== undefined ? headings.get(entry.heading) ?? entry : entry) : now.get(entry.id) ?? { line: entry.line.map((span) => ({ ...span, fg: "muted" as const, bold: false })), id: entry.id, lead: [{ text: "  " }] })
  const shown = new Set(entries.flatMap((entry) => entry.id !== undefined ? [entry.id] : []))
  return { entries, names: current.names, starts: current.starts.filter((start) => shown.has(start.id)) }
}

/** `only`: the sessions a held list draws; every group lists those instead of its own preview. */
/**
 * Per kept order, what each chat last showed: the time of its last message, how many wait in the queue, and until when (`until`) a message
 * may be one that waited there. Taken back, it started no turn; one that did start is ranked by its turn (`since`). A push tells the queue
 * without the message's time, so that time is then the moment it was seen; the slack covers the daemon noting it just after this terminal.
 */
const QUEUE_SLACK_MS = 1_000
type Held = { human: number; queued: number; until: number }
const heldChats = new WeakMap<Map<string, number>, Map<string, Held>>()
function holdChat(before: Held | undefined, human: number, queued: number, now: number): Held {
  const told = before !== undefined && human !== before.human
  let until = before?.until ?? 0
  if (queued) until = told ? Math.max(until, human + QUEUE_SLACK_MS) : queued > (before?.queued ?? 0) ? now + QUEUE_SLACK_MS : until
  else if (told && human <= until) until = Math.min(until, human + QUEUE_SLACK_MS)
  return { human, queued, until }
}
// A bot-only row can become a full summary (or a partial activity push) on click.
// Keep its original position across those sources until a real turn starts.
function rankedChats(input: MultiInput): MultiInput {
  const ranks = input.chatRanks
  if (!ranks) return input
  const held = heldChats.get(ranks) ?? new Map<string, Held>()
  heldChats.set(ranks, held)
  const present = new Set<string>()
  for (const bot of [...(input.bots?.bots ?? []), ...(input.bots?.external ?? [])]) {
    for (const project of bot.projects ?? []) for (const member of project.sessions) {
      present.add(member.sessionId)
      if (member.orderAt === undefined) continue
      const rank = ranks.get(member.sessionId)
      // At rest, a newer message than the kept place is of a turn whose start was never told here (a lost connection).
      if (rank === undefined || (member.status === "idle" && member.orderAt > Math.max(rank, held.get(member.sessionId)?.until ?? 0))) ranks.set(member.sessionId, member.orderAt)
    }
  }
  const sessions = input.sessions.map(session => {
    if (session.parentId) return session
    const id = session.sessionId
    present.add(id)
    const human = session.lastHumanAt ?? 0
    const before = held.get(id)
    const missed = session.state === "idle" && !session.queued && human > (before?.until ?? 0)
    held.set(id, holdChat(before, human, session.queued ?? 0, input.now))
    const rank = Math.max(ranks.get(id) ?? sessionOrderAt(session), session.since ?? 0, session.backAt ?? 0, missed ? human : 0)
    ranks.set(id, rank)
    return rank === sessionOrderAt(session) ? session : { ...session, orderAt: rank }
  })
  if (ranks.size > 2000) for (const id of ranks.keys()) if (!present.has(id)) { ranks.delete(id); held.delete(id) }
  return { ...input, sessions }
}

function buildLive(raw: MultiInput, only?: ReadonlySet<string>): Built {
  const recentView = !!(raw.recent && raw.tabStyle && !raw.icons && !raw.activeOnly && !raw.newChatLabel && raw.newChat !== "row" && (raw.buttons ?? SIDEBAR_BUTTONS_DEFAULT) === SIDEBAR_BUTTONS_DEFAULT
    // An extension's top row stands where the tabs are: with no All to go back to, Recent filters nothing.
    && !raw.top?.({ label: "", style: "button", working: 0, waiting: 0, spinner: "", selected: false, showWorking: false, active: 0, activeOnly: false }, { width: (raw.width ?? SIDEBAR_WIDTH) - 1 - PAD_X - 2 }))
  const whole = rankedChats(canonicalized(recentView ? { ...raw, activeOnly: true } : raw))
  // What is tucked away or waits in Later stands in its group at the end, nowhere else.
  const input: MultiInput = whole.sessions.some(isAway) ? { ...whole, sessions: whole.sessions.filter((session) => !isAway(session)) } : whole
  const g = input.glyphs ?? glyphs()
  const mk = marksFor(input.ascii)
  const inner = (input.icons ? ICON_SIDEBAR_WIDTH : input.width ?? SIDEBAR_WIDTH) - 1 - PAD_X - 2
  const picked = input.focused ? input.selected ?? input.current : undefined
  const unread = new Set(input.unread ?? [])
  const botOf = new Map<string, string>()
  for (const bot of input.bots?.bots ?? []) for (const project of bot.projects) for (const member of project.sessions) botOf.set(member.sessionId, bot.name)
  // The chats of a bot of another app are sessions on a model that reaches it: the row id names the host, as a bot's name does for its own.
  const externalHost = new Map<string, string>()
  for (const external of input.bots?.external ?? []) {
    for (const model of [external.chat, ...(external.also ?? [])]) if (model) externalHost.set(model, externalBotId(external))
    for (const project of external.projects ?? []) for (const member of project.sessions) botOf.set(member.sessionId, externalBotId(external))
  }
  // A chat of a bot lives under its bot: the project lists, their counts and their ranking leave it out (/sessions still lists it).
  const botNames = new Set((input.bots?.bots ?? []).map((bot) => bot.name))
  /** The host of a chat: a bot's name or an external bot's row id, from the report, the terminal's own note, the agent, or the chat model. */
  const hostOf = (session: MultiSession): string | undefined => botOf.get(session.sessionId) ?? input.chatBots?.get(session.sessionId) ?? (session.agent !== undefined && botNames.has(session.agent) ? session.agent : undefined) ?? (session.model ? externalHost.get(chatModel(session.model.model)) : undefined)
  const ofBot = (session: MultiSession) => hostOf(session) !== undefined
  const known = new Map(whole.sessions.map((session) => [session.sessionId, session]))
  const sections = shown(input)
  const botsShown = sections.includes("bots") && (botNames.size > 0 || externalHost.size > 0 || (input.chatBots?.size ?? 0) > 0)
  const typedUnder = typedFamilies<MultiSession>({ sessions: input.sessions, known, typed: (session) => typedWithin(session, input.now, recentWindow(input.recentDays)), away: isAway })
  const probe = input.projects
  const projects = recentView && probe?.recentHome ? { ...probe, eligible: (directory: string) => probe.eligible?.(directory) === true || probe.recentHome?.(directory) === true } : probe
  /** Whether the list has a place for a session of its own: under its bot, or in a folder the list draws. */
  const stands = (session: MultiSession): boolean => {
    if (session.parentId || (session.sessionId !== input.current && hiddenEmpty(session, input))) return false
    if (botsShown && ofBot(session)) return true
    if (!sections.includes("projects")) return sections.includes("sessions") && session.directory === input.directory
    // The icons column draws the opened folder only, whatever the list's scope is.
    return input.scope === "folder" || input.icons ? session.directory === input.directory : !projects || projectListsSession({ session, opened: input.directory, now: input.now, isProject: projects.isProject, eligible: projects.eligible, hidden: projects.hidden, typed: () => typedUnder.has(session.sessionId) })
  }
  /** Whether a family can hang from this session: it stands in the list, or under one that does. */
  const drawn = new Map<SessionId, boolean>()
  const canHold = (id: SessionId): boolean => {
    const asked = drawn.get(id)
    if (asked !== undefined) return asked
    // A cycle answers for itself: no.
    drawn.set(id, false)
    const session = known.get(id)
    const above = session?.launchedBy ?? session?.parentId
    const holds = session === undefined ? botsShown && botOf.has(id) : !isAway(session) && (stands(session) || (above !== undefined && canHold(above)))
    drawn.set(id, holds)
    return holds
  }
  // The icons column has no families: a chat started from another one is told on that one's icon.
  /** A chat of one of the user's bots that another bot, or no bot, started stands under its own bot: that is who works on it. */
  const underOwnBot = (session: MultiSession): boolean => {
    if (!botsShown || session.parentId || session.launchedBy === undefined) return false
    const host = hostOf(session)
    if (host === undefined || !botNames.has(host)) return false
    const starter = known.get(session.launchedBy)
    return (starter ? hostOf(starter) : botOf.get(session.launchedBy)) !== host
  }
  const families = familiesOf(input.sessions, (id, child) => !underOwnBot(child) && canHold(id))
  const byHost = new Map<string, MultiSession[]>()
  for (const session of input.sessions) {
    if (families.attached.has(session.sessionId)) continue
    const host = hostOf(session)
    if (host === undefined) continue
    const chats = byHost.get(host)
    if (chats) chats.push(session)
    else byHost.set(host, [session])
  }
  // What a sub-agent answers is for the chat that started it, so its end is never a reply to read.
  const mark = (session: MultiSession) => sessionMark(session as never, unread.has(session.sessionId) && session.sessionId !== input.current && !session.parentId)
  const isBusy = (session: MultiSession) => busyMark(mark(session))
  const familyOf = (session: MultiSession): MultiSession[] => [session, ...families.under(session.sessionId)]
  /** Whether a person wrote within `ms` in the session or in one under it: its row stands for all of them. */
  const typedIn = (session: MultiSession, ms: number) => familyOf(session).some((member) => typedWithin(member, input.now, ms))
  /** By folder, what a person wrote in its chats that stand under another chat: `at` as they typed it, `order` by its place in the lists. */
  let writtenElsewhere: Map<string, { at: number; order: number }> | undefined
  const elsewhere = (directory: string) => {
    if (!writtenElsewhere) {
      writtenElsewhere = new Map()
      for (const member of input.sessions) {
        if (member.parentId || member.lastHumanAt === undefined || !families.attached.has(member.sessionId)) continue
        const held = writtenElsewhere.get(member.directory)
        writtenElsewhere.set(member.directory, { at: Math.max(held?.at ?? 0, member.lastHumanAt), order: Math.max(held?.order ?? 0, sessionOrderAt(member)) })
      }
    }
    return writtenElsewhere.get(directory)
  }
  /** Whether a person wrote within `ms` in a chat of the folder that stands under another one: it counts for the project of both. */
  const typedElsewhere = (directory: string, ms: number) => typedWithin({ lastHumanAt: elsewhere(directory)?.at }, input.now, ms)
  /** The session is the open one, or the open one is under it. */
  const holds = (session: MultiSession) => session.sessionId === input.current || families.under(session.sessionId).some((member) => member.sessionId === input.current)
  const keep = (session: MultiSession) => !input.activeOnly || holds(session) || familyOf(session).some((member) => {
    const state = mark(member)
    const visit = input.visits?.get(member.sessionId)
    // Visits are this terminal's own and end with it; what a person wrote comes with the session, so Recent is still there after a restart.
    const at = member.lastHumanAt
    const conversation = at === undefined || member.parentId ? 0 : !recentView ? sessionActivityAt(member)
      : Number.isFinite(at) && at <= input.now + RECENT_CLOCK_SKEW_MS ? Math.min(at, input.now) : 0
    const recent = Math.max(visit?.at ?? 0, conversation)
    return state === "unread" || busyMark(state) || (recent > 0 && recent <= input.now && input.now - recent < (recentView ? FRESH_MS : 60 * 60_000))
  })
  const projectInput: MultiInput = botsShown || families.attached.size || input.activeOnly ? { ...input, ...(projects ? { projects } : {}), sessions: input.sessions.filter((session) => !families.attached.has(session.sessionId) && !(botsShown && ofBot(session)) && keep(session)) } : input
  const lastUsed = (session: MultiSession) => Math.max(...familyOf(session).map(sessionActivityAt))
  const symbol = (value: SessionMark): Span => markSymbol(value, { g, spinner: input.spinner, blink: input.blink, ascii: input.ascii })
  const names = new Map<string, string>()
  const entries: Entry[] = []
  const lead = (id: string): Line => id === input.current ? [{ text: "▌", fg: "primary" }, { text: " " }] : id === picked ? [{ text: mk.pick, fg: "muted" }, { text: " " }] : [{ text: "  " }]
  const starts: Built["starts"] = []
  let inSection: Built["starts"][number]["section"] | undefined
  const quiet = input.style === "quiet" && !input.icons
  const push: Push = (line, id, picture, fold, extra) => {
    if (id !== undefined && inSection && !starts.some((start) => start.section === inSection)) starts.push({ section: inSection, id })
    // Quiet: the open session's row is filled while the keyboard is elsewhere; the keyboard's row takes the fill while it is in the list, so only one row is ever filled.
    const selected = id !== undefined && (id === picked || (quiet && !input.focused && id === input.current))
    entries.push({ line, ...(id !== undefined ? { id, lead: extra?.holds && id !== picked ? [{ text: "▌", fg: "primary" }, { text: " " }] : lead(id) } : { lead: [{ text: "  " }] }), ...(selected ? { fill: true } : {}), ...(picture ? { picture } : {}), ...(fold ? { fold } : {}), ...(extra?.plus ? { plus: true } : {}) })
  }
  /** The `+` that ends a row a chat can be started from; its cells (and the blank before the rule) are the row's own hit zone. */
  const plus: Line = [{ text: " +", fg: "muted" }]
  /** Quiet: a bot's or external bot's `+` shows (and takes clicks) only while the keyboard is on it, a project's always; classic: on every row that can start a chat. */
  const plusFor = (_id: string): { line: Line; on: boolean } => ({ line: plus, on: true })
  let tabRule: Line | undefined
  const blankBetween = () => { if (entries.length && entries.at(-1)?.line !== tabRule) entries.push({ line: [] }) }
  const nerd = !input.ascii && glyphModeOf(g) === "nerd"
  const heading = (title: string, count: number, stale = false, loading = false) => {
    const prefix = !nerd ? "" : title === "Bots" ? "\u{f06a9} " : title === "Projects" ? "\uf07b " : ""
    push(spread([{ text: prefix + title, fg: "muted" }], [...(stale ? [{ text: "stale ", fg: "warning" as const }] : loading ? [{ text: "loading ", fg: "muted" as const }] : []), { text: String(count), fg: "muted" }], inner))
    entries.at(-1)!.heading = title
  }
  /** `slot` names the picture for the image layer when the terminal draws images: one per row. */
  const icon = (bot: { name: string; state?: BotState; identity: { shape?: never; color?: never } | BotListReport["bots"][number]["identity"] }, slot: string) => botIcon({ name: bot.name, shape: bot.identity.shape, color: bot.identity.color, ascii: input.ascii, state: bot.state, ...(input.faces ? { faces: { ...input.faces, slot: `${input.faces.slot}:${slot}` } } : {}) })
  /**
   * The one shape of a chat's row, under a project or under a bot: its mark, its title and its time, each in the same column in both
   * sections. `placed` is a bot's list, whose chats come from every folder: the folder's name stands muted before the time, only when
   * it and the title both fit whole.
   */
  const sessionRows = (list: readonly ChatRow[], indent: string, placed = false) => {
    const directories: string[] = []
    for (const row of list) {
      // A child hangs from its chat by a short branch; its own children, one step further in.
      const branch = row.depth === 0 ? indent : `${indent}${"  ".repeat(row.depth - 1)}${"more" in row || row.last ? mk.branchLast : mk.branch} `
      if ("more" in row) {
        push(spread([{ text: branch, fg: "muted" }, { text: row.hidden > 0 ? `${quiet ? "" : "+ "}${row.hidden} more` : "show less", fg: "muted", bold: row.more === picked }], row.busy ? [{ text: `${row.busy} active`, fg: "warning" }] : [], inner), row.more)
        continue
      }
      const { session, depth, fold } = row
      const own = mark(session)
      // A folded family is told on its chat's row: its mark moves while one of them works.
      let value = own
      let count = 0
      if (input.icons || fold === "folded") {
        const priority = (m: SessionMark) => waitsOnYou(m) ? 4 : m === "error" ? 3 : m === "running" ? 2 : m === "unread" ? 1 : 0
        if (priority(own)) count++
        for (const member of row.under) {
          const next = mark(member)
          if (priority(next) > priority(value)) { value = next; count = 1 }
          else if (priority(next) && priority(next) === priority(value)) count++
        }
      }
      names.set(session.sessionId, session.title || "Untitled session")
      if (input.icons) {
        push([{ ...symbol(value), text: `${symbol(value).text} ` }], session.sessionId)
        continue
      }
      directories[depth] = session.directory
      const current = session.sessionId === input.current
      const idle = value === "idle" || value === "settled" || value === "queued"
      // A running row counts up from its turn's start (the tick that moves its spinner redraws it); the others show their age.
      // One in Later shows when it comes back.
      const age = session.later ? untilLabel(input.now, session.later.until) : own === "running" && session.since !== undefined && input.now >= session.since ? elapsedLabel(input.now - session.since) : relativeTime(input.now, sessionActivityAt(session))
      const linked = (chat: MultiSession) => (chat as SessionSummary).pr ?? chat.lifecycle?.pr
      let pr = linked(session)
      if (!pr && fold === "folded") for (const child of row.under) {
        pr = linked(child)
        if (pr) break
      }
      // Compacting takes the time's place, and the sub-agents at work follow it (`↳2`), as in the one-folder list.
      const clock: Span = isCompacting(session) ? { text: "compacting", fg: "info" } : { text: age, fg: "muted" }
      // Quiet: a remote chat is one `@` before its age; its hub's name is in the top bar once it is open.
      const remote: Line = !quiet ? hubBadge(session) : session.hub ? [hubSign(input.ascii)] : []
      // Folded, the row counts the chats under it, in the color of the most urgent; open, they are right there. With no row of theirs, the count of its sub-agents at work stands.
      const kids: Line = fold === "folded" ? [{ text: ` ${mk.child}${row.under.length}`, fg: row.under.some((member) => waitsOnYou(mark(member))) ? "warning" : row.under.some(isBusy) ? "primary" : "muted" }] : fold === "open" ? [] : agentsSpans(session, input.ascii)
      if (count > 1) kids.unshift({ text: ` ${count}`, fg: symbol(value).fg ?? "muted" })
      const metaOf = (withNumber: boolean): Line => quiet ? [...goalMark(session, input.ascii), ...remote, clock, ...kids, ...(pr ? prSpans(pr, withNumber) : [])] : [...goalMark(session, input.ascii), clock, ...remote, ...kids, ...(pr ? prSpans(pr, withNumber) : [])]
      const used = textWidth(branch) + 2
      // The PR state word keeps its place; when the title would be left with under ten cells the number goes first.
      const meta = pr && inner - used - lineWidth(metaOf(true)) - 2 < 10 ? metaOf(false) : metaOf(true)
      // A chat started in another folder than the one it hangs from says which; its title gives way for it.
      const elsewhere = depth > 0 && session.directory !== directories[depth - 1] ? truncateName(baseName(session.directory), 12) : ""
      const free = Math.max(4, inner - used - lineWidth(meta) - 2)
      const away = elsewhere && free - textWidth(elsewhere) - 2 >= 8 ? elsewhere : ""
      const titleRoom = away ? free - textWidth(away) - 2 : free
      const strong = current || session.sessionId === picked
      const original = rowLabel(session, { untitled: "Untitled session", marker: "Draft", ascii: input.ascii })
      // Only this day's daily chat is "Today"; an earlier day's keeps the title that dates it.
      const label = recentView && session.today && !((session.createdAt ?? input.now) < new Date(input.now).setHours(0, 0, 0, 0)) ? { ...original, text: "Today" } : original
      // Quiet: titles read in the body color and break at a word; classic: idle titles are muted and cut at the cell.
      const title = quiet
        ? labelSpans({ ...label, text: truncateWords(label.text, titleRoom - (label.glyph ? textWidth(`${label.glyph} `) : label.marker ? textWidth(`${label.marker} · `) : 0)) }, titleRoom, { fg: strong || !idle ? "text" : "body", bold: strong })
        : labelSpans(label, titleRoom, { fg: strong || !idle ? "text" : "muted", bold: strong })
      const folder = placed && depth === 0 && (input.projects?.eligible?.(session.directory) ?? true) ? baseName(session.directory) : ""
      const named: Line = away ? [{ text: `${away}  `, fg: "muted" }] : folder && lineWidth(title) + textWidth(folder) + 2 <= titleRoom && !plainText(title).endsWith("…") ? [{ text: `${folder}  `, fg: "muted" }] : []
      // Quiet: an idle row has no mark at all; only a state worth seeing (working, waiting, unread, failed) takes the cell.
      const markCells: Span = quiet && (value === "idle" || value === "settled") ? { text: "  " } : { ...symbol(value), text: `${symbol(value).text} ` }
      // The arrow of a folded family takes the cells before the mark, which an open one leaves blank (a click there folds it).
      const before: Span = fold === "folded" && depth === 0 && indent ? { text: `${indent.slice(0, -2)}${mk.fold} `, fg: "muted" } : { text: branch, fg: "muted" }
      push(spread([before, markCells, ...title], [...named, ...meta], inner), session.sessionId, undefined, fold ? { col: Math.max(0, textWidth(branch) - 2), open: fold === "open" } : undefined, { holds: fold === "folded" && !current && row.under.some((member) => member.sessionId === input.current) })
    }
  }

  /**
   * The rows of a list of chats with their families: the children of each under it, newest first, the first few and any that waits for
   * you or holds the open session, then one `+ N more`. Sub-agents contribute to parent activity, not navigation rows.
   */
  const plan = (list: readonly MultiSession[], from: Families<MultiSession> = families): ChatRow[] => {
    const rows: ChatRow[] = []
    const add = (session: MultiSession, depth: number, last: boolean, inFolded: boolean) => {
      const id = session.sessionId
      const under = from.under(id)
      const active = input.activeOnly && from === families
      const children = input.icons || depth === FAMILY_LEVELS ? [] : depth === FAMILY_LEVELS - 1 ? under : from.childrenOf(id)
      // A sub-agent has no row; the chats it started take its place.
      const chats = (list: readonly MultiSession[]): MultiSession[] => list.flatMap((kid) => kid.parentId ? (children === under ? [] : chats(from.childrenOf(kid.sessionId))) : [kid])
      const kids = chats(children).filter((kid) => !active || keep(kid))
      const key = familyKey(id)
      const any = (kid: MultiSession, match: (member: MultiSession) => boolean) => match(kid) || from.under(kid.sessionId).some(match)
      const asks = (kid: MultiSession) => any(kid, (member) => waitsOnYou(mark(member)))
      const open = !inFolded && (input.open.get(key) ?? (active || under.some((member) => !member.parentId || isBusy(member))))
      const extra = input.expanded?.has(key) === true ? Number.POSITIVE_INFINITY : input.revealed?.get(key) ?? 0
      // Chosen as a project's preview is: the first ones, those a person wrote in today up to a page, and the open one in the last place of its kind.
      const family = (kid: MultiSession) => [kid, ...from.under(kid.sessionId)]
      // At the last step the chats under a child stand beside it: the row that holds the open one is the nearest to it, and each answers for what was written in itself.
      const holder = kids.filter((kid) => any(kid, (member) => member.sessionId === input.current)).map((kid) => ({ kid, size: from.under(kid.sessionId).length })).sort((a, b) => a.size - b.size)[0]?.kid
      const today = (kid: MultiSession) => (children === under ? [kid] : family(kid)).some((member) => typedWithin(member, input.now, FRESH_MS))
      const chosen = new Set(only || !open ? [] : active ? kids : preview(kids, FAMILY_PREVIEW, (kid) => kid === holder, today))
      const first = kids.filter((kid) => only ? any(kid, (member) => only.has(member.sessionId)) : chosen.has(kid) || asks(kid))
      // A page reveals that many of the ones not shown already, so pressing the row always brings some.
      const seen = only || !open ? first : reveal(kids, first, extra)
      rows.push({ session, depth, last, under, ...(kids.length && !inFolded ? { fold: open ? "open" as const : "folded" as const } : {}) })
      const hidden = kids.length - seen.length
      const more = open && (hidden > 0 || (!active && extra > 0 && kids.length > FAMILY_PREVIEW))
      for (const [at, kid] of seen.entries()) add(kid, depth + 1, at === seen.length - 1 && !more, !open)
      if (more) {
        const drawnKids = new Set(seen)
        rows.push({ more: `${MORE}${key}`, depth: depth + 1, hidden, busy: kids.filter((kid) => !drawnKids.has(kid) && any(kid, isBusy)).length })
      }
    }
    for (const session of list) add(session, 0, false, false)
    return rows
  }

  /** A bot's chats in every folder, newest first: what the daemon reports for it, plus the listed sessions that belong to it. `host` is the bot's name or the external bot's row id. */
  const chatsOf = (host: string, projects: BotListReport["bots"][number]["projects"]): MultiSession[] => {
    const found = new Map<string, MultiSession>()
    for (const project of projects) for (const member of project.sessions) found.set(member.sessionId, known.get(member.sessionId) ?? { sessionId: member.sessionId, title: member.title, state: (member.status === "running" ? "generating" : member.status.startsWith("waiting_") ? "waiting_approval" : "idle") as MultiSession["state"], queued: 0, updatedAt: member.updatedAt, ...(member.orderAt !== undefined ? { orderAt: member.orderAt } : {}), directory: input.projects?.canonical?.(project.directory) ?? project.directory })
    for (const session of byHost.get(host) ?? []) if (!found.has(session.sessionId)) found.set(session.sessionId, session)
    if (input.chatRanks) for (const [id, row] of found) {
      const rank = input.chatRanks.get(id) ?? sessionOrderAt(row)
      input.chatRanks.set(id, rank)
      if (rank !== sessionOrderAt(row)) found.set(id, { ...row, orderAt: rank })
    }
    return [...found.values()].filter((session) => !isAway(session) && !families.attached.has(session.sessionId) && (session.sessionId === input.current || !hiddenEmpty(session, input)) && keep(session)).sort((a, b) => sessionOrderAt(b) - sessionOrderAt(a) || a.sessionId.localeCompare(b.sessionId))
  }
  /**
   * A bot's own row, shaped as a project's: the fold arrow, its icon and name, then its state, how many chats it has here and the `+`.
   * The name is never cut while the state's word can give way to its mark alone.
   */
  const botRow = ({ id, name, made, state, origin = "", total, open, holds, pickable, branch = "" }: { /** In a team, the tree's sign before the row; the fold arrow then stands on its line. */ branch?: string; id: string; name: string; made: BotIcon; state: ShownState; origin?: string; total: number; /** Absent, the bot has nothing to fold. */ open?: boolean | undefined; holds?: boolean; /** False for a bot that cannot be chatted with: a plain line. */ pickable: boolean }) => {
    const fold: Span = { text: `${branch}${open === undefined ? branch ? mk.rule : " " : open ? mk.unfold : mk.fold} `, fg: "muted" }
    const iconCells: Span = { text: input.ascii ? `${made.text} ` : made.text, fg: made.fg }
    const ends = pickable ? plusFor(id) : { line: [], on: false }
    const rightOf = (word: boolean): Line => [{ text: `${botStateMark(state, mk)}${word ? ` ${STATE_WORD[state]}` : ""}`, fg: STATE_FG[state] }, ...(total ? [{ text: `  ${total}`, fg: "muted" as const }] : []), ...ends.line]
    const roomOf = (right: Line) => inner - lineWidth([fold, iconCells]) - lineWidth(right) - 2
    const compact: Line = [...(state === "idle" ? [] : [{ text: STATE_WORD[state], fg: STATE_FG[state] }]), ...ends.line]
    const right = quiet ? compact : textWidth(name) <= roomOf(rightOf(true)) ? rightOf(true) : rightOf(false)
    const room = roomOf(right)
    const from = origin && textWidth(name) + textWidth(origin) + 2 <= room ? [{ text: `  ${origin}`, fg: "muted" as const }] : []
    push(spread([fold, iconCells, { text: wholeParts(name, Math.max(3, room)), fg: pickable ? "text" : "muted", bold: pickable && (quiet || open === true || id === picked) }, ...from], right, inner), pickable ? id : undefined, made.image ? { col: lineWidth([fold]), at: made.image } : undefined, open === undefined ? undefined : { col: textWidth(branch), open }, { holds: holds === true, plus: ends.on })
  }
  /** The chats under a bot's open row: the same preview and `+ N more` row as a project's group. */
  const botChats = (host: string, chats: readonly MultiSession[], indent = "  ") => {
    const key = hostKey(host)
    const limit = input.activeOnly ? chats.length : input.previewCount ?? DEFAULT_PREVIEW
    const more = input.expanded?.has(key) === true ? Number.POSITIVE_INFINITY : input.revealed?.get(key) ?? 0
    const collapsed = preview(chats, limit, holds)
    const rows = only ? chats.filter((session) => only.has(session.sessionId)) : more > 0 ? reveal(chats, collapsed, more) : collapsed
    sessionRows(plan(rows), indent, true)
    const hidden = chats.length - rows.length
    if (hidden > 0 || (more > 0 && chats.length > limit)) {
      const id = `${BOT_MORE}${host}`
      push([{ text: `${indent}  `, fg: "muted" }, { text: hidden > 0 ? `${quiet ? "" : "+ "}${hidden} more` : "show less", fg: "muted", bold: id === picked }], id)
    }
  }
  const holdsOpen = (chats: readonly MultiSession[]) => chats.some(holds)

  /**
   * A bot of another app. It starts open when it works or was used in the last day, folded otherwise. Its rows are what it does in its own
   * app (read-only, the running ones first, then the newest it finished while there is room) and its chats here.
   */
  const externalBot = (external: ExternalBotInfo, startsOpen: boolean) => {
    const id = externalBotId(external)
    const identity = external.identity ?? { origin: external.origin }
    const chats = chatsOf(id, external.projects ?? [])
    // The task its app says it is on comes first when no running session carries its name.
    const doing = external.doing?.title && !external.activity?.some((session) => session.title?.trim() === external.doing!.title) ? external.doing : undefined
    const running = (external.activity ?? []).slice(0, doing ? ACTIVITY_ROWS - 1 : ACTIVITY_ROWS)
    const left = ACTIVITY_ROWS - running.length - (doing ? 1 : 0) - chats.length
    const rows = [...running.map((session) => ({ session, live: true })), ...(input.activeOnly || left <= 0 ? [] : (external.recent ?? []).slice(0, left)).map((session) => ({ session, live: false }))]
    const open = chats.length || rows.length || doing ? input.open.get(id) ?? startsOpen : undefined
    names.set(id, external.name)
    // An imported bot keeps its glyph: no picture is made for it.
    botRow({ id, name: external.name, made: botIcon({ name: external.name, shape: identity.shape, color: identity.color, ascii: input.ascii }), state: shownState(external), total: chats.length, open, holds: open === false && holdsOpen(chats), pickable: external.chat !== undefined })
    if (!open) return
    const appRow = (lead: Span, title: string, at: number | undefined, id?: string) => {
      const age: Line = at !== undefined ? [{ text: relativeTime(input.now, at), fg: "muted" }] : []
      const room = Math.max(4, inner - 4 - lineWidth(age) - 2)
      push(spread([{ text: "  " }, lead, { text: quiet ? truncateWords(title, room) : truncateEnd(title, room), fg: lead.fg === "primary" || id !== undefined && id === picked ? "text" : "muted", bold: id !== undefined && id === picked }], age, inner), id)
    }
    const spinning: Span = { text: `${input.spinner || g.running} `, fg: "primary" }
    if (doing) appRow(spinning, doing.title!, doing.since)
    for (const { session, live } of rows) {
      const title = session.title?.trim() || (session.source ? `${session.source} session` : "session")
      const rowId = externalActivityId(external, session.id)
      names.set(rowId, title)
      appRow(live ? spinning : { text: `${mk.bullet} `, fg: "muted" }, title, session.activeAt ?? session.startedAt ?? input.now, rowId)
    }
    if (chats.length) botChats(id, chats)
  }

  // The projects in rank order, worked out once per build: the top row's numbers and the projects section read them.
  let rankedOnce: ReturnType<typeof directoriesOf> | undefined
  /** The chats of each folder in drawing order: the sessions are split by folder once, not read whole again for every project. */
  let byFolder: Map<string, MultiSession[]> | undefined
  const drawnOf = new Map<string, MultiSession[]>()
  const chatsIn = (directory: string): MultiSession[] => {
    if (!byFolder) {
      byFolder = new Map()
      for (const session of projectInput.sessions) {
        const held = byFolder.get(session.directory)
        if (held) held.push(session)
        else byFolder.set(session.directory, [session])
      }
    }
    let chats = drawnOf.get(directory)
    if (!chats) drawnOf.set(directory, chats = live(byFolder.get(directory) ?? [], directory, input))
    return chats
  }
  /** Whether the opened folder gets no row: all its chats stand elsewhere, under a bot or under another folder's chat. */
  const openedIsBare = () => !input.activeOnly && input.scope !== "folder" && (botsShown || input.sessions.some((session) => session.directory === input.directory && families.attached.has(session.sessionId))) && chatsIn(input.directory).length === 0
  /** The place a fixed number of projects keeps for the opened folder goes to the next one when that folder gets no row. */
  const roomy = (): MultiInput => projectInput.projects?.count && openedIsBare() ? { ...projectInput, projects: { ...projectInput.projects, count: projectInput.projects.count + 1 } } : projectInput
  /** Beside the bots a project is listed for its own chats: one whose chats are all a bot's (the opened folder too) has no row. */
  const withChats = (ranked: ReturnType<typeof directoriesOf>): ReturnType<typeof directoriesOf> => {
    if (input.activeOnly) {
      const all = ranked.all.filter((directory) => chatsIn(directory).length > 0)
      return { ...ranked, all, shown: all, rest: [] }
    }
    if (!openedIsBare()) return ranked
    const keep = (directory: string) => directory !== input.directory
    return { ...ranked, shown: ranked.shown.filter(keep), rest: ranked.rest.filter(keep), all: ranked.all.filter(keep) }
  }
  const rankedNow = () => (rankedOnce ??= input.icons ? { shown: [input.directory], rest: [] as string[], all: [input.directory], always: new Set([input.directory]) } : withChats(directoriesOf(roomy(), {
    busy: (session) => holds(session) || familyOf(session).some(isBusy),
    typed: (session) => typedIn(session, recentWindow(input.recentDays)) || typedElsewhere(session.directory, recentWindow(input.recentDays)),
    // Each by its own place in the lists, which a message that only waits in the queue does not move.
    writtenAt: (session) => Math.max(elsewhere(session.directory)?.order ?? 0, ...families.under(session.sessionId).map((member) => member.lastHumanAt !== undefined && !member.parentId ? sessionOrderAt(member) : 0)),
  })))
  // The button row: New chat (it opens the folder picker, the open folder first) and whatever else the profile lists.
  if (!input.icons && sections.length) {
    const words = newChatWords(input.newChatLabel)
    names.set(NEW_CHAT_ID, words)
    /** What works and what waits for you now among the sessions the list can show, folded or not: the numbers an extension's `sidebar.top` view is given. */
    const numbers = () => {
      const roots = [
        ...(sections.includes("projects") ? rankedNow().all.flatMap((directory) => chatsIn(directory)) : sections.includes("sessions") ? chatsIn(input.directory) : []),
        ...(botsShown ? input.sessions.filter((session) => ofBot(session) && !families.attached.has(session.sessionId)) : []),
      ]
      const marks = roots.flatMap(familyOf).map(mark)
      return { working: marks.filter((value) => value === "running").length, asking: marks.filter(waitsOnYou).length }
    }
    // An extension's `sidebar.top` view draws the whole row; the first stop stays the one that opens the folder picker.
    const custom = input.top ? (() => {
      const { working, asking } = numbers()
      const told = input.working !== false
      return input.top({ label: words, style: input.newChat === "row" ? "row" : "button", working: told ? working : 0, waiting: told ? asking : 0, spinner: input.spinner || g.running, selected: NEW_CHAT_ID === picked, showWorking: told, active: working + asking, activeOnly: input.activeOnly === true }, { width: inner })
    })() : undefined
    if (custom) {
      push(custom.line, NEW_CHAT_ID)
      if (custom.work) entries.at(-1)!.work = { col: custom.work.from, width: custom.work.to - custom.work.from }
    } else if (input.tabStyle && !raw.activeOnly && !input.newChatLabel && input.newChat !== "row" && (input.buttons ?? SIDEBAR_BUTTONS_DEFAULT) === SIDEBAR_BUTTONS_DEFAULT) {
      const tabs = sidebarTabs(inner, input.tabStyle, !!input.recent, picked, input.ascii)
      push(tabs.line, tabs.spans[0]!.id)
      const row = entries.at(-1)!
      row.buttons = tabs.spans
      delete row.fill
      if (picked && tabs.spans.some(span => span.id === picked)) row.lead = lead(picked)
      tabRule = tabs.rule
      push(tabRule)
    } else {
      const views: ButtonView[] = []
      for (const spec of buttonSpecs(input.buttons ?? SIDEBAR_BUTTONS_DEFAULT)) {
        const icon = (name: string | undefined, fallback: string) => resolveButtonIcon(name ?? fallback, mk, input.ascii)
        if (spec.token === "newChat") views.push({ id: NEW_CHAT_ID, icon: icon(spec.icon, "+"), label: `${spec.label ?? words}${input.newChat === "row" ? "…" : ""}`, lit: false })
        else if (spec.token === "active") {
          const id = buttonId(spec.token)
          const label = spec.label ?? "Active"
          const { working, asking } = numbers()
          const count = working + asking
          views.push({ id, icon: icon(spec.icon, "dot"), label, ...(input.working !== false && count ? { count } : {}), lit: input.activeOnly === true })
          names.set(id, label)
        } else {
          const id = buttonId(spec.token)
          const extension = sidebarButtonExtension(spec.token)
          const model = extension !== undefined ? input.button?.(extension) : undefined
          if (extension !== undefined && !model) continue
          const label = spec.label ?? model?.label ?? actionLabel(spec.token)
          views.push({ id, icon: icon(spec.icon ?? model?.icon, "pick"), label, ...(model?.count !== undefined ? { count: model.count } : {}), lit: model?.lit === true })
          names.set(id, label)
        }
      }
      if (views.length) {
        const { line, spans } = layoutButtons({ buttons: views, picked, width: inner, ascii: input.ascii, quiet: input.newChat === "row" })
        push(line, spans[0]!.id)
        const row = entries.at(-1)!
        row.buttons = spans
        delete row.fill
        // The marker of the keyboard stands at the row's start whichever button holds it.
        if (picked !== undefined && spans.some((span) => span.id === picked)) row.lead = lead(picked)
      }
    }
  }
  const groups = input.icons || (tabRule && input.recent) ? [] : PLACES.flatMap(({ place, title }) => {
    const group = input.places?.[place]
    return group?.count ? [{ place, title, count: group.count, rows: group.rows }] : []
  })
  for (const section of sections) {
    inSection = section
    if (section.startsWith("sidebar:")) {
      // A section an extension draws: its rows under a blank, as plain lines (no row of it can be picked).
      const rows = input.icons ? undefined : input.extension?.(section, { width: inner, height: Math.max(1, input.height - 4) })
      if (rows?.length) {
        blankBetween()
        for (const row of rows) push([...row])
      }
    } else if (section === "bots") {
      const chatsOfBot = (external: ExternalBotInfo) => chatsOf(externalBotId(external), external.projects ?? [])
      const report = input.bots!
      const busyState = (bot: { state: ShownState }) => bot.state === "working" || bot.state === "waiting"
      const liveExternal = (bot: ExternalBotInfo) => busyState(bot) || !!bot.doing?.title || !!bot.activity?.length
      const bots = input.activeOnly ? {
        bots: report.bots.filter((bot) => busyState(bot) || chatsOf(bot.name, bot.projects).length),
        external: report.external.filter((bot) => liveExternal(bot) || chatsOfBot(bot).length),
      } : report
      if (input.activeOnly && !bots.bots.length && !bots.external.length) continue
      blankBetween()
      if (!input.icons) heading("Bots", bots.bots.length + bots.external.length, input.stale?.bots === true || bots.external.some((bot) => bot.stale === true), input.loading?.bots === true)
      if (!bots.bots.length && !bots.external.length && !input.icons) push([{ text: "No bots · /bot new <name>", fg: "muted" }])
      /** `inTeam`: the row hangs from its team's by the tree of the chats' families, and leaves out the team its name repeats. */
      const ownBot = (bot: BotListReport["bots"][number], inTeam?: { last: boolean }) => {
        const id = `${BOT}${bot.name}`
        const name = bot.identity.displayName ?? bot.name
        names.set(id, name)
        const made = icon(bot, id)
        if (input.icons) return push([{ text: input.ascii ? `${made.text} ` : made.text, fg: made.fg }, { text: botStateMark(bot.state, mk), fg: STATE_FG[bot.state] }], id, made.image ? { col: 0, at: made.image } : undefined)
        const chats = chatsOf(bot.name, bot.projects)
        const autoOpen = !quiet || input.activeOnly || busyState(bot) || holdsOpen(chats) || chats.some(chat => isBusy(chat) || mark(chat) === "unread")
        const open = chats.length ? input.open.get(hostKey(bot.name)) ?? autoOpen : undefined
        const prefix = inTeam ? `${bot.identity.team} · ` : ""
        const own = prefix && name.toLowerCase().startsWith(prefix.toLowerCase()) ? name.slice(prefix.length).trim() || name : name
        botRow({ id, name: own, made, state: bot.state, total: chats.length, open, holds: open === false && holdsOpen(chats), pickable: true, ...(inTeam ? { branch: inTeam.last ? mk.branchLast : mk.branch } : { origin: bot.identity.origin }) })
        if (open) botChats(bot.name, chats, inTeam ? `${inTeam.last ? " " : mk.track}  ` : undefined)
      }
      // The bots with no team first, as they come; then each team as one foldable row, by name. The icons column has no room for groups.
      const teams = new Map<string, BotListReport["bots"][number][]>()
      for (const bot of bots.bots) {
        const key = input.icons ? undefined : bot.identity.team?.toLowerCase()
        if (key === undefined) ownBot(bot)
        else teams.set(key, [...(teams.get(key) ?? []), bot])
      }
      for (const [key, members] of [...teams].sort(([a], [b]) => a.localeCompare(b))) {
        const groupId = `${TEAM}${key}`
        const team = members[0]!.identity.team!
        const working = members.filter((bot) => bot.state === "working").length
        // A held list keeps the rows it has: a team that starts or stops working meanwhile neither opens nor folds under the pointer.
        const open = only ? members.some((bot) => only.has(`${BOT}${bot.name}`)) : input.open.get(groupId) ?? (input.activeOnly === true || working > 0)
        names.set(groupId, `${team} bots`)
        // One that waits for you says so before how many work.
        const told: Line = members.some((bot) => bot.state === "waiting") ? [{ text: STATE_WORD.waiting, fg: STATE_FG.waiting }] : working ? [{ text: `${working} ${input.spinner || mk.running}`, fg: STATE_FG.working }] : []
        const count = ` ${mk.sep} ${members.length}`
        const name = truncateName(team, Math.max(1, inner - 3 - textWidth(count) - lineWidth(told)))
        push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: name, fg: "text", bold: open || groupId === picked }, { text: count, fg: "muted" }], told, inner), groupId, undefined, { col: 0, open }, { holds: !open && members.some((bot) => holdsOpen(chatsOf(bot.name, bot.projects))) })
        if (open) for (const [at, bot] of members.entries()) ownBot(bot, { last: at === members.length - 1 })
      }
      // The bots of another app list under one foldable label per origin: folded, only the ones with a chat that works or was active in the last day show.
      const origins = new Map<string, ExternalBotInfo[]>()
      for (const external of input.icons ? [] : bots.external) {
        const key = external.place === "cloud" ? `${external.origin}:cloud` : external.origin
        origins.set(key, [...(origins.get(key) ?? []), external])
      }
      for (const [key, members] of origins) {
        const groupId = `${XGROUP}${key}`
        const place = members.find((external) => external.place)?.place
        const origin = `${members[0]!.origin}${place ? ` · ${place}` : ""}`
        const lately = (external: ExternalBotInfo) => external.state !== "idle" || (external.recent ?? []).some((chat) => input.now - (chat.activeAt ?? chat.startedAt ?? 0) <= DAY_MS) || chatsOfBot(external).some((session) => familyOf(session).some(isBusy) || input.now - lastUsed(session) <= DAY_MS)
        // The account of a whole team has most of its bots used today: those at work always show, the rest by their newest chat.
        const busyBot = (external: ExternalBotInfo) => (input.activeOnly ? liveExternal(external) : external.state !== "idle") || chatsOfBot(external).some((session) => familyOf(session).some(isBusy))
        const usedAt = (external: ExternalBotInfo) => Math.max(0, ...(external.recent ?? []).map((chat) => chat.activeAt ?? chat.startedAt ?? 0), ...chatsOfBot(external).map(lastUsed))
        const used = input.activeOnly ? members : members.filter(lately)
        const busyBots = used.filter(busyBot)
        const recent = input.activeOnly || used.length <= FOLDED_BOTS ? used : [...busyBots, ...used.filter((external) => !busyBot(external)).sort((a, b) => usedAt(b) - usedAt(a)).slice(0, Math.max(0, FOLDED_BOTS - busyBots.length))]
        const open = input.open.get(groupId) ?? false
        // The app is a label like the section's own; its bots are the rows that stand where projects do.
        names.set(groupId, `${origin} bots`)
        const bar = { holds: !open && members.some((external) => !recent.includes(external) && holdsOpen(chatsOfBot(external))) }
        const activeNow: Line = !open && busyBots.length ? [{ text: `${busyBots.length} active `, fg: "warning" }] : []
        push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: truncateName(origin, inner - 14), fg: "muted", bold: groupId === picked }], [...activeNow, { text: String(members.length), fg: "muted" }], inner), groupId, undefined, { col: 0, open }, bar)
        for (const external of open ? members : recent) {
          const chats = chatsOfBot(external)
          externalBot(external, !!input.activeOnly || (quiet ? liveExternal(external) || holdsOpen(chats) || chats.some(chat => isBusy(chat) || mark(chat) === "unread") : lately(external)))
        }
      }
    } else if (section === "projects") {
      const ranked = rankedNow()
      const extra = input.projectsExpanded ? Number.POSITIVE_INFINITY : input.projectsRevealed ?? 0
      // The list is the ranking, newest first: the shown ones and the revealed page of the rest in ranking order, so an old opened folder never goes ahead of newer ones.
      const visible = new Set([...ranked.shown, ...ranked.rest.slice(0, extra)])
      const directories = ranked.all.filter((directory) => visible.has(directory))
      if (input.activeOnly && !directories.length) continue
      const labels = groupLabels(directories)
      if (!input.icons) { blankBetween(); heading("Projects", ranked.shown.length + ranked.rest.length, input.stale?.projects === true, input.loading?.projects === true) }
      else blankBetween()
      if (!directories.length && !input.icons) push([{ text: "No sessions yet", fg: "muted" }])
      // An automatic count fills the height: a group that would not fit is taken back, and with it every plain one after it.
      const auto = !input.icons && input.scope === "all" && input.projects?.count === 0
      // In the automatic count a page reveals projects past the height's cut: this many more are drawn after it.
      let spare = extra
      let revealedPast = 0
      const room = input.height - (input.header === false ? 0 : 2) - 1 - (groups.length ? groups.length + 1 : 0)
      const ownBusy = (session: MultiSession) => familyOf(session).some(isBusy)
      const recentMs = recentWindow(input.recentDays)
      let cutAt = -1
      let listed = 0
      let folded = 0
      for (const [at, directory] of directories.entries()) {
        const list = chatsIn(directory)
        // The opened, busy and used-today folders show past the height cut as they do past the count.
        const forced = input.activeOnly || directory === input.directory || ranked.always.has(directory) || list.some(ownBusy)
        // Quiet, automatic count: past a few folded projects the rest wait behind the more-projects row, so the list never ends in a wall of names.
        const lately = quiet && (forced || list.some((session) => holds(session) || input.now - lastUsed(session) <= FRESH_MS || typedIn(session, Math.min(OPEN_MS, recentMs))) || (list.length > 0 && typedElsewhere(directory, Math.min(OPEN_MS, recentMs))))
        // A project a person wrote in lately never leaves the list by itself: neither the height nor the number of folded ones hides it.
        const stays = forced || list.some((session) => typedIn(session, recentMs)) || (list.length > 0 && typedElsewhere(directory, recentMs))
        if (auto && quiet && cutAt < 0 && !lately && input.open.get(directory) !== true && folded++ >= QUIET_FOLDED_PROJECTS && !stays) cutAt = at
        if (auto && cutAt >= 0 && !stays) {
          if (spare <= 0) continue
          spare--
          revealedPast++
        }
        const rollback = entries.length
        listed++
        // Quiet: a project starts folded unless it holds the open session, is the opened folder, has a session working or waiting, or was used in the last day.
        const open = input.icons || (quiet ? input.open.get(directory) ?? lately : isOpen(input, directory))
        // Every project previews the same number of sessions, the opened one too: opening a session changes no group's height.
        const limit = input.previewCount ?? DEFAULT_PREVIEW
        const expanded = !input.icons && input.expanded?.has(directory) === true
        const more = expanded ? Number.POSITIVE_INFINITY : input.icons ? 0 : input.revealed?.get(directory) ?? 0
        // Sessions older than the window wait behind the more row; the open and pinned ones show at any age.
        const keep = (session: MultiSession) => holds(session) || session.lifecycle?.pinnedAt !== undefined
        const recent = input.icons || recentMs === Number.POSITIVE_INFINITY ? list : list.filter((session) => keep(session) || input.now - Math.max(lastUsed(session), session.backAt ?? 0) <= recentMs)
        const collapsed = input.icons || input.activeOnly ? list : preview(recent, limit, holds, (session) => typedIn(session, FRESH_MS))
        const rows = !open ? [] : only ? list.filter((session) => only.has(session.sessionId)) : more > 0 ? reveal(list, collapsed, more) : collapsed
        const planned = plan(rows)
        if (!input.icons) {
          const id = `${GROUP}${directory}`
          names.set(id, labels.get(directory) ?? baseName(directory))
          const holdsCurrent = holdsOpen(list)
          const drawn = new Set(planned.flatMap((row) => "session" in row ? [row.session.sessionId] : []))
          // The sessions that work or wait without a row of their own (folded, or past the preview) are counted here, never added as rows.
          // A project's header never carries the remote mark: the folder is local even when some of its chats run on a hub, so only those chats' rows are marked.
          const count = headerCount(list.flatMap(familyOf).filter((session) => isBusy(session) && !drawn.has(session.sessionId)).length, list.length)
          const label = labels.get(directory) ?? baseName(directory)
          if (quiet) {
            // The name is the anchor (bold while its sessions show), cut at both ends; the count lines up with the ages under it.
            // A project's `+` stays on every header, so a chat can be started in any folder with the pointer, not only from the keyboard's row.
            const right: Line = [...count, ...plus]
            push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: truncateName(label, inner - lineWidth(right) - 4), fg: "text", bold: open || holdsCurrent || id === picked }], right, inner), id, undefined, { col: 0, open }, { holds: !open && holdsCurrent, plus: true })
          } else {
            const right: Line = [...count, ...plus]
            push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: truncateEnd(label, inner - lineWidth(right) - 4), fg: "text", bold: holdsCurrent || id === picked }], right, inner), id, undefined, { col: 0, open }, { holds: !open && holdsCurrent, plus: true })
          }
        }
        if (open) {
          if (!list.length && !input.icons) push([{ text: "  No sessions yet", fg: "muted" }])
          sessionRows(planned, input.icons ? "" : "  ")
          const hidden = list.length - rows.length
          if (hidden > 0 || (more > 0 && list.length > collapsed.length)) {
            const id = `${MORE}${directory}`
            const shownIds = new Set(rows.map((session) => session.sessionId))
            const recentIds = new Set(recent.map((session) => session.sessionId))
            const older = list.every((session) => shownIds.has(session.sessionId) || !recentIds.has(session.sessionId))
            push([{ text: "    " }, { text: hidden > 0 ? `${quiet ? "" : "+ "}${hidden} ${older ? "older" : "more"}` : "show less", fg: "muted", bold: id === picked }], id)
          }
        }
        if (auto && cutAt < 0 && !stays && at >= AUTO_MIN_PROJECTS && entries.length > room) {
          cutAt = at
          // A revealed page lifts the cut: the group that would have been taken back stays as the first of the page.
          if (spare > 0) { spare--; revealedPast++ }
          else { entries.length = rollback; listed-- }
        }
      }
      // The projects past the cap wait behind one row that opens the whole ranked list (and folds it back).
      const revealedRest = directories.length - ranked.shown.length
      const waiting = ranked.rest.length - revealedRest + (auto ? directories.length - listed : 0)
      const foldable = waiting > 0 || revealedRest + revealedPast > 0
      if (!input.icons && foldable) {
        push([{ text: "  " }, { text: waiting > 0 ? `${quiet ? "" : "+ "}${waiting} more projects` : "show fewer", fg: "muted", bold: MORE_PROJECTS === picked }], MORE_PROJECTS)
      }
    } else {
      const loose = chatsIn(input.directory)
      if (input.activeOnly && !loose.length) continue
      blankBetween()
      if (!input.icons) heading("Sessions", loose.length, false, input.loading?.projects === true)
      if (!loose.length && !input.icons) push([{ text: "No sessions yet", fg: "muted" }])
      sessionRows(plan(loose), "")
    }
  }
  // At the end, folded and counted: the chats left for later and the ones tucked away. A group's chats are asked for when it opens.
  const opened = known.get(input.current as SessionId)
  const openedIn = opened && awayIn(opened)
  for (const [at, { place, title, count, rows }] of groups.entries()) {
    inSection = PLACE
    if (at === 0 || place === "tucked") blankBetween()
    const id = placeId(place)
    const open = input.open.get(id) ?? false
    names.set(id, title)
    const label = nerd && place === "tucked" ? `\uf187 ${title}` : title
    push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: label, fg: "muted", bold: id === picked }], [{ text: String(count), fg: "muted" }], inner), id, undefined, { col: 0, open }, { holds: !open && openedIn === place })
    if (!open) continue
    const held = only ? rows.filter((session) => only.has(session.sessionId)) : rows
    const ids = new Set(held.map((session) => session.sessionId as string))
    const kin = familiesOf(held, (parent) => ids.has(parent))
    sessionRows(plan(held.filter((session) => !kin.attached.has(session.sessionId)), kin), "  ", true)
    const more = `${MORE}${id}`
    if (count > rows.length) push([{ text: "    " }, { text: rows.length ? `${quiet ? "" : "+ "}${count - rows.length} more` : "loading", fg: "muted", bold: more === picked }], more)
  }
  if (!sections.length) {
    push([{ text: "Nothing shown", fg: "muted" }])
    if (!input.icons) push([{ text: "/customize › Sidebar sections", fg: "muted" }])
  }
  return { entries, names, starts }
}

/** The ids the keyboard stops on, in drawing order. */
export function multiStops(input: MultiInput): string[] {
  return build(input).entries.flatMap((entry) => entry.buttons ? entry.buttons.map((button) => button.id) : entry.id !== undefined ? [entry.id] : [])
}

/** The first pickable row of every section that has one, in drawing order: where Tab and Shift+Tab land. */
export function multiSectionStarts(input: MultiInput): string[] {
  return build(input).starts.map((start) => start.id)
}
/** Whether the row folds, as drawn now: `open` or `folded` for a project, a bot or an origin's bots; undefined for a row that does not fold. */
export function multiFoldState(input: MultiInput, id: string): "open" | "folded" | undefined {
  const fold = build(input).entries.find((entry) => entry.id === id)?.fold
  return fold ? (fold.open ? "open" : "folded") : undefined
}

/** The sidebar, exactly `input.height` rows by the width of its kind, every row closed by the rule. */
export function renderMultiSidebar(input: MultiInput): { rows: Line[]; hits: Array<{ row: number; id: string; /** The cells (from the sidebar's left edge) of the ▸/▾ glyph of a folding row. */ fold?: { from: number; to: number }; /** The cells of the `+` that ends a row a chat can be started from. */ plus?: { from: number; to: number }; /** The cells of the working-sessions chip an extension's `sidebar.top` row marks. */ work?: { from: number; to: number }; /** The cells of one button of the top row, from the sidebar's left edge. */ span?: { from: number; to: number } }>; /** The bots' pictures at the sidebar's own row and column; empty unless `faces` was given. */ images: ImagePlacement[] } {
  const g = input.glyphs ?? glyphs()
  const mk = marksFor(input.ascii)
  const width = input.icons ? ICON_SIDEBAR_WIDTH : input.width ?? SIDEBAR_WIDTH
  const inner = width - 1 - PAD_X - 2
  const { entries, names, starts } = build(input)
  const picked = input.focused ? input.selected ?? input.current : undefined
  const unread = new Set(input.unread ?? [])
  // The header's right side counts what works and what waits, over the sessions listed.
  const counts = { running: 0, approval: 0 }
  for (const session of input.sessions) {
    if (isAway(session)) continue
    const value = sessionMark(session as never, unread.has(session.sessionId) && session.sessionId !== input.current)
    if (value === "running") counts.running++
    else if (waitsOnYou(value)) counts.approval++
  }
  // The button row is the list's top row: a title row over it would only take a line.
  const topRow = entries.some((entry) => entry.buttons !== undefined || entry.id === NEW_CHAT_ID)
  // With the All, Recent and Search tabs drawn, Tab goes through them (ui/app/keys.ts).
  const tabbed = entries.some((entry) => entry.buttons?.some((button) => button.id === buttonId("sidebar.all")))
  const chat = picked === undefined ? undefined : [...input.sessions, ...(input.places?.later?.rows ?? []), ...(input.places?.tucked?.rows ?? [])].find((session) => session.sessionId === picked)
  const summary: Line = input.focused ? [{ text: picked !== undefined && (isBotId(picked) || isExternalBotId(picked)) ? "↵ fold n chat o page" : picked !== undefined && isGroupId(picked) ? "↵ fold n new x hide" : picked !== undefined && isExternalGroupId(picked) ? "↵ fold  → prompt" : picked !== undefined && isNewChatId(picked) ? "↵ pick where" : picked !== undefined && placeOfId(picked) ? "↵ fold  → prompt" : picked !== undefined && isButtonId(picked) ? tabbed ? "tab view  ↵ run  → prompt" : "↵ run  → prompt" : picked !== undefined && isExternalActivityId(picked) ? "↵ read  → prompt" : chat ? `x ${isAway(chat) ? "back" : "tuck"} l later u undo${topRow && inner >= 30 ? " → prompt" : ""}` : tabbed ? "tab view  → prompt" : starts.length > 1 ? "tab section  → prompt" : "→ prompt", fg: "muted" }] : counts.running || counts.approval
    ? [...(counts.running ? [{ text: `${input.spinner || g.running} ${counts.running}`, fg: "primary" as const }] : []), ...(counts.running && counts.approval ? [{ text: "  " }] : []), ...(counts.approval ? [{ text: `${g.ask} ${counts.approval}`, fg: "warning" as const }] : [])]
    : [{ text: "← focus", fg: "muted" }]
  const head: Entry[] = input.icons || input.header === false || topRow ? [] : [{ line: spread([{ text: "Sessions", fg: "primary", bold: true }], summary, inner) }, { line: [] }]
  // The icons column names the picked row under the list, since an icon alone does not say who it is.
  const caption = input.icons && picked && names.get(picked) ? wrap(names.get(picked)!, inner).slice(0, 2) : []
  const reserved = caption.length ? caption.length + 1 : 0
  // With no title row the focused list's key hint takes the last row, so focusing the list moves nothing above it.
  const hintRow = topRow && input.focused === true && !input.icons ? 1 : 0
  const room = Math.max(0, input.height - head.length - reserved - hintRow)
  const overflow = entries.length > room
  const shownRoom = overflow ? Math.max(0, room - 1) : room
  const anchor = picked ?? input.current
  const lastOfPicked = entries.findLastIndex((entry) => entry.id === anchor || entry.buttons?.some((button) => button.id === anchor) === true)
  const start = sidebarWindowStart({ total: entries.length, shownRoom, overflow, anchorIndex: lastOfPicked, scroll: input.scroll })
  const windowed = entries.slice(start, start + shownRoom)
  const body: Entry[] = [...head]
  const hits: Array<{ row: number; id: string; fold?: { from: number; to: number }; plus?: { from: number; to: number }; work?: { from: number; to: number }; span?: { from: number; to: number } }> = []
  const images: ImagePlacement[] = []
  for (const entry of windowed) {
    // One cell of margin, the two of the marker, then the cells before the glyph and its space. The `+` zone is the blank before it, the sign and the blank before the rule.
    if (entry.buttons) for (const button of entry.buttons) hits.push({ row: body.length, id: button.id, span: { from: 1 + PAD_X + button.from, to: 1 + PAD_X + button.to } })
    else if (entry.id !== undefined) hits.push({ row: body.length, id: entry.id, ...(entry.fold ? { fold: { from: 1 + PAD_X + entry.fold.col, to: 1 + PAD_X + entry.fold.col + 2 } } : {}), ...(entry.plus ? { plus: { from: 1 + PAD_X + inner - 2, to: 1 + PAD_X + inner + 1 } } : {}), ...(entry.work ? { work: { from: 1 + PAD_X + entry.work.col - 1, to: 1 + PAD_X + entry.work.col + entry.work.width + 1 } } : {}) })
    // One cell of margin, the two of the marker, then the cells before the icon.
    const placed = entry.picture?.at({ row: body.length, col: 1 + PAD_X + entry.picture.col })
    if (placed && body.length < input.height) images.push(placed)
    body.push(entry)
  }
  if (overflow) {
    const hidden = entries.filter((entry, index) => (index < start || index >= start + windowed.length) && entry.id !== undefined).length
    const [up, down] = [mk.up, mk.below]
    body.push({ line: [{ text: `${start > 0 ? `${up} ` : ""}${start + windowed.length < entries.length ? `${down} ` : ""}${hidden} more`, fg: "muted" }] })
  }
  while (body.length < input.height - reserved - hintRow) body.push({ line: [] })
  if (hintRow) body.push({ line: summary })
  if (reserved) body.push({ line: [] }, ...caption.map((text): Entry => ({ line: [{ text, fg: "text", bold: true }] })))
  const rows = body.slice(0, input.height).map(({ line, lead, fill }): Line => {
    const row: Line = [{ text: " " }, ...(lead ?? [{ text: " ".repeat(PAD_X) }]), ...fit(line, inner), { text: " ", fg: "muted" }]
    return [...(fill ? row.map((span) => ({ ...span, bg: "element" as const })) : row), { text: "│", fg: "border" }]
  })
  return { rows, hits, images }
}
