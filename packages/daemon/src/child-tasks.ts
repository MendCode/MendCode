import { sparesAgents, type TaskPort } from "@mendcode/kernel"
import { createHash } from "node:crypto"
import type { Store } from "@mendcode/store"
import { startedQueueIds, type BlobRef, type ModelChoice, type PermissionMode, type QueueId, type SessionEvent, type SessionId, type TaskInput, type TaskRecord } from "@mendcode/protocol"
import { featureOn, taskMode } from "@mendcode/protocol/wire"
import { markRunBudgets, RUN_BUDGET, runBudget } from "./run-budget"
import { worktreeFooter, type TaskWorktrees } from "./task-worktree"
import type { ToolLimits } from "./tool-inheritance"
import { stderrLog } from "./logging"

const ACTIVE = new Set(["queued", "running", "needs_input"])
/** History is bounded, but an older child still running or awaiting input must remain reachable. */
export function visibleTasks(tasks: TaskRecord[]) {
  if (tasks.length <= 40) return tasks
  const first = tasks.length - 40
  return tasks.filter((task, i) => i >= first || ACTIVE.has(task.state))
}
/** Tools whose successful call wrote a file; a task's `stats.files` lists what they named. */
const EDIT_TOOLS = new Set(["write", "edit", "apply_patch", "notebook_edit"])
const MAX_FILES = 20

/** The files one edit call named: its path argument, or the file headers of a patch. */
function editedFiles(toolInput: string | undefined): string[] {
  let args: Record<string, unknown>
  try { args = JSON.parse(toolInput ?? "") as Record<string, unknown> } catch { return [] }
  if (!args || typeof args !== "object") return []
  for (const key of ["path", "file_path", "filePath", "notebook_path"]) if (typeof args[key] === "string") return [(args[key] as string).slice(0, 300)]
  const patch = typeof args.patch === "string" ? args.patch : typeof args.input === "string" ? args.input : ""
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1]!.trim().slice(0, 300))
}

/** Usage and edits of one child, counted from its session's events while a generation runs and kept on the record when it ends. */
type Tally = { input: number; output: number; costMicros: number; priced: boolean; files: string[]; tools: Map<string, string>; /** Tool calls over all its generations. */ calls: number }
const tallyOf = (task: TaskRecord): Tally => ({ calls: task.stats?.calls ?? 0, input: task.stats?.input ?? 0, output: task.stats?.output ?? 0, costMicros: task.stats?.costMicros ?? 0, priced: !task.stats || task.stats.costMicros !== undefined || task.stats.input + task.stats.output === 0, files: [...(task.stats?.files ?? [])], tools: new Map() })
const statsOf = (tally: Tally): NonNullable<TaskRecord["stats"]> => ({ input: tally.input, output: tally.output, ...(tally.calls ? { calls: tally.calls } : {}), ...(tally.priced && tally.costMicros ? { costMicros: tally.costMicros } : {}), files: tally.files })

const MISSING = "[the beginning of an earlier instruction is missing]"
const CUT = `${MISSING}\n\u2026`

/** A waiting instruction and the new one as one entry of at most `limit` characters: past it the oldest words go, and it says so. */
export function joinInstructions(old: string, next: string, limit: number): { text: string; cut: boolean } {
  if (old.length + next.length + 2 <= limit) return { text: `${old}\n\n${next}`, cut: false }
  const room = limit - next.length - 2 - CUT.length
  if (room > 0) return { text: `${CUT}${old.slice(-room)}\n\n${next}`, cut: true }
  // None of the old words fit: the mark alone still says there were some.
  return { text: MISSING.length + next.length + 2 <= limit ? `${MISSING}\n\n${next}` : next, cut: true }
}

export function createChildTasks(options: {
  store: Store
  now(): number
  id(): SessionId
  queueId(): QueueId
  changed(task: TaskRecord): void
  wake(): void
  background(task: TaskRecord): void
  /**
   * `isolation: "worktree"`: why a parent may not isolate a child now (tier, safe mode, plan mode), else undefined, and the
   * worktrees themselves. Absent: isolation is refused.
   */
  isolation?: { refused(parent: SessionId): string | undefined; worktrees: TaskWorktrees }
  agent(parent: SessionId, name: string, command?: boolean): boolean
  model(parent: SessionId, input: TaskInput): ModelChoice | undefined
  /** What a child launched with `model` (or with none of its own) will run on, for its record. */
  describe?(parent: SessionId, model: ModelChoice | undefined): TaskRecord["run"]
  permission(parent: SessionId): PermissionMode
  /** Leaves a `bare` child's instruction files, memories and skills out of its system prompt, on every engine. */
  bare(session: SessionId): void
  /** Why a bare child cannot run on `model`'s engine (one that takes no run limits), or undefined. */
  bareRefused?(parent: SessionId, model: ModelChoice | undefined): string | undefined
  /**
   * Gives a child, for this generation, the tool limits its parent's current turn has (a peer's exclusions, a scripted run's limits), or
   * lifts the ones an earlier generation had: a child never holds a tool its parent turn could not call.
   */
  inherit?(child: SessionId, parent: SessionId, bare: boolean, extra?: ToolLimits): void
  /** Why a child cannot run on `model`'s engine under the parent turn's tool limits (an engine that would ignore them), or undefined. */
  limitsRefused?(parent: SessionId, model: ModelChoice | undefined, extra?: ToolLimits): string | undefined
  submit(session: SessionId, text: string, mode: PermissionMode, command: { displayText: string; attachments: BlobRef[]; model?: ModelChoice } | undefined, generation: number): Promise<void>
  cancel(session: SessionId): Promise<void>
  awaitingDelivery?(task: TaskRecord, started?: readonly string[]): boolean
}) {
  const { store, now } = options
  const get = (id: string) => store.tasks.get(id)
  const lineage = (id: SessionId): { rootId: SessionId; depth: number } => {
    const task = get(id)
    if (task) return task
    const saved = store.meta.get(`orchestration.lineage:${id}`)
    return saved ? JSON.parse(saved) : { rootId: id, depth: 0 }
  }
  /** Counted for the whole tree: a person's message in its root chat starts it again. */
  const budget = (key: string, rootId: SessionId) => runBudget(store.meta, key, store.sessionSummary(rootId)?.lastHumanAt)
  markRunBudgets(store.meta, now())
  const admit = (rootId: SessionId) => {
    const spawns = budget(`orchestration.spawns:${rootId}`, rootId)
    if (spawns.spent) throw new Error(`subagent accumulated-spawn limit reached: ${RUN_BUDGET} sub-agents started since the user last wrote in this conversation; continue a finished one with its task_id, or go on when the user writes again`)
    spawns.spend()
  }
  const live = new Map<string, TaskRecord>()
  const waiters = new Map<string, Set<(task: TaskRecord) => void>>()
  const settling = new Map<string, number>()
  const creating = new Map<string, string>()
  const parents = new Map<string, number>()
  const roots = new Map<string, number>()
  const count = (map: Map<string, number>, id: string, delta: number) => {
    const next = (map.get(id) ?? 0) + delta
    if (next) map.set(id, next)
    else map.delete(id)
  }
  const reserve = (parent: string, root: string, delta: number) => { count(parents, parent, delta); count(roots, root, delta) }
  const register = (next: TaskRecord, reserved = false) => {
    const prior = live.get(next.taskId)
    if (ACTIVE.has(next.state)) {
      if (!prior && !reserved) reserve(next.parentId, next.rootId, 1)
      live.set(next.taskId, next)
    } else if (prior) {
      live.delete(next.taskId)
      reserve(prior.parentId, prior.rootId, -1)
      for (const finish of waiters.get(next.taskId) ?? []) finish(next)
    }
  }
  const change = (task: TaskRecord, patch: Partial<TaskRecord>, announce = true, mark?: () => void) => {
    const next = { ...task, ...patch, updatedAt: now() }
    const save = () => {
      if (next.background && ACTIVE.has(task.state) && ACTIVE.has(next.state) === false) store.sessionBackground.wakes.finish(next, options.queueId())
      else store.tasks.put(next)
    }
    if (mark) store.tasks.transaction(() => { mark(); save() })
    else save()
    register(next)
    if (announce) {
      options.changed(next)
      if (next.background) options.background(next)
      if (!ACTIVE.has(next.state) && next.background) options.wake()
    }
    return next
  }
  /** Answers the live children are writing, by item. */
  const answers = new Set<string>()
  /** What each live child spent and wrote in its running generation, from its earlier generations on. */
  const tallies = new Map<string, Tally>()
  // The previous process cannot own a live child in this single-writer store.
  for (const task of store.tasks.unsettled(["queued", "running", "needs_input"])) if (ACTIVE.has(task.state)) change(task, { state: "interrupted", result: "Daemon restarted; resume with task_id." }, false)

  async function wait(parentId: SessionId, taskId: string, timeoutMs: number, signal: AbortSignal) {
    const end = Date.now() + timeoutMs
    const lookup = () => {
      const task = live.get(taskId) ?? get(taskId)
      if (!task || task.parentId !== parentId) throw new Error("unknown child task for this session")
      return task
    }
    const initial = lookup()
    if (!ACTIVE.has(initial.state) || signal.aborted || Date.now() >= end) return initial
    return new Promise<TaskRecord>((resolve, reject) => {
      const set = waiters.get(taskId) ?? new Set<(task: TaskRecord) => void>()
      waiters.set(taskId, set)
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => { set.delete(finish); if (!set.size) waiters.delete(taskId); if (timer) clearTimeout(timer); signal.removeEventListener("abort", stopped) }
      const finish = (task: TaskRecord) => { if (done) return; done = true; cleanup(); resolve(task) }
      const stopped = () => { if (done) return; try { finish(lookup()) } catch (error) { done = true; cleanup(); reject(error) } }
      set.add(finish)
      signal.addEventListener("abort", stopped, { once: true })
      if (!done && timeoutMs !== Number.MAX_SAFE_INTEGER) timer = setTimeout(stopped, Math.max(1, end - Date.now()))
      if (!done) try { const current = lookup(); if (!ACTIVE.has(current.state) || signal.aborted || Date.now() >= end) finish(current) } catch (error) { done = true; cleanup(); reject(error) }
    })
  }
  /** `byModel`: the owner's model reads the answer itself, so a finished background child's completion notice would only repeat it. */
  async function status(parentId: SessionId, input: Parameters<TaskPort["status"]>[1], signal: AbortSignal, byModel: boolean) {
    if (!input.task_id) return visibleTasks(store.tasks.list(parentId)).map((task) => `${task.taskId} · ${task.state}${taskMode(task.run)} · ${task.description}`).join("\n") || "No child tasks"
    let task = get(input.task_id)
    if (!task || task.parentId !== parentId) throw new Error("unknown child task for this session")
    if (input.action === "cancel" && ACTIVE.has(task.state)) await options.cancel(task.taskId)
    if (input.action === "wait") task = await wait(parentId, task.taskId, Math.max(1, Math.min(input.timeout_ms ?? 30_000, 300_000)), signal)
    else task = get(task.taskId)!
    if (byModel && task.background && !ACTIVE.has(task.state) && !signal.aborted) store.sessionBackground.wakes.delivered({ task, queueId: options.queueId() })
    return `task_id: ${task.taskId}\nstate: ${task.state}${taskMode(task.run)}\nagent: ${task.agent}\ndepth: ${task.depth}\ngeneration: ${task.generation}${input.action === "wait" ? `\nwait_timed_out: ${ACTIVE.has(task.state)}` : ""}\n${task.result}`
  }
  const port = {
    isChild: (sessionId) => get(sessionId) !== undefined,
    nests: (sessionId) => lineage(sessionId).depth < (store.settings.get().subagentDepth ?? 1),
    forkOf: (sessionId) => { const task = get(sessionId); return task?.fork ? task.parentId : undefined },
    /** `limits` are what the command that starts the task adds to its parent's (a peer's `task.run` on a chat whose own turn has none). */
    async run(parentId, input, signal, command?: { displayText: string; attachments: BlobRef[]; model?: ModelChoice }, limits?: ToolLimits) {
      if (!store.hasSession(parentId)) throw new Error("unknown parent session")
      const requestKey = input.clientRequestId ? `orchestration.task-request:${parentId}:${createHash("sha256").update(input.clientRequestId).digest("hex")}` : undefined
      const digest = createHash("sha256").update(JSON.stringify([Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b))), command])).digest("hex")
      const pending = requestKey ? creating.get(requestKey) : undefined
      if (pending !== undefined) throw new Error(pending === digest ? "Task request is still being created; retry with the same clientRequestId" : "Conflicting clientRequestId")
      const receipt = requestKey ? store.meta.get(requestKey) : undefined
      if (receipt) {
        const accepted = JSON.parse(receipt) as { digest: string; taskId: string; generation: number }
        if (accepted.digest !== digest) throw new Error("Conflicting clientRequestId")
        const task = get(accepted.taskId)
        if (!task || task.parentId !== parentId || task.generation !== accepted.generation) throw new Error("Task receipt is no longer replayable; inspect the target")
        if (!input.background && !command && ACTIVE.has(task.state)) return wait(parentId, task.taskId, Number.MAX_SAFE_INTEGER, signal)
        return task
      }
      const parent = lineage(parentId)
      const receipts = requestKey ? budget(`orchestration.task-request-count:${parentId}`, parent.rootId) : undefined
      if (receipts?.spent) throw new Error(`Task receipt limit reached: ${RUN_BUDGET} calls with a clientRequestId since the user last wrote in this conversation; call without one, or go on when the user writes again`)
      const previous = input.task_id ? get(input.task_id) : undefined
      if (input.task_id && (!previous || previous.parentId !== parentId)) throw new Error("task_id is not a child of this session")
      if (previous && ACTIVE.has(previous.state)) throw new Error("task is already active")
      const depth = previous?.depth ?? parent.depth + 1
      const rootId = parent.rootId
      const settings = store.settings.get()
      if (depth > (settings.subagentDepth ?? 1)) throw new Error("subagent depth limit reached; resume the current task")
      // The limits name their number and where the user raises them: an agent told only "limit reached" guesses.
      const children = settings.subagentMaxChildren ?? 4
      if ((parents.get(parentId) ?? 0) >= children) throw new Error(`subagent direct-child limit reached: ${children} children of this agent run at once; launch the next when one ends (the user raises it in /settings, Subagents · at once)`)
      const tree = settings.subagentMaxDescendants ?? 16
      if ((roots.get(rootId) ?? 0) >= tree) throw new Error(`subagent descendant limit reached: ${tree} sub-agents run at once in this conversation; launch the next when one ends (the user raises it in /settings, Subagents · whole tree)`)
      if (input.fork && !featureOn(settings, "task_fork")) throw new Error("fork needs the task_fork feature (/tier task_fork on)")
      if (input.bare && !featureOn(settings, "task_bare")) throw new Error("bare needs the task_bare feature (/tier task_bare on)")
      if (input.fork && input.bare) throw new Error("fork and bare exclude each other: a fork starts from the parent's conversation, a bare child from nothing but its prompt")
      if (previous && input.bare && !previous.bare) throw new Error("bare applies to a new task only: this one already ran with its context")
      const agent = input.agent ?? previous?.agent ?? "general"
      if (!options.agent(parentId, agent, command !== undefined)) throw new Error(`unknown subagent ${agent}`)
      if (input.bare && input.agent) throw new Error("bare runs no agent profile: omit agent, the prompt is all the child gets")
      const model = command?.model ?? options.model(parentId, input)
      const bareRefusal = (input.bare || previous?.bare) ? options.bareRefused?.(parentId, model ?? (previous ? store.sessionModel(previous.taskId) : undefined)) : undefined
      if (bareRefusal) throw new Error(bareRefusal)
      // A resumed child keeps the model it has; the limits of this parent turn decide whether that engine may run.
      const limitsRefusal = options.limitsRefused?.(parentId, model ?? (previous ? store.sessionModel(previous.taskId) : undefined), limits)
      if (limitsRefusal) throw new Error(limitsRefusal)
      // Logical admissions, not active concurrency. Deleting old task rows cannot reset this tree's budget.
      const taskId = previous?.taskId ?? options.id()
      const isolate = !previous && input.isolation === "worktree"
      const refused = isolate ? options.isolation ? options.isolation.refused(parentId) : "isolation is not available here" : undefined
      if (refused) throw new Error(`isolation: "worktree" ${refused}`)
      // Counted before anything waits, so no other call or message comes between the check and the count, and a refused child leaves no
      // worktree behind. A worktree that then fails to be made still counts.
      if (!previous) admit(rootId)
      receipts?.spend()
      reserve(parentId, rootId, 1)
      if (requestKey) creating.set(requestKey, digest)
      let transferred = false
      try {
      // A resumed child stays where it is; only a new one gets a worktree.
      let isolated: Awaited<ReturnType<TaskWorktrees["create"]>> | undefined
      if (isolate) isolated = await options.isolation!.worktrees.create(store.sessionDirectory(parentId)!, taskId)
      if (!previous) {
        store.meta.set(`orchestration.lineage:${taskId}`, JSON.stringify({ rootId, depth }))
        store.createSession({ id: taskId, directory: isolated?.directory ?? store.sessionDirectory(parentId)!, title: input.description, parentId })
        store.secrets.copy(parentId, taskId)
      }
      store.setSessionAgent(taskId, agent)
      if (model) store.setSessionModel(taskId, model)
      const task: TaskRecord = {
        taskId, parentId, rootId, depth, generation: (previous?.generation ?? 0) + 1, description: input.description,
        agent, background: input.background === true, state: "queued", result: "", createdAt: previous?.createdAt ?? now(), startedAt: now(), updatedAt: now(),
        ...(previous?.stats ? { stats: previous.stats } : {}),
        ...(isolated ? { worktree: isolated.worktree } : previous?.worktree ? { worktree: { path: previous.worktree.path, base: previous.worktree.base } } : {}),
        // Only a new child that works where its parent does can start from the parent's context.
        ...(previous?.fork || (!previous && input.fork && !isolated) ? { fork: true as const } : {}),
        ...(previous?.bare || (!previous && input.bare) ? { bare: true as const } : {}),
      }
      // Run limits live in daemon memory: a resumed bare child gets them again, after a restart too.
      if (task.bare) options.bare(taskId)
      // After `bare`: the parent turn's limits are added to the daemon's own, and replace what an earlier generation had.
      options.inherit?.(taskId, parentId, task.bare === true, limits)
      const run = options.describe?.(parentId, model ?? store.sessionModel(taskId))
      if (run) task.run = run
      // Together: a receipt that fails to save would leave a queued child that holds a place and is never sent.
      store.tasks.transaction(() => {
        store.tasks.put(task)
        if (requestKey) store.meta.set(requestKey, JSON.stringify({ digest, taskId, generation: task.generation }))
      })
      register(task, true)
      transferred = true
      if (requestKey) creating.delete(requestKey)
      options.changed(task)
      if (task.background) options.background(task)
      // The parent's turn stopped: its child stops too, unless it was detached meanwhile or the user stopped only the turn
      // (`spareAgents`): then it goes on in the background and wakes the parent when it ends.
      const stopWithTurn = async () => {
        const current = get(taskId)
        if (!current || !ACTIVE.has(current.state) || current.background) return current
        if (sparesAgents(signal)) return change(current, { background: true })
        await options.cancel(taskId)
        return get(taskId)
      }
      const abort = () => { void stopWithTurn() }
      if (!task.background) signal.addEventListener("abort", abort, { once: true })
      try {
        if (signal.aborted) throw new Error("task cancelled before submission")
        await options.submit(taskId, input.prompt, options.permission(parentId), command, task.generation)
        if (task.background || command) return get(taskId)!
        const result = await wait(parentId, taskId, Number.MAX_SAFE_INTEGER, signal)
        if (signal.aborted) return (await stopWithTurn()) ?? result
        return result
      } catch (error) {
        const current = get(taskId)
        if (current && current.generation === task.generation && ACTIVE.has(current.state)) change(current, { state: "failed", result: String(error).slice(0, 20_000) })
        throw error
      } finally {
        signal.removeEventListener("abort", abort)
      }
      } finally {
        if (requestKey) creating.delete(requestKey)
        if (!transferred) reserve(parentId, rootId, -1)
      }
    },
    status: (parentId, input, signal) => status(parentId, input, signal, false),
  } satisfies TaskPort
  return {
    port,
    /** The port the engine gives the owner's model: what its `task_status` shows of a finished child is not announced again. */
    modelPort: { ...port, status: (parentId, input, signal) => status(parentId, input, signal, true) } satisfies TaskPort,
    admitIdle(parentId: SessionId, childId: SessionId) {
      const parent = lineage(parentId)
      const depth = parent.depth + 1
      if (depth > (store.settings.get().subagentDepth ?? 1)) throw new Error("subagent depth limit reached")
      admit(parent.rootId)
      store.meta.set(`orchestration.lineage:${childId}`, JSON.stringify({ rootId: parent.rootId, depth }))
    },
    /** `limits`: what the client that typed the command adds to its parent's own (a remote client's or a device's exclusions). */
    start: (parentId: SessionId, input: TaskInput, command: { displayText: string; attachments: BlobRef[]; model?: ModelChoice }, limits?: ToolLimits) => port.run(parentId, input, new AbortController().signal, command, limits),
    get,
    cancelQueued(taskId: SessionId, generation: number, mark?: () => void) {
      const current = get(taskId)
      if (!current || current.generation !== generation || current.state !== "queued") return false
      change(current, { state: "cancelled" }, true, mark)
      return true
    },
    /** The tool calls a running child has made so far, from its own session's events (never stored before it ends). */
    liveCalls: (taskId: SessionId) => tallies.get(taskId)?.calls,
    list: (parentId?: SessionId) => parentId ? visibleTasks(store.tasks.list(parentId)) : store.tasks.list().slice(-40),
    detach(parentId: SessionId, taskId: SessionId) {
      const task = get(taskId)
      if (!task || task.parentId !== parentId) throw new Error("unknown child task for this session")
      return change(task, { background: true })
    },
    observe(event: SessionEvent) {
      if (event.type !== "turn.started" && event.type !== "server.request" && event.type !== "server.request.resolved" &&
        (event.type === "item.started" && ["agent_message", "tool_call", "user_message"].includes(event.kind)) === false && event.type !== "item.completed" &&
        event.type !== "usage.recorded" && event.type !== "turn.completed" && event.type !== "turn.failed" && event.type !== "turn.cancelled" && event.type !== "turn.interrupted") return
      const found = live.get(event.sessionId) ?? (event.type === "turn.started" ? get(event.sessionId) : undefined)
      if (!found) return
      // An unrelated turn can run while the parent's instruction is still waiting, even before queue.added.
      if (found.state === "queued") {
        const read = event.type === "item.started" && event.kind === "user_message" && typeof event.meta?.queueId === "string" ? event.meta.queueId : undefined
        if (options.awaitingDelivery?.(found, event.type === "turn.started" ? startedQueueIds(event) : read ? [read] : undefined)) return false
        if (read) return void change(found, { state: "running", startedAt: now() })
      }
      // A turn on a settled child (the user wrote in its own view, or resumed it) is its next generation, in the background:
      // it works again for its parent's list and waits, and its new answer wakes the parent under its own id.
      const task = !ACTIVE.has(found.state) && event.type === "turn.started"
        ? change(found, { state: "running", generation: found.generation + 1, background: true, result: "", startedAt: now() })
        : found
      if (!ACTIVE.has(task.state)) return
      if (event.type === "turn.started" || event.type === "server.request.resolved") change(task, { state: "running", ...(task.state === "queued" ? { startedAt: now() } : {}) })
      if (event.type === "server.request") change(task, { state: "needs_input" })
      // The child's answers are known from their start: a streamed answer is hundreds of events long, so its start is not looked up among the latest ones.
      if (event.type === "item.started" && event.kind === "agent_message") answers.add(event.itemId)
      if (event.type === "item.completed" && answers.delete(event.itemId) && event.status === "ok") change(task, { result: (event.text ?? "").slice(0, 20_000) })
      const ends = { "turn.completed": "completed", "turn.failed": "failed", "turn.cancelled": "cancelled", "turn.interrupted": "interrupted" } as const
      if (event.type in ends && settling.get(task.taskId) === task.generation) return
      const tally = tallies.get(task.taskId) ?? tallies.set(task.taskId, tallyOf(task)).get(task.taskId)!
      if (event.type === "usage.recorded") {
        tally.input += event.input + event.cacheRead + event.cacheWrite
        tally.output += event.output
        if (event.costMicros === undefined) tally.priced = false
        else tally.costMicros += event.costMicros
      }
      if (event.type === "item.started" && event.kind === "tool_call") tally.calls++
      if (event.type === "item.started" && event.kind === "tool_call") tally.tools.set(event.itemId, String(event.meta?.tool ?? "").split(":")[0]!)
      if (event.type === "item.completed" && tally.tools.has(event.itemId)) {
        if (event.status === "ok" && EDIT_TOOLS.has(tally.tools.get(event.itemId)!)) for (const file of editedFiles(event.toolInput)) if (!tally.files.includes(file) && tally.files.length < MAX_FILES) tally.files.push(file)
        tally.tools.delete(event.itemId)
      }
      if (!(event.type in ends)) return
      tallies.delete(task.taskId)
      const patch = { state: ends[event.type as keyof typeof ends], stats: statsOf(tally), ...(event.type === "turn.failed" ? { result: event.error.message } : {}) }
      const worktrees = options.isolation?.worktrees
      if (!task.worktree || !worktrees) return void change(live.get(task.taskId)!, patch)
      // An isolated child ends once its changes are on its branch, so whoever waits on it (a foreground parent, the owner wake) reads where they are.
      settling.set(task.taskId, task.generation)
      void worktrees.settle(live.get(task.taskId)!).catch((error) => { stderrLog("error", `[TASK]: failed to settle a child worktree: ${error instanceof Error ? error.stack ?? error.message : String(error)}`); return undefined }).then((worktree) => {
        if (settling.get(task.taskId) === task.generation) settling.delete(task.taskId)
        const current = live.get(task.taskId)
        if (!current || current.generation !== task.generation) return
        const result = "result" in patch ? patch.result : current.result
        const footer = worktree ? worktreeFooter(worktree) : ""
        change(current, { ...patch, ...(worktree ? { worktree } : {}), result: `${result.slice(0, 20_000 - footer.length)}${footer}` })
      })
    },
  }
}
