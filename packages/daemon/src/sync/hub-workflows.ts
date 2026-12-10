import { MAX_FRAME_BYTES, type ErrorCode, type WorkflowSummary } from "@mendcode/protocol"
import { hubLacksFolders, WORKFLOW_DEVICE_ACTIONS } from "./run-peer"

type Raw = { ok: true; result?: Record<string, unknown> } | { ok: false; error: { code: string; message: string } }
type Reply = { ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }

/** How long a list that could not be had waits before the hub is asked again; a hub that refuses the question (older build, plain token) waits longer. */
const RETRY_MS = 5_000
const REFUSED_RETRY_MS = 10 * 60_000
/** How long the first `workflow.list` of a hub waits for it before it answers with what it has; the runs then arrive as `workflow.changed`. */
const FIRST_LIST_WAIT_MS = 1_500
/** Commands of a hub run that only the hub can do: the device says so instead of sending them. */
const HUB_ONLY = new Set(["workflow.permissions", "workflow.retry-phase", "workflow.script"])
/** Changes kept while the first list is read; more than this means the list itself is out of date and the next one asks again. */
const MAX_ARRIVED = 500
/** What the rest of a list reply (its envelope, the hubs' notes, the omitted count) is allowed to take of the frame (the same margin `workflow.list` keeps). */
const FRAME_MARGIN_BYTES = 8_192

type ChangedFrame = { type?: string; workflow?: WorkflowSummary; deleted?: boolean }

export type HubWorkflowsPorts = {
  hub: string
  now(): number
  /** Sends a command to the hub on the shared connection; rejects when the hub is away. */
  send(command: Record<string, unknown>): Promise<Raw>
  /** Whether this machine holds a copy of some chat the hub runs: with none, a hub has no workflow to show here. */
  hasChats(): boolean
  /** This machine's folder for a folder of the hub, or undefined when that project is not here. */
  local(directory: string): Promise<string | undefined>
  toRemote(directory: string): string
  emit(event: { workflow: WorkflowSummary; deleted?: boolean }): void
}

const trimmed = (directory: string) => directory.replace(/\/+$/, "")

/**
 * The runs of the workflows a hub's chats started, as this device shows them (docs/sync.md, "Workflows and sub-agents of a hub chat").
 * Nothing is stored and nothing is asked until `/workflows` (or the project's live list) asks for the list once; after that the hub's
 * own `workflow.changed` frames, which arrive on the connections the device already keeps, update it. Reading and controlling a run
 * go to the hub, which answers only for a run whose chat it owns and no device holds.
 */
export function createHubWorkflows(ports: HubWorkflowsPorts) {
  const { hub } = ports
  const runs = new Map<string, WorkflowSummary>()
  const folders = new Map<string, string | undefined>()
  let primed = false
  let note: string | undefined
  let retryAt = 0
  let priming: Promise<void> | undefined
  /** `workflow.changed` frames that came while the first list was read: applied once it is in. */
  const arrived: ChangedFrame[] = []
  /** Changes are applied one after another, in the order they came: `apply` waits on a folder lookup, and a later frame must never land before an earlier one. */
  let applying: Promise<void> = Promise.resolve()
  const inOrder = (body: ChangedFrame) => (applying = applying.then(() => apply(body)).catch(() => undefined))

  async function apply(body: ChangedFrame) {
    if (!body.workflow) return
    const current = runs.get(body.workflow.workflowId)
    if (body.deleted) {
      if (!current) return
      runs.delete(body.workflow.workflowId)
      ports.emit({ workflow: current, deleted: true })
      return
    }
    // A frame older than what is held (one sent before the list was made, or one overtaken) never sets the run back; the same time and state is nothing new.
    if (current && (current.updatedAt > body.workflow.updatedAt || current.updatedAt === body.workflow.updatedAt && current.state === body.workflow.state)) return
    const run = await mark(body.workflow)
    runs.set(run.workflowId, run)
    ports.emit({ workflow: run })
  }

  async function mark(summary: WorkflowSummary): Promise<WorkflowSummary> {
    if (!folders.has(summary.directory)) folders.set(summary.directory, await ports.local(summary.directory).catch(() => undefined))
    const here = folders.get(summary.directory)
    return { ...summary, directory: here ?? summary.directory, hubDirectory: summary.directory, hub }
  }
  const unreachable = `[SYNC]: ${hub} is not connected, so its workflows cannot be read or changed now; try again when it is back`
  const refusal = (error: { code: string; message: string }): string => hubLacksFolders(error)
    ? `[SYNC]: ${hub} refused it: either this device's token was not made with \`remote token create --sync --run\`, or ${hub} runs an older MendCode that does not know it yet (update MendCode on ${hub})`
    : error.message

  /** Asks the hub for its runs once (and again after the link was lost); concurrent callers share the one question. */
  function prime(): Promise<void> {
    if (primed || ports.now() < retryAt) return Promise.resolve()
    return priming ??= (async () => {
      let reply: Raw
      try { reply = await ports.send({ type: "workflow.list" }) } catch {
        note = `${hub} is not connected: its workflows are not listed`
        retryAt = ports.now() + RETRY_MS
        return
      }
      if (!reply.ok) {
        note = refusal(reply.error).replace(/^\[SYNC\]: /, "")
        retryAt = ports.now() + (hubLacksFolders(reply.error) ? REFUSED_RETRY_MS : RETRY_MS)
        return
      }
      runs.clear()
      for (const run of (reply.result?.workflows ?? []) as WorkflowSummary[]) runs.set(run.workflowId, await mark(run))
      // Changes the hub sent while the list was read and mapped are queued first, in the same step that lets new ones in: every later
      // change waits behind them, so a run that ended meanwhile ends here too and an older frame never lands over a newer one.
      primed = true
      note = undefined
      for (const body of arrived.splice(0)) void inOrder(body)
      await applying
    })().finally(() => { priming = undefined; arrived.length = 0 })
  }

  return {
    /** The device's own list plus the hub's runs (marked with its name), newest first; the page's one-line reason when the hub's could not be had. */
    async merge(command: { directory?: string | undefined }, local: Reply): Promise<Reply> {
      if (!local.ok || !ports.hasChats()) return local
      const first = !primed && ports.now() >= retryAt
      const loading = prime()
      if (first) {
        const arrived = await Promise.race([loading.then(() => true), Bun.sleep(FIRST_LIST_WAIT_MS).then(() => false)])
        // The list took longer than the page waits: the runs reach it as `workflow.changed` once they are in.
        if (!arrived) void loading.then(() => { for (const run of runs.values()) ports.emit({ workflow: run }) })
      }
      const wanted = command.directory ? trimmed(command.directory) : undefined
      const theirs = [...runs.values()].filter((run) => wanted === undefined || trimmed(run.directory) === wanted || trimmed(run.hubDirectory ?? "") === trimmed(ports.toRemote(wanted)))
      const own = (local.result?.workflows ?? []) as WorkflowSummary[]
      const notes = !primed && note ? [{ hub, note }] : primed || !first ? [] : [{ hub, note: `${hub}: loading its workflows…` }]
      // This machine's runs and the hub's together may outgrow one reply frame: the newest that fit are sent and the rest are counted, as `workflow.list` does.
      const newest = [...own, ...theirs].sort((a, b) => b.updatedAt - a.updatedAt)
      let room = MAX_FRAME_BYTES - FRAME_MARGIN_BYTES - Buffer.byteLength(JSON.stringify(notes))
      let fits = 0
      for (const run of newest) {
        const size = Buffer.byteLength(JSON.stringify(run)) + 1
        if (size > room) break
        room -= size
        fits++
      }
      const omitted = (typeof local.result?.omitted === "number" ? local.result.omitted : 0) + newest.length - fits
      return { ok: true, result: { ...local.result, workflows: newest.slice(0, fits), ...(omitted ? { omitted } : {}), ...(notes.length ? { hubs: notes } : {}) } }
    },
    /** A run of the hub is read or controlled there. Undefined for any other run (this machine's own). */
    async forward(command: { type: string; workflowId: string; action?: string }): Promise<Reply | undefined> {
      if (!runs.has(command.workflowId)) return undefined
      if (HUB_ONLY.has(command.type)) return { ok: false, code: "forbidden", message: `[SYNC]: this change to a workflow of ${hub} is made on ${hub}` }
      if (command.type === "workflow.control" && command.action !== undefined && !WORKFLOW_DEVICE_ACTIONS.has(command.action)) return { ok: false, code: "forbidden", message: `[SYNC]: ${command.action} of a workflow of ${hub} is done on ${hub}; from here: pause, resume, stop, retry, approve, reject` }
      const { id: _id, clientId: _clientId, ...bare } = command as typeof command & { id?: string; clientId?: string }
      let reply: Raw
      try { reply = await ports.send(bare) } catch { return { ok: false, code: "forbidden", message: unreachable } }
      if (!reply.ok) {
        if (reply.error.code === "internal" && /connection closed/.test(reply.error.message)) return { ok: false, code: "forbidden", message: unreachable }
        return { ok: false, code: "forbidden", message: refusal(reply.error) }
      }
      const changed = reply.result?.workflow as WorkflowSummary | undefined
      // `workflow.get` answers the whole run, not its summary: it is shown with this machine's folder but never replaces the listed summary.
      if (command.type === "workflow.get" && changed?.workflowId === command.workflowId) return { ok: true, result: { ...reply.result, workflow: await mark(changed) } }
      if (changed?.workflowId === command.workflowId) {
        const run = await mark(changed)
        runs.set(run.workflowId, run)
        ports.emit({ workflow: run })
        return { ok: true, result: { ...reply.result, workflow: run } }
      }
      return { ok: true, ...(reply.result ? { result: reply.result } : {}) }
    },
    /** A `workflow.changed` frame the hub sent on a connection this device keeps. Ignored until the list was asked for once; kept while it is read. */
    async changed(body: ChangedFrame) {
      if (body.type !== "workflow.changed" || !body.workflow) return
      if (!primed) {
        if (priming && arrived.length < MAX_ARRIVED) arrived.push(body)
        return
      }
      await inOrder(body)
    },
    /** The link to the hub ended: what was listed may be stale, so the next list asks again. */
    lost() { primed = false; retryAt = 0 },
    has: (workflowId: string) => runs.has(workflowId),
    size: () => runs.size,
  }
}
export type HubWorkflows = ReturnType<typeof createHubWorkflows>
