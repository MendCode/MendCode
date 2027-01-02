import { isPlanningOnlyPacket, MAX_INLINE_TEXT, MAX_JOINED_QUEUE_ENTRIES, MAX_QUEUE_ENTRIES, placedInShown, shiftPlaced } from "@mendcode/protocol"
import type {
  BlobRef,
  Command,
  ErrorCode,
  ForegroundState,
  ItemId,
  PermissionMode,
  QueueDelivery,
  QueueId,
  RequestId,
  SessionId,
  Settings,
  TurnId,
} from "@mendcode/protocol"
import type { createIdFactory, SessionOrigin } from "@mendcode/protocol"
import type { Clock, TimerHandle } from "./clock"
import type { EngineEvent, EnginePort, EngineRequest, EngineResolution, QueuedMessage, SessionEventDraft, SessionEventSink, TurnInput, TurnOutcome } from "./ports"
import type { Scope } from "./scope"
import { createLiveOutput } from "./live-output"
import { SPARE_AGENTS } from "./ports"

type IdFactory = ReturnType<typeof createIdFactory>
type ActorCommand = Extract<
  Command,
  { type: "user.submit" | "user.shell" | "queue.promote" | "queue.remove" | "queue.reorder" | "queue.edit" | "queue.steer" | "queue.list" | "turn.cancel" | "request.resolve" | "session.permission.set" | "session.compact" | "session.compaction.set" }
> & {
  /** Not on the wire: a queued entry a `user.submit` takes the place of, dropped once the new one is stored. */
  replaces?: QueueId
}

export type ActorResult = { ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }
export type InterruptReason = "restart" | "transport" | "stream_idle"
/** Set when the daemon itself stopped the turn in an orderly shutdown (the event carries it). */
export type InterruptCause = "daemon_shutdown"

/**
 * A steering turn: `text` goes to the engine as the user message, but the transcript shows only `label` (a thin
 * marker), tagged with `meta`. It is never queued or persisted: it starts at once or not at all (see `steer`).
 */
/** The session that cancelled another session's turn, as `turn.cancelled` names it. */
export type CancelAuthor = { sessionId: SessionId; title: string }

export type Steering = { text: string; label: string; meta: Record<string, string>; /** The user asked for it: it may start although a user cancel left the session held. */ force?: boolean; /** Carries on a turn a daemon shutdown interrupted: it starts ahead of the queue the restart restored (held), which then follows it as it would have followed that turn. */ afterRestart?: boolean }

type QueueEntry = { queueId: QueueId; text: string; displayText?: string; authorityText?: string; attachments: BlobRef[]; messageId?: ItemId; selection?: TurnInput["selection"]; turnOptions?: TurnInput["turnOptions"]; compact?: true; /** With `compact`: started by the daemon in an idle session (`compactIdle`), never queued or persisted. */ idle?: true; instructions?: string; notice?: true; shell?: true; local?: true; steer?: Pick<Steering, "label" | "meta">; /** Per-message override of the queue policy; not persisted (a restored queue is held). */ delivery?: QueueDelivery; /** A notice nobody waits on for a reply (a background task ended): held after a cancel, it goes with the user's next message. Not persisted. */ rides?: true; /** Another session's answer to a message this one sent: read inside the running turn under `after-tools`, like the result of the call that asked. Not persisted. */ reply?: true; /** When a `rides` or `reply` notice arrived, to keep it in order with notices held outside the queue. */ at?: number; /** True once the model was shown what this notice says by another way: it is then dropped unread. Not persisted. */ unless?: () => boolean; /** Sent now on its own (send now, restart, idle steer): no other queued message joins its turn. Not persisted. */ alone?: true; /** Typed in the user's own local terminal (`TurnInput.authority.attended`). Not persisted: a restored message is not. */ attended?: true }
type Phase = "turn" | "compaction"

type ActiveTurn = {
  turnId: TurnId
  phase: Phase
  abort: AbortController
  scope: Scope
  openItems: Set<ItemId>
  /** The open items an engine's sub-agent opened (`agentParent`): its thread's, never the turn's own step, state or tools. */
  agentOpen: Set<ItemId>
  pending: Map<RequestId, (resolution: EngineResolution) => void>
  questions: Map<RequestId, NonNullable<EngineRequest["questions"]>>
  plans: Map<RequestId, NonNullable<EngineRequest["planReview"]>>
  /** Set by a cancel, which ends the turn for everyone at once (`turn.cancelled`, idle) while the engine stops behind it. */
  cancelBy?: "user" | "promotion"
  interruptReason?: InterruptReason
  interruptCause?: InterruptCause
  grace?: TimerHandle
  /** The engine's way to take a promoted message without a cancel (`TurnInput.onSendNow`). */
  sendNow?: (message: Pick<TurnInput, "text" | "attachments">) => boolean
  /** The engine's ear for a message queued during the turn (`TurnInput.onQueued`). */
  queued?: (queued?: { notice: boolean }) => void
  /** Set once a promoted message was handed to the engine: another promotion then waits for this turn to end. */
  handedOff?: boolean
  /** When the current run of network failures began; cleared by the next item event. */
  offlineSince?: number | undefined
  compaction?: { reason: "auto" | "manual"; idle?: true; followUp: string }
  /** The compaction item an engine opened inside the turn on its own (Claude Code or pi compacting as the context fills). */
  inTurnCompaction?: ItemId
  /** The sender this turn's final answer goes to (`askedBy`). */
  owes?: string | undefined
  /** Started alone (send now, restart) or with an explicit model/agent selection or turn options: no message joins it after its answer. */
  alone?: true
  /** The running output figure for the activity line (`onLiveOutput`), made at the turn's first count or streamed word. */
  live?: ReturnType<typeof createLiveOutput>
  /** The main agent's open answer and reasoning items: their words are what the live figure estimates. */
  streaming?: Map<ItemId, "text" | "reasoning">
}

/** Open items a session's background sub-agents may hold at once after their turn ended. */
const MAX_AGENT_ITEMS = 500

type Message =
  | { kind: "command"; command: ActorCommand; authorityText?: string; origin?: SessionOrigin; cancelledBy?: CancelAuthor; attended?: true; program?: true; reply(result: ActorResult): void }
  | { kind: "interrupt"; reason: InterruptReason; cause?: InterruptCause; reply(): void }
  | { kind: "pause"; paused: boolean; keepHeld?: boolean; reply(paused: boolean): void }
  | { kind: "restart.release"; reply(released: boolean): void }
  | { kind: "engine.event"; turnId: TurnId; event: EngineEvent }
  | { kind: "agent.event"; turnId: TurnId; event: EngineEvent }
  | { kind: "engine.request"; turnId: TurnId; request: EngineRequest; resolve(resolution: EngineResolution): void }
  | { kind: "engine.done"; turnId: TurnId; phase: Phase; outcome: TurnOutcome }
  | { kind: "engine.permission"; turnId: TurnId; mode: PermissionMode }
  | { kind: "notice"; text: string; queueId?: QueueId; idleOnly?: boolean; delivery?: "queue" | "steer"; rides?: boolean; unless?: () => boolean; recordOnly?: boolean; peerReply?: true; turnOptions?: TurnInput["turnOptions"]; reply(queueId: QueueId | undefined): void }
  | { kind: "steer"; steering: Steering; reply(started: boolean): void }
  | { kind: "compact.idle"; reply(started: boolean): void }
  | { kind: "engine.queue"; turnId: TurnId; userOnly?: boolean; whileTools?: boolean; reply(entry: QueuedMessage | undefined): void }
  | { kind: "engine.read"; queueId: QueueId; started: boolean }
  | { kind: "engine.request.cancel"; turnId: TurnId; requestId: RequestId }

export type SessionActorOptions = {
  sessionId: SessionId
  clock: Clock
  scope: Scope
  engine: EnginePort
  sink: SessionEventSink
  ids: IdFactory
  /** After an abort, the turn is force-finished if the engine has not returned within this time (I6). */
  cancelGraceMs?: number
  onForeground?(state: ForegroundState): void
  /** A mailbox message whose handler threw; it was answered as refused and the actor goes on. */
  onError?(error: unknown, kind: string): void
  /** The pause flag changed (`pause`/`resume`), so panels can show it even when the foreground state did not move. */
  onPause?(paused: boolean): void
  /**
   * The running turn's output tokens not yet in a recorded usage (0 once one records them): the engine's count plus an estimate of what
   * streamed since, then `estimated`. Live only: nothing is stored.
   */
  onLiveOutput?(turnId: TurnId, output: number, estimated?: boolean): void
  /** Queue recovered after a restart. It starts held: nothing runs until the user acts. */
  restoredQueue?: Array<{ queueId: QueueId; text: string; displayText?: string; authorityText?: string; attachments: BlobRef[]; messageId?: ItemId; selection?: TurnInput["selection"]; turnOptions?: TurnInput["turnOptions"]; compact?: true; instructions?: string; notice?: true; shell?: true; local?: true; rides?: true; reply?: true }>
  /** Persisted mode of the session (default "ask"). */
  permissionMode?: PermissionMode
  /** Read live: a settings change affects the next submission/tool boundary without recreating the actor. */
  queueMode?(): NonNullable<Settings["queue"]>["mode"]
  /** Delivery cancelled by the host before the actor takes or joins queued messages. */
  cancelledQueueIds?(): readonly string[]
  onQueueRemoved?(queueId: QueueId): void
  /**
   * Whether the running turn already has the model and agent a message names (the app names both in every message): it then joins the turn
   * like one that names none. Without it, a message that names any waits for a turn of its own.
   */
  runsAs?(turnId: TurnId, selection: NonNullable<TurnInput["selection"]>): boolean
  /** True for a message of the user's whose words set how its turn runs: it waits for one it starts, never read inside another. */
  startsOwnTurn?(text: string): boolean
  /** The session a notice asks an answer for. A turn that owes one answer reads no notice of another sender: each waits for its own turn. */
  askedBy?(notice: string): string | undefined
  /** False when this session's engine has no injection boundary (Claude Code, Codex, ACP): `steer` then queues. Default true. */
  canSteer?(): boolean
  /**
   * A notice about this session's own background work that another part keeps outside the queue (finished sub-agents). Asked at each
   * boundary where a running turn can take a queued notice; what it returns joins that turn like a `rides` notice, in order of `at`, and
   * `taken` runs once it is in the log under `queueId`. Never asked while the session is held, paused or not steerable: the owner of the
   * notice then delivers it its own way, so a cancel or a turn that ends first changes nothing for it.
   */
  waitingNotice?(): { queueId: QueueId; text: string; at: number; taken(): void } | undefined
}

const PREVIEW_CHARS = 200
/** Between the messages of one turn that several queued messages started together. */
const JOINED_SEPARATOR = "\n\n"

/**
 * The only owner of a session's foreground state, queue and active turn (P1).
 * Every mutation happens inside a synchronous mailbox handler, so no two transitions interleave.
 * Engine callbacks are messages too; stale ones (wrong turn or phase, or after abort) are dropped.
 */
/** A tool result's meta as the event log accepts it: at most 16 short fields, long strings cut. */
function displayMeta(meta: Record<string, string | number | boolean>) {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(meta).slice(0, 16)) {
    if (typeof value === "number" && !Number.isFinite(value)) continue
    out[key.slice(0, 40)] = typeof value === "string" ? value.slice(0, 200) : value
  }
  return out
}

export function createSessionActor(options: SessionActorOptions) {
  const { sessionId, engine, sink, ids, scope } = options
  const cancelGraceMs = options.cancelGraceMs ?? 5_000
  const mailbox: Message[] = []
  const queue: QueueEntry[] = [...(options.restoredQueue ?? [])]
  // Only live, unpositioned notices yield. A restored queue already has a durable order.
  let yielding: WeakMap<QueueEntry, { passes: number; reply: boolean }> | undefined
  function enqueuePrompt(entry: QueueEntry, origin: SessionOrigin) {
    let at = queue.length
    if (yielding && origin === "tui") {
      while (at > 0) {
        const notice = queue[at - 1]!
        const info = yielding.get(notice)
        if (!info || info.passes >= 8 || notice.alone || notice.delivery === "steer") break
        info.passes++
        at--
      }
    }
    queue.splice(at, 0, entry)
  }
  /**
   * Messages the engine took while its tools run (`whileTools`): out of the queue, so nothing takes them again, and still shown
   * there (steering) until the model reads them; then they become the turn's user message.
   */
  const sent: Array<{ entry: QueueEntry; turnId: TurnId; itemId: ItemId; text: string }> = []
  let foreground: ForegroundState = "idle"
  let active: ActiveTurn | undefined
  let held = queue.length > 0
  /** The hold is the one a restored queue starts with, not a cancel's or an interrupt's: a turn carried on after a restart may go ahead of it. */
  let heldSinceRestart = held
  /** Pause after the running turn: nothing new starts until `resume`, whatever is queued or submitted meanwhile. */
  let paused = false
  let permissionMode: PermissionMode = options.permissionMode ?? "ask"
  /** The user's own mode while a plan the agent opened for review keeps the turn read-only; the turn's end gives it back. */
  let modeBeforeReview: PermissionMode | undefined
  let draining = false
  let disposed = false

  /** Answers a message that was not carried out, so no caller waits on it: the command's result, and "nothing happened" for the rest. */
  function answerUndone(message: Message, refusal: Extract<ActorResult, { ok: false }>) {
    if (message.kind === "command") message.reply(refusal)
    else if (message.kind === "interrupt") message.reply()
    else if (message.kind === "pause") message.reply(false)
    else if (message.kind === "engine.request") message.resolve({ kind: "abandoned" })
    else if (message.kind === "notice") message.reply(undefined)
    else if (message.kind === "steer" || message.kind === "compact.idle" || message.kind === "restart.release") message.reply(false)
    else if (message.kind === "engine.queue") message.reply(undefined)
  }

  function post(message: Message) {
    if (disposed) return answerUndone(message, { ok: false, code: "unknown_session", message: "[ACTOR]: session disposed" })
    mailbox.push(message)
    if (!draining) queueMicrotask(drain)
  }

  function drain() {
    if (draining) return
    draining = true
    try {
      for (let message = mailbox.shift(); message; message = mailbox.shift()) {
        // A handler that throws (the store refused a write: a session another machine owns) answers its caller as refused and the
        // mailbox goes on. Thrown out of this microtask, it would end the whole daemon.
        try {
          handleMessage(message)
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          options.onError?.(error, message.kind)
          answerUndone(message, { ok: false, code: error instanceof Error && error.name === "SessionOwnedElsewhere" ? "forbidden" : "internal", message: text.startsWith("[") ? text : `[ACTOR]: ${text}` })
        }
      }
    } finally {
      draining = false
    }
  }

  function emit(event: SessionEventDraft) {
    return sink.append(event)
  }

  function setForeground(state: ForegroundState) {
    if (state === foreground) return
    foreground = state
    emit({ type: "foreground.state", sessionId, state, ...(active && !active.cancelBy ? { turnId: active.turnId } : {}) })
    options.onForeground?.(state)
  }

  const kindOf = (entry: QueueEntry) => (entry.compact ? "compact" : entry.notice ? "notice" : entry.shell ? "shell" : "message") as "compact" | "notice" | "shell" | "message"
  /** Only what the user typed as is: an entry another part expanded (files, extensions) or compacts and notices are not editable. */
  const editable = (entry: QueueEntry) => (entry.shell || kindOf(entry) === "message") && entry.displayText === undefined && entry.authorityText === undefined
  /** A running native turn takes a steered message after its next tool result; anything else keeps it queued. */
  const steerable = () => Boolean(active && active.phase === "turn" && !active.cancelBy && !active.interruptReason && !paused && (options.canSteer?.() ?? true))
  function firstNoticePlace(entry: QueueEntry) {
    return entry.notice && (active?.handedOff || active?.cancelBy === "promotion") && queue[0]?.alone && !queue[0]?.notice ? 1 : 0
  }
  /** Steered messages go ahead of the plain queue, in the order they were steered. */
  function placeSteered(entry: QueueEntry) {
    const from = queue.indexOf(entry)
    if (from >= 0) queue.splice(from, 1)
    let at = firstNoticePlace(entry)
    while (queue[at]?.delivery === "steer") at++
    queue.splice(at, 0, entry)
  }

  function emitQueue() {
    emit({
      type: "queue.changed",
      sessionId,
      queue: [...sent.map((each) => ({ entry: { ...each.entry, delivery: "steer" as const }, handed: true })), ...queue.map((entry) => ({ entry, handed: false }))].map(({ entry, handed }) => ({
        queueId: entry.queueId,
        preview: entry.compact ? "compact context" : (entry.displayText ?? entry.text).slice(0, PREVIEW_CHARS),
        attachments: entry.attachments.length,
        kind: kindOf(entry),
        ...(entry.delivery ? { delivery: entry.delivery } : {}),
        ...(handed ? { handed: true as const } : {}),
      })),
    })
  }

  /** Notices whose news the model already read another way leave the queue unread, before anything is taken from it. */
  /** Tells the running turn's engine that a message entered the queue; it asks for it the usual way (`takeQueued`). */
  function tellEngineQueued(queued?: { notice: boolean }) {
    if (!steerable() || held) return
    try {
      active?.queued?.(queued)
    } catch {
      // The engine's ear failing changes nothing: the message is taken at its next boundary.
    }
  }

  function dropShown() {
    if (!queue.length) return
    const cancelled = options.cancelledQueueIds?.()
    const shown = queue.filter((entry) => cancelled?.includes(entry.queueId) || entry.unless?.())
    if (!shown.length) return
    for (const entry of shown) queue.splice(queue.indexOf(entry), 1)
    emitQueue()
    for (const entry of shown) if (cancelled?.includes(entry.queueId)) options.onQueueRemoved?.(entry.queueId)
  }

  function settleIdle() {
    // A cancelled turn whose engine has not stopped yet: nothing starts until it has, and what waits shows as queued.
    if (active?.cancelBy) return setForeground(queue.length > 0 ? "queued" : "idle")
    if (active) return
    dropShown()
    const next = held || paused ? undefined : queue.shift()
    if (next) return start(next, joining(next))
    setForeground(queue.length > 0 ? "queued" : "idle")
  }

  /**
   * Plain messages waiting right behind a plain message start in its turn, so the model reads them as one request
   * instead of answering each in a turn of its own. Shells, notices other than one-way replies, compactions, a different model/agent selection or
   * turn options, and a message sent now on its own keep their boundary; order is never changed.
   */
  function joining(first: QueueEntry): QueueEntry[] {
    // Only replies are one-way. Combining requests could send one sender's answer to another.
    const reply = (part: QueueEntry) => yielding?.get(part)?.reply && !part.alone
    if (reply(first)) {
      const joined: QueueEntry[] = []
      let size = first.text.length
      while (queue[0] && reply(queue[0]) && joined.length < MAX_JOINED_QUEUE_ENTRIES) {
        size += JOINED_SEPARATOR.length + queue[0].text.length
        if (size > MAX_INLINE_TEXT) break
        joined.push(queue.shift()!)
      }
      return joined
    }
    if (first.alone || first.steer || kindOf(first) !== "message" || apart(first)) return []
    const selection = JSON.stringify(first.selection ?? null)
    const turnOptions = JSON.stringify(first.turnOptions ?? null)
    const joins = (entry: QueueEntry) => !entry.alone && kindOf(entry) === "message" && !apart(entry) && JSON.stringify(entry.selection ?? null) === selection && JSON.stringify(entry.turnOptions ?? null) === turnOptions
    const joined: QueueEntry[] = []
    while (joined.length < MAX_JOINED_QUEUE_ENTRIES && queue[0] && joins(queue[0])) joined.push(queue.shift()!)
    return joined
  }

  const apart = (entry: QueueEntry) => !entry.notice && !entry.reply && options.startsOwnTurn?.(entry.authorityText ?? entry.text) === true
  /** Whether a message can be read inside `turn`: it has no turn options and asks for no other model or agent than the ones that run. */
  const fits = (entry: QueueEntry, turn: ActiveTurn) => !entry.turnOptions && !apart(entry) && (!entry.selection || options.runsAs?.(turn.turnId, entry.selection) === true)

  const sender = (entry: QueueEntry) => entry.notice ? options.askedBy?.(entry.text) : undefined

  /** The answers that wait together from `at` on and can be read inside `turn`: never past another message, nor one with limits of its own. */
  function repliesFrom(at: number, turn: ActiveTurn) {
    const end = queue.findIndex((candidate, index) => index > at && !(candidate.reply && fits(candidate, turn)))
    return queue.slice(at, end < 0 ? undefined : end)
  }

  function start(entry: QueueEntry, joined: QueueEntry[] = []) {
    const turnId = ids("turn")
    const turn: ActiveTurn = {
      turnId,
      phase: "turn",
      owes: sender(entry),
      abort: new AbortController(),
      scope: scope.child(`turn:${turnId}`),
      openItems: new Set(),
      agentOpen: new Set(),
      pending: new Map(),
      questions: new Map(),
      plans: new Map(),
      ...(entry.alone || entry.selection || entry.turnOptions ? { alone: true as const } : {}),
    }
    active = turn
    // A steering turn and a compaction while idle were never in the queue: nothing changed there.
    if (!entry.steer && !entry.idle) emitQueue()
    emit({ type: "turn.started", sessionId, turnId, queueId: entry.queueId, ...(joined.length ? { joinedQueueIds: joined.map((other) => other.queueId) } : {}) })
    if (entry.compact) {
      // A compaction the user asked for, or one the daemon starts while idle, is a turn of its own: no user message, only the compaction phase.
      turn.phase = "compaction"
      turn.compaction = entry.idle ? { reason: "auto", idle: true, followUp: "" } : { reason: "manual", followUp: "" }
      compactionUpdated(turn, "writing")
      setForeground("compacting")
      return run(turn, "compaction", () =>
        engine.compact({ sessionId, turnId, signal: turn.abort.signal, newItemId: () => ids("item"), emit: (event) => post({ kind: "engine.event", turnId, event }), ...(entry.instructions ? { instructions: entry.instructions } : {}), ...(entry.selection ? { selection: entry.selection } : {}), ...(entry.idle ? { idle: true as const } : {}) }),
      )
    }
    const userItem = entry.messageId ?? ids("item")
    // A steering turn reads as a system notice (undo treats it like one) carrying the steering's own tags.
    const meta = entry.steer ? { meta: { notice: true, ...entry.steer.meta } } : entry.notice ? { meta: { notice: true } } : entry.shell ? { meta: { shell: true, ...(entry.local ? { local: true } : {}) } } : {}
    emit({ type: "item.started", sessionId, turnId, itemId: userItem, kind: "user_message", ...meta })
    emit({
      type: "item.completed",
      sessionId,
      itemId: userItem,
      status: "ok",
      text: entry.steer ? entry.steer.label : entry.displayText ?? entry.text,
      ...(entry.authorityText !== undefined ? { authorityText: entry.authorityText } : {}),
      ...(entry.attachments.length > 0 ? { attachments: placedInShown(entry.attachments, entry.text, entry.displayText ?? entry.text) } : {}),
    })
    // Each joined message keeps its own transcript item; the engine receives them as one request, in order.
    for (const other of joined) {
      const itemId = other.messageId ?? ids("item")
      emit({ type: "item.started", sessionId, turnId, itemId, kind: "user_message", ...(other.notice ? { meta: { notice: true } } : {}) })
      emit({
        type: "item.completed",
        sessionId,
        itemId,
        status: "ok",
        text: other.displayText ?? other.text,
        ...(other.authorityText !== undefined ? { authorityText: other.authorityText } : {}),
        ...(other.attachments.length > 0 ? { attachments: placedInShown(other.attachments, other.text, other.displayText ?? other.text) } : {}),
      })
    }
    setForeground(entry.shell ? "tool" : "generating")
    const all = [entry, ...joined]
    let ahead = 0
    const attachments = all.flatMap((part) => {
      const placed = shiftPlaced(part.attachments, ahead)
      ahead += part.text.length + JOINED_SEPARATOR.length
      return placed
    })
    const input: TurnInput = {
      sessionId,
      turnId,
      ...(entry.notice && !joined.length ? { deliveryId: entry.queueId } : {}),
      text: all.map((part) => part.text).join(JOINED_SEPARATOR),
      attachments,
      ...(entry.shell && entry.local ? { localShell: true as const } : {}),
      authority: { sourceId: userItem, text: all.map((part) => part.authorityText ?? part.text).join(JOINED_SEPARATOR), ...(entry.notice || entry.steer ? { synthetic: true } : all.every((part) => part.attended) ? { attended: true } : {}) },
      ...(entry.selection ? { selection: entry.selection } : {}),
      ...(entry.turnOptions ? { turnOptions: entry.turnOptions } : {}),
      signal: turn.abort.signal,
      newItemId: () => ids("item"),
      emit: (event) => post({ kind: "engine.event", turnId, event }),
      ask: (request) => new Promise((resolve) => post({ kind: "engine.request", turnId, request, resolve })),
      permissionMode: () => permissionMode,
      setPermissionMode: (mode) => post({ kind: "engine.permission", turnId, mode }),
      takeQueued: (take) => new Promise((reply) => post({ kind: "engine.queue", turnId, reply, ...(take?.userOnly ? { userOnly: true } : {}), ...(take?.whileTools ? { whileTools: true } : {}) })),
      onSendNow: (handler) => { turn.sendNow = handler },
      onQueued: (handler) => { turn.queued = handler },
    }
    // A shell entry is only queued when the engine has runShell (checked at user.shell).
    run(turn, "turn", () => (entry.shell && engine.runShell ? engine.runShell(input) : engine.runTurn(input)))
  }

  function run(turn: ActiveTurn, phase: Phase, task: () => Promise<TurnOutcome>) {
    turn.phase = phase
    let promise: Promise<TurnOutcome>
    try {
      promise = task()
    } catch (error) {
      promise = Promise.reject(error)
    }
    promise.then(
      (outcome) => post({ kind: "engine.done", turnId: turn.turnId, phase, outcome }),
      (error: unknown) =>
        post({
          kind: "engine.done",
          turnId: turn.turnId,
          phase,
          outcome: { status: "error", code: "engine_exception", message: error instanceof Error ? error.message : String(error) },
        }),
    )
  }

  function isLive(turnId: TurnId) {
    return active !== undefined && active.turnId === turnId && !active.abort.signal.aborted
  }

  /** A pending request whose turn stops or ends has lost its owner: close it explicitly (I7, FC-02). */
  function abandonPending(turn: ActiveTurn) {
    for (const [requestId, resolve] of turn.pending) {
      emit({ type: "server.request.resolved", sessionId, requestId, resolution: "abandoned", ...(turn.plans.has(requestId) ? { planReview: { kind: "plan_review", action: "close" } } : {}) })
      resolve({ kind: "abandoned" })
    }
    turn.pending.clear()
  }

  function stopTurn(turn: ActiveTurn, reason?: string) {
    abandonPending(turn)
    turn.abort.abort(reason)
    turn.grace = turn.scope.timer(cancelGraceMs, () =>
      post({
        kind: "engine.done",
        turnId: turn.turnId,
        phase: turn.phase,
        outcome: { status: "error", code: "cancel_timeout", message: "[ACTOR]: engine did not stop within the grace period" },
      }),
    )
  }

  /**
   * The turn ends now for the user: its items close, `turn.cancelled` goes out and the session reads idle (or queued). The engine
   * stops behind it (some take seconds, Claude Code finishing its step); the turn stays active until then, so nothing new starts
   * and the daemon keeps waiting on it (undo, restart), and whatever the engine still sends is dropped.
   */
  function cancel(turn: ActiveTurn, by: "user" | "promotion", spareAgents = false, cancelledBy?: CancelAuthor) {
    turn.cancelBy = by
    stopTurn(turn, spareAgents ? SPARE_AGENTS : undefined)
    compactionUpdated(turn, "cancelled")
    closeOpenItems(turn, "cancelled")
    emit({ type: "turn.cancelled", sessionId, turnId: turn.turnId, by, ...(cancelledBy ? { cancelledBy: { sessionId: cancelledBy.sessionId, title: cancelledBy.title.slice(0, 200) } } : {}) })
    settleIdle()
  }

  /** A plan review never leaves the session in a plan mode the user did not choose. */
  function leaveReviewMode() {
    const mode = modeBeforeReview
    modeBeforeReview = undefined
    if (!mode || permissionMode !== "plan") return
    permissionMode = mode
    emit({ type: "session.permission", sessionId, mode })
  }

  function finish(turn: ActiveTurn) {
    turn.scope.dispose()
    active = undefined
    settleIdle()
  }

  function closeOpenItems(turn: ActiveTurn, status: "cancelled" | "interrupted" | "unknown") {
    if (turn.inTurnCompaction) compactionUpdated(turn, status === "cancelled" ? "cancelled" : "interrupted")
    for (const itemId of turn.openItems) emit({ type: "item.completed", sessionId, itemId, status })
    turn.openItems.clear()
    turn.agentOpen.clear()
  }

  /** The message the engine took while its tools ran is read now: it becomes the user message of the turn that took it. */
  function showRead(each: (typeof sent)[number]) {
    sent.splice(sent.indexOf(each), 1)
    const { entry, turnId, itemId, text } = each
    emit({ type: "item.started", sessionId, turnId, itemId, kind: "user_message", meta: entry.notice ? { notice: true } : { queueId: entry.queueId } })
    emit({ type: "item.completed", sessionId, itemId, status: "ok", text, ...(entry.authorityText !== undefined ? { authorityText: entry.authorityText } : {}), ...(entry.attachments.length ? { attachments: entry.attachments } : {}) })
  }

  function onEngineDone(turnId: TurnId, phase: Phase, outcome: TurnOutcome) {
    const turn = active
    if (!turn || turn.turnId !== turnId || turn.phase !== phase) return
    const unread = sent.filter((each) => each.turnId === turnId)
    if (unread.length) {
      // A turn that ended on its own had the messages written to its engine: they count as read there. One cancelled, interrupted or
      // failed stopped the engine before it reported them read (Claude Code drops what it had not started): they wait in the queue
      // again, first and in order, for the next turn, instead of being shown in a turn that never answered them.
      if (turn.cancelBy || turn.interruptReason || outcome.status === "error") {
        // A message sent now (`promotion`) was put first to start alone: it keeps that place.
        let at = 0
        const reservedHanded = turn.cancelBy === "promotion" && unread.some((each) => each.entry.alone && !each.entry.notice)
        while (turn.cancelBy === "promotion" && queue[at]?.alone && !(reservedHanded && queue[at]?.notice)) at++
        for (const each of unread) sent.splice(sent.indexOf(each), 1)
        for (const each of unread) {
          at = Math.max(at, firstNoticePlace(each.entry))
          queue.splice(at++, 0, each.entry)
        }
      } else for (const each of unread) showRead(each)
      emitQueue()
    }
    turn.grace?.cancel()
    abandonPending(turn)
    leaveReviewMode()
    // Already announced at the cancel: the engine has now stopped, so what waits can start.
    if (turn.cancelBy) return finish(turn)
    if (turn.interruptReason) {
      compactionUpdated(turn, "interrupted")
      closeOpenItems(turn, "interrupted")
      emit({ type: "turn.interrupted", sessionId, turnId, reason: turn.interruptReason, ...(turn.interruptCause ? { cause: turn.interruptCause } : {}) })
      return finish(turn)
    }
    closeOpenItems(turn, "unknown")
    if (outcome.status === "error") {
      compactionUpdated(turn, "failed")
      emit({ type: "turn.failed", sessionId, turnId, error: { code: outcome.code.slice(0, 64), message: outcome.message.slice(0, 4000) } })
      turn.scope.dispose()
      active = undefined
      if (queue.length > 0 && !held && !paused) return settleIdle()
      return setForeground("error")
    }
    if (phase === "turn" && engine.needsCompaction(sessionId)) {
      turn.compaction = { reason: "auto", followUp: "" }
      compactionUpdated(turn, "writing")
      setForeground("compacting")
      return run(turn, "compaction", () =>
        engine.compact({
          sessionId,
          turnId,
          signal: turn.abort.signal,
          newItemId: () => ids("item"),
          emit: (event) => post({ kind: "engine.event", turnId, event }),
        }),
      )
    }
    if (phase === "compaction") {
      const text = turn.compaction?.followUp.trim()
      const followUpQueueId = outcome.compacted && outcome.continueAfterCompact !== false && text ? ids("queue") : undefined
      if (followUpQueueId && text) {
        // Persist the queue entry before completion. A recovered queue remains held after a restart.
        queue.unshift({ queueId: followUpQueueId, text, attachments: [], alone: true })
        emit({ type: "queue.added", sessionId, queueId: followUpQueueId, text, attachments: [], origin: "auto" })
        emitQueue()
      }
      compactionUpdated(turn, outcome.compacted ? "packed" : "skipped", followUpQueueId, outcome.compacted ? undefined : outcome.note)
    }
    emit({ type: "turn.completed", sessionId, turnId })
    finish(turn)
  }

  function compactionUpdated(turn: ActiveTurn, state: "writing" | "packed" | "skipped" | "failed" | "cancelled" | "interrupted", followUpQueueId?: QueueId, note?: string) {
    if (!turn.compaction) return
    emit({ type: "compaction.updated", sessionId, turnId: turn.turnId, ...turn.compaction, state, ...(followUpQueueId ? { followUpQueueId } : {}), ...(note ? { note: note.slice(0, 500) } : {}) })
    // A compaction inside a turn ends once: the turn's own end (completed, failed, cancelled) has no compaction to report after it.
    if (turn.inTurnCompaction && state !== "writing") {
      delete turn.inTurnCompaction
      delete turn.compaction
    }
  }

  function showLive(turnId: TurnId, figure: { output: number; estimated: boolean } | undefined) {
    if (figure) options.onLiveOutput?.(turnId, figure.output, figure.estimated || undefined)
  }

  function onEngineEvent(turnId: TurnId, event: EngineEvent) {
    if (!isLive(turnId) || !active) return
    const turn = active
    if (event.type === "usage.live") return showLive(turnId, (turn.live ??= createLiveOutput()).exact(event.output))
    if (event.type === "usage.thinking") return showLive(turnId, (turn.live ??= createLiveOutput()).thinking(event.tokens))
    if (event.type === "usage") {
      const { type: _type, ...usage } = event
      showLive(turnId, turn.live?.recorded())
      emit({ type: "usage.recorded", sessionId, turnId, ...usage })
      return
    }
    if (event.type === "retrying") {
      const now = options.clock.now()
      turn.offlineSince = event.offline ? (turn.offlineSince ?? now) : undefined
      emit({ type: "turn.retrying", sessionId, turnId, attempt: event.attempt, nextAt: now + event.delayMs, message: event.message.slice(0, 500), ...(turn.offlineSince !== undefined ? { offlineSince: turn.offlineSince } : {}) })
      return
    }
    turn.offlineSince = undefined
    if (event.type === "item.started") {
      turn.openItems.add(event.itemId)
      emit({ type: "item.started", sessionId, turnId, itemId: event.itemId, kind: event.kind, ...(event.meta ? { meta: event.meta } : {}) })
      // A sub-agent's step is drawn in its thread: the turn's state follows the main agent only, and does not flip with each agent's tool.
      if (typeof event.meta?.agentParent === "string") turn.agentOpen.add(event.itemId)
      else {
        if (event.kind === "agent_message" || event.kind === "reasoning") (turn.streaming ??= new Map()).set(event.itemId, event.kind === "agent_message" ? "text" : "reasoning")
        // An engine compacting inside the turn: the session reads as compacting until that item ends, as a compaction of its own does.
        if (event.kind === "compaction" && turn.phase === "turn" && !turn.compaction) {
          turn.inTurnCompaction = event.itemId
          turn.compaction = { reason: "auto", followUp: "" }
          compactionUpdated(turn, "writing")
          setForeground("compacting")
        } else if (turn.phase === "turn") setForeground(event.kind === "tool_call" ? "tool" : "generating")
      }
      return
    }
    if (!turn.openItems.has(event.itemId)) return
    if (event.type === "item.delta") {
      const streamed = turn.streaming?.get(event.itemId)
      if (streamed && event.text) showLive(turnId, (turn.live ??= createLiveOutput()).streamed(streamed, event.text.length))
      emit({ type: "item.delta", sessionId, itemId: event.itemId, text: event.text, ...(event.input ? { input: event.input } : {}) })
      return
    }
    turn.openItems.delete(event.itemId)
    turn.streaming?.delete(event.itemId)
    emit({
      type: "item.completed",
      sessionId,
      itemId: event.itemId,
      status: event.status,
      ...(event.text !== undefined ? { text: event.text } : {}),
      ...(event.toolInput !== undefined ? { toolInput: event.toolInput.slice(0, 4000) } : {}),
      ...(event.blob ? { blob: event.blob } : {}),
      ...(event.attachments?.length ? { attachments: event.attachments } : {}),
      ...(event.render ? { render: event.render } : {}),
      ...(event.meta ? { meta: displayMeta(event.meta) } : {}),
    })
    if (event.itemId === turn.inTurnCompaction) {
      compactionUpdated(turn, event.status === "ok" ? "packed" : "failed")
      if (turn.phase === "turn") setForeground("generating")
      return
    }
    if (!turn.agentOpen.delete(event.itemId) && turn.phase === "turn" && foreground === "tool") setForeground("generating")
  }

  /** Items a background sub-agent opened after the turn that started it ended, until each completes (bounded). */
  const agentItems = new Set<ItemId>()

  /**
   * What an engine's background sub-agent does after the turn that started it ended: its items (each marked with its `agentParent`, the
   * call that started it) are recorded under that turn, so the agent's thread goes on filling in. Nothing else is taken this way.
   */
  function onAgentEvent(turnId: TurnId, event: EngineEvent) {
    if (event.type === "item.started") {
      if (typeof event.meta?.agentParent !== "string" || agentItems.size >= MAX_AGENT_ITEMS) return
      agentItems.add(event.itemId)
      emit({ type: "item.started", sessionId, turnId, itemId: event.itemId, kind: event.kind, meta: event.meta })
      return
    }
    if (event.type === "item.delta") {
      if (agentItems.has(event.itemId)) emit({ type: "item.delta", sessionId, itemId: event.itemId, text: event.text })
      return
    }
    if (event.type !== "item.completed" || !agentItems.delete(event.itemId)) return
    // The same result as a sub-agent of a running turn: a write's content and a read picture's card come too.
    emit({
      type: "item.completed",
      sessionId,
      itemId: event.itemId,
      status: event.status,
      ...(event.text !== undefined ? { text: event.text } : {}),
      ...(event.toolInput !== undefined ? { toolInput: event.toolInput.slice(0, 4000) } : {}),
      ...(event.attachments?.length ? { attachments: event.attachments } : {}),
      ...(event.meta ? { meta: displayMeta(event.meta) } : {}),
    })
  }

  function onEngineRequest(turnId: TurnId, request: EngineRequest, resolve: (resolution: EngineResolution) => void) {
    if (!isLive(turnId) || !active || request.signal?.aborted) return resolve({ kind: "abandoned" })
    const requestId = ids("request")
    const cancelRequest = () => post({ kind: "engine.request.cancel", turnId, requestId })
    request.signal?.addEventListener("abort", cancelRequest, { once: true })
    active.pending.set(requestId, (resolution) => {
      request.signal?.removeEventListener("abort", cancelRequest)
      resolve(resolution)
    })
    if (request.questions) active.questions.set(requestId, request.questions)
    if (request.planReview) active.plans.set(requestId, request.planReview)
    emit({
      type: "server.request",
      sessionId,
      requestId,
      turnId,
      kind: request.kind,
      title: request.title.slice(0, 500),
      detail: request.detail,
      ...(request.itemId ? { itemId: request.itemId } : {}),
      ...(request.tool ? { tool: request.tool.slice(0, 200) } : {}),
      ...(request.permission ? { permission: request.permission } : {}),
      ...(request.options?.length
        ? { options: request.options.slice(0, 9).map((o) => ({ label: o.label.slice(0, 120), ...(o.description ? { description: o.description.slice(0, 300) } : {}) })) }
        : {}),
      ...(request.multiple && request.options?.length ? { multiple: true } : {}),
      ...(request.questions ? { questions: request.questions } : {}),
      ...(request.planReview ? { planReview: request.planReview } : {}),
      ...(request.permissionContext ? { permissionContext: request.permissionContext } : {}),
      ...(request.engineFlagged ? { engineFlagged: true as const } : {}),
    })
    setForeground("waiting_approval")
  }

  /** A refusal when `store` throws (the sink refused the event), else undefined. */
  function attempt(store: () => void): ActorResult | undefined {
    try {
      store()
      return undefined
    } catch (error) {
      return { ok: false, code: "invalid_command", message: `[ACTOR]: the message could not be stored: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** What the queue shows, messages handed to the engine and still unread included: its bound counts them all. */
  const waiting = () => queue.length + sent.length
  const queueFull = (): ActorResult => ({ ok: false, code: "busy", message: `[ACTOR]: the queue already holds ${MAX_QUEUE_ENTRIES} messages; send this one after some of them ran` })

  /** `origin`: who sent the message, decided by the daemon from the connection; a caller that names none is the daemon's own work. */
  function onCommand(command: ActorCommand, authorityText?: string, origin: SessionOrigin = "auto", cancelledBy?: CancelAuthor, attended?: true, program?: true): ActorResult {
    if (command.sessionId !== sessionId) return { ok: false, code: "unknown_session", message: "[ACTOR]: command for another session" }
    switch (command.type) {
      case "user.submit": {
        if (waiting() >= MAX_QUEUE_ENTRIES) return queueFull()
        const queueId = ids("queue")
        const authority = authorityText !== undefined && authorityText !== command.text ? { authorityText } : {}
        const display = command.displayText !== undefined ? { displayText: command.displayText } : {}
        const stable = command.messageId ? { messageId: command.messageId } : {}
        const turnOptions = command.turnOptions && Object.keys(command.turnOptions).length ? { turnOptions: command.turnOptions } : {}
        // Steer needs a running turn that can take it; otherwise it is an ordinary queued message (never an interrupt).
        const delivery: QueueDelivery | undefined = command.delivery === "steer" ? (active ? (steerable() ? "steer" : "queue") : undefined) : command.delivery
        // After a user cancel the notices that waited (background tasks that ended) go with this message, as context the model reads
        // before it, instead of each taking a turn of its own first. What the user wrote stays what is shown and what carries authority.
        dropShown()
        const waited = held ? queue.filter((queued) => queued.rides) : []
        const folded = waited.length
          ? { text: `[while the session was stopped, this happened]\n${waited.map((notice) => notice.text).join("\n\n")}\n\n[the user's message]\n${command.text}`, displayText: command.displayText ?? command.text, authorityText: authorityText ?? command.text }
          : {}
        const attachments = !folded.text ? command.attachments : shiftPlaced(command.attachments, folded.text.length - command.text.length)
        // Stored first: a message the store refuses (too large once serialized) changes nothing and is answered as refused.
        const stored = attempt(() => emit({ type: "queue.added", sessionId, queueId, text: command.text, attachments, ...authority, ...display, ...folded, ...stable, ...turnOptions, ...(command.selection ? { selection: command.selection } : {}), origin, ...(program ? { program } : {}) }))
        if (stored) return stored
        for (const notice of waited) queue.splice(queue.indexOf(notice), 1)
        const replaced = command.replaces ? queue.findIndex((queued) => queued.queueId === command.replaces) : -1
        if (replaced >= 0) queue.splice(replaced, 1)
        const entry: QueueEntry = { queueId, text: command.text, attachments, ...authority, ...display, ...folded, ...stable, ...turnOptions, ...(command.selection ? { selection: command.selection } : {}), ...(delivery ? { delivery } : {}), ...(attended ? { attended } : {}) }
        if (delivery === "steer") placeSteered(entry)
        else if (delivery === "restart") queue.unshift({ ...entry, alone: true })
        else enqueuePrompt(entry, origin)
        held = false
        emitQueue()
        const interrupts = delivery === "restart" || (delivery === undefined && options.queueMode?.() === "immediate")
        if (interrupts && !paused && active && !active.cancelBy && !active.interruptReason) cancel(active, "promotion")
        else tellEngineQueued({ notice: false })
        settleIdle()
        return { ok: true, result: { queueId, ...(command.delivery ? { delivery: delivery ?? command.delivery, steered: delivery === "steer" } : {}) } }
      }
      case "user.shell": {
        if (!engine.runShell) return { ok: false, code: "invalid_command", message: "[ACTOR]: this engine cannot run shell commands" }
        if (waiting() >= MAX_QUEUE_ENTRIES) return queueFull()
        const queueId = ids("queue")
        const local = command.local ? { local: true as const } : {}
        const stored = attempt(() => emit({ type: "queue.added", sessionId, queueId, text: command.command, attachments: [], shell: true, ...local, ...(command.messageId ? { messageId: command.messageId } : {}), origin, ...(program ? { program } : {}) }))
        if (stored) return stored
        queue.push({ queueId, text: command.command, attachments: [], shell: true, ...local, ...(command.messageId ? { messageId: command.messageId } : {}) })
        held = false
        emitQueue()
        settleIdle()
        return { ok: true, result: { queueId } }
      }
      case "queue.promote": {
        if (options.cancelledQueueIds) dropShown()
        const index = queue.findIndex((entry) => entry.queueId === command.queueId)
        const handed = index < 0 ? sent.find((each) => each.entry.queueId === command.queueId) : undefined
        if (handed && active && active.turnId === handed.turnId && !active.cancelBy && !active.interruptReason) {
          // Already written to the engine, waiting for its running tool: sending it now stops that turn, and the message comes back
          // first (onEngineDone puts unread messages back) to start a turn of its own.
          // Paused: the running turn is left to finish, as an ordinary promotion does; the message only moves first.
          handed.entry.alone = true
          sent.splice(sent.indexOf(handed), 1)
          sent.unshift(handed)
          emitQueue()
          if (!paused && !handed.entry.notice) cancel(active, "promotion")
          return { ok: true }
        }
        if (index < 0) return { ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" }
        const [entry] = queue.splice(index, 1)
        if (entry) {
          queue.splice(firstNoticePlace(entry), 0, { ...entry, alone: true })
        }
        held = false
        emitQueue()
        if (active && !paused && !active.cancelBy && !active.interruptReason && !entry?.notice) {
          // An engine that takes the message mid-turn keeps what the turn started running; the message's own turn follows this one.
          const plain = entry && !entry.shell && !entry.compact && fits(entry, active) && !entry.notice
          if (active.handedOff) {} else if (plain && active.phase === "turn" && active.sendNow?.({ text: entry.text, attachments: entry.attachments })) active.handedOff = true
          else cancel(active, "promotion")
        } else settleIdle()
        return { ok: true }
      }
      case "queue.remove": {
        const index = queue.findIndex((entry) => entry.queueId === command.queueId)
        if (index < 0) return { ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" }
        queue.splice(index, 1)
        emitQueue()
        options.onQueueRemoved?.(command.queueId)
        settleIdle()
        return { ok: true }
      }
      case "queue.reorder": {
        const from = queue.findIndex((entry) => entry.queueId === command.queueId)
        if (from < 0) return { ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" }
        const last = queue.length - 1
        const wanted = command.to === "up" ? from - 1 : command.to === "down" ? from + 1 : command.to === "top" ? 0 : command.to === "bottom" ? last : command.to
        const to = Math.max(0, Math.min(last, wanted))
        if (to !== from) {
          const [entry] = queue.splice(from, 1)
          queue.splice(to, 0, entry!)
          yielding = undefined
          emitQueue()
        }
        return { ok: true, result: { position: to } }
      }
      case "queue.edit": {
        const entry = queue.find((candidate) => candidate.queueId === command.queueId)
        if (!entry) return { ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" }
        if (!editable(entry)) return { ok: false, code: "invalid_command", message: "[ACTOR]: this queued entry cannot be edited" }
        entry.text = command.text
        emit({ type: "queue.edited", sessionId, queueId: entry.queueId, text: command.text, byClientId: command.clientId })
        emitQueue()
        return { ok: true }
      }
      case "queue.steer": {
        const entry = queue.find((candidate) => candidate.queueId === command.queueId)
        if (!entry) return { ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" }
        if (kindOf(entry) !== "message") return { ok: false, code: "invalid_command", message: "[ACTOR]: only a queued message can be steered" }
        if (!active) {
          // Nothing running: steering is sending now.
          queue.splice(queue.indexOf(entry), 1)
          queue.unshift({ ...entry, alone: true })
          held = false
          emitQueue()
          settleIdle()
          return { ok: true, result: { steered: false } }
        }
        if (!steerable()) {
          entry.delivery = "queue"
          emitQueue()
          return { ok: true, result: { steered: false } }
        }
        entry.delivery = "steer"
        placeSteered(entry)
        held = false
        emitQueue()
        return { ok: true, result: { steered: true } }
      }
      case "queue.list":
        return { ok: true, result: { held, paused, entries: [
          ...sent.map(({ entry }) => ({ queueId: entry.queueId, kind: kindOf(entry), text: entry.text, ...(entry.displayText !== undefined ? { displayText: entry.displayText } : {}), attachments: entry.attachments.length, editable: false, delivery: "steer" as const, handed: true as const })),
          ...queue.map((entry) => ({ queueId: entry.queueId, kind: kindOf(entry), text: entry.compact ? "" : entry.text, ...(entry.displayText !== undefined ? { displayText: entry.displayText } : {}), attachments: entry.attachments.length, editable: editable(entry), ...(entry.delivery ? { delivery: entry.delivery } : {}) })),
        ] } }
      case "turn.cancel": {
        if (!active || active.turnId !== command.turnId) {
          return { ok: false, code: "target_mismatch", message: "[ACTOR]: turn is not active" }
        }
        if (active.cancelBy || active.interruptReason) return { ok: true, result: { alreadyStopping: true } }
        held = true
        heldSinceRestart = false
        cancel(active, "user", command.spareAgents === true, cancelledBy)
        return { ok: true }
      }
      case "request.resolve": {
        const resolve = active?.pending.get(command.requestId)
        if (!active || !resolve) {
          return { ok: false, code: "request_already_resolved", message: "[ACTOR]: request is not pending" }
        }
        const decision = command.decision
        const plan = active.plans.get(command.requestId)
        if (decision.kind === "plan_review" && !plan) return { ok: false, code: "target_mismatch", message: "[ACTOR]: this request is not a plan review" }
        if (plan && decision.kind === "answer") return { ok: false, code: "invalid_command", message: "[ACTOR]: a plan review needs a review decision" }
        if ((plan?.phase === "plan" || decision.kind === "plan_review" && decision.markdown && isPlanningOnlyPacket(decision.markdown)) && (decision.kind === "approve" || decision.kind === "plan_review" && decision.action === "apply")) return { ok: false, code: "invalid_command", message: "[ACTOR]: this packet permits planning only; accept without applying" }
        const review = decision.kind === "plan_review" ? decision : plan ? { kind: "plan_review" as const, action: decision.kind === "approve" ? "apply" as const : "reject" as const, ...(decision.kind === "deny" && decision.reason ? { reason: decision.reason } : {}) } : undefined
        const questions = active.questions.get(command.requestId)
        if (questions && decision.kind !== "deny") {
          if (decision.kind !== "answer" || !decision.answers || decision.answers.length !== questions.length || decision.answers.some((answers, i) => {
            const question = questions[i]!
            return (!question.multiple && answers.length > 1) || new Set(answers).size !== answers.length || (question.custom === false && answers.some((answer) => !question.options.some((option) => option.label === answer)))
          })) return { ok: false, code: "invalid_command", message: "[ACTOR]: answers must match the questions in order" }
        }
        active.pending.delete(command.requestId)
        active.questions.delete(command.requestId)
        active.plans.delete(command.requestId)
        emit({
          type: "server.request.resolved",
          sessionId,
          requestId: command.requestId,
          resolution: review ? review.action === "close" ? "abandoned" : review.action === "reject" ? "denied" : review.action === "edit" ? "answered" : "approved" : decision.kind === "approve" ? "approved" : decision.kind === "deny" ? "denied" : "answered",
          ...(review ? { planReview: { ...review, destination: review.destination ?? plan!.destination } } : {}),
          byClientId: command.clientId,
        })
        // Do not trust an attribute of the wire decision, even from an internal caller.
        if (!review && decision.kind === "approve" && attended && decision.scope === "once") resolve({ ...decision, localDecision: true })
        else resolve(review ?? decision)
        if (active.pending.size === 0) {
          setForeground("generating")
          // A message queued while the approval waited could not be taken then: the engine asks again now that the tool runs.
          if (queue.length) tellEngineQueued()
        }
        return { ok: true }
      }
      case "session.compact": {
        if (waiting() >= MAX_QUEUE_ENTRIES) return queueFull()
        const queueId = ids("queue")
        const extra = {
          ...(command.instructions ? { instructions: command.instructions } : {}),
          ...(command.model ? { selection: { model: command.model } } : {}),
        }
        queue.push({ queueId, text: "", attachments: [], compact: true, ...extra })
        emit({ type: "queue.added", sessionId, queueId, text: "", attachments: [], compact: true, ...extra })
        held = false
        emitQueue()
        settleIdle()
        return { ok: true, result: { queueId } }
      }
      case "session.permission.set": {
        // The user's own choice stands, plan mode included.
        modeBeforeReview = undefined
        if (command.mode === permissionMode) return { ok: true }
        permissionMode = command.mode
        emit({ type: "session.permission", sessionId, mode: command.mode, byClientId: command.clientId })
        return { ok: true }
      }
      case "session.compaction.set": {
        if (!active || active.turnId !== command.turnId || active.phase !== "compaction" || !active.compaction || active.abort.signal.aborted) return { ok: false, code: "target_mismatch", message: "[ACTOR]: compaction is no longer active" }
        if (active.compaction.followUp === command.text) return { ok: true }
        active.compaction.followUp = command.text
        compactionUpdated(active, "writing")
        return { ok: true }
      }
    }
  }

  function onInterrupt(reason: InterruptReason, cause?: InterruptCause) {
    held = true
    heldSinceRestart = false
    if (!active || active.cancelBy || active.interruptReason) return settleIdle()
    active.interruptReason = reason
    if (cause) active.interruptCause = cause
    stopTurn(active)
  }

  /**
   * Starts a steering turn when nothing else wants the session: no turn running, nothing queued (queued messages always
   * go first), and not held by a user cancel or an interrupt, unless the steering is `force` (and then only with an empty queue).
   * An `afterRestart` steering goes ahead of a queue the restart restored and releases it: those messages follow it.
   */
  function onSteer(steering: Steering): boolean {
    const ahead = steering.afterRestart === true && held && heldSinceRestart
    if (active || paused || (queue.length > 0 && !ahead) || (held && !steering.force && !ahead)) return false
    held = false
    start({ queueId: ids("queue"), text: steering.text, attachments: [], steer: { label: steering.label, meta: steering.meta } })
    return true
  }

  function handleMessage(message: Message) {
    switch (message.kind) {
      case "command": {
        // A command always gets its answer: one that throws is refused instead of leaving its caller waiting.
        let result: ActorResult
        try {
          result = onCommand(message.command, message.authorityText, message.origin, message.cancelledBy, message.attended, message.program)
        } catch (error) {
          result = { ok: false, code: "internal", message: `[ACTOR]: ${error instanceof Error ? error.message : String(error)}` }
        }
        return message.reply(result)
      }
      case "interrupt":
        onInterrupt(message.reason, message.cause)
        return message.reply()
      case "engine.event":
        return onEngineEvent(message.turnId, message.event)
      case "agent.event":
        return onAgentEvent(message.turnId, message.event)
      case "engine.request":
        return onEngineRequest(message.turnId, message.request, message.resolve)
      case "engine.done":
        return onEngineDone(message.turnId, message.phase, message.outcome)
      case "engine.permission":
        // Only the live turn may change the mode; a late request from a finished turn is dropped.
        if (!isLive(message.turnId) || message.mode === permissionMode) return
        modeBeforeReview = message.mode === "plan" ? permissionMode : undefined
        permissionMode = message.mode
        emit({ type: "session.permission", sessionId, mode: message.mode })
        return
      case "engine.request.cancel": {
        if (!active || active.turnId !== message.turnId) return
        const resolve = active.pending.get(message.requestId)
        if (!resolve) return
        active.pending.delete(message.requestId)
        active.questions.delete(message.requestId)
        active.plans.delete(message.requestId)
        emit({ type: "server.request.resolved", sessionId, requestId: message.requestId, resolution: "abandoned" })
        resolve({ kind: "abandoned" })
        if (!active.pending.size && foreground === "waiting_approval") setForeground("generating")
        return
      }
      case "notice": {
        // The same notice again while it still waits (one per subject, rewritten as its subject changes): its text is replaced in place.
        const queuedNotice = message.queueId && !message.idleOnly && !message.recordOnly ? queue.find((entry) => entry.queueId === message.queueId && entry.notice) : undefined
        if (queuedNotice) {
          yielding?.delete(queuedNotice)
          queuedNotice.text = message.text
          emit({ type: "queue.edited", sessionId, queueId: queuedNotice.queueId, text: message.text })
          emitQueue()
          return message.reply(queuedNotice.queueId)
        }
        // A full queue takes no more notices: the daemon hears `undefined`, as for a notice that could not wait.
        if ((message.idleOnly && (active || held || paused || queue.length)) || waiting() >= MAX_QUEUE_ENTRIES) return message.reply(undefined)
        // Queued like a message but never clears `held`: after a user cancel it waits for the user (FC-13).
        const queueId = message.queueId ?? ids("queue")
        // A notice nobody waits on that asks to join the running turn keeps its place in the queue, and stays a plain notice when the
        // turn cannot take it: a turn that ends before its next boundary leaves the order and the policy a queued notice always had.
        const joins = message.delivery === "steer" && message.rides === true
        // A notice with turn options of its own (a remote client's limits) runs as its own turn: it never steers into one that has others.
        const ownTurn = !message.recordOnly && message.turnOptions !== undefined && Object.keys(message.turnOptions).length > 0
        const delivery: QueueDelivery | undefined = ownTurn ? (message.delivery ? "queue" : undefined) : message.delivery === "steer" ? (active ? (steerable() ? "steer" : joins ? undefined : "queue") : undefined) : message.delivery
        // A recorded notice is a turn with `noReply`: shown and kept like any notice, never answered by a model.
        const recorded = message.recordOnly ? { turnOptions: { noReply: true as const } } : ownTurn ? { turnOptions: message.turnOptions } : {}
        const entry: QueueEntry = { queueId, text: message.text, attachments: [], notice: true, ...recorded, ...(delivery ? { delivery } : {}), ...(message.rides ? { rides: true as const, at: options.clock.now() } : message.peerReply ? { reply: true as const, at: options.clock.now() } : {}), ...(message.unless ? { unless: message.unless } : {}) }
        if (!entry.rides && !entry.turnOptions && !entry.unless && message.delivery !== "steer") (yielding ??= new WeakMap()).set(entry, { passes: 0, reply: message.peerReply === true })
        if (delivery === "steer" && !joins) placeSteered(entry)
        else queue.push(entry)
        emit({ type: "queue.added", sessionId, queueId, text: message.text, attachments: [], notice: true, ...recorded })
        emitQueue()
        tellEngineQueued({ notice: true })
        settleIdle()
        return message.reply(queueId)
      }
      case "steer":
        return message.reply(onSteer(message.steering))
      case "compact.idle": {
        // Only a session nothing else wants: a message or a turn that got here first wins, and a hold (user cancel, restart) stays as it is.
        if (active || queue.length > 0 || paused) return message.reply(false)
        start({ queueId: ids("queue"), text: "", attachments: [], compact: true, idle: true })
        return message.reply(true)
      }
      case "pause": {
        const changed = paused !== message.paused
        paused = message.paused
        // Resuming also releases a user-cancel or restart hold: it is the user's explicit "go on".
        if (!paused && !message.keepHeld) held = false
        if (changed) options.onPause?.(paused)
        if (!paused) settleIdle()
        else if (!active && queue.length > 0) setForeground("queued")
        return message.reply(paused)
      }
      case "restart.release": {
        // Only the hold a restored queue starts with: a pause, a cancel or an interrupt since then stays.
        if (!held || !heldSinceRestart || paused) return message.reply(false)
        held = false
        heldSinceRestart = false
        settleIdle()
        return message.reply(true)
      }
      case "engine.queue": {
        const turn = active
        // Send now already delivered the message; its queued entry must survive the interrupted tool's result for the adopted turn.
        if (turn?.handedOff) return message.reply(undefined)
        // Never bypass a held queue. Only the main agent's own open steps hold a message back: a sub-agent's tools run in its thread.
        // An engine that holds the message until its tools' results (`whileTools`) may take it while they run; an approval still waits.
        if (!isLive(message.turnId) || !turn || turn.phase !== "turn" || held || paused || turn.pending.size || (!message.whileTools && turn.openItems.size > turn.agentOpen.size)) return message.reply(undefined)
        // After its answer, such a turn is done: the next message gets a turn of its own (and no selection made for another one).
        if (turn.alone && message.userOnly) return message.reply(undefined)
        dropShown()
        const another = (candidate: QueueEntry) => turn.owes !== undefined && (sender(candidate) ?? turn.owes) !== turn.owes
        // A steered message goes first; otherwise the policy decides, and a message marked `queue` always waits for the response.
        const steered = queue.find((candidate) => candidate.delivery === "steer" && !another(candidate))
        // A notice marked `queue`, or from another sender than the one this turn owes, waits for its own turn; the answers behind it do not.
        const ready = queue.findIndex((candidate) => !(candidate.notice && candidate.delivery === "queue" || another(candidate)))
        // So does a message of the person's, or of the sender this turn owes, when all that is ahead of it are other senders' held back here.
        const passes = ready > 0 && (!queue[ready]!.notice || turn.owes !== undefined && sender(queue[ready]!) === turn.owes) && queue.slice(0, ready).every((ahead) => another(ahead) && ahead.delivery !== "queue")
        const next = ready > 0 && !queue[ready]!.reply && !passes ? undefined : queue[ready]
        const first = steered ?? (options.queueMode?.() === "after-tools" && next?.delivery !== "queue" ? next : undefined)
        // Shell, compaction and another model, agent or turn options need their own turn.
        // After an answer without tools (`userOnly`) only the user's own message joins: a notice then gets its own turn, once the answer ended.
        const entry = first && !first.shell && !first.compact && fits(first, turn) && !(message.userOnly && (first.notice || first.rides)) ? first : undefined
        // A notice kept outside the queue joins when no message of the user's is due at this boundary (that one goes alone, first).
        // Neither a notice that rides nor an answer this session asked for changes what the turn may do.
        const context = (candidate: QueueEntry) => candidate.rides || candidate.reply
        // Another session's message or answer handed over while the tools run goes alone: it comes back to the queue if the engine drops it unread.
        const handed = message.whileTools && entry?.notice && !entry.rides
        const outside = !message.userOnly && !handed && (!entry || context(entry)) && steerable() ? options.waitingNotice?.() : undefined
        if (!entry && !outside) return message.reply(undefined)
        turn.owes ??= entry && sender(entry)
        const itemId = entry?.messageId ?? ids("item")
        // Notices about the session's own background work that wait together are one message, in the order they arrived (what fits in one).
        const batch: Array<{ text: string; at: number; queued?: QueueEntry }> = (entry ? (entry.rides ? queue.filter((candidate) => candidate.rides) : entry.reply && !handed ? repliesFrom(queue.indexOf(entry), turn) : [entry]) : []).map((queued) => ({ text: queued.text, at: queued.at ?? 0, queued }))
        if (outside) batch.push({ text: outside.text, at: outside.at })
        // Answers keep the queue's order, which the user may have changed.
        if (!entry?.reply) batch.sort((a, b) => a.at - b.at)
        const taken: typeof batch = []
        let text = ""
        for (const each of batch) {
          if (taken.length && text.length + each.text.length + 2 > MAX_INLINE_TEXT) break
          text += `${taken.length ? "\n\n" : ""}${each.text}`
          taken.push(each)
        }
        const joined = outside && taken.some((each) => !each.queued) ? outside : undefined
        const authority = !entry || context(entry) ? undefined : { sourceId: itemId, text: entry.authorityText ?? entry.text, ...(entry.notice ? { synthetic: true } : {}) }
        // The user's own message, or another session's, taken while the tools run: it shows as steering until the model reads it (`read`).
        if (message.whileTools && entry && !entry.rides && !joined && taken.length === 1) {
          const queueId = entry.queueId
          queue.splice(queue.indexOf(entry), 1)
          sent.push({ entry, turnId: turn.turnId, itemId, text })
          emitQueue()
          return message.reply({ text, attachments: entry.attachments, ...(authority ? { authority } : {}), read: (started) => post({ kind: "engine.read", queueId, started }) })
        }
        // In the log under its own queue id first: whoever kept it finds it there after a crash and does not send it again.
        if (joined) emit({ type: "queue.added", sessionId, queueId: joined.queueId, text: joined.text, attachments: [], notice: true })
        emit({ type: "item.started", sessionId, turnId: turn.turnId, itemId, kind: "user_message", meta: !entry || entry.notice ? { notice: true } : { queueId: entry.queueId } })
        emit({ type: "item.completed", sessionId, itemId, status: "ok", text, ...(entry?.authorityText !== undefined ? { authorityText: entry.authorityText } : {}), ...(entry?.attachments.length ? { attachments: entry.attachments } : {}) })
        for (const each of taken) if (each.queued) queue.splice(queue.indexOf(each.queued), 1)
        emitQueue()
        joined?.taken()
        // Such a notice reports work this turn's session started, like a tool result: it carries no authority, so the turn keeps the one it has.
        return message.reply({ text, attachments: entry?.attachments ?? [], ...(authority ? { authority } : {}) })
      }
      case "engine.read": {
        const each = sent.find((candidate) => candidate.entry.queueId === message.queueId)
        if (!each) return
        if (message.started) showRead(each)
        else {
          // The engine dropped it unread: it waits in the queue again, first, for the next boundary or turn.
          sent.splice(sent.indexOf(each), 1)
          queue.splice(firstNoticePlace(each.entry), 0, each.entry)
        }
        emitQueue()
        if (!message.started) settleIdle()
        return
      }
    }
  }

  scope.onDispose(() => {
    disposed = true
    active?.abort.abort()
    for (const resolve of active?.pending.values() ?? []) resolve({ kind: "abandoned" })
    // Every message still in the mailbox is answered as a disposed actor answers it: a command left unanswered would hang its sender.
    const left = mailbox.splice(0)
    for (const message of left) post(message)
  })

  if (queue.length > 0) setForeground("queued")

  return {
    sessionId,
    /** `attended`: the daemon saw it typed in the user's own local terminal (`TurnInput.authority.attended`). `program`: sent with a token no person types with. */
    handle(command: ActorCommand, authorityText?: string, origin?: SessionOrigin, attended?: boolean, program?: boolean) {
      return new Promise<ActorResult>((reply) => post({ kind: "command", command, ...(authorityText !== undefined ? { authorityText } : {}), ...(origin ? { origin } : {}), ...(attended ? { attended: true as const } : {}), ...(program ? { program: true as const } : {}), reply }))
    },
    /** A `turn.cancel` another session asked for (`threads` interrupt): the same cancel and hold, and `turn.cancelled` names that session. */
    cancelFrom(command: Extract<ActorCommand, { type: "turn.cancel" }>, cancelledBy: CancelAuthor) {
      return new Promise<ActorResult>((reply) => post({ kind: "command", command, cancelledBy, reply }))
    },
    interrupt(reason: InterruptReason, cause?: InterruptCause) {
      return new Promise<void>((reply) => post({ kind: "interrupt", reason, ...(cause ? { cause } : {}), reply }))
    },
    /**
     * Pause (true) or resume (false): a paused session finishes its running turn and then starts nothing until resumed. `keepHeld`:
     * resuming leaves a user cancel's or an interrupt's hold as it is (a restart's wait letting go of its own pause).
     */
    pause(value: boolean, keepHeld = false) {
      return new Promise<boolean>((reply) => post({ kind: "pause", paused: value, ...(keepHeld ? { keepHeld } : {}), reply }))
    },
    /** Lets the queue a restart restored go on, in order; false when nothing was held that way (or a pause, cancel or interrupt holds it now). */
    releaseRestoredHold() {
      return new Promise<boolean>((reply) => post({ kind: "restart.release", reply }))
    },
    /**
     * A system notice the agent should answer (a background task finished). It starts a turn when the
     * session is free, waits behind a running turn, and after a user cancel stays queued until the user acts.
     * `delivery: "steer"`: a running turn that can take it reads it after its next tool result instead; a turn that ends first leaves it queued.
     * `rides`: nobody waits on a reply to it, so after a cancel it goes with the user's next message instead of taking a turn first;
     * steered, it keeps its place in the queue, joins together with the others like it as one message, and leaves the turn's authority as it is.
     * `unless`: asked just before the notice would be read; true means the model already has its news (it read the task's exit itself), and the notice is dropped.
     * The `queueId` of a notice that still waits in the queue replaces that notice's text in place (its place and delivery stay).
     */
    /** Another session's answer to this one: it follows the queue policy like a message, and joins a running turn without changing its authority. */
    peerReply(text: string) {
      return new Promise<QueueId | undefined>((reply) => post({ kind: "notice", text, peerReply: true, reply }))
    },
    notify(text: string, queueId?: QueueId, idleOnly = false, delivery?: "queue" | "steer", rides = false, unless?: () => boolean, turnOptions?: TurnInput["turnOptions"]) {
      return new Promise<QueueId | undefined>((reply) => post({ kind: "notice", text, ...(queueId ? { queueId } : {}), ...(idleOnly ? { idleOnly } : {}), ...(delivery ? { delivery } : {}), ...(rides ? { rides } : {}), ...(unless ? { unless } : {}), ...(turnOptions ? { turnOptions } : {}), reply }))
    },
    /**
     * A system notice nobody answers (the PR reviewer's news): it is shown in the transcript and stored like `notify`'s, in order with
     * the queue, but its turn carries `noReply`, so no model is called; the native engine also keeps it in the history the model reads
     * next. `idleOnly` as for `notify`: a busy, held or paused session refuses it (`undefined`) and the caller offers it again later.
     */
    record(text: string, idleOnly = false) {
      return new Promise<QueueId | undefined>((reply) => post({ kind: "notice", text, recordOnly: true, ...(idleOnly ? { idleOnly } : {}), reply }))
    },
    /**
     * A turn the daemon starts on its own to steer the agent (a goal's continuation): shown in the transcript as a thin
     * marker, never queued. True when it started; false when the session was busy, had queued messages or was held, so
     * the caller tries again when the next turn ends.
     */
    steer(steering: Steering) {
      return new Promise<boolean>((reply) => post({ kind: "steer", steering, reply }))
    },
    /**
     * A compaction the daemon starts on its own in an idle session (before the provider's prompt cache expires): a turn of its
     * own, like `/compact`, but never queued. True when it started; false when a turn runs, something is queued or the session is
     * paused. A message sent while it runs waits behind it, as behind any compaction.
     */
    /** An item of an engine's background sub-agent that reports after its turn ended (see `onAgentEvent`). */
    agentEvent(turnId: TurnId, event: EngineEvent) {
      post({ kind: "agent.event", turnId, event })
    },
    compactIdle() {
      return new Promise<boolean>((reply) => post({ kind: "compact.idle", reply }))
    },
    /** A handed message is still pending until the engine confirms reading it. */
    hasDelivery(queueId: QueueId) {
      return sent.some(({ entry }) => entry.queueId === queueId) || queue.some((entry) => entry.queueId === queueId)
    },
    snapshot() {
      return {
        foreground,
        turnId: active?.turnId,
        /** The turn was cancelled and has ended for the user; its engine has not stopped yet. */
        stopping: active?.cancelBy !== undefined,
        phase: active?.phase,
        queue: queue.map((entry) => entry.queueId),
        held,
        paused,
        permissionMode,
        openItems: active?.openItems.size ?? 0,
        pendingRequests: active?.pending.size ?? 0,
        /** Messages posted and not handled yet: an actor with any is not idle, whatever its state says. */
        mailbox: mailbox.length,
      }
    },
  }
}
export type SessionActor = ReturnType<typeof createSessionActor>
