import type {
  BlobRef,
  ContextReport,
  GlobalEvent,
  ItemId,
  ItemKind,
  ItemStatus,
  PermissionMode,
  RenderNode,
  RequestId,
  SessionEvent,
  SessionId,
  TurnId,
} from "@mendcode/protocol"

/**
 * The abort reason of a turn the user stopped with `turn.cancel` and `spareAgents`: only the turn stops, its sub-agents keep running.
 * An engine reads it from `TurnInput.signal.reason`; one that does not stops its sub-agents with the turn, as before.
 */
export const SPARE_AGENTS = "mendcode:spare-agents"
export const sparesAgents = (signal: AbortSignal) => signal.aborted && signal.reason === SPARE_AGENTS

export type TaskPort = {
  run(parentId: SessionId, input: import("@mendcode/protocol").TaskInput, signal: AbortSignal): Promise<import("@mendcode/protocol").TaskRecord>
  status(parentId: SessionId, input: { task_id?: string | undefined; action?: "list" | "get" | "wait" | "cancel" | "progress" | undefined; timeout_ms?: number | undefined }, signal: AbortSignal): Promise<string>
  isChild(sessionId: SessionId): boolean
  /** Whether this session may start sub-agents of its own (`subagentDepth`); a sub-agent without it is offered no way to. */
  nests?(sessionId: SessionId): boolean
  /** Whether this session may only read: a shell command that is not on the read-only list is refused, in every permission mode (`/btw`). */
  readOnly?(sessionId: SessionId): boolean
  /** Whether the user talks to this child session directly (`/btw` beside a session with full access): their own question may choose which app the computer tools drive. */
  personal?(sessionId: SessionId): boolean
  /** The parent of a child launched with `fork: true`, whose first turn starts from that parent's context. */
  forkOf?(sessionId: SessionId): SessionId | undefined
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Events the kernel produces; the sink assigns `seq`/`gseq` and persists them (single writer = store). */
export type SessionEventDraft = DistributiveOmit<SessionEvent, "seq" | "at">
export type GlobalEventDraft = DistributiveOmit<GlobalEvent, "gseq" | "at">

export interface SessionEventSink {
  append(event: SessionEventDraft): SessionEvent
}

export interface GlobalEventSink {
  append(event: GlobalEventDraft): GlobalEvent
}

export type EngineRequest = {
  kind: "approval" | "question"
  title: string
  detail: string
  /** For a tool approval: the tool call's item, the tool and what it may do. */
  itemId?: ItemId
  tool?: string
  permission?: "read" | "write" | "execute"
  /** For a question: choices to pick from (the user may still type an answer), and whether several may be picked. */
  options?: Array<{ label: string; description?: string }>
  multiple?: boolean
  questions?: import("@mendcode/protocol").QuestionInfo[]
  planReview?: import("@mendcode/protocol").PlanReview
  permissionContext?: import("@mendcode/protocol").PermissionContext
  /** The engine flagged this call as dangerous although the session is in full access (Claude Code in bypass mode); shown as an ordinary approval without "always". */
  engineFlagged?: true
  /** Host-local cancellation of a bounded nested operation; never serialized to clients. */
  signal?: AbortSignal
}
export type EngineResolution =
  | { kind: "approve"; scope: "once" | "session"; memoryText?: string | undefined; memoryAlways?: boolean | undefined; localDecision?: true }
  | { kind: "deny"; reason?: string | undefined }
  | { kind: "answer"; text: string; answers?: string[][] | undefined }
  | import("@mendcode/protocol").PlanReviewReply
  | { kind: "abandoned" }

/** `cache`: whether the provider still has the conversation in its prompt cache. `cold`: a step outlasted it; `warm`: it is known to keep every prompt this long; `unknown`: only the engine's own counts can tell. */
export type SideQuestion = { sessionId: SessionId; question: string; attachments: readonly BlobRef[]; cache: "warm" | "cold" | "unknown"; signal: AbortSignal }
/** `usage` is absent when the engine already counts the call in its turn's own usage (Claude Code). */
export type SideAnswer = { text: string; usage?: Extract<EngineEvent, { type: "usage" }> }
/** A cold or never cached conversation up to this size is small enough to send again for a side answer. */
export const SIDE_ANSWER_UNCACHED_TOKENS = 16_000
/** The categories are the engine's own estimates and add up to `usedTokens`; the provider's count of the last call is in the recorded usage. */
export type LiveContext = { usedTokens: number; compactAtTokens?: number; categories: NonNullable<ContextReport["categories"]> } & Pick<ContextReport, "mcpTools" | "agents" | "skills" | "memoryFiles">

/** What an engine reports while running a turn. Item ids come from the kernel's id factory. */
export type EngineEvent =
  | { type: "item.started"; itemId: ItemId; kind: ItemKind; meta?: Record<string, string | number | boolean> }
  | { type: "item.delta"; itemId: ItemId; text: string; input?: import("@mendcode/protocol").ToolInputProgress }
  | { type: "item.completed"; itemId: ItemId; status: ItemStatus; text?: string; toolInput?: string; blob?: BlobRef; attachments?: BlobRef[]; render?: RenderNode; meta?: Record<string, string | number | boolean> }
  | { type: "usage"; provider: string; model: string; input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number; costMicros?: number; profile?: import("@mendcode/protocol").RequestProfile; thinkingDropped?: true; cacheTtl?: "1h"; tiers?: [string | null, string | null]; context?: number; contextWindow?: number; contextApprox?: true; partial?: true; compactAt?: number }
  /**
   * Output tokens the provider has reported so far for the turn that no `usage` has recorded yet (a call still streaming, or every call of an
   * engine that records one usage at the end). Shown live and never stored; the `usage` that records them replaces it. Never an estimate:
   * it covers every word streamed before it, so the kernel's estimate of streamed words starts again from it.
   */
  | { type: "usage.live"; output: number }
  /**
   * The engine's estimate of the reasoning tokens of the model call in flight when its thinking streams no words (Claude Code's
   * `thinking_tokens` frames): the call's running total, shown with `~` until a `usage.live` or `usage` gives the exact figure.
   */
  | { type: "usage.thinking"; tokens: number }
  /** A failed model call will be retried after `delayMs`; `attempt` counts retries from 1; `offline`: the connection itself failed. */
  | { type: "retrying"; attempt: number; delayMs: number; message: string; offline?: boolean }

/**
 * A message the engine took from the queue. One taken `whileTools` carries `read`: it stays shown as queued (steering) until the
 * engine calls `read(true)` when the model takes it in, or `read(false)` when the engine dropped it and it goes back to the queue.
 * The end of the turn counts as read for any it did not report.
 */
export type QueuedMessage = Pick<TurnInput, "text" | "attachments" | "authority"> & { read?(started: boolean): void }

export type TurnInput = {
  /** Host only. Never makes a synthetic notice user-authored or grants a tool permission. */
  confirmedAssignment?: true
  /** Only a single, unjoined queue entry has an unambiguous delivery identity. */
  deliveryId?: string
  /**
   * Daemon-owned, process-only MCP configuration. Never accepted from a protocol client or persisted. `instructions`: the server's
   * MCP instructions, for an engine whose program keeps them out of its model's prompt (Codex).
   */
  externalMcp?: { args: string[]; servers?: Array<{ type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> }>; instructions?: string; cwd: string; scrub(text: string): string; waiting?(): boolean; /** A process started with `args` holds their token: it stays good until the returned call. */ keep?(): () => void; stream?(): { push(text: string): string; flush(): string } } | undefined
  sessionId: SessionId
  turnId: TurnId
  text: string
  attachments: BlobRef[]
  /** Original user authority, before file expansion or synthetic notices. */
  authority?: { sourceId: string; text: string; synthetic?: boolean; /** The pasted texts of a message that is nothing else (`onlyPasted`): they tell the user's language, never a permission. */ pasted?: string; /** Every message of the turn was typed in the user's own local terminal (not remote, a peer, a script or a session's shell). Never persisted. */ attended?: boolean }
  selection?: { model?: import("@mendcode/protocol").ModelChoice | undefined; agent?: string | undefined } | undefined
  /** Narrowing options of this turn only (`noReply`, `excludeTools`, `format`); the daemon refuses them for engines that cannot honour them. */
  turnOptions?: import("@mendcode/protocol").TurnOptions | undefined
  /** With `runShell` (`!!command`): the command and its output are shown, not added to the model's history. */
  localShell?: true
  /**
   * Set by the daemon for an internal read-only run (PR review, report-only loop, read-only workflow task, side chat, critic): its
   * plan mode only keeps it read-only, so an engine that tells its model about plan mode sends no plan note for it.
   */
  readOnlyRun?: true
  /**
   * With `readOnlyRun`, for a chat that thinks an idea through (docs/blueprints.md): an engine whose own allow rules would let a tool
   * run without asking checks every call, so "always allow" does not build anything while the draft is open.
   */
  strictReadOnly?: true
  /** Frozen workflow restrictions supplied by the daemon, never by a user.submit payload. */
  workflow?: {
    execution: import("@mendcode/protocol").WorkflowTaskExecution
    beforeCall(): string | undefined
    reserveChild(): boolean
  }
  signal: AbortSignal
  newItemId(): ItemId
  emit(event: EngineEvent): void
  ask(request: EngineRequest): Promise<EngineResolution>
  /** The session's current permission mode; read at each tool call, so a change applies mid-turn. */
  permissionMode(): PermissionMode
  /** Asks the session owner to switch mode (an approved plan leaves plan mode); recorded as an event. */
  setPermissionMode(mode: PermissionMode): void
  /**
   * Native engines call only after every tool result in an iteration is persisted, before the next model call. A reply with no
   * `authority` is a notice about the session's own background work: context for the model, read as it is, and the turn keeps its own.
   */
  takeQueued?(options?: {
    /** Only a message of the user's: a notice about the session's background work waits for its own turn. */
    userOnly?: boolean
    /**
     * Taken while the main agent's tools still run: the engine holds the message itself and reads it after their results (Claude Code
     * keeps a message written while a tool runs and reads it with that tool's result; written after the result, it waits a step more).
     */
    whileTools?: boolean
  }): Promise<QueuedMessage | undefined>
  /** An engine that takes messages while its tools run (`whileTools`) registers this; it is called when one enters the queue during the turn. */
  onQueued?(handler: (queued?: { notice: boolean }) => void): void
  /**
   * An engine that can take a message mid-turn without stopping what the turn started (Claude Code: a plain interrupt also stops its
   * background agents) registers how. "Send now" then hands it the message: the handler returns true when it took it, and the turn
   * ends on its own soon after; the message stays first in the queue and its turn picks up what the engine already began.
   */
  onSendNow?(handler: (message: Pick<TurnInput, "text" | "attachments">) => boolean): void
}

/**
 * The session's `/env` credentials for an engine that runs its own tools (Claude Code, Codex, pi, ACP): the values go into its process
 * environment, and `note` tells its model which names exist. A value changed later reaches the next process the engine starts.
 */
export type EngineEnvironment = { values: Record<string, string>; note: string }

/** A stable digest of an environment, so an engine can tell that the credentials changed without keeping them twice. */
export function environmentKey(environment: EngineEnvironment | undefined): string {
  return environment ? String(Bun.hash(JSON.stringify(Object.entries(environment.values).sort(([a], [b]) => a.localeCompare(b))))) : ""
}

export type TurnOutcome = { status: "ok"; /** Only a successful history replacement sets this. */ compacted?: boolean; continueAfterCompact?: boolean; /** Why a compaction did nothing, for the user. */ note?: string; /** The engine has no history of this session yet (it never ran a turn of it). */ empty?: true } | { status: "error"; code: string; message: string }

/**
 * An engine runs one turn at a time for a session. It must stop promptly when `signal` aborts;
 * the actor forces completion after a grace period regardless (I6).
 */
export interface EnginePort {
  /** The full permission-filtered native tool catalog; discovery never executes a tool or calls a model. */
  catalogTools?(input: { directory: string; provider?: string; model?: string }): Promise<import("@mendcode/protocol").RestTool[]>
  /**
   * The native tools another harness (Claude Code) may call through the daemon's loopback bridge: everything the session's tier,
   * agent and limits offer, minus what that harness already has of its own (files, shell, search, questions, plans, sub-agents).
   * `alwaysLoad`: a tool the harness lists with its schema from the start instead of behind its own tool search (the code graph's lookups, `remember`).
   */
  hostTools?(input: { directory: string; sessionId: SessionId }): Promise<Array<{ name: string; description: string; parameters: unknown; alwaysLoad?: boolean }>>
  /** One such call inside the other harness's turn: the same approvals, authority, masking, output limits and card as a native call. */
  hostCall?(input: { turn: TurnInput; name: string; args: unknown }): Promise<{ output: string; isError: boolean; images?: Array<{ mime: "image/png" | "image/jpeg"; bytes: Uint8Array }> }>
  runTurn(input: TurnInput): Promise<TurnOutcome>
  /**
   * Optional: builds, a few at a time, what every first turn builds anyway (the tool schemas), awaiting `between` after each
   * few so the caller can collect their garbage before it piles up. Built in one go inside a turn, it was that turn's largest
   * burst of memory.
   */
  warm?(between: () => Promise<void>): Promise<void>
  /** Optional: runs the user's own `!command` (`input.text`) without a model call; engines without it reject shell mode. */
  runShell?(input: TurnInput): Promise<TurnOutcome>
  /** Checked after each turn; compaction then runs inside the same turn, before the queue advances (I2, I5). */
  /** `model`: the one the host named for that turn, so a router asks the engine that ran it. */
  needsCompaction(sessionId: SessionId, model?: import("@mendcode/protocol").ModelChoice): boolean
  /** Optional read-only breakdown of what fills the session's context (`/context`). */
  contextReport?(sessionId: SessionId): Promise<ContextReport>
  /**
   * What the engine's own running process says fills the session's context now (Claude Code's context report). Undefined when no process
   * runs or it does not answer: one is never started for it, and no model is called.
   */
  liveContext?(sessionId: SessionId): Promise<LiveContext | undefined>
  /**
   * Answers `question` from a copy of the running turn's conversation, on the same model and its prompt cache, while the turn goes on
   * (docs/sessions.md, "Answers while it works"). No tool runs and nothing is added to the conversation. Undefined when this engine does
   * not run the session's turn, or cannot answer without paying for the whole conversation again.
   */
  sideAnswer?(input: SideQuestion): Promise<SideAnswer | undefined>
  /** `instructions` steer a manual summary; `selection.model` summarises on another model (both: a portable summary, no native checkpoint). */
  compact(input: { sessionId: SessionId; turnId: TurnId; signal: AbortSignal; newItemId(): ItemId; emit(event: EngineEvent): void; instructions?: string; selection?: TurnInput["selection"]; /** The daemon started it in an idle session to beat the prompt cache's expiry: an automatic compaction, and one that is only worth running when its request repeats the session's last request (the cached prefix). An engine that cannot do that skips it. */ idle?: true }): Promise<TurnOutcome>
  /**
   * An engine that keeps the conversation itself (Claude Code) takes `turnId`'s message and everything after it out of that
   * conversation, as an undo of that message does to MendCode's own history. True when it did; the next turn sees the cut history.
   */
  rewind?(input: { sessionId: SessionId; turnId: TurnId }): Promise<boolean>
  /**
   * `/reload`: an engine that keeps a process for the session (Claude Code) ends it so the next message starts one that reads the current
   * plugins, hooks and settings. `"next"`: ended now; `"later"`: it ends once the running turn or background tasks do; nothing: none kept.
   */
  refresh?(sessionId: SessionId): Promise<"next" | "later" | undefined>
  /**
   * The user started to write in an idle session: an engine whose process takes long to start (an external agent, often on another
   * machine) starts it now, so it is ready when the message arrives. Nothing is sent to the model, and a process no message follows ends soon.
   */
  prepare?(sessionId: SessionId): void
  /** The session is idle and no client shows it: an engine may free what it keeps for it (an external agent's process). */
  release?(sessionId: SessionId): void
  /** The session was deleted: an engine drops everything it still keeps for it (unlike `release`, nothing of it is needed again). */
  forget?(sessionId: SessionId): void
  /** User-invoked agent inspection or one tool call through the native tools, including hosted tasks. */
  debugAgent?(input: { directory: string; sessionId: SessionId; agent: import("@mendcode/protocol").AgentInfo & { prompt: string }; run?: { turn: TurnInput; tool: string; params: Record<string, unknown> } }): Promise<{ tools: Record<string, boolean>; result?: { output: string; truncated: boolean; title: string; isError: boolean } }>
}

export type RequestHandle = { requestId: RequestId; resolve(resolution: EngineResolution): void }
