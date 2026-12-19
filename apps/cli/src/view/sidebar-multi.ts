import type { BotListReport, BotState, ExternalBotInfo, SessionSummary } from "@mendcode/protocol"
import { glyphs, marksFor, type ColorName, type Glyphs, type Line, type Span } from "../ui/theme"
import type { ImagePlacement } from "../ui/image-layer"
import type { SidebarTopModel } from "@mendcode/extension-api/views"
import type { SidebarButtonModel } from "@mendcode/extension-api"
import { parseSidebarButtons, sidebarButtonExtension, SIDEBAR_BUTTONS_DEFAULT } from "@mendcode/protocol/wire"
import { layoutButtons, resolveButtonIcon, type ButtonSpan, type ButtonView } from "./sidebar-buttons"
import { botIcon, type BotIcon, type IconFaces } from "./bot-icon"
import { fit, spread } from "./deck"
import { onColor } from "./panel-box"
import { relativeTime, truncateEnd } from "./session-list"
import { botStateMark } from "./bot-state-mark"
import { hubBadge, hubSign, labelSpans, rowLabel, sessionActivityAt, sessionOrderAt } from "./session-label"
import { ACTIVE_TOGGLE_ID, buttonId, isButtonId, ICON_SIDEBAR_WIDTH, markSymbol, projectSessions, restingWorkflow, SIDEBAR_WIDTH, sessionMark, waitsOnYou, type SessionMark } from "./sidebar"
import { agentsSpans, elapsedLabel, isCompacting, prSpans } from "./sidebar-marks"
import { FRESH_MS, rankProjects, type SidebarProjectsFrom } from "./sidebar-projects"
import { sidebarWindowStart, type SidebarScroll } from "./sidebar-window"
import { QUIET_FOLDED_PROJECTS, truncateName, truncateWords, type SidebarStyle } from "./sidebar-quiet"
import type { SidebarSection } from "./tui-profile"
import { lineWidth, textWidth, wrap } from "./wrap"

/**
 * The left sidebar of the experimental bots (docs/agents.md): sections for the projects (the opened folder's sessions, or every
 * folder's as folding groups), the bots, and the opened folder's sessions that belong to no bot; or one narrow column of icons.
 * Loaded by the first frame that needs it, never at start. The classic list (`renderSessionSidebar`) stays as it was.
 *
 * Every row that can be picked has an id: a session's own id, `group:<directory>` or `bot:<name>`.
 */
export type MultiSession = Pick<SessionSummary, "sessionId" | "title" | "state" | "queued" | "updatedAt" | "directory"> & Partial<Pick<SessionSummary, "archivedAt" | "lifecycle" | "draft" | "parentId" | "tool" | "paused" | "lastSeq" | "agent" | "model" | "since" | "pending" | "pendingKind" | "origin" | "lastHumanAt" | "agents" | "compacting" | "named" | "createdAt" | "hub">> & { /** A bot's chat known only from the bot list: where it stands in the order (see `sessionOrderAt`). */ orderAt?: number | undefined }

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
  projects?: { isProject(directory: string): boolean; canonical?(directory: string): string; /** Path-only check (no disk): a folder used in the last day lists as a project even when it is no git root. */ eligible?(directory: string): boolean; /** The most projects listed before `+ N more projects`; 0 fills the sidebar's height. */ count: number; /** `sidebarProjectsFrom`: `you` lists the projects a person typed in first; absent, `all`. */ from?: SidebarProjectsFrom; /** `sidebarHiddenProjects` as a set of canonical folders; never listed, the opened one apart. */ hidden?: ReadonlySet<string> }
  /** Days of activity a project's list reaches back; older sessions wait behind `+ N older`. Absent, `DEFAULT_RECENT_DAYS`; 0 lists every age. */
  recentDays?: number
  /** Each project's rank time, kept between frames (see `rankProjects`); absent, every frame ranks from scratch. */
  rankStamps?: Map<string, number>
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
  chatLook?: ((id: string, session: MultiSession) => { name: string; shape?: import("./bot-icon").BotShape | undefined; color?: import("./bot-icon").BotColor | undefined } | undefined) | undefined
  unread?: readonly string[]
  spinner?: string
  blink?: boolean
  ascii?: boolean
  header?: boolean
  /** How New chat draws: a filled `button` (the default) or the plain `row`. */
  newChat?: "button" | "row"
  /** The Active button's live count and its colored mark (`sidebarWorking`); false keeps it a muted dot with no number. */
  working?: boolean
  /** The buttons on the top row, as the profile's `sidebarButtons` text; absent, `newChat,active`. */
  buttons?: string
  /** What an extension's `ext:<id>` button shows now (`api.sidebarButton`); undefined while none is registered, so the button is left out. */
  button?: ((id: string) => SidebarButtonModel | undefined) | undefined
  /** The list shows only the active sessions (the caller already narrowed `sessions` to them); the Active button is lit. Absent, it is not. */
  activeOnly?: boolean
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
const MORE_PROJECTS = "projects:"
const BOT_CHATS = "botchats:"
const BOT_MORE = "botmore:"
/** A bot of another app (`bot.list` `external`) that a connector can chat with: `xbot:<origin>:<id>`. */
const EXTERNAL_BOT = "xbot:"
/** The foldable row of the bots of one other app: `xgroup:<origin>` (also its key in `open`). */
const XGROUP = "xgroup:"
export const isExternalGroupId = (id: string) => id.startsWith(XGROUP)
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
export const DEFAULT_RECENT_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000
/** An automatic project count lists at least this many projects, whatever their groups cost in rows. */
const AUTO_MIN_PROJECTS = 6
/** An untitled session whose log holds no more than this many events (created, permission mode) was opened and left alone. */
const UNUSED_EVENTS = 2
const STATE_WORD: Record<BotState, string> = { working: "working", idle: "idle", waiting: "waiting", problem: "problem" }
const STATE_FG: Record<BotState, ColorName> = { working: "primary", idle: "muted", waiting: "warning", problem: "error" }
/** A row that works or waits for you: its header counts it while it is not drawn, and it keeps its project listed. */
const busyMark = (value: SessionMark) => value === "running" || waitsOnYou(value)
/** How long a session that stopped working stays in the Active view, drawn idle: a chat that just answered is still one you are using. */
export const ACTIVE_RECENT_MS = 2 * 60 * 60 * 1000
/** A session the Active view lists: working, waiting for you to approve, answer or review, or active within the last ACTIVE_RECENT_MS. */
export const isActiveSession = (session: { archivedAt?: number | undefined; updatedAt?: number | undefined }, now = Date.now()) =>
  session.archivedAt === undefined && (busyMark(sessionMark(session as never, false)) || (session.updatedAt !== undefined && now - session.updatedAt < ACTIVE_RECENT_MS))
/** The most sessions a project shows in the Active view: every active session lists, the preview cut is for the full list. */
export const ACTIVE_PREVIEW = 200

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
/** The row under a bot that folds or opens its chats, and the `+ N more` row under its preview. */
export const isBotChatsId = (id: string) => id.startsWith(BOT_CHATS)
export const botChatsName = (id: string) => id.slice(BOT_CHATS.length)
export const isBotMoreId = (id: string) => id.startsWith(BOT_MORE)
export const botMoreName = (id: string) => id.slice(BOT_MORE.length)
/** The key a bot's chats use in `open` (folded or opened by hand) and `expanded` (whole list); a folder path never starts with it. */
export const botKey = (name: string) => `${BOT}${name}`
/** The same key for a chat host: a bot's name, or the row id of a bot of another app (which already starts with `xbot:`). */
export const hostKey = (host: string) => host.startsWith(EXTERNAL_BOT) ? host : botKey(host)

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
const live = (sessions: readonly MultiSession[], directory: string, input: MultiInput) => (projectSessions(sessions as readonly SessionSummary[], directory, input.current) as MultiSession[]).filter((session) => session.archivedAt === undefined && (session.sessionId === input.current || !hiddenEmpty(session, input)))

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
 * The first `limit` sessions in the list's own order. An open session further down takes the last place instead of adding a row,
 * so the group is as tall whichever session is open; a busy one further down adds none either (its header counts it).
 */
function preview(list: readonly MultiSession[], limit: number, current: string): MultiSession[] {
  const first = list.slice(0, limit)
  const open = list.find((session) => session.sessionId === current)
  return !open || limit < 1 || first.includes(open) ? first : [...first.slice(0, -1), open]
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
function directoriesOf(input: MultiInput, busy: (session: MultiSession) => boolean): ReturnType<typeof rankProjects> {
  if (input.scope === "folder") return { shown: [input.directory], rest: [], all: [input.directory], always: new Set([input.directory]) }
  // A sub-agent ranks no folder: it is never a row of one (see `projectSessions`).
  const listed = input.sessions.filter((session) => session.archivedAt === undefined && !session.parentId && (session.sessionId === input.current || !hiddenEmpty(session, input)))
  return rankProjects({ sessions: listed, opened: input.directory, now: input.now, count: input.projects?.count || Number.POSITIVE_INFINITY, busy: busy as never, ...(input.rankStamps ? { stamps: input.rankStamps } : {}), isProject: input.projects?.isProject ?? (() => true), ...(input.projects?.eligible ? { eligible: input.projects.eligible } : {}), ...(input.projects?.from ? { from: input.projects.from } : {}), ...(input.projects?.hidden ? { hidden: input.projects.hidden } : {}) })
}

/**
 * The sessions the drawn sections can show, folded or not: the projects' (only the folders the list ranks, each without the children
 * listed under a parent), the one folder's, and the bots' chats. The Active button counts these, so its number is the rows Active lists.
 */
function listedSessions({ input, projectInput, sections, ranked, ofBot }: { input: MultiInput; projectInput: MultiInput; sections: readonly SidebarSection[]; ranked: () => ReturnType<typeof directoriesOf>; ofBot: (session: MultiSession) => boolean }): MultiSession[] {
  const listed: MultiSession[] = []
  if (sections.includes("projects")) for (const directory of ranked().all) listed.push(...live(projectInput.sessions, directory, input))
  else if (sections.includes("sessions")) listed.push(...live(projectInput.sessions, input.directory, input))
  if (sections.includes("bots") && projectInput !== input) for (const session of input.sessions) if (session.archivedAt === undefined && ofBot(session)) listed.push(session)
  return listed
}

/** Every shown group starts open; a fold or an open by hand wins. */
const isOpen = (input: MultiInput, directory: string) => input.open.get(directory) ?? true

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

type Built = { entries: Entry[]; names: Map<string, string>; starts: Array<{ section: SidebarSection; id: string }> }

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
function buildLive(raw: MultiInput, only?: ReadonlySet<string>): Built {
  const input = canonicalized(raw)
  const g = input.glyphs ?? glyphs()
  const mk = marksFor(input.ascii)
  const inner = (input.icons ? ICON_SIDEBAR_WIDTH : SIDEBAR_WIDTH) - 1 - PAD_X - 2
  const picked = input.focused ? input.selected ?? input.current : undefined
  const unread = new Set(input.unread ?? [])
  const botOf = new Map<string, { name: string; state: BotState; identity: BotListReport["bots"][number]["identity"] }>()
  for (const bot of input.bots?.bots ?? []) for (const project of bot.projects) for (const member of project.sessions) botOf.set(member.sessionId, { name: bot.name, state: bot.state, identity: bot.identity })
  // The chats of a bot of another app are sessions on its chat model: the row id names the host, as a bot's name does for its own.
  const externalHost = new Map<string, string>()
  for (const external of input.bots?.external ?? []) {
    if (external.chat) externalHost.set(external.chat, externalBotId(external))
    for (const project of external.projects ?? []) for (const member of project.sessions) botOf.set(member.sessionId, { name: externalBotId(external), state: external.state, identity: external.identity ?? { origin: external.origin } })
  }
  // A chat of a bot lives under its bot: the project lists, their counts and their ranking leave it out (/sessions still lists it).
  const botNames = new Set((input.bots?.bots ?? []).map((bot) => bot.name))
  /** The host of a chat: a bot's name or an external bot's row id, from the report, the terminal's own note, the agent, or the chat model. */
  const hostOf = (session: MultiSession): string | undefined => botOf.get(session.sessionId)?.name ?? input.chatBots?.get(session.sessionId) ?? (session.agent !== undefined && botNames.has(session.agent) ? session.agent : undefined) ?? (session.model ? externalHost.get(session.model.model) : undefined)
  const ofBot = (session: MultiSession) => hostOf(session) !== undefined
  const known = new Map(input.sessions.map((session) => [session.sessionId, session]))
  const byHost = new Map<string, MultiSession[]>()
  for (const session of input.sessions) {
    const host = hostOf(session)
    if (host !== undefined) byHost.set(host, [...(byHost.get(host) ?? []), session])
  }
  const projectInput: MultiInput = shown(input).includes("bots") && (botNames.size || externalHost.size || input.chatBots?.size) ? { ...input, sessions: input.sessions.filter((session) => !ofBot(session)) } : input
  const mark = (session: MultiSession) => sessionMark(session as never, unread.has(session.sessionId) && session.sessionId !== input.current)
  const symbol = (value: SessionMark): Span => markSymbol(value, { g, spinner: input.spinner, blink: input.blink, ascii: input.ascii })
  const names = new Map<string, string>()
  const entries: Entry[] = []
  const lead = (id: string): Line => id === input.current ? [{ text: "▌", fg: "primary" }, { text: " " }] : id === picked ? [{ text: mk.pick, fg: "muted" }, { text: " " }] : [{ text: "  " }]
  const starts: Array<{ section: SidebarSection; id: string }> = []
  let inSection: SidebarSection | undefined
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
  const blankBetween = () => { if (entries.length) entries.push({ line: [] }) }
  const heading = (title: string, count: number, stale = false) => { push(spread([{ text: title, fg: "muted" }], [...(stale ? [{ text: "stale ", fg: "warning" as const }] : []), { text: String(count), fg: "muted" }], inner))
    entries.at(-1)!.heading = title
  }
  /** `slot` names the picture for the image layer when the terminal draws images: one per row. */
  const icon = (bot: { name: string; state?: BotState; identity: { shape?: never; color?: never } | BotListReport["bots"][number]["identity"] }, slot: string) => botIcon({ name: bot.name, shape: bot.identity.shape, color: bot.identity.color, ascii: input.ascii, state: bot.state, ...(input.faces ? { faces: { ...input.faces, slot: `${input.faces.slot}:${slot}` } } : {}) })
  /** The icon cells of a session row: the bot's icon, else blanks of the same width. */
  // The icon, then exactly one space: a glyph is its cell and the space, a picture its two cells and the space.
  const pictured = Boolean(input.faces && !input.ascii && input.faces.capability.images && !input.faces.capability.ascii)
  const gap = input.ascii || pictured ? 3 : 2
  const iconSpan = (bot: { name: string; state?: BotState; identity: BotListReport["bots"][number]["identity"] } | undefined, slot: string): { span: Span; image?: NonNullable<BotIcon["image"]> } => {
    if (!bot) return { span: { text: " ".repeat(gap) } }
    const made = icon(bot, slot)
    return { span: { text: input.ascii ? `${made.text} ` : made.text, fg: made.fg }, ...(made.image ? { image: made.image } : {}) }
  }

  /** `iconed` false is a bot's own chat list: every row there is that bot's, so none repeats the icon and none leaves a blank for it. */
  const sessionRows = (list: readonly MultiSession[], indent: string, iconed = true) => {
    const looks = list.map((session) => iconed ? input.chatLook?.(session.sessionId, session) : undefined)
    // Quiet: the icon column is kept only when a row of this list has a bot's icon. The remote mark goes on every remote chat's row and never on a project's header.
    const roomed = iconed && list.some((session, at) => looks[at] !== undefined || botOf.has(session.sessionId))
    for (const [at, session] of list.entries()) {
      const value = mark(session)
      const look = looks[at]
      const bot = look ? { name: look.name, identity: { shape: look.shape, color: look.color, origin: "mendcode" } } : iconed ? botOf.get(session.sessionId) : undefined
      const room = iconed && (input.bots || look) && roomed ? gap : 0
      names.set(session.sessionId, session.title || "Untitled session")
      const made = iconSpan(bot, session.sessionId)
      if (input.icons) {
        const mark: Span = { ...symbol(value), text: `${symbol(value).text} ` }
        push([mark, ...(bot ? [made.span] : [])], session.sessionId, made.image ? { col: lineWidth([mark]), at: made.image } : undefined)
        continue
      }
      const current = session.sessionId === input.current
      const idle = value === "idle" || value === "settled" || value === "queued"
      // A running row counts up from its turn's start (the tick that moves its spinner redraws it); the others show their age.
      const age = value === "running" && session.since !== undefined && input.now >= session.since ? elapsedLabel(input.now - session.since) : relativeTime(input.now, sessionActivityAt(session))
      const pr = session.lifecycle?.pr
      // Compacting takes the time's place, and the sub-agents at work follow it (`↳2`), as in the one-folder list.
      const clock: Span = isCompacting(session) ? { text: "compacting", fg: "info" } : { text: age, fg: "muted" }
      // Quiet: a remote chat is one `@` before its age; its hub's name is in the top bar once it is open.
      const remote: Line = !quiet ? hubBadge(session) : session.hub ? [hubSign(input.ascii)] : []
      const metaOf = (withNumber: boolean): Line => quiet ? [...remote, clock, ...agentsSpans(session, input.ascii), ...(pr ? prSpans(pr, withNumber) : [])] : [clock, ...remote, ...agentsSpans(session, input.ascii), ...(pr ? prSpans(pr, withNumber) : [])]
      const used = indent.length + 2 + room
      // The PR state word keeps its place; when the title would be left with under ten cells the number goes first.
      const meta = pr && inner - used - lineWidth(metaOf(true)) - 2 < 10 ? metaOf(false) : metaOf(true)
      const titleRoom = Math.max(4, inner - used - lineWidth(meta) - 2)
      const strong = current || session.sessionId === picked
      const label = rowLabel(session, { untitled: "Untitled session", marker: "Draft", ascii: input.ascii })
      // Quiet: titles read in the body color and break at a word; classic: idle titles are muted and cut at the cell.
      const title = quiet
        ? labelSpans({ ...label, text: truncateWords(label.text, titleRoom - (label.glyph ? textWidth(`${label.glyph} `) : label.marker ? textWidth(`${label.marker} · `) : 0)) }, titleRoom, { fg: strong || !idle ? "text" : "body", bold: strong })
        : labelSpans(label, titleRoom, { fg: strong || !idle ? "text" : "muted", bold: strong })
      const nameRoom = look ? titleRoom - lineWidth(title) - 1 : 0
      const suffix: Line = look && nameRoom > 0 ? [{ text: ` ${truncateEnd(look.name, nameRoom)}`, fg: made.span.fg ?? "primary" }] : []
      // Quiet: an idle row has no mark at all; only a state worth seeing (working, waiting, unread, failed) takes the cell.
      const markCells: Span = quiet && value === "idle" ? { text: "  " } : { ...symbol(value), text: `${symbol(value).text} ` }
      const before: Line = [{ text: indent }, markCells]
      push(spread([...before, ...(room ? [made.span] : []), ...title, ...suffix], meta, inner), session.sessionId, made.image ? { col: lineWidth(before), at: made.image } : undefined)
    }
  }

  /** A bot's chats in every folder, newest first: what the daemon reports for it, plus the listed sessions that belong to it. `host` is the bot's name or the external bot's row id. */
  const chatsOf = (host: string, projects: BotListReport["bots"][number]["projects"]): MultiSession[] => {
    const found = new Map<string, MultiSession>()
    for (const project of projects) for (const member of project.sessions) found.set(member.sessionId, known.get(member.sessionId) ?? { sessionId: member.sessionId, title: member.title, state: (member.status === "running" ? "generating" : "idle") as MultiSession["state"], queued: 0, updatedAt: member.updatedAt, ...(member.orderAt !== undefined ? { orderAt: member.orderAt } : {}), directory: project.directory })
    for (const session of byHost.get(host) ?? []) if (!found.has(session.sessionId)) found.set(session.sessionId, session)
    return [...found.values()].filter((session) => session.archivedAt === undefined && (session.sessionId === input.current || !hiddenEmpty(session, input))).sort((a, b) => sessionOrderAt(b) - sessionOrderAt(a) || a.sessionId.localeCompare(b.sessionId))
  }
  /**
   * The folding row under a bot and, when open, its chats: the same preview and `+ N more` row as a project's group. It starts
   * open for a MendCode bot and folded for a bot of another app (`startsOpen`), and only a fold by hand changes that: which chat
   * is open never does.
   */
  const botChats = (host: string, label: string, projects: BotListReport["bots"][number]["projects"], indent = "", startsOpen = true) => {
    if (input.icons) return
    const chats = chatsOf(host, projects)
    if (!chats.length) return
    const key = hostKey(host)
    const id = `${BOT_CHATS}${host}`
    const busy = (session: MultiSession) => busyMark(mark(session))
    const open = input.open.get(key) ?? startsOpen
    const limit = input.previewCount ?? DEFAULT_PREVIEW
    const expanded = input.expanded?.has(key) === true
    const more = expanded ? Number.POSITIVE_INFINITY : input.revealed?.get(key) ?? 0
    const collapsed = preview(chats, limit, input.current)
    const rows = !open ? [] : only ? chats.filter((session) => only.has(session.sessionId)) : more > 0 ? reveal(chats, collapsed, more) : collapsed
    const drawn = new Set(rows.map((session) => session.sessionId))
    names.set(id, `${label} chats`)
    push(spread([{ text: `  ${indent}` }, { text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: "chats", fg: "muted", bold: id === picked }], headerCount(chats.filter((session) => busy(session) && !drawn.has(session.sessionId)).length, chats.length), inner), id, undefined, { col: 2 + indent.length, open }, { holds: !open && chats.some((session) => session.sessionId === input.current) })
    if (!open) return
    sessionRows(rows, `    ${indent}`, false)
    const hidden = chats.length - rows.length
    if (hidden > 0 || (more > 0 && chats.length > limit)) {
      const more = `${BOT_MORE}${host}`
      push([{ text: `      ${indent}` }, { text: hidden > 0 ? `${quiet ? "" : "+ "}${hidden} more` : "show less", fg: "muted", bold: more === picked }], more)
    }
  }

  const sections = shown(input)
  // The projects in rank order, worked out once per build: the button row counts their sessions and the projects section draws them.
  let rankedOnce: ReturnType<typeof directoriesOf> | undefined
  const rankedNow = () => (rankedOnce ??= input.icons ? { shown: [input.directory], rest: [] as string[], all: [input.directory], always: new Set([input.directory]) } : directoriesOf(projectInput, (session) => busyMark(mark(session))))
  // The button row: New chat (it opens the folder picker, the open folder first), the Active switch, and whatever else the profile lists.
  if (!input.icons && sections.length) {
    const words = newChatWords(input.newChatLabel)
    names.set(NEW_CHAT_ID, words)
    // What works and what waits for you now, among the sessions the list can show (a folder it never lists, a child under its parent
    // or a resting workflow has no row to find): the Active button's number, or the numbers an extension's `sidebar.top` view is given.
    let working = 0
    let asking = 0
    for (const session of listedSessions({ input, projectInput, sections, ranked: rankedNow, ofBot })) {
      const mark = sessionMark(session as never, false)
      if (mark === "running") working++
      else if (waitsOnYou(mark)) asking++
    }
    const live = input.working !== false
    const spinner = input.spinner || g.running
    const on = NEW_CHAT_ID === picked
    // An extension's `sidebar.top` view draws the whole row; the first stop stays the one that opens the folder picker.
    const custom = input.top?.({ label: words, style: input.newChat === "row" ? "row" : "button", working: live ? working : 0, waiting: live ? asking : 0, spinner, selected: on, showWorking: live, active: working + asking, activeOnly: input.activeOnly === true }, { width: inner })
    if (custom) {
      push(custom.line, NEW_CHAT_ID)
      if (custom.work) entries.at(-1)!.work = { col: custom.work.from, width: custom.work.to - custom.work.from }
    } else {
      const views: ButtonView[] = []
      for (const spec of buttonSpecs(input.buttons ?? SIDEBAR_BUTTONS_DEFAULT)) {
        const icon = (name: string | undefined, fallback: string) => resolveButtonIcon(name ?? fallback, mk, input.ascii)
        if (spec.token === "newChat") views.push({ id: NEW_CHAT_ID, icon: icon(spec.icon, "+"), label: `${spec.label ?? words}${input.newChat === "row" ? "…" : ""}`, lit: false })
        else if (spec.token === "active") {
          // A still icon: a primary dot while something works, a `?` while something only waits for you, a muted dot otherwise (the rows'
          // own marks show what moves); the lit button also says its name.
          const count = working + asking
          views.push({ id: ACTIVE_TOGGLE_ID, icon: spec.icon ? icon(spec.icon, "dot") : live && !working && asking ? g.ask : mk.dot, iconFg: spec.icon || !live ? undefined : working ? "primary" : asking ? "warning" : "muted", ...(spec.label ? { label: spec.label } : { litLabel: "Active" }), ...(live && count ? { count } : {}), lit: input.activeOnly === true })
          names.set(ACTIVE_TOGGLE_ID, input.activeOnly ? "Active sessions" : "All sessions")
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
      const bots = input.bots!
      if (!input.icons) { blankBetween(); heading("Bots", bots.bots.length + bots.external.length, input.stale?.bots === true || bots.external.some((bot) => bot.stale === true)) }
      else blankBetween()
      if (!bots.bots.length && !bots.external.length && !input.icons) push([{ text: "No bots · /bot new <name>", fg: "muted" }])
      for (const bot of bots.bots) {
        names.set(`${BOT}${bot.name}`, bot.identity.displayName ?? bot.name)
        const made = icon(bot, `${BOT}${bot.name}`)
        const stateMark = botStateMark(bot.state, mk)
        const fg = STATE_FG[bot.state]
        const iconCells: Span = { text: input.ascii ? `${made.text} ` : made.text, fg: made.fg }
        const picture = made.image ? { col: 0, at: made.image } : undefined
        if (input.icons) { push([iconCells, { text: stateMark, fg }], `${BOT}${bot.name}`, picture); continue }
        const botPlus = plusFor(`${BOT}${bot.name}`)
        const right: Line = [{ text: `${stateMark} ${STATE_WORD[bot.state]}`, fg }, ...botPlus.line]
        const room = inner - lineWidth(right) - 2 - lineWidth([iconCells])
        const name = truncateEnd(bot.identity.displayName ?? bot.name, Math.max(3, room))
        const originRoom = room - lineWidth([{ text: name }]) - 2
        const origin = originRoom >= 3 ? [{ text: `  ${truncateEnd(bot.identity.origin, originRoom)}`, fg: "muted" as const }] : []
        push(spread([iconCells, { text: name, fg: "text", bold: quiet || `${BOT}${bot.name}` === picked }, ...origin], right, inner), `${BOT}${bot.name}`, picture, undefined, { plus: botPlus.on })
        botChats(bot.name, bot.name, bot.projects)
      }
      // The bots of another app list under one foldable row per origin: folded, only the ones with a chat that works or was active in the last day show.
      const origins = new Map<string, ExternalBotInfo[]>()
      for (const external of input.icons ? [] : bots.external) origins.set(external.origin, [...(origins.get(external.origin) ?? []), external])
      for (const [origin, members] of origins) {
        const groupId = `${XGROUP}${origin}`
        const chatsOfBot = (external: ExternalBotInfo) => chatsOf(externalBotId(external), external.projects ?? [])
        const lately = (external: ExternalBotInfo) => external.state !== "idle" || (external.recent ?? []).some((chat) => input.now - (chat.activeAt ?? chat.startedAt ?? 0) <= DAY_MS) || chatsOfBot(external).some((session) => busyMark(mark(session)) || input.now - sessionActivityAt(session as never) <= DAY_MS)
        const recent = members.filter(lately)
        const open = input.open.get(groupId) ?? false
        names.set(groupId, `${origin} bots`)
        const holds = { holds: !open && members.some((external) => !recent.includes(external) && chatsOfBot(external).some((session) => session.sessionId === input.current)) }
        const activeNow: Line = !open && recent.length ? [{ text: `${recent.length} active`, fg: "warning" }] : []
        // Quiet: the app's name reads like a project's, its count in the right column; classic: `relay · 39` in one muted run.
        if (quiet) push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: truncateName(origin, inner - 14), fg: "text", bold: true }], [...activeNow, ...(activeNow.length ? [{ text: " " }] : []), { text: String(members.length), fg: "muted" }], inner), groupId, undefined, { col: 0, open }, holds)
        else push(spread([{ text: `${open ? mk.unfold : mk.fold} `, fg: "muted" }, { text: `${truncateEnd(origin, inner - 12)} · ${members.length}`, fg: "muted", bold: groupId === picked }], activeNow, inner), groupId, undefined, { col: 0, open }, holds)
        for (const external of open ? members : recent) {
          const stateMark = botStateMark(external.state, mk)
          const identity = external.identity ?? { origin: external.origin }
          // An imported bot keeps its glyph: it has no row to pick, so no picture is placed for it.
          const made = botIcon({ name: external.name, shape: identity.shape, color: identity.color, ascii: input.ascii })
          // One a connector can chat with is a row to pick (Enter chats, `o` opens its page); one it cannot stays a plain line.
          const row = external.chat ? externalBotId(external) : undefined
          const rowPlus = row ? plusFor(row) : { line: [], on: false }
          push(spread([{ text: "  " }, { text: input.ascii ? `${made.text} ` : made.text, fg: made.fg }, { text: truncateEnd(external.name, 14), fg: row ? "text" : "muted", bold: row !== undefined && row === picked }], [{ text: `${stateMark} ${STATE_WORD[external.state]}`, fg: STATE_FG[external.state] }, ...rowPlus.line], inner), row, undefined, undefined, rowPlus.on ? { plus: true } : undefined)
          // What it does in its own app right now: one read-only row per session running there, newest first.
          // Under the running ones, the newest it finished there (its page lists more), so its own chats are findable here too.
          const running = (external.activity ?? []).slice(0, ACTIVITY_ROWS)
          const rows = [...running.map((session) => ({ session, live: true })), ...(external.recent ?? []).slice(0, ACTIVITY_ROWS - running.length).map((session) => ({ session, live: false }))]
          for (const { session, live } of rows) {
            const id = externalActivityId(external, session.id)
            const age: Line = [{ text: relativeTime(input.now, session.activeAt ?? session.startedAt ?? input.now), fg: "muted" }]
            const title = session.title?.trim() || (session.source ? `${session.source} session` : "session")
            names.set(id, title)
            push(spread([{ text: "    " }, live ? { text: `${input.spinner || g.running} `, fg: "primary" } : { text: mk.bullet + " ", fg: "muted" }, { text: truncateEnd(title, Math.max(4, inner - 6 - lineWidth(age) - 2)), fg: id === picked ? "text" : "muted", bold: id === picked }], age, inner), id)
          }
          if (row) botChats(row, external.name, external.projects ?? [], "  ", false)
        }
      }
    } else if (section === "projects") {
      const ranked = rankedNow()
      const extra = input.projectsExpanded ? Number.POSITIVE_INFINITY : input.projectsRevealed ?? 0
      // The list is the ranking, newest first: the shown ones and the revealed page of the rest in ranking order, so an old opened folder never goes ahead of newer ones.
      const visible = new Set([...ranked.shown, ...ranked.rest.slice(0, extra)])
      const directories = ranked.all.filter((directory) => visible.has(directory))
      const labels = groupLabels(directories)
      if (!input.icons) { blankBetween(); heading("Projects", ranked.shown.length + ranked.rest.length, input.stale?.projects === true) }
      else blankBetween()
      // An automatic count fills the height: a group that would not fit is taken back, and with it every plain one after it.
      const auto = !input.icons && input.scope === "all" && input.projects?.count === 0
      // In the automatic count a page reveals projects past the height's cut: this many more are drawn after it.
      let spare = extra
      let revealedPast = 0
      const room = input.height - (input.header === false ? 0 : 2) - 1
      const ownBusy = (session: MultiSession) => busyMark(mark(session))
      const recentMs = (input.recentDays ?? DEFAULT_RECENT_DAYS) > 0 ? (input.recentDays ?? DEFAULT_RECENT_DAYS) * DAY_MS : Number.POSITIVE_INFINITY
      let cutAt = -1
      let listed = 0
      let folded = 0
      for (const [at, directory] of directories.entries()) {
        const list = live(projectInput.sessions, directory, input)
        // The opened, busy and used-today folders show past the height cut as they do past the count.
        const forced = directory === input.directory || ranked.always.has(directory) || list.some(ownBusy)
        // Quiet, automatic count: past a few folded projects the rest wait behind the more-projects row, so the list never ends in a wall of names.
        const lately = quiet && (forced || list.some((session) => session.sessionId === input.current || input.now - sessionActivityAt(session as never) <= FRESH_MS))
        if (auto && quiet && cutAt < 0 && !forced && !lately && input.open.get(directory) !== true && folded++ >= QUIET_FOLDED_PROJECTS) cutAt = at
        if (auto && cutAt >= 0 && !forced) {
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
        const keep = (session: MultiSession) => session.sessionId === input.current || session.lifecycle?.pinnedAt !== undefined
        const recent = input.icons || recentMs === Number.POSITIVE_INFINITY ? list : list.filter((session) => keep(session) || input.now - sessionActivityAt(session as never) <= recentMs)
        const collapsed = input.icons ? list : preview(recent, limit, input.current)
        const rows = !open ? [] : only ? list.filter((session) => only.has(session.sessionId)) : more > 0 ? reveal(list, collapsed, more) : collapsed
        if (!input.icons) {
          const id = `${GROUP}${directory}`
          names.set(id, labels.get(directory) ?? baseName(directory))
          const holdsCurrent = list.some((session) => session.sessionId === input.current)
          const drawn = new Set(rows.map((session) => session.sessionId))
          // The sessions that work or wait without a row of their own (folded, or past the preview) are counted here, never added as rows.
          // A project's header never carries the remote mark: the folder is local even when some of its chats run on a hub, so only those chats' rows are marked.
          const count = headerCount(list.filter((session) => ownBusy(session) && !drawn.has(session.sessionId)).length, list.length)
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
          sessionRows(rows, input.icons ? "" : "  ")
          const hidden = list.length - rows.length
          if (hidden > 0 || (more > 0 && list.length > collapsed.length)) {
            const id = `${MORE}${directory}`
            const shownIds = new Set(rows.map((session) => session.sessionId))
            const recentIds = new Set(recent.map((session) => session.sessionId))
            const older = list.every((session) => shownIds.has(session.sessionId) || !recentIds.has(session.sessionId))
            push([{ text: "    " }, { text: hidden > 0 ? `${quiet ? "" : "+ "}${hidden} ${older ? "older" : "more"}` : "show less", fg: "muted", bold: id === picked }], id)
          }
        }
        if (auto && cutAt < 0 && !forced && at >= AUTO_MIN_PROJECTS && entries.length > room) {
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
      blankBetween()
      const loose = live(projectInput.sessions, input.directory, input)
      if (!input.icons) heading("Sessions", loose.length)
      if (!loose.length && !input.icons) push([{ text: "No sessions yet", fg: "muted" }])
      sessionRows(loose, "")
    }
  }
  if (input.activeOnly && !input.icons && !listedSessions({ input, projectInput, sections, ranked: rankedNow, ofBot }).some((session) => isActiveSession(session, input.now))) {
    // Recent idle sessions count as active too, so this shows only when none worked lately either.
    blankBetween()
    push([{ text: "Nothing is working or waiting", fg: "muted" }])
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
/**
 * Whether the row folds, as drawn now: `open` or `folded` for a project, a bot's chats or an origin's bots (a bot's own row answers
 * for its chats row), undefined for a row that does not fold.
 */
export function multiFoldState(input: MultiInput, id: string): "open" | "folded" | undefined {
  const target = isBotId(id) ? `${BOT_CHATS}${botName(id)}` : isExternalBotId(id) ? `${BOT_CHATS}${id}` : id
  const fold = build(input).entries.find((entry) => entry.id === target)?.fold
  return fold ? (fold.open ? "open" : "folded") : undefined
}

/** The sidebar, exactly `input.height` rows by the width of its kind, every row closed by the rule. */
export function renderMultiSidebar(input: MultiInput): { rows: Line[]; hits: Array<{ row: number; id: string; /** The cells (from the sidebar's left edge) of the ▸/▾ glyph of a folding row. */ fold?: { from: number; to: number }; /** The cells of the `+` that ends a row a chat can be started from. */ plus?: { from: number; to: number }; /** The cells of the working-sessions chip an extension's `sidebar.top` row marks. */ work?: { from: number; to: number }; /** The cells of one button of the top row, from the sidebar's left edge. */ span?: { from: number; to: number } }>; /** The bots' pictures at the sidebar's own row and column; empty unless `faces` was given. */ images: ImagePlacement[] } {
  const g = input.glyphs ?? glyphs()
  const mk = marksFor(input.ascii)
  const width = input.icons ? ICON_SIDEBAR_WIDTH : SIDEBAR_WIDTH
  const inner = width - 1 - PAD_X - 2
  const { entries, names, starts } = build(input)
  const picked = input.focused ? input.selected ?? input.current : undefined
  const unread = new Set(input.unread ?? [])
  // The header's right side counts what works and what waits, over the sessions listed.
  const counts = { running: 0, approval: 0 }
  for (const session of input.sessions) {
    if (session.archivedAt !== undefined) continue
    const value = sessionMark(session as never, unread.has(session.sessionId) && session.sessionId !== input.current)
    if (value === "running") counts.running++
    else if (waitsOnYou(value)) counts.approval++
  }
  const summary: Line = input.focused ? [{ text: picked !== undefined && (isBotId(picked) || isExternalBotId(picked)) ? "↵ fold n chat o page" : picked !== undefined && isBotChatsId(picked) ? "↵ fold  n chat" : picked !== undefined && isGroupId(picked) ? "↵ fold n new x hide" : picked !== undefined && isExternalGroupId(picked) ? "↵ fold  → prompt" : picked !== undefined && isNewChatId(picked) ? "↵ pick a folder" : picked === ACTIVE_TOGGLE_ID ? "↵ all/active  → prompt" : picked !== undefined && isButtonId(picked) ? "↵ run  → prompt" : picked !== undefined && isExternalActivityId(picked) ? "↵ read  → prompt" : starts.length > 1 ? "tab section  → prompt" : "→ prompt", fg: "muted" }] : counts.running || counts.approval
    ? [...(counts.running ? [{ text: `${input.spinner || g.running} ${counts.running}`, fg: "primary" as const }] : []), ...(counts.running && counts.approval ? [{ text: "  " }] : []), ...(counts.approval ? [{ text: `${g.ask} ${counts.approval}`, fg: "warning" as const }] : [])]
    : [{ text: "← focus", fg: "muted" }]
  // The button row (New chat, then the Active button with its count) is the list's top row: a title row over it would count the same sessions twice.
  const topRow = entries.some((entry) => entry.buttons !== undefined || entry.id === NEW_CHAT_ID)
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
