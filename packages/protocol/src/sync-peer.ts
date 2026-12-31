import { z } from "zod"
import { SessionId } from "./ids"
import { lazySchema } from "./lazy"
import { MAX_SYNC_BLOB_CHUNK_BYTES, MAX_SYNC_UPLOAD_FILE_BYTES, SyncBlobPutInput, SyncBlobReadInput } from "./project-rest"

/**
 * Daemon-to-daemon session sync (docs/sync.md). The hub (an always-on daemon) owns its sessions; a device daemon mirrors them
 * and may take one over with a lease. A `sync`-scoped token may send only `hello` and `sync.peer`.
 */

/** Events in one history page or one push, and the bytes of one page (well inside a 256 KiB frame). */
export const SYNC_PAGE_EVENTS = 2000
export const SYNC_PAGE_BYTES = 160_000
/** Sessions one `tail` may follow, and the longest it waits for news. */
export const SYNC_TAIL_SESSIONS = 16
export const SYNC_TAIL_MAX_WAIT_MS = 25_000
/** Sessions a device lists to its hub (`roster`), newest first. */
export const SYNC_ROSTER_SESSIONS = 50
/** Longest notice a device sends to a hub chat (a session's message or the answer to one, both already bounded by `threads`). */
export const SYNC_NOTICE_CHARS = 64_000
/** Bytes of one forwarded-port chunk, and how many unsent bytes one stream may hold on either side before it is cut. */
export const SYNC_PORT_CHUNK_BYTES = 48 * 1024
export const SYNC_PORT_QUEUE_BYTES = 8 * 1024 * 1024
/** Session changes listed per `changes` page. */
export const SYNC_CHANGES_PAGE = 200
/** Memory rows per `memories` page and per `memories-put`. */
export const SYNC_MEMORY_PAGE = 200

const seq = z.number().int().nonnegative()
const text = (max: number) => z.string().max(max)
/** A project as both machines can name it: the normalized git remote and the path inside the repository. */
export const SyncProjectRef = lazySchema(() => z.strictObject({ id: text(500).min(1), rel: text(4096) }))
export type SyncProjectRef = z.infer<typeof SyncProjectRef>
/** A project's work pushed to its own `mend/wip-*` branch (`mendcode move`): the git URL to clone it from, the branch and its commit. */
export const SyncCodeSnapshot = lazySchema(() => z.strictObject({
  url: z.string().min(1).max(2048).regex(/^[A-Za-z0-9@:/._~+-]+$/),
  project: SyncProjectRef,
  branch: z.string().regex(/^mend\/wip-[A-Za-z0-9._-]{1,150}$/),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
}))
export type SyncCodeSnapshot = z.infer<typeof SyncCodeSnapshot>

export const SyncMemoryRow = lazySchema(() => z.strictObject({
  id: text(100).min(1),
  deleted: z.boolean().optional(),
  updatedAt: seq,
  scope: z.enum(["user", "project"]).optional(),
  directory: text(4096).optional(),
  project: SyncProjectRef.optional(),
  text: text(20_000).optional(),
  category: text(200).optional(),
  status: text(40).optional(),
  source: text(40).optional(),
  createdAt: seq.optional(),
  kind: text(40).optional(),
  targetId: text(100).optional(),
  reason: text(2000).optional(),
  profile: text(200).optional(),
  pinned: z.boolean().optional(),
  details: text(20_000).optional(),
}))
export type SyncMemoryRow = z.infer<typeof SyncMemoryRow>

export const SyncPeerInput = lazySchema(() => z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("hello"), botHome: z.literal(true).optional() }),
  /** Root sessions that changed after the hub's change cursor `after`. */
  z.strictObject({ op: z.literal("changes"), after: seq }),
  /** One session's stored events after native seq `after`. */
  z.strictObject({ op: z.literal("history"), sessionId: SessionId, after: seq }),
  /**
   * Long poll for live chats: answers as soon as any listed session has events after its `after` (or empty after `waitMs`), so a
   * device follows a chat running on the hub at the hub's own pace. Each session's events come as in `history`. `push`: the hub
   * instead sends each batch of new events as it is stored, as a `sync.tail` frame on the same connection (`sessionId`, `from`,
   * `events`, `hasMore`, `lastSeq`), until `waitMs` ends or a newer wait replaces this one, then answers `{ sessions: [], pushed: true }`.
   * A hub built before `push` refuses the field; the device asks again without it.
   * `feed` (with `push`): the change cursors this device has reached (`changes`, `memories`); the hub sends a `sync.feed` frame (`session`,
   * `memory`: its newest cursors) at once and again whenever either moves, so the device asks `changes` or `memories` only after a frame
   * says there is news, and its own rounds become a slow check. A hub built before `feed` refuses the field; the device asks again without it.
   */
  z.strictObject({ op: z.literal("tail"), sessions: z.array(z.strictObject({ sessionId: SessionId, after: seq })).max(SYNC_TAIL_SESSIONS), waitMs: z.number().int().min(0).max(SYNC_TAIL_MAX_WAIT_MS), push: z.literal(true).optional(), feed: z.strictObject({ session: seq, memory: seq }).optional() }),
  /**
   * New settled events of a session this device holds the lease of (`epoch`), or of a new session it hands to the hub
   * (`create`). `base` is the hub's last seq as the device last saw it; anything else is a conflict. `part`: the events open a turn
   * longer than one page; the hub holds them (bounded, in memory) and stores them with the push that settles the turn. The first
   * part starts right after `base`; each next one right after the previous. A hub built before `part` refuses the field.
   */
  z.strictObject({
    op: z.literal("push"), sessionId: SessionId, base: seq, epoch: seq, lastSeq: seq,
    create: z.strictObject({ title: text(500), createdAt: seq, directory: text(4096).min(1), project: SyncProjectRef.optional() }).optional(),
    events: z.array(z.record(z.string(), z.unknown())).min(1).max(SYNC_PAGE_EVENTS),
    part: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal("lease"), action: z.enum(["acquire", "renew", "release"]), sessionId: SessionId, epoch: seq.optional() }),
  z.strictObject({ op: z.literal("meta"), sessionId: SessionId, title: text(500).optional(), archived: z.boolean().optional(), pinned: z.boolean().optional() }),
  z.strictObject({ op: z.literal("blob-put"), input: SyncBlobPutInput }),
  z.strictObject({ op: z.literal("blob-read"), input: SyncBlobReadInput }),
  /**
   * One chunk (base64, at most 128 KiB raw) of a file a device copies into the uploads folder of a chat the hub owns, in order from
   * offset 0; the last chunk stores it. Needs a run or full token. Answers `{ received, stored, path? }` (`path` on the hub, once stored).
   */
  z.strictObject({ op: z.literal("file-put"), sessionId: SessionId, name: text(255).min(1), size: z.number().int().positive().max(MAX_SYNC_UPLOAD_FILE_BYTES), offset: seq, data: text(Math.ceil(MAX_SYNC_BLOB_CHUNK_BYTES / 3) * 4).min(1) }),
  z.strictObject({ op: z.literal("memories"), after: seq }),
  z.strictObject({ op: z.literal("memories-put"), rows: z.array(SyncMemoryRow).min(1).max(SYNC_MEMORY_PAGE) }),
  z.strictObject({ op: z.literal("settings") }),
  z.strictObject({ op: z.literal("settings-put"), patch: z.record(z.string(), z.unknown()) }),
  /** The hub's look: the values of the terminal profile keys of the groups the device asks for (`groups`), and when its profile file was written. */
  z.strictObject({ op: z.literal("look"), groups: z.array(z.enum(["theme", "pet", "names", "layout"])).min(1).max(4) }),
  /** Look values a device sends (`null` removes a key); the hub writes only keys of look groups, each checked by the profile's own validation. */
  z.strictObject({ op: z.literal("look-put"), patch: z.record(z.string(), z.unknown()) }),
  /**
   * The root sessions this device holds (title, folder name, state, permission mode; never a transcript), so a session of the hub can
   * list and message them (`threads`). It replaces the device's earlier list; the hub keeps it in memory only.
   */
  z.strictObject({ op: z.literal("roster"), sessions: z.array(z.strictObject({ sessionId: SessionId, title: text(160), folder: text(120), state: text(40), permission: text(20), updatedAt: seq })).max(SYNC_ROSTER_SESSIONS) }),
  /**
   * The hub's chats a person has open on this device right now (replaces the earlier list; run tokens only). While the device stays connected they
   * count as attended, so the hub does not reject an approval of such a chat for want of anyone to answer it. A hub that does not know it refuses it.
   */
  z.strictObject({ op: z.literal("attend"), sessions: z.array(SessionId).max(SYNC_TAIL_SESSIONS) }),
  /**
   * Gets a project's snapshot ready on the hub for a chat handed over with it: the hub finds its clone (or clones it into a code
   * folder of its home), fetches the branch and checks it out in a worktree of its own beside the clone. Answers at once
   * `{ state: "working" }` while git runs, then `{ state: "ready", directory }` when asked again; a refusal names what failed.
   */
  z.strictObject({ op: z.literal("code"), snapshot: SyncCodeSnapshot }),
  /**
   * A notice for a chat the hub owns (another session's message, or the answer to one): queued there as a notice, never as the
   * user's prompt, so it neither ends a cancel the user made nor interrupts a running turn. Answers the notice's queue id.
   */
  z.strictObject({ op: z.literal("notice"), sessionId: SessionId, text: text(SYNC_NOTICE_CHARS).min(1), delivery: z.enum(["queue", "steer"]).optional() }),
  /** How a message the hub pushed to this device's session (a `sync.inbox` frame) ended: the session's answer, or why it could not take it. */
  z.strictObject({ op: z.literal("inbox-reply"), requestId: text(80).min(1), ended: z.enum(["completed", "failed", "cancelled", "interrupted", "refused"]), answer: text(8000) }),
  /**
   * Port forwarding (docs/sync.md, "Ports of a hub chat"; run tokens only): a stream from a device's loopback to a loopback port of this hub. `port-open` dials
   * `127.0.0.1` (then `::1`) on the hub for a chat the hub owns whose own text names that port in a loopback address, and answers `{ stream }`. `port-write` sends
   * bytes (base64) into the stream and answers once the hub took them; `port-read` is the long poll that returns what the hub's side of every stream of this
   * device sent (`{ streams: [{ stream, data?, closed? }] }`); `port-end` says the device sends
   * nothing more while it still reads (a TCP half-close; a hub of an earlier version refuses it and the stream is closed instead); `port-close` ends a stream. Nothing here listens on the hub: the hub only dials its own loopback.
   */
  z.strictObject({ op: z.literal("port-open"), sessionId: SessionId, port: z.number().int().min(1).max(65_535) }),
  z.strictObject({ op: z.literal("port-write"), stream: text(64).min(1), data: text(Math.ceil(SYNC_PORT_CHUNK_BYTES / 3) * 4).min(1) }),
  z.strictObject({ op: z.literal("port-read"), waitMs: z.number().int().min(0).max(SYNC_TAIL_MAX_WAIT_MS) }),
  z.strictObject({ op: z.literal("port-end"), stream: text(64).min(1) }),
  z.strictObject({ op: z.literal("port-close"), stream: text(64).min(1) }),
]))
export type SyncPeerInput = z.infer<typeof SyncPeerInput>

/** This machine's own sync, local clients only: status, reload of `sync.json`, moving a session's lease, and copying a stopped hub chat afresh. */
export const SyncControlInput = lazySchema(() => z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), botHome: z.union([z.literal(true), z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)]).optional() }),
  z.strictObject({ action: z.enum(["reload", "now", "hub-off"]) }),
  /** `code` (handoff only): the hub first gets this snapshot of the project (`mendcode move`) and the chat continues in it there. */
  z.strictObject({ action: z.enum(["take", "release", "handoff", "repair"]), sessionId: SessionId, code: SyncCodeSnapshot.optional() }),
  /**
   * The loopback ports of a chat the hub owns (docs/sync.md, "Ports of a hub chat"): `list` shows the ports its text names and the forwards open; `open`
   * forwards `port` of the hub to this machine (the same port when free, else a free one) for as long as the asking client stays connected;
   * `close` ends one forward (or, with no `port`, every forward of the chat).
   */
  z.strictObject({ action: z.literal("ports"), op: z.enum(["list", "open", "close"]), sessionId: SessionId, port: z.number().int().min(1).max(65_535).optional() }),
]))
export type SyncControlInput = z.infer<typeof SyncControlInput>
