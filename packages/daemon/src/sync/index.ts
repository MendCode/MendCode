import type { Command, SessionEvent, SessionId, SyncControlInput, SyncPeerInput } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { createSyncState } from "@mendcode/store/sync-state"
import { markHub, readSyncConfig, unmarkHub } from "./config"
import { createDevice, type Device } from "./device"
import { createHub, type Hub } from "./hub"
import { SyncRefusal } from "./ingest"

/** What session sync needs from the daemon. */
export type SyncPorts = {
  dir: string
  store: Store
  now(): number
  /** Folders whose direct subfolders may be clones of a project no chat used yet (default: the usual code folders of home). */
  codeRoots?(): string[]
  /** A turn, queued work, an approval or a side chat is live for the session. */
  busy(sessionId: SessionId): boolean
  publish(event: SessionEvent): void
  /** Whether a terminal holds the session open now (a subscriber): a copy of a hub chat is followed live while it is. */
  watched?(sessionId: SessionId): boolean
  /** Calls `listener` for every event this daemon appends to a session of its own (the hub's live chats). */
  observe(listener: (event: SessionEvent) => void): void
  /** Calls `listener` when a session's listing changed (a rename, archive, pin or busy state): what a device sends to its hub or lists in its roster follows it. */
  onActivity?(listener: (sessionId: SessionId) => void): void
  changed(sessionId: SessionId): void
  /** Tells this machine's own terminals that a hub workflow run changed (`workflow.changed`, not stored). */
  workflowChanged(event: { workflow: import("@mendcode/protocol").WorkflowSummary; deleted?: boolean }): void
  /** Tells this machine's own terminals a sub-agent or the background work of a hub chat changed (`task.changed`, `session.background.changed`; not stored). */
  relay(event: { type: "task.changed"; sessionId: SessionId; parentId: SessionId } | { type: "session.background.changed"; sessionId: SessionId }): void
  /** Drops the session's in-memory state after its history changed underneath it. */
  release(sessionId: SessionId): void
  /** False when a turn runs here or the session is shared, and it was kept. */
  deleteSession(sessionId: SessionId): boolean
  applySettings(patch: Record<string, unknown>): Promise<void>
  /** Brings the hub level with this machine's portable configuration (docs/sync.md); only when `follow` is on. */
  parity(input: { remote: string }): Promise<{ summary: string }>
  /** A session's permission mode, listed to the hub so a message to it never comes from a session with less authority. */
  permissionOf?(sessionId: SessionId): string | undefined
  /**
   * Device: a message from a session of the hub for one of this machine's sessions. It is queued like a local peer message; `reply`
   * gets the answer when the turn that read it ends. Absent: this machine neither lists its sessions to the hub nor takes its messages.
   */
  inbound?(message: { from: string; title: string; permission: string; machine: string; to: SessionId; text: string; mode?: "queue" | "steer" | undefined }, reply: (reply: { answer: string; ended: "completed" | "failed" | "cancelled" | "interrupted" | "refused"; title: string }) => void): Promise<{ ok: true } | { ok: false; message: string }>
  /** Hub: a notice a device sends to a chat this hub owns, queued as a notice (never as the user's prompt); answers its queue id. */
  notice?(sessionId: SessionId, text: string, delivery: "queue" | "steer" | undefined): Promise<import("@mendcode/protocol").QueueId | undefined>
  /** Hub: a device's session answered a message `from` wrote to it, or could not take it; the answer goes to `from` as a notice. */
  remoteReply?(reply: { from: SessionId; session: string; title: string; device: string; answer: string; ended: "completed" | "failed" | "cancelled" | "interrupted" | "refused" }): void
  /** Hub: whether a port must never be forwarded (this daemon's own listeners). */
  refusePort?(port: number): boolean
  /** How often a following device compares with its hub. */
  followMs: number
  log(message: string): void
  tickMs: number
  /** How long the hub must stay out of reach before its chats are marked away (15 s when absent). */
  awayMs?: number
  /** Hub: the free and total bytes of a folder (the real disk when absent); a test says a disk is full with it. */
  diskFree?(folder: string): { freeBytes: number; totalBytes: number } | undefined
  /** How many hub requests one background round may make (64 when absent). */
  roundRequests?: number
  leaseMs: number
  idleReleaseMs: number
  /** Awaited before each page of a copied chat is stored: lets keys and frames run first, and waits while the user types (solo mode). */
  pause?(): Promise<void>
  /** Names a sync round to the loop watch while it runs; the returned function ends it. */
  watch?(label: string): () => void
}

/**
 * Session sync, loaded only when `sync.json` (a device) or `sync-hub.json` (a hub) exists, or the first time a device syncs
 * with this daemon. A daemon is a hub or a device, never both: a device does not serve another one.
 */
export function createSync(ports: SyncPorts) {
  let hub: Hub | undefined
  let device: Device | undefined
  let state: ReturnType<typeof createSyncState> | undefined
  const guard = (sessionId: SessionId, type: string) => device?.guard(sessionId, type) ?? hub?.guard(sessionId)
  const hubOf = (sessionId: string) => device?.hubOf(sessionId)
  const open = () => state ??= ports.store.openSyncState(createSyncState, guard)

  function startDevice() {
    const config = readSyncConfig(ports.dir)
    if (!config) return
    const opened = open()
    opened.seedMemories()
    device = createDevice(ports, opened, config)
    device.start()
  }
  function startHub() {
    if (hub) return hub
    const opened = open()
    opened.enableHub()
    opened.seedMemories()
    markHub(ports.dir)
    return hub = createHub(ports, opened)
  }

  return {
    /** Why this machine may not write the session now (it is another machine's), or undefined. */
    guard,
    hubOf,
    /** A terminal opened the chat: a copy of a hub chat is brought up to date at once and followed while it stays open. */
    focus(sessionId: SessionId) { device?.focus(sessionId) },
    /** A local client's command that runs on the hub (a chat in the hub's folder, a prompt, cancel or approval of its chats), or undefined. */
    /** Why a command of a chat the hub owns is not run from here, or undefined. */
    refusal(command: Command) { return device?.refusal(command) },
    route(command: Command) { return device?.routes(command) ? (device.forward as (command: Command) => ReturnType<Device["forward"]>) : undefined },
    /** A notice for a chat the hub owns, queued on the hub as a notice; undefined when this machine is no device. */
    notice(sessionId: SessionId, text: string, delivery?: "queue" | "steer") { return device ? device.notice(sessionId, text, delivery) : undefined },
    /** The runs of the hub's chats: added to this machine's `workflow.list`, and read or controlled on the hub (docs/sync.md). */
    workflows: {
      merge: (command: { directory?: string | undefined }, local: Parameters<Device["workflows"]["merge"]>[1]) => device ? device.workflows.merge(command, local) : Promise.resolve(local),
      forward: (command: Parameters<Device["workflows"]["forward"]>[0]) => device ? device.workflows.forward(command) : Promise.resolve(undefined),
    },
    /** A sub-agent or workflow task of a hub chat, asked for here and not yet known: copied read-only from the hub, true when it is now here. */
    openChild: (sessionId: SessionId) => device ? device.openChild(sessionId) : Promise.resolve(false),
    /** Whether the chat is one the hub runs (this machine holds a copy). */
    isHubChat: (sessionId: string) => hubOf(sessionId) !== undefined,
    /** Copies a file for a prompt of a hub chat into the chat's uploads folder on the hub; answers its path there. */
    upload(sessionId: SessionId, file: string) {
      if (!device) throw new SyncRefusal("invalid", "sync is off on this machine (`mendcode sync enable REMOTE`)")
      return device.upload(sessionId, file)
    },
    /** Starts copying an attachment of a hub chat's prompt to the hub while it is still being written; false when there is nothing to copy there. */
    stage(sessionId: SessionId, ref: { sha256: string; bytes: number; mime: string }) {
      return device ? device.stage(sessionId, ref) : Promise.resolve(false)
    },
    /** Sessions of the devices connected to this hub and the way to message them (threads); empty on a machine that is not a hub. */
    remote: {
      sessions: () => hub?.remote.sessions() ?? [],
      send: (message: Parameters<Hub["remote"]["send"]>[0]) => hub ? hub.remote.send(message) : { ok: false as const, message: "this machine is not a hub" },
      waiting: (from: SessionId) => hub?.remote.waiting(from) ?? 0,
      pending: (to: string) => hub?.remote.pending(to) ?? false,
    },
    /** Hub: whether a connected device has the chat open (its approvals are answered there, so nobody-attached timeouts do not apply). */
    attended: (sessionId: SessionId) => hub?.attended(sessionId) ?? false,
    /** At daemon start: the role the data dir says, if any. */
    boot(asHub: boolean) {
      startDevice()
      if (!device && asHub) startHub()
    },
    /** `push` sends a frame to the asking device's connection (a pushed `tail`). */
    async peer(holder: string, input: SyncPeerInput, gone?: AbortSignal, push?: (body: Record<string, unknown>) => void, runScope = false) {
      if (device) throw new SyncRefusal("forbidden", "this machine syncs with another hub; it does not serve as one")
      return startHub().handle(holder, input, gone, push, runScope)
    },
    /** `owner`: the asking client's connection; a port it opened is forwarded only while it lasts. */
    async control(input: SyncControlInput, owner?: AbortSignal): Promise<Record<string, unknown>> {
      switch (input.action) {
        case "ports":
          if (!device) throw new SyncRefusal("invalid", "sync is off on this machine (`mendcode sync enable REMOTE`)")
          return device.portControl(input, owner)
        case "status":
          if (input.botHome) {
            const saved = typeof input.botHome === "string" ? state?.meta.get(`bot-device:${input.botHome}`) : undefined
            return { ...(saved ? { saved } : {}), ...(device ? await device.botDevice() : {}) }
          }
          return device ? { mode: "device", ...device.status() } : hub ? { mode: "hub", leases: hub.leases().map((lease) => ({ sessionId: lease.sessionId, holder: lease.holder, until: lease.until })), ...(hub.health() ? { health: hub.health() } : {}) } : { mode: "off" }
        case "reload": {
          await device?.stop()
          device = undefined
          if (!readSyncConfig(ports.dir)) {
            if (!hub) { ports.store.closeSyncState(); state = undefined }
            return { mode: hub ? "hub" : "off" }
          }
          if (hub) throw new SyncRefusal("forbidden", "this machine serves as a hub; turn that off first (`mendcode sync hub-off`)")
          startDevice()
          return { mode: "device" }
        }
        case "now":
          if (!device && !hub) startDevice()
          if (!device) throw new SyncRefusal("invalid", "sync is off on this machine (`mendcode sync enable REMOTE`)")
          await device.fresh()
          await device.follow(true)
          return { mode: "device", ...device.status() }
        case "hub-off": {
          if (hub && hub.leases().length) throw new SyncRefusal("busy", "a device still holds a session's lease; release it there first")
          hub?.close(true)
          hub = undefined
          unmarkHub(ports.dir)
          if (!device) {
            open().dropAll()
            ports.store.closeSyncState()
            state = undefined
          }
          return { mode: device ? "device" : "off" }
        }
        case "take": case "release": case "handoff": case "repair":
          if (!device) throw new SyncRefusal("invalid", "sync is off on this machine (`mendcode sync enable REMOTE`)")
          return device.control(input.action, input.sessionId, input.code)
      }
    },
    async stop() { await device?.stop(); hub?.close() },
  }
}
export type Sync = ReturnType<typeof createSync>
