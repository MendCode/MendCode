import { PLAN_APPLY_DEFAULT, createPlanTurnNotes, type BlobRef, type ItemId, type PermissionMode, type ReasoningEffort, type SessionId, type TurnId } from "@mendcode/protocol"
import { CLAUDE_COMPACT_RESERVE, claudeAheadPolicy, layoutAttachments, type AheadConfig } from "@mendcode/protocol/wire"
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { environmentKey, processMcpTurn, realClock, SIDE_ANSWER_UNCACHED_TOKENS, sparesAgents, type Clock, type EngineEnvironment, type EngineEvent, type EnginePort, type EngineResolution, type TimerHandle, type TurnInput, type TurnOutcome } from "@mendcode/kernel"
import {
  claudeArgs,
  claudePermissionMode,
  claudeQuota,
  claudeToolPermission,
  claudeToolTitle,
  controlRequest,
  controlResponse,
  changesMcpServers,
  createTurnMapper,
  markProcessSpend,
  MCP_RELOAD_NOTE,
  REPLY_LANGUAGE_NOTE,
  MAX_TEXT,
  mergeSettingsArgs,
  resultOutcome,
  transientFailure,
  signInHint,
  userMessage,
  type ClaudeMessage,
  type ClaudePermissionMode,
  type ClaudeSpendMark,
  type QuotaDraft,
} from "./protocol"
import { backoffMs, probeUrl, waitToRetry } from "@mendcode/engine-native/network-wait"
import { spawnClaude, type ClaudeTransport } from "./transport"
import { createEnvironmentRefresh, environmentDelta } from "./environment-refresh"
import { createClaudePlan, type ClaudePlan } from "./plan"
import { claudePlanFile } from "./plan-file"
import { aheadProcess, aheadPromptFile, aheadReadyFile, ensureAheadPlugin } from "./compaction-ahead"

/** A session's `claude` process is stopped after this long without a turn; the next turn resumes it. */
export const DEFAULT_PROCESS_IDLE_MS = 10 * 60_000
/** Records of a turn Claude Code runs on its own that are kept until its notice is shown; a runaway one is cut there. */
const MAX_UNSOLICITED = 2_000
const UNDO_NOT_APPLIED = "[CLAUDE]: Claude Code did not apply the earlier undo, so this message was not sent; send it again to continue on the conversation as Claude Code has it"

/**
 * Whether Claude Code's answer to `rewind_conversation` leaves its conversation as the user sees it after the undo: it cut there, or
 * it holds no message by that uuid (`target_not_found`), so the undone message never reached it (a turn stopped or failed before its
 * message was written) and there is nothing to cut.
 */
export function rewindApplied(response: { rewound?: unknown; reason?: unknown } | undefined): boolean {
  return response?.rewound === true || response?.reason === "target_not_found"
}
/** Sub-agent tool tasks remembered until their end (`agentTasks`); one that never reports its end is forgotten past this many. */
const MAX_AGENT_TASKS = 256
/** Command lines of the last calls that can become background tasks (Bash, Monitor, Agent), kept so a task can be listed by what it runs. */
const MAX_LAUNCHES = 32
const LAUNCH_TOOLS = new Set(["Bash", "Monitor", "Agent", "Task"])
const CONTROL_TIMEOUT_MS = 30_000
/** `/context` waits this long for the running process, then reports what MendCode knows itself. */
const LIVE_CONTEXT_TIMEOUT_MS = 3_000
/**
 * Automatic resumes of one turn after a provider failure (5xx, overloaded); the backoff reaches 30 s, so this waits about ten
 * minutes. A lost connection is waited out for as long as it lasts (`networkRetries`), as the native engine does.
 */
export const DEFAULT_NETWORK_RETRIES = 20
/**
 * A Claude Code process that says nothing in a turn is checked this often. Every record it writes counts as progress (partial
 * messages, keepalives, a sub-agent's records), so a streaming or thinking model is never checked at all.
 */
export const STALL_CHECK_MS = 30_000
/**
 * Silence after which a process that holds no internet socket, while the API is reachable, is taken for hung: Claude Code waits
 * at most about half a minute between its own API retries, and a model that thinks keeps its request (a socket) open.
 */
export const STALL_SOCKETLESS_MS = 2 * 60_000
/** Silence after which a process is taken for hung while the API is reachable, sockets or not: twice Claude Code's own 10-minute request timeout. */
export const STALL_LIMIT_MS = 20 * 60_000
/** The outcome of a turn whose process was ended as hung: restarted once (`STUCK_RESTARTS`), then the turn fails. */
const STALLED = "claude_stalled"
/** The outcome of a turn whose message Claude Code reported done without ever starting it (`command_lifecycle`): sent again once. */
const DROPPED = "claude_dropped"
/** Restarts of one turn whose process was taken for stuck (hung, its message dropped, or failing on the network while the API answers); then it fails. */
export const STUCK_RESTARTS = 1
/** Network failures that go on this long while the API answers the probe are no outage: the process is taken for stuck. */
export const OFFLINE_CEILING_MS = 5 * 60_000
/**
 * The uuid a resumed or re-sent message carries instead of its turn's (`messageUuid`): Claude Code drops, without a word, a message
 * whose uuid the session it resumed already holds, so a resume under the turn's own uuid would never be answered.
 */
const RESEND_UUID = Symbol("claude.resendUuid")
type ResentInput = TurnInput & { [RESEND_UUID]?: string }
function turnMessageUuid(input: TurnInput): string {
  return (input as ResentInput)[RESEND_UUID] ?? messageUuid(input.turnId)
}
const ANTHROPIC_HOST = "https://api.anthropic.com"
/** Sent to Claude Code, in the same session, after the connection dropped mid-turn. */
const NETWORK_RESUME_TEXT = "The connection to the API dropped while you were working. Continue exactly where you left off; do not restart or repeat finished work."
function defaultSleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}
/** Esc gives Claude Code this long to stop a turn on its own; then the turn ends here and what it still sends is dropped. */
export const CANCEL_GRACE_MS = 3_000
/** The longest the rest of a cancelled turn is waited for; a `result` that never came stops being waited for here. */
const DRAIN_LIMIT_MS = 60_000

/**
 * `fast`: Claude Code's fast mode (`/fast` on a model that has it), fixed when the process starts like the effort.
 * `advisor`: a Claude model alias for Claude Code's own advisor tool (`--advisor`, docs/advisor.md).
 */
export type ClaudeModelChoice = { model?: string | undefined; effort?: ReasoningEffort | undefined; fast?: boolean | undefined; advisor?: string | undefined }

type ActiveTurn = {
  input: TurnInput
  /** The uuid of the message this turn wrote (`turnMessageUuid`). */
  uuid: string
  /** Claude Code started the turn's message (`command_lifecycle` `started`). */
  begun?: boolean
  mapper: ReturnType<typeof createTurnMapper>
  waitingUser: boolean
  interrupted: boolean
  /** Messages the user sent while the turn ran, written to Claude Code and not yet taken in (`command_lifecycle` `started`). */
  steered: Set<string>
  /** Of those, the ones taken while tools ran: told when Claude Code takes each in, so it shows as queued until then. */
  reads: Map<string, (started: boolean) => void>
  /** What each of those says in the user's own words ("" for a notice of MendCode's), until its `UserPromptSubmit` hook asks. */
  steeredWords: Array<{ uuid: string; text: string; words: string }>
  /** A `taken` loop is running, so a second tool result does not start another. */
  steering?: boolean
  /** Asked again while that loop ran (a message queued meanwhile): it reads the queue once more before it stops. */
  steerAgain?: boolean
  /** The main agent's tool calls still waiting for their result: a message written now is read with their results. */
  toolsOpen: Set<string>
  /** The turn's `result` came while a steered message still waited: Claude Code answers it next, in the same MendCode turn. */
  held?: TurnOutcome
  /**
   * Claude Code holds the turn's own message behind a run of its own (`command_lifecycle` `queued`, until `started`): a resumed
   * session first answers its notice that agents of the ended process did not finish, and that run's `result` is not this turn's.
   */
  ownQueued?: boolean
  /** The compaction item of Claude Code compacting on its own in this turn, from its `status` `compacting` to its `compact_boundary`. */
  ownCompaction?: ItemId
  watchdog?: TimerHandle
  /** The next check for a hung process (`watchStall`). */
  stallCheck?: TimerHandle
  touch(): void
  finish(outcome: TurnOutcome): void
}

/** Ended turns per process kept after their background agents ended, for a message that starts one again. */
const MAX_AGENT_TURNS = 8
/** Why a sub-agent ended when the process that ran it is gone: shown on its thread and in the Agents strip. */
export const ENGINE_EXITED = "engine exited"
/** How long after the process exited its records may still drain before it is taken as ended (a child holding its output open). */
const EXIT_GRACE_MS = 5_000
/** A conversation this close to where its process compacts would compact on the next message: the message alone may fill the rest. */
const CROWDED_TOKENS = 5_000

/**
 * The newest `MAX_AGENT_TURNS` mappers, oldest leaving first, except that one whose agents still run never leaves: dropped, its agents'
 * work and their end were heard by nobody, and the session counted them as working until the next daemon start. Running agents bound it.
 */
export function retainAgentTurns<T extends { hasBackgroundAgents(): boolean }>(mappers: T[]): T[] {
  const kept = [...mappers]
  while (kept.length > MAX_AGENT_TURNS) {
    const ended = kept.findIndex((mapper) => !mapper.hasBackgroundAgents())
    if (ended < 0) break
    kept.splice(ended, 1)
  }
  return kept
}
/** The id of the `SubagentStart` hook MendCode registers at `initialize` (`subagentContext`). */
const SUBAGENT_HOOK = "mendcode-subagent-start"
/** The id of the `PostToolUse` hook MendCode registers at `initialize` (`oneTree`). */
const ONE_TREE_HOOK = "mendcode-one-tree"
/** The Claude Code tools One tree hears about: the shell, whose output names files, and the ones that write a file. */
const ONE_TREE_TOOLS = "Bash|Edit|Write|MultiEdit|NotebookEdit"
/** The id of the `PreToolUse` hook that tells overlap notes a shell or edit call starts (`overlap`); its end is the One tree hook's call. */
const OVERLAP_HOOK = "mendcode-overlap"
/** Tool calls overlap notes hold at once per process; past it the oldest is ended. */
const MAX_OVERLAP_CALLS = 200

type OverlapHandle = { refuse?: string; end(output?: string, ok?: boolean): Promise<{ line: string; detail: string[] } | undefined> }

/** A shell or edit call starting, from Claude Code's `PreToolUse` input, as overlap notes know it. */
export function overlapCall(input: unknown): { toolUseId?: string; tool: string; command?: string; files?: string[]; cwd?: string; agent?: string } | undefined {
  const hook = (input ?? {}) as { tool_name?: unknown; tool_input?: Record<string, unknown>; cwd?: unknown; agent_id?: unknown; tool_use_id?: unknown }
  const args = hook.tool_input ?? {}
  const base = { ...(typeof hook.tool_use_id === "string" ? { toolUseId: hook.tool_use_id } : {}), ...(typeof hook.cwd === "string" && hook.cwd ? { cwd: hook.cwd } : {}), ...(typeof hook.agent_id === "string" && hook.agent_id ? { agent: hook.agent_id.slice(0, 80) } : {}) }
  if (hook.tool_name === "Bash") return typeof args.command === "string" && args.run_in_background !== true ? { ...base, tool: "shell", command: args.command } : undefined
  const file = typeof args.file_path === "string" ? args.file_path : typeof args.notebook_path === "string" ? args.notebook_path : undefined
  return file && typeof hook.tool_name === "string" && ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(hook.tool_name) ? { ...base, tool: "edit", files: [file] } : undefined
}

/** The id of the `PostToolUse` hook MendCode registers at `initialize` for text searches (`searchHint`). */
const GRAPH_SEARCH_HOOK = "mendcode-graph-search"
/** The Claude Code tools that search text: its Grep, and the shell, where `grep` and `rg` run. Hooks fire for its sub-agents' calls too. */
const GRAPH_SEARCH_TOOLS = "Grep|Bash"
/** Tool calls whose graph answer is remembered until their result arrives; a result that never comes must not grow this. */
const MAX_HINTED_CALLS = 200

/** What a `PostToolUse` call searched, from Claude Code's hook input: a Bash command line, or Grep's pattern under its path. */
export function searchCall(input: unknown): { cwd?: string; command?: string; pattern?: string; toolUseId?: string } | undefined {
  const hook = (input ?? {}) as { tool_name?: unknown; tool_input?: Record<string, unknown>; cwd?: unknown; tool_use_id?: unknown }
  const args = hook.tool_input ?? {}
  const cwd = typeof hook.cwd === "string" && hook.cwd ? hook.cwd : undefined
  const id = typeof hook.tool_use_id === "string" ? { toolUseId: hook.tool_use_id } : {}
  if (hook.tool_name === "Bash" && typeof args.command === "string" && args.run_in_background !== true) return { ...(cwd ? { cwd } : {}), command: args.command, ...id }
  if (hook.tool_name === "Grep" && typeof args.pattern === "string") {
    const under = typeof args.path === "string" && args.path ? path.resolve(cwd ?? "/", args.path) : cwd
    return { ...(under ? { cwd: under } : {}), pattern: args.pattern, ...id }
  }
  return undefined
}

/** The id of the `UserPromptSubmit` hook MendCode registers at `initialize` (`replyLanguage`). */
const REPLY_LANGUAGE_HOOK = "mendcode-reply-language"

/** The prompt of a `UserPromptSubmit` hook input; empty when Claude Code sent none. */
export function submittedPrompt(input: unknown): string {
  const prompt = (input ?? {}) as { prompt?: unknown }
  return typeof prompt.prompt === "string" ? prompt.prompt : ""
}

/** The id of the `PreToolUse` hook that keeps MendCode's main-agent tools from Claude Code's own sub-agents. */
const SUBAGENT_TOOLS_HOOK = "mendcode-subagent-tools"
/** MendCode's tools only the main agent uses: the advisor, workflows, sub-agents of its own (threads, loops) and the user-facing ones. */
const MAIN_AGENT_TOOLS = "mcp__mendcode__(advisor|workflow_.*|threads|loop|sidebar|remember|worktree|packages|pr_watch|session_meta)|mcp__mendcode_threads__.*"

/** What a sub-agent may still do with `threads`: look, under the same approvals as the chat it works for. */
const THREAD_READS = new Set<unknown>(["list", "stats", "read", "search"])

/** A `PreToolUse` answer: a call one of Claude Code's sub-agents makes (it carries `agent_id`) is refused, the main agent's goes on. Reading other chats is not refused. */
export function subagentToolAnswer(input: unknown) {
  const hook = (input ?? {}) as { agent_id?: unknown; tool_name?: unknown; tool_input?: { action?: unknown } }
  if (typeof hook.agent_id !== "string" || !hook.agent_id) return {}
  const threads = hook.tool_name === "mcp__mendcode__threads"
  if (threads && THREAD_READS.has(hook.tool_input?.action)) return {}
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${String(hook.tool_name)} is for the main agent only${threads ? `, except action=${[...THREAD_READS].join(", ")}` : ""}; a sub-agent does its task with its other tools and reports back.` } }
}

/** The id of the `PreToolUse` hook of a chat that only thinks (`strictReadOnly`): it sees every call, also the ones an allow rule lets through unasked. */
const STRICT_READ_HOOK = "mendcode-strict-read"

/**
 * The calls that hook hears in every other process, which a chat may start thinking in while background work keeps it alive: all but the
 * reading ones, MendCode's own and those the overlap hook already sees, so an ordinary turn pays for it only on a rare call.
 */
const strictFallback = (ownTools: string | undefined, overlap: boolean) => `^(?!(?:${["Read", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite", "AskUserQuestion", "ToolSearch", ...(overlap ? ONE_TREE_TOOLS.split("|") : [])].join("|")})$${ownTools ? `|${ownTools}` : ""}).*$`

/** Why a call is refused while a chat only thinks an idea through; nothing for reading, asking the user and MendCode's own tools, which check themselves. */
export function strictReadRefusal(input: unknown, ownTools?: string): string | undefined {
  const name = String((input as { tool_name?: unknown } | undefined)?.tool_name ?? "")
  if (name === "AskUserQuestion" || name === "ToolSearch" || (ownTools && name.startsWith(ownTools)) || claudeToolPermission(name) === "read") return undefined
  return "Nothing is built while the idea is being thought through: only read tools run. Go on from what you can read."
}

/** What a `PostToolUse` call wrote and printed, from Claude Code's hook input. */
export function oneTreeCall(input: unknown): { written: string[]; output: string; cwd?: string; agent?: string } {
  const hook = (input ?? {}) as { tool_name?: unknown; tool_input?: Record<string, unknown>; tool_response?: unknown; cwd?: unknown; agent_id?: unknown }
  const args = hook.tool_input ?? {}
  const file = typeof args.file_path === "string" ? args.file_path : typeof args.notebook_path === "string" ? args.notebook_path : undefined
  const written = hook.tool_name !== "Bash" && file ? [file] : []
  const response = hook.tool_response as { stdout?: unknown; stderr?: unknown } | string | undefined
  const output = typeof response === "string" ? response : hook.tool_name === "Bash" ? [response?.stdout, response?.stderr].filter((part) => typeof part === "string").join("\n") : ""
  // A call one of Claude Code's own sub-agents made carries its `agent_id`: each sub-agent is a writer of its own.
  return { written, output, ...(typeof hook.cwd === "string" ? { cwd: hook.cwd } : {}), ...(typeof hook.agent_id === "string" && hook.agent_id ? { agent: hook.agent_id.slice(0, 80) } : {}) }
}

type Connection = {
  sessionId: SessionId
  transport: ClaudeTransport
  model: ClaudeModelChoice
  permission: ClaudePermissionMode
  pending: Map<string, { resolve(value: any): void; reject(error: Error): void }>
  ready: Promise<void>
  turn?: ActiveTurn
  /** The turn changed Claude Code's MCP servers: the process ends with the turn (or once its background tasks end), and the next one starts with them. */
  reload?: boolean
  /** The process asks MendCode before every tool call (`strictReadOnly`), so no allow rule of the user's own settings lets one through. */
  strict?: boolean
  idle?: TimerHandle
  closed: boolean
  /** Background tasks Claude Code reports running (`background_tasks_changed`): while any runs, the process is kept. */
  background: number
  /** Every background task this process reported running: a notice about any other one (orphaned by an earlier process) is not this process's to answer. */
  tasks: Set<string>
  /**
   * A turn ended here before Claude Code finished stopping it (`CANCEL_GRACE_MS`): its last records are dropped up to its `result`,
   * or until Claude Code starts the next turn's message, which comes after them.
   */
  draining?: boolean
  /** Messages Claude Code started and has not reported done (`command_lifecycle`): with none, a cancelled turn leaves nothing to drain. */
  inFlight?: Set<string>
  /**
   * A turn Claude Code started on its own after a background task ended, with no MendCode turn open: its records wait here until the
   * notice the daemon was given for it becomes a turn, which then shows them instead of sending anything.
   */
  unsolicited?: { notice: string; records: ClaudeMessage[] }
  /**
   * A "send now" message handed to `turn`. Claude Code may stop that turn and answer the message as its next one, or take the message
   * into the turn and answer it there; either way it reports the message `started` (`command_lifecycle`), and from then on the records
   * belong to the message's own turn, so a turn still open at that point ends there.
   */
  handoff?: { uuid: string; turn: ActiveTurn }
  /** Claude Code reports what becomes of each message (`command_lifecycle`): only then is a message steered into a running turn. */
  lifecycle?: boolean
  /** `environmentKey` of the credentials the process started with. */
  envKey: string
  /** The credential names it started with (never the values), so a removed one is unset in its next Bash command. */
  envNames: string[]
  /** Its file of credential updates (`environment-refresh.ts`), sourced before each Bash command. */
  envDelta?: string
  /** The visible point, not the extra room Claude Code can use inside a turn. */
  compactAt: number | undefined
  /** The compaction window MendCode's policy started the process with, extra room included. */
  compactWindow?: number
  /** Ended turns whose background agents still run: their records go on to that turn's mapper, and from it to the daemon. */
  agentTurns: Array<ReturnType<typeof createTurnMapper>>
  /**
   * Tasks a sub-agent's own tools run, by task id, from Claude Code's `task_started` (`owned_by_subagent`) to their `task_notification`.
   * Claude Code 2.1.317 reports a sub-agent's long Bash call this way; the call belongs to that agent's thread, and the main agent never
   * answers its end, so it is no background task of the session's own.
   */
  agentTasks: Set<string>
  /** What each recent Bash, Monitor or Agent call runs, by tool use id, then by the task id Claude Code gives it (`task_started`): a daemon restart says which commands it stopped. */
  launches?: Map<string, string>
  /** Searches whose `PostToolUse` hook added the code graph's answer, by tool use id, with the identifiers answered: their result's `meta.graphHint`. */
  hinted?: Map<string, number>
  /** Shell and edit calls running now, by tool use id, as overlap notes know them: their `PostToolUse` ends them. */
  overlaps?: Map<string, OverlapHandle>
  /** The tasks TaskCreate and TaskUpdate keep in this process, so every turn's card shows the whole list. */
  plan: ClaudePlan
  /** What of the process's running token total (`result.modelUsage`) is already counted: a turn is its growth since. */
  spendMark: ClaudeSpendMark
  /** How many records the process wrote: a turn's liveness (`watchStall`). */
  records: number
}

/** The uuid a turn's message carries into Claude Code, the same for the same turn in every process: an undo names it to `rewind_conversation`. */
export function messageUuid(turnId: string): string {
  const hex = createHash("sha256").update(turnId).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function sameModel(a: ClaudeModelChoice, b: ClaudeModelChoice) {
  return (a.model ?? "") === (b.model ?? "") && (a.effort ?? "") === (b.effort ?? "") && !a.fast === !b.fast && (a.advisor ?? "") === (b.advisor ?? "")
}

const ENGINE_FLAGGED_REASON = "Claude Code asks about this call even though the session is in full access."

function toolDetail(name: string, args: Record<string, any>, reason: unknown) {
  const body = name === "Bash" ? String(args.command ?? "") : name === "Write" ? `${String(args.file_path ?? "")}\n\n${String(args.content ?? "")}` : name === "Edit" ? `${String(args.file_path ?? "")}\n\n- ${String(args.old_string ?? "")}\n+ ${String(args.new_string ?? "")}` : JSON.stringify(args, null, 2)
  const why = typeof reason === "string" && reason ? `${reason.replace(/\x1b\[[0-9;]*m/g, "")}\n\n` : ""
  return `${why}${body}`.slice(0, MAX_TEXT)
}

/**
 * Engine backed by the user's own Claude Code (`claude`), driven through the stream-json protocol of the official
 * Agent SDK. Claude Code runs its own agent loop, tools, CLAUDE.md, skills and MCP with its own login; MendCode shows
 * the turn, answers tool permissions, questions and plan approval, and reads the subscription's rate limits.
 * No credentials are read or copied. One process per session stays up between turns and is resumed after a stop.
 */
/** Claude Code reminds the model of plan mode only now and then, so every turn in plan carries a short note; module-wide because a turn with its own MCP servers runs in a fresh engine. */
const planNotes = createPlanTurnNotes("tool")

export function createClaudeEngine(options: {
  bin?: string
  clock?: Clock
  /** Silence after which a turn is interrupted. Unset (the default) never cuts one: Claude Code times out and retries its own API
   *  calls, and a long think over images can be quiet for minutes, so the turn runs as long as it would in Claude Code itself. */
  idleMs?: number
  processIdleMs?: number
  /** Daemon-owned per-process flags, never saved to the user's configuration. */
  processArgs?: string[]
  waitingForMcp?: (() => boolean) | undefined
  cwdFor(sessionId: SessionId): string
  /** Flags for one session's process, the same every time it starts (the daemon's own MCP bridge). */
  sessionArgs?(sessionId: SessionId): string[]
  /**
   * The prefix of the tools the daemon serves this process itself. The daemon asks for their approval and draws their cards
   * when it runs them, so here they are allowed without a second question and get no second card.
   */
  ownTools?: string
  /**
   * An applied plan: the session moves to the plan's destination agent (the reviewer's choice, else the configured one), as
   * the native engine does. `false`: its agent is read-only, so nothing moved and the plan cannot be implemented here.
   */
  planApplied?(sessionId: SessionId, destination: string | undefined): boolean | void
  /** Text added after Claude Code's own system prompt for a project directory: what MendCode draws that Claude Code's terminal does not. */
  appendSystem?(cwd: string, sessionId: SessionId): string | undefined
  /**
   * What each of Claude Code's own sub-agents is told when it starts (its `SubagentStart` hook): they get a system prompt of
   * their own, without the main one's, so MendCode's tools (the code graph first) would otherwise go unused by them.
   */
  subagentContext?(sessionId: SessionId): Promise<string | undefined>
  /** One tree (docs/one-tree.md): told what each Bash or write call wrote and printed; a line it returns reaches the model as that call's context. */
  /**
   * The `language` setting's line for one user message (docs/prompt-modes.md), given to Claude Code by its `UserPromptSubmit` hook as
   * `additionalContext`: Claude Code adds it to that message for the model, out of the transcript, so every message restates it.
   */
  replyLanguage?(sessionId: SessionId, text: string): Promise<string | undefined> | string | undefined
  /** Where each session's language line is kept for Claude Code's automatic compaction (`PreCompact` reads it); tests name their own. */
  languageDir?: string
  /**
   * Compaction ahead (docs/compaction.md): the summary written in the background and swapped in when Claude Code compacts, so the
   * turn does not stop for it. `dir` holds the hooks module and prompt files; `config` is `compaction` from the settings, read at
   * each process start; `prompt` the compaction prompt for a project. Applies to processes whose compaction window is known.
   */
  ahead?: { dir: string; config(): AheadConfig | undefined; prompt(cwd: string): string }
  oneTree?(input: { sessionId: SessionId; cwd: string; written: string[]; output: string }): string | undefined
  /**
   * Overlap notes (docs/overlap.md): Claude Code's shell and edit calls, its sub-agents' too, start (`PreToolUse`) and end
   * (`PostToolUse`) here; a call another one overlapped gets the line as context, a same-file edit race is denied.
   */
  overlap?: { begin(input: { sessionId: SessionId; agent?: string; cwd: string; tool: string; command?: string; files?: readonly string[] }): Promise<OverlapHandle | undefined> }
  /**
   * The code graph's answer for a text search (docs/code-graph.md, "Graph answers in a text search"): asked by a `PostToolUse` hook
   * after each Grep and Bash call, the main agent's and its sub-agents', with the pattern or the command. What it returns reaches the
   * model as that call's `additionalContext`; the call's own result is never changed, and no answer adds nothing.
   */
  searchHint?(input: { cwd: string; command?: string; pattern?: string }): Promise<{ text: string; identifiers: number } | undefined>
  /**
   * Smart mode (docs/permissions.md): the daemon's own rules judge each request with Claude's tool names, so smart decides the same as with the native engine.
   * `undefined` (a tool it does not judge) and `ask` keep the approval; `allow` runs the call; `deny` refuses it without a prompt.
   */
  smart?(input: { sessionId: SessionId; tool: string; permission: "read" | "write" | "execute"; args: unknown; cwd: string }): { decision: "allow" | "ask" | "deny"; reason: string } | undefined
  /** The session's model, or the turn's own when `override` is given (a per-turn selection; the saved choice is untouched). */
  modelFor(sessionId: SessionId, override?: import("@mendcode/protocol").ModelChoice): ClaudeModelChoice
  /** Persistent session → Claude Code session id, so a restart resumes the conversation. */
  bindings?: { get(sessionId: SessionId): string | undefined; set(sessionId: SessionId, claudeSessionId: string): void }
  /** Restore a dormant transcript before starting Claude Code with its id. Reject to stop the turn. */
  beforeResume?(externalId: string): Promise<void>
  onQuota?(snapshot: QuotaDraft): void
  /** Read at each request: `false` lets a call Claude Code flags in `full` access through unattended (the `engineSafetyPrompts` setting). Unset asks. */
  safetyPrompts?(): boolean | undefined
  readBlob?(ref: BlobRef): Promise<Uint8Array>
  /** Keeps an image a tool result carried (a Read of a picture), owned by the session, so its card can show it. Synchronous: the result's event keeps its place. */
  storeImage?(bytes: Uint8Array, mime: string, sessionId: SessionId): BlobRef | undefined
  /** Variables added to the environment of each Claude Code process, read when one is started for a session on `model` (`claudeCacheEnv`, the sub-agent model). */
  env?(sessionId: SessionId, model: ClaudeModelChoice): Record<string, string> | undefined
  /** Where a process compacts; `context` (what the conversation holds when it starts) past the point asks for a window with room for it. */
  compactPolicy?(sessionId: SessionId, model: ClaudeModelChoice, reportedWindow?: number, context?: number): { window: number; point: number; auto: boolean } | undefined
  /** The context the session's last recorded call left, for a session this engine has not run yet; undefined when unknown or compacted since. */
  lastContext?(sessionId: SessionId): number | undefined
  /** The session's `/env` credentials: in the process environment, and their names in the appended system prompt. */
  environment?(sessionId: SessionId): EngineEnvironment | undefined
  /**
   * Subscribes to `/env` saves. With it, a credential saved, changed or removed while a process runs reaches that process's next Bash
   * command (`environment-refresh.ts`); the process is still replaced between turns when it can be, so its model learns the names.
   */
  onEnvironmentChange?(listener: () => void): () => void
  /** Where the running processes' credential updates are kept (private, emptied on first use); a temporary folder without it. */
  environmentDir?: string
  /** A bridged turn's own engine shares its parent's updates folder. */
  environmentRefresh?: ReturnType<typeof createEnvironmentRefresh>
  transportFactory?(input: { args: string[]; cwd: string; env?: Record<string, string> }): ClaudeTransport
  /**
   * A session's Claude Code process started with this pid. The daemon records it as the session's own, so a `mendcode` client
   * run from that process's tools is known by its session. Returns what to call when the process has ended.
   */
  onProcess?(sessionId: SessionId, pid: number): (() => void) | void
  trace?: (direction: "in" | "out", line: string) => void
  /** Queue a notice in a session (a background task ended). Without it, what Claude Code does on its own between turns is not shown. */
  notify?(sessionId: SessionId, text: string): void
  /** The background tasks Claude Code has running for a session, each time that list changes. */
  /** Claude Code's background tasks changed; `stop` asks it to stop one of them (its `stop_task` control request). */
  onBackground?(sessionId: SessionId, tasks: Array<{ id: string; description: string; kind: string; command?: string }>, stop: (taskId: string) => Promise<void>): void
  /** A session's Claude Code process ended, why, and how many background tasks it still had running (they end with it). */
  onClose?(sessionId: SessionId, reason: string, background: number): void
  /** What a background agent does after the turn that started it ended: items under that turn (the agent's thread). */
  onAgentEvent?(sessionId: SessionId, turnId: TurnId, event: EngineEvent): void
  /** Most automatic resumes of one turn Claude Code ended on a network or provider failure (the native engine's backoff); default `DEFAULT_NETWORK_RETRIES`. */
  retries?: number
  /** Waits between those resumes (a test passes an instant one). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** Whether the provider's host answers again, so a wait ends early; defaults to a HEAD request to the Anthropic API. */
  probe?: () => Promise<boolean>
  /** Most automatic resumes after a lost connection; unset waits out an outage of any length, until the user cancels. */
  networkRetries?: number
  /**
   * When a silent turn's process is taken for hung (`STALL_*`); `false` never. A hung process is ended and the turn resumed in a
   * fresh one, as after a network failure.
   */
  stall?: { checkMs: number; socketlessMs: number; limitMs: number } | false
  /** Whether a process holds an internet socket; defaults to `lsof` or `/proc`. Undefined: this machine cannot tell. */
  sockets?: (pid: number) => Promise<boolean | undefined>
}): EnginePort & { stop(reason?: string): void; busy(): boolean } {
  const clock = options.clock ?? realClock
  const idleMs = options.idleMs
  const processIdleMs = options.processIdleMs ?? DEFAULT_PROCESS_IDLE_MS
  const probe = options.probe ?? (() => probeUrl({ url: ANTHROPIC_HOST }))
  const stall = options.stall === false ? undefined : options.stall ?? { checkMs: STALL_CHECK_MS, socketlessMs: STALL_SOCKETLESS_MS, limitMs: STALL_LIMIT_MS }
  const sockets = options.sockets ?? (async (pid: number) => (await import("./sockets")).hasInternetSockets(pid))
  const connections = new Map<SessionId, Connection>()
  let stopGeneration = 0
  // Only with credentials to pass on; a bridged turn's engine shares its parent's (one folder, one owner).
  const envRefresh = options.environment ? options.environmentRefresh ?? createEnvironmentRefresh({ dir: options.environmentDir, inherited: process.env.CLAUDE_ENV_FILE }) : undefined
  /** After an `/env` save: each running process gets the session's current credentials in its delta, or loses the delta when they match what it started with. */
  const refreshEnvironment = () => {
    for (const connection of connections.values()) {
      if (connection.closed || !connection.envDelta || !envRefresh) continue
      const environment = options.environment?.(connection.sessionId)
      envRefresh.write(connection.envDelta, environmentKey(environment) === connection.envKey ? "" : environmentDelta(environment?.values ?? {}, connection.envNames))
    }
  }
  const stopEnvironmentWatch = envRefresh ? options.onEnvironmentChange?.(refreshEnvironment) : undefined
  /** Turns that took a session's process (or are starting it, or reading their attachments) and have not installed `connection.turn` yet: the process is not idle. */
  const preparing = new Map<SessionId, number>()
  const isolatedEngines = new Set<ReturnType<typeof createClaudeEngine>>()
  /**
   * A bridged turn's own process (`externalMcp`) that still runs background agents when its turn ended, by session. It is kept, so
   * they finish instead of ending with the turn; the session's next turns run in it until none is left, then it stops.
   */
  const kept = new Map<SessionId, ReturnType<typeof createClaudeEngine>>()
  const inTurn = new Set<ReturnType<typeof createClaudeEngine>>()
  /** The bridge each bridged process starts with: the latest turn's, so a restart never points at a released lease. */
  const bridges = new WeakMap<ReturnType<typeof createClaudeEngine>, { current: NonNullable<TurnInput["externalMcp"]>; /** Lets go of the token the running process was started with. */ drop?: () => void }>()
  /** Once for each start, however many ways the end of the process is noticed. */
  const letGo = (bridge: { drop?: () => void } | undefined) => { const drop = bridge?.drop; if (bridge) delete bridge.drop; drop?.() }
  const settle = (sessionId: SessionId, isolated: ReturnType<typeof createClaudeEngine>) => {
    if (inTurn.has(isolated)) return
    if (isolated.busy()) { kept.set(sessionId, isolated); return }
    if (kept.get(sessionId) === isolated) kept.delete(sessionId)
    isolated.stop("its bridged turn ended")
    letGo(bridges.get(isolated))
    isolatedEngines.delete(isolated)
  }
  /** Undos waiting for the session's next process: the turn whose message its conversation is cut before. */
  const pendingRewinds = new Map<SessionId, TurnId>()
  /**
   * A bridged turn runs in its own engine, so an undo waiting here goes to that engine before the turn: it is cut there, before
   * the turn's message, and never stays behind to cut a later conversation. False when Claude Code did not apply it.
   */
  async function handRewind(sessionId: SessionId, engine: ReturnType<typeof createClaudeEngine>): Promise<boolean> {
    const turnId = pendingRewinds.get(sessionId)
    if (!turnId) return true
    pendingRewinds.delete(sessionId)
    return (await engine.rewind?.({ sessionId, turnId }).catch(() => false)) === true
  }
  /** The permission mode of each session's last turn, for a `/compact` that has to start the process again. */
  type Session = { mode: PermissionMode; model: ClaudeModelChoice; window?: number; /** What the conversation holds, as last measured. */ context?: number; due?: TurnId; requested?: TurnId; blocked?: boolean }
  const modes = new Map<SessionId, Session>()
  function policyFor(id: SessionId, model: ClaudeModelChoice, context?: number) {
    if (!options.compactPolicy || process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || options.environment?.(id)?.values.CLAUDE_CODE_AUTO_COMPACT_WINDOW) return undefined
    const session = modes.get(id)
    return options.compactPolicy(id, model, session?.model.model === model.model ? session?.window : undefined, context)
  }
  /** What the conversation holds before a turn. Unknown once `/compact` failed: Claude Code then manages the context, with no extra room. */
  function contextOf(id: SessionId): number | undefined {
    const session = modes.get(id)
    return session?.blocked ? undefined : session?.context ?? options.lastContext?.(id)
  }
  function unavailable(id: SessionId) {
    const live = connections.get(id)
    return !!(live?.turn || live?.background || live?.unsolicited || live?.draining || live?.agentTurns.some((mapper) => mapper.hasBackgroundAgents()) || kept.get(id)?.busy() || preparing.has(id) || pendingRewinds.has(id))
  }
  /** A `/compact` sent to Claude Code, by its turn: what Claude Code reported of it (`compact_boundary`, then the summary it continues from). */
  const compactions = new Map<TurnId, { preTokens?: number; postTokens?: number; summary?: string; done?: true; automatic?: boolean }>()
  let nextRequest = 1
  /** Whether processes are asked for the text of the model's thinking (`--thinking-display`); off once a `claude` that does not know the flag exited at start. */
  let thinkingDisplay = true
  /** A process started with the flag has answered, so a later exit is never put down to it. */
  let thinkingDisplayAccepted = false

  function write(connection: Connection, line: string) {
    options.trace?.("out", line)
    connection.transport.write(line)
  }

  function control(connection: Connection, request: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
    const requestId = `mend-${nextRequest++}`
    return new Promise((resolve, reject) => {
      const settled = () => { timer.cancel(); signal?.removeEventListener("abort", withdraw) }
      const giveUp = () => {
        settled()
        connection.pending.delete(requestId)
        reject(new Error(`[CLAUDE]: no answer to ${String(request.subtype)}`))
      }
      // The answer is no longer wanted: Claude Code stops working on it.
      const withdraw = () => {
        if (!connection.closed) write(connection, JSON.stringify({ type: "control_cancel_request", request_id: requestId }))
        giveUp()
      }
      const timer = clock.setTimer(CONTROL_TIMEOUT_MS, giveUp)
      connection.pending.set(requestId, {
        resolve: (value) => (settled(), resolve(value)),
        reject: (error) => (settled(), reject(error)),
      })
      signal?.addEventListener("abort", withdraw, { once: true })
      write(connection, controlRequest(requestId, request))
    })
  }

  /**
   * Ends a session's process. Its background tasks end with it, so their list is emptied: a row for an agent that no longer runs is
   * never left behind. Why it ended is said (`onClose`), so a lost background agent can be traced to what stopped it.
   */
  /** Overlap notes stop counting one call as running; what it printed is not looked at. */
  function endOverlap(connection: Connection, toolUseId: string) {
    const handle = connection.overlaps?.get(toolUseId)
    connection.overlaps?.delete(toolUseId)
    void handle?.end("", false)
  }

  /** Overlap notes stop counting this process's calls as running. */
  function endOverlaps(connection: Connection) {
    for (const id of [...connection.overlaps?.keys() ?? []]) endOverlap(connection, id)
  }

  function close(connection: Connection, reason: string) {
    if (connection.closed) return
    connection.closed = true
    endOverlaps(connection)
    connection.idle?.cancel()
    if (connections.get(connection.sessionId) === connection) connections.delete(connection.sessionId)
    if (connection.envDelta) envRefresh?.end(connection.envDelta)
    connection.transport.close()
    // The sub-agents of ended turns ran in this process: they end with it, said under their turns, so none stays counted as running.
    for (const mapper of connection.agentTurns) mapper.stopBackground({ reason: ENGINE_EXITED })
    connection.agentTurns = []
    const background = connection.background
    connection.background = 0
    options.onClose?.(connection.sessionId, reason, background)
    if (background) options.onBackground?.(connection.sessionId, [], async () => { throw new Error("[CLAUDE]: the Claude Code process has ended") })
  }

  async function answerPermission(connection: Connection, message: ClaudeMessage) {
    const request = message.request ?? {}
    const name = String(request.tool_name ?? "tool")
    const args: Record<string, any> = request.input && typeof request.input === "object" ? request.input : {}
    const turn = connection.turn
    const allow = (updatedInput: Record<string, unknown> = args, extra: Record<string, unknown> = {}) => ({ behavior: "allow", updatedInput, ...extra })
    const deny = (reason: string) => ({ behavior: "deny", message: reason })
    const decide = async (): Promise<Record<string, unknown>> => {
      if (!turn) return deny("No MendCode turn is running.")
      const ask = async (request: Parameters<TurnInput["ask"]>[0]): Promise<EngineResolution> => {
        turn.waitingUser = true
        turn.watchdog?.cancel()
        try {
          return await turn.input.ask(request)
        } finally {
          turn.waitingUser = false
          turn.touch()
        }
      }
      if (name === "AskUserQuestion") {
        // A batch holds at most 32 questions (the protocol's limit); Claude Code asks four at most.
        const questions: any[] = Array.isArray(args.questions) ? args.questions.filter((entry: unknown) => entry && typeof entry === "object").slice(0, 32) : []
        if (!questions.length) return deny("The question was empty.")
        const options = (question: any) => (Array.isArray(question.options) ? question.options : []).slice(0, 9).map((option: any) => ({ label: String(option?.label ?? "").slice(0, 120) || "(empty)", ...(option?.description ? { description: String(option.description).slice(0, 300) } : {}) }))
        // One question keeps the plain single form every client knows; several go as one batch, answered together (Claude asks up to four).
        const answer = questions.length === 1
          ? await ask({ kind: "question", title: String(questions[0].header ?? "Question").slice(0, 80), detail: String(questions[0].question ?? ""), options: options(questions[0]), multiple: questions[0].multiSelect === true })
          : await ask({ kind: "question", title: `Asked ${questions.length} questions`, detail: "", questions: questions.map((question) => ({ header: String(question.header ?? "Question").slice(0, 30) || "Question", question: String(question.question ?? "").slice(0, 500) || "Question", options: options(question), ...(question.multiSelect === true ? { multiple: true } : {}) })) })
        if (answer.kind !== "answer") return deny("The user did not answer.")
        // Claude Code reads one string per question text; a multiple choice is its labels joined with ", ". Unanswered questions are left out.
        if (questions.length === 1) return allow({ ...args, answers: { [String(questions[0].question)]: answer.text } })
        const answers = Object.fromEntries(questions.flatMap((question, index) => {
          const text = (answer.answers?.[index] ?? []).join(", ")
          return text ? [[String(question.question), text]] : []
        }))
        return allow({ ...args, answers })
      }
      if (name === "ExitPlanMode") {
        // The same review page the native engine opens (docs/plan-review.md); Claude Code leaves plan mode on its own, so only apply continues.
        const markdown = String(args.plan ?? "").trim().slice(0, 30_000) || "(empty plan)"
        const file = claudePlanFile(markdown, args.planFilePath ?? args.plan_file_path)
        const answer = await ask({ kind: "approval", title: "Review plan", detail: "", tool: "plan_review", permission: "write", planReview: { markdown, phase: "implementation", destination: "build", ...(file ? { file } : {}) } })
        // No decision (the daemon restarted, the request was cancelled or the turn ended): the user did not reject the plan, and the model must not say so.
        if (answer.kind === "abandoned") return deny("Plan review was interrupted before the user decided (no approval and no rejection). Do not treat this as a rejection: ask the user whether to continue, or wait.")
        const reply = answer.kind === "plan_review" ? answer : answer.kind === "approve" ? { action: "apply" as const } : answer.kind === "deny" ? { action: "reject" as const, reason: answer.reason } : { action: "close" as const }
        if (reply.action === "accept" || reply.action === "close") return deny("The user did not approve the plan.")
        if (reply.action === "edit") return deny(`The user edited the plan; revise it from this Markdown and submit it again:\n\n${"markdown" in reply && reply.markdown ? reply.markdown : markdown}`)
        if (reply.action === "reject") return deny(reply.reason ? `The user wants changes to the plan: ${reply.reason}` : "The user did not approve the plan.")
        if (options.planApplied?.(turn.input.sessionId, "destination" in reply ? reply.destination : undefined) === false) return deny("Plan approved, but this agent is read-only: it cannot implement. Give the user the approved plan as your answer.")
        turn.input.setPermissionMode("permission" in reply && reply.permission ? reply.permission : PLAN_APPLY_DEFAULT)
        connection.permission = "default"
        return allow()
      }
      if (options.ownTools && name.startsWith(options.ownTools)) return allow()
      const mode: PermissionMode = turn.input.permissionMode()
      const permission = claudeToolPermission(name)
      // Claude Code in bypass mode sends no request for ordinary tools: one that arrives is its own safety check (a dangerous `rm`, a protected path).
      // Full access is the user's choice to run unattended, so it is allowed; `engineSafetyPrompts: true` shows it as an approval instead.
      const flagged = mode === "full" && connection.permission === "bypassPermissions" && options.safetyPrompts?.() === true
      if (!flagged && (mode === "full" || (mode === "edits" && permission === "write"))) return allow()
      if (mode === "plan" && permission !== "read") return deny(turn.input.readOnlyRun === true ? "This run is read-only: only read tools are allowed; answer from what you can read." : "Plan mode: only reading is allowed until the plan is approved.")
      // `description` is Claude's short label (often just the file name); only `decision_reason` says why it asks.
      let smartReason: string | undefined
      if (mode === "smart" && !flagged) {
        const judged = options.smart?.({ sessionId: turn.input.sessionId, tool: name, permission, args, cwd: options.cwdFor(turn.input.sessionId) })
        if (judged?.decision === "allow") return allow()
        if (judged?.decision === "deny") return deny(`smart mode never runs this: ${judged.reason}`)
        smartReason = judged?.reason
      }
      const hasReason = typeof request.decision_reason === "string" && request.decision_reason.trim()
      const reason = flagged && !hasReason ? ENGINE_FLAGGED_REASON : !hasReason && smartReason ? smartReason : request.decision_reason
      const answer = await ask({ kind: "approval", title: String(request.title ?? claudeToolTitle(name, args)).slice(0, 200), detail: toolDetail(name, args, reason), tool: name, permission, ...(flagged ? { engineFlagged: true as const } : {}) })
      if (answer.kind === "approve") {
        // Only one call: the rules Claude suggests for "always" never apply to a call its own safety check flagged.
        if (flagged) return allow()
        // Mode suggestions (setMode acceptEdits) would move Claude away from MendCode's mode, so only rules are kept.
        const suggestions = Array.isArray(request.permission_suggestions) ? request.permission_suggestions.filter((rule: any) => rule?.type === "addRules") : []
        // "Always" in MendCode means this session: Claude's suggested rules are kept in memory, never written to settings.
        return answer.scope === "session" && suggestions.length ? allow(args, { updatedPermissions: suggestions.map((rule: any) => ({ ...rule, destination: "session" })) }) : allow()
      }
      return deny(answer.kind === "deny" && answer.reason ? answer.reason : "The user denied this.")
    }
    const response = await decide().catch((error: Error) => deny(error.message))
    if (!connection.closed) write(connection, controlResponse(String(message.request_id), response))
  }

  /** A hook registered at `initialize`; every callback is answered, an empty one when there is nothing to add, so Claude Code never waits. */
  async function answerHook(connection: Connection, message: ClaudeMessage) {
    if (message.request?.callback_id === SUBAGENT_TOOLS_HOOK) {
      if (!connection.closed) write(connection, controlResponse(String(message.request_id), subagentToolAnswer(message.request?.input)))
      return
    }
    // The shell and edit hook answers for it too: a process kept for its background agents leaves those calls to it.
    if (message.request?.callback_id === STRICT_READ_HOOK || (message.request?.callback_id === OVERLAP_HOOK && connection.turn?.input.strictReadOnly === true)) {
      const input = connection.turn?.input
      const refuse = input?.strictReadOnly === true && input.permissionMode() === "plan" ? strictReadRefusal(message.request?.input, options.ownTools) : undefined
      if (!connection.closed && (refuse || message.request?.callback_id === STRICT_READ_HOOK)) return write(connection, controlResponse(String(message.request_id), refuse ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refuse } } : {}))
    }
    if (message.request?.callback_id === OVERLAP_HOOK) {
      let refuse: string | undefined
      try {
        const call = overlapCall(message.request?.input)
        const handle = call?.toolUseId ? await options.overlap?.begin({ sessionId: connection.sessionId, ...(call.agent ? { agent: call.agent } : {}), cwd: call.cwd ?? options.cwdFor(connection.sessionId), tool: call.tool, ...(call.command !== undefined ? { command: call.command } : {}), ...(call.files ? { files: call.files } : {}) }) : undefined
        if (handle?.refuse) refuse = handle.refuse
        else if (handle && call?.toolUseId) {
          const open = connection.overlaps ??= new Map()
          if (open.size >= MAX_OVERLAP_CALLS) {
            const [oldest, stale] = open.entries().next().value!
            open.delete(oldest)
            void stale.end("", false)
          }
          open.set(call.toolUseId, handle)
        }
      } catch { refuse = undefined }
      if (!connection.closed) write(connection, controlResponse(String(message.request_id), refuse ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refuse } } : {}))
      return
    }
    if (message.request?.callback_id === ONE_TREE_HOOK) {
      let line: string | undefined
      try {
        const call = oneTreeCall(message.request?.input)
        line = options.oneTree?.({ sessionId: call.agent ? `${connection.sessionId}#${call.agent}` as SessionId : connection.sessionId, cwd: call.cwd ?? options.cwdFor(connection.sessionId), written: call.written, output: call.output })
        const id = (message.request?.input as { tool_use_id?: unknown } | undefined)?.tool_use_id
        const handle = typeof id === "string" ? connection.overlaps?.get(id) : undefined
        if (handle) {
          connection.overlaps!.delete(id as string)
          const note = await handle.end(call.output).catch(() => undefined)
          if (note) line = line ? `${line}\n${note.line}` : note.line
        }
      } catch { line = undefined }
      if (!connection.closed) write(connection, controlResponse(String(message.request_id), line ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: line } } : {}))
      return
    }
    if (message.request?.callback_id === GRAPH_SEARCH_HOOK) {
      // Additive context only: whatever happens here, the search's own result reaches the model untouched.
      let hint: { text: string; identifiers: number } | undefined
      const call = searchCall(message.request?.input)
      try {
        hint = call ? await options.searchHint?.({ cwd: call.cwd ?? options.cwdFor(connection.sessionId), ...(call.command !== undefined ? { command: call.command } : {}), ...(call.pattern !== undefined ? { pattern: call.pattern } : {}) }) : undefined
      } catch { hint = undefined }
      const toolUseId = call?.toolUseId ?? (typeof message.request?.tool_use_id === "string" ? message.request.tool_use_id : undefined)
      if (hint?.text && toolUseId) {
        const hinted = connection.hinted ??= new Map()
        if (hinted.size >= MAX_HINTED_CALLS) hinted.delete(hinted.keys().next().value!)
        hinted.set(toolUseId, hint.identifiers)
      }
      if (!connection.closed) write(connection, controlResponse(String(message.request_id), hint?.text ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: hint.text } } : {}))
      return
    }
    if (message.request?.callback_id === REPLY_LANGUAGE_HOOK) {
      // A MendCode notice about the session's own work (`authority.synthetic`) is English whatever the user writes: it keeps the user's language.
      const prompt = submittedPrompt(message.request?.input)
      const input = connection.turn?.input
      // The turn's own message is judged by the user's words alone: an agent's instructions travel in front of it, in English.
      const own = input !== undefined && input.text.length > 0 && prompt.includes(input.text.slice(0, 200))
      // One written while the turn runs is not the turn's own: a notice among them is no more the user's words than one that starts a turn.
      const steered = connection.turn?.steeredWords ?? []
      const at = steered.findIndex((each) => prompt.includes(each.text))
      const words = at >= 0 ? steered.splice(at, 1)[0]!.words : !own ? prompt : input.authority?.synthetic === true ? "" : input.authority?.pasted ?? input.authority?.text ?? prompt
      const line = await Promise.resolve(options.replyLanguage?.(connection.sessionId, words)).catch(() => undefined)
      if (line) await keepLanguage(connection.sessionId, line)
      if (!connection.closed) write(connection, controlResponse(String(message.request_id), line ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: line } } : {}))
      return
    }
    const context = message.request?.callback_id === SUBAGENT_HOOK ? await options.subagentContext?.(connection.sessionId).catch(() => undefined) : undefined
    if (!connection.closed) write(connection, controlResponse(String(message.request_id), context ? { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: context } } : {}))
  }

  function onMessage(connection: Connection, message: ClaudeMessage) {
    if (message.type === "control_response") {
      const response = message.response ?? {}
      const pending = connection.pending.get(String(response.request_id))
      if (!pending) return
      connection.pending.delete(String(response.request_id))
      if (response.subtype === "error") pending.reject(new Error(`[CLAUDE]: ${String(response.error ?? "control request failed")}`))
      else pending.resolve(response.response)
      return
    }
    if (message.type === "control_request") {
      if (message.request?.subtype === "can_use_tool") void answerPermission(connection, message)
      else if (message.request?.subtype === "hook_callback") void answerHook(connection, message)
      else write(connection, JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: `unsupported: ${String(message.request?.subtype)}` } }))
      return
    }
    if (message.type === "control_cancel_request") return
    if (message.type === "system" && message.subtype === "init" && typeof message.session_id === "string") {
      options.bindings?.set(connection.sessionId, message.session_id)
      return
    }
    if (message.type === "command_lifecycle") {
      connection.lifecycle = true
      const steered = connection.turn
      if (typeof message.command_uuid === "string") {
        if (message.state === "started") (connection.inFlight ??= new Set()).add(message.command_uuid)
        else if (message.state === "completed") connection.inFlight?.delete(message.command_uuid)
      }
      if (steered && message.command_uuid === steered.uuid) {
        steered.ownQueued = message.state === "queued"
        // Claude Code started this turn's message: what it writes from now on is this turn's, not the tail of a cancelled one.
        if (message.state === "started") { steered.begun = true; connection.draining = false }
        // Done without ever being started: Claude Code dropped the message (it already held its uuid). Nothing will answer it.
        else if (message.state === "completed" && !steered.begun && !steered.interrupted && !steered.input.text.startsWith("/")) {
          steered.mapper.finish("interrupted")
          steered.finish({ status: "error", code: DROPPED, message: "[CLAUDE]: Claude Code dropped this turn's message without answering it" })
          return
        }
      }
      // Done or dropped: no hook asks about it any more, and its words must not answer for another message.
      if (steered && message.state !== "queued" && message.state !== "started") steered.steeredWords = steered.steeredWords.filter((each) => each.uuid !== message.command_uuid)
      if (steered && typeof message.command_uuid === "string" && steered.steered.has(message.command_uuid) && message.state !== "queued") {
        steered.steered.delete(message.command_uuid)
        const read = steered.reads.get(message.command_uuid)
        steered.reads.delete(message.command_uuid)
        read?.(message.state === "started")
        if (message.state === "started") delete steered.held
        else if (steered.held && !steered.steered.size) {
          // Claude Code dropped the last message the turn's result waited on: the turn ends with that result after all.
          steered.mapper.finish(steered.held.status === "ok" ? (steered.interrupted ? "interrupted" : "ok") : "error")
          steered.finish(steered.held)
        }
      }
      const handoff = connection.handoff
      if (handoff && message.command_uuid === handoff.uuid && message.state === "started") {
        delete connection.handoff
        if (connection.turn === handoff.turn) {
          handoff.turn.mapper.finish("ok")
          handoff.turn.finish({ status: "ok" })
        }
      }
      return
    }
    if (message.type === "rate_limit_event") {
      const quota = claudeQuota(message.rate_limit_info, clock.now())
      if (quota) options.onQuota?.(quota)
      return
    }
    noteLaunch(connection, message)
    if (message.type === "system" && message.subtype === "background_tasks_changed" && Array.isArray(message.tasks)) {
      // A process being ended can list its tasks once more before it exits: its end was already reported, and nothing would clear that list.
      if (connection.closed) return
      const tasks = (message.tasks as Array<Record<string, unknown>>).filter((task) => task && typeof task.task_id === "string")
        .map((task) => {
          const command = String(task.command ?? connection.launches?.get(String(task.task_id)) ?? connection.launches?.get(String(task.tool_use_id ?? "")) ?? "").slice(0, 300)
          return { id: String(task.task_id), description: String(task.description ?? "").slice(0, 200), kind: String(task.task_type ?? ""), ...(command ? { command } : {}) }
        })
      connection.background = tasks.length
      for (const task of tasks) connection.tasks.add(task.id)
      // The new list is reported first, also when the process closes right after: close reports nothing once the count is zero.
      options.onBackground?.(connection.sessionId, tasks, async (taskId) => {
        if (connection.closed) throw new Error("[CLAUDE]: the Claude Code process has ended")
        await control(connection, { subtype: "stop_task", task_id: taskId })
      })
      if (tasks.length) connection.idle?.cancel()
      // An MCP, effort, fast or advisor change waited for the background tasks; with none left and no turn open, the process restarts now.
      // A response Claude Code is giving on its own (unsolicited) is not cut: the turn that adopts it ends the process (`finish`).
      else if (!connection.turn && connection.reload && !connection.unsolicited && !preparing.has(connection.sessionId)) close(connection, "a change waited for the background tasks (MCP servers, effort or fast)")
      else if (!connection.turn) keepIdle(connection)
      return
    }
    if (message.type === "user" && connection.overlaps?.size && Array.isArray(message.message?.content)) {
      // A failed call has no `PostToolUse`: its result ends it, so the next try on the same file is not taken for a second edit at once.
      for (const part of message.message.content) if (part?.type === "tool_result" && part.is_error === true) endOverlap(connection, String(part.tool_use_id))
    }
    if (agentTask(connection, message)) return
    if (message.type === "assistant" && !message.parent_tool_use_id) showSentMessages(connection, message)
    adoptOrphanAgent(connection, message)
    // A background agent of an ended turn: its records go to that turn; Claude Code's notice that it ended is also read below.
    const owner = connection.agentTurns.find((mapper) => mapper.owns(message))
    if (owner) {
      owner.accept(message)
      // The mapper stays after its agents end (`MAX_AGENT_TURNS` of them): a message sent to an ended agent starts it again, and its records still go to it.
      if (message.parent_tool_use_id) return
    }
    // The rest of a turn already ended by esc: nothing of it belongs to the next one.
    if (connection.draining) {
      if (message.type === "result") { connection.draining = false; markProcessSpend(connection.spendMark, message) }
      return
    }
    const turn = connection.turn
    if (!turn) {
      if (message.type === "result" && !connection.unsolicited) markProcessSpend(connection.spendMark, message)
      return void between(connection, message)
    }
    const compaction = compactions.get(turn.input.turnId)
    if (compaction && message.type === "system" && message.subtype === "compact_boundary") {
      const facts = message.compact_metadata ?? {}
      compaction.done = true
      if (typeof facts.pre_tokens === "number") compaction.preTokens = facts.pre_tokens
      if (typeof facts.post_tokens === "number") compaction.postTokens = facts.post_tokens
    } else if (compaction?.done && compaction.summary === undefined && message.type === "user" && message.isSynthetic && typeof message.message?.content === "string") compaction.summary = message.message.content
    else if (!compaction && message.type === "system" && !message.parent_tool_use_id) showOwnCompaction(turn, message)
    if (message.type === "result" && turn.ownQueued) return void markProcessSpend(connection.spendMark, message)
    accept(turn, message)
    // Claude Code reads a message typed while it works with the running step's tool results. Written once those results are out, it
    // already sent them on and the message waits a whole step more; so queued messages go to it while the step's tools run.
    if (message.parent_tool_use_id) return
    // A tool call is known from its first streamed block (`--include-partial-messages`) or from the whole assistant message.
    const block = message.type === "stream_event" ? message.event?.content_block : undefined
    if (message.event?.type === "content_block_start" && block?.type === "tool_use" && typeof block.id === "string") {
      turn.toolsOpen.add(block.id)
      return void steerQueued(connection, turn)
    }
    if (!Array.isArray(message.message?.content)) return
    const parts = message.message.content as Array<{ type?: string; id?: unknown; tool_use_id?: unknown }>
    if (message.type === "assistant") {
      for (const part of parts) if (part?.type === "tool_use" && typeof part.id === "string") turn.toolsOpen.add(part.id)
      if (turn.toolsOpen.size) void steerQueued(connection, turn)
    } else if (message.type === "user" && parts.some((part) => part?.type === "tool_result")) {
      for (const part of parts) if (part?.type === "tool_result" && typeof part.tool_use_id === "string") turn.toolsOpen.delete(part.tool_use_id)
      void steerQueued(connection, turn)
    }
  }

  /** Keeps what a Bash, Monitor or Agent call runs (`launches`), and moves it to the task id Claude Code starts it as. */
  function rememberLaunch(connection: Connection, toolUseId: string, name: string, input: Record<string, unknown>) {
    if (!LAUNCH_TOOLS.has(name)) return
    const text = String(input.command ?? input.description ?? input.prompt ?? "").split("\n")[0]!.trim().slice(0, 300)
    if (!text) return
    const launches = (connection.launches ??= new Map())
    if (launches.size >= MAX_LAUNCHES && !launches.has(toolUseId)) launches.delete(launches.keys().next().value!)
    launches.set(toolUseId, name === "Bash" ? text : `${name}: ${text}`)
  }

  function noteLaunch(connection: Connection, message: ClaudeMessage) {
    if (message.type === "assistant" && Array.isArray(message.message?.content)) {
      for (const part of message.message.content as Array<{ type?: string; id?: unknown; name?: unknown; input?: Record<string, unknown> }>) {
        if (part?.type === "tool_use" && typeof part.id === "string") rememberLaunch(connection, part.id, String(part.name), part.input ?? {})
      }
    } else if (message.type === "system" && message.subtype === "task_started" && typeof message.task_id === "string" && typeof message.tool_use_id === "string") {
      const text = connection.launches?.get(message.tool_use_id)
      if (text) { connection.launches!.delete(message.tool_use_id); connection.launches!.set(message.task_id, text) }
    }
  }

  /**
   * True for Claude Code's notice that a sub-agent's own tool started or ended (`agentTasks`). Its tool is already drawn in the
   * agent's thread; read as a background task of the session, its end opened a turn of the main agent that showed the agent's
   * command as a message and held the queue until Claude Code next answered.
   */
  /**
   * A sub-agent no turn of this process started (launched before a daemon restart, started again by `SendMessage`) is taken by the
   * running turn: Claude Code's notice that it started opens its thread there instead of its work being dropped.
   */
  function adoptOrphanAgent(connection: Connection, message: ClaudeMessage) {
    const mapper = connection.turn?.mapper
    if (!mapper || mapper.owns(message) || connection.agentTurns.some((earlier) => earlier.owns(message))) return
    // Only Claude Code's start notice: a sub-agent record can come before the turn's own Agent call is registered.
    if (message.type !== "system" || message.subtype !== "task_started" || message.task_type !== "local_agent" || message.owned_by_subagent === true) return
    const toolUseId = message.tool_use_id
    if (typeof toolUseId !== "string" || !toolUseId || mapper.isAgentCall(toolUseId)) return
    const taskId = typeof message.task_id === "string" && message.task_id ? message.task_id : undefined
    // Started again by this turn's `SendMessage`: the notice names that call, and the agent's records its first call, which no turn of
    // this process showed. The agent is then keyed by its id, which both carry.
    const key = mapper.knowsToolUse(toolUseId) ? taskId && `task:${taskId}` : toolUseId
    if (!key) return
    const description = typeof message.description === "string" && message.description.trim() ? message.description.trim() : "resumed sub-agent"
    mapper.adoptAgent({ toolUseId: key, ...(taskId ? { taskId } : {}), description, ...(typeof message.subagent_type === "string" ? { agent: message.subagent_type } : {}) })
  }

  /** The main agent's `SendMessage` to a sub-agent, from this turn or an earlier one, shows in that sub-agent's thread. */
  function showSentMessages(connection: Connection, message: ClaudeMessage) {
    const content = message.message?.content
    if (!Array.isArray(content)) return
    for (const part of content) {
      if (part?.type !== "tool_use" || part.name !== "SendMessage" || typeof part.id !== "string") continue
      const args = part.input as { to?: unknown; message?: unknown } | undefined
      if (typeof args?.to !== "string" || typeof args.message !== "string") continue
      const sent = { toolUseId: part.id, to: args.to, text: args.message }
      if (connection.turn?.mapper.sentToAgent(sent)) continue
      connection.agentTurns.some((mapper) => mapper.sentToAgent(sent))
    }
  }

  function agentTask(connection: Connection, message: ClaudeMessage): boolean {
    if (message.type !== "system" || typeof message.task_id !== "string") return false
    if (message.subtype === "task_started" && message.owned_by_subagent === true) {
      if (connection.agentTasks.size >= MAX_AGENT_TASKS) connection.agentTasks.clear()
      connection.agentTasks.add(message.task_id)
      return true
    }
    return message.subtype === "task_notification" && connection.agentTasks.delete(message.task_id)
  }

  /** Writes what the user queued while the turn runs to Claude Code, which takes it into the turn the way it takes a typed message. */
  async function steerQueued(connection: Connection, turn: ActiveTurn) {
    const take = turn.input.takeQueued
    if (!take || !connection.lifecycle) return
    if (turn.steering) return void (turn.steerAgain = true)
    turn.steering = true
    try {
      for (let count = 0; count < 64 && !turn.interrupted && connection.turn === turn && !connection.closed; count++) {
        turn.steerAgain = false
        const queued = await take(turn.toolsOpen.size ? { whileTools: true } : undefined)
        if (!queued) {
          if (turn.steerAgain) continue
          break
        }
        let body: Awaited<ReturnType<typeof content>>
        try {
          body = await content({ ...turn.input, ...queued })
        } catch (error) {
          // Never written: it goes back to the queue (a message taken at a tool result becomes the turn's, as before).
          queued.read?.(false)
          throw error
        }
        const uuid = randomUUID()
        turn.steered.add(uuid)
        if (queued.read) turn.reads.set(uuid, queued.read)
        // No `authority`: a notice about the session's own background work.
        if (options.replyLanguage && queued.text) turn.steeredWords.push({ uuid, text: queued.text.slice(0, 200), words: !queued.authority || queued.authority.synthetic ? "" : queued.authority.pasted ?? queued.authority.text })
        write(connection, userMessage(body, uuid))
      }
    } catch {
      // A message that could not be read stays where the actor put it; the turn goes on.
    } finally {
      turn.steering = false
      turn.steerAgain = false
    }
  }

  /**
   * Claude Code compacting on its own as the context fills, inside a turn: `status` `compacting` opens a compaction item and its
   * `compact_boundary` closes it with the tokens before and after, so the session shows it as any compaction. A `status` that
   * reports a failed compaction closes it as an error.
   */
  function showOwnCompaction(turn: ActiveTurn, message: ClaudeMessage) {
    if (message.subtype === "status" && message.status === "compacting") {
      if (turn.ownCompaction) return
      turn.ownCompaction = turn.input.newItemId()
      return void turn.input.emit({ type: "item.started", itemId: turn.ownCompaction, kind: "compaction", meta: { compactionMethod: "Claude Code" } })
    }
    const failed = message.subtype === "status" && typeof message.compact_result === "string" && message.compact_result !== "success"
    if (message.subtype !== "compact_boundary" && !failed) return
    const itemId = turn.ownCompaction ?? turn.input.newItemId()
    if (!turn.ownCompaction) turn.input.emit({ type: "item.started", itemId, kind: "compaction", meta: { compactionMethod: "Claude Code" } })
    delete turn.ownCompaction
    if (failed) return void turn.input.emit({ type: "item.completed", itemId, status: "error", text: `Claude Code could not compact its context${typeof message.compact_error === "string" ? `: ${message.compact_error}` : "."}`.slice(0, MAX_TEXT) })
    const facts = message.compact_metadata ?? {}
    const text = typeof facts.pre_tokens === "number" && typeof facts.post_tokens === "number" ? `Claude Code compacted its context: ~${facts.pre_tokens} → ~${facts.post_tokens} tokens.` : "Claude Code compacted its context."
    turn.input.emit({ type: "item.completed", itemId, status: "ok", text, ...(typeof facts.post_tokens === "number" && facts.post_tokens > 0 ? { meta: { postTokens: Math.round(facts.post_tokens) } } : {}) })
  }

  function accept(turn: ActiveTurn, message: ClaudeMessage, final = true) {
    turn.touch()
    const result = turn.mapper.accept(message)
    if (result && final) {
      const outcome = signInHint(resultOutcome(result))
      // Claude Code still holds a message steered into this turn: it answers that next, and the turn ends with that answer.
      if (turn.steered.size && !turn.interrupted && outcome.status === "ok") return void (turn.held = outcome)
      turn.mapper.finish(outcome.status === "ok" ? (turn.interrupted ? "interrupted" : "ok") : "error")
      turn.finish(outcome)
    }
  }

  /**
   * A record with no MendCode turn open. When a background task ends, Claude Code tells the model and answers on its own: the daemon
   * gets a notice for it, and that turn's records are kept until the notice runs (`runTurn` shows them then). Anything else is dropped.
   */
  function between(connection: Connection, message: ClaudeMessage) {
    if (message.type === "system" && message.subtype === "task_notification") {
      if (!options.notify || connection.unsolicited) return
      // Claude Code answers on its own only for a task of this live process. A process MendCode is ending reports its tasks
      // killed, and a resumed one reports the tasks an earlier process left (orphaned) into the conversation without answering:
      // a notice for either would reach the model as a message from the user.
      if (connection.closed || !connection.tasks.has(String(message.task_id))) return
      const summary = typeof message.summary === "string" && message.summary.trim() ? message.summary.trim() : `Background task ${String(message.task_id ?? "")} ended (${String(message.status ?? "unknown")})`
      const output = typeof message.output_file === "string" ? message.output_file.trim() : ""
      const notice = `${summary.slice(0, 500)}${output ? `\nOutput: ${output.slice(0, 500)}` : ""}`
      connection.unsolicited = { notice, records: [] }
      connection.idle?.cancel()
      options.notify(connection.sessionId, notice)
      return
    }
    if (!connection.unsolicited || message.type === "system" && message.subtype === "init") return
    // Past the cap only its end is kept: the turn that adopts the records must still see Claude Code's `result`, or it waits for ever.
    if (connection.unsolicited.records.length < MAX_UNSOLICITED || message.type === "result") connection.unsolicited.records.push(message)
  }

  /**
   * A turn whose process stopped making progress is ended here, and `runTurn` resumes it in a fresh process. Hung means: no record
   * for a while, no tool of the main agent running, nobody asked anything, and the API reachable (while offline it is only probed
   * again at the next check), then either no internet socket at all (`socketlessMs`) or silence past `limitMs`.
   */
  function watchStall(connection: Connection, turn: ActiveTurn) {
    if (!stall) return
    // Silence is read at each check from the count of records, so streaming costs one increment a record and no clock read.
    // It counts from the turn's start: the process may have been idle before it.
    let seen = connection.records
    let quietSince = clock.now()
    const silence = () => {
      if (connection.records !== seen) { seen = connection.records; quietSince = clock.now() }
      return clock.now() - quietSince
    }
    const current = () => connection.turn === turn && !connection.closed
    const check = async () => {
      if (!current()) return
      if (await hung(connection, turn, silence) && current()) {
        const minutes = Math.max(1, Math.round(silence() / 60_000))
        turn.mapper.finish("interrupted")
        turn.finish({ status: "error", code: STALLED, message: `[CLAUDE]: Claude Code made no progress for ${minutes} min with the API reachable` })
        close(connection, "made no progress")
        return
      }
      if (current()) turn.stallCheck = clock.setTimer(stall.checkMs, () => void check())
    }
    turn.stallCheck = clock.setTimer(stall.checkMs, () => void check())
  }

  async function hung(connection: Connection, turn: ActiveTurn, silence: () => number): Promise<boolean> {
    if (!stall) return false
    // Read first, so the silence also restarts after a tool run or a question that produced records.
    const quiet = silence()
    if (turn.waitingUser || turn.interrupted || turn.toolsOpen.size > 0 || options.waitingForMcp?.()) return false
    if (quiet < Math.min(stall.socketlessMs, stall.limitMs)) return false
    if (!(await probe().catch(() => false))) return false
    // A record may have come while the probe ran.
    const silent = silence()
    if (silent >= stall.limitMs) return true
    if (silent < stall.socketlessMs) return false
    const pid = connection.transport.pid
    if (pid === undefined || (await sockets(pid).catch(() => undefined)) !== false) return false
    return silence() >= stall.socketlessMs
  }

  function keepIdle(connection: Connection) {
    connection.idle?.cancel()
    if (!connection.closed && connection.background === 0 && !connection.unsolicited) connection.idle = clock.setTimer(processIdleMs, () => close(connection, "idle"))
  }

  /** The window a process started with `env` compacts at: its variable, else the daemon's own. */
  function compactWindow(env: Record<string, string | undefined>): number | undefined {
    const value = Number(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined
  }

  // Claude Code compacts on its own when the context fills; that summary is what the next turns read most. A `PreCompact` command
  // hook prints it instructions: write the summary in the user's language, the line the last user message carried, kept in a file
  // written only when it changes. Without it an English summary moved a Spanish session to English for good.
  const languageDir = options.languageDir ?? path.join(tmpdir(), `mendcode-${process.getuid?.() ?? 0}-claude-language`)
  const languageFile = (sessionId: SessionId) => path.join(languageDir, `${sessionId}.txt`)
  const writtenLanguage = new Map<SessionId, string>()
  async function keepLanguage(sessionId: SessionId, line: string) {
    if (writtenLanguage.get(sessionId) === line) return
    try {
      await mkdir(languageDir, { recursive: true, mode: 0o700 })
      await writeFile(languageFile(sessionId), `Write the summary in the user's language. ${line}\n`, { mode: 0o600 })
      writtenLanguage.delete(sessionId)
      writtenLanguage.set(sessionId, line)
      if (writtenLanguage.size > 500) writtenLanguage.delete(writtenLanguage.keys().next().value!)
    } catch { /* the summary then follows Claude Code's own default */ }
  }
  const compactLanguageArgs = (sessionId: SessionId): string[] => options.replyLanguage
    ? ["--settings", JSON.stringify({ hooks: { PreCompact: [{ matcher: "auto", hooks: [{ type: "command", command: `cat '${languageFile(sessionId).replaceAll("'", "'\\''")}' 2>/dev/null || true` }] }] } })]
    : []

  /**
   * What a new process for `sessionId` is started with to compact ahead, when the mode is `ahead` and its compaction window is known.
   * Failing to write the module leaves Claude Code compacting on its own.
   */
  async function aheadFor(sessionId: SessionId, model: ClaudeModelChoice): Promise<{ args: string[]; env: Record<string, string> } | undefined> {
    const ahead = options.ahead
    if (!ahead) return undefined
    const compact = policyFor(sessionId, model)
    const policy = claudeAheadPolicy(ahead.config(), compact ? compact.auto ? compact.point + CLAUDE_COMPACT_RESERVE : compact.window : compactWindow({ ...options.env?.(sessionId, model), ...options.environment?.(sessionId)?.values }))
    if (!policy) return undefined
    try {
      const [plugin, promptFile, readyFile] = await Promise.all([ensureAheadPlugin(ahead.dir), aheadPromptFile(ahead.dir, ahead.prompt(options.cwdFor(sessionId))), aheadReadyFile(ahead.dir, sessionId)])
      return aheadProcess({ plugin, promptFile, readyFile, policy, languageFile: options.replyLanguage ? languageFile(sessionId) : undefined })
    } catch {
      return undefined
    }
  }

  async function open(sessionId: SessionId, model: ClaudeModelChoice, permission: PermissionMode, withThinkingDisplay: boolean, ahead: { args: string[]; env: Record<string, string> } | undefined, context: number | undefined, strict: boolean, signal: AbortSignal, generation: number): Promise<Connection> {
    const cwd = options.cwdFor(sessionId)
    const environment = options.environment?.(sessionId)
    // Fast mode and a session's run limits may each bring `--settings`: one merged value, so neither depends on how a repeated option is read.
    const args = mergeSettingsArgs([...claudeArgs({ ...model, permission, resume: options.bindings?.get(sessionId), thinkingDisplay: withThinkingDisplay, appendSystem: [options.appendSystem?.(cwd, sessionId), MCP_RELOAD_NOTE, options.replyLanguage ? REPLY_LANGUAGE_NOTE : undefined, environment?.note].filter(Boolean).join("\n\n") }), ...compactLanguageArgs(sessionId), ...(ahead?.args ?? []), ...(options.sessionArgs?.(sessionId) ?? []), ...(options.processArgs ?? [])])
    // Inspect the final arguments: a fork can supply its parent through process arguments instead of a binding.
    if (options.beforeResume) {
      for (const [index, arg] of args.entries()) {
        if (arg !== "--resume" && !arg.startsWith("--resume=")) continue
        const id = arg === "--resume" ? args[index + 1] : arg.slice("--resume=".length)
        if (!id || id.startsWith("-")) throw new Error("[COLD]: missing Claude session id; resume cancelled")
        try { await options.beforeResume(id) }
        catch (error) {
          throw new Error(`[COLD]: could not restore Claude session ${id}: ${error instanceof Error ? error.message : String(error)}`)
        }
        const running = connections.get(sessionId)
        if (running && !running.closed) return running
      }
    }
    if (generation !== stopGeneration || signal.aborted) throw new Error("[COLD]: Claude launch cancelled")
    const refresh = envRefresh?.start()
    const compact = policyFor(sessionId, model, context)
    const extra = { ...options.env?.(sessionId, model), ...(compact ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compact.window) } : {}), ...environment?.values, ...ahead?.env, ...refresh?.env }
    const env = Object.keys(extra).length ? { env: extra } : {}
    const transport = options.transportFactory?.({ args, cwd, ...env }) ?? spawnClaude({ bin: options.bin ?? "claude", args, cwd, ...env })
    // A new conversation's running total starts at zero; a resumed one's starts from what the session spent before, unknown until its first result.
    const spendMark: ClaudeSpendMark = options.bindings?.get(sessionId) ? {} : { spend: {} }
    const connection: Connection = { sessionId, transport, model, permission: claudePermissionMode(permission), pending: new Map(), ready: Promise.resolve(), closed: false, background: 0, tasks: new Set(), agentTurns: [], agentTasks: new Set(), envKey: environmentKey(environment), envNames: Object.keys(environment?.values ?? {}), ...(refresh ? { envDelta: refresh.delta } : {}), compactAt: compact?.point ?? compactWindow(extra), ...(compact ? { compactWindow: compact.window } : {}), plan: createClaudePlan(), spendMark, records: 0, ...(strict ? { strict } : {}) }
    connections.set(sessionId, connection)
    if (options.onProcess && transport.pid) {
      const ended = options.onProcess(sessionId, transport.pid)
      if (ended) void transport.exited.then(ended, ended)
    }
    let over = false
    void (async () => {
      try {
        for await (const line of transport.lines) {
          connection.records++
          options.trace?.("in", line)
          let message: ClaudeMessage
          try {
            message = JSON.parse(line)
          } catch {
            continue
          }
          onMessage(connection, message)
        }
      } catch {
        // The process went away; handled below.
      }
      exited()
    })()
    // A process killed while a child it started still holds its output open never ends its records: its exit ends it after a grace.
    void transport.exited.then(() => { if (!connection.closed) clock.setTimer(EXIT_GRACE_MS, exited) }, () => {})
    function exited() {
      if (over) return
      over = true
      const tail = transport.stderrTail()
      for (const pending of connection.pending.values()) pending.reject(new Error(`[CLAUDE]: process exited${tail ? `: ${tail}` : ""}`))
      connection.pending.clear()
      // This turn's background agents die with the process: they end in the turn itself, while it is still open.
      connection.turn?.mapper.stopBackground({ reason: ENGINE_EXITED })
      connection.turn?.mapper.finish("error")
      connection.turn?.finish({ status: "error", code: "claude_exited", message: `[CLAUDE]: claude exited during the turn${tail ? `: ${tail.slice(-1_000)}` : ""}` })
      close(connection, `process exited${tail ? `: ${tail.slice(-200)}` : ""}`)
    }
    const hooks = { ...(options.subagentContext ? { SubagentStart: [{ hookCallbackIds: [SUBAGENT_HOOK] }] } : {}), PreToolUse: [{ matcher: MAIN_AGENT_TOOLS, hookCallbackIds: [SUBAGENT_TOOLS_HOOK] }, { matcher: strict ? ".*" : strictFallback(options.ownTools, options.overlap !== undefined), hookCallbackIds: [STRICT_READ_HOOK] }, ...(options.overlap ? [{ matcher: ONE_TREE_TOOLS, hookCallbackIds: [OVERLAP_HOOK] }] : [])], ...(options.oneTree || options.overlap || options.searchHint ? { PostToolUse: [...(options.oneTree || options.overlap ? [{ matcher: ONE_TREE_TOOLS, hookCallbackIds: [ONE_TREE_HOOK] }] : []), ...(options.searchHint ? [{ matcher: GRAPH_SEARCH_TOOLS, hookCallbackIds: [GRAPH_SEARCH_HOOK] }] : [])] } : {}), ...(options.replyLanguage ? { UserPromptSubmit: [{ hookCallbackIds: [REPLY_LANGUAGE_HOOK] }] } : {}) }
    connection.ready = control(connection, { subtype: "initialize", hooks }).then(() => undefined)
    return connection
  }

  async function keepForBackground(connection: Connection, model: ClaudeModelChoice) {
    if ((connection.model.model ?? "") !== (model.model ?? "")) {
      await connection.ready
      await control(connection, { subtype: "set_model", model: model.model ?? "default" })
      connection.model = { ...connection.model, model: model.model }
    }
    if (!sameModel(connection.model, model)) connection.reload = true
  }

  async function connectionFor(input: TurnInput): Promise<Connection> {
    const generation = stopGeneration
    const packing = compactions.get(input.turnId)
    // An automatic compaction stays on the model of the turn it follows; a manual one takes the session's model now.
    const model = (!packing || packing.automatic ? modes.get(input.sessionId)?.model : undefined) ?? options.modelFor(input.sessionId, input.selection?.model)
    // An internal read-only run (a PR review, a report-only loop) is in plan mode only to stay read-only: Claude Code runs it in its
    // default mode, so its own plan-mode reminders never reach the run, and every tool that would change something is refused here.
    const mode = input.readOnlyRun === true && input.permissionMode() === "plan" ? "ask" : input.permissionMode()
    let connection = connections.get(input.sessionId)
    // Background agents live in the process: while any runs, a new model is switched live (`set_model`) and what only a start sets
    // (effort, fast, advisor) waits until they end (`reload`), so a model change never ends them. A bridged turn's kept process too:
    // a turn on the same model joins it with the bridge it has, and so does this one.
    if (connection && !connection.closed && connection.background > 0 && !sameModel(connection.model, model)) await keepForBackground(connection, model)
    // Effort is fixed when Claude Code starts, so a new model or effort restarts the process and resumes the session.
    // New `/env` credentials restart it too, unless a background agent would be lost: they wait for the next start.
    // An MCP change that waited for background tasks is made before a turn once none runs.
    const pointChanged = connection && !connection.unsolicited && connection.background === 0 && connection.compactAt !== (policyFor(input.sessionId, model)?.point ?? compactWindow({ ...options.env?.(input.sessionId, model) }))
    // A `/compact` needs no room. A live process about to compact on this message starts again when a wider window is safe, so it answers first.
    const context = packing ? undefined : contextOf(input.sessionId)
    const crowded = connection?.compactWindow !== undefined && context !== undefined && !connection.unsolicited && connection.background === 0
      && context >= connection.compactWindow - CLAUDE_COMPACT_RESERVE - CROWDED_TOKENS && (policyFor(input.sessionId, model, context)?.window ?? 0) > connection.compactWindow
    // Once `/compact` failed Claude Code manages the context: a process still running with the wider window starts again with its own.
    const widened = !packing && modes.get(input.sessionId)?.blocked === true && connection?.compactWindow !== undefined && !connection.unsolicited && connection.background === 0
      && connection.compactWindow > (policyFor(input.sessionId, model)?.window ?? Infinity)
    // A chat that starts or stops thinking an idea through (its checks and its tools are set when Claude Code starts).
    const strict = packing ? connection?.strict === true : input.strictReadOnly === true
    const strictChanged = connection !== undefined && !connection.unsolicited && (connection.strict === true) !== strict
    if (connection && connection.background === 0 && (!sameModel(connection.model, model) || (connection.reload && connection.unsolicited === undefined) || connection.envKey !== environmentKey(options.environment?.(input.sessionId)) || pointChanged || crowded || widened || strictChanged)) {
      close(connection, !sameModel(connection.model, model) ? `model, effort or fast changed (${connection.model.model ?? "default"}/${connection.model.effort ?? "default"}${connection.model.fast ? "/fast" : ""} → ${model.model ?? "default"}/${model.effort ?? "default"}${model.fast ? "/fast" : ""})` : connection.reload ? "MCP servers changed" : pointChanged ? "compaction point changed" : crowded ? "room to answer before compacting" : widened ? "compacts at its own point again" : strictChanged ? "a Blueprint draft opened or ended" : "credentials changed")
      connection = undefined
    }
    let ahead: { args: string[]; env: Record<string, string> } | undefined
    if (!connection) {
      ahead = await aheadFor(input.sessionId, model)
      // Another turn of the session may have started one while the module was written.
      connection = connections.get(input.sessionId)
    }
    connection ??= await open(input.sessionId, model, mode, thinkingDisplay, ahead, context, strict, input.signal, generation)
    connection.idle?.cancel()
    try {
      await connection.ready
      thinkingDisplayAccepted ||= thinkingDisplay
    } catch (error) {
      // A `claude` that does not know `--thinking-display` exits at start: it is started once more without the flag, and stays without it.
      if (!thinkingDisplay || thinkingDisplayAccepted || !/process exited/.test(error instanceof Error ? error.message : "")) throw error
      close(connection, "restarted without --thinking-display")
      connection = await open(input.sessionId, model, mode, false, ahead, context, strict, input.signal, generation)
      await connection.ready
      thinkingDisplay = false
    }
    // An undo made while no process ran: the resumed conversation is cut before anything new reaches it.
    const cut = pendingRewinds.get(input.sessionId)
    if (cut) {
      // A prompt sent on an uncut conversation would answer what was undone: when Claude Code does not confirm the cut, this message
      // is not sent and the user is told. The undo is asked once; sending again continues on the conversation as Claude Code has it.
      pendingRewinds.delete(input.sessionId)
      const response = await control(connection, { subtype: "rewind_conversation", target_message_uuid: messageUuid(cut), interrupt_if_running: true }).catch(() => undefined)
      if (!rewindApplied(response)) {
        keepIdle(connection)
        throw new Error(UNDO_NOT_APPLIED)
      }
    }
    const wanted = claudePermissionMode(mode)
    if (connection.permission !== wanted) {
      await control(connection, { subtype: "set_permission_mode", mode: wanted })
      connection.permission = wanted
    }
    // A turn cancelled while this process started leaves it idle once it is ready; this turn holds it now.
    connection.idle?.cancel()
    return connection
  }

  /**
   * The process a turn runs in, or undefined when the turn is cancelled while Claude Code still starts: nothing was sent to it, so
   * the turn ends at once instead of after the start (an undo of its message waits for that end), and the process starts on, idle.
   */
  function unlessCancelled(starting: Promise<Connection>, signal: AbortSignal): Promise<Connection | undefined> {
    return new Promise((resolve, reject) => {
      const cancelled = () => {
        resolve(undefined)
        starting.then((connection) => { if (!connection.turn) keepIdle(connection) }, () => {})
      }
      if (signal.aborted) return cancelled()
      signal.addEventListener("abort", cancelled, { once: true })
      starting.then(
        (connection) => { signal.removeEventListener("abort", cancelled); resolve(connection) },
        (error: unknown) => { signal.removeEventListener("abort", cancelled); reject(error) },
      )
    })
  }

  async function content(input: TurnInput): Promise<Array<Record<string, unknown>>> {
    const block = async (ref: TurnInput["attachments"][number]): Promise<Record<string, unknown>> => {
      if (ref.mime.startsWith("image/") && options.readBlob) {
        const bytes = await options.readBlob(ref).catch(() => undefined)
        if (bytes) return { type: "image", source: { type: "base64", media_type: ref.mime, data: Buffer.from(bytes).toString("base64") } }
      }
      return { type: "text", text: `[attachment ${ref.name ?? ref.sha256.slice(0, 12)} · ${ref.mime} · not sent]` }
    }
    // Inline attachment tokens: the content blocks follow the sentence, each attachment right after its token.
    const layout = layoutAttachments(input.text, input.attachments)
    if (layout) return Promise.all(layout.map((part) => ("text" in part ? { type: "text", text: part.text } : block(input.attachments[part.ref]!))))
    const parts: Array<Record<string, unknown>> = []
    for (const ref of input.attachments) parts.push(await block(ref))
    parts.push({ type: "text", text: input.text })
    return parts
  }

  const port: EnginePort & { stop(reason?: string): void; busy(): boolean } = {
    async runTurn(input) {
      // A process of this session without the bridge that still runs background agents keeps the turn, so they are not ended for it.
      const plain = connections.get(input.sessionId)
      const plainBusy = plain !== undefined && !plain.closed && (plain.background > 0 || plain.unsolicited !== undefined)
      if (input.externalMcp && !plainBusy) {
        if (plain) close(plain, "a turn with its own MCP servers")
        // Background agents of an earlier bridged turn still run in its process: this turn joins them there, so they live on. That
        // process was started with the earlier turn's token: the bridge takes it for this session's live turn (daemon thread-mcp.ts).
        // When that process has to start again (it stopped making progress), it starts with this turn's bridge: the earlier
        // turn's config file went with its turn, and Claude Code refuses to start on it.
        const running = kept.get(input.sessionId)
        const joined = running && bridges.get(running)
        if (running?.busy() && joined) {
          if (!(await handRewind(input.sessionId, running))) return { status: "error", code: "claude_start", message: UNDO_NOT_APPLIED }
          joined.current = input.externalMcp
          inTurn.add(running)
          const turn = processMcpTurn(input)
          try { return await running.runTurn(turn) }
          finally { turn.flushProcessMcp(); inTurn.delete(running); settle(input.sessionId, running) }
        }
        if (running) settle(input.sessionId, running)
        const bridge: { current: NonNullable<TurnInput["externalMcp"]>; drop?: () => void } = { current: input.externalMcp }
        // Read once at each start of the process, which holds that token until it starts again or ends.
        const startArgs = () => {
          const args = bridge.current.args
          letGo(bridge)
          const drop = bridge.current.keep?.()
          if (drop) bridge.drop = drop
          return args
        }
        const { trace: _trace, ...processOptions } = options
        const sessionId = input.sessionId
        // Its background agents ending is when a process kept for them stops.
        // `retries: 0, networkRetries: 0`: this engine's wrapper owns the network retries of a bridged turn, so the budget is spent once, not once per layer.
        const isolated: ReturnType<typeof createClaudeEngine> = createClaudeEngine({ ...processOptions, compactPolicy: (id, model, _reported, context) => policyFor(id, model, context), lastContext: contextOf, ...(envRefresh ? { environmentRefresh: envRefresh } : {}), retries: 0, networkRetries: 0, get processArgs() { return startArgs() },
          // However the process ends, its hold on the token ends with it, whether or not anything settles this engine.
          onClose: (id, reason, background) => { letGo(bridge); options.onClose?.(id, reason, background) }, waitingForMcp: () => bridge.current.waiting?.() === true || options.waitingForMcp?.() === true, cwdFor: () => bridge.current.cwd,
          onBackground: (id, tasks, stop) => { options.onBackground?.(id, tasks, stop); if (!tasks.length) queueMicrotask(() => settle(sessionId, isolated)) } })
        isolatedEngines.add(isolated)
        bridges.set(isolated, bridge)
        await handRewind(sessionId, isolated)
        inTurn.add(isolated)
        const turn = processMcpTurn(input)
        // The process lives for the bridge lease, and on while the background agents it started run. Saved bindings resume the same conversation next turn.
        try { return await isolated.runTurn(turn) }
        finally { turn.flushProcessMcp(); inTurn.delete(isolated); settle(sessionId, isolated) }
      }
      let connection: Connection
      // Until this turn is the connection's `turn`, `refresh` must not read the process as idle: starting it, or reading attachments, takes awaits.
      preparing.set(input.sessionId, (preparing.get(input.sessionId) ?? 0) + 1)
      let prepared = false
      const installed = () => {
        if (prepared) return
        prepared = true
        const left = (preparing.get(input.sessionId) ?? 1) - 1
        if (left > 0) preparing.set(input.sessionId, left)
        else preparing.delete(input.sessionId)
      }
      try {
        const started = await unlessCancelled(connectionFor(input), input.signal)
        if (!started) { installed(); return { status: "ok" } }
        connection = started
      } catch (error) {
        installed()
        const message = error instanceof Error ? error.message : String(error)
        if (message.startsWith("[COLD]:")) return { status: "error", code: "claude_restore", message }
        // Only a `claude` that could not be started is missing; one that started and exited said why, and its words are kept.
        const unstarted = !message.startsWith("[CLAUDE]") && /ENOENT|Executable not found|not found in \$PATH/i.test(message)
        // A start that fails because the chat's folder is not on this machine is not a missing `claude`.
        const folder = unstarted ? options.cwdFor(input.sessionId) : undefined
        if (folder && !existsSync(folder)) return { status: "error", code: "cwd_missing", message: `[CLAUDE]: this chat's folder ${folder} is not on this machine.` }
        return unstarted
          ? { status: "error", code: "claude_missing", message: "[CLAUDE]: `claude` was not found. Install Claude Code and run `claude auth login`." }
          : { status: "error", code: "claude_start", message: message.startsWith("[CLAUDE]") ? message : `[CLAUDE]: ${message}` }
      }
      const body = await content(input).catch((error: unknown) => { installed(); throw error })
      // A slash command (Claude Code's own `/compact`) is sent as typed.
      const planNote = input.text.startsWith("/") ? undefined : planNotes.next(input.sessionId, input.permissionMode() === "plan", input.readOnlyRun === true)
      if (planNote) body.push({ type: "text", text: planNote })
      // A cancel while the process started or the attachments were read: its abort event is gone, so nothing may be sent now.
      if (input.signal.aborted || (compactions.has(input.turnId) && (connection.unsolicited || connection.background > 0))) {
        installed()
        keepIdle(connection)
        return { status: "ok" }
      }
      return new Promise<TurnOutcome>((resolve) => {
        let settled = false
        // The turn's events; once it ended, a background agent it started reports to the daemon under the same turn.
        let sink: (event: EngineEvent) => void = input.emit
        const turn: ActiveTurn = {
          input,
          uuid: turnMessageUuid(input),
          mapper: createTurnMapper({ newItemId: input.newItemId, emit: (event) => sink(event), model: connection.model.model ?? "claude", ownTools: options.ownTools, ...(options.storeImage ? { storeImage: (bytes: Uint8Array, mime: string) => options.storeImage!(bytes, mime, input.sessionId) } : {}), plan: connection.plan, compactAt: connection.compactAt, processMark: connection.spendMark, measuresContext: () => !compactions.has(input.turnId), resultMeta: (toolUseId) => { const identifiers = connection.hinted?.get(toolUseId); connection.hinted?.delete(toolUseId); return identifiers ? { graphHint: identifiers } : undefined }, onTool: (name, args, toolUseId) => { if (changesMcpServers(name, args)) connection.reload = true; if (toolUseId && args) rememberLaunch(connection, toolUseId, name, args) } }),
          waitingUser: false,
          interrupted: false,
          steered: new Set(),
          steeredWords: [],
          reads: new Map(),
          toolsOpen: new Set(),
          touch() {
            turn.watchdog?.cancel()
            if (settled || turn.waitingUser || idleMs === undefined) return
            turn.watchdog = clock.setTimer(idleMs, () => {
              if (options.waitingForMcp?.()) { turn.touch(); return }
              void control(connection, { subtype: "interrupt" }).catch(() => {})
              turn.mapper.finish("interrupted")
              turn.finish({ status: "error", code: "stream_idle", message: `[CLAUDE]: no activity for ${Math.round(idleMs / 1000)} s; turn interrupted` })
            })
          },
          finish(outcome) {
            if (settled) return
            settled = true
            turn.watchdog?.cancel()
            turn.stallCheck?.cancel()
            if (connection.turn === turn) delete connection.turn
            // A call whose `PostToolUse` never came (it failed, the turn stopped) no longer runs once nothing of the turn does.
            if (!turn.mapper.hasBackgroundAgents()) endOverlaps(connection)
            if (turn.mapper.hasBackgroundAgents() && options.onAgentEvent) {
              sink = (event) => options.onAgentEvent?.(connection.sessionId, input.turnId, event)
              connection.agentTurns = retainAgentTurns([...connection.agentTurns, turn.mapper])
            }
            // New MCP servers need a restart; it waits while a background task runs, as it would end with the process.
            if (connection.reload && connection.background === 0) close(connection, "MCP servers changed")
            else keepIdle(connection)
            resolve(outcome)
          },
        }
        connection.turn = turn
        installed()
        turn.touch()
        watchStall(connection, turn)
        // The notice of a turn Claude Code already started on its own: that turn is shown (what it has said so far, then the rest live) and nothing is sent.
        const pending = connection.unsolicited
        delete connection.unsolicited
        const adopted = pending && input.text.trim() === pending.notice.trim() ? pending : undefined
        if (adopted) {
          const results = adopted.records.filter((record) => record.type === "result").length
          let seen = 0
          for (const record of adopted.records) {
            if (record.type === "result") seen++
            // Several ends of their own while nobody watched read as one turn: only the last result in the buffer closes it.
            accept(turn, record, seen === results && record === adopted.records.at(-1))
          }
        }
        input.signal.addEventListener(
          "abort",
          () => {
            turn.interrupted = true
            // A plain interrupt stops every background agent of the session, this turn's and earlier ones', for good. With
            // `spare_background_tasks` (the user stopped only the turn) they run on: this turn's agents keep reporting after it ends.
            // A Claude Code that does not read the field stops them anyway; they then end as it reports them.
            const spare = sparesAgents(input.signal)
            if (!spare) {
              turn.mapper.stopBackground()
              for (const mapper of connection.agentTurns) mapper.stopBackground()
              connection.agentTurns = []
            }
            const stopNow = () => {
              if (settled) return
              turn.mapper.finish("interrupted")
              turn.finish({ status: "ok" })
            }
            // Claude Code stops when its running tool or stream lets it; the user is not kept waiting on that.
            const grace = clock.setTimer(CANCEL_GRACE_MS, () => {
              if (settled) return
              // A Claude Code with no message started and not done (its message was dropped, or it already ended) sends nothing
              // more for this turn: draining then would swallow the next turn's records up to that turn's own `result`.
              connection.draining = !connection.lifecycle || (connection.inFlight?.size ?? 0) > 0
              // A `result` that never comes must not swallow the next turns.
              clock.setTimer(DRAIN_LIMIT_MS, () => { connection.draining = false })
              stopNow()
            })
            void control(connection, { subtype: "interrupt", ...(spare ? { spare_background_tasks: true } : {}) }).catch(() => { grace.cancel(); stopNow() })
          },
          { once: true },
        )
        // Only MendCode's own `/compact` (synthetic) is a command for Claude Code; whatever the user typed is text.
        if (!adopted) write(connection, userMessage(body, turn.uuid, input.authority?.synthetic === true && /^\/compact(\s|$)/.test(input.text)))
        // "Send now": the message goes into this turn as Claude Code's own send-now does (`interrupt` with `send_now`), which ends the
        // step at hand without stopping the background agents a plain interrupt stops. Claude Code closes this turn and answers the
        // message as its next one; those records wait as an unsolicited turn whose notice is the message, and its MendCode turn adopts them.
        // A message queued while the step's tools run goes to Claude Code at once, so it reads it with their results.
        input.onQueued?.(() => {
          if (!settled && connection.turn === turn && turn.toolsOpen.size) void steerQueued(connection, turn)
        })
        input.onSendNow?.((message) => {
          if (settled || turn.interrupted || connection.turn !== turn || connection.unsolicited || connection.closed) return false
          const uuid = randomUUID()
          connection.unsolicited = { notice: message.text, records: [] }
          connection.handoff = { uuid, turn }
          void content({ ...input, ...message })
            .then((parts) => {
              write(connection, userMessage(parts, uuid))
              return control(connection, { subtype: "interrupt", send_now: true, for_user_message_uuids: [uuid] })
            })
            .catch(() => {
              if (connection.unsolicited?.notice === message.text) delete connection.unsolicited
              if (connection.handoff?.uuid === uuid) delete connection.handoff
            })
          return true
        })
      })
    },
    /**
     * `/reload`: Claude Code reads its plugins, hooks and settings only when its process starts, so an idle process ends now and the next
     * message starts one that resumes the same conversation. A running turn or background task is never cut: the process ends once
     * they do (`reload`).
     */
    async refresh(sessionId) {
      const running = kept.get(sessionId)
      const own = connections.get(sessionId)
      const connection = own && !own.closed ? own : undefined
      const later = running ? await running.refresh?.(sessionId) : undefined
      if (!connection) return later
      if (connection.turn || connection.background > 0 || connection.unsolicited || preparing.has(sessionId)) {
        connection.reload = true
        return "later"
      }
      close(connection, "reloaded")
      return later ?? "next"
    },
    async rewind({ sessionId, turnId }) {
      const session = modes.get(sessionId)
      if (session) { delete session.due; delete session.requested; delete session.context }
      const connection = connections.get(sessionId)
      if (!connection || connection.closed) {
        // A bridged turn's process kept for its background agents holds the conversation: the cut is made there.
        const running = kept.get(sessionId)
        if (running) return (await running.rewind?.({ sessionId, turnId }).catch(() => false)) === true
        if (!options.bindings?.get(sessionId)) return false
        pendingRewinds.set(sessionId, turnId)
        return true
      }
      const response = await control(connection, { subtype: "rewind_conversation", target_message_uuid: messageUuid(turnId), interrupt_if_running: true }).catch(() => undefined)
      return rewindApplied(response)
    },
    forget(id) { modes.delete(id) },
    /** Claude Code's own side question: its model reads a copy of the conversation from the prompt cache, runs no tool and keeps nothing. */
    async sideAnswer(input) {
      for (const isolated of isolatedEngines) {
        const answer = await isolated.sideAnswer?.(input)
        if (answer) return answer
      }
      const connection = connections.get(input.sessionId)
      if (!connection || connection.closed || !connection.turn || connection.turn.interrupted) return undefined
      if (input.cache === "cold" && (contextOf(input.sessionId) ?? Infinity) > SIDE_ANSWER_UNCACHED_TOKENS) return undefined
      // The request takes text only.
      const unseen = input.attachments.length ? `\n\n(The message comes with ${input.attachments.length === 1 ? "an image" : `${input.attachments.length} images`} you cannot see here: say that you look at it when you read the message, and guess nothing about it.)` : ""
      const reply = await control(connection, { subtype: "side_question", question: `${input.question}${unseen}`, history: [] }, input.signal).catch(() => undefined)
      // `synthetic`: Claude Code's own words for "no answer", not the model's. The call is counted in the turn's usage.
      return typeof reply?.response === "string" && reply.synthetic !== true ? { text: reply.response } : undefined
    },
    async liveContext(sessionId) {
      for (const isolated of isolatedEngines) {
        const live = await isolated.liveContext?.(sessionId)
        if (live) return live
      }
      const connection = connections.get(sessionId)
      if (!connection || connection.closed) return undefined
      const reply = await control(connection, { subtype: "get_context_usage", detail: "summary" }, AbortSignal.timeout(LIVE_CONTEXT_TIMEOUT_MS)).catch(() => undefined)
      return reply ? (await import("./context-usage")).liveContextOf(reply) : undefined
    },
    needsCompaction(id) {
      const session = modes.get(id)
      if (!session?.due) return false
      const turn = session.due
      delete session.due
      if (unavailable(id) || !policyFor(id, session.model)?.auto) return false
      session.requested = turn
      return true
    },
    /**
     * `/compact` is Claude Code's own: the command goes to its process as a message, as typed in its terminal, and it reports the
     * compaction (`compact_boundary`) and the summary it continues from. Driven through stream-json it has no idle compaction of its
     * own (that is its terminal's), so the daemon's idle compaction sends the same `/compact` just before the cache expires.
     */
    async compact(input) {
      const session = modes.get(input.sessionId)
      const automatic = session?.requested === input.turnId && !input.idle
      if (session) { delete session.due; delete session.requested }
      if (!connections.get(input.sessionId) && !options.bindings?.get(input.sessionId)) return { status: "ok", note: "Nothing to compact: Claude Code has no conversation for this session yet." }
      // After an undo the next request no longer repeats the cached one, so an idle compaction would not save the cache: the undo waits for the next message.
      if (input.idle && pendingRewinds.has(input.sessionId)) return { status: "ok", note: "Not compacted while idle: an undo waits for the next message." }
      if ((automatic || input.idle) && unavailable(input.sessionId)) return { status: "ok", note: "Claude Code is busy or has an undo pending." }
      const record: { preTokens?: number; postTokens?: number; summary?: string; done?: true; automatic?: boolean } = { automatic }
      compactions.set(input.turnId, record)
      const mode = session?.mode ?? "ask"
      // The summary is what the next turns read most: it is written in the user's language, so they do not drift into English.
      const language = await Promise.resolve(options.replyLanguage?.(input.sessionId, "")).catch(() => undefined)
      if ((automatic || input.idle) && (input.signal.aborted || unavailable(input.sessionId) || (automatic && !policyFor(input.sessionId, session.model)?.auto))) {
        compactions.delete(input.turnId)
        return { status: "ok" }
      }
      const text = `/compact ${[input.instructions?.trim(), language ? `Write the summary in the user's language. ${language}` : undefined].filter(Boolean).join("\n\n")}`.trimEnd()
      // `runOnce`, not `port.runTurn`: a network retry resumes the conversation with a message of its own, and a compaction must stay a compaction.
      const outcome = await runOnce({
        ...(automatic ? { [RESEND_UUID]: messageUuid(`${input.turnId}:compact`) } : {}),
        sessionId: input.sessionId,
        turnId: input.turnId,
        text,
        // Not the user's words: the added line must not be taken for the user's language.
        authority: { sourceId: input.turnId, text, synthetic: true },
        attachments: [],
        ...(input.selection ? { selection: input.selection } : {}),
        signal: input.signal,
        newItemId: input.newItemId,
        emit: input.emit,
        ask: async () => ({ kind: "deny", reason: "A compaction runs no tools" }),
        permissionMode: () => mode,
        setPermissionMode: () => {},
      }).catch((error: unknown): TurnOutcome => {
        if (!automatic) throw error
        return { status: "error", code: "claude_compact", message: "Claude Code could not compact this turn." }
      }).finally(() => compactions.delete(input.turnId))
      if (session && record.done) {
        delete session.blocked
        session.context = record.postTokens ?? 0
      }
      if (outcome.status === "error" && outcome.code === "claude_restore") return outcome
      if (automatic && !input.signal.aborted && (outcome.status === "error" || !record.done)) {
        if (session) session.blocked = true
        return { status: "ok", note: "Claude Code could not compact. It will manage this context until it shrinks." }
      }
      if (outcome.status !== "ok" || input.signal.aborted) return outcome
      if (!record.done) return { status: "ok", note: "Claude Code did not compact: it reported no compaction for /compact." }
      const tokens = record.preTokens !== undefined && record.postTokens !== undefined ? `Claude Code compacted its context: ~${record.preTokens} → ~${record.postTokens} tokens.` : "Claude Code compacted its context."
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "compaction", meta: { compactionMethod: "Claude Code" } })
      input.emit({ type: "item.completed", itemId, status: "ok", text: (record.summary ?? tokens).slice(0, MAX_TEXT), ...(record.postTokens !== undefined && record.postTokens > 0 ? { meta: { postTokens: Math.round(record.postTokens) } } : {}) })
      return { status: "ok", compacted: true }
    },
    /** Whether a process still runs background tasks, or holds Claude Code's own answer to one that ended. */
    busy() {
      return [...connections.values()].some((connection) => !connection.closed && (connection.background > 0 || connection.unsolicited !== undefined)) || [...isolatedEngines].some((isolated) => isolated.busy())
    },
    /** Ends every process; `reason` is what `onClose` reports (a bridged turn's own process ends with its turn). */
    stop(reason = "engine stopped") {
      stopGeneration++
      // Every process ends even when a callback throws for one (a daemon stopping has closed its database): one left running goes on
      // writing beside the process the next daemon starts for the same session.
      const each = (end: () => void) => { try { end() } catch { /* the next one still ends */ } }
      for (const isolated of isolatedEngines) each(() => isolated.stop(reason))
      isolatedEngines.clear()
      kept.clear()
      for (const connection of [...connections.values()]) each(() => close(connection, reason))
      stopEnvironmentWatch?.()
      // A bridged turn's engine leaves the shared folder to its parent.
      if (!options.environmentRefresh) envRefresh?.stop()
    },
  }
  // A turn Claude Code ended on a network or provider failure is resumed in the same session after the native engine's backoff.
  const runOnce = port.runTurn.bind(port)
  const retries = options.retries ?? DEFAULT_NETWORK_RETRIES
  const sleep = options.sleep ?? defaultSleep
  const networkRetries = options.networkRetries ?? Number.POSITIVE_INFINITY
  // A layer that leaves the retries to its caller (a bridged turn's own engine) leaves the stuck restart to it too.
  const stuckRestarts = networkRetries === 0 ? 0 : STUCK_RESTARTS
  const plain = (message: string) => message.replace(/^\[CLAUDE\]:\s*/, "").slice(0, 300)
  port.runTurn = async (input) => {
    const id = input.sessionId
    const model = options.modelFor(id, input.selection?.model)
    const previous = modes.get(id)
    // Another model has its own window and point; the conversation it takes over is as long as it was.
    const session: Session = previous && previous.model.model === model.model ? previous : { model, mode: input.permissionMode(), ...(previous?.context !== undefined ? { context: previous.context } : {}) }
    session.mode = input.permissionMode()
    session.model = model
    delete session.due
    delete session.requested
    modes.set(id, session)
    // Observe the outer turn: a bridged process can be gone before the actor checks.
    if (options.compactPolicy && !("processArgs" in options)) {
      const { emit, signal, turnId } = input
      input = { ...input, emit(event) {
        if (event.type === "item.started" && event.kind === "compaction") {
          delete session.due
          delete session.blocked
        }
        if (event.type === "usage" && event.context !== undefined && !event.partial) session.context = event.context
        if (event.type === "usage" && event.context !== undefined && !event.partial && !signal.aborted) {
          if (event.contextWindow) session.window = event.contextWindow
          const policy = policyFor(id, model)
          delete session.due
          if (policy?.auto && event.compactAt === policy.point) {
            if (event.context < policy.point) delete session.blocked
            // Measured after any compaction of the turn itself: one that filled up again since is compacted now, not on the next message.
            else if (!session.blocked) session.due = turnId
          }
        }
        emit(event)
      } }
    }
    let current = input
    // Each kind of failure spends its own budget and backs off from its own count: an outage already waited out leaves the provider-failure retries whole.
    const spent = { network: 0, transient: 0, stuck: 0 }
    let resumes = 0
    /** When the current run of network failures began: past `OFFLINE_CEILING_MS` with the API answering, the process is stuck, not offline. */
    let networkSince: number | undefined
    // Every message after the first carries a uuid of its own (`RESEND_UUID`), or Claude Code drops it.
    const resend = (text: string): TurnInput => ({ ...input, text, attachments: text === input.text ? input.attachments : [], ...(text === input.text ? {} : { authority: { sourceId: input.turnId, text, synthetic: true } }), [RESEND_UUID]: messageUuid(`${input.turnId}:resend:${resumes}`) } as ResentInput)
    for (;;) {
      const outcome = await runOnce(current)
      if (input.signal.aborted || outcome.status === "error") delete session.due
      if (outcome.status !== "error" || (outcome.code !== "claude_turn_failed" && outcome.code !== STALLED && outcome.code !== DROPPED)) return outcome
      // The process that reported the failure may hold a half-ended exchange: the next message starts a fresh one that resumes the session.
      const failed = connections.get(input.sessionId)
      if (failed && !failed.closed && !failed.turn && failed.background === 0 && !failed.unsolicited) close(failed, "turn failed")
      if (input.signal.aborted) return outcome
      let kind: "network" | "transient" | "stuck" | undefined = outcome.code === STALLED || outcome.code === DROPPED ? "stuck" : transientFailure(outcome.message)
      if (kind === "network") {
        networkSince ??= clock.now()
        if (clock.now() - networkSince >= OFFLINE_CEILING_MS && (await probe().catch(() => false))) kind = "stuck"
      } else networkSince = undefined
      if (!kind) return outcome
      if (kind === "stuck") {
        // A hung process was already ended (`watchStall`); one that dropped its message or keeps failing while the API answers is
        // ended above. The turn goes on in a fresh process once; a second time it fails, so whoever waits on it (a parent) is told.
        if (spent.stuck >= stuckRestarts) {
          return stuckRestarts === 0 ? outcome : { status: "error", code: STALLED, message: `[CLAUDE]: Claude Code was restarted once and is still stuck with the API reachable (${plain(outcome.message)}); the turn was ended` }
        }
        spent.stuck++
        input.emit({ type: "retrying", attempt: ++resumes, delayMs: 0, message: `${plain(outcome.message)}; restarting Claude Code once` })
        current = resend(outcome.code === DROPPED ? current.text : NETWORK_RESUME_TEXT)
        continue
      }
      if (spent[kind] >= (kind === "network" ? networkRetries : retries)) return outcome
      const delayMs = backoffMs(spent[kind]++)
      input.emit({ type: "retrying", attempt: ++resumes, delayMs, message: plain(outcome.message), ...(kind === "network" ? { offline: true } : {}) })
      if ((await waitToRetry({ delayMs, kind, signal: input.signal, sleep, probe })) === "cancelled") return { status: "ok" }
      current = resend(NETWORK_RESUME_TEXT)
    }
  }
  return port
}
