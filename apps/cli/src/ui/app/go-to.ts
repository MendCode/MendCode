import type { BotListReport, SessionId, SessionSummary } from "@mendcode/protocol"
import { foldText, spaced } from "@mendcode/protocol/wire"
import { mkdir, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { completeTab, eraseBack, expandTyped, goUp, isGitRepo, kindOfPath, lastSegment, looksLikePath, nameToCreate, parseBrowse, rankNames, readDirectories, usualRoot } from "../../view/folder-browse"
import { baseName, browseRow, folderChoices, folderLabels, tilde, type FolderChoice } from "../../view/folder-choices"
import { folderRow, folderRows, goCardWidth, goSections, GO_TABS, renderGoTo, TAB_ALL, TAB_CHATS, TAB_PROJECTS, type GoDetail, type GoHit, type GoList, type GoPlace, type GoRow } from "../../view/go-to"
import { CARD_PADDING, modalCard, modalLayout, type CardOverlay } from "../../view/modal-card"
import { modelWithEffort } from "../../view/model-label"
import { chatFolder } from "../../view/session-label"
import { buildSearchIndex, holdsWords, runSearch, type SearchIndex } from "../../view/sidebar-search"
import { visitOrder, type Visits } from "../../view/visits"
import { SPINNER_FRAMES } from "../../view/tool-card"
import type { AppContext } from "./context"
import type { BotColor, BotShape } from "../../view/bot-icon"

/**
 * The "Go to" window (docs/sidebar.md "Go to"): one field over every chat, bot, project and device this terminal knows. Opened by `ctrl+k`
 * (`⌘K` where the terminal sends it) on everything, and by `/new`, the list's `+ New chat…` row and `n` on its projects; a bot's `+` opens it
 * for that bot's folder alone. A card over the screen that takes the keyboard while it is open. What it lists is read once when it opens and
 * filtered here at each key; text that starts like a path browses the disk, local folders from this machine and a hub's through the daemon.
 * Loaded by its first use; closed, it holds no timer and does no work. Each directory is read once, on the key press that needs it and
 * bounded, kept until the window closes, and never read while a frame is drawn.
 */
export type GoTo = ReturnType<typeof createGoTo>

/** A sync hub whose token can run chats: its folders are listed by the hub, and a chat started there runs on it (docs/sync.md, "Start on the hub"). */
export type HubStart = { name: string; folders: readonly string[]; model?: string; list(path: string): Promise<{ directory: string; names: string[] }>; start(directory: string): Promise<void> }

/** Every chat and bot, and what opening them does; without it the window asks for a folder and nothing else. */
export type GoChats = {
  sessions: readonly SessionSummary[]
  bots?: BotListReport | undefined
  /** The chat that is open. */
  current: string
  /** Where this terminal has been, as it was when the window opened. */
  visits: Visits
  /** When each folder was last used. */
  folderAt: ReadonlyMap<string, number>
  /** The bot a chat belongs to: its row id and its look. */
  botOf(session: SessionSummary): { id: string; name: string; shape?: BotShape | undefined; color?: BotColor | undefined } | undefined
  open(sessionId: SessionId): Promise<void>
  /** Chats that hold every word in the title or the folder, among all there are and not only `sessions`. */
  find?(words: string, held: (sessionId: string) => boolean, /** Told every match by its id, also those past the rows of the answer. */ matched: (sessionIds: readonly string[]) => void): Promise<readonly SessionSummary[] | undefined>
  /** These chats as they are now, without the ones that were archived or deleted; undefined when that is not known. No more is asked once `wanted` says no. */
  check?(sessionIds: readonly string[], wanted: () => boolean): Promise<readonly SessionSummary[] | undefined>
  /** A new chat with the bot, in `directory` or in the open folder. */
  chatWith(botId: string, directory?: string): Promise<void>
}

export type GoToRequest = {
  attention?: { rows: GoRow[]; open(id: string): Promise<void> }
  title: string
  /** Opens on the projects instead of everything: `/new` and `n`, where Enter is a chat in the open folder. */
  tab?: "projects"
  /** The open folder first, then the others in the order to offer them. */
  folders: readonly string[]
  /** What a relative path is read from. */
  base: string
  home: string
  remote: boolean
  start(directory: string): Promise<void>
  /** A folder found on the disk that is not to be offered: a project the user hid. */
  skip?(directory: string): Promise<boolean>
  /** The listed folders that hold a chat the sync hub owns: only these can be a hub's project mirrored here, so only these are dropped when missing on this machine. */
  hubFolders?: ReadonlySet<string>
  /** The hub this machine already knows from its chats. `list` rejects with the hub's reason. */
  hubStart?: HubStart
  /** Asked once when no hub is known yet, after the window is up: the hub this machine syncs with, if it has one. */
  findHub?(): Promise<HubStart | undefined>
  chats?: GoChats
}

const QUERY_MAX = 300
const FIND_IDLE_MS = 150
/** Chats found past the ones held here, kept until the window closes. */
const FOUND_MAX = 200
const MAX_SHOWN = 60
const MAX_CACHED = 64
const PAGE = 10
const HOME_KEY = "~/"
const HERE = "device:here"
const HUB = "device:hub"
/** The arrows of a terminal in application-cursor mode. */
const APPLICATION_ARROWS: Record<string, string> = { "\x1bOA": "\x1b[A", "\x1bOB": "\x1b[B", "\x1bOC": "\x1b[C", "\x1bOD": "\x1b[D" }
const PRINTABLE = /^[^\x00-\x1f\x7f]+$/
/** An SGR mouse report: its button (64 and 65 are the wheel), column, row, and whether it is a press. */
const MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/
const EMPTY: GoList = { lines: [], rows: [], total: 0 }

export function createGoTo(ctx: AppContext) {
  const { state, requestFrame, say } = ctx
  let request: GoToRequest | undefined
  let query = ""
  let tab = TAB_ALL
  /** Only one device's projects (Enter on it): the hub's are listed and browsed on the hub, and a chat starts there. */
  let scope: "here" | "hub" | undefined
  let selected = 0
  /** The row was picked by hand since the list last changed: arrows, wheel or a click. */
  let chosen = false
  let list: GoList = EMPTY
  let index: SearchIndex | undefined
  let places = new Map<string, GoPlace>()
  let botChats = new Map<string, number>()
  let rank: ReadonlyMap<string, number> = new Map()
  /** The folder behind each folder row of `list`. */
  let choices = new Map<string, FolderChoice>()
  let loading = false
  /** What the daemon found for the words typed, past the chats the terminal holds. */
  let past: SessionSummary[] = []
  /** The chats of the opening lists the service has answered with since: a title they had is not theirs any more. */
  const renewed = new Map<string, SessionSummary>()
  /** Those of the opening lists the service has no longer: archived or deleted. */
  const gone = new Set<string>()
  /** The folders beside the projects that hold no chat yet: offered once something is typed. */
  let nearby: string[] = []
  let finding: ReturnType<typeof setTimeout> | undefined
  /** Which text is the last one typed: the same words asked for again are another question, and only the last one's answer counts. */
  let asking = 0
  /** Changes when the window opens or closes, so an answer for an older one is dropped. */
  let opening = 0
  /** Incremented by every rebuild, so a directory read that finishes after a newer key is dropped. */
  let generation = 0
  let hubStart: HubStart | undefined
  /** The folders of this machine that still exist: `request.folders` less the ones deleted or moved. */
  let localFolders: readonly string[] = []
  /** The hub's home folder, learned from its first listing, so `~/` and `←` mean the hub's. */
  let hubHome = "/"
  const hubListings = new Map<string, Promise<{ directory: string; names: string[] } | undefined>>()
  let browseRoot: string | undefined
  /** The directory a `create folder` row waits to make, after its first Enter. */
  let confirming: string | undefined
  /** The names the last typed path read from the disk that start with what is typed: what Tab completes. */
  let prefixed: string[] = []
  const listings = new Map<string, Promise<string[]>>()
  const gits = new Map<string, Promise<boolean>>()
  /** Where the last card was drawn, for a click. */
  let card: { top: number; left: number; hits: readonly GoHit[] } | undefined

  const onHub = () => scope === "hub" && hubStart !== undefined
  const browsing = () => request !== undefined && !request.attention && (!request.remote || onHub()) && looksLikePath(query)
  const homeNow = () => onHub() ? hubHome : request?.home ?? ""
  const ascii = () => state.tuiProfile?.accessible || state.glyphMode === "ascii"

  /** The hub's listing of a directory as typed, asked once per press and kept while the window is open; a refusal is said once and lists nothing. */
  function hubListing(directory: string) {
    let found = hubListings.get(directory)
    if (!found) {
      if (hubListings.size >= MAX_CACHED) hubListings.clear()
      found = hubStart!.list(directory || HOME_KEY).then((listed) => {
        if (directory.startsWith("~") && listed.directory) hubHome = directory.replace(/\/+$/, "") === "~" ? listed.directory : hubHome
        return listed
      }, (error) => { say(error instanceof Error ? error.message.replace(/^\[[A-Z]+\]: /, "") : "the hub could not list that folder", "warning"); return undefined })
      hubListings.set(directory, found)
    }
    return found
  }
  /** What the typed path offers from the hub's disk, as `browse` does from this one (no git marks, no folder to create). */
  async function browseHub(typed: string) {
    const { head, partial } = parseBrowse(typed)
    const listed = await hubListing(head)
    if (!listed) return { prefixed: [] as string[], found: {} }
    const { ranked, prefixCount } = rankNames({ names: listed.names, partial })
    const shown = ranked.slice(0, MAX_SHOWN)
    return {
      prefixed: ranked.slice(0, prefixCount),
      found: {
        ...(!partial ? { typedDirectory: listed.directory } : listed.names.includes(partial) ? { typedDirectory: join(listed.directory, partial) } : {}),
        completions: shown.map((name) => ({ directory: join(listed.directory, name), typed: `${head}${name}/` })),
        prefixCount,
      },
    }
  }
  const listing = (directory: string) => {
    let found = listings.get(directory)
    if (!found) {
      if (listings.size >= MAX_CACHED) listings.clear()
      found = readDirectories(directory)
      listings.set(directory, found)
    }
    return found
  }
  const gitOf = (directory: string) => {
    let found = gits.get(directory)
    if (!found) {
      if (gits.size >= MAX_CACHED * 4) gits.clear()
      found = isGitRepo(directory)
      gits.set(directory, found)
    }
    return found
  }

  /** What the typed path offers from the disk: its directory, those that continue it, and the folder it would create. */
  async function browse(typed: string, from: GoToRequest) {
    const { head, partial } = parseBrowse(typed)
    const directory = expandTyped({ typed: head, base: from.base, home: from.home })
    const target = expandTyped({ typed, base: from.base, home: from.home })
    const [names, kind] = await Promise.all([listing(directory), kindOfPath(target)])
    const { ranked, prefixCount } = rankNames({ names, partial })
    const shown = ranked.slice(0, MAX_SHOWN)
    const [typedGit, ...flags] = await Promise.all([kind === "directory" ? gitOf(target) : false, ...shown.map((name) => gitOf(join(directory, name)))])
    return {
      prefixed: ranked.slice(0, prefixCount),
      found: {
        ...(kind === "directory" ? { typedDirectory: target, typedGit } : {}),
        completions: shown.map((name, at) => ({ directory: join(directory, name), typed: `${head}${name}/`, git: flags[at] === true })),
        prefixCount,
        ...(kind === undefined && nameToCreate(typed) ? { create: target } : {}),
      },
    }
  }

  /** Builds what the field filters, once per set of data: when the window opens, when the daemon's answer arrives and when a hub is found. */
  function reindex() {
    const from = request
    if (!from?.chats) return void (index = undefined)
    const { sessions, bots, folderAt } = from.chats
    places = new Map()
    const projects: Array<{ id: string; label: string; path: string; at: number }> = []
    const add = (folders: readonly string[], hub: string | undefined) => folderLabels(folders).forEach((label, at) => {
      const directory = folders[at]!
      const fresh = !hub && at >= localFolders.length
      const id = `${hub ? "hub" : "here"}:${directory}`
      const shown = hub ? directory.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~") : tilde(directory, from.home)
      const open = !hub && at === 0 && directory === from.folders[0]
      const used = folderAt.get(directory)
      places.set(id, { directory, shown, ...(hub ? { hub } : {}), ...(open ? { open } : {}), ...(fresh ? { fresh } : {}), ...(used ? { at: used } : {}) })
      // The open folder leads its section whatever was used last; the others keep the order they came in.
      projects.push({ id, label, path: `${shown} ${spaced(baseName(directory))}`, at: open ? Number.MAX_SAFE_INTEGER : used ?? 0 })
    })
    add([...localFolders, ...nearby], undefined)
    if (hubStart) add(hubStart.folders, hubStart.name)
    const here = from.remote ? "Remote computer" : "This computer"
    places.set(HERE, { directory: localFolders[0] ?? from.base, shown: here, projects: localFolders.length })
    if (hubStart) places.set(HUB, { directory: hubStart.folders[0] ?? "", shown: hubStart.name, hub: hubStart.name, projects: hubStart.folders.length })
    botChats = new Map()
    for (const bot of bots?.bots ?? []) botChats.set(`bot:${bot.name}`, bot.projects.reduce((sum, project) => sum + project.sessions.length, 0))
    for (const bot of bots?.external ?? []) botChats.set(`xbot:${bot.origin}:${bot.id}`, (bot.projects ?? []).reduce((sum, project) => sum + project.sessions.length, 0))
    index = buildSearchIndex({
      // What the service answered is newer than what the window opened with.
      sessions: [past.filter((session) => session.parentId === undefined), [...renewed.values()], sessions.filter((session) => session.parentId === undefined)], bots, gone, chatPaths: true, home: from.home, tmpRoots: [], projects,
      devices: [{ id: HERE, label: here }, ...(hubStart ? [{ id: HUB, label: hubStart.name }] : [])],
    })
    const chats = index.session.flatMap((session, at) => session ? [{ id: session.sessionId as string, lastHumanAt: (session as SessionSummary).lastHumanAt, activityAt: index!.recency[at]! }] : [])
    rank = new Map(visitOrder(chats, from.chats.visits, from.chats.current).map((id, at) => [id, at]))
  }

  /** The newest rebuild of the rows. A key waits for it (`settled`): the rows of an older query are never acted on. */
  let refreshing: Promise<void> = Promise.resolve()
  async function settled() {
    for (let current = refreshing; ; current = refreshing) {
      await current
      if (current === refreshing) return
    }
  }

  /** What the rebuild picks: the folder named `focus` (the one `←` came out of), the row it had (`keep`), or the first. */
  type Pick = { focus?: string | undefined; keep?: boolean }
  /** Whether what arrives late leaves the picked row alone: one moved to by hand, or any while nothing is typed or a folder is walked. Else the best match leads. */
  const stays = () => chosen || !query.trim() || looksLikePath(query.trim())
  /** Rebuilds the rows for the field; a typed path waits for its directory, and a newer key makes the older answer void. */
  function refresh(pick: Pick = {}) {
    picking = pick
    const run = rebuild(pick).finally(() => { if (refreshing === run) picking = undefined })
    refreshing = run
    return settled()
  }
  /** What the rebuild under way picks: something that arrives before it ends takes its place, and picks the same. */
  let picking: Pick | undefined
  /** Rebuilds the rows for what arrived late. */
  const latePick = (): Pick => picking ?? { keep: stays() }
  const arrived = () => refresh(latePick())
  async function rebuild({ focus, keep }: Pick) {
    const from = request
    if (!from) return
    const mine = ++generation
    const typed = query.trim()
    if (!keep) chosen = false
    const before = keep ? list.rows[selected]?.id : undefined
    if (from.attention) {
      const rows = from.attention.rows.filter((row) => foldText(`${row.name} ${row.where}`).includes(foldText(typed)))
      list = { rows, total: rows.length, lines: rows.map((row, at) => ({ row, at })) }
      selected = 0
      requestFrame()
      return
    }
    let folders: FolderChoice[] | undefined
    let found: GoList
    if (onHub()) {
      const read = looksLikePath(typed) ? await browseHub(typed) : undefined
      if (mine !== generation) return
      prefixed = read?.prefixed ?? []
      folders = folderChoices({ folders: hubStart!.folders, query: typed, home: hubHome, browseRoot: HOME_KEY, ...(read?.found ?? {}) })
    } else if (looksLikePath(typed) && !from.remote) {
      const read = await browse(typed, from)
      if (mine !== generation) return
      prefixed = read.prefixed
      folders = folderChoices({ folders: localFolders, opened: localFolders[0], query: typed, home: from.home, ...read.found })
    } else {
      prefixed = []
      if (!index) folders = folderChoices({ folders: typed ? [...localFolders, ...nearby] : localFolders, opened: localFolders[0], query: typed, home: from.home, browseRoot })
    }
    choices = new Map()
    if (folders) {
      found = folderRows(folders, ascii())
      folders.forEach((choice, at) => choices.set(found.rows[at]!.id, choice))
    } else {
      runSearch(index!, typed)
      // Don't preselect a device or folder while the initial chat list is still on its way.
      found = goSections({ index: index!, keep: chosen ? before : undefined, tab: loading && !typed && tab === TAB_ALL ? TAB_CHATS : tab, places, scope: scope === "here" ? {} : undefined, current: from.chats!.current, botOf: from.chats!.botOf, botChats, ascii: ascii() })
      if (tab === TAB_PROJECTS && !typed && browseRoot) {
        // Right under the open folder: the way to a folder no chat was in yet.
        const choice = browseRow(browseRoot)
        const row = folderRow(choice, ascii())
        choices.set(row.id, choice)
        const rows = [...found.rows.slice(0, 1), row, ...found.rows.slice(1)]
        found = { rows, lines: rows.map((each, at) => ({ row: each, at })), total: found.total }
      }
    }
    list = found
    const named = focus !== undefined ? list.rows.findIndex((row) => { const choice = choices.get(row.id); return choice?.typed !== undefined && lastSegment(choice.directory) === focus })
      : before !== undefined ? list.rows.findIndex((row) => row.id === before) : -1
    selected = named >= 0 ? named : before !== undefined ? Math.max(0, Math.min(selected, list.rows.length - 1)) : 0
    // Keep the keyboard walk independent of the chronological list.
    if (!typed && tab === TAB_ALL && before === undefined && focus === undefined && from.chats && (list.rows[0]?.id === from.chats.current || from.chats.visits.walk.length)) {
      // The last visit may stand past the rows shown: the best visited of these, never the chat already open.
      let best = Number.POSITIVE_INFINITY
      list.rows.forEach((row, at) => {
        const visited = row.id === from.chats!.current ? undefined : rank.get(row.id)
        if (visited !== undefined && visited < best) [best, selected] = [visited, at]
      })
    }
    requestFrame()
  }

  /** One question after the typing stops, for the chats past the ones held here; its answer does not move the row picked by hand. */
  function scheduleFind() {
    if (finding !== undefined) clearTimeout(finding)
    finding = undefined
    const turn = ++asking
    const words = query.trim()
    const ask = request?.chats?.find
    if (!ask || !words || looksLikePath(words)) return
    const mine = opening
    finding = setTimeout(() => {
      finding = undefined
      const listed = new Map<string, SessionSummary>(request!.chats!.sessions.filter((session) => session.parentId === undefined && session.archivedAt === undefined).map((session) => [session.sessionId, session]))
      const asked = words.slice(0, 200)
      // One an earlier answer brought is asked for again too: it keeps its place among the best, with the title it has now.
      for (const session of past) listed.delete(session.sessionId)
      for (const id of renewed.keys()) listed.delete(id)
      // One held here under a title that does not match has another title by now, and one archived is back if it is found: both are asked for again.
      const held = (id: string) => { const session = listed.get(id); return session !== undefined && holdsWords(session, asked) }
      const wanted = () => mine === opening && turn === asking
      let matches: readonly string[] = []
      void ask(asked, held, (ids) => { matches = ids }).then((rows) => {
        if (!wanted() || !rows) return
        // What the service says now is all there is past the chats held here: one it no longer gives was archived, deleted or renamed.
        // Only the one picked by hand stays until the next key: without it, the pick would fall on another chat.
        const picked = chosen ? past.find((session) => session.sessionId === list.rows[selected]?.id) : undefined
        let changed = rows.length > 0 || past.length > 0
        past = rows.slice(0, FOUND_MAX)
        const now = new Set<string>(past.map((session) => session.sessionId))
        const there = new Set<string>([...now, ...matches])
        const { sessions, bots, check } = request!.chats!
        const opened = new Map<string, Parameters<typeof holdsWords>[0]>()
        for (const bot of bots?.bots ?? []) for (const project of bot.projects) for (const session of project.sessions) opened.set(session.sessionId, { title: session.title, directory: project.directory })
        for (const session of sessions) if (session.parentId === undefined && session.archivedAt === undefined) opened.set(session.sessionId, session)
        const renew = (session: SessionSummary) => {
          gone.delete(session.sessionId)
          if (opened.has(session.sessionId) && session.parentId === undefined) renewed.set(session.sessionId, session)
        }
        past.forEach(renew)
        for (const id of matches) if (gone.delete(id)) changed = true
        if (picked && !now.has(picked.sessionId)) past = [...past, picked]
        // One of the opening lists that matches and the answer does not name may be gone, renamed, or just left out: only asking for it tells.
        const loose = !past.some((session) => holdsWords(session, asked))
        const unsure = [...opened].filter(([id, session]) => !there.has(id) && holdsWords(renewed.get(id) ?? session, asked, loose)).map(([id]) => id)
        if (check && unsure.length) void check(unsure, wanted).then((found) => {
          if (!wanted() || !found) return
          const kept = chosen ? list.rows[selected]?.id : undefined
          const alive = new Set<string>(found.map((session) => session.sessionId))
          for (const session of found) if (session.sessionId !== kept) renew(session)
          for (const id of unsure) if (id !== kept && !alive.has(id)) gone.add(id)
          reindex()
          return arrived()
        })
        if (!changed) return
        reindex()
        return arrived()
      })
    }, FIND_IDLE_MS)
    finding.unref?.()
  }

  function setQuery(next: string, focus?: string) {
    query = Array.from(next).slice(0, QUERY_MAX).join("")
    confirming = undefined
    scheduleFind()
    return refresh({ focus })
  }

  function setTab(next: number, only?: typeof scope) {
    tab = (next + GO_TABS.length) % GO_TABS.length
    scope = only
    hubListings.clear()
    hubHome = "/"
    confirming = undefined
    return refresh()
  }

  /** Drops the hub's projects that are only mirrored here (their folder is not on this machine): they belong to the hub's device. The open folder always stays. */
  async function existing({ folders, hubFolders, remote }: GoToRequest): Promise<string[]> {
    if (remote || !hubFolders?.size) return [...folders]
    const found = await Promise.all(folders.map((folder, at) => at === 0 || !hubFolders.has(folder) ? folder : stat(folder).then(() => folder, () => undefined)))
    return found.filter((folder): folder is string => folder !== undefined)
  }

  /** Takes a set of data: what the terminal holds when the window opens, then the daemon's answer. */
  async function take(next: GoToRequest, mine: number, pick: Pick) {
    request = next
    if (next.attention) return refresh()
    hubStart = next.hubStart ?? hubStart
    localFolders = next.folders
    browseRoot = next.remote ? undefined : usualRoot({ folders: next.folders, home: next.home })
    const root = browseRoot && expandTyped({ typed: browseRoot, base: next.base, home: next.home })
    // Folders found beside an earlier set of projects: not those this set knows, nor those of another place.
    const listed = new Set(next.folders)
    nearby = nearby.filter((folder) => root !== undefined && dirname(folder) === root && !listed.has(folder))
    reindex()
    const drawn = refresh(pick)
    // On its own: a slow disk holds back neither the window nor the daemon's answer.
    if (root) void findNearby(next, mine, root)
    const kept = await existing(next)
    if (mine !== opening || request !== next || kept.length === next.folders.length) return drawn
    localFolders = kept
    reindex()
    await arrived()
  }
  /** The folders beside the projects that no chat was in yet. */
  async function findNearby(next: GoToRequest, mine: number, root: string) {
    const known = new Set(next.folders)
    const others = (await readDirectories(root)).filter((name) => !name.startsWith(".")).map((name) => join(root, name)).filter((folder) => !known.has(folder)).sort()
    const skipped = await Promise.all(others.map((folder) => next.skip?.(folder)))
    const beside = others.filter((_folder, at) => !skipped[at])
    if (mine !== opening || request !== next || beside.join("\n") === nearby.join("\n")) return
    nearby = beside
    reindex()
    await arrived()
  }

  /** Opens the window on `next`; `later` is the same request with what the daemon was asked for, taken when it arrives without moving the pick. */
  async function show(next: GoToRequest, later?: Promise<GoToRequest | undefined>) {
    close()
    const mine = ++opening
    tab = next.tab === "projects" ? TAB_PROJECTS : TAB_ALL
    loading = later !== undefined
    await take(next, mine, {})
    void later?.then((full) => {
      if (mine !== opening) return
      loading = false
      return full ? take(full, mine, latePick()) : arrived()
    }, () => { if (mine === opening) { loading = false; void arrived() } })
    if (mine === opening && !hubStart && next.findHub) void next.findHub().then((found) => {
      if (!found || mine !== opening || hubStart) return
      hubStart = found
      reindex()
      return arrived()
    }, () => {})
  }

  /** Closes the window; the prompt keeps the keyboard. */
  function close() {
    if (!request) return
    request = undefined
    opening++
    generation++
    if (finding !== undefined) clearTimeout(finding)
    finding = undefined
    past = []
    renewed.clear()
    gone.clear()
    nearby = []
    hubStart = undefined
    query = ""
    scope = undefined
    selected = 0
    list = EMPTY
    index = undefined
    places = new Map()
    botChats = new Map()
    rank = new Map()
    choices = new Map()
    prefixed = []
    confirming = undefined
    loading = false
    card = undefined
    hubListings.clear()
    hubHome = "/"
    listings.clear()
    gits.clear()
    requestFrame()
  }

  /**
   * Enter on a folder row: the chat starts in it, on the device that is showing; `Browse folders…` opens the usual code root in the field; a
   * `create folder` row asks once more, and makes the folder (with its parents) only on the second Enter (this machine's).
   */
  async function startFolder(from: GoToRequest, choice: FolderChoice) {
    if (choice.kind === "browse") return void await setQuery(choice.typed ?? HOME_KEY)
    if (choice.kind === "create") {
      if (confirming !== choice.directory) {
        confirming = choice.directory
        return requestFrame()
      }
      try { await mkdir(choice.directory, { recursive: true }) }
      catch (error) {
        confirming = undefined
        return say(`could not create ${choice.detail} · ${error instanceof Error ? error.message.replace(/^[A-Z]+: /, "") : "unknown error"}`, "warning")
      }
    }
    const hub = onHub() ? hubStart : undefined
    close()
    await (hub ?? from).start(choice.directory)
  }

  /** A chat as it is listed: the daemon's summary, or the little the bots' report says of an older chat of a bot. */
  const sessionOf = (id: string) => index?.session[index.id.indexOf(id)] as SessionSummary | undefined
  /** The newest chat of a bot, from the list the daemon gave. */
  function lastChat(id: string): string | undefined {
    const { bots } = request?.chats ?? {}
    const bot = bots?.bots.find((candidate) => `bot:${candidate.name}` === id) ?? bots?.external.find((candidate) => `xbot:${candidate.origin}:${candidate.id}` === id)
    return (bot?.projects ?? []).flatMap((project) => project.sessions).reduce<{ sessionId: string; updatedAt: number } | undefined>((latest, chat) => !latest || chat.updatedAt > latest.updatedAt ? chat : latest, undefined)?.sessionId
  }

  /** Enter (`fresh` false) opens the picked row; Ctrl+N (`fresh`) starts a new chat where it says. */
  async function act(fresh: boolean) {
    const from = request
    if (!from) return
    const row = list.rows[selected]
    if (from.attention) {
      if (!row || fresh) return
      close()
      return from.attention.open(row.id)
    }
    const typed = query.trim()
    // A remote terminal reads no disk: it starts in the typed absolute path, not in the longer one of a row that begins like it.
    if (from.remote && typed.startsWith("/") && !onHub() && (!row || !chosen)) { close(); return from.start(typed) }
    const choice = row && choices.get(row.id)
    if (choice) return startFolder(from, choice)
    const { chats } = from
    if (!row || !chats) return say(looksLikePath(typed) ? "that is not a directory" : "nothing picked · type a name or a path", "warning")
    const place = places.get(row.id)
    const hub = hubStart
    if (row.kind === "chat") {
      const session = fresh ? sessionOf(row.id) : undefined
      const bot = session && chats.botOf(session)
      close()
      if (!fresh) return chats.open(row.id as SessionId)
      if (session?.hub !== undefined && session.hub === hub?.name && session.hubDirectory) return hub.start(session.hubDirectory)
      if (bot) return chats.chatWith(bot.id, session!.directory)
      return from.start(session?.directory ?? from.folders[0] ?? from.base)
    }
    if (row.kind === "bot") {
      const last = fresh ? undefined : lastChat(row.id)
      close()
      return last ? chats.open(last as SessionId) : chats.chatWith(row.id)
    }
    if (row.kind === "device") {
      const only = place?.hub ? "hub" as const : "here" as const
      // A hub with no folder known yet: its disk is walked instead.
      if (!fresh || !place?.directory) { query = fresh ? HOME_KEY : ""; return setTab(TAB_PROJECTS, only) }
    }
    if (!place) return
    close()
    await (place.hub ? hub! : from).start(place.directory)
  }

  /** What Tab and `→` put in the field to go into a row: a directory's path, the root of `Browse folders…`; nothing for any other row. */
  function enterTarget(row: GoRow | undefined) {
    const choice = row && choices.get(row.id)
    if (choice) return choice.kind === "create" ? undefined : choice.typed ?? `${choice.detail.replace(/\/+$/, "")}/`
    const place = row?.kind === "project" && !request?.remote ? places.get(row.id) : undefined
    return place && !place.hub ? `${place.shown.replace(/\/+$/, "")}/` : undefined
  }

  function move(step: number, wrap = true) {
    const size = list.rows.length
    chosen = size > 0
    if (size) selected = wrap ? (selected + step + size) % size : Math.max(0, Math.min(size - 1, selected + step))
  }

  async function mouse(button: number, column: number, row: number, press: boolean) {
    const plain = button & ~(4 | 8 | 16)
    if (plain === 64 || plain === 65) return move(plain === 64 ? -1 : 1)
    if (plain !== 0 || !press || !card) return
    const hit = card.hits.find((each) => each.row === row - 1 - card!.top && column - 1 - card!.left >= each.from && column - 1 - card!.left < each.to)
    if (hit?.tab !== undefined) await setTab(hit.tab)
    else if (hit?.pick !== undefined) { selected = hit.pick; chosen = true; await act(false) }
  }

  /** The window's keys; every key belongs to it while it is open, the mouse included (the wheel moves the pick, a click opens it). */
  async function key(key: string): Promise<boolean> {
    if (!request) return false
    // Rows of an older query (a pasted path still being read) are never acted on: the key waits for the newest rows.
    await settled()
    if (!request) return true
    const report = MOUSE.exec(key)
    if (report) {
      await mouse(Number(report[1]), Number(report[2]), Number(report[3]), report[4] === "M")
      requestFrame()
      return true
    }
    const arrow = APPLICATION_ARROWS[key] ?? key
    const waiting = confirming !== undefined
    if (key !== "\r") confirming = undefined
    if (key === "\x1b" || key === "\x03") { if (waiting) requestFrame(); else close() }
    else if (arrow === "\x1b[A") move(-1)
    else if (key === "\x0b" && !query && tab === TAB_ALL && list.rows[selected]?.kind === "chat" && list.rows[selected + 1]?.kind !== "chat") selected = 0
    else if (arrow === "\x1b[B" || key === "\x0b") move(1)
    else if (key === "\x1b[5~") move(-PAGE, false)
    else if (key === "\x1b[6~") move(PAGE, false)
    else if (key === "\r") await act(false)
    else if (key === "\x0e") await act(true)
    else if (key === "\t" && browsing()) {
      // Tab completes the typed name, then walks into the picked directory, as it does after `/cd`.
      const choice = choices.get(list.rows[selected]?.id ?? "")
      const { head, partial } = parseBrowse(query.trim())
      const picked = choice?.kind === "path" && choice.typed !== undefined ? lastSegment(choice.directory) : undefined
      const next = completeTab({ head, partial, prefixed, picked })
      if (next !== undefined) await setQuery(next)
    } else if (key === "\t" && !request.chats) {
      const next = enterTarget(list.rows[selected])
      if (next !== undefined) await setQuery(next)
    } else if ((key === "\t" || key === "\x1b[Z") && request.chats && !browsing()) await setTab(tab + (key === "\t" ? 1 : -1))
    else if (arrow === "\x1b[C") {
      const next = enterTarget(list.rows[selected])
      if (next !== undefined) await setQuery(next)
    } else if (arrow === "\x1b[D") {
      const up = browsing() ? goUp({ typed: query, home: homeNow() }) : undefined
      if (up !== undefined) await setQuery(up, lastSegment(query))
    } else if (key === "\x7f" || key === "\b") {
      if (query) {
        const erased = browsing() ? eraseBack({ typed: query, home: homeNow() }) : undefined
        if (erased !== undefined) await setQuery(erased, lastSegment(query))
        else await setQuery(Array.from(query).slice(0, -1).join(""))
      } else if (scope) await setTab(tab)
    } else if (key === "\x15") await setQuery("")
    else if (key === "\x17") await setQuery(query.replace(/[^/\s]*[/\s]*$/, ""))
    else if (PRINTABLE.test(key)) await setQuery(query + key)
    requestFrame()
    return true
  }

  /** A bracketed paste while the window is open: one line added to the field (a path, usually). False when it is not open. */
  function paste(text: string): boolean {
    if (!request) return false
    const line = text.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim()
    if (line) void setQuery(query + line)
    requestFrame()
    return true
  }

  /** What Enter and Ctrl+N do on the picked row, in words. */
  function actionsOf(row: GoRow | undefined): { enter: string; fresh?: string } {
    if (request?.attention) return { enter: "open chat" }
    const choice = row && choices.get(row.id)
    if (choice) return { enter: choice.kind === "browse" ? "browse" : choice.kind === "create" ? "create it and start a chat" : "new chat here" }
    if (row?.kind === "chat") return { enter: "open", fresh: row.tag ? `new chat with ${row.tag.text}` : "new chat here" }
    if (row?.kind === "bot") return { enter: lastChat(row.id) ? "open its last chat" : "new chat", fresh: `new chat with ${row.name}` }
    if (row?.kind === "device") return { enter: "its projects", fresh: `new chat on ${row.id === HERE ? "this computer" : row.name}` }
    return { enter: row || request?.remote ? "new chat here" : "open" }
  }

  /** The picked row in full, for the side of a wide card. */
  function detailOf(row: GoRow | undefined): GoDetail | undefined {
    const from = request
    if (!from || !row) return undefined
    if (row.detail) return row.detail
    const computer = places.get(HERE)?.shown ?? "This computer"
    const place = places.get(row.id)
    if (row.kind === "chat") {
      const session = sessionOf(row.id)
      if (!session) return undefined
      const folder = chatFolder(session, tilde(session.directory, from.home))
      return { fields: [["Project", folder ?? ""], ...(session.model ? [["Model", modelWithEffort(session.model.model, session.model.effort, state.modelReport)] as const] : []), ["Device", session.hub ?? computer]], message: session.summary }
    }
    if (row.kind === "bot") {
      const { bots } = from.chats ?? {}
      const bot = bots?.bots.find((candidate) => `bot:${candidate.name}` === row.id) ?? bots?.external.find((candidate) => `xbot:${candidate.origin}:${candidate.id}` === row.id)
      return { fields: [["Chats", String(botChats.get(row.id) ?? 0)], ...(bot?.model ? [["Model", modelWithEffort(bot.model, undefined, state.modelReport)] as const] : [])], message: bot?.description }
    }
    if (row.kind === "device") return { fields: [["Projects", String(place?.projects ?? 0)], ...(place?.hub && hubStart?.model ? [["Model", modelWithEffort(hubStart.model, undefined, state.modelReport)] as const] : [])] }
    const choice = choices.get(row.id)
    return { fields: [["Path", place?.shown ?? choice?.detail ?? ""], ["Device", place?.hub ?? (onHub() ? hubStart!.name : computer)]] }
  }

  function emptyText(): string {
    if (request?.attention) return query.trim() ? "No match" : "Nothing needs you"
    const typed = query.trim()
    if (looksLikePath(typed)) return request?.remote && !onHub() ? "↵ starts a chat in that folder" : "No such directory"
    if (loading) return "Loading…"
    if (typed) return "No match · type ~/ or a path to browse folders"
    return tab === TAB_PROJECTS || !request?.chats ? "No recent folder · type ~/ or a path" : tab === TAB_ALL || tab === TAB_CHATS ? "No chat yet" : "No bots yet · /bot new makes one"
  }

  /** The card over the screen; undefined once it is closed, or when the terminal has no room for one (it then closes: no window takes keys unseen). */
  function overlay(options: { width: number; height: number; ascii: boolean }): CardOverlay | undefined {
    if (!request) return undefined
    const layout = modalLayout({ width: options.width, height: options.height, requested: goCardWidth(options.width) })
    if (!layout) return void queueMicrotask(close)
    const row = list.rows[selected]
    const waiting = confirming !== undefined && choices.get(row?.id ?? "")?.directory === confirming
    const scoped = onHub() ? hubStart!.name : scope === "here" ? "this computer" : undefined
    const { body, hits } = renderGoTo({
      query, list, selected, inner: layout.inner, room: layout.room, now: ctx.now(), ascii: options.ascii, spinner: state.pulse && !state.reducedMotion ? SPINNER_FRAMES[state.spinFrame % SPINNER_FRAMES.length] : undefined, browsing: browsing(),
      tab: request.chats ? browsing() ? TAB_PROJECTS : tab : undefined,
      ...(scoped ? { scope: `on ${scoped}` } : {}),
      detail: detailOf(row), actions: actionsOf(row), empty: options.ascii ? emptyText().replace("↵", "enter").replace("…", "...").replace(" · ", " - ") : emptyText(),
      ...(waiting ? { warning: `${options.ascii ? "enter" : "↵"} again makes the folder${options.ascii ? "," : " ·"} any other key cancels` } : {}),
    })
    const drawn = modalCard({ title: request.title, body, layout, width: options.width, height: options.height })
    card = { top: drawn.top + (layout.airy ? 3 : 1), left: drawn.left + CARD_PADDING, hits }
    return drawn
  }

  return {
    isOpen: () => request !== undefined, show, close, key, paste, overlay,
    query: () => query, tab: () => tab, rows: () => list.rows, selected: () => list.rows[selected], choices: () => list.rows.flatMap((row) => choices.get(row.id) ?? []),
  }
}
