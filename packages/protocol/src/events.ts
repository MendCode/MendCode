import { ContinuitySummary } from "./continuity"
import { HuddleMessage } from "./huddle"
import { AHEAD_DISCARD_REASONS } from "./compaction-ahead-data"
import { z } from "zod"
import { AttachmentDescription, TranscriptMetadata } from "./session-transfer"
import { PlanReview, PlanReviewReply } from "./plan-review"
import { PermissionContext } from "./interaction-http"
import { QuestionBatch } from "./questions"
import { RequestProfile } from "./support"
import { ModelChoice } from "./queries"
import { AsideThread, SidebarSpec } from "./sidebar"
import { BlobRef, ClientId, ItemId, JobId, MemoryId, QueueId, RequestId, SessionId, TurnId } from "./ids"
import { ErrorCode, ForegroundState, ItemKind, ItemStatus, JobState, JobType, MAX_INLINE_TEXT, MAX_JOINED_QUEUE_ENTRIES, MAX_QUEUE_ENTRIES, PermissionMode, QueueDelivery, QueueEntryKind, SessionOrigin, TurnOptions } from "./states"
import { Goal, GoalBy, GoalChange } from "./goals"
import { UsageLimitState } from "./usage-limit"
import { Loop } from "./loops"
import { WorkflowSummary } from "./workflows"
import { DreamRun } from "./dream"
import { RenderNode } from "./render"
import { TuiProfilePatch } from "./tui"
import { ReviewSnapshot } from "./review"
import { TuiRequest } from "./tui-actions"
import { lazySchema } from "./lazy"
import { SessionDraft, SessionLifecycle } from "./session-lifecycle"
import { SessionLater } from "./session-place"

const InlineText = z.string().max(MAX_INLINE_TEXT)

/**
 * Session-scoped events share one contiguous `seq` per session (I4).
 * Payloads are small deltas; full snapshots are never embedded (oc#33356, FC-36).
 */
const sessionBase = {
  sessionId: SessionId,
  seq: z.number().int().positive(),
  at: z.number().int().nonnegative(),
}

export const SessionCreated = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("session.created"),
  directory: z.string().min(1).max(4096),
  title: z.string().max(200),
  parentId: SessionId.optional(),
  imported: z.strictObject({ sourceSessionId: z.string().min(1).max(200), truncated: z.boolean(), sanitized: z.boolean() }).optional(),
  /** Who created the session; absent on sessions made before it was recorded. */
  origin: SessionOrigin.optional(),
}))

/** Full content of a queued message, so the queue survives a daemon restart (FC-08). */
export const QueueAdded = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("queue.added"),
  queueId: QueueId,
  text: InlineText,
  attachments: z.array(BlobRef).max(32),
  /** A queued manual compaction (/compact) instead of a user message. */
  compact: z.literal(true).optional(),
  /** With `compact`: what the summary should focus on. */
  instructions: z.string().min(1).max(8_000).optional(),
  /** A notice from the system (a background task finished), not typed by the user; the agent answers it like a message. */
  notice: z.literal(true).optional(),
  /** The user's own `!command`: runs in the shell without a model call. `text` is the command. */
  shell: z.literal(true).optional(),
  /** With `shell`: `!!command`, whose output is not added to the model's history. */
  local: z.literal(true).optional(),
  messageId: ItemId.optional(),
  /** The original user request when an extension expanded or rewrote `text`. */
  authorityText: InlineText.optional(),
  selection: z.strictObject({ model: z.lazy(() => ModelChoice).optional(), agent: z.string().min(1).max(100).optional() }).optional(),
  displayText: InlineText.optional(),
  turnOptions: TurnOptions.optional(),
  /** Who sent a message or ran a `!command` (set by the daemon). Absent on older rows; a notice or a compaction is the daemon's own. */
  origin: SessionOrigin.optional(),
  /** With origin `tui`: it came through a token no person types with (an HTTP client, a bot). */
  program: z.literal(true).optional(),
}))

export const QueueChanged = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("queue.changed"),
  queue: z.array(z.strictObject({ queueId: QueueId, preview: z.string().max(200), attachments: z.number().int().nonnegative(), kind: QueueEntryKind.optional(), delivery: QueueDelivery.optional(), /** Already written to the engine, waiting for its running tool: it can no longer be dropped or edited. */ handed: z.literal(true).optional() })).max(MAX_QUEUE_ENTRIES),
}))

/** A queued message's text was replaced in place; the entry keeps its place, id and attachments. Persisted, so the edit survives a restart. */
export const QueueEdited = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("queue.edited"),
  queueId: QueueId,
  text: InlineText,
  byClientId: ClientId.optional(),
}))

export const ForegroundStateChanged = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("foreground.state"),
  state: ForegroundState,
  turnId: TurnId.optional(),
}))

export const TurnStarted = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.started"),
  turnId: TurnId,
  queueId: QueueId,
  /** Further queued messages that started with `queueId` in this same turn (each keeps its own user message item). */
  joinedQueueIds: z.array(QueueId).max(MAX_JOINED_QUEUE_ENTRIES).optional(),
  importedMetadata: TranscriptMetadata.optional(),
}))

/** Every queued entry a `turn.started` carries: its own `queueId` first, then the messages that joined it. */
export function startedQueueIds(event: { queueId: QueueId; joinedQueueIds?: readonly QueueId[] | undefined }): QueueId[] {
  return [event.queueId, ...(event.joinedQueueIds ?? [])]
}

export const TurnCompleted = lazySchema(() => z.strictObject({ ...sessionBase, type: z.literal("turn.completed"), turnId: TurnId }))

/** Only deliberate cancels. Connection/sleep loss is `turn.interrupted`, never a user cancel (FC-15). */
export const TurnCancelled = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.cancelled"),
  turnId: TurnId,
  by: z.enum(["user", "promotion"]),
  /** The session whose `threads` interrupt cancelled the turn; absent when the user cancelled it themselves. */
  cancelledBy: z.strictObject({ sessionId: SessionId, title: z.string().max(200) }).optional(),
}))

export const TurnInterrupted = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.interrupted"),
  turnId: TurnId,
  reason: z.enum(["restart", "transport", "stream_idle"]),
  /** Why the daemon ended the turn: its own orderly stop, so the next start resumes it (an Esc or an error never carries this). */
  cause: z.literal("daemon_shutdown").optional(),
}))

export const OPENAI_SHORT_PAUSE = "OpenAI requested a short pause; not the weekly quota"
export const OPENAI_LIMIT_NEAR = "OpenAI short request limit is near"

/** The engine is waiting to retry a failed model call (rate limit, 5xx, stalled stream); the turn is still running. */
export const TurnRetrying = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.retrying"),
  turnId: TurnId,
  /** 1 for the first retry. */
  attempt: z.number().int().min(1),
  /** When the next attempt starts (ms since epoch). */
  nextAt: z.number(),
  message: z.string().max(500),
  /** Set while the connection itself is down (offline, asleep): when the current run of network failures began. */
  offlineSince: z.number().optional(),
}))

export const TurnFailed = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.failed"),
  turnId: TurnId,
  error: z.strictObject({ code: z.string().max(64), message: z.string().max(4000) }),
}))

/**
 * The user undid this turn (`session.undo`): its items are hidden from the transcript and from the model's history.
 * The log stays append-only; `turn.restored` (`session.redo`) brings the turn back.
 */
export const TurnReverted = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.reverted"),
  turnId: TurnId,
  byClientId: ClientId.optional(),
}))

export const TurnRestored = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("turn.restored"),
  turnId: TurnId,
  byClientId: ClientId.optional(),
}))

export const ItemStarted = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("item.started"),
  turnId: TurnId,
  itemId: ItemId,
  kind: ItemKind,
  /** Small descriptive metadata only (tool name, short title). Never full content. */
  meta: z.record(z.string(), z.union([z.string().max(1000), z.number(), z.boolean()])).optional(),
}))

export const ItemDelta = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("item.delta"),
  itemId: ItemId,
  text: InlineText,
  /** A tool call whose input the model is still writing (a whole file, a long script): how much it has written; `done` once the input is whole and the tool runs. */
  input: ToolInputProgress.optional(),
}))

export const ToolInputProgress = lazySchema(() => z.strictObject({ chars: z.number().int().nonnegative(), lines: z.number().int().nonnegative(), done: z.boolean().optional() }))
export type ToolInputProgress = z.infer<typeof ToolInputProgress>

export const ItemCompleted = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("item.completed"),
  itemId: ItemId,
  status: ItemStatus,
  /** Final text when it fits inline; otherwise `blob` holds the content and `text` a truncated preview. */
  text: InlineText.optional(),
  /** Redacted native tool arguments for transcript exports; absent on older events. */
  toolInput: z.string().max(4000).optional(),
  blob: BlobRef.optional(),
  /** User message attachments; the store keeps a reference so blob GC never deletes them. */
  attachments: z.array(BlobRef).max(32).optional(),
  /** How a tool call's result is drawn (renderSpec@1); clients fall back to `text` when they cannot. */
  render: RenderNode.optional(),
  /** Small facts about a tool call's result for display (exit code, duration, a sub-agent's tool calls). */
  meta: z
    .record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()]))
    .refine((meta) => Object.keys(meta).length <= 16, "at most 16 meta fields")
    .optional(),
  /** Original user authority, independent of extension-expanded display text. */
  authorityText: InlineText.optional(),
  /** Descriptions retained by transcript imports; these do not claim a local blob exists. */
  attachmentDescriptions: z.array(AttachmentDescription).max(32).optional(),
}))

export const ServerRequest = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("server.request"),
  requestId: RequestId,
  turnId: TurnId,
  kind: z.enum(["approval", "question"]),
  title: z.string().max(500),
  detail: InlineText,
  /** For a tool approval: the tool call's item (its card), the tool name and what it may do. */
  itemId: ItemId.optional(),
  tool: z.string().max(200).optional(),
  permission: z.enum(["read", "write", "execute"]).optional(),
  /** For a question: up to 9 choices (the answer is still text; the user may type their own), and multi-select. */
  options: z.array(z.strictObject({ label: z.string().min(1).max(120), description: z.string().max(300).optional() })).max(9).optional(),
  multiple: z.boolean().optional(),
  questions: QuestionBatch.optional(),
  async: z.boolean().optional(),
  planReview: PlanReview.optional(),
  permissionContext: PermissionContext.optional(),
  /** The engine itself flagged this call as dangerous although the session is in full access: only "allow once" and "reject" apply (never "always"), and an unattended `--approve` run rejects it. */
  engineFlagged: z.literal(true).optional(),
}))

/** The first resolution wins; later answers from other clients are rejected (FC-12). */
export const ServerRequestResolved = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("server.request.resolved"),
  requestId: RequestId,
  resolution: z.enum(["approved", "denied", "answered", "abandoned"]),
  byClientId: ClientId.optional(),
  planReview: PlanReviewReply.optional(),
}))

export const SessionPermissionChanged = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("session.permission"),
  mode: PermissionMode,
  byClientId: ClientId.optional(),
}))

/**
 * The session's goal changed (docs/goals.md): every change carries the whole goal as it is now, so a client needs no
 * history to show it. `cleared` carries the goal's last state and means the session has none now. `progress` is usage
 * moving and draws no card. Not tied to a turn: a goal outlives the turns that work on it.
 */
export const GoalChanged = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("goal.changed"),
  change: GoalChange,
  goal: Goal,
  by: GoalBy.optional(),
  /** Short human reason for a status change or a stall ("token budget reached", "the turn failed: …"). */
  reason: z.string().max(500).optional(),
}))

/**
 * The turn's provider usage limit changed (docs/usage-limit.md). Every event carries the whole pause as it is now: a
 * client shows the bar for the last event of a session while its state is open (`paused`, `scheduled`, `snoozed`,
 * `ready`). Written by the daemon only.
 */
export const UsageLimitChanged = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("usage.limit"),
  turnId: TurnId.optional(),
  state: UsageLimitState,
  provider: z.string().min(1).max(64).optional(),
  message: z.string().max(500),
  resetsAt: z.number().int().nonnegative().optional(),
  by: z.enum(["system", "user"]),
}))

/** One model call's token usage. The store folds it into usage projections in the same transaction. */
export const UsageRecorded = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("usage.recorded"),
  turnId: TurnId,
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  reasoning: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheWrite: z.number().int().nonnegative(),
  /** Estimated API cost in micro-USD; absent when the provider has no known price (never guessed as 0). */
  costMicros: z.number().int().nonnegative().optional(),
  profile: RequestProfile.optional(),
  /** The call asked for reasoning but it was left off: earlier tool steps carry no signed thinking from this model. */
  thinkingDropped: z.literal(true).optional(),
  /** The call asked the provider to keep what it cached for an hour (Anthropic `ttl: "1h"`) and was answered; absent for the provider's default lifetime. */
  cacheTtl: z.literal("1h").optional(),
  /** Responses service tier: [sent, reported]. Null means absent, never inferred. */
  tiers: z.tuple([z.string().max(32).nullable(), z.string().max(32).nullable()]).optional(),
  /**
   * Tokens the conversation occupies after this call (its prompt plus its answer). External engines report counts
   * that sum a whole turn, so they say it themselves; without it the view derives it from one call's counts.
   */
  context: z.number().int().nonnegative().optional(),
  /** The window the engine itself reports for the model; the context meter's limit when the engine compacts on its own. */
  contextWindow: z.number().int().positive().optional(),
  /** `context` was clamped to `contextWindow` because the engine's figures disagreed; shown as `~`. */
  contextApprox: z.literal(true).optional(),
  /** The turn ended without the engine's own total (cancelled, the process gone): these are the sums of the calls it reported. */
  partial: z.literal(true).optional(),
  /**
   * Where MendCode will pack this session's history, in tokens, for the model and window of this call (the user's `compactAtTokens`,
   * or the threshold percentage of the model's window), or the window Claude Code was started with. The context meter's limit.
   */
  compactAt: z.number().int().positive().optional(),
}))

/** Compaction milestones and its persisted follow-up; `packed` means history replacement succeeded. */
export const CompactionUpdated = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("compaction.updated"),
  turnId: TurnId,
  reason: z.enum(["auto", "manual"]),
  /** An automatic compaction the daemon started in an idle session, before the provider's prompt cache expired (docs/compaction.md). */
  idle: z.literal(true).optional(),
  state: z.enum(["writing", "packed", "skipped", "failed", "cancelled", "interrupted"]),
  followUp: z.string().max(8_000),
  followUpQueueId: QueueId.optional(),
  /** Why a compaction was skipped, when the engine knows (nothing of this session on that engine yet, ...). */
  note: z.string().max(500).optional(),
}))

export const ContinuityUpdated = lazySchema(() => z.strictObject({ ...sessionBase, type: z.literal("continuity.updated"), record: ContinuitySummary }))
export const LimitCheckpointSaved = lazySchema(() => z.strictObject({ ...sessionBase, type: z.literal("limit.checkpoint") }))
/** Immutable revision; the previous content remains in the log, never in a mutation acknowledgement. */
export const MessageRevised = lazySchema(() => z.strictObject({
  ...sessionBase,
  type: z.literal("message.revised"),
  itemId: ItemId,
  turnId: TurnId,
  revision: z.number().int().positive(),
  deleted: z.boolean(),
  snapshot: ItemCompleted.omit({ sessionId: true, seq: true, at: true, type: true, itemId: true }),
  byClientId: ClientId.optional(),
}))
export type MessageRevision = z.infer<typeof MessageRevised>

export const SessionWorkspaceChanged = lazySchema(() => z.strictObject({ ...sessionBase, type: z.literal("session.workspace.changed"), directory: z.string().min(1).max(4096), workspaceID: z.string().nullable() }))

export const OrchestrationSummary = lazySchema(() => z.strictObject({ ...sessionBase, type: z.literal("session.orchestration"), groupId: z.string().max(64), text: z.string().max(8000) }))

export const SessionEvent = lazySchema(() => z.discriminatedUnion("type", [
  LimitCheckpointSaved,
  OrchestrationSummary,
  UsageRecorded,
  SessionCreated,
  QueueAdded,
  QueueChanged,
  QueueEdited,
  ForegroundStateChanged,
  TurnStarted,
  TurnCompleted,
  TurnCancelled,
  TurnInterrupted,
  TurnRetrying,
  TurnFailed,
  TurnReverted,
  TurnRestored,
  ItemStarted,
  ItemDelta,
  ItemCompleted,
  ServerRequest,
  ServerRequestResolved,
  SessionPermissionChanged,
  GoalChanged,
  UsageLimitChanged,
  CompactionUpdated,
  ContinuityUpdated,
  MessageRevised,
  SessionWorkspaceChanged,
]))
export type SessionEvent = z.infer<typeof SessionEvent>

/**
 * Global events are not tied to a session and carry their own `gseq`.
 * By construction they cannot carry a ForegroundState (I3).
 */
const globalBase = { gseq: z.number().int().positive(), at: z.number().int().nonnegative() }

export const JobStateChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("job.state"),
  jobId: JobId,
  jobType: JobType,
  state: JobState,
  detail: z.string().max(500).optional(),
}))

export const QuotaWindow = lazySchema(() => z.strictObject({
  id: z.string().max(64),
  label: z.string().max(32),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().nonnegative().optional(),
  windowMinutes: z.number().int().positive().optional(),
}))

export const QuotaSnapshot = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("quota.snapshot"),
  provider: z.string().min(1).max(64),
  plan: z.string().max(64).optional(),
  windows: z.array(QuotaWindow).max(8),
  credits: z
    .strictObject({
      remaining: z.number().optional(),
      limit: z.number().optional(),
      unit: z.enum(["usd", "credits"]),
      resetKind: z.enum(["daily", "weekly", "monthly"]).nullable().optional(),
    })
    .optional(),
  /**
   * Early resets the provider granted the account (ChatGPT's reset credits): how many it holds, and how many it can apply now (a
   * provider lets one be applied only at a limit). Absent when the provider does not say; never guessed.
   */
  resetCredits: z.strictObject({
    available: z.number().int().nonnegative(),
    usableNow: z.number().int().nonnegative(),
    /** When each available one expires (epoch ms, soonest first), when the provider lists them. */
    expiresAt: z.array(z.number().int().nonnegative()).max(16).optional(),
  }).optional(),
  status: z.enum(["allowed", "warning", "rejected"]).optional(),
  fetchedAt: z.number().int().nonnegative(),
  source: z.string().min(1).max(200),
}))

/** Pushed on every memory mutation so open memory views refresh without polling (P12). */
export const MemoryChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("memory.changed"),
  memoryId: MemoryId,
  change: z.enum(["added", "updated", "deleted", "linked"]),
  /** What changed, so a client can say it: absent for links and for drafts that are not memories yet. `text` is the memory flattened and cut at 200 characters. */
  scope: z.enum(["user", "project", "session"]).optional(),
  status: z.enum(["saved", "pending", "archived"]).optional(),
  text: z.string().max(200).optional(),
}))

/** Full settings after a change, so every terminal applies theme/view without asking again. */
export const SettingsChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("settings.changed"),
  settings: z.record(z.string(), z.unknown()),
}))

/**
 * Live state of one top-level session, pushed to every terminal so the session panel needs no polling.
 * Ephemeral: broadcast only and never persisted, so `gseq` is always 0 and must not be used for ordering.
 * Throttled per session by the daemon.
 */
/** One colored piece of a script-backed status line. `fg` is a hex color from the script, drawn as is. */
export const StatusSegment = lazySchema(() => z.strictObject({
  prepend: z.boolean().optional(),
  text: z.string().max(240),
  fg: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i).optional(),
  bold: z.boolean().optional(),
}))
export type StatusSegment = z.infer<typeof StatusSegment>

/**
 * Script-backed status for a project (a layer's `statusline.json`), sent only to clients watching that directory
 * (`status.watch`) and never persisted. `problems` explains a script that could not run.
 */
export const StatusLineChanged = lazySchema(() => z.strictObject({
  gseq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  type: z.literal("status.line"),
  directory: z.string().max(4096),
  left: z.array(StatusSegment).max(12),
  right: z.array(StatusSegment).max(12),
  problems: z.array(z.string().max(500)).max(10),
  leftRows: z.array(z.array(StatusSegment).max(32)).max(4).optional(),
  rightRows: z.array(z.array(StatusSegment).max(32)).max(4).optional(),
}))

export const SessionActivity = lazySchema(() => z.strictObject({
  gseq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  type: z.literal("session.activity"),
  lifecycle: SessionLifecycle.optional(),
  sessionId: SessionId,
  /** Set on a sub-agent's push: the session that started it, so a list that did not hold the child keeps it under its parent, never as a row of its own. */
  parentId: SessionId.optional(),
  directory: z.string().max(4096),
  title: z.string().max(200),
  state: ForegroundState,
  updatedAt: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative().optional(),
  /** Live detail of a running turn, present only while it lasts: epoch ms it started, the tool in flight, and the request it waits on. */
  since: z.number().int().nonnegative().optional(),
  tool: z.string().max(200).optional(),
  pending: z.string().max(200).optional(),
  /** What that request is: a tool approval, a question for the user, or a plan to review. Present with `pending`. */
  pendingKind: z.enum(["approval", "question", "plan"]).optional(),
  /** True while the session is paused (`session.control`); omitted otherwise. */
  paused: z.boolean().optional(),
  /** How many of its sub-agents work right now (child sessions in a turn, an engine's own agent calls, background ones too); omitted at none. */
  agents: z.number().int().nonnegative().max(99).optional(),
  /** The session's unfinished goal, as `session.list` carries it; null says it has none; omitted by older daemons. */
  goal: z.enum(["working", "waiting"]).nullable().optional(),
  /** True while the running turn compacts the conversation; omitted otherwise. */
  compacting: z.boolean().optional(),
  /** True while a shell or edit call of the session runs at the same time as another one in its repository (overlap notes); omitted otherwise. */
  sharing: z.boolean().optional(),
  /** Null explicitly clears the archive timestamp; omitted by older daemons. */
  archivedAt: z.number().int().nonnegative().nullable().optional(),
  /** The session that started this one, as `session.list` carries it. */
  launchedBy: SessionId.optional(),
  /** The chat's snooze while it waits in Later; null says it has none; omitted by older daemons. */
  later: SessionLater.nullable().optional(),
  /** When it came back by itself, as `session.list` carries it; null clears it. */
  backAt: z.number().int().nonnegative().nullable().optional(),
  /** The session's unsent draft, so other terminals can label an untitled session; null says it was cleared; omitted by older daemons and for peers. */
  draft: SessionDraft.nullable().optional(),
  /** Set on a copy of a chat the sync hub owns and runs: the hub's name and its folder of the chat, as `session.list` carries them, so a terminal that was open before the copy appeared labels it. */
  hub: z.string().max(64).optional(),
  hubDirectory: z.string().max(4096).optional(),
  /** Set on such a copy while the link to its hub is down: when it went down (ms). The copy's running state is then the last the hub reported, not live. */
  hubAway: z.number().int().nonnegative().optional(),
}))

/** A loop changed (created, woke, finished a run, paused…); carries the whole bounded record. */
export const LoopChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("loop.changed"),
  loop: Loop,
  deleted: z.boolean().optional(),
}))

/** A workflow changed (started, a task moved, verified, paused…); carries the bounded summary, coalesced per run. */
export const WorkflowChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("workflow.changed"),
  workflow: WorkflowSummary,
  deleted: z.boolean().optional(),
}))

export const DreamChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("dream.changed"),
  run: DreamRun,
}))

/**
 * Today's usage across every session, pushed (throttled to 1/s) when usage is recorded and once on connect.
 * Ephemeral like session.activity: `gseq` is always 0. `costMicros` is absent while nothing has a known price.
 */
export const UsageToday = lazySchema(() => z.strictObject({
  gseq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  type: z.literal("usage.today"),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tokens: z.number().int().nonnegative(),
  calls: z.number().int().nonnegative(),
  costMicros: z.number().int().positive().optional(),
}))

/**
 * Output tokens a running turn has received that no recorded usage holds yet, for the activity line: the provider's count so far, plus
 * an estimate of what streamed since when `estimated` (about 4 characters a token, or the engine's estimate of hidden thinking).
 * Ephemeral like session.activity: `gseq` is always 0 and nothing is stored. Throttled per session; `output` 0 says a usage record took them.
 */
export const TurnTokens = lazySchema(() => z.strictObject({
  gseq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  type: z.literal("turn.tokens"),
  sessionId: SessionId,
  turnId: TurnId,
  output: z.number().int().nonnegative(),
  estimated: z.literal(true).optional(),
}))

/** MCP status changed; clients refresh mcp.status for this directory. */
export const McpChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  type: z.literal("mcp.changed"),
  directory: z.string().min(1).max(4096),
  server: z.string().min(1).max(200),
}))

export const HuddleMessageEvent = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("huddle.message"), gseq: z.literal(0), message: HuddleMessage }))
export const AsideChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("aside.changed"), gseq: z.number().int().nonnegative(), sessionId: SessionId, thread: AsideThread }))
/** A short answer to a message typed while a turn runs (feature `quick_replies`): from a copy of the chat's conversation, never stored; the agent gets a note of it. `message` and `sentAt` say which message it stands under. */
export const QuickReply = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("quick.reply"), gseq: z.number().int().nonnegative(), sessionId: SessionId, queueId: QueueId, message: z.string().max(200), sentAt: z.number().int().nonnegative(), text: z.string().max(1_000) }))
export const SidebarChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("sidebar.changed"), directory: z.string().optional(), widgets: SidebarSpec }))

export const TuiChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("tui.changed"), profile: TuiProfilePatch }))
export const ExtensionsChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("extensions.changed"), revision: z.number().int().nonnegative() }))
/** A short note from an extension for the terminal's toast line: never stored, never part of the model's context or the transcript; local terminals only. */
export const ExtensionFeedback = lazySchema(() => z.strictObject({ ...globalBase, gseq: z.number().int().nonnegative(), type: z.literal("extension.feedback"), extension: z.string().max(64), text: z.string().min(1).max(300), level: z.enum(["info", "success", "warning", "error"]), action: z.strictObject({ label: z.string().min(1).max(40), command: z.string().min(1).max(200) }).optional() }))
/**
 * Sessions another session started (`mendcode run --bg`) that wait for the user's approval, for the terminals that have the launcher closed:
 * an empty `children` says nothing waits now. Wire only, gseq 0, local terminals, and again to a client that connects.
 */
export const ChildrenWaiting = lazySchema(() => z.strictObject({
  ...globalBase,
  gseq: z.number().int().nonnegative(),
  type: z.literal("children.waiting"),
  launcher: SessionId,
  launcherTitle: z.string().max(200),
  total: z.number().int().nonnegative(),
  children: z.array(z.strictObject({ sessionId: SessionId, title: z.string().max(200) })).max(12),
}))
/**
 * Compaction ahead (docs/compaction.md): the background summary of a session is being written (`writing`), is ready to replace the
 * history (`ready`), or there is none (`none`, with the reason when one was dropped). Wire only (gseq 0, not stored), local terminals.
 */
export const CompactionAhead = lazySchema(() => z.strictObject({
  ...globalBase,
  gseq: z.number().int().nonnegative(),
  type: z.literal("compaction.ahead"),
  sessionId: SessionId,
  state: z.enum(["writing", "ready", "none"]),
  reason: z.enum(AHEAD_DISCARD_REASONS).optional(),
}))
/**
 * The code graph of one project directory, for a footer: counts when the index changed, never per request. Sent on the wire only (gseq 0, not stored), and again to a client that connects.
 * `none`: a first build ended without a graph, or a skip no longer holds. `skipped`: the folder is not indexed, and `reason` says why in a few words (`no git repo`).
 */
export const CodegraphStatus = lazySchema(() => z.strictObject({
  ...globalBase,
  gseq: z.number().int().nonnegative(),
  type: z.literal("codegraph.status"),
  directory: z.string().max(4096),
  state: z.enum(["indexing", "indexed", "none", "skipped"]),
  files: z.number().int().nonnegative(),
  symbols: z.number().int().nonnegative(),
  edges: z.number().int().nonnegative(),
  partial: z.boolean(),
  reason: z.string().max(40).optional(),
  /** While `indexing`: how much of the first build is done (0 to 99, in steps of ten); absent when it is not known. */
  percent: z.number().int().min(0).max(100).optional(),
  /** When the file cap cut the index: the source files found (`foundMore`: at least that many); `files` holds the most recently changed. */
  found: z.number().int().nonnegative().optional(),
  foundMore: z.literal(true).optional(),
  /** The top folder that fits the cap, as a `/graph scope` hint. */
  suggest: z.string().max(200).optional(),
}))
/**
 * The PR reviews this daemon runs now, whole each time one changes: each job's watching session, its PR, when it started and its
 * steps so far (the last without `endedAt` is the one running). An empty `jobs` says none runs. Wire only (gseq 0, not stored),
 * local terminals, and again to a client that connects.
 */
export const PrReviewActivity = lazySchema(() => z.strictObject({
  ...globalBase,
  gseq: z.number().int().nonnegative(),
  type: z.literal("pr.review.activity"),
  jobs: z.array(z.strictObject({
    jobId: z.string().min(1).max(80),
    sessionId: SessionId,
    repo: z.string().max(200),
    number: z.number().int().positive(),
    /** The ledger's phase word while it runs (`fetch`, `readers`, `analysis`, `corroboration`, `posting`). */
    phase: z.string().max(60),
    startedAt: z.number().int().nonnegative(),
    steps: z.array(z.strictObject({ label: z.string().max(120), detail: z.string().max(200).optional(), startedAt: z.number().int().nonnegative(), endedAt: z.number().int().nonnegative().optional() })).max(12),
  })).max(16),
}))
/** This machine cannot keep up while chats work (docs/host-load.md), live only; `kinds` is empty once it recovered. `top` is what uses the most processor: a chat's command, or a program no chat started. */
export const HostLoadChanged = lazySchema(() => z.strictObject({
  ...globalBase,
  gseq: z.number().int().nonnegative(),
  type: z.literal("host.load"),
  level: z.enum(["none", "elevated", "severe"]),
  kinds: z.array(z.enum(["cpu", "memory", "heat", "disk"])).max(4),
  cores: z.number().int().positive(),
  load: z.number().nonnegative().optional(),
  top: z.strictObject({ sessionId: SessionId.optional(), title: z.string().max(200).optional(), name: z.string().max(200), cores: z.number().nonnegative() }).optional(),
}))
export const ReviewChanged =lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("review.changed"), gseq: z.number().int().nonnegative(), sessionId: SessionId, review: ReviewSnapshot, reload: z.boolean().optional() }))
export const AgentCommandsChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("agent-commands.changed"), sourceSessionId: SessionId, targetSessionId: SessionId }))
export const SessionBackgroundChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("session.background.changed"), sessionId: SessionId }))
/** A session was deleted: every terminal takes it out of its lists (the one list change `session.activity` cannot say). */
export const SessionRemoved = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("session.removed"), sessionId: SessionId }))
export const ChildTaskChanged = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("task.changed"), sessionId: SessionId, parentId: SessionId }))
export const ServerLifecycle = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("server.lifecycle"), change: z.enum(["disposed", "upgraded"]), directory: z.string().optional(), version: z.string().optional() }))
export const ReleaseAvailable = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("release.available"), version: z.string().max(100), channel: z.enum(["stable", "beta", "dev", "nightly"]), installed: z.boolean() }))
export const MflowWaiting = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("mflow.waiting"), sessionId: SessionId, file: z.string().max(4096).nullable(), deadlineAt: z.number().int().nonnegative().nullable() }))
export const TuiControlRequest = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("tui.control.request"), directory: z.string().max(4096), ...TuiRequest.shape }))
/** An on-device dictation of this terminal, live: the microphone level (0..1) and the transcript so far. Sent only to the terminal that records. */
export const VoiceLive = lazySchema(() => z.strictObject({ ...globalBase, type: z.literal("voice.live"), level: z.number().min(0).max(1).optional(), text: z.string().max(20_000).optional() }))
export const GlobalEvent = lazySchema(() => z.discriminatedUnion("type", [HuddleMessageEvent, VoiceLive, HostLoadChanged, ExtensionsChanged, ExtensionFeedback, ChildrenWaiting, CompactionAhead, CodegraphStatus, TuiChanged, AsideChanged, QuickReply, SidebarChanged, UsageToday, TurnTokens, JobStateChanged, QuotaSnapshot, MemoryChanged, SettingsChanged, SessionActivity, LoopChanged, WorkflowChanged, DreamChanged, StatusLineChanged, McpChanged, ReviewChanged, PrReviewActivity, AgentCommandsChanged, SessionBackgroundChanged, SessionRemoved, ChildTaskChanged, ServerLifecycle, ReleaseAvailable, MflowWaiting, TuiControlRequest]))
export type GlobalEvent = z.infer<typeof GlobalEvent>

export const ErrorPayload = lazySchema(() => z.strictObject({
  code: ErrorCode,
  message: z.string().max(4000),
  supported: z.array(z.number().int()).optional(),
}))
export type ErrorPayload = z.infer<typeof ErrorPayload>
