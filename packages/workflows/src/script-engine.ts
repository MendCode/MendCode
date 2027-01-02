import { createHash } from "node:crypto"
import { FULL_OUTPUT_BYTES, parseCheck } from "@mendcode/loops"
import { WORKFLOW_SCRIPT_MAX_AGENTS, workflowApprovalLine, WorkflowAgentTaskSpec, WorkflowCheckTaskSpec, WorkflowHumanTaskSpec, WorkflowEngineId, WorkflowScriptBudget, effectiveScriptBudget, type WorkflowId, type WorkflowRun, type WorkflowTaskSpec } from "@mendcode/protocol"
import { scriptSpecRegistry } from "./composition"
import { captureOutput, schemaProblems } from "./outputs"
import { workflowPlanHash } from "./definitions"
import { addScriptTask, admittedTasks, appendScriptLog, discardScriptTasks, failScript, finishScript, pauseScriptRun, recordScriptApproval, reopenScriptTask, resetScriptHost, retireScriptTask, runRecordBytes, scriptHostIdle, scriptHostStarted, setScriptPhase, unretireCheck } from "./run"
import { parseScript } from "./script-plan"
import { addTaskUsage, emptyTaskUsage, totalTaskUsage } from "./routing"

/**
 * The script side of the workflow engine. A script run is an ordinary run whose tasks are created while a sandboxed host
 * process executes the script: every `agent()`/`check()`/`ask()` call becomes a normal task (so scheduling, limits,
 * permissions, accounting, cancel and the views keep working) and its result is written to an event-sourced journal. The host is
 * disposable: on pause, stop, a cap, a restart or a resume it is killed and started again, and the script replays against the
 * journal, so completed calls answer instantly and only changed or new ones run.
 */

export type ScriptHostInput = {
  workflowId: WorkflowId
  body: string
  meta: unknown
  args: unknown
  seed: number
  now: number
  directory: string
  onMessage(message: Record<string, unknown>): void
  onExit(info: { reason: string }): void
}
export type ScriptHostHandle = { send(message: Record<string, unknown>): void; kill(reason: string): void }
/** Starts the isolated process (or, in tests, an in-process stand-in). The daemon implements it; this package never spawns. */
export type ScriptHostPort = { start(input: ScriptHostInput): ScriptHostHandle }

export type ScriptJournalPort = {
  get(workflowId: string, key: string): string | undefined
  set(workflowId: string, key: string, payload: string): void
  list(workflowId: string, prefix?: string): Array<{ key: string; payload: string }>
  /** Drops one row (a restarted agent's answer). */
  delete?(workflowId: string, key: string): void
  removeRun(workflowId: string): void
}

/** What a worktree agent left behind, as its `detail` result shows it: the branch its changes were committed to and the size of the change. */
export type WorktreeSummary = { branch: string; commit: string; files: number; insertions: number; deletions: number; changed: string[] }
/** The git side of worktree results, done by the daemon: summarize a worktree, build the reviewed integration branch, merge it into the checkout. */
export type MergeOutcome = { ok: true; value: Record<string, unknown> } | { ok: false; message: string; conflict?: boolean }
export type ScriptMergePort = {
  /**
   * `branch` and `message` name the branch and commit of a caller that is not a workflow (a `task` child in its own worktree);
   * `base` is the commit the worktree started from, so commits the agent made itself count in the size too.
   */
  summarize(input: { workflowId: string; taskId: string; workspace: string; branch?: string; message?: string; base?: string }): Promise<WorktreeSummary | undefined>
  /** Idempotent: merging worktrees whose branches are already in the integration branch is a no-op, so a resumed run continues after conflicts were resolved there. */
  prepare(input: { directory: string; workflowId: string; workspaces: Array<{ workspace: string; branch?: string }>; message: string }): Promise<MergeOutcome>
  apply(input: { directory: string; branch: string }): Promise<MergeOutcome>
}

/** What a person typed in a session, oldest first: the daemon's record of messages with origin `tui`, never agent, script or extension text. */
export type ScriptUserMessages = (sessionId: string, query: { since?: number | string | undefined; limit?: number | undefined }) => Array<{ id: string; text: string; at: number }>

type Timer = { cancel(): void }
type Context = {
  userMessages?: ScriptUserMessages | undefined
  host?: ScriptHostPort | undefined
  journal?: ScriptJournalPort | undefined
  merge?: ScriptMergePort | undefined
  clock: { now(): number; setTimer(ms: number, callback: () => void): Timer }
  get(workflowId: WorkflowId): WorkflowRun | undefined
  /** Applies a reducer step, saves it, pumps the scheduler (the service's `change`). */
  update(workflowId: WorkflowId, apply: (run: WorkflowRun) => WorkflowRun): WorkflowRun | undefined
  cancelTasks(run: WorkflowRun, taskIds: Iterable<string>): void
  disposed(): boolean
  /** The daemon's routing check of an agent call (unknown engine or model, an engine that cannot enforce the call's limits): a problem string rejects the call before any session exists. */
  validateAgent?(directory: string, spec: Extract<WorkflowTaskSpec, { kind: "agent" }>): string | undefined
}

type Waiter = { kind: "agent" | "check" | "ask"; key: string; taskId: string; detail: boolean }
type HostRuntime = { handle: ScriptHostHandle; waiters: Map<number, Waiter>; occurrences: Map<string, number>; timers: Set<Timer>; intentional: boolean; started: number }

/**
 * The journal entry of a finished call; `value` is what the script receives (parsed JSON with a schema, else the text).
 * A check's `detail` is the short tail; `long` marks one whose whole output was longer (held in memory only, see `outputs`),
 * `truncated` one whose output passed CHECK_OUTPUT_LIMIT.
 */
type CallEntry = { kind: "agent" | "check" | "ask" | "merge"; ok: boolean; value?: unknown; text?: string; detail?: string; long?: true; truncated?: true; taskId: string; workspace?: string; diff?: WorktreeSummary; label?: string; at: number }
/** `stdinBytes`: the call writes that many bytes to the command's stdin; the text itself stays in memory only (the replay supplies it again). */
/** `rejected`: the failure the script received, replayed once the row has gone. `phase`: the row's ("" = none). `uncredited`: dropped, in no tally. */
type SpecEntry = { spec: WorkflowTaskSpec; key: string; phase?: string; uncredited?: boolean; cwd?: string; stdinBytes?: number; rejected?: { error: string; at: number } }

/** Rows the record holds: past it, finished ones are retired. */
export const MAX_SCRIPT_TASKS = 250
/** Agent, check and ask calls of a whole run: what stops a script that loops forever. */
export const MAX_SCRIPT_CALLS = 10_000
/** Specs held in memory; the journal gives back any other. */
const SPEC_CACHE = 512
export const MAX_RECORD_BYTES = 150 * 1024
/** Rows retire and are admitted below the budget, leaving room for their growth and a pause reason. */
const ADMIT_RECORD_BYTES = MAX_RECORD_BYTES - 2 * 1024
const CANNOT_RAISE = "it cannot be raised: split the remaining work or start a new run"
/** No hint (so: raise it) while `next`, the least higher cap, is legal. */
export const capHint = (next: Record<string, number>) => (WorkflowScriptBudget.safeParse(next).success ? undefined : CANNOT_RAISE)
const TEXT_LIMIT = 32_000
const MEMO_LIMIT = 16 * 1024
const AGENT_KEYS = new Set(["label", "phase", "schema", "mode", "worktree", "model", "effort", "engine", "agent", "retry", "timeoutMinutes", "budget", "detail", "allowedTools", "cwd"])
const CHECK_KEYS = new Set(["label", "phase", "timeoutSeconds", "in", "stdin"])
/** The most text `check(command, { stdin })` writes to the command (UTF-8 bytes). */
export const CHECK_STDIN_LIMIT = 1_048_576
/** The most output (UTF-8 bytes) a script's `check()` gets back in `detail`; past it the output is cut and `truncated` is true. */
export const CHECK_OUTPUT_LIMIT = FULL_OUTPUT_BYTES
const CHECK_DETAIL_CLIP = 2_000

/** `exit N` and the output from its start, cut at a character boundary within `limit` bytes. */
export function wholeCheckDetail(exitCode: number, output: string, limit = CHECK_OUTPUT_LIMIT): { detail: string; truncated: boolean } {
  const truncated = Buffer.byteLength(output, "utf8") > limit
  let text = output.replace(/\s+$/, "")
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length > limit) {
    let end = limit
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--
    text = bytes.subarray(0, end).toString("utf8")
  }
  return { detail: `exit ${exitCode}${text ? `\n${text}` : ""}`, truncated }
}
const kilobytes = (bytes: number) => Math.max(1, Math.ceil(bytes / 1024))

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`
  return JSON.stringify(value) ?? "null"
}
const digest = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex")
export const scriptTaskId = (key: string) => `c${createHash("sha256").update(key).digest("hex").slice(0, 14)}`
const seedOf = (workflowId: string) => {
  let hash = 2166136261
  for (const char of workflowId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return hash >>> 0 || 1
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const firstLine = (text: string) => text.trim().split("\n")[0]!.trim()

/** The answer without the machine blocks the task prompt asked for. */
export function answerText(answer: string): string {
  return answer.replace(/```(?:TASK_RESULT|WORKFLOW_OUTPUT)\b[\s\S]*?```/g, "").trim()
}

type AgentCall = { identity: unknown; build(id: string): unknown; mode: "read" | "work"; label: string; title: string; phase?: string; isolated: boolean; lane?: string; detail: boolean }

function normalizeAgent(prompt: unknown, opts: unknown): AgentCall | { error: string } {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8_000) return { error: "agent(prompt): the prompt must be 1 to 8000 characters" }
  const options = opts === undefined ? {} : opts
  if (!record(options)) return { error: "agent options must be an object" }
  for (const key of Object.keys(options)) if (!AGENT_KEYS.has(key)) return { error: `unknown agent option "${key}" (allowed: ${[...AGENT_KEYS].join(", ")})` }
  const text = (key: string, max: number) => (typeof options[key] === "string" && options[key].length <= max ? (options[key] as string) : undefined)
  const label = text("label", 80)
  const phase = text("phase", 80)
  const mode = options.mode === undefined ? "read" : options.mode
  if (mode !== "read" && mode !== "work") return { error: 'mode must be "read" or "work"' }
  if (options.worktree !== undefined && typeof options.worktree !== "boolean") return { error: "worktree must be a boolean" }
  if (options.detail !== undefined && typeof options.detail !== "boolean") return { error: "detail must be a boolean" }
  if (options.model !== undefined && (typeof options.model !== "string" || !options.model)) return { error: "model must be a model id string" }
  if (options.effort !== undefined && (typeof options.effort !== "string" || options.model === undefined)) return { error: "effort needs a model and must be a string" }
  if (options.engine !== undefined && (typeof options.engine !== "string" || !WorkflowEngineId.safeParse(options.engine).success)) return { error: 'engine must be "native", "claude", "codex", "pi" or "acp:<name>"' }
  if (options.schema !== undefined) {
    const problems = schemaProblems(options.schema)
    if (problems.length) return { error: `schema: ${problems[0]}` }
  }
  const retry = options.retry === undefined ? undefined : typeof options.retry === "number" ? { maxAttempts: options.retry, backoffMs: 0, retryOn: ["transient", "environment", "quality"] } : options.retry
  const worktree = options.worktree === true
  if (options.cwd !== undefined && (typeof options.cwd !== "string" || !options.cwd.startsWith("/") || options.cwd.length > 1024)) return { error: "cwd must be an absolute path (an existing git worktree of this repository)" }
  if (options.cwd !== undefined && worktree) return { error: "cwd and worktree: true cannot be combined: worktree creates its own checkout" }
  const cwd = options.cwd as string | undefined
  // `cwd` is left out of the identity when unset, so the calls of scripts that never use it keep their keys.
  const identity = { kind: "agent", prompt, schema: options.schema, mode, worktree, model: options.model, effort: options.effort, engine: options.engine, agent: options.agent, allowedTools: options.allowedTools, budget: options.budget, ...(cwd ? { cwd } : {}) }
  const title = clip(label ?? firstLine(prompt), 80)
  return {
    identity,
    mode,
    label: label ?? title,
    title,
    ...(phase ? { phase } : {}),
    isolated: worktree || cwd !== undefined,
    ...(cwd ? { lane: cwd.replace(/\/+$/, "") || "/" } : {}),
    detail: options.detail === true,
    build: (id: string) => ({
      kind: "agent",
      id,
      title,
      prompt,
      needs: [],
      mode,
      ...(options.schema !== undefined ? { output: { kind: "json", schema: options.schema } } : {}),
      ...(options.timeoutMinutes !== undefined ? { timeoutMinutes: options.timeoutMinutes } : {}),
      ...(retry ? { retry } : {}),
      ...(options.model !== undefined ? { model: { model: options.model, ...(options.effort !== undefined ? { effort: options.effort } : {}) } } : {}),
      ...(options.engine !== undefined ? { engine: options.engine } : {}),
      ...(options.agent !== undefined ? { agent: options.agent } : {}),
      ...(options.allowedTools !== undefined ? { allowedTools: options.allowedTools } : {}),
      ...(worktree ? { workspace: { mode: "per-run-worktree" } } : {}),
      ...(cwd ? { cwd } : {}),
      ...(record(options.budget) ? { budget: { ...(options.budget.tokens !== undefined ? { maxTokens: options.budget.tokens } : {}), ...(options.budget.usd !== undefined ? { maxCost: options.budget.usd } : {}) } } : {}),
    }),
  }
}

export function createScriptEngine(ctx: Context) {
  const hosts = new Map<WorkflowId, HostRuntime>()
  const specs = new Map<string, SpecEntry>()
  /** The stdin text of check calls by `workflowId/taskId`; never journaled. */
  const stdins = new Map<string, string>()
  /**
   * The whole `detail` of finished check calls whose output was longer than the journaled tail, by `workflowId/taskId`; never
   * journaled. Kept only while the host that will read it runs, and dropped once delivered: a replay that finds it gone runs the check again.
   */
  const outputs = new Map<string, string>()
  const journal = ctx.journal

  const read = <T>(workflowId: string, key: string): T | undefined => {
    const payload = journal?.get(workflowId, key)
    if (payload === undefined) return undefined
    try {
      return JSON.parse(payload) as T
    } catch {
      return undefined
    }
  }
  const write = (workflowId: string, key: string, value: unknown) => {
    if (!journal) throw new Error("the workflow journal is not available")
    journal.set(workflowId, key, JSON.stringify(value))
  }
  const specEntry = (workflowId: string, taskId: string): SpecEntry | undefined => {
    const memo = `${workflowId}/${taskId}`
    const known = specs.get(memo)
    if (known) return known
    const stored = read<SpecEntry>(workflowId, `spec:${taskId}`)
    if (stored) keepSpec(memo, stored)
    return stored
  }
  function keepSpec(memo: string, entry: SpecEntry) {
    specs.set(memo, entry)
    if (specs.size > SPEC_CACHE) specs.delete(specs.keys().next().value!)
  }
  function forgetSpecs(workflowId: string) {
    scriptSpecRegistry.clear(workflowId)
    for (const key of [...specs.keys()]) if (key.startsWith(`${workflowId}/`)) specs.delete(key)
  }
  scriptSpecRegistry.addLoader((workflowId, taskId) => specEntry(workflowId, taskId)?.spec)

  function reply(runtime: HostRuntime, id: number, outcome: { ok: true; value?: unknown } | { ok: false; error: string }, at = ctx.clock.now()) {
    runtime.handle.send({ t: "reply", id, at, ...outcome })
  }

  /** The stable key of a call: its content hash plus how many identical calls came before it in this replay. */
  function nextKey(runtime: HostRuntime, identity: unknown): string {
    const hash = digest(identity).slice(0, 32)
    const n = runtime.occurrences.get(hash) ?? 0
    runtime.occurrences.set(hash, n + 1)
    return `${hash}.${n}`
  }

  /** A long check whose whole output is no longer in memory: the replay must run it again instead of answering with the tail. */
  const staleCheck = (workflowId: string, entry: CallEntry) => entry.kind === "check" && entry.long === true && !outputs.has(`${workflowId}/${entry.taskId}`)

  function shape(workflowId: string, entry: CallEntry, waiter: Waiter): unknown {
    if (waiter.kind === "check") return { ok: entry.ok, detail: (entry.long ? outputs.get(`${workflowId}/${entry.taskId}`) : undefined) ?? entry.detail ?? "", truncated: entry.truncated === true }
    if (waiter.kind === "agent" && waiter.detail) return { value: entry.value, text: entry.text ?? "", taskId: entry.taskId, ...(entry.workspace ? { workspace: entry.workspace } : {}), ...(entry.diff ? { branch: entry.diff.branch, diff: { commit: entry.diff.commit, files: entry.diff.files, insertions: entry.diff.insertions, deletions: entry.diff.deletions, changed: entry.diff.changed } } : {}), ...(entry.label ? { label: entry.label } : {}) }
    return entry.value
  }

  /** Answers every waiting call whose result is now in the journal (or whose task failed). */
  function deliver(workflowId: WorkflowId) {
    const runtime = hosts.get(workflowId)
    const run = ctx.get(workflowId)
    if (!runtime || !run) return
    for (const [id, waiter] of [...runtime.waiters]) {
      const entry = read<CallEntry>(workflowId, `call:${waiter.key}`)
      if (entry && !staleCheck(workflowId, entry)) {
        runtime.waiters.delete(id)
        reply(runtime, id, { ok: true, value: shape(workflowId, entry, waiter) }, entry.at)
        if (entry.long) outputs.delete(`${workflowId}/${entry.taskId}`)
        continue
      }
      const task = run.tasks.find((candidate) => candidate.id === waiter.taskId)
      if (task?.state === "failed") {
        runtime.waiters.delete(id)
        const spec = specEntry(workflowId, task.id)
        // The row's reason may have been clipped since: a replay gets the text received the first time.
        const error = spec?.rejected?.error ?? `${waiter.kind === "ask" ? "ask" : waiter.kind}("${task.label ?? task.title}") failed: ${task.reason ?? "no reason"}`
        const at = spec?.rejected?.at ?? ctx.clock.now()
        reply(runtime, id, { ok: false, error }, at)
        // Only a received failure that reached the disk frees the row.
        if (spec && !spec.rejected) try { writeSpec(workflowId, task.id, { ...spec, rejected: { error, at } }) } catch (problem) { unstored(workflowId, task.id, problem) }
      }
    }
  }

  /** The run goes on, by default with the row kept; said once in the script's log, without taking a `log()` call's index. */
  function unstored(workflowId: WorkflowId, taskId: string, problem: unknown, effect = "keeps its row") {
    const head = "workflow journal write failed"
    if (ctx.get(workflowId)!.script!.logs.some((line) => line.startsWith(head))) return
    const line = clip(`${head}: task ${taskId} ${effect} (${problem instanceof Error ? problem.message : String(problem)})`, 200)
    ctx.update(workflowId, (current) => ({ ...current, updatedAt: ctx.clock.now(), script: { ...current.script!, logs: [...current.script!.logs, line].slice(-10) } }))
  }

  function writeSpec(workflowId: string, taskId: string, entry: SpecEntry) {
    write(workflowId, `spec:${taskId}`, entry)
    keepSpec(`${workflowId}/${taskId}`, entry)
  }

  /** A retired failed call fails as it did the first time. */
  function replayRejection(run: WorkflowRun, runtime: HostRuntime, id: number, taskId: string): boolean {
    const rejected = run.tasks.some((task) => task.id === taskId) ? undefined : specEntry(run.workflowId, taskId)?.rejected
    if (rejected) reply(runtime, id, { ok: false, error: rejected.error }, rejected.at)
    return !!rejected
  }

  /** Whether the journal alone answers for this row (a long check runs again, row or not). */
  function replayable(workflowId: string, task: WorkflowRun["tasks"][number]): boolean {
    const spec = specEntry(workflowId, task.id)
    if (task.state === "failed") return typeof spec?.rejected?.error === "string" && typeof spec.rejected.at === "number"
    const entry = spec && read<CallEntry>(workflowId, `call:${spec.key}`)
    if (entry?.taskId !== task.id || entry.kind !== (task.kind === "human" ? "ask" : task.kind) || typeof entry.at !== "number") return false
    // A check that failed is an answer too.
    return entry.kind === "check" ? typeof entry.ok === "boolean" && (entry.long === true || typeof entry.detail === "string") : entry.ok === true && "value" in entry
  }

  /** Of what `fit` last returned for a script run. */
  let measured = 0
  const overfull = (run: WorkflowRun) => (measured = runRecordBytes(run)) > ADMIT_RECORD_BYTES || run.tasks.length > MAX_SCRIPT_TASKS

  /**
   * Retires the oldest finished rows nothing waits for or refers to, successes first, until the record fits. A row changed
   * since `before` stays for this save, so the ledger sees how it ended.
   */
  function fit(run: WorkflowRun, before?: WorkflowRun): WorkflowRun {
    if (!run.script || !overfull(run)) return run
    const held = new Set([
      ...[...(hosts.get(run.workflowId)?.waiters.values() ?? [])].map((waiter) => waiter.taskId),
      ...run.tasks.flatMap((task) => [...task.needs, ...(task.mapParentId ? [task.mapParentId] : [])]),
    ])
    let next = run
    let over = true
    for (const state of ["done", "failed"] as const)
      for (const task of run.tasks) {
        if (!over) return next
        if (task.state === state && !held.has(task.id) && (!before || before.tasks.includes(task)) && replayable(run.workflowId, task)) over = overfull((next = retireScriptTask(next, task)))
      }
    return next
  }

  function capReason(run: WorkflowRun, incomingAgent = false): { reason: string; hint?: string | undefined } | undefined {
    const budget = effectiveScriptBudget(run)
    const usage = totalTaskUsage(run)
    const calls = run.script?.calls ?? 0
    const agents = budget.agents ?? WORKFLOW_SCRIPT_MAX_AGENTS
    if (incomingAgent && calls >= agents) {
      const declared = run.plan.script?.meta.budget?.agents !== undefined || run.script?.budget?.agents !== undefined
      return { reason: declared ? `agent cap reached (${calls}/${agents})` : `agent cap reached (${calls}/${agents}): declare meta.budget.agents to run more than ${agents} agents`, hint: capHint({ agents: calls + 1 }) }
    }
    const tokens = usage.input + usage.output
    const micros = usage.costMicros ?? 0
    if (budget.tokens !== undefined && tokens >= budget.tokens) return { reason: `token cap reached (${tokens}/${budget.tokens})`, hint: capHint({ tokens: tokens + 1 }) }
    if (budget.usd !== undefined && usage.costUnknown) return { reason: "cost cap cannot be enforced: provider price is unknown", hint: "a higher cap does not help: start a new run with a priced model" }
    if (budget.usd !== undefined && micros >= Math.round(budget.usd * 1_000_000)) return { reason: `cost cap reached ($${(micros / 1_000_000).toFixed(4)}/$${budget.usd})`, hint: capHint({ usd: (micros + 1) / 1_000_000 }) }
    if (runRecordBytes(fit(run)) > MAX_RECORD_BYTES) return { reason: "the run record is full (150 KB)", hint: CANNOT_RAISE }
    return undefined
  }

  /** A cap: the run pauses with the reason, running tasks go back to pending, the host stops. The user raises the cap and resumes. */
  function pauseForCap(workflowId: WorkflowId, reason: string, hint = `raise it with "workflow budget ${workflowId}" and resume`) {
    const run = ctx.get(workflowId)
    if (!run || run.state === "paused" || run.state === "stopped" || run.state === "completed") return
    ctx.cancelTasks(run, run.tasks.filter((task) => task.state === "running").map((task) => task.id))
    ctx.update(workflowId, (current) => pauseScriptRun(current, `${reason}; ${hint}`, ctx.clock.now()))
  }

  /**
   * `merge(results)` of a script: `prepare` builds the reviewed integration branch from the worktree results of this run, `apply`
   * merges it into the checkout (the script asked the user first). Both are journaled, so a resumed run never repeats a finished one.
   * A conflict is not a failure: the run pauses with the files, and resuming runs `prepare` again over what was resolved.
   */
  function mergeCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const port = ctx.merge
    const run = ctx.get(workflowId)!
    if (!port || !journal) return reply(runtime, id, { ok: false, error: "merge needs a git checkout and a daemon with worktree support" })
    let key: string
    let task: () => Promise<MergeOutcome>
    if (message.step === "prepare") {
      const results = message.results
      if (!Array.isArray(results) || !results.length || results.length > 16) return reply(runtime, id, { ok: false, error: "merge(results): between 1 and 16 results" })
      const known = journal.list(workflowId, "call:").map((row) => JSON.parse(row.payload) as CallEntry).filter((entry) => entry.workspace !== undefined)
      const workspaces: Array<{ workspace: string; branch?: string; taskId: string }> = []
      for (const result of results) {
        const wanted = record(result) ? (typeof result.taskId === "string" ? result.taskId : result.workspace) : undefined
        const entry = known.find((candidate) => candidate.taskId === wanted || candidate.workspace === wanted)
        if (!entry?.workspace) return reply(runtime, id, { ok: false, error: "merge(results): every result must come from agent(..., { worktree: true, detail: true }) of this run" })
        if (!workspaces.some((seen) => seen.taskId === entry.taskId)) workspaces.push({ workspace: entry.workspace, taskId: entry.taskId, ...(entry.diff ? { branch: entry.diff.branch } : {}) })
      }
      const note = typeof message.message === "string" ? clip(message.message, 200) : `workflow ${run.name}`
      key = nextKey(runtime, { kind: "merge", step: "prepare", tasks: workspaces.map((entry) => entry.taskId), note })
      task = () => port.prepare({ directory: run.directory, workflowId, workspaces: workspaces.map(({ workspace, branch }) => ({ workspace, ...(branch ? { branch } : {}) })), message: note })
    } else if (message.step === "apply") {
      const branch = message.branch
      const prepared = typeof branch === "string" ? journal.list(workflowId, "call:").map((row) => JSON.parse(row.payload) as CallEntry).find((entry) => entry.kind === "merge" && record(entry.value) && entry.value.branch === branch) : undefined
      if (typeof branch !== "string" || !prepared) return reply(runtime, id, { ok: false, error: "merge: apply needs the branch a merge(...) of this run prepared" })
      key = nextKey(runtime, { kind: "merge", step: "apply", branch })
      task = () => port.apply({ directory: run.directory, branch })
    } else return reply(runtime, id, { ok: false, error: "merge: bad step" })
    const done = read<CallEntry>(workflowId, `call:${key}`)
    if (done) return reply(runtime, id, { ok: true, value: done.value }, done.at)
    const current = () => !ctx.disposed() && hosts.get(workflowId) === runtime
    void task().then((outcome) => {
      if (!current()) return
      if (outcome.ok) {
        const at = ctx.clock.now()
        write(workflowId, `call:${key}`, { kind: "merge", ok: true, value: outcome.value, taskId: "", at } satisfies CallEntry)
        return reply(runtime, id, { ok: true, value: outcome.value }, at)
      }
      if (outcome.conflict) return pauseForCap(workflowId, outcome.message, "resolve them in the integration worktree, then resume (the merge continues from there)")
      reply(runtime, id, { ok: false, error: outcome.message })
    }, (error: unknown) => {
      if (current()) reply(runtime, id, { ok: false, error: `merge failed: ${error instanceof Error ? error.message : String(error)}` })
    })
  }

  /** Adds a call's task, or pauses the run leaving nothing behind. A `rerun` check was admitted before, and is still counted unless dropped. */
  function createTask(workflowId: WorkflowId, spec: WorkflowTaskSpec, key: string, extra: { mode?: "read" | "work"; label?: string; phase?: string; isolated?: boolean; lane?: string; cwd?: string; stdinBytes?: number }, rerun = false): boolean {
    const routed = spec.kind === "agent" ? { ...(spec.engine ? { engine: spec.engine } : {}), ...(spec.model ? { modelId: spec.model.model } : {}) } : {}
    const row = { id: spec.id, title: spec.title, kind: spec.kind, ...(extra.mode ? { mode: extra.mode } : {}), ...(extra.label ? { label: extra.label } : {}), ...(extra.phase ? { phase: extra.phase } : {}), ...(extra.isolated ? { isolated: true } : {}), ...(extra.lane ? { lane: extra.lane } : {}), ...routed }
    // The tally to reverse is the one the row was credited to, whatever phase this replay names.
    const prior = rerun ? specEntry(workflowId, spec.id) : undefined
    const add = (run: WorkflowRun) => addScriptTask(rerun && !prior?.uncredited ? unretireCheck(run, prior?.phase ?? extra.phase) : run, row, ctx.clock.now())
    const run = ctx.get(workflowId)!
    const full = (reason: string) => ({ reason, hint: CANNOT_RAISE })
    let cap = capReason(run, spec.kind === "agent")
    if (!cap && (!rerun || prior?.uncredited) && admittedTasks(run) >= MAX_SCRIPT_CALLS) cap = full(`call ceiling reached (${MAX_SCRIPT_CALLS} calls)`)
    if (!cap) {
      const grown = fit(add(run))
      if (grown.tasks.length > MAX_SCRIPT_TASKS) cap = full(`the run record is full (${MAX_SCRIPT_TASKS} tasks still in use)`)
      else if (runRecordBytes(grown) > ADMIT_RECORD_BYTES) cap = full("the run record is full (150 KB)")
    }
    if (cap) {
      pauseForCap(workflowId, cap.reason, cap.hint)
      return false
    }
    writeSpec(workflowId, spec.id, { spec, key, phase: extra.phase ?? "", ...(extra.cwd ? { cwd: extra.cwd } : {}), ...(extra.stdinBytes !== undefined ? { stdinBytes: extra.stdinBytes } : {}) })
    scriptSpecRegistry.set(workflowId, spec)
    ctx.update(workflowId, add)
    return true
  }

  function agentCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const normalized = normalizeAgent(message.prompt, message.opts)
    if ("error" in normalized) return reply(runtime, id, { ok: false, error: normalized.error })
    const key = nextKey(runtime, normalized.identity)
    const taskId = scriptTaskId(key)
    const spec = WorkflowAgentTaskSpec.safeParse(normalized.build(taskId))
    if (!spec.success) return reply(runtime, id, { ok: false, error: `agent options: ${spec.error.issues[0]?.path.join(".") || "(root)"} ${spec.error.issues[0]?.message ?? "invalid"}` })
    const run = ctx.get(workflowId)!
    const existing = run.tasks.find((task) => task.id === taskId)
    const journaled = read<CallEntry>(workflowId, `call:${key}`)
    if (!existing && !journaled) {
      const problem = ctx.validateAgent?.(run.directory, spec.data)
      if (problem) return reply(runtime, id, { ok: false, error: problem })
    }
    if (!journaled && replayRejection(run, runtime, id, taskId)) return
    runtime.waiters.set(id, { kind: "agent", key, taskId, detail: normalized.detail })
    if (!existing && !journaled && !createTask(workflowId, spec.data, key, { mode: normalized.mode, label: normalized.label, ...(normalized.phase ? { phase: normalized.phase } : {}), isolated: normalized.isolated, ...(normalized.lane ? { lane: normalized.lane } : {}) })) return void runtime.waiters.delete(id)
    deliver(workflowId)
  }

  function checkCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const opts = message.opts === undefined ? {} : message.opts
    if (!record(opts)) return reply(runtime, id, { ok: false, error: "check options must be an object" })
    for (const key of Object.keys(opts)) if (!CHECK_KEYS.has(key)) return reply(runtime, id, { ok: false, error: `unknown check option "${key}" (allowed: ${[...CHECK_KEYS].join(", ")})` })
    const command = message.command
    if (typeof command !== "string") return reply(runtime, id, { ok: false, error: "check(command): command must be a string" })
    const parsed = parseCheck(command)
    if ("error" in parsed) return reply(runtime, id, { ok: false, error: `check: ${parsed.error}` })
    let cwd: string | undefined
    if (opts.in !== undefined) {
      const wanted = typeof opts.in === "string" ? opts.in : record(opts.in) ? (typeof opts.in.taskId === "string" ? opts.in.taskId : typeof opts.in.workspace === "string" ? opts.in.workspace : undefined) : undefined
      // By task id the journal answers with one row; only a path needs to look through them all.
      const key = wanted === undefined ? undefined : specEntry(workflowId, wanted)?.key
      const direct = key === undefined ? undefined : read<CallEntry>(workflowId, `call:${key}`)
      if (direct?.taskId === wanted) cwd = direct?.workspace
      cwd ??= wanted === undefined ? undefined : journal?.list(workflowId, "call:").map((row) => JSON.parse(row.payload) as CallEntry).find((entry) => entry.workspace !== undefined && (entry.taskId === wanted || entry.workspace === wanted))?.workspace
      if (cwd === undefined) return reply(runtime, id, { ok: false, error: "check: `in` must be the result of an agent({ worktree: true, detail: true }) call of this run" })
    }
    if (opts.stdin !== undefined && typeof opts.stdin !== "string") return reply(runtime, id, { ok: false, error: "check: stdin must be a string" })
    const stdin = opts.stdin
    const stdinBytes = stdin === undefined ? undefined : Buffer.byteLength(stdin, "utf8")
    if (stdinBytes !== undefined && stdinBytes > CHECK_STDIN_LIMIT) return reply(runtime, id, { ok: false, error: `check: stdin is ${kilobytes(stdinBytes)} KB; the limit is ${CHECK_STDIN_LIMIT / 1024} KB` })
    // Only a hash of stdin enters the call's identity, so calls that differ by stdin alone stay apart on replay.
    const key = nextKey(runtime, { kind: "check", command, cwd, timeoutSeconds: opts.timeoutSeconds, ...(stdin !== undefined ? { stdin: createHash("sha256").update(stdin).digest("hex").slice(0, 16) } : {}) })
    const taskId = scriptTaskId(key)
    const note = stdinBytes === undefined ? "" : ` (with ${kilobytes(stdinBytes)} KB on stdin)`
    const label = typeof opts.label === "string" ? clip(opts.label, 80) : `${clip(command, 80 - note.length)}${note}`
    const spec = WorkflowCheckTaskSpec.safeParse({ kind: "check", id: taskId, title: label, command, needs: [], ...(opts.timeoutSeconds !== undefined ? { timeoutSeconds: opts.timeoutSeconds } : {}) })
    if (!spec.success) return reply(runtime, id, { ok: false, error: `check options: ${spec.error.issues[0]?.path.join(".") || "(root)"} ${spec.error.issues[0]?.message ?? "invalid"}` })
    const run = ctx.get(workflowId)!
    const exists = run.tasks.some((task) => task.id === taskId)
    const journaled = read<CallEntry>(workflowId, `call:${key}`)
    const stale = !!journaled && staleCheck(workflowId, journaled)
    const finished = !!journaled && !stale
    if (!finished && replayRejection(run, runtime, id, taskId)) return
    runtime.waiters.set(id, { kind: "check", key, taskId, detail: false })
    if (stdin !== undefined && !finished) stdins.set(`${workflowId}/${taskId}`, stdin)
    if (!exists && !finished) {
      if (!createTask(workflowId, spec.data, key, { label, ...(typeof opts.phase === "string" ? { phase: clip(opts.phase, 80) } : {}), ...(cwd ? { cwd } : {}), ...(stdinBytes !== undefined ? { stdinBytes } : {}) }, stale)) {
        runtime.waiters.delete(id)
        return void stdins.delete(`${workflowId}/${taskId}`)
      }
    } else if (exists && stale) ctx.update(workflowId, (current) => reopenScriptTask(current, taskId, ctx.clock.now()))
    else if (exists && !finished && stdin !== undefined) ctx.update(workflowId, (current) => current) // a check that waited for its stdin (after a restart) may start now
    deliver(workflowId)
  }

  function askCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const question = message.question
    const options = message.options
    if (typeof question !== "string" || !question.trim() || question.length > 2_000) return reply(runtime, id, { ok: false, error: "ask(question): the question must be 1 to 2000 characters" })
    if (options !== undefined && (!Array.isArray(options) || options.length > 12 || options.some((entry) => typeof entry !== "string" || !entry || entry.length > 120))) return reply(runtime, id, { ok: false, error: "ask(question, options): up to 12 short strings" })
    const key = nextKey(runtime, { kind: "ask", question, options })
    const taskId = scriptTaskId(key)
    const spec = WorkflowHumanTaskSpec.safeParse({ kind: "human", id: taskId, title: clip(firstLine(question), 80), prompt: `${question}${options ? `\nAnswer with one of: ${options.join(" | ")}` : ""}`, needs: [] })
    if (!spec.success) return reply(runtime, id, { ok: false, error: "ask: invalid question" })
    const run = ctx.get(workflowId)!
    const journaled = read(workflowId, `call:${key}`)
    if (!journaled && replayRejection(run, runtime, id, taskId)) return
    runtime.waiters.set(id, { kind: "ask", key, taskId, detail: false })
    if (!run.tasks.some((task) => task.id === taskId) && !journaled && !createTask(workflowId, spec.data, key, { label: spec.data.title })) return void runtime.waiters.delete(id)
    deliver(workflowId)
  }

  /** `userMessages({ since, limit })`: what the person who started the run typed in its session. Journaled, so a replay sees what the first run saw. */
  function userMessagesCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const { since, limit } = message
    if (since !== undefined && !(typeof since === "number" && Number.isFinite(since) && since >= 0) && !(typeof since === "string" && since.length > 0 && since.length <= 100)) return reply(runtime, id, { ok: false, error: "userMessages({ since }): since is a time in milliseconds or a message id" })
    if (limit !== undefined && !(typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 50)) return reply(runtime, id, { ok: false, error: "userMessages({ limit }): limit is 1 to 50" })
    const origin = ctx.get(workflowId)?.originSessionId
    if (!origin || !ctx.userMessages) return reply(runtime, id, { ok: false, error: "userMessages: this run was not started from a session" })
    const key = nextKey(runtime, { kind: "userMessages", since, limit })
    const stored = read<{ value: unknown }>(workflowId, `user:${key}`)
    if (stored) return reply(runtime, id, { ok: true, value: stored.value })
    const value = ctx.userMessages(origin, { ...(since !== undefined ? { since: since as number | string } : {}), limit: (limit as number | undefined) ?? 20 })
    write(workflowId, `user:${key}`, { value })
    reply(runtime, id, { ok: true, value })
  }

  /**
   * `userApproval(message)`: records "approved by your message" for one of the user's own messages. Only the id is read from what
   * the script passes; the host finds the message itself and quotes its real text, so a script cannot invent or reword one.
   */
  function userApprovalCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const wanted = message.messageId
    if (typeof wanted !== "string" || !wanted || wanted.length > 100) return reply(runtime, id, { ok: false, error: "userApproval(message): pass a message from userMessages()" })
    const origin = ctx.get(workflowId)?.originSessionId
    if (!origin || !ctx.userMessages) return reply(runtime, id, { ok: false, error: "userApproval: this run was not started from a session" })
    const key = nextKey(runtime, { kind: "userApproval", id: wanted })
    const stored = read<{ value: unknown }>(workflowId, `user:${key}`)
    if (stored) return reply(runtime, id, { ok: true, value: stored.value })
    const found = ctx.userMessages(origin, { limit: 200 }).find((entry) => entry.id === wanted)
    if (!found) return reply(runtime, id, { ok: false, error: "userApproval: that is not a message the user typed in this session" })
    const value = { id: found.id, text: found.text, at: found.at }
    write(workflowId, `user:${key}`, { value })
    ctx.update(workflowId, (current) => recordScriptApproval(current, workflowApprovalLine(found.text), ctx.clock.now()))
    reply(runtime, id, { ok: true, value })
  }

  function sleepCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const ms = message.ms
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > 300_000) return reply(runtime, id, { ok: false, error: "sleep: ms must be between 0 and 300000" })
    const key = nextKey(runtime, { kind: "sleep", ms })
    const done = read<{ at: number }>(workflowId, `sleep:${key}`)
    if (done) return reply(runtime, id, { ok: true }, done.at)
    const timer = ctx.clock.setTimer(ms, () => {
      runtime.timers.delete(timer)
      if (ctx.disposed() || hosts.get(workflowId) !== runtime) return
      const at = ctx.clock.now()
      write(workflowId, `sleep:${key}`, { at })
      reply(runtime, id, { ok: true }, at)
    })
    runtime.timers.add(timer)
  }

  function memoCall(workflowId: WorkflowId, runtime: HostRuntime, id: number, message: Record<string, unknown>) {
    const key = message.key
    if (typeof key !== "string" || !key || key.length > 120) return reply(runtime, id, { ok: false, error: "memo: key must be a short string" })
    const name = `memo:${createHash("sha256").update(key).digest("hex").slice(0, 32)}`
    if (message.step === "get") {
      const stored = read<{ value: unknown }>(workflowId, name)
      return reply(runtime, id, { ok: true, value: stored ? { hit: true, value: stored.value } : { hit: false } })
    }
    if (message.step !== "set") return reply(runtime, id, { ok: false, error: "memo: bad step" })
    const encoded = JSON.stringify({ value: message.value ?? null })
    if (encoded.length > MEMO_LIMIT) return reply(runtime, id, { ok: false, error: `memo: value is larger than ${MEMO_LIMIT / 1024} KiB` })
    journal?.set(workflowId, name, encoded)
    reply(runtime, id, { ok: true })
  }

  function onMessage(workflowId: WorkflowId, runtime: HostRuntime, message: Record<string, unknown>) {
    if (ctx.disposed() || hosts.get(workflowId) !== runtime) return
    const run = ctx.get(workflowId)
    if (!run?.script) return
    switch (message.t) {
      case "phase":
        if (typeof message.title === "string") ctx.update(workflowId, (current) => setScriptPhase(current, clip(message.title as string, 80), ctx.clock.now()))
        return
      case "log":
        if (typeof message.message === "string" && Number.isInteger(message.n)) ctx.update(workflowId, (current) => appendScriptLog(current, message.n as number, message.message as string, ctx.clock.now()))
        return
      case "done": {
        const result = message.result === undefined ? undefined : JSON.stringify(message.result)
        if (result !== undefined) try { write(workflowId, "result", { value: message.result }) } catch {}
        stopHost(workflowId, "the script returned")
        ctx.update(workflowId, (current) => finishScript(current, result, ctx.clock.now()))
        return
      }
      case "error":
        stopHost(workflowId, "the script threw")
        failRun(workflowId, `the script failed: ${typeof message.message === "string" ? clip(message.message, 400) : "unknown error"}`)
        return
      case "call": {
        const id = message.id
        if (typeof id !== "number" || !Number.isInteger(id) || id < 1) return
        try {
          if (message.kind === "agent") agentCall(workflowId, runtime, id, message)
          else if (message.kind === "check") checkCall(workflowId, runtime, id, message)
          else if (message.kind === "ask") askCall(workflowId, runtime, id, message)
          else if (message.kind === "merge") mergeCall(workflowId, runtime, id, message)
          else if (message.kind === "sleep") sleepCall(workflowId, runtime, id, message)
          else if (message.kind === "memo") memoCall(workflowId, runtime, id, message)
          else if (message.kind === "userMessages") userMessagesCall(workflowId, runtime, id, message)
          else if (message.kind === "userApproval") userApprovalCall(workflowId, runtime, id, message)
          else reply(runtime, id, { ok: false, error: `unknown call ${String(message.kind)}` })
        } catch (error) {
          reply(runtime, id, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      default:
    }
  }

  function failRun(workflowId: WorkflowId, message: string) {
    const run = ctx.get(workflowId)
    if (!run) return
    ctx.cancelTasks(run, run.tasks.filter((task) => task.state === "running").map((task) => task.id))
    ctx.update(workflowId, (current) => {
      let next = current
      for (const task of current.tasks) if (task.state === "running") next = { ...next, tasks: next.tasks.map((entry) => (entry.id === task.id ? { ...entry, state: "pending" as const } : entry)) }
      return failScript(next, message, ctx.clock.now())
    })
  }

  function stopHost(workflowId: WorkflowId, reason: string) {
    const runtime = hosts.get(workflowId)
    if (!runtime) return
    hosts.delete(workflowId)
    forgetOutputs(workflowId)
    runtime.intentional = true
    for (const timer of runtime.timers) timer.cancel()
    runtime.timers.clear()
    try {
      runtime.handle.kill(reason)
    } catch {}
  }

  /** Starts the host when the run should be executing its script and none runs. Idempotent. */
  function ensureHost(workflowId: WorkflowId) {
    const run = ctx.get(workflowId)
    if (!run?.script || !run.plan.script || ctx.disposed()) return
    if (hosts.has(workflowId) || run.script.host === "done" || run.script.host === "failed") return
    if (run.state !== "running" && run.state !== "needs_input") return
    if (!ctx.host || !ctx.journal) return void failRun(workflowId, "workflow scripts cannot run in this daemon (no isolated host or journal)")
    const parsed = parseScript(run.plan.script.source)
    if (!parsed.ok) return void failRun(workflowId, `the script is no longer valid: ${parsed.problems[0]}`)
    const cap = capReason(run)
    if (cap) return void pauseForCap(workflowId, cap.reason, cap.hint)
    const runtime: HostRuntime = { handle: undefined as unknown as ScriptHostHandle, waiters: new Map(), occurrences: new Map(), timers: new Set(), intentional: false, started: ctx.clock.now() }
    hosts.set(workflowId, runtime)
    try {
      runtime.handle = ctx.host.start({
        workflowId,
        body: parsed.body,
        meta: run.plan.script.meta,
        args: run.plan.script.args ?? {},
        seed: seedOf(workflowId),
        now: run.startedAt,
        directory: run.directory,
        onMessage: (message) => onMessage(workflowId, runtime, message),
        onExit: (info) => {
          if (runtime.intentional || hosts.get(workflowId) !== runtime || ctx.disposed()) return
          hosts.delete(workflowId)
          forgetOutputs(workflowId)
          for (const timer of runtime.timers) timer.cancel()
          failRun(workflowId, `the script host stopped: ${info.reason}`)
        },
      })
    } catch (error) {
      hosts.delete(workflowId)
      return void failRun(workflowId, `the script host could not start: ${error instanceof Error ? error.message : String(error)}`)
    }
    ctx.update(workflowId, (current) => scriptHostStarted(current, ctx.clock.now()))
  }

  /** After every saved change of a script run: answer what the journal can now answer, and stop a host that should not run. */
  function onChanged(run: WorkflowRun) {
    if (!run.script) return
    if (hosts.has(run.workflowId)) {
      if (run.state !== "running" && run.state !== "needs_input") {
        stopHost(run.workflowId, `the run is ${run.state}`)
        if (run.script.host === "running") ctx.update(run.workflowId, (current) => scriptHostIdle(current, ctx.clock.now()))
        return
      }
      deliver(run.workflowId)
    }
  }

  /** A finished run asks for none of its specs again by itself. */
  function release(run: WorkflowRun) {
    if (run.script && (run.state === "completed" || run.state === "failed" || run.state === "stopped")) forgetSpecs(run.workflowId)
  }

  const SPEC_KEY = (workflowId: string, taskId: string) => specEntry(workflowId, taskId)

  /** A finished agent task: validates its answer (schema) and journals it. `error` asks the service for one repair turn. */
  function recordAgent(run: WorkflowRun, taskId: string, answer: string, diff?: WorktreeSummary): { ok: true } | { ok: false; error: string; unstored?: true } {
    const entry = SPEC_KEY(run.workflowId, taskId)
    const task = run.tasks.find((candidate) => candidate.id === taskId)
    if (!entry || entry.spec.kind !== "agent" || !task) return { ok: false, error: "unknown script task" }
    const text = clip(answerText(answer), TEXT_LIMIT)
    let value: unknown = text
    if (entry.spec.output?.kind === "json") {
      try {
        const output = captureOutput(entry.spec, answer, TEXT_LIMIT)
        value = output ? JSON.parse(output.value) : text
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const workspace = entry.spec.workspace?.mode === "per-run-worktree" ? task.execution?.directory : undefined
    try {
      write(run.workflowId, `call:${entry.key}`, { kind: "agent", ok: true, value, text, taskId, ...(workspace ? { workspace } : {}), ...(diff ? { diff } : {}), ...(task.label ? { label: task.label } : {}), at: ctx.clock.now() } satisfies CallEntry)
    } catch (error) {
      return { ok: false, error: notStored(error), unstored: true }
    }
    return { ok: true }
  }

  const notStored = (error: unknown) => clip(`the result could not be stored in the workflow journal (${error instanceof Error ? error.message : String(error)})`, 400)

  /**
   * A finished check call: the journal keeps the short `detail` (the tail); `whole` is the command's output from its start, which
   * the script gets up to CHECK_OUTPUT_LIMIT, held in memory for the running host only.
   */
  function recordCheck(run: WorkflowRun, taskId: string, ok: boolean, detail: string, whole?: { exitCode: number; text: string; truncated?: boolean }): string | undefined {
    const entry = SPEC_KEY(run.workflowId, taskId)
    const memo = `${run.workflowId}/${taskId}`
    stdins.delete(memo)
    outputs.delete(memo)
    if (!entry) return
    const short = clip(detail, CHECK_DETAIL_CLIP)
    const full = whole ? wholeCheckDetail(whole.exitCode, whole.text) : undefined
    const long = full !== undefined && full.detail !== short
    if (long && hosts.has(run.workflowId)) outputs.set(memo, full.detail)
    try {
      write(run.workflowId, `call:${entry.key}`, { kind: "check", ok, detail: short, ...(long ? { long: true } : {}), ...(whole?.truncated || full?.truncated ? { truncated: true } : {}), taskId, at: ctx.clock.now() } satisfies CallEntry)
    } catch (error) {
      outputs.delete(memo)
      return notStored(error)
    }
  }

  /** The user's answer to an `ask`: an approval carries the note (checked against the options), a rejection rejects the call. */
  function recordAsk(run: WorkflowRun, taskId: string, decision: "approve" | "reject", note: string | undefined): string | undefined {
    const entry = SPEC_KEY(run.workflowId, taskId)
    if (!entry || entry.spec.kind !== "human") return undefined
    if (decision === "reject") return undefined
    const answer = note?.trim() || "approved"
    const options = /Answer with one of: (.*)$/m.exec(entry.spec.prompt)?.[1]?.split(" | ")
    let value = answer
    if (options) {
      const index = /^\d+$/.test(answer) ? Number(answer) - 1 : -1
      const chosen = options[index] ?? options.find((option) => option.toLowerCase() === answer.toLowerCase())
      if (chosen === undefined) return `answer one of: ${options.join(", ")}`
      value = chosen
    }
    write(run.workflowId, `call:${entry.key}`, { kind: "ask", ok: true, value, taskId, at: ctx.clock.now() } satisfies CallEntry)
    return undefined
  }

  function cwdOf(run: WorkflowRun, taskId: string): string | undefined {
    return SPEC_KEY(run.workflowId, taskId)?.cwd
  }

  /** The text a check call writes to its command's stdin (undefined = stdin ignored). */
  function stdinOf(run: WorkflowRun, taskId: string): string | undefined {
    return stdins.get(`${run.workflowId}/${taskId}`)
  }

  function forgetStdins(workflowId: WorkflowId) {
    for (const key of [...stdins.keys()]) if (key.startsWith(`${workflowId}/`)) stdins.delete(key)
  }

  function forgetOutputs(workflowId: WorkflowId) {
    for (const key of [...outputs.keys()]) if (key.startsWith(`${workflowId}/`)) outputs.delete(key)
  }

  /** A check call with stdin whose text is not in memory yet (after a restart, until the replay reaches the call again). */
  function waitingForStdin(run: WorkflowRun, taskId: string): boolean {
    return run.script !== undefined && SPEC_KEY(run.workflowId, taskId)?.stdinBytes !== undefined && !stdins.has(`${run.workflowId}/${taskId}`)
  }

  /** The caps again after usage was recorded. */
  function checkCaps(workflowId: WorkflowId) {
    const run = ctx.get(workflowId)
    if (!run?.script || run.state === "paused" || run.state === "stopped") return
    const cap = capReason(run)
    if (cap) pauseForCap(workflowId, cap.reason, cap.hint)
  }

  /** Raise or set the caps of a script run (the declared ones stay in the frozen plan; these replace them). */
  function setBudget(workflowId: WorkflowId, budget: unknown): { run: WorkflowRun } | { error: string } {
    const run = ctx.get(workflowId)
    if (!run?.script) return { error: "not a script workflow" }
    const parsed = WorkflowScriptBudget.safeParse(budget)
    if (!parsed.success || !Object.keys(parsed.data).length) return { error: "give at least one cap: agents, tokens, usd or minutes" }
    const merged = { ...run.script.budget, ...parsed.data }
    const next = ctx.update(workflowId, (current) => ({ ...current, updatedAt: ctx.clock.now(), script: { ...current.script!, budget: merged } }))
    return next ? { run: next } : { error: "unknown workflow" }
  }

  /** Swaps in an edited script. Calls that are still queued or running are dropped (the replay asks again for those it still wants); finished ones stay in the journal. */
  function replaceScript(workflowId: WorkflowId, source: string, args?: Record<string, unknown>): { run: WorkflowRun } | { error: string } {
    const run = ctx.get(workflowId)
    if (!run?.script || !run.plan.script) return { error: "not a script workflow" }
    if (!["paused", "failed", "blocked"].includes(run.state)) return { error: `pause the workflow first (it is ${run.state})` }
    const parsed = parseScript(source)
    if (!parsed.ok) return { error: parsed.problems.join("; ") }
    const script = { ...run.plan.script, source, hash: parsed.hash, meta: parsed.meta, ...(args ? { args } : {}) }
    const plan = { ...run.plan, script }
    ctx.cancelTasks(run, run.tasks.filter((task) => task.state === "running").map((task) => task.id))
    forgetStdins(workflowId)
    const next = ctx.update(workflowId, (current) => {
      const kept = current.tasks.filter((task) => !["pending", "running", "needs_input"].includes(task.state))
      const { definitionId: _definitionId, revisionId: _revisionId, revision: _revision, ...rest } = current
      const dropped = current.tasks.filter((task) => !kept.includes(task))
      const spent = dropped.reduce((sum, task) => addTaskUsage(sum, task.usage ?? emptyTaskUsage()), current.retiredUsage ?? emptyTaskUsage())
      // Retired agents stay in `calls`; dropped ones are asked again.
      const calls = current.script!.calls - dropped.filter((task) => task.kind === "agent").length
      return resetScriptHost(discardScriptTasks({ ...rest, plan, planHash: workflowPlanHash(plan), tasks: kept, ...(dropped.some((task) => task.usage) ? { retiredUsage: spent } : {}), updatedAt: ctx.clock.now(), script: { ...current.script!, calls } }, dropped))
    })
    // Marked only once the run without them is saved: a save that throws leaves their rows, and their tallies.
    if (next) forgetCredit(workflowId, run.tasks.filter((task) => ["pending", "running", "needs_input"].includes(task.state)))
    return next ? { run: next } : { error: "unknown workflow" }
  }

  /** A dropped row was in no tally: nothing to reverse later. */
  function forgetCredit(workflowId: WorkflowId, rows: WorkflowRun["tasks"]) {
    for (const row of rows) {
      const entry = row.kind === "check" ? specEntry(workflowId, row.id) : undefined
      // The run without these rows is saved by now: a mark that cannot be written must not fail the change.
      if (entry) try { writeSpec(workflowId, row.id, { ...entry, uncredited: true }) } catch (problem) {
        // A full disk refuses the log line too.
        try { unstored(workflowId, row.id, problem, "may be counted once less") } catch {}
      }
    }
  }

  return {
    forgetCredit,
    measured: () => measured,
    isScript: (run: WorkflowRun | undefined): run is WorkflowRun & { script: NonNullable<WorkflowRun["script"]> } => !!run?.script,
    ensureHost,
    stopHost,
    onChanged,
    release,
    deliver,
    recordAgent,
    recordCheck,
    recordAsk,
    cwdOf,
    stdinOf,
    waitingForStdin,
    checkCaps,
    setBudget,
    replaceScript,
    capReason,
    pauseForCap,
    fit,
    /** Restarting an agent: its journaled answer goes, so the replay waits for the new one. */
    forgetCall(workflowId: WorkflowId, taskId: string) {
      const entry = specEntry(workflowId, taskId)
      if (!entry) return
      journal?.delete?.(workflowId, `call:${entry.key}`)
      const { rejected, ...rest } = entry
      if (rejected) writeSpec(workflowId, taskId, rest)
    },
    /** Whether a task that is no row any more had finished. */
    retired(workflowId: WorkflowId, taskId: string): boolean {
      const entry = specEntry(workflowId, taskId)
      return entry !== undefined && (entry.rejected !== undefined || read<CallEntry>(workflowId, `call:${entry.key}`)?.taskId === taskId)
    },
    /** The frozen spec of a script task (journal-backed). */
    specOf: (workflowId: string, taskId: string) => specEntry(workflowId, taskId)?.spec,
    /** A run was deleted: its journal and spec views go. */
    forget(workflowId: WorkflowId) {
      stopHost(workflowId, "the run was deleted")
      forgetSpecs(workflowId)
      forgetStdins(workflowId)
      forgetOutputs(workflowId)
      journal?.removeRun(workflowId)
    },
    hasHost: (workflowId: WorkflowId) => hosts.has(workflowId),
    dispose() {
      for (const workflowId of [...hosts.keys()]) stopHost(workflowId, "the daemon is stopping")
      specs.clear()
      stdins.clear()
      outputs.clear()
    },
  }
}
export type ScriptEngine = ReturnType<typeof createScriptEngine>
