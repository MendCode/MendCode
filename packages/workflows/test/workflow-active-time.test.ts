import { describe, expect, test } from "bun:test"
import { createIdFactory, WorkflowPlan, WorkflowRun, type SessionId, type WorkflowId } from "@mendcode/protocol"
import { createWorkflowService } from "../src"
import { createRun } from "../src/run"
import { scriptClock, scriptHarness, settle } from "./script-harness"

const MIN = 60_000
const HOUR = 60 * MIN
const wf = (body: string, budget = "{ minutes: 2 }") => `export const meta = { name: "t", description: "test", budget: ${budget} }\n${body}`
const CAP = expect.stringContaining("runtime cap reached (2 min)")

async function held(source = wf(`return await agent("slow")`), options: Parameters<typeof scriptHarness>[0] = {}) {
  const h = scriptHarness({ responder: () => "HOLD", ...options })
  const run = h.start(source)
  await settle(20)
  return { h, run }
}

/** One more millisecond than `left` pauses the run; not one before. */
async function pausesAfter(h: ReturnType<typeof scriptHarness>, run: WorkflowRun, left: number) {
  h.clock.advance(left - 1)
  await settle()
  expect(h.get(run).state).toBe("running")
  h.clock.advance(1)
  await settle()
  expect(h.get(run)).toMatchObject({ state: "paused", reason: CAP })
}

describe("a script's minutes count active time", () => {
  test("a run that never paused stores no field", async () => {
    const { h, run } = await held()
    h.clock.advance(MIN)
    expect(h.get(run).activeMs).toBeUndefined()
    await pausesAfter(h, run, MIN)
    expect(h.get(run).activeMs).toBe(2 * MIN)
  })

  test("several pauses add up; a second pause or a resume while running count nothing twice", async () => {
    const { h, run } = await held()
    h.clock.advance(MIN / 2)
    h.service.control(run.workflowId, "pause")
    h.clock.advance(3 * HOUR)
    h.service.control(run.workflowId, "pause")
    h.clock.advance(HOUR)
    h.service.control(run.workflowId, "resume")
    await settle(20)
    h.clock.advance(MIN / 2)
    h.service.control(run.workflowId, "resume")
    await settle(20)
    h.service.control(run.workflowId, "pause")
    expect(h.get(run).activeMs).toBe(MIN)
    h.clock.advance(3 * HOUR)
    h.service.control(run.workflowId, "resume")
    await settle(20)
    await pausesAfter(h, run, MIN)
  })

  test("a queued run is released with one clock reading for both timestamps", async () => {
    const clock = scriptClock()
    let reads = 0
    const released: WorkflowRun[] = []
    const onSave = (run: WorkflowRun) => void (run.state === "running" && released.push(run))
    const service = serviceOver({ ...clock, now: () => clock.now() + reads++ }, new Map(), createIdFactory({ now: clock.now }), { onSave })
    const plan = WorkflowPlan.parse({ name: "q", objective: "o", overlapPolicy: "queue", tasks: [{ kind: "human", id: "h", title: "h", prompt: "p" }] })
    const create = () => service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" }).workflowId
    const ahead = create()
    const behind = create()
    service.control(ahead, "stop")
    await settle()
    const first = released.find((run) => run.workflowId === behind)!
    expect(first.startedAt).toBe(first.updatedAt)
  })

  test("time queued behind another run does not count, and each run keeps its own time", async () => {
    const clock = scriptClock()
    const ids = createIdFactory({ now: clock.now })
    const saved = new Map<WorkflowId, WorkflowRun>()
    const service = serviceOver(clock, saved, ids)
    const plan = WorkflowPlan.parse({ name: "q", objective: "o", overlapPolicy: "queue", maxRuntimeMinutes: 2, tasks: [{ kind: "human", id: "h", title: "h", prompt: "p" }] })
    const create = () => service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" }).workflowId
    const ahead = create()
    const behind = create()
    clock.advance(MIN)
    service.control(ahead, "pause")
    service.control(behind, "pause")
    clock.advance(HOUR)
    service.control(behind, "resume")
    clock.advance(3 * HOUR)
    expect(service.get(behind)!.state).toBe("queued")
    service.control(ahead, "stop")
    await settle()
    expect(service.get(ahead)!.activeMs).toBe(MIN)
    clock.advance(2 * MIN - 1)
    expect(service.get(behind)!.state).toBe("needs_input")
    clock.advance(1)
    expect(service.get(behind)).toMatchObject({ state: "stopped", reason: "ran past its 2 min limit" })
  })

  test("time with the daemon stopped does not count, over two restarts; what followed the last stored change is given away", async () => {
    const clock = scriptClock()
    const saved = new Map<WorkflowId, WorkflowRun>()
    const first = await held(undefined, { clock, saved })
    clock.advance(MIN)
    first.h.service.recordApproval(first.run.workflowId, "go")
    // Worked but never stored.
    clock.advance(MIN / 2)
    first.h.service.dispose()
    clock.advance(3 * HOUR)
    const second = scriptHarness({ clock, saved, rows: first.h.rows, responder: () => "HOLD" })
    second.service.start()
    await settle(20)
    second.service.dispose()
    clock.advance(3 * HOUR)
    const third = scriptHarness({ clock, saved, rows: first.h.rows, responder: () => "HOLD" })
    third.service.start()
    await settle(20)
    await pausesAfter(third, first.run, MIN)
  })

  test("raising the cap of a run that used it up gives it the difference", async () => {
    const { h, run } = await held()
    h.clock.advance(2 * MIN)
    await settle()
    expect(h.get(run).state).toBe("paused")
    h.clock.advance(HOUR)
    expect("error" in h.service.script.budget(run.workflowId, { minutes: 0 })).toBe(true)
    h.service.script.budget(run.workflowId, { minutes: 3 })
    h.service.control(run.workflowId, "resume")
    await settle(20)
    h.clock.advance(MIN - 1)
    expect(h.get(run).state).toBe("running")
    h.clock.advance(1)
    expect(h.get(run)).toMatchObject({ state: "paused", reason: expect.stringContaining("(3 min)") })
  })

  test("a failed save does not count the time twice", async () => {
    const clock = scriptClock()
    const saved = new Map<WorkflowId, WorkflowRun>()
    let broken = false
    const onSave = () => {
      if (broken) throw new Error("disk full")
    }
    const service = serviceOver(clock, saved, createIdFactory({ now: clock.now }), { onSave })
    const plan = WorkflowPlan.parse({ name: "s", objective: "o", tasks: [{ kind: "human", id: "h", title: "h", prompt: "p" }] })
    const { workflowId } = service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" })
    clock.advance(MIN)
    broken = true
    expect("error" in service.control(workflowId, "pause")).toBe(true)
    expect(service.get(workflowId)!.state).toBe("needs_input")
    broken = false
    service.control(workflowId, "pause")
    clock.advance(HOUR)
    service.control(workflowId, "pause")
    expect(service.get(workflowId)!.activeMs).toBe(MIN)
  })
})

describe("rows stored without activeMs", () => {
  const DAY = 24 * HOUR
  /** A paused script run of the old version: `worked` ms with a task running, paused `after` ms after it started. */
  async function old(worked: number, after: number, minutes = 900) {
    const clock = scriptClock()
    const saved = new Map<WorkflowId, WorkflowRun>()
    const first = await held(wf(`return await agent("slow")`, `{ minutes: ${minutes} }`), { clock, saved })
    first.h.service.dispose()
    const { activeMs: _activeMs, ...row } = saved.get(first.run.workflowId)!
    const startedAt = clock.now() - 40 * HOUR
    const task = row.tasks[0]!
    const done = { ...task, id: "earlier", state: "done" as const, startedAt, endedAt: startedAt + worked }
    const interrupted = { ...task, state: "pending" as const, startedAt: startedAt + worked }
    saved.set(row.workflowId, WorkflowRun.parse({ ...row, state: "paused", startedAt, updatedAt: startedAt + after, tasks: [done, interrupted] }))
    const h = scriptHarness({ clock, saved, rows: first.h.rows, responder: () => "HOLD" })
    h.service.start()
    h.service.control(row.workflowId, "resume")
    await settle(20)
    return { h, run: first.run, clock }
  }

  test("a run that waited more than the cap has the time its tasks did not use", async () => {
    const { h, run, clock } = await old(10 * MIN, DAY + 15 * HOUR)
    expect(h.get(run).state).toBe("running")
    clock.advance(890 * MIN - 1)
    expect(h.get(run).state).toBe("running")
    clock.advance(1)
    expect(h.get(run).state).toBe("paused")
  })

  test("a run whose tasks really used the cap gets no new time", async () => {
    const { h, run, clock } = await old(900 * MIN, DAY)
    expect(h.submitted).toHaveLength(0)
    clock.advance(0)
    expect(h.get(run)).toMatchObject({ state: "paused", reason: expect.stringContaining("(900 min)") })
  })

  test("overlapping tasks count once, never more than the run's life", () => {
    const clock = scriptClock()
    const plan = WorkflowPlan.parse({ name: "o", objective: "o", maxRuntimeMinutes: 1, tasks: ["a", "b", "c", "d"].map((id) => ({ kind: "human", id, title: id, prompt: "p" })) })
    const ids = createIdFactory({ now: clock.now })
    const base = createRun({ workflowId: ids("workflow"), plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask", rootSessionId: ids("session"), at: 1000 })
    const spans = [[1000, 5000], [3000, 7000], [8000, 9000]]
    const tasks = base.tasks.map((task, index) => (spans[index] ? { ...task, state: "done" as const, startedAt: spans[index]![0]!, endedAt: spans[index]![1]! } : task))
    for (const [updatedAt, counted] of [[100_000, 7000], [3000, 2000]] as const) {
      const row: WorkflowRun = { ...base, state: "paused", tasks, updatedAt }
      const service = serviceOver(clock, new Map([[row.workflowId, row]]), ids)
      service.control(row.workflowId, "resume")
      clock.advance(MIN - counted - 1)
      expect(service.get(row.workflowId)!.state).toBe("needs_input")
      clock.advance(1)
      expect(service.get(row.workflowId)!.state).toBe("stopped")
    }
  })

  test("the schema refuses a negative or fractional time", () => {
    expect(WorkflowRun.shape.activeMs.safeParse(-1).success).toBe(false)
    expect(WorkflowRun.shape.activeMs.safeParse(1.5).success).toBe(false)
  })
})

describe("a plan's runtime caps", () => {
  const OWN = "ran past its 2 min limit"
  const caps = [
    { name: "maxRuntimeMinutes", limits: { maxRuntimeMinutes: 2 }, reason: OWN },
    { name: "maxRuntimeMs", limits: { budget: { maxRuntimeMs: 2 * MIN } }, reason: "workflow runtime limit exceeded" },
    { name: "both, minutes first", limits: { maxRuntimeMinutes: 2, budget: { maxRuntimeMs: 3 * MIN } }, reason: OWN },
    { name: "both, ms first", limits: { maxRuntimeMinutes: 3, budget: { maxRuntimeMs: 2 * MIN } }, reason: "workflow runtime limit exceeded" },
    { name: "a tie", limits: { maxRuntimeMinutes: 2, budget: { maxRuntimeMs: 2 * MIN } }, reason: OWN },
  ]
  for (const { name, limits, reason } of caps) {
    test(`count active time and stop the run: ${name}`, () => {
      const { clock, service, workflowId } = waiting(limits)
      clock.advance(MIN)
      service.control(workflowId, "pause")
      clock.advance(3 * HOUR)
      expect(service.timerArmed()).toBe(false)
      service.control(workflowId, "resume")
      clock.advance(MIN - 1)
      expect(service.get(workflowId)!.state).toBe("needs_input")
      clock.advance(1)
      expect(service.get(workflowId)).toMatchObject({ state: "stopped", reason })
    })
  }

  test("one timer at most, and nothing is stored while a run waits", () => {
    let saves = 0
    const { clock, service, workflowId } = waiting({ maxRuntimeMinutes: 2 }, { onSave: () => void saves++ })
    const stored = saves
    clock.advance(MIN)
    expect(clock.pending()).toBe(1)
    service.control(workflowId, "pause")
    clock.advance(3 * HOUR)
    expect(clock.pending()).toBe(0)
    expect(saves).toBe(stored + 1)
  })

  test("a task's own timeout runs on wall time while the run is paused", async () => {
    const h = scriptHarness({ responder: () => "HOLD" })
    const plan = WorkflowPlan.parse({ name: "t", objective: "o", maxRuntimeMinutes: 3, tasks: [{ kind: "agent", id: "a", title: "a", prompt: "p", timeoutMinutes: 2 }] })
    const run = h.service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" })
    await settle(20)
    h.clock.advance(MIN)
    h.service.control(run.workflowId, "pause")
    h.clock.advance(MIN - 1)
    expect(h.get(run).tasks[0]!.state).toBe("running")
    h.clock.advance(1)
    expect(h.get(run).tasks[0]).toMatchObject({ state: "failed", reason: "timed out after 2 min" })
  })

  test("a retry waits out its backoff and keeps the time the run had used", async () => {
    const { h, run } = await failedOnce(30_000)
    h.clock.advance(30_000 - 1)
    expect(h.get(run).tasks[0]!.state).toBe("pending")
    h.clock.advance(1)
    await settle(20)
    expect(h.get(run).tasks[0]).toMatchObject({ state: "running", attempt: 2 })
    h.clock.advance(MIN - 1)
    expect(h.get(run).state).toBe("running")
    h.clock.advance(1)
    expect(h.get(run)).toMatchObject({ state: "stopped", reason: OWN })
  })

  test("time stored while no task ran is kept exactly after a restart", async () => {
    const { h, run } = await failedOnce(HOUR)
    h.clock.advance(30_000)
    h.service.control(run.workflowId, "pause")
    h.service.control(run.workflowId, "resume")
    expect(h.get(run)).toMatchObject({ state: "running", activeMs: MIN })
    h.service.dispose()
    h.clock.advance(30 * MIN)
    const next = scriptHarness({ clock: h.clock, saved: h.saved, rows: h.rows, responder: () => "HOLD" })
    next.service.start()
    expect(next.get(run)).toMatchObject({ state: "running", activeMs: MIN })
    next.clock.advance(MIN - 1)
    expect(next.get(run).state).toBe("running")
    next.clock.advance(1)
    expect(next.get(run)).toMatchObject({ state: "stopped", reason: OWN })
  })

  test("a restart that writes nothing still leaves out the time the daemon was stopped", () => {
    let saves = 0
    const { clock, service, workflowId, restart } = waiting({ maxRuntimeMinutes: 2 }, { onSave: () => void saves++ })
    clock.advance(MIN)
    service.control(workflowId, "pause")
    service.control(workflowId, "resume")
    service.dispose()
    clock.advance(3 * HOUR)
    const stored = saves
    const next = restart()
    clock.advance(MIN - 1)
    expect(next.get(workflowId)!.state).toBe("needs_input")
    expect(saves).toBe(stored)
    clock.advance(1)
    expect(next.get(workflowId)).toMatchObject({ state: "stopped", reason: OWN })
  })

  test("time verifying counts, time blocked does not, through a real block and verify", async () => {
    let answer!: (exitCode: number) => void
    const runCheck = () => new Promise<{ exitCode: number; output: string }>((resolve) => (answer = (exitCode) => resolve({ exitCode, output: "" })))
    const contract = { criteria: [{ id: "c", text: "t" }], checks: [{ id: "x", command: "bun test", covers: ["c"] }], maxRepairs: 0 }
    const { clock, service, workflowId, restart } = waiting({ maxRuntimeMinutes: 2, contract }, { runCheck })
    service.control(workflowId, "approve", { taskId: "h" })
    await settle()
    clock.advance(MIN)
    answer(1)
    await settle()
    expect(service.get(workflowId)).toMatchObject({ state: "blocked", activeMs: MIN })
    service.dispose()
    clock.advance(3 * HOUR)
    const next = restart()
    clock.advance(3 * HOUR)
    expect(next.get(workflowId)).toMatchObject({ state: "blocked", activeMs: MIN })
    next.control(workflowId, "verify")
    await settle()
    clock.advance(MIN - 1)
    expect(next.get(workflowId)!.state).toBe("verifying")
    clock.advance(1)
    expect(next.get(workflowId)).toMatchObject({ state: "stopped", reason: OWN })
  })
})

/** A plan run capped at 2 min whose only agent failed at 30 s and waits `backoffMs` to be tried again. */
async function failedOnce(backoffMs: number) {
  const h = scriptHarness({ responder: () => "HOLD" })
  const plan = WorkflowPlan.parse({ name: "r", objective: "o", maxRuntimeMinutes: 2, tasks: [{ kind: "agent", id: "a", title: "a", prompt: "p", retry: { maxAttempts: 2, backoffMs } }] })
  const run = h.service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" })
  await settle(20)
  h.clock.advance(30_000)
  await h.finishWith(h.sessionOf(run, "a")!, undefined, "x", true)
  expect(h.get(run).tasks[0]!.state).toBe("pending")
  return { h, run }
}

/** A service with no model: enough for runs that only wait for the user (and a contract's host checks). */
function serviceOver(clock: ReturnType<typeof scriptClock>, saved: Map<WorkflowId, WorkflowRun>, ids: ReturnType<typeof createIdFactory>, options: { onSave?(run: WorkflowRun): void; runCheck?: Parameters<typeof createWorkflowService>[0]["runCheck"] } = {}) {
  return createWorkflowService({
    clock,
    ids,
    store: {
      all: () => [...saved.values()],
      save: (run) => {
        options.onSave?.(run)
        saved.set(run.workflowId, WorkflowRun.parse(JSON.parse(JSON.stringify(run))))
      },
      remove: (id) => void saved.delete(id),
    },
    ...(options.runCheck ? { runCheck: options.runCheck } : {}),
    createSession: () => ids("session"),
    submit: async () => ({ queueId: ids("queue") }),
    cancelTurn: () => {},
    fingerprint: async () => "same",
  })
}

/** A run that waits for the user, on a service of its own that can be restarted over the same rows. */
function waiting(extra: Record<string, unknown>, options: Parameters<typeof serviceOver>[3] = {}) {
  const clock = scriptClock()
  const saved = new Map<WorkflowId, WorkflowRun>()
  const ids = createIdFactory({ now: clock.now })
  const service = serviceOver(clock, saved, ids, options)
  const plan = WorkflowPlan.parse({ name: "w", objective: "o", tasks: [{ kind: "human", id: "h", title: "h", prompt: "p" }], ...extra })
  const { workflowId } = service.create({ plan, planHash: "0".repeat(64), directory: "/srv/app", permission: "ask" })
  const restart = () => {
    const next = serviceOver(clock, saved, ids, options)
    next.start()
    return next
  }
  return { clock, saved, service, workflowId, restart }
}

test("work saved while a task runs is counted when the daemon restarts after it", async () => {
  const marks = [
    (h: Awaited<ReturnType<typeof held>>["h"], sessionId: SessionId) => {
      h.event(sessionId, { type: "item.started", turnId: h.turnOf(sessionId), itemId: "item_tool", kind: "tool_call", meta: { tool: "bash" } })
    },
    (h: Awaited<ReturnType<typeof held>>["h"], sessionId: SessionId) => void h.service.execution(sessionId)!.beforeCall(),
    (h: Awaited<ReturnType<typeof held>>["h"], sessionId: SessionId) => void h.service.execution(sessionId)!.reserveChild(),
  ]
  for (const mark of marks) {
    const { h, run } = await held()
    h.clock.advance(50_000)
    mark(h, h.get(run).tasks[0]!.sessionId!)
    expect(h.saved.get(run.workflowId)!.updatedAt).toBe(h.clock.now())
  }
})
