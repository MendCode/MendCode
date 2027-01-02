import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { createIdFactory, MAX_WORKFLOW_RUN_BYTES, summarizeWorkflow, WorkflowRun, WorkflowSummary, type WorkflowId } from "@mendcode/protocol"
import { buildScriptPlan, createWorkflowService, validatePlan, type ScriptMergePort } from "../src"
import { createInProcessScriptHost } from "../src/script-inprocess"
import { scriptSpecRegistry } from "../src/composition"
import { createWorkflowJournal, MAX_JOURNAL_PAYLOAD_BYTES, MAX_JOURNAL_RUN_BYTES } from "../../store/src/workflow-journal"
// Read at run time: this file also loads over a source without the export, to show the bug it had.
import * as record from "../src/run"
import { totalTaskUsage } from "../src/routing"
import { memoryJournal, scriptClock, scriptHarness, settle } from "./script-harness"

const admittedTasks = (run: WorkflowRun) => (record as { admittedTasks?: (run: WorkflowRun) => number }).admittedTasks!(run)
const KB = 1024
const wf = (body: string, budget = "{ agents: 10 }") => `export const meta = { name: "t", description: "test", phases: [{ title: "Find" }, { title: "Check" }], budget: ${budget} }\n${body}`
const checks = (count: string, extra = "") => `for (let i = 0; i < ${count}; i++) await check("step " + i${extra})\n`
const bytes = (run: WorkflowRun) => Buffer.byteLength(JSON.stringify(run), "utf8")

type Harness = ReturnType<typeof scriptHarness>

async function until(h: Harness, run: WorkflowRun, done: (now: WorkflowRun) => boolean) {
  for (let round = 0; round < 4_000; round++) {
    if (done(h.get(run))) return h.get(run)
    await settle(5)
    // Nothing here moves a paused or failed run: say so now, not after every round.
    if ((h.get(run).state === "paused" || h.get(run).state === "failed") && !done(h.get(run))) break
  }
  throw new Error(`stuck in ${h.get(run).state}: ${h.get(run).reason ?? ""} (${h.ran.length} checks)`)
}
const completed = (h: Harness, run: WorkflowRun) => until(h, run, (now) => now.state === "completed")
const paused = (h: Harness, run: WorkflowRun) => until(h, run, (now) => now.state === "paused")
const holding = (h: Harness, run: WorkflowRun) => until(h, run, (now) => now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
const resultOf = (run: WorkflowRun) => JSON.parse(run.script!.result!)

/** A second daemon over the same store and journal. */
async function restart(h: Harness, options: Parameters<typeof scriptHarness>[0] = {}, wait = 0) {
  h.service.dispose()
  h.clock.advance(wait)
  const next = scriptHarness({ saved: h.saved, rows: h.rows, clock: h.clock, ...options })
  next.service.start()
  await settle(20)
  return next
}

/** Fails the test on any saved record out of bounds, or progress that went back. */
function watched() {
  const seen = { rows: 0, bytes: 0, saves: 0, totals: new Map<string, number>(), problems: [] as string[] }
  const saved = new (class extends Map<WorkflowId, WorkflowRun> {
    override set(id: WorkflowId, run: WorkflowRun) {
      seen.rows = Math.max(seen.rows, run.tasks.length)
      seen.bytes = Math.max(seen.bytes, bytes(run))
      if (seen.saves++ % 20 === 0) {
        if (!WorkflowRun.safeParse(run).success) seen.problems.push("record schema")
        const summary = summarizeWorkflow(run)
        if (!WorkflowSummary.safeParse(summary).success) seen.problems.push("summary schema")
        for (const phase of summary.script!.phases) {
          for (const [key, value] of [[`${phase.title} total`, phase.total], [`${phase.title} done`, phase.completed]] as const) {
            if (value < (seen.totals.get(key) ?? 0)) seen.problems.push(`${key} went back`)
            seen.totals.set(key, value)
          }
        }
      }
      return super.set(id, run)
    }
  })()
  return { saved, seen }
}

describe("a long script run", () => {
  test("600 checks complete within 256 rows and 150 KB, and a restart in the middle repeats none", async () => {
    const { saved, seen } = watched()
    let held = false
    const first = scriptHarness({ saved, checkExit: (argv) => (argv[1] === "400" && !held ? ((held = true), new Promise<number>(() => {})) : 0) })
    const run = first.start(wf(`phase("Find")\n${checks("300", `, { phase: "Find" }`)}for (let i = 300; i < 600; i++) await check("step " + i, { phase: i % 2 ? "Check" : "Extra" })\nawait check("step 0")\nreturn "ok"`))
    await until(first, run, () => held)
    expect(first.get(run).tasks.length).toBeLessThanOrEqual(250)
    const h = await restart(first)
    const done = await completed(h, run)
    const ran = [...first.ran, ...h.ran].map((argv) => argv[1])
    // 600 steps and a second `step 0`; only the check that was running at the restart runs twice.
    expect(ran).toHaveLength(602)
    expect(ran.filter((step) => step === "400")).toHaveLength(2)
    expect(ran.filter((step) => step === "0")).toHaveLength(2)
    expect(seen.problems).toEqual([])
    expect(seen.rows).toBeLessThanOrEqual(256)
    expect(seen.bytes).toBeLessThanOrEqual(150 * KB)
    const summary = summarizeWorkflow(done).script!
    // The repeated `step 0` names no phase, so it takes the script's current one.
    expect(summary.phases.map((phase) => [phase.title, phase.completed, phase.total, phase.state])).toEqual([["Find", 301, 301, "done"], ["Check", 150, 150, "done"], ["Extra", 150, 150, "done"]])
    expect(summary.counts.done).toBe(601)
    expect(summary.omitted).toBe(601 - summarizeWorkflow(done).tasks.length)
    expect(admittedTasks(done)).toBe(601)
    // Nothing waited: the rows left behind still derive the active time, so no field is stored.
    expect(done.activeMs).toBeUndefined()
  }, 15_000)

  test("multibyte rows leave on bytes, before the row window fills", async () => {
    const { saved, seen } = watched()
    const h = scriptHarness({ saved })
    const run = h.start(wf(`${checks("300", `, { label: "€".repeat(80) }`)}return 1`))
    await completed(h, run)
    expect(seen.problems).toEqual([])
    expect(seen.rows).toBeLessThan(250)
    expect(seen.bytes).toBeLessThanOrEqual(150 * KB)
    expect(h.ran).toHaveLength(300)
  }, 15_000)

  test("a run an older version paused at 250 rows goes on after a plain resume, and its agent allowance is its own", async () => {
    const source = wf(`await agent("a")\n${checks("args.n")}await agent("b")\nif (args.n > 249) await agent("c")\nreturn "ok"`, "{ agents: 2 }")
    const first = scriptHarness({ responder: () => "x" })
    const run = first.start(source, { n: 248 })
    await completed(first, run)
    const old = first.get(run)
    expect(old.tasks).toHaveLength(250)
    const { endedAt: _endedAt, ...rest } = old
    const { result: _result, ...script } = old.script!
    first.saved.set(run.workflowId, { ...rest, plan: { ...old.plan, script: { ...old.plan.script!, args: { n: 300 } } }, state: "paused", reason: `task limit reached (250); raise it with "workflow budget ${run.workflowId}" and resume`, script: { ...script, host: "idle" } })
    const h = await restart(first, { responder: () => "x" })
    h.service.control(run.workflowId, "resume")
    // Past 250 rows the second agent is admitted; the third is refused by the agent cap alone.
    const capped = await paused(h, run)
    expect(capped.reason).toContain("agent cap reached (2/2); raise it with")
    expect(h.ran).toHaveLength(52)
    h.service.script.budget(run.workflowId, { agents: 3 })
    h.service.control(run.workflowId, "resume")
    await completed(h, run)
  }, 15_000)

  test("the active time survives the rows that proved it, a restart and a pause", async () => {
    for (const variant of ["derived", "stored", "paused"] as const) {
      const clock = scriptClock()
      const source = wf(`${checks("args.n")}await agent("one")\nawait check("after")\nawait agent("two")`, "{ minutes: 2, agents: 5 }")
      const seed = scriptHarness({ clock })
      const run = seed.start(source, { n: 249 })
      await until(seed, run, (now) => now.tasks.some((task) => task.kind === "agent"))
      // An older record: 249 finished checks, two of them overlapping for a union of 60 s, and no `activeMs`.
      const start = run.startedAt
      const now = seed.get(run)
      const spans = [[0, 40_000], [20_000, 60_000]]
      const rows = now.tasks.filter((task) => task.kind === "check").map((task, index) => ({ ...task, startedAt: start + (spans[index]?.[0] ?? 0), endedAt: start + (spans[index]?.[1] ?? 0) }))
      expect(rows).toHaveLength(249)
      seed.service.dispose()
      const { activeMs: _activeMs, ...record } = now
      seed.saved.set(run.workflowId, { ...record, tasks: rows, plan: { ...now.plan, script: { ...now.plan.script!, args: { n: 250 } } },state: "paused", updatedAt: start + 60_000, script: { ...now.script!, host: "idle", calls: 0 }, ...(variant === "stored" ? { activeMs: 60_000 } : {}) })
      clock.advance(3_600_000)
      const h = scriptHarness({ saved: seed.saved, rows: seed.rows, clock, responder: () => "HOLD" })
      h.service.control(run.workflowId, "resume")
      const first = await holding(h, run)
      // The oldest row has gone: what is left derives 40 s, so the total is stored.
      expect(first.tasks).toHaveLength(250)
      expect(first.tasks[0]!.startedAt).toBe(start + 20_000)
      expect(first.activeMs).toBe(60_000)
      h.clock.advance(5_000)
      await h.finishWith(h.sessionOf(run, first.tasks.find((task) => task.kind === "agent")!.id)!, undefined, "x")
      await until(h, run, (current) => current.tasks.filter((task) => task.kind === "agent" && task.state === "running").length === 1 && h.ran.some((argv) => argv[0] === "after"))
      expect(h.get(run).activeMs).toBe(65_000)
      if (variant === "paused") h.service.control(run.workflowId, "pause")
      h.saved.set(run.workflowId, WorkflowRun.parse(JSON.parse(JSON.stringify(h.get(run)))))
      const next = await restart(h, { responder: () => "HOLD" }, 7_200_000)
      if (variant === "paused") {
        next.clock.advance(3_600_000)
        next.service.control(run.workflowId, "resume")
        await settle(20)
      }
      next.clock.advance(54_999)
      await settle()
      expect(next.get(run).state).toBe("running")
      next.clock.advance(1)
      await settle()
      expect(next.get(run)).toMatchObject({ state: "paused", activeMs: 120_000, reason: expect.stringContaining("runtime cap reached (2 min); raise it with") })
    }
  }, 15_000)

  test("retired agents still count for the token, cost and agent caps, and survive an edit", async () => {
    let h!: Harness
    const responder = (prompt: string, info: { sessionId: Parameters<Harness["turnOf"]>[0] }) => {
      h.event(info.sessionId, { type: "usage.recorded", turnId: h.turnOf(info.sessionId), input: 100, output: 50, ...(prompt === "unpriced" ? {} : { costMicros: 10 }) })
      return "x"
    }
    h = scriptHarness({ responder })
    const body = `for (const name of ["a", "b", "unpriced"]) await agent(name, { engine: "claude" })\n${checks("260")}await agent("d")\nreturn 1`
    const run = h.start(wf(body, "{ agents: 3 }"))
    const first = await paused(h, run)
    expect(first.reason).toContain("agent cap reached (3/3); raise it with")
    expect(first.tasks.some((task) => task.kind === "agent")).toBe(false)
    expect(first.retiredUsage).toMatchObject({ input: 300, output: 150, costMicros: 20, costUnknown: true })
    expect(summarizeWorkflow(first).script!.usage).toEqual({ agents: 3, tokens: 450, costMicros: 20, engines: { claude: { agents: 3, tokens: 450 } } })
    expect(h.service.control(run.workflowId, "retry", { taskId: "cnotatask" })).toEqual({ error: "unknown task cnotatask" })

    const resume = async (budget: Record<string, number>) => {
      expect("run" in h.service.script.budget(run.workflowId, budget)).toBe(true)
      h.service.control(run.workflowId, "resume")
      return (await paused(h, run)).reason
    }
    expect(await resume({ tokens: 400 })).toContain("token cap reached (450/400); raise it with")
    const usd = await resume({ tokens: 1_000_000, usd: 1 })
    expect(usd).toContain("price is unknown; a higher cap does not help")
    expect(usd).not.toContain("workflow budget")

    const edited = h.service.script.update(run.workflowId, wf(`${body.replace("return 1", "return 2")}`, "{ agents: 3 }"))
    expect("run" in edited).toBe(true)
    expect(h.get(run).script!.calls).toBe(3)
    expect(totalTaskUsage(h.get(run))).toMatchObject({ input: 300, output: 150 })
    expect(h.ran).toHaveLength(260)
    expect(h.prompts).toHaveLength(3)
  }, 15_000)

  test("at 200 agents and 1440 minutes the message does not offer to raise, and a check still runs", async () => {
    const h = scriptHarness({ responder: () => "x" })
    const run = h.start(wf(`for (let i = 0; i < 200; i++) await agent("n" + i)\nawait check("still allowed")\nawait agent("more")`, "{ agents: 200 }"))
    const full = await paused(h, run)
    expect(full.reason).toBe("agent cap reached (200/200); it cannot be raised: split the remaining work or start a new run")
    expect(h.ran).toHaveLength(1)
    expect(h.prompts).toHaveLength(200)
    expect("error" in h.service.script.budget(run.workflowId, { agents: 201 })).toBe(true)

    const slow = scriptHarness({ responder: () => "HOLD" })
    const day = slow.start(wf(`await agent("slow")`, "{ minutes: 1440, agents: 3 }"))
    await holding(slow, day)
    slow.clock.advance(1_440 * 60_000)
    await settle()
    expect(slow.get(day).reason).toBe("runtime cap reached (1440 min); it cannot be raised: split the remaining work or start a new run")
  }, 15_000)

  test("successes leave first; failures only once received, and replay the same without asking again", async () => {
    const h = scriptHarness()
    const source = wf(`let failed = 0\nfor (let i = 0; i < args.asks; i++) { try { await ask("question " + i) } catch (error) { if (error.message.includes("rejected")) failed++ } }\n${checks("args.checks")}await agent("hold")\nreturn failed`)
    const answer = async (current: Harness, run: WorkflowRun, count: number) => {
      for (let index = 0; index < count; index++) {
        const now = await until(current, run, (state) => state.tasks.some((task) => task.state === "needs_input"))
        current.service.control(run.workflowId, "reject", { taskId: now.tasks.find((task) => task.state === "needs_input")!.id })
      }
    }
    const mixed = h.start(source, { asks: 1, checks: 260 })
    await answer(h, mixed, 1)
    const kept = await holding(h, mixed)
    expect(kept.tasks[0]).toMatchObject({ kind: "human", state: "failed" })
    expect(summarizeWorkflow(kept).script!.counts).toMatchObject({ done: 260, failed: 1 })
    h.service.control(mixed.workflowId, "stop")

    const run = h.start(source, { asks: 253, checks: 0 })
    await answer(h, run, 253)
    const failures = await holding(h, run)
    expect(failures.script!.retired!.other.failed).toBe(4)
    expect(summarizeWorkflow(failures).script!.counts.failed).toBe(253)
    const next = await restart(h, { responder: () => "x" })
    const done = await completed(next, run)
    expect(resultOf(done)).toBe(253)
    expect(admittedTasks(done)).toBe(254)
  }, 15_000)

  test("rows still waited for are never taken: a record full of them pauses and says it cannot be raised", async () => {
    const h = scriptHarness()
    const run = h.start(wf(`await parallel(Array.from({ length: 251 }, (_, i) => () => ask("q" + i)))`))
    const full = await paused(h, run)
    expect(full.reason).toBe("the run record is full (250 tasks still in use); it cannot be raised: split the remaining work or start a new run")
    expect(full.tasks).toHaveLength(250)
    expect([...h.rows.keys()].filter((key) => key.includes("\u0000spec:"))).toHaveLength(250)
    expect(full.script!.retired).toBeUndefined()
  }, 15_000)

  test("a record that grows past 150 KB after admission pauses on the save that crosses it, a log or a usage record, and loses nothing", async () => {
    // 170 questions nobody answers and a held agent cannot retire; ten log lines or a usage record then grow it.
    const source = (pad: number) => wf(`//${"x".repeat(pad)}\nawait check("first")\nawait parallel([() => agent("hold"), ...Array.from({ length: 170 },(_, i) => () => ask("€".repeat(80) + i)), async () => { for (let i = 0; i < args.grow; i++) log("€".repeat(200)) }])`)
    const start = async (pad: number, grow: number) => {
      const h = scriptHarness({ responder: () => "HOLD" })
      const run = h.start(source(pad), { grow })
      // Ten lines make the script pause the run by itself.
      if (grow < 10) await until(h, run, (now) => now.script!.logs.length === grow && now.tasks.filter((task) => task.state === "needs_input").length === 170 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
      return { h, run }
    }
    // Five lines leave the record just under the budget, so a usage record crosses it; ten cross it alone.
    const probe = await start(0, 5)
    const pad = 150 * KB - 20 - bytes(probe.h.get(probe.run))
    probe.h.service.dispose()
    for (const grow of ["log", "usage"]) {
      const { h, run } = await start(pad, grow === "log" ? 10 : 5)
      if (grow === "usage") {
        expect(h.get(run).state).not.toBe("paused")
        const session = h.sessionOf(run, h.get(run).tasks.find((task) => task.kind === "agent")!.id)!
        h.event(session, { type: "usage.recorded", turnId: h.turnOf(session), input: 100, output: 50, costMicros: 10 })
      }
      const full = await paused(h, run)
      expect(full.reason).toBe("the run record is full (150 KB); it cannot be raised: split the remaining work or start a new run")
      expect(bytes(full)).toBeGreaterThan(150 * KB)
      // The finished check may have retired; every other row stays, and its answer and count with it.
      expect(full.tasks.filter((task) => task.kind !== "check")).toHaveLength(171)
      expect(admittedTasks(full)).toBe(172)
      expect([...h.rows.values()].some((payload) => payload.startsWith(`{"kind":"check","ok":true`))).toBe(true)
      if (grow === "usage") expect(totalTaskUsage(full)).toMatchObject({ input: 100, output: 50, costMicros: 10 })
      expect(h.ran.map((argv) => argv[0])).toEqual(["first"])
      h.service.control(run.workflowId, "resume")
      await paused(h, run)
      expect(admittedTasks(h.get(run))).toBe(172)
      h.service.dispose()
    }
  }, 15_000)

  test("task ends that grow the record pause it before the store's limit, and no save is refused", async () => {
    const clock = scriptClock()
    const saved = new Map<WorkflowId, WorkflowRun>()
    const refused: number[] = []
    const routed: string[] = []
    const service = createWorkflowService({
      clock,
      ids: createIdFactory({ now: clock.now }),
      store: { all: () => [], remove: () => {}, save: (run) => {
        if (bytes(run) > MAX_WORKFLOW_RUN_BYTES) {
          refused.push(bytes(run))
          throw new RangeError("[STORE]: too large")
        }
        saved.set(run.workflowId, JSON.parse(JSON.stringify(run)))
      } },
      scriptHost: createInProcessScriptHost(),
      journal: memoryJournal(),
      createSession: () => createIdFactory({ now: clock.now })("session"),
      submit: async () => ({ error: "unused" }),
      cancelTurn: () => {},
      prepareTask: async (_run, spec) => {
        routed.push(spec.id)
        throw new Error("x".repeat(500))
      },
    })
    const built = buildScriptPlan({ source: wf(`await parallel(Array.from({ length: 200 }, (_, i) => () => agent("n" + i, { retry: { maxAttempts: 3, backoffMs: 30000, retryOn: ["environment"] } })))`, "{ agents: 200 }"), origin: "inline" })
    const plan = built.ok ? validatePlan(built.plan) : built
    if (!plan.ok) throw new Error(plan.problems.join("; "))
    const { workflowId } = service.create({ plan: plan.plan, planHash: "0".repeat(64), directory: "/fake/project", permission: "edits" })
    for (let round = 0; round < 200 && service.get(workflowId)!.state !== "paused"; round++) await settle(5)
    const full = service.get(workflowId)!
    expect(refused).toEqual([])
    expect(full).toMatchObject({ state: "paused", reason: "the run record is full (150 KB); it cannot be raised: split the remaining work or start a new run" })
    expect(saved.get(workflowId)!.state).toBe("paused")
    // Every attempt that was routed is on its row: none of their ends was lost.
    expect(full.tasks.reduce((sum, task) => sum + task.attempt, 0)).toBe(routed.length)
    expect(full.tasks.filter((task) => task.state === "running")).toEqual([])
    service.dispose()
  }, 15_000)

  test("trimming a record for the store shortens only what informs", () => {
    const trim = (record as { trimScriptRecord?: (run: WorkflowRun, max: number) => WorkflowRun }).trimScriptRecord!
    const plan = {}
    const row = { title: "t", kind: "agent", needs: [], attempt: 1, reason: "r".repeat(500), sessionId: "s", usage: { input: 1 }, execution: { directory: "/srv/app" } }
    const asked = { ...row, id: "c", kind: "human", state: "needs_input", latest: "go?" }
    const run = { plan, tasks: [{ ...row, id: "a", state: "done", result: "ok" }, { ...row, id: "b", state: "pending" }, asked], script: { logs: ["l".repeat(200)] } } as unknown as WorkflowRun
    // Clipping the two reasons frees about 840 bytes, enough for this limit.
    const clipped = trim(run, bytes(run) - 600)
    expect(clipped.tasks[1]!.reason).toHaveLength(80)
    expect(clipped.tasks[1]!.execution).toBeDefined()
    const bare = trim(run, 0)
    expect(bare.tasks[0]).toBe(run.tasks[0]!)
    const { reason: _reason, execution: _execution, ...stays } = run.tasks[1]!
    expect(bare.tasks[1]).toEqual(stays as never)
    expect(bare.tasks[2]!.latest).toBe("go?")
    expect(bare.script!.logs).toEqual([])
  })

  test("a check dropped while it ran again is not taken out of the totals twice", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const source = (note: string) => wf(`${checks("260", `, { phase: "Check" }`)}await agent("hold")\nreturn "${note}"`)
    const h = scriptHarness(long)
    const run = h.start(source("one"))
    await holding(h, run)
    let held = false
    const next = await restart(h, { ...long, checkExit: () => (held ? 0 : ((held = true), new Promise<number>(() => {}))) })
    await until(next, run, () => held)
    next.service.control(run.workflowId, "pause")
    expect("run" in next.service.script.update(run.workflowId, source("two"))).toBe(true)
    const last = await restart(next, long)
    last.service.control(run.workflowId, "resume")
    await until(last, run, (now) => last.ran.length === 260 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    expect(summarizeWorkflow(last.get(run)).script!.phases[1]).toMatchObject({ completed: 260, total: 260 })
  }, 15_000)

  test("an edit that was saved is not reported as failed when a full disk refuses what follows it", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const source = (note: string) => wf(`${checks("3")}await agent("hold")\nreturn "${note}"`)
    let armed = false
    let refused = 0
    const rows = new (class extends Map<string, string> {
      override set(key: string, payload: string) {
        if (armed && payload.includes('"uncredited":true')) { refused++; throw new Error("disk full") }
        return super.set(key, payload)
      }
    })()
    const saved = new (class extends Map<WorkflowId, WorkflowRun> {
      override set(id: WorkflowId, run: WorkflowRun) {
        if (refused) throw new Error("disk full")
        return super.set(id, run)
      }
    })()
    const h = scriptHarness({ ...long, rows, saved, checkExit: () => new Promise<number>(() => {}) })
    const run = h.start(source("one"))
    await until(h, run, (now) => now.tasks.some((task) => task.kind === "check" && task.state === "running"))
    h.service.control(run.workflowId, "pause")
    armed = true
    const edited = h.service.script.update(run.workflowId, source("two"))
    expect(refused).toBe(1)
    expect("run" in edited).toBe(true)
    expect(h.get(run).plan.script!.source).toContain("two")
  }, 15_000)

  test("a long check whose stored spec has no phase, as older versions wrote it, is not counted twice", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const h = scriptHarness(long)
    const run = h.start(wf(`${checks("260", `, { phase: "Check" }`)}await agent("hold")`))
    await holding(h, run)
    for (const [key, payload] of h.rows) {
      if (!key.includes("\u0000spec:")) continue
      const { phase: _phase, ...old } = JSON.parse(payload)
      h.rows.set(key, JSON.stringify(old))
    }
    const next = await restart(h, long)
    await until(next, run, (now) => next.ran.length === 260 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    expect(summarizeWorkflow(next.get(run)).script!.phases[1]).toMatchObject({ completed: 260, total: 260 })
    expect(admittedTasks(next.get(run))).toBe(261)
  }, 15_000)

  test("a retired task cannot be retried, and retrying it changes nothing", async () => {
    const h = scriptHarness({ responder: () => "HOLD" })
    const run = h.start(wf(`${checks("260")}await agent("hold")`))
    await holding(h, run)
    const oldest = [...h.rows.keys()].find((key) => key.includes("\u0000spec:"))!.split("spec:")[1]!
    const before = { run: h.get(run), journal: [...h.rows] }
    expect(before.run.tasks.some((task) => task.id === oldest)).toBe(false)
    expect(h.service.control(run.workflowId, "retry", { taskId: oldest })).toEqual({ error: `task ${oldest} has left the run record and cannot be retried; start a new run to run it again` })
    expect(h.get(run)).toBe(before.run)
    expect([...h.rows]).toEqual(before.journal)
    expect(h.service.script.hasHost(run.workflowId)).toBe(true)
  }, 15_000)

  test("a retired long check runs again on replay without counting twice", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const h = scriptHarness(long)
    const run = h.start(wf(`${checks("260", `, { phase: "Check" }`)}await agent("hold")`))
    await holding(h, run)
    const next = await restart(h, long)
    await until(next, run, (now) => next.ran.length === 260 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    const now = next.get(run)
    expect(admittedTasks(now)).toBe(261)
    expect(summarizeWorkflow(now).script!.phases[1]).toMatchObject({ completed: 260, total: 260 })
  }, 15_000)

  test("a retired long check replayed under another phase leaves the one it was counted in", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const source = (phase: string) => wf(`${checks("260", `, { phase: "${phase}" }`)}await agent("hold", { phase: "Extra" })`)
    const h = scriptHarness(long)
    const run = h.start(source("Find"))
    await holding(h, run)
    h.service.control(run.workflowId, "pause")
    expect("run" in h.service.script.update(run.workflowId, source("Check"))).toBe(true)
    const next = await restart(h, long)
    next.service.control(run.workflowId, "resume")
    await until(next, run, (now) => next.ran.length === 260 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    const phases = summarizeWorkflow(next.get(run)).script!.phases
    const totalOf = (title: string) => phases.find((phase) => phase.title === title)!.total
    // Rows still resident keep "Find"; the retired ones that ran again moved to "Check".
    expect(totalOf("Check")).toBeGreaterThan(0)
    expect(totalOf("Find") + totalOf("Check")).toBe(260)
    // The held agent was dropped by the edit and admitted again.
    expect(admittedTasks(next.get(run))).toBe(262)
  }, 15_000)

  /** Rewrites the journaled spec of the first call, as an earlier daemon would have left it. */
  const patchOldestSpec = (h: Harness, patch: Record<string, unknown>) => {
    const [key, payload] = [...h.rows].find(([key]) => key.includes("\u0000spec:"))!
    h.rows.set(key, JSON.stringify({ ...JSON.parse(payload), ...patch }))
  }

  test("a dropped check that runs again is a new call for the ceiling", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const h = scriptHarness(long)
    const run = h.start(wf(`${checks("260")}await agent("hold")`))
    await holding(h, run)
    h.service.dispose()
    const now = h.get(run)
    const { retired } = now.script!
    const done = retired!.other.done + 10_000 - admittedTasks(now)
    h.saved.set(run.workflowId, { ...now, script: { ...now.script!, retired: { ...retired!, other: { ...retired!.other, done } } } })
    patchOldestSpec(h, { uncredited: true })
    const next = await restart(h, long)
    const capped = await paused(next, run)
    expect(capped.reason).toStartWith("call ceiling reached")
    expect(admittedTasks(capped)).toBe(10_000)
    expect(next.ran).toEqual([])
  }, 15_000)

  test("a retired long check that ended in a rejection fails again instead of running", async () => {
    const long = { checkOutput: () => "y".repeat(3_000), responder: () => "HOLD" }
    const h = scriptHarness(long)
    const run = h.start(wf(`for (let i = 0; i < 260; i++) try { await check("step " + i) } catch (error) { log(error.message) }\nawait agent("hold")`))
    await holding(h, run)
    patchOldestSpec(h, { rejected: { error: "could not route", at: 1 } })
    const next = await restart(h, long)
    await until(next, run, (now) => next.ran.length >= 259 && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    expect(next.ran.map((argv) => argv.join(" "))).not.toContain("step 0")
    expect(next.get(run).script!.logs).toContain("could not route")
  }, 15_000)

  test("a retired agent's session drops its live policy", async () => {
    const h = scriptHarness({ responder: () => "HOLD" })
    const run = h.start(wf(`await agent("first")\n${checks("260")}await agent("hold")`))
    const first = (await holding(h, run)).tasks[0]!
    const policy = h.service.execution(first.sessionId!)!.execution
    let dropped = false
    const remove = Map.prototype.delete
    Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
      if (this.get(key) === policy) dropped = true
      return remove.call(this, key)
    }
    try {
      await h.finishWith(first.sessionId!, undefined, "x")
      await until(h, run, (now) => !now.tasks.some((task) => task.id === first.id) && now.tasks.some((task) => task.kind === "agent" && task.state === "running"))
    } finally {
      Map.prototype.delete = remove
    }
    expect(dropped).toBe(true)
  }, 15_000)

  test("an agent dropped by an edit of the script leaves no live policy", async () => {
    const h = scriptHarness({ responder: () => "HOLD" })
    const run = h.start(wf(`await agent("first")`))
    const first = (await holding(h, run)).tasks[0]!
    const policy = h.service.execution(first.sessionId!)!.execution
    h.service.control(run.workflowId, "pause")
    let dropped = false
    const remove = Map.prototype.delete
    Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
      if (this.get(key) === policy) dropped = true
      return remove.call(this, key)
    }
    try {
      expect("run" in h.service.script.update(run.workflowId, wf(`await agent("other")`))).toBe(true)
    } finally {
      Map.prototype.delete = remove
    }
    expect(h.get(run).tasks.some((task) => task.id === first.id)).toBe(false)
    expect(dropped).toBe(true)
  }, 15_000)

  test("a row whose journal entry is incomplete stays", async () => {
    const h = scriptHarness({ responder: () => "HOLD" })
    const run = h.start(wf(`${checks("249")}await agent("hold")\nawait check("a")\nawait check("b")\nreturn 1`))
    const held = await holding(h, run)
    const oldest = held.tasks[0]!.id
    const [key, payload] = [...h.rows].find(([, value]) => value.includes(`"taskId":"${oldest}"`))!
    const { detail: _detail, ...broken } = JSON.parse(payload)
    h.rows.set(key, JSON.stringify(broken))
    await h.finishWith(h.sessionOf(run, held.tasks.at(-1)!.id)!, undefined, "x")
    const done = await completed(h, run)
    expect(done.script!.retired!.other.done).toBeGreaterThan(0)
    expect(done.tasks[0]!.id).toBe(oldest)
  }, 15_000)

  test("a retired worktree agent's result still serves a check in it and a merge, also after a restart", async () => {
    const workspaces: unknown[] = []
    const merge: ScriptMergePort = {
      async summarize() {
        return { branch: "mend/one", commit: "abc", files: 1, insertions: 1, deletions: 0, changed: ["a.ts"] }
      },
      async prepare(input) {
        workspaces.push(...input.workspaces)
        return { ok: true, value: { branch: "mend/merge", worktree: "/data/merge", base: "base", commit: "def", merged: [], files: 1, insertions: 1, deletions: 0, changed: [] } }
      },
      async apply() {
        return { ok: true, value: {} }
      },
    }
    const options = { worktrees: true, merge, responder: (prompt: string) => (prompt === "hold" ? "HOLD" : "x") }
    const h = scriptHarness(options)
    const run = h.start(wf(`const made = await agent("change", { mode: "work", worktree: true, detail: true })\n${checks("260")}await agent("hold")\nawait check("inside", { in: made })\nawait merge([made])\nlet bad = ""\ntry { await check("no", { in: { taskId: "cfabricated" } }) } catch (error) { bad = error.message }\nreturn bad`))
    const held = await holding(h, run)
    // Only the held agent is left: the worktree agent's row has gone.
    expect(held.tasks.filter((task) => task.kind === "agent").map((task) => task.isolated)).toEqual([undefined])
    const next = await restart(h, { ...options, responder: () => "x" })
    const done = await completed(next, run)
    expect(next.ran.map((argv) => argv[0])).toEqual(["inside"])
    expect(next.checkDirs.at(-1)).toMatch(/^\/worktrees\/c/)
    expect(workspaces).toMatchObject([{ workspace: next.checkDirs.at(-1), branch: "mend/one" }])
    expect(resultOf(done)).toContain("must be the result of an agent")
  }, 15_000)

  test("a script that loops forever pauses at 10,000 calls, and resuming buys no more", async () => {
    const seed = async (body: string, done: number) => {
      const first = scriptHarness()
      const run = first.start(wf(`await ask("go")\n${body}`))
      await until(first, run, (now) => now.state === "needs_input")
      first.service.dispose()
      const now = first.get(run)
      first.saved.set(run.workflowId, { ...now, script: { ...now.script!, retired: { phases: [], other: { done, failed: 0, checks: done, checksFailed: 0 } } } })
      const h = await restart(first)
      h.service.control(run.workflowId, "approve", { taskId: h.get(run).tasks[0]!.id })
      return { h, run }
    }
    const { h, run } = await seed(`for (;;) await check("again")`, 9_990)
    const capped = await paused(h, run)
    expect(capped.reason).toBe("call ceiling reached (10000 calls); it cannot be raised: split the remaining work or start a new run")
    expect(admittedTasks(capped)).toBe(10_000)
    expect(h.ran).toHaveLength(9)
    const journal = h.rows.size
    h.service.control(run.workflowId, "resume")
    await paused(h, run)
    expect(h.ran).toHaveLength(9)
    expect(h.rows.size).toBe(journal)
    expect(h.get(run).tasks).toHaveLength(10)

    // The last allowed call still answers, and a replay at the ceiling completes.
    const last = await seed(`await check("one")\nawait check("two")\nreturn 1`, 9_997)
    expect(admittedTasks(await completed(last.h, last.run))).toBe(10_000)
  }, 15_000)

  test("a save that fails leaves the last record in charge", async () => {
    let fail = false
    const saved = new (class extends Map<WorkflowId, WorkflowRun> {
      override set(id: WorkflowId, run: WorkflowRun) {
        if (fail) throw new Error("disk full")
        return super.set(id, run)
      }
    })()
    const h = scriptHarness({ saved, responder: () => "HOLD" })
    const run = h.start(wf(`${checks("260")}await agent("hold")`))
    const before = await holding(h, run)
    fail = true
    expect(() => h.service.script.budget(run.workflowId, { agents: 20 })).toThrow("disk full")
    expect(h.get(run)).toBe(before)
    fail = false
  }, 15_000)
})

describe("a long script run's journal and specs", () => {
  test("a check whose result no longer fits the journal fails with the reason instead of staying in progress", async () => {
    const journal = createWorkflowJournal(new Database(":memory:"))
    let release = (_code: number) => {}
    const h = scriptHarness({ journal, checkExit: () => new Promise<number>((resolve) => (release = resolve)), checkOutput: () => "x".repeat(3_000) })
    const run = h.start(wf(`await check("big")\nreturn 1`))
    await settle(20)
    // The real limit, with less room left than one result needs.
    const used = journal.list(run.workflowId).reduce((sum, row) => sum + Buffer.byteLength(row.payload), 0)
    let left = MAX_JOURNAL_RUN_BYTES - used - 200
    for (let n = 0; left > 0; n++, left -= MAX_JOURNAL_PAYLOAD_BYTES) journal.set(run.workflowId, `fill:${n}`, "f".repeat(Math.min(left, MAX_JOURNAL_PAYLOAD_BYTES)))
    release(0)
    const ended = await until(h, run, (now) => now.state === "failed")
    expect(ended.tasks.map((task) => task.state)).toEqual(["failed"])
    expect(ended.reason).toContain("journal")
  })

  test("the specs of a finished run are not kept in memory", async () => {
    const h = scriptHarness()
    const run = h.start(wf(checks("3") + "return 1"))
    await completed(h, run)
    const ids = [...h.rows.keys()].filter((key) => key.includes("\u0000spec:"))
    expect(ids.length).toBe(3)
    for (const key of ids) h.rows.delete(key)
    for (const key of ids) expect(scriptSpecRegistry.get(run.workflowId, key.split("spec:")[1]!)).toBeUndefined()
  })
})
