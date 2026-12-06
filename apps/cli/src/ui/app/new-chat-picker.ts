import { mkdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { completeTab, eraseBack, expandTyped, goUp, isGitRepo, kindOfPath, lastSegment, nameToCreate, parseBrowse, rankNames, readDirectories, usualRoot } from "../../view/new-chat-browse"
import { folderChoices, looksLikePath, renderNewChatBody, type FolderChoice } from "../../view/new-chat-picker"
import { modalCard, modalLayout, type CardOverlay } from "../../view/modal-card"
import type { AppContext } from "./context"

/**
 * The "New chat" modal (docs/sidebar.md): opened by `/new`, the leader chord, the list's `+ New chat…` row, the `+` that ends a bot's row
 * and `n`. A card over the screen that takes the keyboard while it is open. It lists the devices a chat can start on (this computer, and
 * the sync hub when this machine has one), the recent folders of the device first; text that starts like a path browses its disk, local
 * folders from this machine and the hub's through the daemon. Loaded by its first use; closed, it holds no timer and does no work. Each
 * directory is read once, on the key press that needs it and bounded, kept until the modal closes, and never read while a frame is drawn.
 */
export type NewChatPicker = ReturnType<typeof createNewChatPicker>

/** A sync hub whose token can run chats: its folders are listed by the hub, and a chat started there runs on it (docs/sync.md, "Start on the hub"). */
export type HubStart = { name: string; folders: readonly string[]; model?: string; list(path: string): Promise<{ directory: string; names: string[] }>; start(directory: string): Promise<void> }

export type PickRequest = {
  title: string
  /** The open folder first, then the others in the order to offer them. */
  folders: readonly string[]
  /** What a relative path is read from. */
  base: string
  home: string
  remote: boolean
  start(directory: string): Promise<void>
  /** The listed folders that hold a chat the sync hub owns: only these can be a hub's project mirrored here, so only these are dropped when missing on this machine. */
  hubFolders?: ReadonlySet<string>
  /** The hub this machine already knows from its chats; a second device in the modal. `list` rejects with the hub's reason. */
  hubStart?: HubStart
  /** Asked once when no hub is known yet, after the modal is up: the hub this machine syncs with, if it has one. */
  findHub?(): Promise<HubStart | undefined>
}

const QUERY_MAX = 300
const MAX_SHOWN = 60
const MAX_CACHED = 64
/** The widest card: a folder list reads better narrower than the palette. */
const CARD_WIDTH = 76
const HOME_KEY = "~/"
/** The arrows of a terminal in application-cursor mode. */
const APPLICATION_ARROWS: Record<string, string> = { "\x1bOA": "\x1b[A", "\x1bOB": "\x1b[B", "\x1bOC": "\x1b[C", "\x1bOD": "\x1b[D" }
const PRINTABLE = /^[^\x00-\x1f\x7f]+$/
/** An SGR mouse report: its button (64 and 65 are the wheel). */
const MOUSE = /^\x1b\[<(\d+);/

export function createNewChatPicker(ctx: AppContext) {
  const { requestFrame, say } = ctx
  let request: PickRequest | undefined
  let query = ""
  let selected = 0
  let choices: FolderChoice[] = []
  /** Incremented by every query, so a directory read that finishes after a newer key is dropped. */
  let generation = 0
  let hubStart: HubStart | undefined
  /** The folders of this machine that still exist: `request.folders` less the ones deleted or moved. */
  let localFolders: readonly string[] = []
  /** On the hub's device (Tab): the field lists what the hub lists, and Enter starts the chat on the hub. */
  let hubMode = false
  /** The hub's home folder, learned from its first listing, so `~/` and `←` mean the hub's. */
  let hubHome = "/"
  const hubListings = new Map<string, Promise<{ directory: string; names: string[] } | undefined>>()
  let browseRoot: string | undefined
  /** The directory a `+ create folder` row waits to make, after its first Enter. */
  let confirming: string | undefined
  /** The names the last typed path read from the disk that start with what is typed: what Tab completes. */
  let prefixed: string[] = []
  const listings = new Map<string, Promise<string[]>>()
  const gits = new Map<string, Promise<boolean>>()

  const browsing = () => request !== undefined && (!request.remote || hubMode) && looksLikePath(query)
  const homeNow = () => hubMode ? hubHome : request?.home ?? ""
  const devices = () => request ? ["This computer", ...(hubStart ? [hubStart.name] : [])] : []
  const titleNow = () => request ? `${request.title}${hubMode && hubStart?.model ? ` · ${hubStart.model}` : ""}` : ""

  /** The hub's listing of a directory as typed, asked once per press and kept while the modal is open; a refusal is said once and lists nothing. */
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
  async function browse(typed: string, from: PickRequest) {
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
        completions: shown.map((name, index) => ({ directory: join(directory, name), typed: `${head}${name}/`, git: flags[index] === true })),
        prefixCount,
        ...(kind === undefined && nameToCreate(typed) ? { create: target } : {}),
      },
    }
  }

  /** The newest rebuild of the rows. A key waits for it (`settled`): the rows of an older query are never acted on. */
  let refreshing: Promise<void> = Promise.resolve()
  async function settled() {
    for (let current = refreshing; ; current = refreshing) {
      await current
      if (current === refreshing) return
    }
  }

  /** Rebuilds the rows for the field; a typed path waits for its directory, and a newer key makes the older answer void. */
  function refresh(focus?: string) {
    const run = rebuild(focus)
    refreshing = run
    return run
  }
  async function rebuild(focus?: string) {
    const from = request
    if (!from) return
    const mine = ++generation
    const typed = query.trim()
    let next: FolderChoice[]
    if (hubMode && hubStart) {
      const read = looksLikePath(typed) ? await browseHub(typed) : undefined
      if (mine !== generation || request !== from) return
      prefixed = read?.prefixed ?? []
      next = folderChoices({ folders: hubStart.folders, query: typed, home: hubHome, browseRoot: HOME_KEY, ...(read?.found ?? {}) })
    } else if (looksLikePath(typed) && !from.remote) {
      const read = await browse(typed, from)
      if (mine !== generation || request !== from) return
      prefixed = read.prefixed
      next = folderChoices({ folders: localFolders, opened: localFolders[0], query: typed, home: from.home, ...read.found })
    } else {
      prefixed = []
      next = folderChoices({ folders: localFolders, opened: localFolders[0], query: typed, home: from.home, browseRoot })
    }
    choices = next
    const named = focus === undefined ? -1 : choices.findIndex((choice) => choice.typed !== undefined && lastSegment(choice.directory) === focus)
    selected = named >= 0 ? named : Math.max(0, Math.min(selected, choices.length - 1))
    requestFrame()
  }

  /** The field takes this text; the first row is picked, or the folder named `focus` (the one `←` came out of). */
  function setQuery(next: string, focus?: string) {
    query = Array.from(next).slice(0, QUERY_MAX).join("")
    selected = 0
    confirming = undefined
    return refresh(focus)
  }

  /** Tab: the next device. Its own recent folders come first, with nothing typed. */
  async function switchDevice() {
    if (!hubStart) return
    hubMode = !hubMode
    hubListings.clear()
    hubHome = "/"
    await setQuery("")
  }

  /** Drops the hub's projects that are only mirrored here (their folder is not on this machine): they belong to the hub's device. The open folder always stays. */
  async function existing({ folders, hubFolders, remote }: PickRequest): Promise<string[]> {
    if (remote || !hubFolders?.size) return [...folders]
    const found = await Promise.all(folders.map((folder, index) => index === 0 || !hubFolders.has(folder) ? folder : stat(folder).then(() => folder, () => undefined)))
    return found.filter((folder): folder is string => folder !== undefined)
  }

  async function show(next: PickRequest) {
    request = next
    hubStart = next.hubStart
    hubMode = false
    hubListings.clear()
    localFolders = next.folders
    browseRoot = next.remote ? undefined : usualRoot({ folders: next.folders, home: next.home })
    void setQuery("")
    const kept = await existing(next)
    if (request !== next) return
    if (kept.length !== next.folders.length) {
      localFolders = kept
      if (!hubMode) await refresh()
    }
    if (!hubStart && next.findHub) void next.findHub().then((found) => {
      if (!found || request !== next || hubStart) return
      hubStart = found
      requestFrame()
    }, () => {})
  }

  /** Closes the modal; the prompt keeps the keyboard. */
  function close() {
    if (!request) return
    request = undefined
    hubStart = undefined
    generation++
    query = ""
    choices = []
    prefixed = []
    hubMode = false
    hubListings.clear()
    confirming = undefined
    listings.clear()
    gits.clear()
    requestFrame()
  }

  /**
   * Enter on a row. A folder starts the chat in it, on the device that is showing; `Browse folders…` opens the usual code root in the field; a
   * `+ create folder` row asks once more, and makes the folder (with its parents) only on the second Enter (this machine's). With no row, a remote
   * terminal (which reads no disk) starts in the typed absolute path.
   */
  async function start() {
    await settled()
    const from = request
    if (!from) return
    const typed = query.trim()
    const choice = choices[selected]
    if (choice?.kind === "browse") return void await setQuery(choice.typed ?? HOME_KEY)
    if (choice?.kind === "create") {
      if (confirming !== choice.directory) {
        confirming = choice.directory
        return requestFrame()
      }
      try { await mkdir(choice.directory, { recursive: true }) }
      catch (error) {
        confirming = undefined
        return say(`could not create ${choice.detail} · ${error instanceof Error ? error.message.replace(/^[A-Z]+: /, "") : "unknown error"}`, "warning")
      }
    } else confirming = undefined
    const directory = choice?.directory ?? (from.remote && typed.startsWith("/") ? typed : undefined)
    if (!directory) return say(looksLikePath(typed) ? "that is not a directory" : "no folder picked · type a name or a path", "warning")
    const onHub = hubMode ? hubStart : undefined
    close()
    await (onHub ? onHub.start(directory) : from.start(directory))
  }

  /** What Tab and `→` put in the field to go into a row: a directory's path, the root of `Browse folders…`; nothing for a folder to create. */
  const enterTarget = (choice: FolderChoice | undefined) => !choice || choice.kind === "create" ? undefined : choice.typed ?? `${choice.detail.replace(/\/+$/, "")}/`

  /** The modal's keys; every key belongs to it while it is open, the mouse included (the wheel moves the pick). */
  async function key(key: string): Promise<boolean> {
    if (!request) return false
    const mouse = MOUSE.exec(key)
    if (mouse) {
      const wheel = Number(mouse[1]) & ~(4 | 8 | 16)
      if (choices.length && (wheel === 64 || wheel === 65)) selected = (selected + (wheel === 64 ? -1 : 1) + choices.length) % choices.length
      requestFrame()
      return true
    }
    // Rows of an older query (a pasted path still being read) are never acted on: the key waits for the newest rows.
    await settled()
    if (!request) return true
    const arrow = APPLICATION_ARROWS[key] ?? key
    const waiting = confirming !== undefined
    if (key !== "\r") confirming = undefined
    if (key === "\x1b" || key === "\x03") { if (waiting) requestFrame(); else close() }
    else if (arrow === "\x1b[A" || key === "\x10") selected = choices.length ? (selected - 1 + choices.length) % choices.length : 0
    else if (arrow === "\x1b[B" || key === "\x0e") selected = choices.length ? (selected + 1) % choices.length : 0
    else if (key === "\r") await start()
    else if (key === "\t" && hubStart) await switchDevice()
    else if (key === "\t") {
      // With one device Tab completes the typed name, then walks into the picked directory, as it does after `/cd`.
      const choice = choices[selected]
      if (browsing()) {
        const { head, partial } = parseBrowse(query.trim())
        const picked = choice?.kind === "path" && choice.typed !== undefined ? lastSegment(choice.directory) : undefined
        const next = completeTab({ head, partial, prefixed, picked })
        if (next !== undefined) await setQuery(next)
      } else {
        const next = enterTarget(choice)
        if (next !== undefined) await setQuery(next)
      }
    } else if (arrow === "\x1b[C") {
      const next = enterTarget(choices[selected])
      if (next !== undefined) await setQuery(next)
    } else if (arrow === "\x1b[D") {
      const up = browsing() ? goUp({ typed: query, home: homeNow() }) : undefined
      if (up !== undefined) await setQuery(up, lastSegment(query))
    } else if (key === "\x7f" || key === "\b") {
      if (query) {
        const erased = browsing() ? eraseBack({ typed: query, home: homeNow() }) : undefined
        if (erased !== undefined) await setQuery(erased, lastSegment(query))
        else await setQuery(Array.from(query).slice(0, -1).join(""))
      }
    } else if (key === "\x15") await setQuery("")
    else if (key === "\x17") await setQuery(query.replace(/[^/\s]*[/\s]*$/, ""))
    else if (PRINTABLE.test(key)) await setQuery(query + key)
    requestFrame()
    return true
  }

  /** A bracketed paste while the modal is open: one line added to the field (a path, usually). False when it is not open. */
  function paste(text: string): boolean {
    if (!request) return false
    const line = text.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim()
    if (line) void setQuery(query + line)
    requestFrame()
    return true
  }

  /** The card over the screen; undefined once it is closed, or when the terminal has no room for one (it then closes: no modal takes keys unseen). */
  function overlay(options: { width: number; height: number; ascii: boolean }): CardOverlay | undefined {
    if (!request) return undefined
    const layout = modalLayout({ width: options.width, height: options.height, requested: CARD_WIDTH })
    if (!layout) return void queueMicrotask(close)
    const waiting = confirming !== undefined && choices[selected]?.kind === "create" && choices[selected]?.directory === confirming
    const names = devices()
    const body = renderNewChatBody({ devices: names, device: hubMode ? 1 : 0, query, choices, selected, inner: layout.inner, room: layout.room, ascii: options.ascii, confirming: waiting, browsing: browsing() })
    return modalCard({ title: titleNow(), body, layout, width: options.width, height: options.height })
  }

  return { isOpen: () => request !== undefined, show, close, key, paste, overlay, query: () => query, choices: () => choices, device: () => hubMode ? 1 : 0, devices }
}
