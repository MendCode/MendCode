import { createHash, randomUUID } from "node:crypto"
import { PROTOCOL_VERSION } from "@mendcode/protocol/wire"
import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import path from "node:path"
import { BOT_HOME_CAPABILITY, MAX_SYNC_BLOB_CHUNK_BYTES, MAX_SYNC_UPLOAD_BLOB_BYTES, MAX_SYNC_UPLOAD_FILE_BYTES, type Command, type QueueId, SYNC_PAGE_BYTES, SYNC_PAGE_EVENTS, SYNC_ROSTER_SESSIONS, SYNC_TAIL_SESSIONS, type SessionEvent, type SessionId, type SyncCodeSnapshot, type SyncPeerInput, type SyncProjectRef } from "@mendcode/protocol"
import type { SyncSessionRow, SyncState } from "@mendcode/store"
import { SYNCED_SETTINGS } from "../config-bundle/classify"
import { syncEvents, transferable } from "../sync-blobs"
import { FOLDER_READS as FOLDER_READS_LIST, hubLacksFolders } from "./run-peer"
import { HUB_ASK_COMMANDS, HUB_COMMANDS, HUB_NOW_COMMANDS, HUB_ONCE, hubOnlyRefusal } from "./hub-commands"
import { blobRefs, canonical, settledPrefix, syncedMessages, SyncRefusal, withDirectory } from "./ingest"
import { applyMemory, memoryToWire } from "./memories"
import { createProjectIndex, homeCodeRoots } from "./projects"
import { syncTarget, type SyncConfig } from "./config"
import { releaseCopiedChildren } from "./repair"
import type { SyncPorts } from "./index"

/** Requests one sync round may send: a large backlog drains over several rounds instead of holding the hub. */
const ROUND_REQUESTS = 64
/** Events of an unfinished turn held back at most (they wait until the turn ends); a longer turn is left out and noted. */
const MAX_CARRY_EVENTS = 20_000
const MAX_CARRY_BYTES = 16 * 1024 * 1024
/** Sessions untouched on the hub for longer are not copied here (they are still listed by `mendcode sync status`). */
const MIRROR_DAYS = 30
const MAX_BACKOFF_MS = 60_000
/** How long a handover waits for the hub to get a project's code ready, and how often it asks. */
const CODE_READY_MS = 10 * 60_000
const CODE_POLL_MS = 2_000
/** The longest wait between tries to reach the hub while a command is held or a chat runs there. */
const RECONNECT_MAX_MS = 2_000
/** Longest a following device waits before comparing its configuration with the hub again. */
const FOLLOW_SUMMARY_MAX = 300
/** Blobs whose download a round left unfinished keep their chunks for the next one (at most this many, 8 MiB each). */
const MAX_PARTIAL_BLOBS = 2
/** Chunks of one attachment sent to the hub before the first is answered. */
const PUT_WINDOW = 6
/** A PNG smaller than this is sent as it is, without looking at its size in pixels. */
const MIN_SHRINK_BYTES = 256 * 1024
/** Why a hub chat's copy stops for good (a turn longer than one carry); any other copy error is tried again on the hub's next change. */
const TOO_LARGE_NOTE = "one of its turns is too large to copy"

type Summary = { sessionId: SessionId; cseq: number; deleted?: true; title?: string; directory?: string; project?: SyncProjectRef; lastSeq?: number; createdAt?: number; updatedAt?: number; archived?: boolean; pinned?: boolean; busy?: boolean; lease?: { holder: string; epoch: number; until: number } }
const FOLDER_READS: ReadonlySet<string> = new Set(FOLDER_READS_LIST)
/** What the hub's `tail` answers: new events per session. */
type TailPage = { sessionId: SessionId; events: SessionEvent[]; hasMore: boolean; lastSeq: number }
/** Commands a device could not send because the hub was not reachable wait (bounded, for a limited time) and go out when it is back. */
const MAX_HELD = 32
const HELD_MAX_AGE_MS = 10 * 60_000
/**
 * How long a person's command waits for a connection to the hub that is still opening. Past it, what can wait is held and the rest
 * is refused; the connection keeps opening for the next round. A hub that drops packets would otherwise keep a prompt 30 s per try.
 */
const COMMAND_CONNECT_WAIT_MS = 2_500
/** Answers of prompts already sent or given up, by `clientRequestId`, kept so a terminal asking again learns what became of its prompt. */
const MAX_PROMPT_OUTCOMES = 256
/** The hub's last model report per chat, shown while the hub cannot be asked (the chats opened last; each holds the hub's model list). */
const MAX_HUB_MODELS = 8
/** How long one `tail` waits on the hub for news, and how long a failed one waits before trying again (doubling). */
const TAIL_WAIT_MS = 20_000
const TAIL_RETRY_MS = 250
const TAIL_RETRY_MAX_MS = 5_000
/**
 * With a hub that pushes its change feed, a round is only a check: the whole of it (the hub's feeds, the local lists and the leases)
 * runs this often, and between those rounds only what a signal marked runs (a feed frame, a local rename, a finished turn).
 */
const RECONCILE_MS = 60_000
/** A signal that something changed locally brings the next round this soon (several signals share one round). */
const KICK_MS = 1_200
/** Preference settings and the look are compared with the hub's at most this often. */
const PREFERENCES_MS = 30_000
/** A hub that does not know `tail` (an older build) is asked again after this long. */
const TAIL_UNSUPPORTED_MS = 10 * 60_000
/** The sync state's record of the last comparison of the configuration with the hub (`follow`): when, and what it said. */
const FOLLOW_KEY = "follow-last"
/** The kept record; a damaged one, or one dated after `now` (the clock went back), reads as never, so following is never stuck. */
export function lastFollow(text: string | undefined, now: number): { at: number; ok: boolean; summary: string } {
  try {
    const kept = JSON.parse(text ?? "") as { at?: unknown; ok?: unknown; summary?: unknown }
    if (typeof kept.at === "number" && kept.at > 0 && kept.at <= now) return { at: kept.at, ok: kept.ok !== false, summary: typeof kept.summary === "string" ? kept.summary.slice(0, FOLLOW_SUMMARY_MAX) : "" }
  } catch {}
  return { at: 0, ok: true, summary: "" }
}
type Meta = { title: string; archived: boolean; pinned: boolean }
class RoundDone extends Error {}
/** The hub could not be reached or did not answer: the round stops and backs off; nothing is marked. */
class TransportError extends Error {}
/** The connection to the hub did not open within `COMMAND_CONNECT_WAIT_MS`; it is still trying. */
class ConnectSlow extends Error {}
/** Errors that stop the whole round; anything else is about one session, which is noted and skipped. */
const roundError = (error: unknown) => error instanceof RoundDone || error instanceof TransportError

/** Measuring only: a harness sets it to learn what each step of a round costs. */
let traceStep: ((label: string) => () => void) | undefined
export const setSyncTrace = (trace: typeof traceStep) => { traceStep = trace }

/**
 * The device side: mirrors the hub's sessions here, copies this machine's turns of the sessions it holds the lease of back to the
 * hub, and syncs memories and preference settings. One request at a time, a bounded number per round; nothing runs while the hub
 * is unreachable except a backed-off reconnect.
 */
/** Why the hub cannot take this work, from what it said about itself; undefined when it can, or when it is too old to say. */
export function hubRefusal({ hub, required, hello }: { hub: string; required: string; hello: Record<string, unknown> }): string | undefined {
  // A hub from before this check says nothing about itself: it answers the command as it always did.
  if (typeof hello.version !== "string" || !Array.isArray(hello.features)) return
  if (hello.protocolVersion !== PROTOCOL_VERSION) return `${hub} (${hello.version}) does not support protocol ${PROTOCOL_VERSION}. Update MendCode on the hub before starting work.`
  if (!hello.features.includes(required)) return `${hub} (${hello.version}) does not offer ${required} on this connection: it needs a token made there with \`remote token create --sync --run\``
}

export function createDevice(ports: SyncPorts, state: SyncState, config: SyncConfig) {
  const hub = config.remote
  const rows = new Map<string, SyncSessionRow>(state.sessions.list().map((row) => [row.sessionId, row]))
  const projects = createProjectIndex({ directories: () => ports.store.listSessions({ limit: 500, roots: true, archived: true }).map((session) => session.directory), rules: config.pathMap, now: ports.now, codeRoots: () => ports.codeRoots?.() ?? homeCodeRoots() })
  type FolderLookup = Omit<Extract<Command, { type: "session.dirs" }>, "id" | "clientId">
  let client: { send(command: { type: "sync.peer"; input: SyncPeerInput } | FolderLookup): Promise<{ ok: true; result?: Record<string, unknown> } | { ok: false; error: { code: string; message: string } }>; close(): void } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let round: Promise<void> | undefined
  let stopped = false
  let delay = ports.tickMs
  let budget = 0
  /**
   * The link to the hub. It counts as away only once it stayed down `awayMs` (a dropped round that the next one repairs is no news): a hub chat
   * is then marked stale on every screen (`hubAway`), a command is kept or refused at once instead of waiting on a dead connection, and
   * what changed is announced once going down and once coming back, never while it stays as it is.
   */
  const awayMs = ports.awayMs ?? 15_000
  let linkUp = false
  let downSince = 0
  let announcedAway = false
  let awayTimer: ReturnType<typeof setTimeout> | undefined
  const away = () => downSince > 0 && ports.now() - downSince >= awayMs
  function announceLink() {
    awayTimer = undefined
    if (stopped) return
    const now = away()
    if (now === announcedAway) return
    announcedAway = now
    for (const row of rows.values()) if (row.role === "mirror") ports.changed(row.sessionId)
  }
  const status = {
    get connected() { return linkUp },
    set connected(value: boolean) {
      linkUp = value
      if (value) {
        downSince = 0
        clearTimeout(awayTimer)
        awayTimer = undefined
        if (announcedAway) announceLink()
      } else if (!downSince) {
        downSince = ports.now()
        awayTimer ??= setTimeout(announceLink, awayMs)
        awayTimer.unref?.()
      }
    },
    lastOkAt: 0,
    lastError: "",
    /** The hub's own report of a full disk, from its last answer: absent while it says nothing. */
    hubHealth: undefined as string | undefined,
  }
  /** When the link went down, as the screens show it: the last time the hub answered, else when this machine first noticed. */
  const awaySince = () => status.lastOkAt || downSince
  let lookAt = 0
  let lookNote = ""
  /** Kept in the sync state, so a daemon that restarts (a new build) does not walk and compare the whole configuration again at once. */
  const following = { ...lastFollow(state.meta.get(FOLLOW_KEY), ports.now()), running: undefined as Promise<void> | undefined }
  /** Chats this machine started or prompted on the hub: their running turn is copied as it happens (not only once settled) until it ends. */
  const live = new Map<string, { directory: string; since: number; run?: true; watch?: true }>()
  const LIVE_TICK_MS = 300
  /** While the hub pushes a live chat's events, the polling round is only a safety net. */
  const LIVE_PUSHED_TICK_MS = 1_500
  const LIVE_FULL_ROUND_MS = 3_000
  let lastFull = 0
  let tailing: Promise<void> | undefined
  /**
   * Settles when the device stops. The tail's own waits (a retry's back-off, a connection still opening to a hub that drops packets)
   * end with it: the next daemon cannot open the store until `stop` returns, and those waits ran up to a minute.
   */
  let markStopped: () => void = () => {}
  const stopping = new Promise<"stopped">((resolve) => { markStopped = () => resolve("stopped") })
  const pause = (ms: number) => Promise.race([Bun.sleep(ms), stopping])
  let tailClient: typeof client
  let tailHealthy = false
  let tailRetryAt = 0
  /** Ends the wait of the long poll in flight (the chat ended, or this daemon is stopping); the hub's side times out on its own. */
  let abortTail: (() => void) | undefined
  /** Asks the wait in flight again with the chats followed now; `tailKey` names the chats it waits on. */
  let retargetTail: (() => void) | undefined
  let tailKey = ""
  /**
   * What the hub pushed on the live tail (`sync.feed`): its change cursors move, and this machine asks `changes` or `memories` only then.
   * `feedSeen` holds while the current tail connection has delivered a frame; a hub that refuses the field is not asked again.
   */
  let feedSeen = false
  let feedUnsupported = false
  let feedDirty = false
  /** What changed here since the last round looked: sessions to compare with the hub, the roster to list again, owned chats to push. */
  const dirty = { roster: true, meta: new Set<string>(), owned: new Set<string>() }
  let reconcileAt = 0
  let forceFull = false
  let askedNow = false
  let preferencesAt = 0
  let kicked = false
  let kickTimer: ReturnType<typeof setTimeout> | undefined
  /** Copies whose chat runs a turn on the hub (its change feed says `busy`), and the copies it changed last (newest first). */
  const busyOnHub = new Set<string>()
  let recent: string[] | undefined
  /** `sending`: it is on its way to the hub now, so it neither expires nor leaves the list until that send has an answer. */
  const held: Array<{ command: Command; at: number; sending?: true }> = []
  type Answer = { ok: true; result?: Record<string, unknown> } | { ok: false; code: string; message: string }
  const promptOutcomes = new Map<string, Answer>()
  const hubModels = new Map<string, Record<string, unknown>>()
  /** A long turn's parts the hub already holds, by chat, for the push from `base` under `epoch`: the next round goes on from them (pushTail). */
  const carries = new Map<string, { base: number; epoch: number; events: SessionEvent[]; bytes: number }>()
  const uploaded = new Set<string>()
  const partials = new Map<string, Buffer[]>()

  /** A chat this machine runs on the hub (its turn is copied as it happens) is "hot"; one only on screen ("watch") rests between the hub's pushes. */
  const hot = () => { for (const entry of live.values()) if (entry.run) return true; return false }
  /** Tells the terminals a session changed; the change is this machine's own doing, so it is not taken for a local edit to send. */
  let announcing = false
  function announce(sessionId: SessionId) {
    announcing = true
    try { ports.changed(sessionId) } finally { announcing = false }
  }
  const feedOk = () => tailHealthy && feedSeen
  /** The wait between rounds while nothing runs live: long when the hub tells this machine about news itself. */
  const quietTick = () => feedOk() ? Math.max(ports.tickMs, Math.min(RECONCILE_MS, ownedDueIn())) : ports.tickMs
  const liveTick = () => (tailHealthy && hot() ? LIVE_PUSHED_TICK_MS : hot() ? LIVE_TICK_MS : tailHealthy ? quietTick() : LIVE_PUSHED_TICK_MS)
  /** An owned chat's lease needs renewing, or it has been idle long enough to hand back: when the nearest of those falls due. */
  function ownedDueIn(): number {
    let next = Infinity
    for (const row of rows.values()) {
      if (row.role !== "owned" || row.state !== "ok") continue
      next = Math.min(next, row.leaseUntil - ports.leaseMs / 2 - ports.now(), row.activeAt + ports.idleReleaseMs - ports.now())
    }
    return Math.max(next, 1_000)
  }
  const ownedDue = (row: SyncSessionRow) => row.leaseUntil - ports.now() < ports.leaseMs / 2 || ports.now() - row.activeAt > ports.idleReleaseMs
  /** Brings a round soon (one pending signal is enough: the round reads everything that was marked). */
  let kickDue = Infinity
  function kick(ms = KICK_MS) {
    if (stopped) return
    if (round) { kicked = true; return }
    const due = performance.now() + ms
    // A pending signal that is already due sooner is enough; a more urgent one replaces it.
    if (kickTimer && kickDue <= due) return
    clearTimeout(kickTimer)
    kickDue = due
    kickTimer = setTimeout(() => { kickTimer = undefined; kickDue = Infinity; void now().catch(() => {}) }, ms)
    ;(kickTimer as { unref?(): void }).unref?.()
  }
  const save = (row: SyncSessionRow) => { rows.set(row.sessionId, row); state.sessions.put(row) }
  const drop = (sessionId: string) => { rows.delete(sessionId); state.sessions.delete(sessionId); void devicePorts?.then((forwards) => forwards.closeChat(sessionId as SessionId)) }

  /** Port forwarding of a hub chat (docs/sync.md, "Ports of a hub chat"): the module loads on the first `/ports` or click, and holds nothing while no forward is open. */
  let devicePorts: Promise<import("./device-ports").DevicePorts> | undefined
  const portsService = () => devicePorts ??= (async () => {
    const [{ createDevicePorts }, { loopbackPorts }, { createClient }] = await Promise.all([import("./device-ports"), import("@mendcode/protocol/loopback"), import("@mendcode/client")])
    const named = (sessionId: SessionId) => {
      const found: number[] = []
      let after = Math.max(0, (state.sessionHead(sessionId)?.last_seq ?? 0) - 800)
      for (let pages = 0; pages < 12; pages++) {
        const page = ports.store.projectSync.sessionHistory(sessionId, after)
        if (!page?.events.length) break
        for (const event of page.events) for (const port of loopbackPorts(JSON.stringify(event))) { const at = found.indexOf(port); if (at >= 0) found.splice(at, 1); found.push(port) }
        if (!page.hasMore) break
        after = page.events.at(-1)!.seq
      }
      return found.slice(-12)
    }
    return createDevicePorts({
      hub,
      connect: async (name, timeoutMs) => {
        const next = createClient({ name, remote: syncTarget(ports.dir, config), reconnect: false, timeoutMs, onGlobal: () => {} })
        await next.connect()
        return next as unknown as import("./device-ports").PortClient
      },
      forwardable: (sessionId) => { const row = rows.get(sessionId); return row?.role === "mirror" && row.state === "ok" && !isChild(sessionId) },
      named,
      log: ports.log,
    })
  })()

  function guard(sessionId: SessionId, type: string): string | undefined {
    const row = rows.get(sessionId)
    if (!row) return undefined
    // A copy of a hub chat never runs here, even when copying it stopped: its folder is the hub's and the hub still owns the chat.
    if (row.role === "mirror" && row.state !== "ok") return `[SYNC]: this session runs on ${hub}, but its copy here stopped updating (${row.note || row.state}), so nothing is sent from here; continue it on ${hub}. The copy is tried again when ${hub} changes the session; to copy it afresh from ${hub}, run \`mendcode sync repair ${sessionId}\``
    if (row.state !== "ok") return undefined
    if (row.role === "mirror") return isChild(sessionId) ? `[SYNC]: this sub-agent or workflow task runs on ${hub} and is read-only here; ask its chat, or cancel it from the task list` : `[SYNC]: this session is owned by ${hub}; continue it there, or take it here with \`mendcode sync take ${sessionId}\``
    if ((type === "queue.added" || type === "turn.started") && row.leaseUntil <= ports.now()) return `[SYNC]: this machine's lease on this session ran out (is ${hub} reachable?); it continues on ${hub}, or here once \`mendcode sync take ${sessionId}\` succeeds`
    row.activeAt = ports.now()
    return undefined
  }

  /** A sub-agent or workflow task a device opened (read-only copy of a session below a hub chat). */
  const isChild = (sessionId: SessionId | undefined) => sessionId !== undefined && rows.get(sessionId)?.role === "mirror" && Boolean(ports.store.sessionInfo(sessionId)?.parentId)

  /** The folder is a project of the hub (missing here, known from the hub's mirrored chats): a chat started in it runs on the hub. */
  function remoteFolder(directory: string): boolean {
    if (existsSync(directory)) return false
    return ports.store.listSessions({ directory, limit: 50, roots: false, archived: true }).some((session) => rows.get(session.sessionId)?.role === "mirror")
  }
  /** Whether a command of a local client runs on the hub instead of here: a new chat in the hub's folder, or a prompt, cancel or approval for a chat the hub owns. */
  function routes(command: Command): boolean {
    // The model roles of a hub chat (the permission reviewer among them) are the hub's settings: the page names the chat it is changing them for.
    if (command.type === "settings.set" && command.sessionId) { const row = rows.get(command.sessionId); return row?.role === "mirror" && row.state === "ok" }
    if (command.type === "session.create") return !!command.directory && !command.parentId && (command.hub === true || remoteFolder(command.directory))
    // Folders asked with no chat are the hub's: the terminal browsing them to start a chat there.
    if (command.type === "session.dirs" && !command.sessionId) return true
    // A sub-agent's own cancel is the task's cancel on its parent chat; its tasks and children are asked of the hub.
    if (command.type === "turn.cancel" && isChild(command.sessionId)) { const row = rows.get(command.sessionId); return row?.role === "mirror" && row.state === "ok" }
    // An approval inside a sub-agent is answered on the hub like a chat's own; nothing else of a sub-agent is done from here.
    if (command.type !== "request.resolve" && isChild((command as { sessionId?: SessionId }).sessionId)) return false
    if (command.type === "task.list" || command.type === "task.status" || command.type === "session.children" || command.type === "session.control" || command.type === "models.list" || FOLDER_READS.has(command.type)) { const row = rows.get((command as { sessionId: SessionId }).sessionId ?? ""); return row?.role === "mirror" && row.state === "ok" }
    if (HUB_COMMANDS.has(command.type) || HUB_NOW_COMMANDS.has(command.type) || HUB_ASK_COMMANDS.has(command.type) || command.type === "session.cd" || command.type === "session.dirs" || command.type === "session.model.set") { const row = rows.get((command as { sessionId: SessionId }).sessionId); return row?.role === "mirror" && row.state === "ok" }
    return false
  }
  const folderRefusal = (name: string, what: string, error: { code: string; message: string }) => hubLacksFolders(error) ? `[SYNC]: ${name} refused ${what}: either this device's token was not made with \`remote token create --sync --run\`, or ${name} runs an older MendCode that does not know it yet (update ${name})` : error.message
  const sinceText = () => {
    const at = awaySince()
    return at ? ` (offline since ${new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})` : ""
  }
  const unreachable = (what: string) => `[SYNC]: ${hub} is not connected, so ${what} cannot run there now; try again when it is back, or clone the project here${sinceText()}`

  /** One connection to the hub, shared by the rounds, the commands and the copies of open chats; callers that meet while it opens wait for the same one. */
  let connecting: Promise<void> | undefined
  /** The connection being opened, so a stop can close it before it answers. */
  let openingLink: { close(): void } | undefined
  function connect(): Promise<void> {
    if (client) return Promise.resolve()
    if (stopped) return Promise.reject(new TransportError("[SYNC]: stopping"))
    return connecting ??= (async () => {
      const target = syncTarget(ports.dir, config)
      const { createClient } = await import("@mendcode/client")
      if (stopped) throw new TransportError("[SYNC]: stopping")
      const next = createClient({ name: "sync", capabilities: [BOT_HOME_CAPABILITY], remote: target, reconnect: false, timeoutMs: 30_000, onGlobal: (body) => { void hubRuns?.changed(body as never); taskChanged(body as never) }, onConnection: (value) => { if (value === "closed" && client === next) { client = undefined; rosterKey = ""; dirty.roster = true; hubRuns?.lost() } } })
      openingLink = next
      try { await next.connect() } finally { openingLink = undefined }
      if (stopped) { next.close(); throw new TransportError("[SYNC]: stopping") }
      client = next as unknown as typeof client
      status.connected = true
    })().finally(() => { connecting = undefined })
  }
  /** `connect`, waited on for at most `COMMAND_CONNECT_WAIT_MS`: a person's command does not sit behind a hub that does not answer. */
  async function connectSoon(): Promise<void> {
    if (client) return
    const opening = connect()
    opening.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    const slow = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ConnectSlow(`[SYNC]: ${hub} did not answer within ${COMMAND_CONNECT_WAIT_MS / 1000} s`)), COMMAND_CONNECT_WAIT_MS) })
    try { await Promise.race([opening, slow]) } finally { clearTimeout(timer) }
  }
  /** Kept small: the hub's choice for the chat and the catalog entries of the models it names, not the hub's whole list. */
  function keepHubModels(sessionId: string, report: Record<string, unknown>) {
    const named = new Set([(report.session as { model?: string } | undefined)?.model, (report.effective as { model?: string } | undefined)?.model].filter(Boolean))
    const models = Array.isArray(report.models) ? report.models.filter((model: { id?: string }) => named.has(model?.id)) : []
    hubModels.delete(sessionId)
    hubModels.set(sessionId, { ...report, models })
    if (hubModels.size > MAX_HUB_MODELS) hubModels.delete(hubModels.keys().next().value!)
  }
  const promptKey = (command: Command) => command.type === "user.submit" && command.clientRequestId ? `${command.sessionId}:${command.clientRequestId}` : undefined
  function notePrompt(command: Command, answer: Answer) {
    const key = promptKey(command)
    if (!key) return
    promptOutcomes.delete(key)
    promptOutcomes.set(key, answer)
    if (promptOutcomes.size > MAX_PROMPT_OUTCOMES) promptOutcomes.delete(promptOutcomes.keys().next().value!)
  }
  const expiredAnswer = (): Answer => ({ ok: false, code: "forbidden", message: `[SYNC]: ${hub} could not be reached for ${HELD_MAX_AGE_MS / 60_000} minutes, so this message was not sent` })
  /** Drops what waited too long; a prompt among them is answered as not sent to whoever asks about it again. */
  function dropExpired() {
    for (let index = held.length - 1; index >= 0; index--) {
      const entry = held[index]!
      if (entry.sending || ports.now() - entry.at <= HELD_MAX_AGE_MS) continue
      held.splice(index, 1)
      notePrompt(entry.command, expiredAnswer())
      ports.log(`[SYNC]: ${entry.command.type} waited more than ${HELD_MAX_AGE_MS / 60_000} minutes for ${hub} and was dropped`)
    }
  }
  /**
   * What became of a prompt sent before under the same `clientRequestId`: still waiting for the hub, sent (the hub's answer), or given
   * up (why). A terminal asks again until it knows, so a prompt never leaves its screen without an answer.
   */
  function promptSeen(command: Command): Answer | undefined {
    const key = promptKey(command)
    if (!key) return undefined
    dropExpired()
    const known = promptOutcomes.get(key)
    if (known) return known
    if (!held.some((entry) => promptKey(entry.command) === key)) return undefined
    void now().catch(() => {})
    return { ok: true, result: { held: true } }
  }
  async function call(input: SyncPeerInput, counted = true): Promise<Record<string, unknown>> {
    const traced = traceStep?.(`req:${input.op}`)
    try { return await callHub(input, counted) } finally { traced?.() }
  }
  async function callHub(input: SyncPeerInput, counted: boolean): Promise<Record<string, unknown>> {
    if (counted && budget-- <= 0) throw new RoundDone()
    let reply: Awaited<ReturnType<NonNullable<typeof client>["send"]>>
    try {
      await connect()
      reply = await client!.send({ type: "sync.peer", input })
    } catch (error) { throw new TransportError(error instanceof Error ? error.message : String(error)) }
    if (reply.ok) return reply.result ?? {}
    if (["unauthorized", "rate_limited", "protocol_version", "internal"].includes(reply.error.code)) throw new TransportError(`${hub}: ${reply.error.message}`)
    const code = reply.error.code === "target_mismatch" ? "conflict" : reply.error.code === "forbidden" || reply.error.code === "busy" ? reply.error.code : "invalid"
    throw new SyncRefusal(code, reply.error.message.replace(/^\[SYNC\]: /, ""))
  }

  /** Every local event of a session after `after`, in pages (bounded by the page size). */
  function localPage(sessionId: SessionId, after: number) {
    const page = ports.store.projectSync.sessionHistory(sessionId, after)
    return page && { ...page, events: syncEvents(ports.store, page.events) }
  }

  async function uploadBlobs(events: readonly SessionEvent[]) {
    for (const ref of blobRefs(events).copied) await putBlob(ref, true)
  }
  /** Sends one blob to the hub in chunks (the hub keeps it once whole and checked). A prompt's attachments are not counted against the round's requests. */
  async function putBlob(ref: { sha256: string; bytes: number; mime: string }, counted: boolean) {
    if (uploaded.has(ref.sha256)) return
    const bytes = shrunk.get(ref.sha256) ?? ports.store.readBlob(ref.sha256)
    if (bytes.length !== ref.bytes || createHash("sha256").update(bytes).digest("hex") !== ref.sha256) throw new SyncRefusal("invalid", "attachment content does not match its hash")
    const put = (offset: number) => call({ op: "blob-put", input: { sha256: ref.sha256, bytes: ref.bytes, mime: ref.mime, offset, data: Buffer.from(bytes.subarray(offset, offset + MAX_SYNC_BLOB_CHUNK_BYTES)).toString("base64") } }, counted)
    const offsets = Array.from({ length: Math.ceil(bytes.length / MAX_SYNC_BLOB_CHUNK_BYTES) }, (_, at) => at * MAX_SYNC_BLOB_CHUNK_BYTES)
    // A picture the hub already holds (sent before, to this chat or another) is not sent again: one small question instead of its bytes.
    if (!counted && offsets.length > 1 && await hubHolds(ref)) return remember(ref.sha256)
    // A prompt's attachment keeps several chunks on the way (the hub takes a connection's requests in order); a round's blobs go one by one, counted.
    if (counted || !(await putWindowed(offsets, put))) {
      for (const offset of offsets) if ((await put(offset)).stored) break
    }
    remember(ref.sha256)
  }
  function remember(sha256: string) {
    uploaded.add(sha256)
    shrunk.delete(sha256)
    if (uploaded.size > 4096) uploaded.delete(uploaded.values().next().value!)
  }
  /** Whether the hub holds the blob whole already: a read at its end answers its size without any of its bytes (a refusal means no). */
  async function hubHolds(ref: { sha256: string; bytes: number }): Promise<boolean> {
    try { return (await call({ op: "blob-read", input: { sha256: ref.sha256, offset: ref.bytes } }, false)).bytes === ref.bytes }
    catch (error) { if (error instanceof SyncRefusal) return false; throw error }
  }
  /** Sends the chunks with at most `PUT_WINDOW` unanswered; false when the hub refused them (taken out of order by an older hub), so the caller sends them again one by one. */
  async function putWindowed(offsets: readonly number[], put: (offset: number) => Promise<Record<string, unknown>>): Promise<boolean> {
    const flying = new Set<Promise<void>>()
    let failure: unknown
    let stored = false
    for (const offset of offsets) {
      if (failure !== undefined || stored) break
      if (flying.size >= PUT_WINDOW) await Promise.race(flying)
      const sent: Promise<void> = put(offset).then((result) => { if (result.stored) stored = true }, (error: unknown) => { failure ??= error }).finally(() => flying.delete(sent))
      flying.add(sent)
    }
    await Promise.all(flying)
    if (failure === undefined) return true
    if (failure instanceof SyncRefusal) return false
    throw failure
  }
  /** Starts copying an attachment of a prompt being written, so the prompt finds it on the hub already; false for a chat this machine runs or a hub that is away. */
  async function stage(sessionId: SessionId, ref: { sha256: string; bytes: number; mime: string }): Promise<boolean> {
    const row = rows.get(sessionId)
    if (row?.role !== "mirror" || row.state !== "ok" || ref.bytes > MAX_SYNC_UPLOAD_BLOB_BYTES || !transferable(ports.store, ref)) return false
    try {
      await exclusive(async () => { await connect(); await putBlob(await hubRef(ref), false) })
      return true
    } catch {
      return false
    }
  }
  /** The attachments of a prompt for a chat the hub runs: its images, PDFs and pasted text go to the hub first, so the prompt can name them there. */
  let greeted: { client: unknown; hello: Record<string, unknown> } | undefined
  async function preflight(type: string) {
    const required = type === "session.create" ? "chat" : type === "user.submit" ? "prompt" : type === "notice" || type === "code" ? type : undefined
    if (!required) return
    // Asked once per connection: a hub that is updated or restarted comes back on a new one.
    await connect()
    if (greeted?.client !== client) greeted = { client, hello: await call({ op: "hello" }, false) }
    const refusal = hubRefusal({ hub, required, hello: greeted!.hello })
    if (refusal) throw new SyncRefusal("forbidden", refusal)
  }

  async function putAttachments<T extends { type: string }>(command: T): Promise<T> {
    if (command.type !== "user.submit") return command
    const sent = []
    for (const original of (command as unknown as { attachments: Array<{ sha256: string; bytes: number; mime: string }> }).attachments) {
      if (!transferable(ports.store, original)) throw new SyncRefusal("invalid", "prompt not sent: reattach the original image to verify its SHA")
      const ref = await hubRef(original)
      await putBlob(ref, false)
      sent.push(ref)
    }
    return { ...command, attachments: sent }
  }
  /** Pictures copied for the hub, by the hash of the picture they were made from: the file this machine holds stays whole, only the copy sent is smaller. */
  const hubRefs = new Map<string, Promise<{ sha256: string; bytes: number; mime: string } | undefined>>()
  /** The bytes of those smaller copies, until they have been sent (a few at most). */
  const shrunk = new Map<string, Buffer | Uint8Array>()
  /**
   * What the hub is sent for an attachment: a PNG over 2048 pixels on its longest side goes as a smaller PNG (the models shrink it
   * to that or less themselves), when that is smaller in bytes; anything else goes as it is. Only the picture's hash, size and type
   * are remembered per original: the name, label and place of each submission stay the caller's own.
   */
  function hubRef<R extends { sha256: string; bytes: number; mime: string }>(ref: R): Promise<R> {
    if (ref.mime !== "image/png" || ref.bytes < MIN_SHRINK_BYTES) return Promise.resolve(ref)
    let known = hubRefs.get(ref.sha256)
    if (!known) {
      known = import("@mendcode/tools/image-downscale").then(async ({ shrinkForHub }) => {
        const smaller = await shrinkForHub(ports.store.readBlob(ref.sha256))
        if (!smaller) return undefined
        const sha256 = createHash("sha256").update(smaller.bytes).digest("hex")
        shrunk.set(sha256, smaller.bytes)
        if (shrunk.size > 32) shrunk.delete(shrunk.keys().next().value!)
        return { sha256, bytes: smaller.bytes.length, mime: smaller.mime }
      }).catch(() => undefined)
      hubRefs.set(ref.sha256, known)
      if (hubRefs.size > 16) hubRefs.delete(hubRefs.keys().next().value!)
    }
    return known.then((smaller) => {
      if (!smaller) return ref
      const name = (ref as { name?: string }).name
      return { ...ref, ...smaller, ...(name && smaller.mime === "image/jpeg" ? { name: name.replace(/\.png$/i, ".jpg") } : {}) }
    })
  }
  async function downloadBlobs(events: readonly SessionEvent[], counted = true) {
    const refs = blobRefs(events)
    let missing = 0
    for (const ref of refs.copied) {
      for (;;) {
        if (ports.store.blobStored(ref.sha256, ref.bytes, true)) break
        // Pulls overlap (the round, the pushed tail, an opened chat): one blob is fetched by one of them; the others wait for it and look again.
        const running = downloading.get(ref.sha256)
        if (running) { await running; continue }
        const fetching = downloadBlob(ref, counted)
        downloading.set(ref.sha256, fetching.catch(() => {}))
        try { await fetching } catch (error) {
          // An attachment the hub no longer holds leaves a gap in the copy, not a copy that stops (and then runs nothing anywhere).
          if (!(error instanceof SyncRefusal) || !error.message.includes("no such blob on the hub")) throw error
          missing++
        } finally { downloading.delete(ref.sha256) }
        break
      }
    }
    return { large: refs.skipped, missing }
  }
  const downloading = new Map<string, Promise<void>>()
  async function downloadBlob(ref: { sha256: string; bytes: number; mime: string }, counted: boolean) {
    // A blob of the size limit takes more requests than a round has left: what arrived stays, and the next round goes on from it.
    const chunks = partials.get(ref.sha256) ?? []
    partials.delete(ref.sha256)
    partials.set(ref.sha256, chunks)
    if (partials.size > MAX_PARTIAL_BLOBS) partials.delete(partials.keys().next().value!)
    for (let offset = chunks.reduce((sum, chunk) => sum + chunk.length, 0); ;) {
      const part = await call({ op: "blob-read", input: { sha256: ref.sha256, offset } }, counted) as { data: string; done: boolean; mime: string }
      const chunk = Buffer.from(part.data, "base64")
      chunks.push(chunk)
      offset += chunk.length
      if (part.done || !chunk.length) break
    }
    partials.delete(ref.sha256)
    const bytes = Buffer.concat(chunks)
    if (bytes.length !== ref.bytes || createHash("sha256").update(bytes).digest("hex") !== ref.sha256) throw new SyncRefusal("invalid", `blob ${ref.sha256.slice(0, 12)} arrived damaged`)
    ports.store.putBlob(bytes, ref.mime)
    if (!ports.store.blobStored(ref.sha256, ref.bytes, true)) throw new SyncRefusal("invalid", "downloaded attachment failed local SHA verification")
  }

  /**
   * Pushes this machine's settled events of a session it holds the lease of. `create`: the session is new on the hub (a handoff);
   * its first page carries what the hub needs to make it. Returns false when nothing settled is waiting.
   */
  async function pushTail(row: SyncSessionRow, create: boolean, hubDirectory?: string): Promise<void> {
    const head = state.sessionHead(row.sessionId)!
    const project = create ? await projects.ref(head.directory) : undefined
    const creating = create ? { create: { title: head.title, createdAt: head.created_at, directory: hubDirectory ?? projects.toRemote(head.directory), ...(project ? { project } : {}) } } : {}
    // The opening pages of a turn longer than one page, already held by the hub; the push that settles the turn stores them all.
    // They outlive the round (a round has a request budget, a long turn may need more): the next round goes on from the last part.
    const carried = carries.get(row.sessionId)
    const resumes = carried !== undefined && carried.base === row.remoteSeq && carried.epoch === row.epoch
    if (!resumes) carries.delete(row.sessionId)
    let held: SessionEvent[] = resumes ? carried.events : []
    let heldBytes = resumes ? carried.bytes : 0
    let resumed = resumes
    /** The hub lost the parts a later round goes on from (it restarted, or let them go): start the turn over, once. */
    const startOver = (error: unknown) => {
      if (!resumed || !(error instanceof SyncRefusal) || error.code !== "conflict" || !/went missing/.test(error.message)) return false
      carries.delete(row.sessionId)
      held = []
      heldBytes = 0
      resumed = false
      return true
    }
    for (let first = create; ;) {
      if (head.last_seq <= row.remoteSeq && !first) return
      const page = localPage(row.sessionId, held.at(-1)?.seq ?? row.remoteSeq)!
      const count = settledPrefix([...held, ...page.events]) - held.length
      if (count <= 0) {
        // Nothing runs here (syncOwned and move check), so a page that ends inside a turn means the turn is longer than one page:
        // it goes to the hub in parts, within what one carry holds.
        if (!page.hasMore || !page.events.length) return
        heldBytes += page.events.reduce((sum, event) => sum + JSON.stringify(event).length, 0)
        if (held.length + page.events.length > MAX_CARRY_EVENTS || heldBytes > MAX_CARRY_BYTES) {
          const note = `one of its turns is too large to copy to ${hub}; this copy stays only here`
          save({ ...row, state: "unsyncable", note })
          throw new SyncRefusal("invalid", note)
        }
        await uploadBlobs(page.events)
        try {
          await call({ op: "push", sessionId: row.sessionId, base: row.remoteSeq, epoch: row.epoch, lastSeq: page.events.at(-1)!.seq, ...creating, part: true, events: page.events as unknown as Array<Record<string, unknown>> })
        } catch (error) {
          if (startOver(error)) continue
          // A hub built before parts (or one that cannot hold this turn) never will: the copy stays here, as before.
          if (error instanceof SyncRefusal && error.code === "invalid") {
            carries.delete(row.sessionId)
            const note = `one of its turns is too large to copy to ${hub}; this copy stays only here`
            save({ ...row, state: "unsyncable", note })
            throw new SyncRefusal("invalid", note)
          }
          throw error
        }
        held = [...held, ...page.events]
        carries.set(row.sessionId, { base: row.remoteSeq, epoch: row.epoch, events: held, bytes: heldBytes })
        continue
      }
      const events = page.events.slice(0, count)
      await uploadBlobs(events)
      const complete = count === page.events.length && !page.hasMore
      let result: { lastSeq: number; epoch: number }
      try {
        result = await call({
          op: "push", sessionId: row.sessionId, base: row.remoteSeq, epoch: row.epoch, lastSeq: complete ? head.last_seq : events.at(-1)!.seq,
          ...creating,
          events: events as unknown as Array<Record<string, unknown>>,
        }) as { lastSeq: number; epoch: number }
      } catch (error) {
        if (startOver(error)) continue
        throw error
      }
      carries.delete(row.sessionId)
      held = []
      heldBytes = 0
      save({ ...row, remoteSeq: result.lastSeq, epoch: result.epoch, leaseUntil: ports.now() + ports.leaseMs })
      row = rows.get(row.sessionId)!
      first = false
      if (complete) return
    }
  }

  /** The lease was lost (it ran out while this machine was away, or the hub was written): keep going if nothing was missed, else keep this copy apart. */
  async function leaseLost(row: SyncSessionRow, why: string) {
    const head = state.sessionHead(row.sessionId)
    const unpushed = head !== undefined && head.last_seq > row.remoteSeq
    try {
      const taken = await call({ op: "lease", action: "acquire", sessionId: row.sessionId }) as { lease: { epoch: number; until: number }; lastSeq: number }
      if (taken.lastSeq === row.remoteSeq) return save({ ...row, epoch: taken.lease.epoch, leaseUntil: taken.lease.until })
      await call({ op: "lease", action: "release", sessionId: row.sessionId, epoch: taken.lease.epoch })
    } catch (error) { if (roundError(error)) throw error }
    if (!unpushed) return save({ ...row, role: "mirror", epoch: 0, leaseUntil: 0 })
    ports.log(`[SYNC]: session ${row.sessionId} diverged from ${hub}: ${why}`)
    save({ ...row, state: "diverged", note: `continued on ${hub} while this machine was away; this copy stays only here (${why})` })
  }

  async function syncOwned(full: boolean) {
    const marked = new Set(dirty.owned)
    dirty.owned.clear()
    for (const row of [...rows.values()]) {
      if (row.role !== "owned" || row.state !== "ok") continue
      // Between full rounds only a chat that something happened to (a turn ended here) or whose lease is due is looked at.
      if (!full && !marked.has(row.sessionId) && !ownedDue(row)) continue
      if (!ports.store.hasSession(row.sessionId)) {
        try { await call({ op: "lease", action: "release", sessionId: row.sessionId, epoch: row.epoch }) } catch (error) { if (roundError(error)) throw error }
        drop(row.sessionId)
        continue
      }
      try {
        if (!ports.busy(row.sessionId)) await pushTail(row, false)
        const current = rows.get(row.sessionId)!
        const head = state.sessionHead(row.sessionId)!
        const idle = !ports.busy(row.sessionId) && head.last_seq <= current.remoteSeq && ports.now() - current.activeAt > ports.idleReleaseMs
        if (idle) {
          await call({ op: "lease", action: "release", sessionId: row.sessionId, epoch: current.epoch })
          save({ ...current, role: "mirror", epoch: 0, leaseUntil: 0 })
        } else if (current.leaseUntil - ports.now() < ports.leaseMs / 2) {
          const renewed = await call({ op: "lease", action: "renew", sessionId: row.sessionId, epoch: current.epoch }) as { lease: { until: number } }
          save({ ...current, leaseUntil: renewed.lease.until })
        }
      } catch (error) {
        if (error instanceof SyncRefusal && (error.code === "forbidden" || error.code === "conflict")) await leaseLost(rows.get(row.sessionId)!, error.message)
        else if (roundError(error)) throw error
        else ports.log(`[SYNC]: session ${row.sessionId} not pushed: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`)
      }
    }
  }

  const metaOf = (head: { title: string; archived_at: number | null; pinned_at: number | null }): Meta => ({ title: head.title, archived: head.archived_at !== null, pinned: head.pinned_at !== null })
  /** Title, archive and pin, merged three ways: a field changed only here goes to the hub, anything else follows the hub. */
  async function mergeMeta(row: SyncSessionRow, remote: Meta) {
    const head = state.sessionHead(row.sessionId)
    if (!head) return row
    const local = metaOf(head)
    let seen: Partial<Meta> = {}
    try { seen = row.meta ? JSON.parse(row.meta) : {} } catch {}
    const ours: Partial<Meta> = {}
    for (const key of ["title", "archived", "pinned"] as const) {
      if (local[key] === remote[key]) continue
      if (seen[key] !== undefined && remote[key] === seen[key]) (ours as Record<string, unknown>)[key] = local[key]
      else if (key === "title") ports.store.renameSession(row.sessionId, remote.title)
      else if (key === "archived") ports.store.setSessionArchived(row.sessionId, remote.archived)
      else ports.store.setSessionPinned(row.sessionId, remote.pinned)
    }
    if (Object.keys(ours).length) await call({ op: "meta", sessionId: row.sessionId, ...ours })
    // A live copy of the chat may have stored more meanwhile: only the metadata changes here.
    const next = { ...(rows.get(row.sessionId) ?? row), meta: JSON.stringify({ ...remote, ...ours }) }
    save(next)
    return next
  }

  /** Title, archive and pin changed here on a copy of the hub's session go to the hub without waiting for the hub to change it too. */
  async function pushLocalMeta(full: boolean) {
    const marked = new Set(dirty.meta)
    dirty.meta.clear()
    for (const row of full ? [...rows.values()] : [...marked].flatMap((id) => rows.get(id) ?? [])) {
      if (row.role !== "mirror" || row.state !== "ok" || !row.meta) continue
      const head = state.sessionHead(row.sessionId)
      if (!head) continue
      let seen: Partial<Meta> = {}
      try { seen = JSON.parse(row.meta) } catch { continue }
      const local = metaOf(head)
      const ours: Partial<Meta> = {}
      for (const key of ["title", "archived", "pinned"] as const) if (seen[key] !== undefined && local[key] !== seen[key]) (ours as Record<string, unknown>)[key] = local[key]
      if (!Object.keys(ours).length) continue
      try {
        await call({ op: "meta", sessionId: row.sessionId, ...ours })
        // A pull may have stored more events while the request was out: only the metadata changes here.
        save({ ...(rows.get(row.sessionId) ?? row), meta: JSON.stringify({ ...seen, ...ours }) })
      } catch (error) {
        if (roundError(error)) throw error
        ports.log(`[SYNC]: session ${row.sessionId} title, archive or pin not sent: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`)
      }
    }
  }

  /**
   * Copies the hub's new events of one session here: settled turns, and also the running one when `tail` (a live chat) or the hub
   * says a turn runs (`busy`), so a running chat is copied once as it goes instead of fetched whole again every round until it ends.
   * Several pulls of one session may overlap (the round, the push of the live tail, an opened chat): each takes only the events
   * after what is stored when it writes. `counted`: the request counts against the round's budget.
   */
  async function pull(summary: Summary, tail = false, pushed?: TailPage, counted = true): Promise<number> {
    let row = rows.get(summary.sessionId)
    const exists = ports.store.hasSession(summary.sessionId)
    if (row && (row.role === "owned" || row.state !== "ok")) return 0
    // A session made on this machine is never overwritten by a copy.
    if (!row && exists) return 0
    if (!row && !tail && (summary.updatedAt ?? 0) < ports.now() - MIRROR_DAYS * 86_400_000) return 0
    // The hub's change feed says where the chat is on the hub, even when no event is new: the copy keeps that folder and the lists and the footer follow it.
    // (A live pull names the folder it guesses from this machine's side, so only the feed is authoritative.)
    if (row && row.role === "mirror" && !tail && summary.directory && row.hubDir !== summary.directory) {
      row = { ...row, hubDir: summary.directory }
      save(row)
      announce(summary.sessionId)
    }
    let stored = 0
    let after = row?.remoteSeq ?? 0
    let carry: SessionEvent[] = []
    let carryBytes = 0
    let skippedBlobs = 0
    let missingBlobs = 0
    // The hub's push is the first page; what the polling round already copied meanwhile is not taken twice.
    let first = pushed ? { events: pushed.events.filter((event) => event.seq > after), hasMore: pushed.hasMore, lastSeq: pushed.lastSeq } : undefined
    for (;;) {
      if (after >= summary.lastSeq! && !carry.length) break
      const page = first ?? await call({ op: "history", sessionId: summary.sessionId, after: carry.at(-1)?.seq ?? after }, counted) as { events: SessionEvent[]; hasMore: boolean; lastSeq: number }
      first = undefined
      for (const event of page.events) { carry.push(event); carryBytes += JSON.stringify(event).length }
      // `tail`: a chat running on the hub for this machine is copied as it runs, so its approvals and output show here at once.
      const count = tail || summary.busy ? carry.length : settledPrefix(carry)
      const complete = !page.hasMore && count === carry.length
      if (count) {
        const ready = carry.slice(0, count)
        const localDirs = new Map<string, string>()
        for (const directory of new Set(ready.flatMap((event) => event.type === "session.created" || event.type === "session.workspace.changed" ? [event.directory] : []))) {
          localDirs.set(directory, (await projects.resolve({ directory, ...(directory === summary.directory && summary.project ? { project: summary.project } : {}) })).directory)
        }
        const mapped = withDirectory(ready, (directory) => localDirs.get(directory) ?? directory)
        const blobs = await downloadBlobs(mapped, counted)
        skippedBlobs += blobs.large
        missingBlobs += blobs.missing
        // Storing a page is several milliseconds of work on this thread: keys and frames of a terminal hosting the daemon go first.
        await ports.pause?.()
        // From here to the save nothing waits: another pull of this session that stored meanwhile is not stored twice.
        const current = rows.get(summary.sessionId)
        if (current && (current.role !== "mirror" || current.state !== "ok")) return stored
        const storedSeq = current?.remoteSeq ?? 0
        const events = mapped.filter((event) => event.seq > storedSeq)
        const lastSeq = Math.max(storedSeq, complete ? Math.max(page.lastSeq, ready.at(-1)!.seq) : ready.at(-1)!.seq)
        if (events.length) {
          const first = events[0]!
          const create = ports.store.hasSession(summary.sessionId) ? undefined : first.type === "session.created" ? { directory: first.directory, title: summary.title ?? first.title, createdAt: first.at, ...(first.parentId ? { parentId: first.parentId } : {}) } : undefined
          if (!create && !ports.store.hasSession(summary.sessionId)) throw new SyncRefusal("invalid", "the hub's history of this session does not start with its creation")
          const added = ports.store.projectSync.ingest({ sessionId: summary.sessionId, events, messages: syncedMessages(events), lastSeq, ...(create ? { create } : {}) })
          stored += added.length
          for (const event of added) ports.publish(event as SessionEvent)
          // A batch of streamed text changes nothing about the session's state: only other events refresh it.
          if (added.some((event) => event.type !== "item.delta")) {
            ports.release(summary.sessionId)
            announce(summary.sessionId)
          }
        }
        row = { ...(current ?? { sessionId: summary.sessionId, role: "mirror", epoch: 0, leaseUntil: 0, state: "ok", note: "", meta: "", activeAt: 0 }), remoteSeq: lastSeq, ...(!tail && summary.directory ? { hubDir: summary.directory } : {}) }
        if (skippedBlobs || missingBlobs) row.note = [
          ...(skippedBlobs ? [`${skippedBlobs} attachment${skippedBlobs === 1 ? "" : "s"} over 8 MiB stay on ${hub}`] : []),
          ...(missingBlobs ? [`${missingBlobs} attachment${missingBlobs === 1 ? " is" : "s are"} missing on ${hub}`] : []),
        ].join("; ")
        if (events.length || lastSeq !== current?.remoteSeq || row.hubDir !== current?.hubDir || row.note !== current?.note) save(row)
        after = lastSeq
        carry = carry.slice(count)
        carryBytes = carry.reduce((sum, event) => sum + JSON.stringify(event).length, 0)
      }
      if (carry.length > MAX_CARRY_EVENTS || carryBytes > MAX_CARRY_BYTES) {
        save({ ...(row ?? { sessionId: summary.sessionId, role: "mirror", remoteSeq: after, epoch: 0, leaseUntil: 0, meta: "", activeAt: 0 }), state: "unsyncable", note: TOO_LARGE_NOTE } as SyncSessionRow)
        return stored
      }
      if (!page.hasMore) break
    }
    if (row && summary.title !== undefined) await mergeMeta(row, { title: summary.title, archived: summary.archived === true, pinned: summary.pinned === true })
    return stored
  }

  /** Copies what the hub has written of the chats this machine runs there; a chat leaves the list once its turn has ended here. */
  async function pullLive() {
    for (const [sessionId, entry] of [...live]) {
      // A chat on a terminal's screen is followed while it is there; once no terminal holds it, it is followed like any other.
      if (entry.watch && !ports.watched?.(sessionId as SessionId)) {
        delete entry.watch
        if (!entry.run) { live.delete(sessionId); continue }
        entry.since = ports.now()
      }
      const stored = await pull({ sessionId: sessionId as SessionId, cseq: 0, directory: entry.directory, lastSeq: Number.MAX_SAFE_INTEGER }, true)
      const running = ports.store.hasSession(sessionId as SessionId) && (ports.store.lastTurnStatus(sessionId as SessionId) === "running" || ports.store.queueOf(sessionId as SessionId).length > 0)
      if (!stored && !running && ports.now() - entry.since > 2 * LIVE_TICK_MS) { if (entry.watch) delete entry.run; else live.delete(sessionId) }
    }
    tailChanged()
  }

  /**
   * The chats the live tail waits on, at most `SYNC_TAIL_SESSIONS`: the live ones first, then those the hub says run a turn, then
   * the copies the hub changed most recently. A turn that starts, streams or ends in any of them reaches this machine one round trip
   * after the hub stored it, so the lists show it and opening the chat finds it already copied.
   */
  function followed(): SessionId[] {
    const ids = new Set<string>(live.keys())
    const add = (id: string) => { if (ids.size < SYNC_TAIL_SESSIONS) { const row = rows.get(id); if (row?.role === "mirror" && row.state === "ok") ids.add(id) } }
    for (const id of busyOnHub) add(id)
    for (const id of recentCopies()) add(id)
    return [...ids].slice(0, SYNC_TAIL_SESSIONS) as SessionId[]
  }
  /** Copies most recently changed on the hub, newest first: read once from the store, then kept by the change feed. */
  function recentCopies(): string[] {
    if (recent) return recent
    const mirrors = [...rows.values()].filter((row) => row.role === "mirror" && row.state === "ok" && !isChild(row.sessionId)).map((row) => ({ id: row.sessionId, at: state.sessionHead(row.sessionId)?.updated_at ?? 0 }))
    return recent = mirrors.sort((a, b) => b.at - a.at).slice(0, SYNC_TAIL_SESSIONS).map((entry) => entry.id)
  }
  function noteChange(change: Summary) {
    if (change.deleted || rows.get(change.sessionId)?.role !== "mirror") { busyOnHub.delete(change.sessionId); if (recent) recent = recent.filter((id) => id !== change.sessionId); return }
    if (change.busy) busyOnHub.add(change.sessionId)
    else busyOnHub.delete(change.sessionId)
    recent = [change.sessionId, ...recentCopies().filter((id) => id !== change.sessionId)].slice(0, SYNC_TAIL_SESSIONS)
  }
  /** The set of followed chats may have changed: the wait in flight is asked again with the new set (on the same connection), or the tail starts. */
  function tailChanged() {
    void pushAttend()
    if (!tailing) return startTail()
    const key = followed().join(",")
    if (key !== tailKey) retargetTail?.()
  }

  /**
   * Tells the hub which of its chats a person has open on this machine, so it does not reject their approvals as unanswered while this device is
   * connected. Sent when the set changes and after every new live connection (the hub forgets it with the connection); a hub that refuses it is left alone.
   */
  let attendKey = ""
  let attendRefused = false
  async function pushAttend(force = false) {
    if (stopped || attendRefused) return
    const ids = [...live].filter(([sessionId, entry]) => entry.watch && ports.watched?.(sessionId as SessionId)).map(([sessionId]) => sessionId).sort().slice(0, SYNC_TAIL_SESSIONS)
    const key = ids.join(",")
    if (key === attendKey && !force) return
    attendKey = key
    try { await call({ op: "attend", sessions: ids as SessionId[] }, false) } catch (error) {
      attendKey = ""
      if (error instanceof SyncRefusal) attendRefused = true
    }
  }

  /** The hub's connection for the live tail: its own, so a wait for news never holds up a round or a command. */
  async function openTail() {
    const target = syncTarget(ports.dir, config)
    const { createClient } = await import("@mendcode/client")
    const next = createClient({ name: "sync-tail", remote: target, reconnect: false, timeoutMs: TAIL_WAIT_MS + 15_000, onGlobal: (body) => { pushedPage(body as unknown as Record<string, unknown>); feedFrame(body as unknown as Record<string, unknown>); inboxFrame(body as unknown as Record<string, unknown>); void hubRuns?.changed(body as never) }, onConnection:(value) => { if (value === "closed" && tailClient === (next as unknown as typeof client)) tailClient = undefined } })
    // A stop while connecting: the connection is closed the moment it opens, never kept.
    const opening = next.connect().then(() => "open" as const)
    opening.catch(() => {})
    if (await Promise.race([opening, stopping]) === "stopped" || stopped) {
      next.close()
      throw new Error("stopped")
    }
    tailClient = next as unknown as typeof client
    attendRefused = false
    void pushAttend(true)
    return tailClient!
  }
  /**
   * A wait on its own connection hands over the hub's new events of the followed chats as they are stored: pushed as frames by a
   * current hub, as the answer of a long poll by an older one. A hub that does not know `tail` (an older build still) or a failing
   * connection leaves the polling round to do the work.
   */
  function startTail() {
    if (tailing || stopped || ports.now() < tailRetryAt) return
    tailing = runTail().catch(() => {}).finally(() => {
      tailing = undefined
      tailHealthy = false
      feedSeen = false
      tailKey = ""
      try { tailClient?.close() } catch {}
      tailClient = undefined
    })
  }
  /** A hub built before pushed tails refused `push` once: it is asked with plain long polls from then on. */
  let pushUnsupported = false
  /** Pushed batches are copied one after another, in the order the hub sent them (the hub already gathers a steady stream into few frames). */
  let pushChain: Promise<void> = Promise.resolve()
  function pushedPage(body: Record<string, unknown>) {
    if (body.type !== "sync.tail" || typeof body.sessionId !== "string" || !Array.isArray(body.events)) return
    const page = body as unknown as TailPage & { from: number }
    pushChain = pushChain.then(async () => {
      if (stopped) return
      // A batch that starts after what is stored here would leave a gap (an earlier one was not stored): the wait is asked again from here.
      if (page.from > (rows.get(page.sessionId)?.remoteSeq ?? 0)) { retargetTail?.(); return }
      const directory = live.get(page.sessionId)?.directory ?? ports.store.sessionDirectory(page.sessionId) ?? ""
      await pull({ sessionId: page.sessionId, cseq: 0, directory, lastSeq: Number.MAX_SAFE_INTEGER }, true, page, false)
    }).catch((error: unknown) => {
      // Stopping closes the store under a copy in flight: that failure is the stop itself, with nothing left to log into.
      if (stopped) return
      if (!roundError(error)) ports.log(`[SYNC]: a live chat was not copied: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`)
      retargetTail?.()
    })
  }
  /** The hub's newest change cursors: news (a cursor past this machine's own) makes the next round ask what changed. */
  function feedFrame(body: Record<string, unknown>) {
    if (body.type !== "sync.feed" || typeof body.session !== "number" || typeof body.memory !== "number" || stopped) return
    feedSeen = true
    // A hub whose disk is nearly full says so in its feed; one that says nothing (or an older hub) has room.
    status.hubHealth = typeof body.health === "string" && body.health ? body.health.slice(0, 300) : undefined
    if (body.session > Number(state.meta.get("session-cursor") ?? 0) || (config.memories && body.memory > Number(state.meta.get("memory-cursor") ?? 0))) {
      feedDirty = true
      kick(50)
    }
  }
  /** Answers of messages from the hub's sessions that did not reach it (the link was down): sent again at the start of the next round. */
  const unsentReplies: Array<Extract<SyncPeerInput, { op: "inbox-reply" }>> = []
  const MAX_UNSENT_REPLIES = 20
  async function sendReply(reply: Extract<SyncPeerInput, { op: "inbox-reply" }>) {
    try { await call(reply, false) } catch {
      if (unsentReplies.length < MAX_UNSENT_REPLIES) unsentReplies.push(reply)
    }
  }
  async function resendReplies() {
    for (let reply = unsentReplies.shift(); reply; reply = unsentReplies.shift()) {
      try { await call(reply, false) } catch (error) { unsentReplies.unshift(reply); if (roundError(error)) throw error; return }
    }
  }
  /**
   * A message a session of the hub wrote to one of this machine's sessions arrives as a `sync.inbox` frame on the live connection. It
   * is queued in that session like a local peer message, marked as an agent's of the hub, and the session's answer goes back to the hub
   * with `inbox-reply`; a message the session cannot take is answered at once with the reason.
   */
  function inboxFrame(body: Record<string, unknown>) {
    if (body.type !== "sync.inbox" || stopped || !ports.inbound) return
    const { requestId, from, title, permission, to, text, mode } = body
    if (typeof requestId !== "string" || typeof from !== "string" || typeof title !== "string" || typeof permission !== "string" || typeof to !== "string" || typeof text !== "string") return
    const settle = (ended: Extract<SyncPeerInput, { op: "inbox-reply" }>["ended"], answer: string) => void sendReply({ op: "inbox-reply", requestId: requestId.slice(0, 80), ended, answer: answer.slice(-8000) })
    ports.inbound({ from, title: title.slice(0, 160), permission, machine: hub, to: to as SessionId, text, ...(mode === "queue" || mode === "steer" ? { mode } : {}) }, (reply) => settle(reply.ended, reply.answer || "(no answer text)"))
      .then((result) => { if (!result.ok) settle("refused", result.message) })
      .catch((error: unknown) => settle("refused", error instanceof Error ? error.message : String(error)))
  }
  /** What this machine's own root sessions look like to the hub: sent only when it changed (title, folder name, state or permission mode). */
  let rosterKey = ""
  async function pushRoster(full: boolean) {
    if (!ports.inbound || (!full && !dirty.roster)) return
    dirty.roster = false
    const sessions = ports.store.listSessions({ limit: SYNC_ROSTER_SESSIONS * 4, roots: true, hideEmpty: true })
      .filter((session) => !rows.has(session.sessionId))
      .slice(0, SYNC_ROSTER_SESSIONS)
      .map((session) => ({ sessionId: session.sessionId, title: session.title.slice(0, 160), folder: path.basename(session.directory).slice(0, 120), state: ports.busy(session.sessionId) ? "busy" : "idle", permission: ports.permissionOf?.(session.sessionId) ?? "ask", updatedAt: session.updatedAt }))
    const key = JSON.stringify(sessions.map(({ updatedAt: _at, ...rest }) => rest))
    if (key === rosterKey) return
    try { await call({ op: "roster", sessions }) } catch (error) {
      // A hub built before this refuses the op: it is not asked again until the list changes.
      if (roundError(error)) { dirty.roster = true; throw error }
    }
    rosterKey = key
  }
  type TailReply = Awaited<ReturnType<NonNullable<typeof client>["send"]>>
  async function runTail() {
    let waiting: Promise<TailReply> | undefined
    let asked: "push" | "poll" = "push"
    let askedFeed = false
    /** Asks the hub for the followed chats' news after what is stored here. */
    const ask = (connection: NonNullable<typeof client>) => {
      const ids = followed()
      tailKey = ids.join(",")
      const sessions = ids.map((sessionId) => ({ sessionId, after: rows.get(sessionId)?.remoteSeq ?? 0 }))
      asked = pushUnsupported ? "poll" : "push"
      askedFeed = !pushUnsupported && !feedUnsupported
      const feed = askedFeed ? { session: Number(state.meta.get("session-cursor") ?? 0), memory: Number(state.meta.get("memory-cursor") ?? 0) } : undefined
      const sent = connection.send({ type: "sync.peer", input: { op: "tail", sessions, waitMs: TAIL_WAIT_MS, ...(pushUnsupported ? {} : { push: true as const }), ...(feed ? { feed } : {}) } })
      // An answer the loop no longer waits for (the set changed) is dropped; the newer wait gets the same news.
      sent.catch(() => {})
      return sent
    }
    for (let failures = 0; !stopped;) {
      let result: { sessions?: TailPage[]; pushed?: boolean } | undefined
      let connection: NonNullable<typeof client>
      try {
        connection = tailClient ?? await openTail()
        // Connecting took long enough for every followed chat to go or this daemon to stop: no wait is started.
        if (stopped) { connection.close(); return }
        tailHealthy = true
        waiting ??= ask(connection)
        const reply = await Promise.race([
          waiting,
          new Promise<"retarget">((resolve, reject) => {
            retargetTail = () => { retargetTail = undefined; resolve("retarget") }
            abortTail = () => { abortTail = undefined; retargetTail = undefined; try { connection.close() } catch {} ; reject(new Error("stopped")) }
          }),
        ])
        retargetTail = undefined
        // The followed chats changed: the hub is asked again on the same connection (its older wait ends there).
        if (reply === "retarget") { waiting = undefined; continue }
        waiting = undefined
        // A hub built before the change feed refuses `feed`: asked again without it, and polled by the rounds.
        if (!reply.ok && reply.error.code === "invalid_command" && askedFeed) { feedUnsupported = true; continue }
        // An older hub refuses the `push` field: plain long polls from now on. One that refuses `tail` itself is polled by the rounds.
        if (!reply.ok && reply.error.code === "invalid_command" && asked === "push") { pushUnsupported = true; continue }
        if (!reply.ok && reply.error.code === "invalid_command") { tailHealthy = false; tailRetryAt = ports.now() + TAIL_UNSUPPORTED_MS; return }
        if (!reply.ok) throw new Error(reply.error.message)
        result = reply.result as { sessions?: TailPage[]; pushed?: boolean }
        // Pushed batches came as frames before this answer: they are copied before the next wait names where it starts.
        if (result.pushed) await pushChain
      } catch {
        tailHealthy = false
        feedSeen = false
        waiting = undefined
        retargetTail = undefined
        try { tailClient?.close() } catch {}
        tailClient = undefined
        if (stopped) return
        await pause(Math.min(TAIL_RETRY_MS * 2 ** failures++, live.size ? TAIL_RETRY_MAX_MS : MAX_BACKOFF_MS))
        continue
      }
      failures = 0
      const pages = result.sessions ?? []
      const before = pages.reduce((sum, page) => sum + (rows.get(page.sessionId)?.remoteSeq ?? 0), 0)
      try {
        for (const page of pages) {
          const directory = live.get(page.sessionId)?.directory ?? ports.store.sessionDirectory(page.sessionId) ?? ""
          await pull({ sessionId: page.sessionId, cseq: 0, directory, lastSeq: Number.MAX_SAFE_INTEGER }, true, page, false)
        }
      } catch (error) {
        if (!roundError(error)) ports.log(`[SYNC]: a live chat was not copied: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`)
        failures++
        await pause(Math.min(TAIL_RETRY_MS * 2 ** failures, TAIL_RETRY_MAX_MS))
        continue
      }
      // Events the copy would not take (a chat kept apart) must not turn the wait into a busy loop.
      if (pages.length && pages.reduce((sum, page) => sum + (rows.get(page.sessionId)?.remoteSeq ?? 0), 0) === before) await pause(LIVE_TICK_MS)
    }
  }

  /** Where the one-time look for the hub's folder of copies made before it was kept has reached; undefined once nothing is missing. */
  let hubDirCursor: number | undefined = 0
  /**
   * A copy made before the hub's own folder was kept has none: the hub's change feed is read once from its start, only for the
   * folders, so the lists and the footer show it without the events being copied again.
   */
  async function backfillHubDirs() {
    while (hubDirCursor !== undefined) {
      if (![...rows.values()].some((row) => row.role === "mirror" && !row.hubDir)) { hubDirCursor = undefined; return }
      const page = await call({ op: "changes", after: hubDirCursor }) as { changes: Summary[]; cursor: number; hasMore: boolean }
      for (const change of page.changes) {
        const row = rows.get(change.sessionId)
        if (!change.deleted && change.directory && row?.role === "mirror" && !row.hubDir) {
          save({ ...row, hubDir: change.directory })
          // A terminal that listed the copy before this round shows the hub's folder at once.
          announce(change.sessionId)
        }
      }
      if (!page.hasMore) { hubDirCursor = undefined; return }
      hubDirCursor = page.cursor
    }
  }

  /**
   * A hub chat whose copy stopped on an error is tried again when the hub changes it: from where it stopped when nothing was written
   * here since, or afresh when its copy was deleted here. A turn too large to copy, or a copy written here, stays as it is.
   */
  function retryCopy(sessionId: SessionId) {
    const row = rows.get(sessionId)
    if (row?.role !== "mirror" || row.state !== "unsyncable" || row.note === TOO_LARGE_NOTE) return
    if (!ports.store.hasSession(sessionId)) return drop(sessionId)
    if ((state.sessionHead(sessionId)?.last_seq ?? 0) > row.remoteSeq) return
    save({ ...row, state: "ok", note: "" })
  }

  /**
   * A copy of a chat the hub no longer has goes, with the sub-agents opened here. A copy that looks busy goes too: the hub runs no turn
   * for a chat it does not have and a copy has no actor here, so only a shared chat (a link out) is kept.
   */
  function dropGone(sessionId: string): boolean {
    if (rows.get(sessionId)?.role !== "mirror") return false
    for (const kid of ports.store.sessionChildren(sessionId as SessionId)) if (rows.get(kid)?.role === "mirror") drop(kid)
    if (ports.store.hasSession(sessionId as SessionId) && !ports.deleteSession(sessionId as SessionId)) return false
    drop(sessionId)
    return true
  }

  /** The copies still looked for and how far the hub's changes were read for them: a round that runs out of requests goes on from there. */
  let ghostScan: { ghosts: Set<string>; after: number } | undefined
  /**
   * Once per start: copies that still show a turn although the hub has no such chat (its deletion was read while the copy looked busy)
   * are found in the hub's own tombstones and go. Nothing is asked when no copy looks busy.
   */
  async function dropGhosts() {
    ghostScan ??= { after: 0, ghosts: new Set([...rows.values()].filter((row) => row.role === "mirror" && !busyOnHub.has(row.sessionId) && ports.busy(row.sessionId)).map((row) => row.sessionId as string)) }
    const { ghosts } = ghostScan
    while (ghosts.size) {
      const page = await call({ op: "changes", after: ghostScan.after }) as { changes: Summary[]; cursor: number; hasMore: boolean }
      for (const change of page.changes) if (change.deleted && ghosts.delete(change.sessionId)) dropGone(change.sessionId)
      if (!page.hasMore) ghosts.clear()
      ghostScan.after = page.cursor
    }
  }

  async function pullChanges() {
    for (;;) {
      const after = Number(state.meta.get("session-cursor") ?? 0)
      const page = await call({ op: "changes", after }) as { changes: Summary[]; cursor: number; hasMore: boolean }
      for (const change of page.changes) {
        if (change.deleted) {
          dropGone(change.sessionId)
        } else {
          retryCopy(change.sessionId)
          try { await pull(change) } catch (error) {
            if (roundError(error)) throw error
            const why = error instanceof Error ? error.message.replace(/^\[SYNC\]: /, "").slice(0, 300) : String(error)
            ports.log(`[SYNC]: session ${change.sessionId} not copied: ${why}`)
            const row = rows.get(change.sessionId)
            save({ ...(row ?? { sessionId: change.sessionId, role: "mirror", remoteSeq: 0, epoch: 0, leaseUntil: 0, meta: "", activeAt: 0 }), state: "unsyncable", note: why } as SyncSessionRow)
          }
        }
        noteChange(change)
        state.meta.set("session-cursor", String(change.cseq))
      }
      if (page.changes.length) tailChanged()
      if (!page.hasMore) return
    }
  }

  async function syncMemories() {
    for (;;) {
      const after = Number(state.meta.get("memory-cursor") ?? 0)
      const page = await call({ op: "memories", after }) as { rows: Parameters<typeof applyMemory>[1][]; cursor: number; hasMore: boolean }
      for (const row of page.rows) if (await applyMemory(state, row, projects, true)) state.forgetChange("memory", row.id)
      state.meta.set("memory-cursor", String(page.cursor))
      if (!page.hasMore) break
    }
    for (;;) {
      const after = Number(state.meta.get("memory-local-cursor") ?? 0)
      const changes = state.changes("memory", after, 200)
      if (!changes.length) return
      const wire = []
      for (const change of changes) { const row = await memoryToWire(state, change, projects); if (row) wire.push(row) }
      if (wire.length) await call({ op: "memories-put", rows: wire })
      state.meta.set("memory-local-cursor", String(changes.at(-1)!.cseq))
    }
  }

  /** Preference settings, per key and three ways like session metadata; on a conflict the hub's value wins. */
  async function syncSettings() {
    const remote = (await call({ op: "settings" }) as { values: Record<string, unknown> }).values
    const all = ports.store.settings.get() as Record<string, unknown>
    const local = Object.fromEntries(Object.entries(all).filter(([key]) => SYNCED_SETTINGS.has(key)))
    let seen: Record<string, unknown> = {}
    try { seen = JSON.parse(state.meta.get("settings-seen") ?? "{}") } catch {}
    const push: Record<string, unknown> = {}
    const take: Record<string, unknown> = {}
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      if (!SYNCED_SETTINGS.has(key)) continue
      const [l, r, s] = [canonical(local[key]), canonical(remote[key]), canonical(seen[key])]
      if (l === r) continue
      if (r === s) push[key] = local[key] ?? null
      else take[key] = remote[key] ?? null
    }
    if (Object.keys(push).length) await call({ op: "settings-put", patch: push })
    if (Object.keys(take).length) await ports.applySettings(take)
    const now = ports.store.settings.get() as Record<string, unknown>
    state.meta.set("settings-seen", JSON.stringify(Object.fromEntries(Object.entries(now).filter(([key]) => SYNCED_SETTINGS.has(key)))))
  }

  /**
   * Look sync (docs/sync.md): the terminal profile keys of the groups turned on, per key and three ways like the settings; when both
   * machines changed a key the profile written later wins. A hub that does not know the op is noted in the status and left alone.
   */
  async function syncLook() {
    const { lookKeys, readLook, pickLook, applyLook, mergeLook } = await import("./look")
    const keys = lookKeys(config.look)
    let remote: { values?: Record<string, unknown>; at?: number }
    try { remote = await call({ op: "look", groups: config.look as ("theme" | "pet" | "names" | "layout")[] }) } catch (error) {
      if (!(error instanceof SyncRefusal)) throw error
      lookNote = `${hub} does not sync the look yet (update ${hub})`
      return
    }
    lookNote = ""
    const local = readLook(ports.dir)
    let seen: Record<string, unknown> | undefined
    try { seen = JSON.parse(state.meta.get("look-seen") ?? "") } catch {}
    const { push, take } = mergeLook({ keys, local: local.values, remote: remote.values ?? {}, seen, localAt: local.at, remoteAt: remote.at ?? 0 })
    if (Object.keys(push).length) await call({ op: "look-put", patch: push })
    if (Object.keys(take).length) applyLook(ports.dir, take, keys)
    state.meta.set("look-seen", JSON.stringify(pickLook(readLook(ports.dir).values, keys)))
    lookAt = ports.now()
  }

  /** One named step of a round: the loop watch names it when the loop stalls inside it; `setSyncTrace` (measuring) learns what it cost. */
  async function step<T>(label: string, work: () => Promise<T>): Promise<T> {
    const ended = ports.watch?.(`sync.${label}`)
    const trace = traceStep?.(label)
    try { return await work() } finally { ended?.(); trace?.() }
  }
  async function runRound() {
    budget = ports.roundRequests ?? ROUND_REQUESTS
    // A stall of the event loop during a round names it (loop-watch.ts).
    const watched = ports.watch?.("sync.round")
    try {
      await step("pullLive", pullLive)
      // While a chat runs on the hub for this machine, rounds are quick and carry only that chat; the full round comes every few.
      await step("sendHeld", sendHeld)
      if (hot() && ports.now() - lastFull < LIVE_FULL_ROUND_MS) { delay = liveTick(); status.connected = true; status.lastOkAt = ports.now(); status.lastError = ""; return }
      lastFull = ports.now()
      // A hub that pushes its change feed is not asked what changed unless the feed says so; everything is still looked at once a minute.
      // Without the feed (an older hub, no tail yet) every round is a full one, as it always was.
      const full = forceFull || !feedOk() || ports.now() - reconcileAt >= RECONCILE_MS
      if (full) { reconcileAt = ports.now(); forceFull = false }
      const hubNews = full || feedDirty
      feedDirty = false
      await step("syncOwned", () => syncOwned(full))
      if (hubNews) await step("pullChanges", pullChanges)
      await step("backfillHubDirs", backfillHubDirs)
      await step("pushLocalMeta", () => pushLocalMeta(full))
      await step("resendReplies", resendReplies)
      await step("pushRoster", () => pushRoster(full))
      if (config.memories && hubNews) await step("syncMemories", syncMemories)
      // `sync now` always compares them; otherwise they follow the slow check.
      const preferences = askedNow || (full && ports.now() - preferencesAt >= PREFERENCES_MS)
      askedNow = false
      if (preferences) preferencesAt = ports.now()
      if (config.settings && preferences) await step("syncSettings", syncSettings)
      if (config.look.length && preferences) await step("syncLook", syncLook)
      // Last: a long change history takes several rounds and must not hold back the steps above.
      await step("dropGhosts", dropGhosts)
      delay = live.size ? liveTick() : quietTick()
    } catch (error) {
      if (!(error instanceof RoundDone)) throw error
      // The budget ran out part-way: the next round looks at everything again, from the cursors.
      forceFull = true
      delay = Math.min(ports.tickMs, 250)
    } finally { watched?.() }
    status.connected = true
    status.lastOkAt = ports.now()
    status.lastError = ""
    void follow(false)
  }
  /**
   * With `follow` on, the hub is compared with this machine's portable configuration every `followMs` (and by `sync now`) and brought
   * level with what the owner's full token for the saved remote may do; never with the sync token. Off, this costs one boolean read per round.
   */
  function follow(force: boolean): Promise<void> {
    if (!config.follow || stopped) return Promise.resolve()
    if (following.running) return following.running
    if (!force && ports.now() - following.at < ports.followMs) return Promise.resolve()
    following.at = ports.now()
    const keep = () => { if (!stopped) state.meta.set(FOLLOW_KEY, JSON.stringify({ at: following.at, ok: following.ok, summary: following.summary })) }
    keep()
    following.running = ports.parity({ remote: hub }).then((outcome) => { following.ok = true; following.summary = outcome.summary.slice(0, FOLLOW_SUMMARY_MAX) }, (error) => { following.ok = false; following.summary = (error instanceof Error ? error.message : String(error)).slice(0, FOLLOW_SUMMARY_MAX) }).then(keep).finally(() => { following.running = undefined })
    return following.running
  }
  function schedule() {
    if (stopped) return
    startTail()
    // A live chat quickens the rounds while the hub answers; while it does not, the round waits its back-off (it doubles up to RECONNECT_MAX_MS) instead of reconnecting three times a second.
    const wait = kicked ? KICK_MS : live.size ? Math.min(delay, status.connected ? liveTick() : RECONNECT_MAX_MS) : delay
    kicked = false
    timer = setTimeout(() => void now().catch(() => {}), wait)
    ;(timer as { unref?(): void }).unref?.()
  }
  /** One round now (or the one already running); a failure backs off. */
  function now(): Promise<void> {
    if (round) return round
    // A stopped device starts nothing: its sync state may be closed already, or another device may have taken its place.
    if (stopped) return Promise.resolve()
    clearTimeout(timer)
    clearTimeout(kickTimer)
    kickTimer = undefined
    kickDue = Infinity
    round = runRound().catch((error) => {
      forceFull = true
      status.lastError = error instanceof Error ? error.message.slice(0, 300) : String(error)
      status.connected = false
      try { client?.close() } catch {}
      client = undefined
      // Something is waiting on the link (a held command, a chat running on the hub): look for the hub again soon, not after a long back-off.
      delay = held.length || live.size ? Math.min(Math.max(delay * 2, LIVE_TICK_MS), RECONNECT_MAX_MS) : Math.min(Math.max(delay * 2, ports.tickMs), MAX_BACKOFF_MS)
      throw error
    }).finally(() => { round = undefined; schedule() })
    return round
  }

  /** Work that talks to the hub on its own, after the round running now and before the next. */
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    while (round) await round.catch(() => {})
    clearTimeout(timer)
    budget = Number.MAX_SAFE_INTEGER
    const running = work()
    round = running.then(() => {}, () => {}).finally(() => { round = undefined; schedule() })
    return running
  }

  /**
   * Sends a local client's command to the hub, which runs it there (a chat, a prompt, a cancel, an approval); the result comes back
   * through the mirror. Only what the hub's `sync-run` token allows goes through; the hub's own refusal is passed on as it is.
   */
  async function forward(command: Command): Promise<{ ok: true; result?: Record<string, unknown> } | { ok: false; code: string; message: string }> {
    if (command.type === "task.list" || command.type === "task.status" || command.type === "session.children" || command.type === "session.control" || command.type === "models.list" || FOLDER_READS.has(command.type) || HUB_ASK_COMMANDS.has(command.type) || command.type === "turn.cancel" && isChild(command.sessionId)) return forwardRead(command)
    const { id: _id, clientId: _clientId, ...bare } = command as Command & { id: string; clientId: string }
    // A prompt that may have reached the hub whose answer was lost is sent again after reconnecting: the hub answers a repeat of the same request key with the first answer instead of queueing a second message.
    if (bare.type === "user.submit" && !bare.clientRequestId) bare.clientRequestId = randomUUID()
    // The same prompt asked about again (a terminal waiting on it): what became of it, without holding or sending it a second time.
    const seen = promptSeen(bare as Command)
    if (seen) return seen
    const what = command.type === "session.create" ? "a new chat" : command.type === "user.submit" ? "this prompt" : command.type === "session.compact" ? "the compaction" : command.type === "turn.cancel" ? "a cancel" : command.type === "session.cd" ? "a directory change" : command.type === "session.dirs" ? "the folder list" : command.type === "session.model.set" ? "a model change" : command.type === "request.resolve" ? "an answer" : command.type.startsWith("queue.") ? "this change to the queue" : `this ${command.type.replace(/^session\./, "").replace(/\./g, " ")} change`
    return inOrder(async () => {
      let reply: Awaited<ReturnType<NonNullable<typeof client>["send"]>>
      // The model of a hub chat is the hub's: the one this device picked is not sent, and the hub refuses a prompt that names one.
      // A folder named as the hub's own (`hub`, or a folder list with no chat) is sent as typed: the hub reads `~` and `..` itself.
      const hubFolder = bare.type === "session.create" && bare.hub === true
      const refused = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message })
      if (bare.type === "session.create" && bare.directory === undefined) return refused("invalid_command", "[SYNC]: no working folder")
      let outgoing = bare.type === "session.create" ? { ...bare, hub: undefined, directory: hubFolder ? bare.directory : projects.toRemote(bare.directory), reuseEmpty: undefined } : bare.type === "session.cd" || bare.type === "session.dirs" ? { ...bare, path: bare.type === "session.dirs" && !bare.sessionId ? bare.path : projects.toRemote(bare.path) } : bare.type === "user.submit" && bare.selection?.model ? { ...bare, selection: bare.selection.agent ? { agent: bare.selection.agent } : undefined } : bare
      // A connection the hub's restart ended is found out by this send: it reconnects once before the hub counts as away.
      for (let attempt = 0; ; attempt++) {
        // A link known to be down for a while is not tried again for a person's command (a dead connection would keep it 30 s): it is kept, or refused, at once.
        if (away() && bare.type !== "session.create") {
          if (HUB_COMMANDS.has(bare.type) && held.length < MAX_HELD) {
            held.push({ command: (bare.type === "user.submit" ? outgoing : bare) as Command, at: ports.now() })
            void now().catch(() => {})
            return { ok: true as const, result: { held: true } }
          }
          return { ok: false as const, code: "forbidden", message: unreachable(what) }
        }
        // What is not held (an undo, a fork, a merge, a role change) is not sent past what waits: the hub is still away for it.
        if (held.length && (HUB_NOW_COMMANDS.has(bare.type) || bare.type === "settings.set")) return { ok: false as const, code: "forbidden", message: unreachable(what) }
        // Commands held while the hub was away go first, so this one never overtakes them.
        if (held.length && HUB_COMMANDS.has(bare.type) && held.length < MAX_HELD) {
          held.push({ command: (bare.type === "user.submit" ? outgoing : bare) as Command, at: ports.now() })
          void now().catch(() => {})
          return { ok: true as const, result: { held: true } }
        }
        let sent = false
        try {
          await connectSoon()
          await preflight(bare.type)
          // The hub's own spelling of the folder (`~`, a relative path) becomes its real path first, and a folder it does not have is refused before a chat exists.
          if (hubFolder && bare.type === "session.create") {
            if (!client) throw new TransportError("connection closed")
            const listed = await client.send({ type: "session.dirs", path: bare.directory, expectedDeviceId: bare.expectedDeviceId, resolveOnly: bare.agent && !bare.expectedDeviceId ? true : undefined })
            // The link can end before this device has noticed: that is the hub being away, not its answer.
            if (!listed.ok && listed.error.code === "internal" && /connection closed/.test(listed.error.message)) throw new TransportError(listed.error.message)
            // A run token never opens a chat with a named bot, so the usual advice to make one would not help here.
            if (!listed.ok && bare.agent && hubLacksFolders(listed.error)) return { ok: false as const, code: listed.error.code, message: `[SYNC]: ${hub} refused ${what}: a chat with a bot needs full access to ${hub} and an up-to-date MendCode there (update ${hub})` }
            if (!listed.ok && bare.expectedDeviceId) {
              const name = state.meta.get(`bot-device:${bare.expectedDeviceId}`)
              return refused(listed.error.code, name && /different device|full device access/.test(listed.error.message) ? `${name} is offline` : listed.error.message)
            }
            if (!listed.ok) return { ok: false as const, code: listed.error.code, message: folderRefusal(hub, what, listed.error) }
            if (typeof listed.result?.directory === "string") outgoing = { ...outgoing, directory: listed.result.directory } as typeof outgoing
          }
          const toSend = await putAttachments(outgoing)
          sent = true
          reply = await (client as unknown as { send(command: unknown): Promise<typeof reply> }).send(toSend)
          // A connection the hub's restart or a dropped network ended answers with this error instead of throwing.
          if (!reply.ok && reply.error.code === "internal" && /connection closed/.test(reply.error.message)) throw new TransportError(reply.error.message)
          break
        } catch (error) {
          // The hub refused an attachment (too large, not accepted): that is its answer, not a lost link.
          if (error instanceof SyncRefusal) return { ok: false as const, code: "forbidden", message: error.message }
          // A connection still opening is left to open (the next round uses it); one that failed or ended is closed and tried once more.
          const opening = error instanceof ConnectSlow
          status.connected = false
          if (!opening) { try { client?.close() } catch {} ; client = undefined }
          // An undo, a fork or a compaction the hub may already have run is not sent again: it would run twice.
          if (sent && HUB_ONCE.has(bare.type)) { void now().catch(() => {}); return { ok: false as const, code: "forbidden", message: `[SYNC]: the link to ${hub} ended before it answered, so ${what} may have run there; look at the chat before doing it again` } }
          if (sent && bare.type === "session.create" && bare.expectedDeviceId) return refused("forbidden", "[SYNC]: the device disconnected before answering; the chat may have been created there")
          if (bare.type === "session.create" && bare.expectedDeviceId) return refused("forbidden", `${state.meta.get(`bot-device:${bare.expectedDeviceId}`) ?? hub} is offline`)
          if (!opening && attempt === 0 && bare.type !== "session.create") continue
          // What belongs to an existing chat waits and goes out, in order, when the link is back.
          if (HUB_COMMANDS.has(bare.type) && held.length < MAX_HELD) {
            held.push({ command: (bare.type === "user.submit" ? outgoing : bare) as Command, at: ports.now() })
            void now().catch(() => {})
            return { ok: true as const, result: { held: true } }
          }
          return { ok: false as const, code: "forbidden", message: unreachable(what) }
        }
      }
      if (!reply.ok) return { ok: false as const, code: reply.error.code, message: bare.type === "session.cd" || bare.type === "session.dirs" || hubLacksFolders(reply.error) ? folderRefusal(hub, what, reply.error) : reply.error.message }
      notePrompt(outgoing as Command, { ok: true, ...(reply.result ? { result: reply.result } : {}) })
      // Listing folders changes nothing the mirror shows; a directory change comes back as the hub's workspace event.
      if (bare.type === "session.dirs") return { ok: true as const, ...(reply.result ? { result: reply.result } : {}) }
      // A model change runs nothing: the answer is the hub's model report, and the next turn's events carry the model.
      if (bare.type === "session.model.set") { if (reply.result) keepHubModels(bare.sessionId, reply.result); return { ok: true as const, ...(reply.result ? { result: reply.result } : {}) } }
      // A model or role setting of the hub changes no chat events: its answer is the hub's report.
      if (bare.type === "settings.set") return { ok: true as const, ...(reply.result ? { result: reply.result } : {}) }
      const sessionId = (bare.type === "session.create" || bare.type === "session.fork" ? reply.result?.sessionId : (bare as { sessionId: string }).sessionId) as SessionId | undefined
      if (typeof sessionId === "string") {
        const directory = bare.type === "session.fork" ? ports.store.sessionDirectory(bare.sessionId) ?? "" : bare.type === "session.create" ? hubFolder ? (outgoing as { directory: string }).directory : projects.toRemote(bare.directory) : live.get(sessionId)?.directory ?? ports.store.sessionDirectory(sessionId) ?? ""
        live.set(sessionId, { directory, since: ports.now(), run: true, ...(live.get(sessionId)?.watch ? { watch: true as const } : {}) })
        // A new chat is copied before the answer, so the terminal opens it here at once. Otherwise the answer goes back now and the
        // turn's events follow by the live tail, which already waits on an open chat; without the tail (an older hub) they are copied
        // at once beside it.
        tailChanged()
        const copy = () => pull({ sessionId, cseq: 0, directory, lastSeq: Number.MAX_SAFE_INTEGER }, true, undefined, false)
        if (bare.type === "session.create" || bare.type === "session.fork") { try { await copy() } catch (error) { if (!roundError(error)) throw error } }
        else if (!tailHealthy) void copy().catch(() => {})
        soon()
      }
      return { ok: true as const, ...(reply.result ? { result: reply.result } : {}) }
    })
  }
  /** The hub's workflow runs as `/workflows` lists them: built the first time the list is asked for with sync on. */
  let hubRuns: import("./hub-workflows").HubWorkflows | undefined
  const workflows = {
    async merge(command: { directory?: string | undefined }, local: Parameters<import("./hub-workflows").HubWorkflows["merge"]>[1]) {
      hubRuns ??= (await import("./hub-workflows")).createHubWorkflows({
        hub, now: ports.now,
        send: async (command) => { await connect(); return (client as unknown as { send(command: unknown): Promise<Awaited<ReturnType<NonNullable<typeof client>["send"]>>> }).send(command) },
        hasChats: () => [...rows.values()].some((row) => row.role === "mirror" && row.state === "ok"),
        local: async (directory) => { const found = await projects.resolve({ directory }); return found.mapped ? found.directory : undefined },
        toRemote: projects.toRemote,
        emit: (event) => ports.workflowChanged(event),
      })
      return hubRuns.merge(command, local)
    },
    forward: (command: Parameters<import("./hub-workflows").HubWorkflows["forward"]>[0]) => hubRuns?.has(command.workflowId) ? hubRuns.forward(command) : Promise.resolve(undefined),
  }
  /**
   * Reads and cancels of what runs around a hub chat (its tasks and children, a sub-agent's cancel): asked of the hub when the screen asks,
   * answered as the hub gave them. Not held while the hub is away (a list of the past is no use) and they never make a chat "live", so
   * nothing here speeds the rounds up. A hub that refuses them (plain token, older build) is not asked again for ten minutes.
   */
  let readsRefusedUntil = 0
  let readsRefusal = ""
  async function forwardRead(command: Command): Promise<{ ok: true; result?: Record<string, unknown> } | { ok: false; code: string; message: string }> {
    const { id: _id, clientId: _clientId, ...bare } = command as Command & { id: string; clientId: string }
    const what = FOLDER_READS.has(bare.type) ? `reading ${bare.type}` : bare.type === "models.list" ? "the model list" : bare.type === "session.control" ? `a ${bare.action}` : bare.type === "task.list" ? "the task list" : bare.type === "session.children" ? "the list of its sub-agents" : HUB_ASK_COMMANDS.has(bare.type) ? `this ${bare.type.replace(/^session\./, "").replace(/\./g, " ")} request` : "a cancel"
    // The model list falls back to the local one when the hub cannot answer, so its refusal neither waits on nor starts the ten minutes of the others.
    if (bare.type !== "models.list" && !HUB_ASK_COMMANDS.has(bare.type) && ports.now() < readsRefusedUntil) return { ok: false as const, code: "forbidden", message: readsRefusal }
    // A sub-agent's own cancel is its parent's `task.cancel` for it.
    const parent = bare.type === "turn.cancel" ? ports.store.sessionInfo(bare.sessionId)?.parentId : undefined
    // A read of the chat's folder is made in the hub's folder for it, never in the path this machine maps it to.
    const hubFolder = FOLDER_READS.has(bare.type) ? rows.get((bare as { sessionId: SessionId }).sessionId)?.hubDir : undefined
    if (FOLDER_READS.has(bare.type) && (!hubFolder || hubFolder === ".")) return { ok: false as const, code: "forbidden", message: `[SYNC]: ${hub}'s folder for this chat is not known yet; try again in a moment` }
    const outgoing = hubFolder && "directory" in bare ? { ...bare, directory: hubFolder } : bare.type === "turn.cancel" ? { type: "task.status" as const, sessionId: parent as SessionId, taskId: bare.sessionId, action: "cancel" as const } : bare
    let reply: Awaited<ReturnType<NonNullable<typeof client>["send"]>>
    const modelsOf = bare.type === "models.list" ? bare.sessionId : undefined
    // A stop, a pause or a read while the link is known to be down says so at once, instead of waiting on a connection that cannot answer.
    if (away()) {
      const known = modelsOf ? hubModels.get(modelsOf) : undefined
      return known ? { ok: true as const, result: known } : { ok: false as const, code: "forbidden", message: unreachable(what) }
    }
    try {
      await connectSoon()
      reply = await (client as unknown as { send(command: unknown): Promise<typeof reply> }).send(outgoing)
      if (!reply.ok && reply.error.code === "internal" && /connection closed/.test(reply.error.message)) throw new TransportError(reply.error.message)
    } catch (error) {
      status.connected = false
      if (!(error instanceof ConnectSlow)) { try { client?.close() } catch {} ; client = undefined }
      // The model a hub chat runs on is the hub's, also while the hub is away: its last report stands in for it.
      const known = modelsOf ? hubModels.get(modelsOf) : undefined
      if (known) return { ok: true as const, result: known }
      return { ok: false as const, code: "forbidden", message: unreachable(what) }
    }
    if (modelsOf && reply.ok && reply.result) keepHubModels(modelsOf, reply.result)
    // Not a task of its parent's registry (a workflow task, a sub-agent of a sub-agent): the hub cancels it by its own session.
    if (!reply.ok && outgoing.type === "task.status" && bare.type === "turn.cancel" && /no such (task|chat)/.test(reply.error.message)) {
      try { reply = await (client as unknown as { send(command: unknown): Promise<typeof reply> }).send(bare) } catch { return { ok: false as const, code: "forbidden", message: unreachable(what) } }
    }
    if (!reply.ok) {
      const message = folderRefusal(hub, what, reply.error)
      if (bare.type !== "models.list" && !HUB_ASK_COMMANDS.has(bare.type) && hubLacksFolders(reply.error)) { readsRefusal = message; readsRefusedUntil = ports.now() + 10 * 60_000 }
      return { ok: false as const, code: "forbidden", message }
    }
    return { ok: true as const, ...(reply.result ? { result: reply.result } : {}) }
  }

  /**
   * Opens a sub-agent or workflow task of a hub chat here, read-only, the first time someone asks for it (its card, `/tree`, a workflow task):
   * its events are copied once and followed while a terminal holds it open, like a chat the hub runs. Only the ones opened are kept; the
   * hub's token must allow it (a run token), and a session the hub does not give is not asked for again for a minute.
   */
  const unknownKids = new Map<string, number>()
  const opening = new Map<string, Promise<boolean>>()
  function openChild(sessionId: SessionId): Promise<boolean> {
    if (stopped || ports.store.hasSession(sessionId)) return Promise.resolve(false)
    if ((unknownKids.get(sessionId) ?? 0) > ports.now()) return Promise.resolve(false)
    const running = opening.get(sessionId)
    if (running) return running
    const work = (async () => {
      try {
        await pull({ sessionId, cseq: 0, directory: "", lastSeq: Number.MAX_SAFE_INTEGER }, true, undefined, false)
      } catch (error) {
        unknownKids.set(sessionId, ports.now() + (roundError(error) ? 5_000 : 60_000))
        return false
      }
      const row = rows.get(sessionId)
      if (!row || !ports.store.hasSession(sessionId)) { unknownKids.set(sessionId, ports.now() + 60_000); return false }
      // The change feed never names a child, so it has no folder of the hub's to wait for: it takes its parent's.
      if (!row.hubDir) save({ ...row, hubDir: rows.get(ports.store.sessionInfo(sessionId)?.parentId as SessionId)?.hubDir ?? ports.store.sessionDirectory(sessionId) ?? "." })
      return true
    })().finally(() => { opening.delete(sessionId) })
    opening.set(sessionId, work)
    return work
  }
  /**
   * Sub-agent progress and background work changes the hub sent on the connection this device keeps: this machine's terminals refresh
   * their task list and their background list (asked of the hub for a hub chat) as for a local chat.
   */
  function taskChanged(body: { type?: string; sessionId?: SessionId; parentId?: SessionId }) {
    if (body.type === "session.background.changed" && body.sessionId && rows.get(body.sessionId)?.role === "mirror") return ports.relay({ type: "session.background.changed", sessionId: body.sessionId })
    if (body.type !== "task.changed" || !body.parentId || !body.sessionId || rows.get(body.parentId)?.role !== "mirror") return
    ports.relay({ type: "task.changed", sessionId: body.sessionId, parentId: body.parentId })
  }
  /** Commands to the hub go out one at a time in the order given, beside the background rounds (they share the connection). */
  let commandChain: Promise<unknown> = Promise.resolve()
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = commandChain.then(work, work)
    commandChain = run.catch(() => {})
    return run
  }
  /** A live chat changed the pace: the next round comes at the live pace instead of waiting out the quiet one. */
  function soon() {
    if (round || stopped) return
    clearTimeout(timer)
    schedule()
  }

  /** Sends what waited for the link, oldest first, in the order it was given; one that is too old is dropped, and a failed link keeps the rest. */
  async function sendHeld() {
    dropExpired()
    while (held.length) {
      const next = held[0]!
      /** Takes this entry out, whatever joined or left the list while it was sent. */
      const done = () => { const at = held.indexOf(next); if (at >= 0) held.splice(at, 1) }
      let reply: Awaited<ReturnType<NonNullable<typeof client>["send"]>>
      let sent = false
      next.sending = true
      try {
        await connect()
        // The prompt goes with the references the hub was sent (a smaller copy of a large picture has another hash).
        await preflight(next.command.type)
        const toSend = await putAttachments(next.command)
        sent = true
        reply = await (client as unknown as { send(command: unknown): Promise<typeof reply> }).send(toSend)
        // A link that ended while the command was on its way answers with this error instead of throwing: the command stays held.
        if (!reply.ok && reply.error.code === "internal" && /connection closed/.test(reply.error.message)) throw new TransportError(reply.error.message)
      } catch (error) {
        delete next.sending
        // It may have run on the hub, and a second run would do it twice: it is not sent again.
        if (sent && HUB_ONCE.has(next.command.type)) { done(); ports.log(`[SYNC]: the link to ${hub} ended before it answered ${next.command.type}; it may have run there and is not sent again`) }
        if (error instanceof SyncRefusal) { done(); notePrompt(next.command, { ok: false, code: error.code, message: error.message }); ports.log(`[SYNC]: ${next.command.type} held while ${hub} was away was refused: ${error.message.slice(0, 300)}`); continue }
        throw new TransportError(error instanceof Error ? error.message : String(error)) }
      done()
      notePrompt(next.command, reply.ok ? { ok: true, ...(reply.result ? { result: reply.result } : {}) } : { ok: false, code: reply.error.code, message: reply.error.message })
      if (!reply.ok) ports.log(`[SYNC]: ${next.command.type} held while ${hub} was away was refused: ${reply.error.message.slice(0, 300)}`)
      const sessionId = (next.command as { sessionId?: SessionId }).sessionId
      if (sessionId && live.has(sessionId)) { const entry = live.get(sessionId)!; entry.since = ports.now(); entry.run = true }
      else if (sessionId && next.command.type === "user.submit") live.set(sessionId, { directory: live.get(sessionId)?.directory ?? ports.store.sessionDirectory(sessionId) ?? "", since: ports.now(), run: true, ...(live.get(sessionId)?.watch ? { watch: true as const } : {}) })
    }
  }

  /**
   * Copies a file attached to a prompt for a chat the hub owns into that chat's uploads folder on the hub, in chunks, and answers the
   * path there. Nothing is read whole: a file of the size limit passes through in pieces.
   */
  async function upload(sessionId: SessionId, file: string): Promise<{ path: string; size: number; copied: true }> {
    const row = rows.get(sessionId)
    if (row?.role !== "mirror" || row.state !== "ok") throw new SyncRefusal("invalid", "this chat is not one the hub runs")
    const info = await stat(file).catch(() => undefined)
    if (!info?.isFile()) throw new SyncRefusal("invalid", `not a file: ${file}`)
    const name = path.basename(file)
    if (info.size > MAX_SYNC_UPLOAD_FILE_BYTES) throw new SyncRefusal("invalid", `${name} is ${(info.size / 1_048_576).toFixed(1)} MB; the largest file copied to ${hub} is ${MAX_SYNC_UPLOAD_FILE_BYTES / 1_048_576} MB`)
    if (info.size === 0) throw new SyncRefusal("invalid", `${name} is empty`)
    return exclusive(async () => {
      const source = Bun.file(file)
      let stored: { path: string } | undefined
      try {
        for (let offset = 0; offset < info.size && !stored; offset += MAX_SYNC_BLOB_CHUNK_BYTES) {
          const data = Buffer.from(await source.slice(offset, Math.min(offset + MAX_SYNC_BLOB_CHUNK_BYTES, info.size)).arrayBuffer()).toString("base64")
          const result = await call({ op: "file-put", sessionId, name, size: info.size, offset, data }, false) as { stored: boolean; path?: string }
          if (result.stored && result.path) stored = { path: result.path }
        }
      } catch (error) {
        if (error instanceof TransportError) { status.connected = false; try { client?.close() } catch {} ; client = undefined; throw new SyncRefusal("forbidden", `${hub} is not connected, so ${name} cannot be copied there now; try again when it is back`) }
        throw error
      }
      if (!stored) throw new SyncRefusal("invalid", `${hub} did not keep ${name} (it changed while it was copied)`)
      return { path: stored.path, size: info.size, copied: true as const }
    })
  }

  /** Moves a session's writer, holding off the background rounds meanwhile (one exchange with the hub at a time). */
  async function control(action: "take" | "release" | "handoff" | "repair", sessionId: SessionId, code?: SyncCodeSnapshot) {
    while (round) await round.catch(() => {})
    clearTimeout(timer)
    const work = action === "repair" ? repair(sessionId) : move(action, sessionId, code)
    // A chat taken now has a lease to renew: the wait before the next round is worked out again, not the quiet one of the round before.
    round = work.then(() => { delay = Math.min(delay, live.size ? liveTick() : quietTick()) }, () => {}).finally(() => { round = undefined; schedule() })
    return work
  }
  /**
   * A copy of a hub chat that holds events written here (a restart's mark or a turn run here by an older build) can never take the
   * hub's next events: it is deleted here and copied afresh from the hub, with the sub-agents opened here. The hub is only read, and
   * read first: an unreachable hub, or one without the chat, leaves this copy as it is.
   */
  async function repair(sessionId: SessionId) {
    budget = Number.MAX_SAFE_INTEGER
    const row = rows.get(sessionId)
    if (!row || row.role !== "mirror") throw new SyncRefusal("invalid", row ? `this machine writes this session; it is not a copy of ${hub}'s` : `this session is not a copy of ${hub}'s`)
    if (isChild(sessionId)) throw new SyncRefusal("invalid", "this is a sub-agent of a hub chat; repair its chat")
    const head = state.sessionHead(sessionId)
    if (row.state === "ok" && head && head.last_seq <= row.remoteSeq) return { sessionId, owner: hub, repaired: false }
    const page = await call({ op: "history", sessionId, after: 0 }, false) as TailPage
    if (!page.events.length) throw new SyncRefusal("invalid", `${hub} has no history of this session; this copy stays as it is`)
    // The copy is deleted and made again with seqs it already had: a terminal showing it would stop hearing it, so none may.
    if (head && ports.watched?.(sessionId)) throw new SyncRefusal("busy", "the chat is open in a terminal; switch that terminal to another chat, repair, then open it again")
    if (head && !ports.deleteSession(sessionId)) throw new SyncRefusal("busy", "a turn is running here or the session is shared; wait for it to end")
    const stayed = releaseCopiedChildren({ children: ports.store.sessionChildren(sessionId), isCopy: (kid) => rows.get(kid)?.role === "mirror", deleteSession: (kid) => ports.deleteSession(kid), forget: drop })
    if (stayed.length) ports.log(`[SYNC]: session ${sessionId}: ${stayed.length} sub-agent${stayed.length === 1 ? "" : "s"} could not be removed (a turn is running or it is shared) and keep their copy of ${hub}`)
    drop(sessionId)
    live.delete(sessionId)
    let meta: Partial<Meta> = {}
    try { meta = row.meta ? JSON.parse(row.meta) as Partial<Meta> : {} } catch {}
    await pull({ sessionId, cseq: 0, lastSeq: page.lastSeq, updatedAt: ports.now(), ...(row.hubDir ? { directory: row.hubDir } : {}), ...(typeof meta.title === "string" ? { title: meta.title, archived: meta.archived === true, pinned: meta.pinned === true } : {}) }, false, { ...page, sessionId }, false)
    ports.log(`[SYNC]: session ${sessionId}: the copy that stopped (${row.note || row.state}) was copied afresh from ${hub}`)
    announce(sessionId)
    return { sessionId, owner: hub, repaired: true, lastSeq: rows.get(sessionId)?.remoteSeq ?? 0 }
  }

  /** `take` makes this machine the writer, `release` gives it back, `handoff` gives a session made here to the hub. */
  /** Asks the hub to get a project's snapshot ready until it answers with its folder there (git may take minutes on a first clone). */
  async function codeReady(snapshot: SyncCodeSnapshot): Promise<string> {
    await preflight("code")
    const until = ports.now() + CODE_READY_MS
    for (;;) {
      const job = await call({ op: "code", snapshot }, false) as { state: string; directory?: string }
      if (job.state === "ready" && job.directory) return job.directory
      if (ports.now() > until) throw new SyncRefusal("busy", `${hub} is still getting the project ready; run the same command again in a moment`)
      await new Promise((resolve) => setTimeout(resolve, CODE_POLL_MS))
    }
  }

  async function move(action: "take" | "release" | "handoff", sessionId: SessionId, code?: SyncCodeSnapshot) {
    budget = Number.MAX_SAFE_INTEGER
    if (ports.busy(sessionId)) throw new SyncRefusal("busy", "a turn is running here; wait for it to end")
    const row = rows.get(sessionId)
    // A handover whose last step failed left the chat on the hub, still written from here: the same command again finishes it (its code is there
    // already). A chat taken from the hub has its folder there (`hubDir`) and is not that.
    if (code && (action !== "handoff" || row && (row.role !== "owned" || row.hubDir))) throw new SyncRefusal("invalid", "a project's code goes along only when a chat of this machine is handed over the first time")
    let hubDirectory: string | undefined
    if (action === "take") {
      if (!row || row.role !== "mirror") throw new SyncRefusal("invalid", row ? "this machine already writes this session" : "this session is not a copy of the hub's")
      const taken = await call({ op: "lease", action: "acquire", sessionId }, false) as { lease: { epoch: number; until: number }; lastSeq: number }
      await pull({ sessionId, cseq: 0, lastSeq: taken.lastSeq })
      const current = rows.get(sessionId)!
      if (current.remoteSeq < taken.lastSeq) {
        await call({ op: "lease", action: "release", sessionId, epoch: taken.lease.epoch }, false)
        throw new SyncRefusal("busy", "the hub's copy is not settled yet; try again")
      }
      save({ ...current, role: "owned", epoch: taken.lease.epoch, leaseUntil: taken.lease.until, activeAt: ports.now() })
      return { sessionId, owner: "this machine" }
    }
    if (row && row.state !== "ok") throw new SyncRefusal("invalid", row.note || "this copy is kept only here")
    if (!row && action === "handoff") {
      const head = state.sessionHead(sessionId)
      if (!head || head.parent_id) throw new SyncRefusal("invalid", "only a root session of this machine can be handed over")
      hubDirectory = code ? await codeReady(code) : undefined
      const fresh: SyncSessionRow = { sessionId, role: "owned", remoteSeq: 0, epoch: 0, leaseUntil: ports.now() + ports.leaseMs, state: "ok", note: "", meta: "", activeAt: ports.now() }
      save(fresh)
      try { await pushTail(fresh, true, hubDirectory) } catch (error) { drop(sessionId); throw error }
    } else if (!row || row.role !== "owned") throw new SyncRefusal("invalid", `this machine does not write this session; ${hub} does`)
    else {
      if (code) hubDirectory = await codeReady(code)
      await pushTail(row, false)
    }
    const current = rows.get(sessionId)!
    if (state.sessionHead(sessionId)!.last_seq > current.remoteSeq) throw new SyncRefusal("busy", "not every turn could be copied yet; try again")
    await call({ op: "lease", action: "release", sessionId, epoch: current.epoch }, false)
    const head = state.sessionHead(sessionId)!
    save({ ...current, role: "mirror", epoch: 0, leaseUntil: 0, hubDir: hubDirectory ?? projects.toRemote(head.directory), meta: JSON.stringify(metaOf(head)) })
    announce(sessionId)
    return { sessionId, owner: hub, ...(hubDirectory ? { directory: hubDirectory } : {}) }
  }

  /**
   * A terminal opened a chat this machine holds a copy of: what the hub has of it is copied at once, and its new events come as the hub
   * stores them while a terminal keeps it open, instead of at the next polling round. A chat of this machine's own is nothing to copy.
   */
  function focus(sessionId: SessionId) {
    const row = rows.get(sessionId)
    if (stopped || row?.role !== "mirror" || row.state !== "ok") return
    const known = live.get(sessionId)
    if (known) known.watch = true
    else live.set(sessionId, { directory: ports.store.sessionDirectory(sessionId) ?? "", since: ports.now(), watch: true })
    // The long poll in flight names the chats it waits for: it is asked again with this one among them.
    tailChanged()
    // Copied at once, beside a round that may be running: overlapping copies store each event once.
    const directory = live.get(sessionId)!.directory
    void pull({ sessionId, cseq: 0, directory, lastSeq: Number.MAX_SAFE_INTEGER }, true, undefined, false).catch(() => {})
  }

  const TURN_ENDS = new Set(["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"])
  // What this machine does itself marks what the next round has to look at; a machine that is not changing anything costs the rounds nothing.
  ports.observe((event) => {
    if (stopped) return
    const row = rows.get(event.sessionId)
    if (row) {
      if (row.role === "owned" && TURN_ENDS.has(event.type)) { dirty.owned.add(event.sessionId); kick() }
    } else if (event.type === "session.created" || event.type === "turn.started" || TURN_ENDS.has(event.type)) { dirty.roster = true; kick() }
  })
  ports.onActivity?.((sessionId) => {
    if (stopped || announcing) return
    const row = rows.get(sessionId)
    if (row?.role === "mirror") { dirty.meta.add(sessionId); kick() }
    else if (!row) { dirty.roster = true; kick() }
  })

  return {
    guard,
    focus,
    /** A chat the hub owns (this machine holds only its copy): the hub's name and the hub's own folder, for the lists and the footer. */
    hubOf(sessionId: string): { hub: string; hubDirectory?: string; hubAway?: number } | undefined {
      const row = rows.get(sessionId)
      return row?.role === "mirror" ? { hub, ...(row.hubDir ? { hubDirectory: row.hubDir } : {}), ...(away() ? { hubAway: awaySince() } : {}) } : undefined
    },
    routes,
    forward,
    /** Why a command of a chat the hub owns is not run from here (it would act on this machine's copy, or a device is not trusted with it), or undefined. */
    refusal(command: Command): string | undefined {
      const sessionId = (command as { sessionId?: SessionId }).sessionId
      const row = sessionId ? rows.get(sessionId) : undefined
      return row?.role === "mirror" ? hubOnlyRefusal(command.type, hub) : undefined
    },
    /** A notice for a chat the hub owns, queued there as a notice (a session's message or the answer to one); its queue id there. */
    /** Undefined, like `routes`, for a chat that is not a working copy of the hub's (a stopped copy never sends anything). */
    notice(sessionId: SessionId, text: string, delivery?: "queue" | "steer"): Promise<QueueId | undefined> | undefined {
      const row = rows.get(sessionId)
      if (row?.role !== "mirror" || row.state !== "ok" || isChild(sessionId)) return undefined
      return preflight("notice").then(() => call({ op: "notice", sessionId, text, ...(delivery ? { delivery } : {}) }, false)).then((done) => ((done as { queueId?: string | null }).queueId ?? undefined) as QueueId | undefined)
    },
    openChild,
    workflows,
    /** `/ports` of a hub chat: the ports its text names with the forwards open, and opening or closing one (`owner`: the asking client's lifetime). */
    async portControl(input: { op: "list" | "open" | "close"; sessionId: SessionId; port?: number | undefined }, owner?: AbortSignal): Promise<Record<string, unknown>> {
      const row = rows.get(input.sessionId)
      if (row?.role !== "mirror" || isChild(input.sessionId)) throw new SyncRefusal("invalid", `this chat does not run on ${hub}, so it has no ports to forward`)
      if (input.op === "close") return { closed: devicePorts ? (await devicePorts).close({ sessionId: input.sessionId, ...(input.port ? { port: input.port } : {}) }) : 0 }
      const service = await portsService()
      if (input.op === "list") return { hub, ...service.list(input.sessionId) }
      if (!input.port) throw new SyncRefusal("invalid", "which port? `/ports open 5173`")
      return { hub, ...(await service.open({ sessionId: input.sessionId, port: input.port, ...(owner ? { owner } : {}) })) }
    },
    upload,
    stage,
    /** A round that starts now, after any one already running (`mendcode sync now`). */
    async fresh() {
      while (round) await round.catch(() => {})
      forceFull = true
      askedNow = true
      await now()
    },
    control,
    follow,
    start() { delay = Math.min(ports.tickMs, 1000); schedule() },
    liveCount: () => live.size,
    /**
     * Called as the daemon stops, and the next daemon cannot open the store until it returns: the links to the hub close first, so a
     * request in flight fails now instead of after its timeout (a round left half done starts over in the next daemon, as after a dropped
     * link). A configuration comparison running now is not waited for: it reads files here and writes only on the hub.
     */
    async stop() {
      stopped = true
      markStopped()
      clearTimeout(timer)
      clearTimeout(kickTimer)
      kickTimer = undefined
      clearTimeout(awayTimer)
      awayTimer = undefined
      abortTail?.()
      for (const link of [openingLink, client, tailClient]) try { link?.close() } catch {}
      client = undefined
      tailClient = undefined
      await round?.catch(() => {})
      await tailing
      await pushChain
      if (devicePorts) (await devicePorts).stop()
    },
    async botDevice() {
      // Only the form asks. A remote name alone is never enough to direct a chat.
      try {
        if (!client && connecting) await connecting
        if (!client) return { remote: hub, connected: false }
        const { deviceId } = await call({ op: "hello", botHome: true }, false)
        if (typeof deviceId === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deviceId)) {
          const key = `bot-device:${deviceId}`
          if (state.meta.get(key) !== hub) state.meta.set(key, hub)
          return { remote: hub, deviceId, connected: true }
        }
      } catch (error) {
        if (client && !(error instanceof TransportError || error instanceof SyncRefusal)) throw error
      }
      return { remote: hub, connected: false }
    },
    status() {
      return {
        remote: hub, connected: status.connected, ...(away() ? { away: true, since: awaySince() } : {}), ...(status.hubHealth ? { health: status.hubHealth } : {}), ...(held.length ? { held: held.length } : {}), ...(tailHealthy ? { live: "pushed" } : {}), ...(feedOk() ? { feed: true } : {}), lastOkAt: status.lastOkAt, ...(status.lastError ? { lastError: status.lastError } : {}),
        ...(config.follow ? { follow: { at: following.at, ok: following.ok, summary: following.summary } } : {}),
        ...(config.look.length ? { look: { groups: config.look, at: lookAt, ...(lookNote ? { note: lookNote } : {}) } } : {}),
        sessions: [...rows.values()].map((row) => ({ sessionId: row.sessionId, title: state.sessionHead(row.sessionId)?.title ?? "", owner: row.state !== "ok" ? "this machine only" : row.role === "owned" ? "this machine" : hub, role: row.role, state: row.state, ...(row.note ? { note: row.note } : {}), ...(row.role === "owned" ? { leaseUntil: row.leaseUntil } : {}) })),
      }
    },
  }
}
export type Device = ReturnType<typeof createDevice>
