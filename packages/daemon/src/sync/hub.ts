import { MAX_SYNC_BLOB_CHUNK_BYTES, SYNC_CHANGES_PAGE, SYNC_MEMORY_PAGE, type SessionEvent, type SessionId, type SyncPeerInput } from "@mendcode/protocol"
import type { Store, SyncLease, SyncState } from "@mendcode/store"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { PORTABLE_SETTINGS } from "../config-bundle/classify"
import { createBlobStaging } from "../sync-blobs"
import { blobRefs, canonical, parseSyncEvents, settledPrefix, startsInsideTurn, syncedMessages, SyncRefusal, withDirectory } from "./ingest"
import { createHubHealth } from "./health"
import { applyMemory, memoryToWire } from "./memories"
import { createProjectIndex, homeCodeRoots } from "./projects"
import type { SyncPorts } from "./index"

/** A long turn's opening pages held for at most this many chats, each within the size a device carries in one go. */
const MAX_HELD_SESSIONS = 4
const MAX_HELD_EVENTS = 20_000
const MAX_HELD_BYTES = 16 * 1024 * 1024
/** How far back a chat's text is read for a port it names: the newest events, in a few pages. */
const MENTION_EVENTS = 800
const MENTION_PAGES = 12
type HeldPart = { holder: string; base: number; events: SessionEvent[]; bytes: number }

/**
 * The hub: the always-on daemon that owns sessions. Devices read its change feed and histories, and write a session only while
 * they hold its lease. A lease has a rising epoch; a device whose lease ran out (it died, or lost the network) is fenced: its
 * later writes are refused, and the hub writes the session again.
 */
export function createHub(ports: SyncPorts, state: SyncState) {
  const leaseMs = ports.leaseMs
  /** Every lease, also released ones (until 0), so an epoch never repeats. */
  const leases = new Map<string, SyncLease>(state.leases.list().map((lease) => [lease.sessionId, lease]))
  const projects = createProjectIndex({ directories: () => ports.store.listSessions({ limit: 500, roots: true, archived: true }).map((session) => session.directory), rules: [], now: ports.now, codeRoots: () => ports.codeRoots?.() ?? homeCodeRoots() })
  const staging = createBlobStaging(ports.store)
  /** This hub's own disks (its data folder and its temp folder): devices are told when one is nearly full, with the feed. */
  const health = createHubHealth({ dataDir: ports.dir, now: ports.now, ...(ports.diskFree ? { free: ports.diskFree } : {}) })
  /** The opening pages of long turns devices are handing over (see `holdPart`). */
  const heldParts = new Map<SessionId, HeldPart>()
  let uploads: ReturnType<typeof import("./uploads").createUploads> | undefined
  let hubCode: ReturnType<typeof import("./hub-code").createHubCode> | undefined
  const live = (lease: SyncLease | undefined) => lease !== undefined && lease.until > ports.now()
  const store: Store = ports.store

  function guard(sessionId: SessionId): string | undefined {
    const lease = leases.get(sessionId)
    if (!live(lease)) return undefined
    return `[SYNC]: this session is being written on ${lease!.holder} (its lease runs until ${new Date(lease!.until).toLocaleTimeString()}); hand it back there with \`mendcode sync release ${sessionId}\`, or wait for the lease to end`
  }
  function saveLease(lease: SyncLease) {
    leases.set(lease.sessionId, lease)
    state.leases.put(lease)
  }
  function root(sessionId: SessionId) {
    const head = state.sessionHead(sessionId)
    if (!head || head.parent_id) throw new SyncRefusal("invalid", "no such root session on the hub")
    return head
  }
  /** Whether a child session may be followed by this token (a boolean for `readable`, for the tail's per-session loop). */
  function childReadable(sessionId: SessionId, runScope: boolean) {
    try { readable(sessionId, runScope); return true } catch { return false }
  }
  /**
   * A session a run token may read: a root chat, or a sub-agent or workflow task below a root chat that no device holds (the
   * device opens it read-only when someone opens it there). A plain sync token reads roots only, as before.
   */
  function readable(sessionId: SessionId, runScope: boolean) {
    const head = state.sessionHead(sessionId)
    if (!head) throw new SyncRefusal("invalid", "no such root session on the hub")
    if (!head.parent_id) return head
    if (!runScope) throw new SyncRefusal("invalid", "no such root session on the hub")
    let id: string = head.parent_id
    for (let depth = 0; depth < 8; depth++) {
      const up = state.sessionHead(id as SessionId)
      if (!up) break
      if (!up.parent_id) {
        if (live(leases.get(id as SessionId))) break
        return head
      }
      id = up.parent_id
    }
    throw new SyncRefusal("invalid", "no such session on the hub")
  }

  async function summary(sessionId: SessionId) {
    const head = state.sessionHead(sessionId)
    if (!head || head.parent_id) return undefined
    const lease = leases.get(sessionId)
    const project = await projects.ref(head.directory)
    return {
      title: head.title, directory: head.directory, ...(project ? { project } : {}), lastSeq: head.last_seq, createdAt: head.created_at, updatedAt: head.updated_at,
      archived: head.archived_at !== null, pinned: head.pinned_at !== null, busy: head.active_turn !== null || ports.busy(sessionId),
      ...(live(lease) ? { lease: { holder: lease!.holder, epoch: lease!.epoch, until: lease!.until } } : {}),
    }
  }

  /**
   * Keeps the first pages of a turn longer than one page until the push that settles it: in memory, for a few chats, within the
   * size a device carries. A part that does not follow the held ones (the hub restarted, or another device wrote) starts over
   * only when it starts right after what the hub stores; otherwise the device is told to hand the chat over again.
   */
  function holdPart(input: { holder: string; sessionId: SessionId; hubLast: number; events: SessionEvent[]; held?: HeldPart }) {
    const { events } = input
    if (!input.held && events[0]!.seq !== input.hubLast + 1) throw new SyncRefusal("conflict", "a part of a long turn went missing on the hub; hand the session over again")
    for (const ref of blobRefs(events).copied) if (!staging.stored(ref.sha256, ref.bytes)) throw new SyncRefusal("invalid", `blob ${ref.sha256.slice(0, 12)} was not uploaded first`)
    const kept = [...input.held?.events ?? [], ...events]
    const bytes = (input.held?.bytes ?? 0) + events.reduce((sum, event) => sum + JSON.stringify(event).length, 0)
    if (kept.length > MAX_HELD_EVENTS || bytes > MAX_HELD_BYTES) {
      heldParts.delete(input.sessionId)
      throw new SyncRefusal("invalid", "one of its turns is too large to copy to the hub")
    }
    heldParts.delete(input.sessionId)
    heldParts.set(input.sessionId, { holder: input.holder, base: input.hubLast, events: kept, bytes })
    if (heldParts.size > MAX_HELD_SESSIONS) heldParts.delete(heldParts.keys().next().value!)
    return { lastSeq: input.hubLast, stored: 0, held: kept.at(-1)!.seq, epoch: leases.get(input.sessionId)?.epoch ?? 0 }
  }

  async function push(holder: string, input: Extract<SyncPeerInput, { op: "push" }>) {
    const exists = store.hasSession(input.sessionId)
    let directory: string
    if (!exists) {
      if (!input.create) throw new SyncRefusal("invalid", "no such session on the hub")
      // A folder this hub got ready for this handover (`mendcode move`) is taken as it is.
      const resolved = hubCode?.prepared(input.create.directory) ? { directory: input.create.directory, mapped: true } : await projects.resolve({ directory: input.create.directory, ...(input.create.project ? { project: input.create.project } : {}) })
      if (!resolved.mapped || !existsSync(resolved.directory)) throw new SyncRefusal("forbidden", `the project ${input.create.project?.id ?? input.create.directory} is not on the hub: clone it there (or add a pathMap rule to sync.json) and hand the session over again`)
      directory = resolved.directory
    } else {
      const head = root(input.sessionId)
      directory = head.directory
      const lease = leases.get(input.sessionId)
      // Every write needs this device's live lease. A resent handoff (its reply was lost, so the device does not know the epoch
      // yet) is matched by holder only; the retry check below still demands the exact events.
      if (!(live(lease) && lease!.holder === holder && (lease!.epoch === input.epoch || input.create))) throw new SyncRefusal("forbidden", "the lease of this session is no longer this device's; take it again")
    }
    const hubLast = exists ? state.sessionHead(input.sessionId)!.last_seq : 0
    if (input.base > hubLast) throw new SyncRefusal("conflict", `the device saw seq ${input.base}, which the hub never had (it ends at ${hubLast})`)
    const incoming = withDirectory(parseSyncEvents(input.sessionId, input.events, Math.min(input.base, hubLast)), () => directory)
    // What the hub already has must be resent exactly (a retry); only the rest is new. A device that did not see the hub's
    // newest events is in conflict: someone else wrote the session.
    if (input.base !== hubLast) {
      const stored = input.base < hubLast ? store.projectSync.sessionHistory(input.sessionId, input.base) : undefined
      const resent = new Map(incoming.map((event) => [event.seq, canonical(event)]))
      if (!stored || stored.hasMore || stored.events.some((event) => resent.get(event.seq) !== canonical(event))) throw new SyncRefusal("conflict", `the hub's copy moved on (seq ${hubLast}, the device saw ${input.base})`)
    }
    const fresh = incoming.filter((event) => event.seq > hubLast)
    if (!fresh.length) return { lastSeq: hubLast, stored: 0, epoch: leases.get(input.sessionId)?.epoch ?? 0 }
    const held = heldParts.get(input.sessionId)
    const follows = held !== undefined && held.holder === holder && held.base === hubLast && fresh[0]!.seq === held.events.at(-1)!.seq + 1
    if (input.part) return holdPart({ holder, sessionId: input.sessionId, hubLast, events: fresh, ...(follows ? { held } : {}) })
    // The last page of a long turn whose first pages the hub no longer holds (it restarted, or let them go) is not a turn: refuse it, so the device sends the turn again.
    if (!follows && startsInsideTurn(fresh)) {
      heldParts.delete(input.sessionId)
      throw new SyncRefusal("conflict", "a part of a long turn went missing on the hub; hand the session over again")
    }
    const events = follows ? [...held!.events, ...fresh] : fresh
    if (settledPrefix(events) !== events.length) throw new SyncRefusal("invalid", "only settled turns can be pushed")
    heldParts.delete(input.sessionId)
    for (const ref of blobRefs(events).copied) if (!staging.stored(ref.sha256, ref.bytes)) throw new SyncRefusal("invalid", `blob ${ref.sha256.slice(0, 12)} was not uploaded first`)
    const lastSeq = Math.max(input.lastSeq, events.at(-1)!.seq)
    const added = store.projectSync.ingest({ sessionId: input.sessionId, events, messages: syncedMessages(events), lastSeq, ...(!exists && input.create ? { create: { directory, title: input.create.title, createdAt: input.create.createdAt } } : {}) })
    // A handed-over session stays this device's (a lease) until its last page is in and it releases it.
    const lease = leases.get(input.sessionId)
    saveLease(exists ? { ...lease!, until: ports.now() + leaseMs } : { sessionId: input.sessionId, holder, epoch: (lease?.epoch ?? 0) + 1, until: ports.now() + leaseMs })
    for (const event of added) ports.publish(event as SessionEvent)
    ports.release(input.sessionId)
    ports.changed(input.sessionId)
    return { lastSeq: state.sessionHead(input.sessionId)!.last_seq, stored: added.length, epoch: leases.get(input.sessionId)!.epoch }
  }

  function lease(holder: string, input: Extract<SyncPeerInput, { op: "lease" }>) {
    const head = root(input.sessionId)
    const current = leases.get(input.sessionId)
    if (input.action === "acquire") {
      if (live(current) && current!.holder !== holder) throw new SyncRefusal("busy", `the session is held by ${current!.holder}`)
      if (live(current)) {
        saveLease({ ...current!, until: ports.now() + leaseMs })
        return { lease: leases.get(input.sessionId), lastSeq: head.last_seq }
      }
      if (head.active_turn !== null || ports.busy(input.sessionId)) throw new SyncRefusal("busy", "a turn is running on the hub; take it when it ends")
      saveLease({ sessionId: input.sessionId, holder, epoch: (current?.epoch ?? 0) + 1, until: ports.now() + leaseMs })
      ports.release(input.sessionId)
      ports.changed(input.sessionId)
      return { lease: leases.get(input.sessionId), lastSeq: head.last_seq }
    }
    const mine = current !== undefined && current.holder === holder && current.epoch === input.epoch
    if (input.action === "renew") {
      if (!mine || !live(current)) throw new SyncRefusal("forbidden", "the lease of this session is no longer this device's; take it again")
      saveLease({ ...current!, until: ports.now() + leaseMs })
      return { lease: leases.get(input.sessionId), lastSeq: head.last_seq }
    }
    if (!mine) throw new SyncRefusal("forbidden", "this device does not hold the lease")
    if (current!.until !== 0) saveLease({ ...current!, until: 0 })
    ports.changed(input.sessionId)
    return { released: true, lastSeq: head.last_seq }
  }

  /**
   * Devices waiting in a `tail` for news of their chats: one per device (a newer wait ends the older), told of the hub's own
   * events by `wake`.
   */
  const tails = new Map<string, { ids: ReadonlySet<string>; push: boolean; wake(): void; end(): void }>()
  ports.observe((event) => {
    if (tails.size) for (const entry of tails.values()) if (entry.ids.has(event.sessionId)) entry.wake()
    if (feeds.size) feedChanged()
  })
  /**
   * Pushed tails that asked for the change feed (`feed` on a `tail`): each tells its device when the change cursors move, so devices
   * do not ask `changes` and `memories` every few seconds. An event or a write through this hub checks soon (coalesced); a change
   * nothing announces (a memory saved on the hub) is found by one cheap check every `FEED_PROBE_MS` while any device listens.
   */
  const feeds = new Set<() => void>()
  const FEED_COALESCE_MS = 25
  const FEED_PROBE_MS = 2_000
  let feedTimer: ReturnType<typeof setTimeout> | undefined
  let feedProbe: ReturnType<typeof setInterval> | undefined
  function feedChanged() {
    if (feedTimer || !feeds.size) return
    feedTimer = setTimeout(() => { feedTimer = undefined; for (const check of [...feeds]) check() }, FEED_COALESCE_MS)
    ;(feedTimer as { unref?(): void }).unref?.()
  }
  let closed = false
  /**
   * Every wait ends and no timer is left, so nothing reads the sync tables after they are dropped. `turnedOff` (not the daemon's own
   * stop) tells the chats that wait for a device's answer that none will come.
   */
  function close(turnedOff = false) {
    closed = true
    if (turnedOff) for (const [requestId, entry] of [...pending]) settle(requestId, undefined, "refused", `sync was turned off on this hub before ${deviceName(entry.holder)} answered; the message may have reached it`)
    for (const entry of [...tails.values()]) entry.end()
    feeds.clear()
    clearTimeout(feedTimer)
    clearInterval(feedProbe)
    feedTimer = undefined
    feedProbe = undefined
    for (const entry of pending.values()) clearTimeout(entry.timer)
    pending.clear()
    hubPorts?.stop()
  }
  function listenFeed(check: () => void) {
    if (closed) return () => {}
    feeds.add(check)
    if (!feedProbe) { feedProbe = setInterval(feedChanged, FEED_PROBE_MS); (feedProbe as { unref?(): void }).unref?.() }
    return () => { feeds.delete(check); if (!feeds.size) { clearInterval(feedProbe); feedProbe = undefined } }
  }

  /**
   * Sessions of the connected devices (`roster`, by the device's token name) and the messages hub sessions write to them. Memory only: a
   * device sends its list again after any reconnect, and a message has no answer once its device is away for `PENDING_MS`.
   */
  const roster = new Map<string, Array<Extract<SyncPeerInput, { op: "roster" }>["sessions"][number]>>()
  /** When each device's pushed wait last ended or its list last arrived: a device between two waits still counts as connected for this long. */
  const seen = new Map<string, number>()
  /** The hub's chats a connected device has open on a screen (`attend`, by the device's token name). Memory only, sent again after any reconnect. */
  const attending = new Map<string, ReadonlySet<string>>()
  const inbox = new Map<string, Array<{ requestId: string; from: string; title: string; permission: string; to: string; text: string; mode?: "queue" | "steer" }>>()
  const pending = new Map<string, { holder: string; from: SessionId; to: string; title: string; timer: ReturnType<typeof setTimeout> }>()
  const PENDING_MS = 10 * 60_000
  const CONNECTED_GRACE_MS = 10_000
  const INBOX_MAX = 20
  /** A token is named `<device>-sync` (or `-run`); the device's name is what lists print. */
  const deviceName = (holder: string) => holder.replace(/-(sync|run)$/, "")
  const connected = (holder: string) => tails.get(holder)?.push === true || ports.now() - (seen.get(holder) ?? 0) < CONNECTED_GRACE_MS
  /** Ends a message's wait: the device answered (its holder must match), or the time ran out. */
  function settle(requestId: string, holder: string | undefined, ended: "completed" | "failed" | "cancelled" | "interrupted" | "refused", answer: string) {
    const entry = pending.get(requestId)
    if (!entry || (holder !== undefined && entry.holder !== holder)) return false
    clearTimeout(entry.timer)
    pending.delete(requestId)
    ports.remoteReply?.({ from: entry.from, session: entry.to, title: entry.title, device: deviceName(entry.holder), answer, ended })
    return true
  }
  const remote = {
    /** The root sessions of the devices connected now, each with its device's name. */
    sessions() {
      const out: Array<{ sessionId: string; title: string; state: string; updatedAt: number; device: string; folder: string; permission: string }> = []
      for (const [holder, rows] of roster) if (connected(holder)) for (const row of rows) out.push({ ...row, device: deviceName(holder) })
      return out
    },
    /** Queues a message for a device's session; the device gets it on the connection it already holds open. */
    send(message: { from: SessionId; title: string; permission: string; to: string; text: string; mode?: "queue" | "steer" | undefined }): { ok: true } | { ok: false; message: string } {
      const holder = [...roster].find(([, rows]) => rows.some((row) => row.sessionId === message.to))?.[0]
      if (!holder) return { ok: false, message: `no session ${message.to} on a connected device; use threads list` }
      if (!connected(holder)) return { ok: false, message: `${deviceName(holder)} is not connected to this hub now; try again when it is back` }
      const queue = inbox.get(holder) ?? []
      if (queue.length >= INBOX_MAX) return { ok: false, message: `${deviceName(holder)} has not taken its earlier messages yet; try again in a moment` }
      const requestId = randomUUID()
      queue.push({ requestId, from: message.from, title: message.title, permission: message.permission, to: message.to, text: message.text, ...(message.mode ? { mode: message.mode } : {}) })
      inbox.set(holder, queue)
      const timer = setTimeout(() => settle(requestId, undefined, "refused", `${deviceName(holder)} did not answer within ${PENDING_MS / 60_000} minutes`), PENDING_MS)
      ;(timer as { unref?(): void }).unref?.()
      pending.set(requestId, { holder, from: message.from, to: message.to, title: roster.get(holder)!.find((row) => row.sessionId === message.to)!.title, timer })
      const entry = tails.get(holder)
      if (entry?.push) entry.wake()
      return { ok: true }
    },
    waiting(from: SessionId) { let count = 0; for (const entry of pending.values()) if (entry.from === from) count++; return count },
    pending(to: string) { for (const entry of pending.values()) if (entry.to === to) return true; return false },
  }
  /** What gathers after a first event before the answer leaves, so one answer carries a few events instead of each alone. */
  const TAIL_COALESCE_MS = 15
  /** The most event bytes one polled answer carries across sessions: the wire frame holds 256 KiB, and one page may already be `SYNC_PAGE_BYTES`. */
  const TAIL_REPLY_BYTES = 200_000
  /**
   * A pushed tail sends what a burst of events stored within `PUSH_COALESCE_MS` in one frame, and during a steady stream at most one
   * frame per `PUSH_GAP_MS` (what arrives meanwhile goes in the next): the first event after a pause leaves at once.
   */
  const PUSH_COALESCE_MS = 4
  const PUSH_GAP_MS = 80

  async function tail(holder: string, input: Extract<SyncPeerInput, { op: "tail" }>, runScope: boolean, gone?: AbortSignal, frame?: (body: Record<string, unknown>) => void) {
    const cursors = new Map(input.sessions.map((item) => [item.sessionId, item.after]))
    /** `oneReply`: the pages share one answer frame, so a page that would take it past the frame's room waits for the next ask (a pushed tail sends a frame per page). */
    const collect = (oneReply = true) => {
      const out: Array<{ sessionId: SessionId; from: number; events: SessionEvent[]; hasMore: boolean; lastSeq: number }> = []
      if (closed) return out
      let bytes = 0
      for (const [sessionId, after] of cursors) {
        const head = state.sessionHead(sessionId)
        if (!head || head.last_seq <= after) continue
        if (head.parent_id && !childReadable(sessionId, runScope)) continue
        const page = store.projectSync.sessionHistory(sessionId, after)!
        if (!page.events.length) continue
        if (oneReply) {
          const size = Buffer.byteLength(JSON.stringify(page.events))
          if (out.length && bytes + size > TAIL_REPLY_BYTES) continue
          bytes += size
        }
        out.push({ sessionId, from: after, events: page.events, hasMore: page.hasMore, lastSeq: page.lastSeq })
      }
      return out
    }
    const wait = (onWake: (finish: (value: boolean) => void) => void) => new Promise<boolean>((resolve) => {
      let done = false
      const finish = (value: boolean) => { if (done) return; done = true; clearTimeout(timer); if (tails.get(holder) === entry) { tails.delete(holder); seen.set(holder, ports.now()) } resolve(value) }
      const entry = { ids: new Set<string>(cursors.keys()), push: input.push === true && frame !== undefined, wake: () => onWake(finish), end: () => finish(false) }
      const timer = setTimeout(() => finish(false), input.waitMs)
      gone?.addEventListener("abort", () => finish(false), { once: true })
      tails.get(holder)?.end()
      tails.set(holder, entry)
    })
    if (input.push && frame) {
      // Pushed: every batch of new events goes to the device as a frame of its own on this connection as soon as it is stored, until
      // the wait ends (its time, the device gone, or a newer wait). `from` is where the batch starts, so the device sees a gap.
      const flush = () => {
        // Messages a hub session wrote to this device's sessions go out on the same connection, before the events.
        for (const message of inbox.get(holder)?.splice(0) ?? []) if (pending.has(message.requestId)) frame({ type: "sync.inbox", ...message })
        for (let pages = collect(false); pages.length; pages = pages.some((page) => page.hasMore) ? collect(false) : []) {
          for (const page of pages) {
            cursors.set(page.sessionId, page.events.at(-1)!.seq)
            frame({ type: "sync.tail", ...page })
          }
        }
      }
      flush()
      // The newest change cursors go out at once (a device learns the hub has the feed from this first frame) and whenever either moves.
      let sentFeed = ""
      const sendFeed = () => {
        const session = state.latestChange("session")
        const memory = state.latestChange("memory")
        const disks = health.note()
        const key = `${session}:${memory}:${disks}`
        if (key === sentFeed) return
        sentFeed = key
        frame({ type: "sync.feed", session, memory, ...(disks ? { health: disks } : {}) })
      }
      const unlisten = input.feed ? listenFeed(sendFeed) : undefined
      if (input.feed) sendFeed()
      let flushTimer: ReturnType<typeof setTimeout> | undefined
      let sentAt = 0
      try {
        await wait(() => { flushTimer ??= setTimeout(() => { flushTimer = undefined; sentAt = ports.now(); flush() }, Math.max(PUSH_COALESCE_MS, sentAt + PUSH_GAP_MS - ports.now())) })
      } finally { unlisten?.() }
      clearTimeout(flushTimer)
      flush()
      return { sessions: [], pushed: true }
    }
    let sessions = collect()
    if (!sessions.length && input.waitMs > 0) {
      const woken = await wait((finish) => finish(true))
      if (woken) await new Promise((resolve) => setTimeout(resolve, TAIL_COALESCE_MS))
      sessions = collect()
    }
    return { sessions: sessions.map(({ from: _from, ...page }) => page) }
  }

  /** Whether the chat's own text names `port` in a loopback address (what an agent says when it starts a dev server): the newest events are read, bounded. */
  async function chatNamesPort(sessionId: SessionId, port: number): Promise<boolean> {
    const { loopbackMentions } = await import("@mendcode/protocol/loopback")
    let after = Math.max(0, (state.sessionHead(sessionId)?.last_seq ?? 0) - MENTION_EVENTS)
    for (let pages = 0; pages < MENTION_PAGES; pages++) {
      const page = store.projectSync.sessionHistory(sessionId, after)
      if (!page || !page.events.length) return false
      if (page.events.some((event) => loopbackMentions(JSON.stringify(event), port))) return true
      if (!page.hasMore) return false
      after = page.events.at(-1)!.seq
    }
    return false
  }
  /** Port forwarding (docs/sync.md, "Ports of a hub chat"): the hub's streams to its own loopback, for a run token's connection only; loaded by the first use. */
  let hubPorts: ReturnType<typeof import("./hub-ports").createHubPorts> | undefined
  async function portOp(holder: string, input: Extract<SyncPeerInput, { op: "port-open" | "port-write" | "port-read" | "port-end" | "port-close" }>, runScope: boolean, gone: AbortSignal | undefined): Promise<Record<string, unknown>> {
    if (!runScope) throw new SyncRefusal("forbidden", "forwarding a port needs a token made with `remote token create --sync --run`")
    if (input.op === "port-open") {
      // Only a chat a device may follow (a root chat no device holds), and only a port its own text names.
      const head = state.sessionHead(input.sessionId)
      if (!head || head.parent_id || live(leases.get(input.sessionId))) throw new SyncRefusal("invalid", "no such chat on this machine")
      if (ports.refusePort?.(input.port)) throw new SyncRefusal("forbidden", "that port belongs to this machine's own MendCode and is never forwarded")
      if (!(await chatNamesPort(input.sessionId, input.port))) throw new SyncRefusal("forbidden", `the chat names no address on port ${input.port} of this machine's loopback, so it is not forwarded`)
    }
    const { createHubPorts } = await import("./hub-ports")
    hubPorts ??= createHubPorts({ now: ports.now })
    switch (input.op) {
      case "port-open": return hubPorts.open(holder, input)
      case "port-write": return hubPorts.write(holder, input)
      case "port-read": return hubPorts.read(holder, input, gone)
      case "port-end": return hubPorts.end(holder, input)
      case "port-close": return hubPorts.close(holder, input)
    }
  }
  /** `frame` sends a frame of its own to the asking device's connection (a pushed `tail`). */
  async function handle(holder: string, input: SyncPeerInput, gone?: AbortSignal, frame?: (body: Record<string, unknown>) => void, runScope = false): Promise<Record<string, unknown>> {
    try { return await dispatch(holder, input, gone, frame, runScope) } finally {
      // What a device wrote may be news for the other devices' feeds (a push is not an event of this hub's own sessions).
      if (feeds.size && (input.op === "push" || input.op === "meta" || input.op === "memories-put" || input.op === "lease")) feedChanged()
    }
  }
  async function dispatch(holder: string, input: SyncPeerInput, gone: AbortSignal | undefined, frame: ((body: Record<string, unknown>) => void) | undefined, runScope: boolean): Promise<Record<string, unknown>> {
    switch (input.op) {
      case "hello": return { hub: true, leaseMs, now: ports.now() }
      case "changes": {
        const changes = state.changes("session", input.after, SYNC_CHANGES_PAGE)
        const out = []
        for (const change of changes) {
          const found = change.deleted ? undefined : await summary(change.id as SessionId)
          out.push(found ? { sessionId: change.id, cseq: change.cseq, ...found } : { sessionId: change.id, cseq: change.cseq, deleted: true })
        }
        return { changes: out, cursor: changes.at(-1)?.cseq ?? input.after, hasMore: changes.length === SYNC_CHANGES_PAGE }
      }
      case "history": {
        readable(input.sessionId, runScope)
        const page = store.projectSync.sessionHistory(input.sessionId, input.after)!
        return { events: page.events, hasMore: page.hasMore, lastSeq: page.lastSeq }
      }
      case "tail": return tail(holder, input, runScope, gone, frame)
      case "push": return push(holder, input)
      case "lease": return lease(holder, input)
      case "meta": {
        root(input.sessionId)
        if (input.title !== undefined) store.renameSession(input.sessionId, input.title)
        if (input.archived !== undefined) store.setSessionArchived(input.sessionId, input.archived)
        if (input.pinned !== undefined) store.setSessionPinned(input.sessionId, input.pinned)
        ports.changed(input.sessionId)
        return { ok: true }
      }
      case "blob-put": return staging.put(input.input)
      case "code": {
        hubCode ??= (await import("./hub-code")).createHubCode({
          find: async (id) => (await projects.resolve({ directory: "", project: { id, rel: "" } })).directory || undefined,
          codeRoots: () => ports.codeRoots?.() ?? homeCodeRoots(),
        })
        const job = hubCode.start(input.snapshot)
        if (job.state === "failed") throw new SyncRefusal("invalid", job.reason)
        return job
      }
      case "notice": {
        root(input.sessionId)
        if (!ports.notice) throw new SyncRefusal("invalid", "this hub takes no notices")
        return { queueId: await ports.notice(input.sessionId, input.text, input.delivery) ?? null }
      }
      case "file-put": {
        root(input.sessionId)
        return (uploads ??= (await import("./uploads")).createUploads(ports.dir)).put(holder, input)
      }
      case "blob-read": {
        const info = state.blobInfo(input.input.sha256)
        if (!info || !existsSync(store.blobPath(input.input.sha256))) throw new SyncRefusal("invalid", "no such blob on the hub")
        const offset = input.input.offset
        if (offset > info.bytes) throw new SyncRefusal("invalid", "offset is past the end of the blob")
        const length = Math.min(MAX_SYNC_BLOB_CHUNK_BYTES, info.bytes - offset)
        const data = store.readBlob(input.input.sha256).subarray(offset, offset + length)
        return { sha256: input.input.sha256, mime: info.mime, bytes: info.bytes, offset, data: data.toString("base64"), done: offset + length >= info.bytes }
      }
      case "memories": {
        const changes = state.changes("memory", input.after, SYNC_MEMORY_PAGE)
        const rows = []
        for (const change of changes) { const row = await memoryToWire(state, change, projects); if (row) rows.push(row) }
        return { rows, cursor: changes.at(-1)?.cseq ?? input.after, hasMore: changes.length === SYNC_MEMORY_PAGE }
      }
      case "memories-put": {
        let applied = 0
        for (const row of input.rows) if (await applyMemory(state, row, projects, false)) applied++
        return { applied }
      }
      case "settings": {
        const settings = store.settings.get() as Record<string, unknown>
        return { values: Object.fromEntries(Object.entries(settings).filter(([key]) => PORTABLE_SETTINGS.has(key))) }
      }
      case "settings-put": {
        const refused = Object.keys(input.patch).filter((key) => !PORTABLE_SETTINGS.has(key))
        if (refused.length) throw new SyncRefusal("forbidden", `only preference settings sync; refused: ${refused.slice(0, 5).join(", ")}`)
        await ports.applySettings(input.patch)
        return { ok: true }
      }
      case "roster": {
        seen.set(holder, ports.now())
        // A session the hub holds too (one handed over) is listed by the hub itself.
        const mine = input.sessions.filter((session) => !state.sessionHead(session.sessionId))
        if (mine.length) roster.set(holder, mine)
        else roster.delete(holder)
        return { listed: mine.length }
      }
      case "attend": {
        seen.set(holder, ports.now())
        // Only a device that may answer the chat's approvals (a run token) counts as someone watching it.
        if (runScope && input.sessions.length) attending.set(holder, new Set(input.sessions))
        else attending.delete(holder)
        return { attending: attending.get(holder)?.size ?? 0 }
      }
      case "inbox-reply": return { settled: settle(input.requestId, holder, input.ended, input.answer) }
      case "port-open": case "port-write": case "port-read": case "port-end": case "port-close": return portOp(holder, input, runScope, gone)
      case "look": {
        const { readLook, pickLook, lookKeys } = await import("./look")
        const profile = readLook(ports.dir)
        return { values: pickLook(profile.values, lookKeys(input.groups)), at: profile.at }
      }
      case "look-put": {
        const { applyLook, lookKeys, LOOK_GROUPS } = await import("./look")
        const { applied, skipped } = applyLook(ports.dir, input.patch, lookKeys(LOOK_GROUPS))
        return { applied: applied.length, skipped }
      }
    }
  }
  /** Whether a device that is connected now has the chat open: it answers the chat's approvals, so the chat is not unattended. */
  const attended = (sessionId: SessionId) => { for (const [holder, ids] of attending) if (ids.has(sessionId) && connected(holder)) return true; return false }
  return { guard, handle, remote, attended, close, leases: () => [...leases.values()].filter(live), health: () => health.note() }
}
export type Hub = ReturnType<typeof createHub>
