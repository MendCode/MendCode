import type { BotListReport, Command, ExternalBotInfo, ModelChoice, SessionId, SessionSummary } from "@mendcode/protocol"
import { isSessionId, MAX_FRAME_BYTES } from "@mendcode/protocol/wire"
import type { GoChats, GoToRequest, HubStart } from "./go-to"
import { botKey, botMoreName, botName, externalActivityOf, externalBotOf, groupDirectory, hostKey, placeOfId, isBotId, isBotMoreId, isExternalActivityId, isExternalBotId, isExternalGroupId, isGroupId, externalBotId, isMoreId, isMoreProjectsId, isNewChatId, isTeamId, moreDirectory, multiFoldState, multiSectionStarts, multiStops, reachesBot, renderMultiSidebar, REVEAL_PAGE, type MultiInput, type SidebarHold, recentWindow } from "../../view/sidebar-multi"
import { createProjectProbe, eligibleDirectory, FRESH_MS, projectListsSession, recentHomeDirectory, typedFamilies, typedWithin, type ProjectInspection } from "../../view/sidebar-projects"
import { isAway, markAnimates, restingWorkflow, sessionMark, sidebarKind, waitsOnYou } from "../../view/sidebar"
import { familyKey, familyOfKey } from "../../view/sidebar-family"
import { createSidebarPlaces } from "./sidebar-places"
import { readSidebarTab, writeSidebarTab } from "./sidebar-tab"
import { readSidebarCopy, sidebarBytes, sidebarWriter, type SidebarCopy } from "./sidebar-copy"
import { botIndex, keepKnownExternal, patchBotReport } from "../../view/bot-live"
import { shownState } from "../../view/bot-state-mark"
import { mergeActivity, type ActivityEvent } from "../../view/session-activity"
import { botChoice } from "../../view/model-label"
import { sessionOrderAt } from "../../view/session-label"
import { NO_VISITS, withStay } from "../../view/visits"
import { sidebarListsAll, sidebarSectionsOf, sidebarSectionsWith } from "../../view/tui-profile"
import { readFile, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import type { TuiProfile } from "../../view/tui-profile"
import { MAX_HIDDEN_PROJECTS } from "../../view/tui-profile"
import type { PetImage } from "../../pets/decode"
import type { FaceCapability } from "../../view/bot-face"
import type { BotColor, BotShape, IconFaces } from "../../view/bot-icon"
import type { ImagePlacement } from "../image-layer"
import { activeTheme, colorDepth, type Line } from "../theme"
import { askBotList } from "./bot-list-ask"
import type { AppContext } from "./context"
import { botsShown, pageKeepsList } from "./bots-gate"
import { startNewChatPanel } from "./session-look"

/**
 * The left list when bots are on (docs/agents.md) or every project is asked for: it asks for the bots and for the other folders'
 * sessions, draws `view/sidebar-multi.ts`, folds the groups, and opens a bot's page. Loaded by the first frame that needs it
 * (chrome.ts), never at start; with the flag off and one folder in the list nothing here ever loads.
 */
export type SidebarBots = ReturnType<typeof createSidebarBots>

/**
 * What follows `session.activity` pushes costs no request. The bot list is asked again only for a session no list holds (a new chat
 * that may be a bot's): at most once per `BOTS_WINDOW_MS`, plus up to `JITTER_MS` chosen at random so many terminals do not ask at the
 * same instant. The full lists are asked on first show, on show after the sidebar was hidden while pushes came, after a reconnect, and
 * every `SAFETY_MS` (jittered) while the sidebar shows.
 */
const BOTS_WINDOW_MS = 1000
const JITTER_MS = 1500
const SAFETY_MS = 60_000
/** A list that failed is asked again this soon (jittered), twice as long after each failure up to the slow safety refresh; what it showed before stays meanwhile. */
const RETRY_MS = 5_000
/** An answer whose apps were still being asked is followed by one that waits for them, at most this many times in a row. */
const FOLLOW_UPS = 2
/** The list's own refreshes wait this long after the last key. */
export const KEYS_REST_MS = 400
const DURING_MAX = 200
/** The pushed sessions a list keeps (the cap `events.ts` gives this terminal's own list). */
const PUSHED_MAX = 800
/** Sessions known not to belong to a bot, so a busy old session does not ask for the list again at every push. */
const CLASSIFIED_MAX = 2000
/** How many sessions of every folder the all-projects list asks for. */
const ALL_LIMIT = 200
/** How many chats past the ones held here a search in Go to asks for: as many as its Chats tab draws. */
const FIND_LIMIT = 200
/** The same from a service that cannot rank: this many rows a page, this many pages at most. */
const OLD_FIND_PAGE = 200
const OLD_FIND_PAGES = 10
/** The chats a person wrote in, asked for besides those: all of them, this many in a page (what one question may ask for). */
const OWN_LIMIT = 500
/** How many rows of the page before the next one asks for again: that many can leave the list meanwhile and none is skipped. */
const OWN_OVERLAP = 50
/** The list holds still this long after the pointer or the selection left it. */
const HOLD_AFTER_MS = 2000
/** A pointer resting on the list without a report for this long no longer holds it (a terminal that reports no motion never says it left). */
const HOLD_IDLE_MS = 60_000

/** The linked worktrees keep a `.git` file that points into the main repo's `.git/worktrees/<name>`. */
const WORKTREE_MARKER = "/.git/worktrees/"

/** One stat per folder (plus one small read for a linked worktree): is it a git work tree root, and whose worktree is it. */
async function inspectOnDisk(directory: string): Promise<ProjectInspection> {
  const marker = join(directory, ".git")
  const found = await stat(marker).catch(() => undefined)
  if (!found) return { git: false }
  if (found.isDirectory()) return { git: true }
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(marker, "utf8"))?.[1]
  if (!pointer) return { git: true }
  const target = isAbsolute(pointer) ? pointer : resolve(directory, pointer)
  const at = target.indexOf(WORKTREE_MARKER)
  return { git: true, ...(at > 0 ? { main: target.slice(0, at) } : {}) }
}

export type SidebarDeps = {
  switchSession(sessionId: SessionId): Promise<void>
  /** `/new` only: places a chat made in the open folder in a fresh workspace when `git.newSessionWorktree` is on; a line when it could not. */
  place?(sessionId: SessionId): Promise<string | undefined>
}

export function createSidebarBots(ctx: AppContext) {
  const { input, state, env, now, requestFrame, say, fail } = ctx
  state.sidebarRecent ??= readSidebarTab(input.dataDir)
  const dir = input.remote ? undefined : input.dataDir
  let copy = readSidebarCopy(dir)
  const write = dir ? sidebarWriter(dir, copy?.raw) : undefined
  let report: BotListReport | undefined
  let others: SessionSummary[] = []
  const open = new Map<string, boolean>()
  /** How many hidden rows each folder's (or bot's) more row has revealed, a page per press; kept in memory only. */
  const revealed = new Map<string, number>()
  /** Each project's rank time, so a streaming turn or an opened chat does not reshuffle the project list (see `rankProjects`). */
  const rankStamps = new Map<string, number>()
  const chatRanks = new Map<string, number>()
  /** Which bot each listed session belongs to, from the last `bot.list`. */
  let botOfSession = new Map<string, string>()
  const classified = new Set<string>()
  /** Sessions no list held when their push came: classified once the next `bot.list` answers. */
  const unknown = new Set<string>()
  /** When the next bot list may be asked for (set by a push that needs it), and when the slow safety refresh is due. */
  let botsDueAt: number | undefined
  /** The same for the numbers of Later and Tucked away, when a push alone cannot tell them. */
  let placesDueAt: number | undefined
  let lastPlacesAskAt = Number.NEGATIVE_INFINITY
  let placesLoad: Promise<void> | undefined
  let lastBotsAskAt = Number.NEGATIVE_INFINITY
  let safetyAt: number | undefined
  let retryAt: number | undefined
  /** Pushes came while the sidebar was hidden, or the connection came back: the next show asks for both lists whole. */
  let stale = false
  let botsLoaded = false
  let othersLoaded = false
  let loadingBots = false
  let followUps = 0
  let retryMs = RETRY_MS
  /** `r`: the next list waits for the apps the bots live in. */
  let wantsFresh = false
  /** A chat was deleted while a bot list was being asked for: the answer may still hold it, so the list is asked again. */
  const removedWhileLoading = new Set<string>()
  let botAsk = 0
  let projectAsk = 0
  /** Pushes that came while a bot list was being asked for, in order (at most `DURING_MAX`): the answer may predate them. */
  const during: ActivityEvent[] = []
  let loadingOthers = false
  /** What each ask for chats that is under way has not seen: the pushes since it left, in order, and the chats deleted. */
  const underway = new Set<{ events: ActivityEvent[]; removed: Set<string> }>()
  /** The last ask of each list failed: the list keeps what it had, its heading says `stale`, and it is asked again after `RETRY_MS`. */
  let botsStale = false
  let othersStale = false
  /** How many rows pushes may grow that list to: never fewer than the last answer brought. */
  let othersCap = PUSHED_MAX
  /** Each list has had one good answer since this terminal started: until then, the first good one is the list itself arriving. */
  let botsGood = false
  let othersGood = false
  let folderGood = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let iconsNow = false
  /** How many projects past the cap the `+ N more projects` row has revealed, a page per press; kept in memory only. */
  let projectsRevealed = 0
  const home = env.HOME ?? homedir()
  const tmpRoots = [tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"]
  const recentHome = (directory: string) => recentHomeDirectory({ directory, home, tmpRoots })
  /** The folders that are projects, asked of the disk once each and off the render path; a remote terminal has no local disk to ask. */
  const probe = input.remote
    ? { isProject: (directory: string) => eligibleDirectory({ directory, home, tmpRoots }), eligible: (directory: string) => eligibleDirectory({ directory, home, tmpRoots }), canonical: (directory: string) => directory, resolved: async (directory: string) => directory }
    : createProjectProbe({ home, tmpRoots, inspect: input.inspectProject ?? inspectOnDisk, onChange: () => { release(); requestFrame() } })

  /**
   * The list holds still (docs/sidebar.md "A list that holds still"): while the selection is in it, while the pointer is over it, and
   * `HOLD_AFTER_MS` after either left, the rows drawn keep their places and no row joins or leaves. What each row shows still moves
   * (its mark, title, age, counts). The user's own acts on the list (a fold, a more row, a new chat, `r`) take the list as it is now.
   */
  const hold: SidebarHold = {}
  let pointerInside = false
  let pointerAt = Number.NEGATIVE_INFINITY
  let leftAt = Number.NEGATIVE_INFINITY
  let wasFocused = false
  let thawTimer: ReturnType<typeof setTimeout> | undefined
  /** A mouse report: over the list or not. */
  function pointer(inside: boolean) {
    const at = now()
    if (inside) { pointerInside = true; pointerAt = at }
    else if (pointerInside) {
      pointerInside = false
      leftAt = Math.max(leftAt, at)
      // No frame follows a pointer that only moved away: the timer that ends the hold is set from here.
      if (hold.behind) armThaw()
    }
  }
  /** Until when the list holds: forever while the selection is in it, undefined when nothing holds it. */
  function heldUntil(): number | undefined {
    const at = now()
    const focused = state.sidebarFocus === true
    if (wasFocused && !focused) leftAt = Math.max(leftAt, at)
    wasFocused = focused
    if (focused) return Number.POSITIVE_INFINITY
    const until = Math.max(pointerInside ? pointerAt + HOLD_IDLE_MS : Number.NEGATIVE_INFINITY, leftAt + HOLD_AFTER_MS)
    return until > at ? until : undefined
  }
  /** The next build takes the list as it is now (and holds that, if something still holds it). */
  function release() {
    hold.rows = undefined
    hold.behind = false
  }
  /** The chats this terminal just moved; their rows go or come back even while the list holds still. */
  const followed = new Set<string>()
  function follow(ids: readonly string[]) {
    followed.clear()
    for (const id of ids) followed.add(id)
    release()
  }
  /** `r` in the list: the list as it is now, and both lists asked again. */
  function refresh() {
    release()
    stale = true
    wantsFresh = true
    pump()
    requestFrame()
  }
  /** One unreferenced timer, only while a held list is behind: it draws the list again when the hold ends. */
  function armThaw() {
    const until = heldUntil()
    if (thawTimer !== undefined) clearTimeout(thawTimer)
    thawTimer = undefined
    if (!hold.behind || until === undefined || until === Number.POSITIVE_INFINITY) return
    thawTimer = setTimeout(() => { thawTimer = undefined; requestFrame() }, Math.max(0, until - now()) + 1)
    thawTimer.unref?.()
  }

  /** The face modules, loaded by the first frame of a terminal that draws images, or by opening a bot's page; never otherwise. */
  let faceModule: typeof import("../../view/bot-face") | undefined
  let loadingFaces = false
  /** A bot's own picture, asked for once per bot and file; null while it loads or when it was refused. */
  const avatars = new Map<string, PetImage | null>()

  /** The image layer is on (the pets' protocol choice), not only a capable terminal. */
  const layerOn = () => input.screen.imageProtocol !== undefined && input.screen.imageProtocol !== "off"
  function capability(avatar?: PetImage | null): FaceCapability | undefined {
    if (!faceModule) return undefined
    const found = faceModule.faceCapability({ env, depth: colorDepth(env), mode: state.tuiProfile.images, ...(input.imageAnswers ? { answers: input.imageAnswers } : {}), ascii: state.glyphMode === "ascii", ...(avatar ? { avatar } : {}), ...(state.imageCellPixels ? { cellPixels: state.imageCellPixels } : {}), theme: activeTheme() })
    return layerOn() ? found : { ...found, images: false }
  }
  function loadFaces(): Promise<void> {
    if (faceModule || loadingFaces) return Promise.resolve()
    loadingFaces = true
    return import("../../view/bot-face").then((loaded) => { faceModule = loaded; requestFrame() }).catch(() => undefined).finally(() => { loadingFaces = false })
  }
  /** What the sidebar's icons need to become pictures, or nothing when the terminal draws no images (the glyphs stay). */
  function iconFaces(): IconFaces | undefined {
    const found = capability()
    return found?.images && !found.ascii && faceModule ? { capability: found, slot: "bot-icon", make: faceModule.botIconImage, stateOf: faceModule.faceStateOf } : undefined
  }
  /** Reads a bot's `avatar` once: only inside its folder under the data dir, or the data dir itself. */
  function ensureAvatar(bot: { name: string; identity: { avatar?: string | undefined } }): string | undefined {
    const path = bot.identity.avatar
    const dataDir = input.dataDir
    if (!path || !dataDir || !layerOn()) return undefined
    const key = `${bot.name}\0${path}`
    if (!avatars.has(key)) {
      avatars.set(key, null)
      const folder = join(dataDir, "bots", bot.name)
      void import("../../view/bot-avatar").then(({ loadBotAvatar }) => loadBotAvatar({ path, allowed: [folder, dataDir], base: folder })).then((image) => { avatars.set(key, image); requestFrame() }).catch(() => undefined)
    }
    return key
  }

  const botsOn = () => botsShown(state)
  const allProjects = () => sidebarListsAll(state.tuiProfile.sidebarProjects, botsOn())
  /** Whether this list draws now; a flag turned off or a setting changed back hands the list to the classic one. */
  const live = () => botsOn() || allProjects()

  const places = createSidebarPlaces({ send: (command) => input.send(command), open, folder: () => allProjects() ? undefined : input.directory, redraw: requestFrame })
  function loadPlaces(): Promise<void> {
    placesDueAt = undefined
    lastPlacesAskAt = now()
    return placesLoad ??= places.load().catch(() => true).then((settled) => {
      placesLoad = undefined
      // A chat moved while the answer was on its way: what it says may predate that.
      if (!settled) wantPlaces()
    })
  }
  /** Asks for the numbers of the groups soon, once per window however many pushes want it. */
  function wantPlaces() {
    if (placesDueAt !== undefined) return
    placesDueAt = Math.max(now(), lastPlacesAskAt + BOTS_WINDOW_MS) + ctx.random() * JITTER_MS
    arm()
  }

  async function loadBots(fresh = false) {
    lastBotsAskAt = now()
    botsDueAt = undefined
    botsLoaded = true
    if (!botsOn() || input.remote) return
    const ask = ++botAsk
    if (!loadingBots) during.length = 0
    loadingBots = true
    try {
      const reply = await askBotList(input, { fresh }).catch(() => ({ ok: false as const }))
      if (ask !== botAsk) return
      // A failed ask keeps the bots drawn; an answer whose connector failed keeps that connector's bots from the last one (stale).
      botsStale = !reply.ok
      if (reply.ok) {
        const answered = reply.result as BotListReport
        const next = keepKnownExternal(report, answered)
        // What this terminal kept, or the daemon kept stale for a failed connector, asks again soon: the daemon refreshes a connector only when it is asked.
        botsStale = next.external.length > answered.external.length || answered.external.some((bot) => bot.stale === true) || answered.problems.some((p) => p.file.startsWith("connector:"))
        if (!botsGood && !botsStale && !answered.refreshing) { botsGood = true; replaceCopy(true) }
        report = next
        // Shown at once with what is known; the newer answer takes its place when the apps have given it.
        if (!answered.refreshing) followUps = 0
        else if (followUps < FOLLOW_UPS) { followUps++; queueMicrotask(() => void loadBots(true).catch(() => undefined)) }
        else botsStale = true
        // The answer is older than the pushes that came while it was on its way: they move the new report as they moved the old one.
        for (const event of during) report = patchBotReport(report, event, now()) ?? report
        if (removedWhileLoading.size) report = withoutMembers(report, removedWhileLoading)
        botOfSession = botIndex(report)
        for (const id of unknown) if (!botOfSession.has(id)) classified.add(id)
        unknown.clear()
        while (classified.size > CLASSIFIED_MAX) classified.delete(classified.values().next().value!)
      }
    } finally { if (ask === botAsk) { loadingBots = false; during.length = 0 } }
    if (removedWhileLoading.size) { removedWhileLoading.clear(); if (shown()) wantBots(); else stale = true }
    if (botsStale) retry()
    else saveCopy()
    requestFrame()
  }
  /**
   * The chats a person wrote in, on their own: the newest ones can all be an agent's, and none leaves the list for being older. Page after
   * page: one answer holds `OWN_LIMIT` rows at most, or fewer when they fill a frame. The list can move between two pages: each one starts
   * inside the one before, and the chats used since the first are asked for at the end. `failed`: a page did not come, or does not join the
   * one before (`rows` has what came); a service that does not know the question is no failure. `later`: every chat set aside, whoever wrote.
   */
  async function askTyped(place?: "list" | "later"): Promise<{ rows: SessionSummary[]; failed: boolean }> {
    const rows = new Map<string, SessionSummary>()
    const ask = async (from: object) => await input.send({ type: "session.list", ...(place ? { place } : {}), hideEmpty: true, ...(place === "later" ? {} : { typed: true }), limit: OWN_LIMIT, ...from }).catch(() => undefined)
    const isLast = (got: readonly SessionSummary[], more?: unknown) => !got.length || (more !== true && got.length < OWN_LIMIT && Buffer.byteLength(JSON.stringify(got)) < MAX_FRAME_BYTES / 2)
    const done = (failed: boolean) => ({ rows: [...rows.values()], failed })
    let since: number | undefined
    for (let offset = 0, overlap = 0; ;) {
      const reply = await ask(offset ? { offset } : {})
      if (!reply?.ok) return done(reply?.error.code !== "invalid_command")
      const got = (reply.result?.sessions ?? []) as SessionSummary[]
      // Nothing of the page before in this one: more chats left the list than the overlap covers.
      if (overlap && !got.some((session) => rows.has(session.sessionId))) return done(true)
      for (const session of got) rows.set(session.sessionId, session)
      if (isLast(got, reply.result?.more)) break
      since ??= got.reduce((latest, session) => Math.max(latest, session.updatedAt), 0)
      // A frame of very few rows has none to spare.
      overlap = Math.min(OWN_OVERLAP, Math.floor(got.length / 2))
      offset += got.length - overlap
    }
    if (since === undefined) return done(false)
    // One used after the first page left is first in the list now, before every page asked for since.
    const reply = await ask({ since })
    const used = (reply?.ok ? reply.result?.sessions ?? [] : []) as SessionSummary[]
    for (const session of used) rows.set(session.sessionId, session)
    // A full answer that reaches back to `since` has them all: the rest are the ones of that same moment, read already.
    return done(!reply?.ok || (!isLast(used, reply?.ok ? reply.result?.more : undefined) && used.at(-1)!.updatedAt > since))
  }
  /** The best matches as they are now, the chats held here too: one of them may have another title since. Every match is asked for in order first, then the rows of the best. `held`: for an older service, which gives no order. */
  async function askFind(find: string, held: (id: string) => boolean): Promise<SessionSummary[] | undefined> {
    const ask = async (query: object) => await input.send({ type: "session.list", hideEmpty: true, limit: FIND_LIMIT, ...query }).catch(() => undefined)
    const order = await ask({ find, ranked: true })
    if (!order?.ok) {
      if (order?.error.code !== "invalid_command") return undefined
      // An older service only gives rows, the ones held here among them: page after page until enough others came.
      const others: SessionSummary[] = []
      for (let page = 0, offset = 0; page < OLD_FIND_PAGES && others.length < FIND_LIMIT; page++) {
        const reply = await ask({ find, limit: OLD_FIND_PAGE, ...(offset ? { offset } : {}) })
        const got = reply?.ok ? (reply.result?.sessions ?? []) as SessionSummary[] : []
        if (!got.length) break
        offset += got.length
        others.push(...got.filter((session) => !held(session.sessionId)).slice(0, FIND_LIMIT - others.length))
      }
      return others
    }
    const ids = ((order.result?.ranked ?? []) as SessionId[]).slice(0, FIND_LIMIT)
    const { rows, whole } = await rowsOf(ids, { hideEmpty: true })
    return rows.length || whole ? rows : undefined
  }
  /** The rows of these chats. An answer stops where its frame is full: the rest is asked for from there. One that is gone is just not in it. */
  async function rowsOf(ids: readonly string[], query: object, wanted = () => true): Promise<{ rows: SessionSummary[]; whole: boolean }> {
    const rows: SessionSummary[] = []
    for (let rest = ids; rest.length;) {
      if (!wanted()) return { rows, whole: false }
      const part = rest.slice(0, FIND_LIMIT)
      const reply = await input.send({ type: "session.list", limit: FIND_LIMIT, ...query, ids: part as SessionId[] }).catch(() => undefined)
      if (!reply?.ok) return { rows, whole: false }
      const got = (reply.result?.sessions ?? []) as SessionSummary[]
      rows.push(...got)
      const last = got.length ? part.indexOf(got.at(-1)!.sessionId) : part.length - 1
      if (last < 0) return { rows, whole: false }
      rest = rest.slice(last + 1)
    }
    return { rows, whole: true }
  }
  const joined = (first: readonly SessionSummary[], more: readonly SessionSummary[] = []) => {
    const known = new Set(first.map((session) => session.sessionId))
    return [...first, ...more.filter((session) => !known.has(session.sessionId))]
  }

  /** The chats a person wrote in never leave the list for being old, and neither does the open one. */
  const staysListed = (session: SessionSummary) => session.sessionId === state.sessionId || session.lastHumanAt !== undefined || session.hub !== undefined
  /** `ask`, whose rows can be older than what was pushed while its pages came: the pushes are applied to them again. */
  async function withPushes<T>(ask: (caughtUp: (rows: readonly SessionSummary[]) => SessionSummary[]) => Promise<T>): Promise<T> {
    const missed = { events: [] as ActivityEvent[], removed: new Set<string>() }
    underway.add(missed)
    try {
      return await ask((rows) => missed.events.reduce((list, event) => mergeActivity(list, event, { cap: Number.MAX_SAFE_INTEGER, keep: "" }), [...rows]).filter((session) => !missed.removed.has(session.sessionId)))
    } finally { underway.delete(missed) }
  }

  const loadOthers = () => withPushes(async (caughtUp) => {
    if (!allProjects()) return
    const ask = ++projectAsk
    loadingOthers = true
    othersLoaded = true
    try {
      const query = { type: "session.list", place: "list", limit: ALL_LIMIT, hideEmpty: true, families: true, counts: true } as const
      const own = askTyped("list")
      const newestPage = async () => {
        try {
          const reply = await input.send(input.remote ? query : { ...query, includePr: true })
          if (!reply.ok && !input.remote && reply.error.code === "invalid_command") return await input.send(query)
          return reply
        } catch {
          return { ok: false as const }
        }
      }
      const reply = await newestPage()
      const typed = await own
      if (ask !== projectAsk) return
      if (reply.ok) places.count(reply.result?.counts)
      // A failed ask keeps the other folders' sessions this list already holds (and what pushes added since).
      const newest = reply.ok ? reply.result?.sessions as SessionSummary[] | undefined : undefined
      // The chats a failed page would have brought stay as they were, and the list asks again.
      const sessions = newest && caughtUp(joined(joined(newest, typed.rows), typed.failed ? others : []))
      othersStale = !sessions || typed.failed
      if (sessions) {
        others = sessions
        othersCap = Math.max(PUSHED_MAX, sessions.length + ALL_LIMIT)
        if (!othersGood && !typed.failed) { othersGood = true; replaceCopy(false) }
        // Local rows win over the all-project list. Keep their live fields, but take its PR snapshot.
        if (!input.remote) {
          // Only the newest were asked for with their PR: the others say nothing about it.
          const byId = new Map(newest!.map((row) => [row.sessionId, row.pr]))
          state.sessions = state.sessions.map((row) => {
            if (!byId.has(row.sessionId)) return row
            const pr = byId.get(row.sessionId)
            if (pr) return { ...row, pr }
            if (!row.pr) return row
            const { pr: _old, ...rest } = row
            return rest
          })
        }
      }
    } finally { if (ask === projectAsk) loadingOthers = false }
    if (othersStale) retry()
    else saveCopy()
    requestFrame()
  })
  function retry() {
    if (retryAt !== undefined) return
    retryAt = now() + retryMs + ctx.random() * JITTER_MS
    retryMs = Math.min(SAFETY_MS, retryMs * 2)
    arm()
  }
  /**
   * Both lists whole; the slow safety refresh is pushed back from here, or a failed list asks again after `RETRY_MS`. A first or overdue
   * load (`fresh`) is the list itself arriving, so a held list takes it, and so does the first good answer after a failed one; the slow
   * refresh otherwise leaves a held list as it is.
   */
  function loadAll(fresh = true, failedOnly = false) {
    stale = false
    const asksApps = wantsFresh
    wantsFresh = false
    retryAt = undefined
    const bots = botsOn() && (fresh || (!loadingBots && (!failedOnly || botsStale)))
    const projects = allProjects() && (fresh || (!loadingOthers && (!failedOnly || othersStale)))
    if (bots) followUps = 0
    if (!failedOnly) safetyAt = now() + SAFETY_MS + ctx.random() * JITTER_MS
    const missing = () => (botsOn() && !input.remote && (!botsGood || botsStale)) || (allProjects() ? !othersGood || othersStale : !!state.folderRetry)
    const wasMissing = missing()
    // Every project's list brings the numbers of the closed groups with it.
    void Promise.all([bots ? loadBots(asksApps) : undefined, projects ? loadOthers() : undefined, !failedOnly && (!allProjects() || places.opened().length) ? loadPlaces() : undefined, allProjects() ? undefined : state.folderRetry?.()]).then(() => {
      if (state.folderRetry && !allProjects()) retry()
      else if (!botsStale && !othersStale) retryMs = RETRY_MS
      if (fresh || (wasMissing && !missing())) { release(); requestFrame() }
    }).catch(() => undefined)
  }

  /** Whether the list is on screen now: in the chat or beside a page, in a size that draws it. Hidden, nothing below does any work. */
  const shown = () => pageKeepsList(state) && sidebarKind({ mode: state.tuiProfile.sidebar, width: input.screen.size.width, minimal: state.mode === "minimal", bots: botsOn(), iconsOnly: botsOn() && state.tuiProfile.sidebarLayout === "icons-only" }) !== "none"

  /** Asks for the bot list soon: once per window however many pushes want it, a random while after so terminals spread out. */
  function wantBots(jitter = true) {
    if (botsDueAt !== undefined || loadingBots) return
    botsDueAt = Math.max(now(), lastBotsAskAt + BOTS_WINDOW_MS) + (jitter ? ctx.random() * JITTER_MS : 0)
    arm()
  }

  /** Does whatever is due. Runs from the frame that draws the list, from a push and from the one timer, and only while the list shows. */
  function pump() {
    if (!live() || !shown()) return stopTimer()
    const at = now()
    // Input defers refreshes, never the first request for either list.
    const first = (botsOn() && !botsLoaded) || (allProjects() && !othersLoaded)
    const rest = (state.keyAt ?? Number.NEGATIVE_INFINITY) + KEYS_REST_MS - at
    if (state.folderRetry && !allProjects()) retry()
    if (!first && rest > 0) {
      stopTimer()
      timer = setTimeout(() => { timer = undefined; pump() }, rest)
      timer.unref?.()
      return
    }
    if (stale || (botsOn() && !botsLoaded && !loadingBots) || (allProjects() && !othersLoaded && !loadingOthers)) loadAll()
    else if (safetyAt !== undefined && at >= safetyAt) loadAll(false)
    else if (retryAt !== undefined && at >= retryAt) loadAll(false, true)
    else if (botsDueAt !== undefined && at >= botsDueAt && !loadingBots) void loadBots().catch(() => undefined)
    else if (placesDueAt !== undefined && at >= placesDueAt) void loadPlaces()
    arm()
  }
  let armedFor: number | undefined
  function stopTimer() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    armedFor = undefined
  }
  /** One unreferenced timer for the next due time; none while the list is hidden or off, and a frame that changes nothing leaves it alone. */
  function arm() {
    if (!live() || !shown()) return stopTimer()
    const due = [safetyAt, retryAt, botsDueAt, placesDueAt].filter((value): value is number => value !== undefined)
    if (!due.length) return stopTimer()
    const next = Math.min(...due)
    if (timer !== undefined && armedFor === next) return
    stopTimer()
    armedFor = next
    timer = setTimeout(() => { timer = undefined; armedFor = undefined; pump() }, Math.max(0, next - now()))
    timer.unref?.()
  }

  /**
   * A `session.activity` push (events.ts, before this terminal's own list takes it). Hidden: a flag and nothing else. Shown: the list of
   * the other folders and the bots' states take it in place; only a session no list held may be a bot's new chat and asks for the bot list.
   */
  function onActivity(event: ActivityEvent) {
    if (!live()) return
    if (copy && (event.archivedAt != null || event.later)) forgetCopy(event.sessionId)
    if (botsOn() && loadingBots && during.length < DURING_MAX) during.push(event)
    for (const ask of underway) ask.events.push(event)
    if (event.since !== undefined && !event.parentId) chatRanks.set(event.sessionId, Math.max(chatRanks.get(event.sessionId) ?? 0, event.since))
    // A chat this terminal moved left its place: the list takes that at once, whatever holds it.
    if (followed.size && (event.archivedAt !== undefined || event.later !== undefined) && followed.delete(event.sessionId)) release()
    if (!shown()) { stale = true; stopTimer(); return }
    const held = state.sessions.find((session) => session.sessionId === event.sessionId) ?? others.find((session) => session.sessionId === event.sessionId)
    if (places.onActivity(event, held)) wantPlaces()
    if (allProjects()) others = mergeActivity(others, event, { cap: othersCap, keep: staysListed })
    if (!botsOn() || !report) return
    if (botOfSession.has(event.sessionId)) {
      const next = patchBotReport(report, event, now())
      if (next) report = next
      // It left its bot when it was tucked away or left for later, and it is back: the bot list says where it stands.
      else if (!event.archivedAt && !event.later) wantBots()
    } else if (!held && !event.parentId && !classified.has(event.sessionId)) {
      unknown.add(event.sessionId)
      wantBots()
    }
  }

  /** A session was deleted (anywhere): it leaves the other folders' list at once, and the bot list is asked again when it was a bot's chat. */
  function onRemoved(sessionId: string) {
    if (!live()) return
    for (const ask of underway) ask.removed.add(sessionId)
    const held = sessions().find((session) => session.sessionId === sessionId)
    forgetCopy(sessionId)
    write?.forget(sessionId)
    others = others.filter((session) => session.sessionId !== sessionId)
    // A deletion elsewhere asks for no list: a list that is whole is saved again.
    queueMicrotask(saveCopy)
    if ((!held || isAway(held)) && places.onRemoved(sessionId)) { if (shown()) wantPlaces(); else stale = true }
    if (!botsOn()) return
    // A list on its way may still hold the chat, and a first one has no mapping yet: it is asked again once it has arrived.
    if (loadingBots) removedWhileLoading.add(sessionId)
    if (report && botOfSession.has(sessionId)) report = withoutMembers(report, new Set([sessionId]))
    if (botOfSession.delete(sessionId)) { if (shown()) wantBots(); else stale = true }
  }

  /** The connection came back: events may have been missed, so the next pass asks for both lists whole. */
  function resync() {
    if (!live()) return
    stale = true
    if (shown()) pump()
  }

  function withoutMembers(list: BotListReport, removed: Set<string>): BotListReport {
    const keep = (project: BotListReport["bots"][number]["projects"][number]) => ({ ...project, sessions: project.sessions.filter((chat) => !removed.has(chat.sessionId)) })
    return { ...list, bots: list.bots.map((bot) => ({ ...bot, projects: bot.projects.map(keep) })), external: list.external.map((bot) => ({ ...bot, projects: bot.projects?.map(keep) })) }
  }
  function forgetCopy(id: string) {
    if (!copy?.sessions.some((row) => row.sessionId === id)) return
    copy.sessions = copy.sessions.filter((row) => row.sessionId !== id)
    copy.hosts.delete(id)
    release()
  }
  function replaceCopy(bots: boolean) {
    if (copy) {
      copy.sessions = copy.sessions.filter((row) => copy!.hosts.has(row.sessionId) !== bots)
      if (bots) { copy.hosts.clear(); copy.bots = { bots: [], external: [], problems: [] } }
      if (!copy.sessions.length && !copy.bots.bots.length && !copy.bots.external.length) copy = undefined
      rankStamps.clear()
      chatRanks.clear()
    }
    release()
  }

  /** A copied chat only fills a gap; it never supplies fields to a live row. */
  function sessions(): SessionSummary[] {
    const rows = liveSessions()
    if (!allProjects() && !folderGood && listsOpened()) {
      folderGood = true
      replaceCopy(false)
      if (botsGood) queueMicrotask(saveCopy)
    }
    if (!copy) return rows
    const known = new Set(rows.map((row) => row.sessionId))
    const sections = sidebarSectionsOf(state.tuiProfile)
    const bots = botsOn() && sections.includes("bots")
    const projects = !botsOn() || sections.includes("projects") || sections.includes("sessions")
    return rows.concat(copy.sessions.filter((row) => {
      if (known.has(row.sessionId) || hiddenSet().has(probe.canonical(row.directory))) return false
      if (copy!.hosts.has(row.sessionId)) return bots
      return projects && !botOfSession.has(row.sessionId) && (allProjects() || probe.canonical(row.directory) === openedCanonical())
    }))
  }
  function liveSessions(): SessionSummary[] {
    if (!allProjects()) return state.sessions
    const rest = new Map(others.map((session) => [session.sessionId, session]))
    const own = state.sessions.map((session) => {
      const listed = rest.get(session.sessionId)
      rest.delete(session.sessionId)
      // A row a push made here does not know who wrote in the chat nor when it was made; the list that was asked for does.
      if (listed?.lastHumanAt === undefined || (session.lastHumanAt ?? -1) >= listed.lastHumanAt) return session
      // A person wrote in it from somewhere else: a push moves the row, and only the list says it was a person.
      if (session.lastHumanAt !== undefined) return { ...session, lastHumanAt: listed.lastHumanAt }
      return { ...listed, ...session, createdAt: listed.createdAt, lastSeq: Math.max(listed.lastSeq, session.lastSeq), lastHumanAt: listed.lastHumanAt }
    })
    return [...own, ...rest.values()]
  }

  /**
   * Whether a row this list draws moves on the activity tick: a session of any folder it lists running (sub-agents included) or waiting
   * for you, or a bot's chat doing so. The other folders' sessions live only here, not in the terminal's own list.
   */
  function moving(lists = listing()): boolean {
    if (!live() || !shown()) return false
    const works = (session: SessionSummary) => !restingWorkflow(session) && markAnimates(sessionMark(session as never, false))
    if (allProjects() && others.some((session) => works(session) && lists(session))) return true
    if (places.rows().some(works)) return true
    if (!botsOn() || !report) return false
    const chatWorks = (bot: { projects?: BotListReport["bots"][number]["projects"] | undefined }) => bot.projects?.some((project) => project.sessions.some((chat) => chat.status === "running" || chat.status === "waiting_approval" || chat.status === "waiting_for_input")) === true
    return report.bots.some(chatWorks) || report.external.some(chatWorks)
  }

  /**
   * Whether the projects list draws this session's folder (view/sidebar-projects.ts `projectListsSession`): one it never lists (a dot
   * folder, a temp root, a hidden project) has no row, so its session does not keep the activity tick running. One another chat started
   * stands under that one, whatever its own folder; one tucked away or in Later has no row among the projects. One answer serves one
   * look at the lists: it is asked again for the next.
   */
  function listing(): (session: SessionSummary) => boolean {
    // Read when a session's own folder does not settle it, once for all the sessions asked about.
    let known: Map<string, SessionSummary> | undefined
    const all = () => (known ??= new Map(sessions().map((session) => [session.sessionId, session])))
    let typed: Set<string> | undefined
    /** What a person wrote lately in any chat of a family counts for the ones above it, as the list draws them. */
    const typedLately = () => (typed ??= typedFamilies({ sessions: [...all().values()], known: all(), typed: (session) => typedWithin(session, now(), recentWindow(state.tuiProfile.sidebarRecentDays)), away: isAway }))
    // Recent draws the home folder too: what works there has a row to turn.
    const eligible = state.sidebarRecent ? (directory: string) => probe.eligible(directory) || recentHome(directory) : probe.eligible
    const lists = (session: SessionSummary, depth = 0): boolean => {
      if (isAway(session)) return false
      if (projectListsSession({ session: { directory: probe.canonical(session.directory), updatedAt: session.updatedAt, lastHumanAt: session.lastHumanAt }, typed: () => typedLately().has(session.sessionId), opened: probe.canonical(openedDirectory()), now: now(), isProject: probe.isProject, eligible, hidden: hiddenSet() })) return true
      const above = session.launchedBy ?? session.parentId
      const parent = above && depth < 32 ? all().get(above) : undefined
      return parent !== undefined && lists(parent, depth + 1)
    }
    return (session) => lists(session)
  }

  /** The folder whose group starts open: the open session's, else the one this terminal was started in. */
  const openedDirectory = () => state.sessions.find((session) => session.sessionId === state.sessionId)?.directory ?? input.directory ?? ""

  /** Whether a working sub-agent holds the plain left/right arrows: a child of this session, or a sibling of it, that works or waits. */
  function holdsArrows(): boolean {
    const all = sessions()
    const parent = all.find((session) => session.sessionId === state.sessionId)?.parentId
    return all.some((session) => (session.parentId === state.sessionId || (parent !== undefined && session.parentId === parent && session.sessionId !== state.sessionId)) && (mark => mark === "running" || waitsOnYou(mark))(sessionMark(session as never, false)))
  }

  /**
   * Chats this terminal started with a bot, by session id: the bot's name, or an external bot's row id. They sit under the bot from the
   * first frame that lists them (never under Projects), before any pushed summary or bot list says so. Starting one never opens a
   * folded bot: its row carries the open chat's bar instead.
   */
  const chatHosts = new Map<string, string>()
  /** The newest blank chat this terminal opened for a bot in a folder (by bot and folder), while it may still hold an unsent message. */
  const unsentBotChats = new Map<string, SessionId>()
  function noteChat(sessionId: string, host: string) {
    chatHosts.set(sessionId, host)
    if (chatHosts.size > CLASSIFIED_MAX) chatHosts.delete(chatHosts.keys().next().value!)
  }

  /** Whose chat a session is, with the look its bot carries (a MendCode bot's identity, or the generated one of an external bot); undefined for any other session. */
  function chatLook(sessionId: string, known?: Pick<SessionSummary, "agent" | "model">): { name: string; shape?: BotShape | undefined; color?: BotColor | undefined } | undefined {
    if (!botsOn() || !report) return undefined
    const session = known ?? sessions().find((candidate) => candidate.sessionId === sessionId)
    const named = chatHosts.get(sessionId) ?? botOfSession.get(sessionId) ?? (session?.agent !== undefined && report.bots.some((bot) => bot.name === session.agent) ? session.agent : undefined)
    const bot = named === undefined ? undefined : report.bots.find((candidate) => candidate.name === named)
    if (bot) return { name: bot.identity.displayName ?? bot.name, shape: bot.identity.shape, color: bot.identity.color }
    const external = report.external.find((candidate) => externalBotId(candidate) === named || (session?.model !== undefined && reachesBot(candidate, session.model.model)))
    return external ? { name: external.name, shape: external.identity?.shape, color: external.identity?.color } : undefined
  }

  /** The bot each of `list` belongs to, by session id, for the Sessions page's Bots groups; undefined while no chat of a bot is in it. */
  function botNames(list: readonly SessionSummary[]): Record<string, string> | undefined {
    if (!botsOn() || !report) return undefined
    let names: Record<string, string> | undefined
    for (const session of list) {
      const look = chatLook(session.sessionId, session)
      if (look) (names ??= {})[session.sessionId] = look.name
    }
    return names
  }

  /** The sessions this terminal has had open in the last day, with the activity each had when first opened (view/sidebar-multi.ts keeps those that took part since from the empty-session rule). */
  const visits = new Map<string, { at: number; updatedAt: number }>()
  function noteVisit(): ReadonlyMap<string, { at: number; updatedAt: number }> {
    const at = now()
    const id = state.sessionId
    if (id) {
      const seen = visits.get(id)
      const summary = sessions().find((session) => session.sessionId === id)
      visits.set(id, { at, updatedAt: seen?.updatedAt ?? summary?.updatedAt ?? 0 })
    }
    if (visits.size > 200) for (const [key, visit] of visits) if (at - visit.at > FRESH_MS) visits.delete(key)
    return visits
  }

  /** What the held rows were built for: another profile, flag or shape of the list is another list, taken as it is. */
  let heldFor: unknown[] = []
  function model(over: Partial<MultiInput> & { height: number; icons: boolean }): MultiInput {
    if (heldUntil() === undefined) release()
    const bots = botsOn() && !input.remote ? displayBots() : undefined
    const chatBots = copy?.hosts.size ? new Map([...copy.hosts, ...chatHosts]) : chatHosts
    return {
      ...(heldUntil() !== undefined ? { hold } : {}),
      sessions: sessions() as never,
      places: places.model(),
      current: state.sessionId,
      directory: openedDirectory(),
      ...(state.sidebarFocus && state.sidebarSelected ? { selected: state.sidebarSelected } : {}),
      focused: state.sidebarFocus === true,
      newChat: state.tuiProfile.sidebarNewChat,
      style: state.tuiProfile.sidebarStyle,
      newChatLabel: state.tuiProfile.sidebarNewChatLabel,
      working: state.tuiProfile.sidebarWorking,
      activeOnly: state.tuiProfile.sidebarActiveOnly,
      buttons: state.tuiProfile.sidebarButtons,
      tabStyle: state.tuiProfile.sidebarTabStyle,
      recent: state.sidebarRecent === true,
      now: now(),
      ...(bots ? { bots } : {}),
      // Without the flag the bots-only sections and layouts have nothing to show: the list is the projects alone.
      sections: sidebarSectionsWith(state.tuiProfile, { botsOn: botsOn(), extension: state.ext?.active ? state.ext.sidebarSectionIds() : [] }),
      scope: allProjects() ? "all" : "folder",
      open,
      previewCount: state.tuiProfile.sidebarPreviewCount,
      recentDays: state.tuiProfile.sidebarRecentDays,
      rankStamps,
      chatRanks,
      revealed,
      // Remembered ownership only places chats under a Bots section; without the flag there is none, so the chats stay under Projects.
      ...(botsOn() ? { chatBots } : {}),
      projects: { isProject: probe.isProject, eligible: probe.eligible, recentHome, canonical: probe.canonical, count: state.tuiProfile.sidebarProjectCount, from: state.tuiProfile.sidebarProjectsFrom, hidden: hiddenSet() },
      visits: noteVisit(),
      projectsRevealed,
      ...(othersStale || botsStale ? { stale: { ...(othersStale && allProjects() ? { projects: true } : {}), ...(botsStale ? { bots: true } : {}) } } : {}),
      ...over,
    }
  }

  function draw(options: { height: number; icons: boolean; unread: readonly string[]; spinner?: string; blink?: boolean; ascii: boolean; header: boolean; scroll?: import("../../view/sidebar-window").SidebarScroll; extension?: MultiInput["extension"]; top?: MultiInput["top"]; button?: MultiInput["button"] }): { lines: Line[]; hits: Array<{ row: number; id: string; fold?: { from: number; to: number }; plus?: { from: number; to: number }; work?: { from: number; to: number }; span?: { from: number; to: number } }>; images: ImagePlacement[] } {
    iconsNow = options.icons
    lastFrame = { height: options.height, header: options.header }
    lastButton = options.button
    lastTop = options.top
    lastUnread = options.unread
    const shape = [state.tuiProfile, state.sidebarRecent, botsOn(), options.icons, options.height, options.header, options.ascii]
    if (shape.some((part, at) => part !== heldFor[at])) { heldFor = shape; release() }
    // First show, a show after pushes came while hidden, a flag turned on after this was made, the slow safety refresh: whatever is due.
    pump()
    // The bots' pictures: only with the flag on, bots listed and an image layer; the face modules load on that first frame, the glyphs hold until then.
    if (botsOn() && report?.bots.length && layerOn()) void loadFaces()
    const faces = botsOn() && !options.ascii ? iconFaces() : undefined
    const list = model({ ...options, ...(faces ? { faces } : {}) })
    const botsPending = botsOn() && !input.remote && !botsGood && list.sections.includes("bots")
    const projectsPending = !(allProjects() ? othersGood : folderGood) && (list.sections.includes("projects") || list.sections.includes("sessions"))
    // The rows of the last time stand in until the answers come: the headings say so, or a copy would pass for the whole list.
    if (copy && (projectsPending || botsPending)) list.loading = { projects: projectsPending, bots: botsPending }
    const extension = list.extension
    if ((projectsPending || botsPending) && extension) list.extension = (section, size) => extension(section, size)?.map((line) => line.map((span) => ({ ...span, [custom]: true })))
    const drawn = renderMultiSidebar(list)
    if (projectsPending || botsPending) {
      // Only the view's own empty lines, never a selectable row or an extension's text.
      const hits = new Set(drawn.hits.map((hit) => hit.row))
      let loading = false
      for (const [at, line] of drawn.rows.entries()) {
        if (hits.has(at)) continue
        const span = line[2]
        if (span?.fg !== "muted" || custom in span) continue
        const label = span.text.trim()
        if ((projectsPending && label === "No sessions yet") || (botsPending && label === "No bots · /bot new <name>")) {
          line[2] = { ...span, text: span.text.replace(label, "loading".padEnd(label.length)) }
          loading = true
        }
      }
      // Recent and active-only omit empty groups altogether. Use a spare body line, not a keyboard stop.
      if (!loading && (list.recent || list.activeOnly || options.icons) && !drawn.hits.some(({ id }) => id.startsWith("ses_") || isBotId(id) || isExternalBotId(id))) {
        const blank = drawn.rows.find((line, at) => !hits.has(at) && line.every((span) => !(custom in span) && (!span.text.trim() || span.fg === "border")))
        const room = blank?.[2]?.text.length
        if (blank && room) blank[2] = { text: (options.icons ? "…" : "loading").slice(0, room).padEnd(room), fg: "muted" }
      }
    }
    armThaw()
    return { lines: drawn.rows, hits: drawn.hits, images: drawn.images }
  }

  /** The height and header of the last frame: the automatic project count depends on both, so the keyboard lists what that frame drew. */
  let lastFrame: { height: number; header: boolean } | undefined
  const custom = Symbol("extension")
  /** The extension buttons of the last frame: the keyboard's stops include the ones that frame drew. */
  let lastButton: MultiInput["button"]
  let lastTop: MultiInput["top"]
  let lastUnread: readonly string[] = []
  const drawnModel = () => model({ unread: lastUnread, height: lastFrame?.height ?? Number.MAX_SAFE_INTEGER, icons: iconsNow, ...(lastFrame ? { header: lastFrame.header } : {}), ...(lastButton ? { button: lastButton } : {}), ...(lastTop ? { top: lastTop } : {}) })
  /** The ids the keyboard stops on, as the last frame drew them. */
  const stops = () => multiStops(drawnModel())

  function displayBots(): BotListReport {
    if (!report) return copy?.bots ?? { bots: [], external: [], problems: [] }
    if (!copy || botsGood) return report
    // A provisional answer may not yet know the bots of a connector. Keep those groups until it answers.
    const bots = copy.bots.bots.filter((old) => !report!.bots.some((bot) => bot.name === old.name))
    const external = copy.bots.external.filter((old) => !report!.external.some((bot) => externalBotId(bot) === externalBotId(old)))
    return { ...report, bots: report.bots.concat(bots), external: report.external.concat(external) }
  }

  /** The whole list, whatever the tab, the filter or the folded groups leave on screen; never rows kept in place by a hover or a selection. */
  function saveCopy() {
    if (!allProjects() && (!folderGood || !listsOpened())) return
    if (!write || !live() || stale || loadingOthers || loadingBots || (allProjects() && (!othersGood || othersStale)) || (botsOn() && (!botsGood || botsStale || report?.refreshing))) return
    const { hold: _hold, ...list } = drawnModel()
    // What the user unfolded stays unfolded, so the chats seen there are in the copy.
    // Recent alone lists the home folder's chats: what it shows is kept beside the whole list.
    void write(sidebarBytes(copiedRows({ ...list, recent: false, activeOnly: false, open: new Map([...list.open].filter(([, unfolded]) => unfolded)) }, list.recent ? multiStops(list) : [])))
  }
  function* copiedRows(list: MultiInput, shown: readonly string[]): Generator<SidebarCopy["rows"][number]> {
    const rows = new Map(list.sessions.map((row) => [String(row.sessionId), row]))
    const seen = new Set<string>()
    // Every bot first: a folded team or a long list of chats must not leave one out.
    for (const bot of list.bots?.bots ?? []) yield { name: bot.name, displayName: bot.identity.displayName, team: bot.identity.team }
    for (const bot of list.bots?.external ?? []) {
      const external = externalBotId(bot)
      if (seen.has(external)) continue
      seen.add(external)
      yield { name: bot.name, external }
    }
    for (const id of [...multiStops(list), ...shown]) {
      if (seen.has(id)) continue
      seen.add(id)
      if (id.startsWith("ses_")) {
        const row = rows.get(id) ?? reported(id)
        if (!row || isAway(row) || hiddenSet().has(probe.canonical(row.directory))) continue
        const host = botsOn() ? hostOfRow(id, row) : undefined
        const { sessionId, title, directory, updatedAt, lastHumanAt, parentId, launchedBy, named } = row
        yield { sessionId, title, directory, createdAt: row.createdAt ?? updatedAt, updatedAt, lastHumanAt, parentId, launchedBy, named, host }
      }
    }
  }
  /** The first row of every section drawn, for Tab and Shift+Tab. */
  const sectionStarts = () => multiSectionStarts(drawnModel())
  /** The first bot's row, or its folded team's, which `b` jumps to; undefined while no bot is listed. */
  const firstBot = () => stops().find((id) => isBotId(id) || isTeamId(id))

  /**
   * A more row: reveals one more page and puts the cursor on the first row that appeared (the one right after where the list
   * stopped). When the page shows nothing new the list was whole, so the row (`show less`/`show fewer`) folds it back instead.
   */
  function pageMore({ bump, reset }: { bump(): void; reset(): void }) {
    const before = new Set(stops())
    bump()
    release()
    const fresh = stops().find((id) => !before.has(id))
    if (fresh) state.sidebarSelected = fresh
    else { reset(); release() }
    requestFrame()
  }
  const pageOf = (key: string) => pageMore({ bump: () => revealed.set(key, (revealed.get(key) ?? 0) + REVEAL_PAGE), reset: () => revealed.delete(key) })
  async function toggleMore(id: string) {
    const key = moreDirectory(id)
    const place = placeOfId(key)
    if (!place) return pageOf(key)
    const before = new Set(stops())
    await places.more(place)
    release()
    const fresh = stops().find((row) => !before.has(row))
    if (fresh) state.sidebarSelected = fresh
    requestFrame()
  }

  /** Whether a row folds and how it is drawn now (a project, a bot, another app's bots, a chat with a family, a group at the end); undefined for any other row. */
  const foldState = (id: string) => multiFoldState(drawnModel(), id)
  /** Space, `←`/`→` on a header and a click on its arrow: folds an open header, opens a folded one. */
  function toggleFold(id: string) {
    const current = foldState(id)
    if (!current) return
    const place = placeOfId(id)
    const key = isGroupId(id) ? groupDirectory(id) : isBotId(id) ? botKey(botName(id)) : place || isExternalBotId(id) || isExternalGroupId(id) ? id : familyKey(id)
    open.set(key, current !== "open")
    if (place && current === "open") places.closed(place)
    // An answer already on its way left before this group opened: the next one brings its chats.
    else if (place) void (placesLoad ?? Promise.resolve()).then(loadPlaces).then(() => { release(); requestFrame() })
    release()
    requestFrame()
  }
  const toggleBotMore = (name: string) => pageOf(hostKey(name))

  /**
   * Enter or a click on a row: a header (a project, a bot, another app's bots) folds or opens and starts nothing (a bot
   * with nothing to fold opens its page), a more
   * row reveals a page, the `+ New chat…` row opens the "Go to" window on its projects, a row of what a bot does in its own app opens it to read, a
   * session opens. A chat is started only by `newChat` (the `+` that ends a row, or `n`).
   */
  async function activate(id: string, deps: SidebarDeps) {
    if (isNewChatId(id)) return goTo(deps, "projects")
    if (isMoreProjectsId(id)) return pageMore({ bump: () => { projectsRevealed += REVEAL_PAGE }, reset: () => { projectsRevealed = 0 } })
    if (isMoreId(id)) return toggleMore(id)
    if (isBotMoreId(id)) return toggleBotMore(botMoreName(id))
    // A bot with nothing to fold opens its page: a click on a bot always leads somewhere.
    if ((isBotId(id) || isExternalBotId(id)) && foldState(id) === undefined) return openPage(id, deps)
    if (isGroupId(id) || isExternalGroupId(id) || isBotId(id) || isExternalBotId(id) || placeOfId(id)) return toggleFold(id)
    if (isExternalActivityId(id)) return openActivity(id)
    state.sidebarFocus = false
    await deps.switchSession(id as SessionId)
  }

  /** The bot a row belongs to: a bot's own row, or one of its chats. The name of a MendCode bot or the row id of another app's. */
  function hostOfRow(id: string, known?: Pick<SessionSummary, "agent" | "model">): string | undefined {
    if (isBotId(id)) return botName(id)
    if (isExternalBotId(id)) return id
    if (isBotMoreId(id)) return botMoreName(id)
    if (isGroupId(id) || isMoreId(id) || isMoreProjectsId(id) || isNewChatId(id) || isExternalGroupId(id) || isExternalActivityId(id) || placeOfId(id)) return undefined
    const session = known ?? sessions().find((candidate) => candidate.sessionId === id)
    const named = chatHosts.get(id) ?? botOfSession.get(id) ?? copy?.hosts.get(id) ?? (session?.agent !== undefined && report?.bots.some((bot) => bot.name === session.agent) ? session.agent : undefined)
    if (named !== undefined) return named
    const external = report?.external.find((candidate) => (session?.model !== undefined && reachesBot(candidate, session.model.model)) || candidate.projects?.some((project) => project.sessions.some((member) => member.sessionId === id)))
    return external ? externalBotId(external) : undefined
  }

  /** Tells the bot of any chat, once the bots are known: asked for here when the list was never drawn. Undefined without bots. */
  async function hosts(): Promise<((session: SessionSummary) => string | undefined) | undefined> {
    if (!botsOn()) return undefined
    if (!report) await loadBots().catch(() => undefined)
    return (session) => hostOfRow(session.sessionId, session)
  }

  /**
   * `n` on a row, or a click on the `+` that ends it: a new chat where the row says. A project (or one of its sessions) starts it in
   * that folder at once; a bot (or one of its chats) asks for the folder first, the open one on top, so Enter twice is a chat with
   * the bot right here; any other row asks for the folder of a plain chat.
   */
  async function newChat(id: string, deps: SidebarDeps): Promise<void> {
    if (isGroupId(id)) return startFolderChat(groupDirectory(id), deps)
    if (isMoreId(id)) {
      const key = moreDirectory(id)
      const chat = familyOfKey(key)
      return chat !== undefined ? newChat(chat, deps) : placeOfId(key) ? goTo(deps, "projects") : startFolderChat(key, deps)
    }
    const host = hostOfRow(id)
    if (host !== undefined) return pickBotFolder(host, deps)
    const session = rowSession(id)
    if (session) return startFolderChat(session.directory, deps)
    return goTo(deps, "projects")
  }
  /** The chat a row stands for, wherever it is drawn; undefined for a header, a more row or a button. */
  const rowSession = (id: string): SessionSummary | undefined => sessions().find((candidate) => candidate.sessionId === id) ?? places.rows().find((candidate) => candidate.sessionId === id) ?? reported(id)
  /** An older chat of a bot is in no list of sessions: the bots' report says what its row draws. */
  function reported(id: string): SessionSummary | undefined {
    const of = (projects: BotListReport["bots"][number]["projects"] | undefined, agent?: string): SessionSummary | undefined => {
      for (const project of projects ?? []) {
        const chat = project.sessions.find((candidate) => candidate.sessionId === id)
        if (chat) return { sessionId: chat.sessionId, title: chat.title, directory: project.directory, createdAt: chat.orderAt ?? chat.updatedAt, updatedAt: chat.updatedAt, lastSeq: 0, queued: 0, state: chat.status === "running" ? "generating" : chat.status.startsWith("waiting_") ? "waiting_approval" : "idle", ...(agent ? { agent } : {}) }
      }
      return undefined
    }
    for (const bot of report?.bots ?? []) { const found = of(bot.projects, bot.name); if (found) return found }
    for (const bot of report?.external ?? []) { const found = of(bot.projects); if (found) return found }
    return undefined
  }
  const openedCanonical = () => probe.canonical(openedDirectory())
  /** Whether this terminal's list is the open folder's own: not every project's, nor that of the folder it just left. */
  const listsOpened = () => state.sessionsFolder !== undefined && probe.canonical(state.sessionsFolder) === openedCanonical()

  /** When each folder a chat can start in was last written in by a person; hidden, scratch and dot folders are not among them. */
  function folderTimes(list: readonly SessionSummary[]): Map<string, number> {
    const latest = new Map<string, number>()
    for (const session of list) {
      if (session.archivedAt !== undefined || !probe.eligible(session.directory)) continue
      const directory = probe.canonical(session.directory)
      if (hiddenSet().has(directory)) continue
      latest.set(directory, Math.max(latest.get(directory) ?? 0, sessionOrderAt(session)))
    }
    return latest
  }
  /** The folders a new chat can start in without typing: the open one, then every folder with a session, the one a person wrote in last first. */
  function knownFolders(latest: ReadonlyMap<string, number>): string[] {
    const opened = openedDirectory()
    const ranked = [...latest].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([directory]) => directory).filter((directory) => directory !== opened && directory !== openedCanonical())
    return [...(opened ? [opened] : []), ...ranked]
  }

  /** The sessions of every folder for the "Go to" window: undefined when the list already holds them fresh, else what it lacks. */
  function askSessions(): Promise<readonly SessionSummary[]> | undefined {
    // A fresh list has every chat but those set aside for later, whose folders are offered too.
    if (allProjects() && othersGood && !othersStale && !stale) return places.inLater() ? withPushes(async (caughtUp) => { const later = await askTyped("later"); return joined(sessions(), caughtUp(later.rows)) }) : undefined
    const own = Promise.all([askTyped(), askTyped("later")])
    return withPushes((caughtUp) => input.send({ type: "session.list", limit: ALL_LIMIT, hideEmpty: true }).then(async (reply) => {
      const asked = reply.ok ? reply.result?.sessions as SessionSummary[] | undefined : undefined
      if (!asked) return sessions()
      const [typed, aside] = await own
      return caughtUp(joined(joined(joined(asked, typed.rows), aside.rows), typed.failed || aside.failed ? sessions() : state.sessions))
    }, () => sessions()))
  }
  /** The bots for that window: undefined when the report is fresh (or there are none to ask for). */
  const askBots = () => !botsOn() || input.remote || (botsGood && !botsStale && !stale) ? undefined : loadBots().catch(() => undefined)

  /** What every form of the window needs to offer folders, from a list of sessions. */
  function folderRequest(list: readonly SessionSummary[], latest = folderTimes(list)): Pick<GoToRequest, "folders" | "base" | "home" | "remote" | "hubFolders" | "skip"> {
    return {
      skip: async (directory) => !probe.eligible(directory) || (hiddenSet().size > 0 && hiddenSet().has(await probe.resolved(directory))),
      folders: knownFolders(latest),
      base: openedDirectory() || home,
      home,
      remote: Boolean(input.remote),
      hubFolders: new Set(list.filter((session) => session.hub !== undefined && session.archivedAt === undefined && probe.eligible(session.directory)).map((session) => probe.canonical(session.directory))),
    }
  }

  const goToWindow = async () => state.goTo ??= (await import("./go-to")).createGoTo(ctx)

  /**
   * The "Go to" window (ui/app/go-to.ts, loaded by its first use) over every chat, bot, project and device. It opens at once on what this
   * terminal holds; the daemon is asked once for what is missing, and nothing is asked for while the user types.
   */
  async function goTo(deps: SidebarDeps, tab?: GoToRequest["tab"]) {
    const opening = await goToWindow()
    const current = state.sessionId
    // As the window opens: the answer of the daemon that joins later never reorders by a newer clock.
    const visits = withStay(state.visits ?? NO_VISITS, { id: current, openedAt: state.openedAt, now: ctx.now(), lastHumanAt: sessions().find((session) => session.sessionId === current)?.lastHumanAt })
    const make = (list: readonly SessionSummary[]): GoToRequest => {
      const latest = folderTimes(list)
      const chats: GoChats = {
        sessions: list,
        ...(botsOn() && report ? { bots: report } : {}),
        current,
        visits,
        folderAt: latest,
        botOf(session) {
          const host = hostOfRow(session.sessionId, session)
          const look = host === undefined ? undefined : chatLook(session.sessionId, session)
          return look ? { id: isExternalBotId(host!) ? host! : `bot:${host}`, home: !!report?.bots.find((bot) => bot.name === host)?.identity.home, ...look } : undefined
        },
        find: askFind,
        // Also one nobody wrote in yet.
        check: (ids, wanted) => rowsOf(ids, { roots: false }, wanted),
        async open(sessionId) {
          state.sidebarFocus = false
          await deps.switchSession(sessionId)
          // Gone through until a visit counts: the key pressed again goes on from here.
          if (state.visits) state.visits = { ...state.visits, walk: [...visits.walk.filter((id) => id !== current), current] }
        },
        chatWith: (id, directory) => startBotChat(isBotId(id) ? botName(id) : id, directory, deps),
      }
      return {
        title: "Go to", ...(tab ? { tab } : {}), ...folderRequest(list, latest), chats,
        ...(!input.remote ? { ...hubStartOf(list, deps), findHub: () => findHub(list, deps) } : {}),
        start: (directory) => startFolderChat(directory, deps),
      }
    }
    const asked = askSessions()
    const bots = askBots()
    await opening.show(make(sessions()), asked || bots ? Promise.all([asked, bots]).then(([list]) => make(list ?? sessions())) : undefined)
  }

  /** The window for a bot's new chat: the same one, asking only for the folder ("Chat with <bot>"). */
  async function pickBotFolder(host: string, deps: SidebarDeps) {
    if (!report) await loadBots().catch(() => undefined)
    if (report?.bots.find((bot) => bot.name === host)?.identity.home) return startBotChat(host, undefined, deps)
    if (!isExternalBotId(host) && !report?.bots.some((bot) => bot.name === host)) return say("that bot is gone from the list · /bot list shows them", "warning")
    const external = isExternalBotId(host) ? externalOf(host) : undefined
    if (isExternalBotId(host) && !external) return say("that bot is gone from the list · /bot list shows them", "warning")
    if (external && !external.chat) return say(`${external.name} cannot be chatted with from here`, "warning")
    const opening = await goToWindow()
    const make = (list: readonly SessionSummary[]): GoToRequest => ({
      title: `Chat with ${external?.name ?? report?.bots.find((bot) => bot.name === host)?.identity.displayName ?? host}`,
      ...folderRequest(list),
      start: (directory) => startBotChat(host, directory, deps),
    })
    await opening.show(make(sessions()), askSessions()?.then(make))
  }

  /** A chat with a bot (its name, or the row id of another app's) in that folder. */
  async function startBotChat(host: string, directory: string | undefined, deps: SidebarDeps) {
    const external = isExternalBotId(host) ? externalOf(host) : undefined
    if (isExternalBotId(host) && !external) return say("that bot is gone from the list · /bot list shows them", "warning")
    release()
    state.sidebarFocus = false
    const current = directory ?? (openedDirectory() || home)
    const useHome = directory === undefined && report?.bots.find((bot) => bot.name === host)?.identity.home
    const sessionId = external ? await createExternalSession(external, current) : await createBotSession(host, useHome ? undefined : current)
    if (!sessionId) return
    await deps.switchSession(sessionId)
    startNewChatPanel(ctx)
  }

  /**
   * The sync hub the window may browse and start chats on (docs/sync.md, "Start on the hub"): known from the chats it owns that this machine holds
   * (their `hub` and `hubDirectory`), the newest folder first, so nothing is asked of the daemon to show it. The chat runs on the model of the open chat.
   */
  function hubStartOf(list: readonly SessionSummary[], deps: SidebarDeps): { hubStart?: HubStart } {
    const owned = list.filter((session) => session.hub !== undefined && session.archivedAt === undefined).sort((a, b) => sessionOrderAt(b) - sessionOrderAt(a))
    const name = owned[0]?.hub
    return name ? { hubStart: hubWith(name, [...new Set(owned.flatMap((session) => session.hubDirectory ? [session.hubDirectory] : []))], deps) } : {}
  }

  /** The hub this machine syncs with when none of its chats names one yet (a fresh device): asked once, after the window is up. */
  async function findHub(list: readonly SessionSummary[], deps: SidebarDeps): Promise<HubStart | undefined> {
    if (hubStartOf(list, deps).hubStart) return undefined
    const reply = await input.send({ type: "sync.control", input: { action: "status" } })
    const status = reply.ok ? reply.result as { mode?: unknown; remote?: unknown } | undefined : undefined
    return status?.mode === "device" && typeof status.remote === "string" ? hubWith(status.remote, [], deps) : undefined
  }

  function hubWith(name: string, folders: readonly string[], deps: SidebarDeps): HubStart {
    const model = state.effectiveModel
    return {
      name,
      folders,
      ...(model ? { model: model.model } : {}),
      async list(path) {
        const reply = await input.send({ type: "session.dirs", path })
        if (!reply.ok) throw new Error(reply.error.message)
        return reply.result as { directory: string; names: string[] }
      },
      start: (directory) => startFolderChat(directory, deps, { hub: true, ...(model ? { choice: model } : {}) }),
    }
  }

  /** A row of what a bot does in its own app: that session's messages, to read (ui/app/bot-activity.ts, loaded by the first one opened). */
  async function openActivity(id: string) {
    const named = externalActivityOf(id)
    const bot = named ? report?.external.find((candidate) => candidate.origin === named.origin && candidate.id === named.bot) : undefined
    if (!named || !bot) return say("that bot is gone from the list · /bot list shows them", "warning")
    state.sidebarFocus = false
    await (await import("./bot-activity")).openBotActivity(ctx, { bot, session: named.session, known: [...(bot.activity ?? []), ...(bot.recent ?? [])].find((running) => running.id === named.session) })
  }

  /** The profile's hidden folders as a set, rebuilt only when the list changes (a frame never builds it). */
  let hiddenFrom: readonly string[] | undefined
  let hiddenNow: ReadonlySet<string> = new Set()
  function hiddenSet(): ReadonlySet<string> {
    if (hiddenFrom !== state.tuiProfile.sidebarHiddenProjects) { hiddenFrom = state.tuiProfile.sidebarHiddenProjects; hiddenNow = new Set(hiddenFrom) }
    return hiddenNow
  }

  /** `x` on a project's row: hides that folder (reversible in /customize › Hidden projects). The opened project always shows, so it is refused. */
  function hideProject(id: string, deps: { changeProfile(patch: Partial<TuiProfile>): void }) {
    if (!isGroupId(id)) return
    const directory = groupDirectory(id)
    const name = basename(directory) || directory
    if (directory === openedDirectory()) return say(`${name} is open: it always shows`, "info")
    const kept = state.tuiProfile.sidebarHiddenProjects.filter((hidden) => hidden !== directory)
    deps.changeProfile({ sidebarHiddenProjects: [...kept, directory].slice(-MAX_HIDDEN_PROJECTS) })
    say(`hid ${name} · /customize to bring it back`, "info")
    requestFrame()
  }

  /** `o` on a bot row: its page (chats by folder, edit, memory, delete). */
  async function openPage(id: string, deps: SidebarDeps) {
    if (isBotId(id)) await openBot(botName(id), deps)
    else if (isExternalBotId(id)) await openExternal(id, deps)
  }

  /** The bot of another app a row names, from the last list. */
  function externalOf(id: string) {
    const named = externalBotOf(id)
    return named ? report?.external.find((bot) => bot.origin === named.origin && bot.id === named.id) : undefined
  }

  /**
   * A blank chat in `directory` on the model that reaches the external bot (an ordinary session; the connector's engine carries the turns).
   * It is made as the blank chat of `/new` is (`reuseEmpty`), so one left without a message is never listed as an untitled session, and
   * the blank one this terminal already made for the bot in that folder is opened again instead of making another.
   */
  async function createExternalSession(bot: ExternalBotInfo, directory: string): Promise<SessionId | undefined> {
    if (!bot.chat) return void fail(`${bot.name} cannot be chatted with from here`)
    const key = `${externalBotId(bot)}\n${directory}`
    const waiting = unsentBotChats.get(key)
    const listed = waiting ? sessions().find((session) => session.sessionId === waiting) : undefined
    if (waiting && (!listed || (!listed.title && listed.state === "idle" && listed.queued === 0))) {
      const alive = await input.send({ type: "draft.get", sessionId: waiting })
      if (alive.ok) { noteChat(waiting, externalBotId(bot)); return waiting }
    }
    const created = await input.send({ type: "session.create", directory, title: "", choice: { model: bot.chat }, reuseEmpty: true })
    const sessionId = created.ok ? created.result?.sessionId : undefined
    if (typeof sessionId !== "string") return void fail(created.ok ? "the session was not created" : created.error.message)
    unsentBotChats.set(key, sessionId as SessionId)
    if (unsentBotChats.size > CLASSIFIED_MAX) unsentBotChats.delete(unsentBotChats.keys().next().value!)
    noteChat(sessionId, externalBotId(bot))
    return sessionId as SessionId
  }

  /** `o` on an external bot: its page (what it runs on, a new chat, and the app it lives in). */
  async function openExternal(id: string, deps: SidebarDeps) {
    state.sidebarFocus = false
    await loadBots()
    const external = externalOf(id)
    if (!external) return say("that bot is gone from the list · /bot list shows them", "warning")
    let known = external
    const { createBotCard, foldersFor } = await import("../../view/bot-card-page")
    const viewOf = (external: ExternalBotInfo) => ({
      bot: { name: external.name, description: external.description ?? "", identity: external.identity ?? { origin: external.origin }, ...(external.model ? { model: external.model } : {}), file: "", state: external.state, projects: external.projects ?? [] },
      external: { app: external.app, place: external.place, doing: external.doing, offline: shownState(external) === "offline", running: external.activity, chats: external.recent },
    })
    const view = viewOf(external)
    state.botCard?.stop()
    const close = () => { card.stop(); if (state.botCard === card) state.botCard = undefined; state.page = "chat"; requestFrame() }
    const card = createBotCard({
      ...view,
      folders: foldersFor(view.bot, [...new Set(sessions().map((session) => session.directory))]),
      actions: {
        redraw: requestFrame,
        close,
        async openAppChat(session) {
          close()
          await (await import("./bot-activity")).openBotActivity(ctx, { bot: external, session, known: [...(known.activity ?? []), ...(known.recent ?? [])].find((chat) => chat.id === session) })
        },
        async openSession(sessionId) {
          close()
          await deps.switchSession(sessionId as SessionId)
        },
        async newSession(directory) {
          const sessionId = await createExternalSession(external, directory)
          if (!sessionId) return
          close()
          await deps.switchSession(sessionId)
          startNewChatPanel(ctx)
        },
        async edit() {},
        async delete() {},
        async memory() {},
        ...(external.app ? { async openApp() { await openApp(external.app!) } } : {}),
      },
    })
    state.botCard = card
    state.page = "bot"
    requestFrame()
    // A cloud bot's page opens with what is known and takes its chats as the account has them now.
    if (external.place !== "cloud") return
    void askBotList(input, { fresh: true, bot: external.id }).then((reply) => {
      const now = reply.ok ? (reply.result as BotListReport).external.find((bot) => externalBotId(bot) === id) : undefined
      if (now && state.botCard === card) { known = now; card.update(viewOf(now)) }
    }).catch(() => undefined)
  }

  /** The daemon opens the app (`open -a` on macOS; elsewhere it says it cannot): the terminal client starts no process. */
  async function openApp(app: string) {
    const reply = await input.send({ type: "app.open", app })
    if (!reply.ok) fail(reply.error.message.replace(/^\[[A-Z]+\]: /, ""))
  }

  /**
   * A blank chat in `directory`, the one `/new` opens, marked to take the bot as its agent when its first message goes (input.ts).
   * Until then the daemon lists nothing for it, and no bot or project shows an untitled row. The id, or undefined after saying why not.
   */
  async function createBotSession(name: string, directory?: string): Promise<SessionId | undefined> {
    // A blank chat with this bot that holds an unsent message is not empty to the daemon, so a new chat would be another one: the
    // user comes back to the chat they left, with the message as they left it. A changed usual folder is another chat.
    const key = `${name}\n${directory ?? `\n${JSON.stringify(report?.bots.find((bot) => bot.name === name)?.identity.home)}`}`
    const waiting = unsentBotChats.get(key)
    if (waiting && !sessions().some((session) => session.sessionId === waiting && session.title)) {
      const held = await input.send({ type: "draft.get", sessionId: waiting })
      const draft = held.ok ? (held.result?.draft as { text?: unknown; attachments?: unknown } | undefined) : undefined
      if (draft && (typeof draft.text === "string" && draft.text.trim() !== "" || Array.isArray(draft.attachments) && draft.attachments.length > 0)) {
        if (directory !== undefined) state.pendingBot = { sessionId: waiting, name }
        noteChat(waiting, name)
        return waiting
      }
      // `reuseEmpty` never reuses a chat that has an agent: a bot's own blank one is found here, or each try leaves another.
      // A chat on another machine cannot be told used from blank here (no title yet, and what was sent may not be mirrored).
      if (directory === undefined && !report?.bots.find((bot) => bot.name === name)?.identity.home?.deviceId && !sessions().some((session) => session.sessionId === waiting && session.hub !== undefined)) {
        const got = await input.send({ type: "session.get", sessionId: waiting })
        const chat = got.ok ? (got.result?.session as Partial<SessionSummary> | undefined) : undefined
        if (chat && !chat.title && chat.lastHumanAt === undefined && chat.archivedAt === undefined && !chat.later) {
          noteChat(waiting, name)
          return waiting
        }
      }
    }
    unsentBotChats.delete(key)
    if (directory === undefined) {
      // The daemon checks the device and sets the agent at creation, not on the first message.
      const created = await input.send({ type: "session.create", agent: name, title: "", reuseEmpty: true })
      if (!created.ok) return void fail(created.error.message.replace(/^\[(BOT|SYNC)\]: /, ""))
      const id = created.result?.sessionId
      if (!isSessionId(id)) return void fail("the session was not created")
      unsentBotChats.set(key, id)
      if (unsentBotChats.size > CLASSIFIED_MAX) unsentBotChats.delete(unsentBotChats.keys().next().value!)
      noteChat(id, name)
      return id
    }
    const created = await input.send({ type: "session.create", directory, title: "", reuseEmpty: true })
    const sessionId = created.ok ? created.result?.sessionId : undefined
    if (typeof sessionId !== "string") return void fail(created.ok ? "the session was not created" : created.error.message)
    unsentBotChats.set(key, sessionId as SessionId)
    if (unsentBotChats.size > CLASSIFIED_MAX) unsentBotChats.delete(unsentBotChats.keys().next().value!)
    state.pendingBot = { sessionId: sessionId as SessionId, name }
    noteChat(sessionId, name)
    // The blank chat it reuses may be the one already open (the home screen's), so no session switch reloads the model: the row
    // under the prompt names the bot's model now.
    const choice = botChoice<ModelChoice>(report?.bots.find((bot) => bot.name === name), { models: state.modelReport?.models })
    if (choice && state.sessionId === sessionId) { state.effectiveModel = choice; requestFrame() }
    return sessionId as SessionId
  }

  /**
   * A plain new chat (`/new`, a project row) may be handed the blank chat a bot opened: it is no bot's chat any more, so the first
   * message does not give it the bot, it leaves the bot's rows, and the row under the prompt goes back to the session's own model.
   */
  async function releaseChat(sessionId: SessionId) {
    chatHosts.delete(sessionId)
    if (state.pendingBot?.sessionId !== sessionId) return
    state.pendingBot = undefined
    if (state.sessionId !== sessionId) return
    const [models, agents] = await Promise.all([input.send({ type: "models.list", sessionId }), input.send({ type: "agents.list", sessionId })])
    if (state.sessionId !== sessionId || state.pendingBot) return
    // The bot's name and accent come from the cached agent report, which named the pending bot as the session's agent: the session's own answer replaces it.
    if (agents.ok && agents.result) state.agentReport = agents.result as typeof state.agentReport
    if (models.ok && models.result) state.effectiveModel = (models.result as { effective: typeof state.effectiveModel }).effective
    requestFrame()
  }

  /** A blank chat in that folder (the one `/new` opens, reused while empty); the folder is this terminal's from then on. A folded project stays folded. */
  async function startFolderChat(directory: string, deps: SidebarDeps, extra: { hub?: true; choice?: ModelChoice } = {}) {
    state.sidebarFocus = false
    release()
    const created = await input.send({ type: "session.create", directory, title: "", reuseEmpty: true, ...extra })
    const sessionId = created.ok ? created.result?.sessionId : undefined
    if (typeof sessionId !== "string") return void fail(created.ok ? "the session was not created" : created.error.message)
    await releaseChat(sessionId as SessionId)
    const stayed = !extra.hub && deps.place && directory === openedDirectory() ? await deps.place(sessionId as SessionId) : undefined
    await deps.switchSession(sessionId as SessionId)
    startNewChatPanel(ctx)
    if (stayed) say(stayed, "info")
  }

  async function openBot(name: string, deps: SidebarDeps) {
    state.sidebarFocus = false
    await loadBots()
    const bot = report?.bots.find((candidate) => candidate.name === name)
    if (!bot) return say(`no bot named ${name} · /bot list shows them`, "warning")
    const { createBotCard, foldersFor } = await import("../../view/bot-card-page")
    await loadFaces()
    const avatarKey = ensureAvatar(bot)
    state.botCard?.stop()
    const close = () => { card.stop(); if (state.botCard === card) state.botCard = undefined; state.page = "chat"; requestFrame() }
    const newSession = async (directory?: string) => {
      const sessionId = await createBotSession(name, directory)
      if (!sessionId) return
      close()
      await deps.switchSession(sessionId)
      startNewChatPanel(ctx)
    }
    const card = createBotCard({
      face: {
        capability: () => capability(avatarKey ? avatars.get(avatarKey) : undefined) ?? {},
        onFrame: requestFrame,
        reducedMotion: () => state.reducedMotion,
      },
      bot,
      folders: foldersFor(bot, [...new Set(sessions().map((session) => session.directory))]),
      actions: {
        redraw: requestFrame,
        close,
        async openSession(sessionId) {
          close()
          await deps.switchSession(sessionId as SessionId)
        },
        newHomeSession: newSession,
        newSession,
        async edit() {
          await (await import("./bots")).runBotCommand(ctx, `edit ${bot.name}`, { from: "bot" })
          requestFrame()
        },
        async delete() {
          await (await import("./bots")).runBotCommand(ctx, `delete ${bot.name}`, { from: "bot" })
          requestFrame()
        },
        async memory() {
          state.textReturn = "bot"
          await (await import("./bots")).runBotCommand(ctx, `memory ${bot.name}`)
        },
      },
    })
    state.botCard = card
    state.page = "bot"
    requestFrame()
  }

  /** `/bot open <name>`: the bot's page, from anywhere. */
  const openNamed = (name: string, deps: SidebarDeps) => openBot(name, deps)

  /** What the sidebar's search indexes besides this terminal's own list (ui/app/sidebar-search.ts). */
  const searchSources = () => ({ others, bots: botsOn() ? report : undefined })

  // The report is kept current only while the list is on screen (hidden, a push sets a flag and patches nothing), so no one else reads it then.
  function saveTab(recent: boolean): void {
    writeSidebarTab(input.dataDir, recent)
  }

  return { live, saveTab, botNames, hosts, releaseChat, rowSession, follow, report: () => (shown() ? report : undefined), folderOf: (id: string) => liveSessions().find((row) => row.sessionId === id)?.directory, homeOf: (bot: string) => report?.bots.find((entry) => entry.name === bot)?.identity.home, sessions, searchSources, draw, stops, sectionStarts, firstBot, activate, newChat, goTo: (deps: SidebarDeps) => goTo(deps), newChatAnywhere: (deps: SidebarDeps) => goTo(deps, "projects"), pointer, refresh, chatLook, foldState, toggleFold, openPage, hideProject, openNamed, isBot: (id: string) => isBotId(id) || isExternalBotId(id), holdsArrows, moving, listing, onActivity, onRemoved, resync, noteActivity: () => wantBots(false) }
}
