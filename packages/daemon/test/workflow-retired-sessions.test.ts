import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { createIdFactory, workflowSessionIds, type QueueId, type SessionId, type TurnId, type WorkflowId, summarizeWorkflow, type WorkflowSummary } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { WORKFLOW_ENTRY_CEILING } from "../../store/src/automation-ledger"
import { scriptClock, settle } from "../../workflows/test/script-harness"
import { createInProcessScriptHost } from "../../workflows/src/script-inprocess"
import { createWorkflowsHost, endNotice } from "../src/workflows"

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

/** A daemon's workflow host over a real store, with a fake model that answers every turn at once. */
function daemon(options: { hold?: string; journalRefuses?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mendd-retired-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const clock = scriptClock()
  const ids = createIdFactory({ now: clock.now })
  const store = openStore({ dir, now: clock.now })
  cleanups.push(() => store.close())
  const created: SessionId[] = []
  const deleted: SessionId[] = []
  const touched = new Set<SessionId>()
  const busy = new Set<SessionId>()
  const limits = { touch: (id: SessionId) => void touched.add(id), untouch: () => {} }
  const held: Array<() => void> = []
  const journal = store.workflowJournal
  const workflows = createWorkflowsHost({
    store: store.workflows, definitions: store.workflowDefinitions, clock, ids, layersFor: () => [], defaultPermission: () => "full",
    journal: !options.journalRefuses ? journal : { ...journal, set: (workflowId, key, payload) => { if (key.startsWith("spec:") && payload.includes('"rejected"')) throw new Error("disk full"); journal.set(workflowId, key, payload) } },
    scriptHost: createInProcessScriptHost(),
    createSession(input) { const id = ids("session"); store.createSession({ ...input, id }); created.push(id); return id },
    async submit({ sessionId, text }) {
      const queueId: QueueId = ids("queue")
      const turnId: TurnId = ids("turn")
      const answer = () => {
        const base = { sessionId, turnId, at: clock.now() }
        const item = { itemId: `item_${turnId}`, kind: "agent_message" as const }
        const events = [
          { ...base, seq: 1, type: "turn.started" as const, queueId },
          { ...base, seq: 2, type: "item.started" as const, ...item },
          { ...base, seq: 3, type: "item.completed" as const, ...item, status: "completed" as const, text: text.includes("slow") ? "€".repeat(2_000) : "ok" },
          { ...base, seq: 4, type: "turn.completed" as const },
        ]
        for (const event of events) workflows.observe(event as never)
      }
      if (options.hold && text.includes(options.hold)) held.push(answer)
      else setImmediate(answer)
      return { queueId }
    },
    cancelTurn: () => {},
    deleteSession: (id) => (busy.has(id) ? false : (deleted.push(id), true)),
    runCheck: async () => ({ exitCode: 0, output: "ok" }),
    fingerprint: async () => "x",
    emit: () => {},
  })
  cleanups.push(() => workflows.dispose())

  async function start(body: string) {
    const reply = await workflows.handle({ type: "workflow.start", directory: dir, plan: { script: `export const meta = { name: "long", budget: { agents: 10 } }\n${body}` } })
    if (!reply.ok) throw new Error(reply.message)
    return (reply.result!.workflow as WorkflowSummary).workflowId as WorkflowId
  }
  const run = (id: WorkflowId) => store.workflows.all().find((entry) => entry.workflowId === id)!
  async function wait(done: () => boolean) {
    const deadline = Date.now() + 20_000
    while (!done()) {
      if (Date.now() > deadline) throw new Error("timeout waiting for the run")
      await settle(5)
    }
  }
  return { dir, store, workflows, start, run, wait, created, deleted, touched, busy, limits, clock, held }
}

const AGENTS = `for (let i = 0; i < 3; i++) await agent("work " + i)\n`
const CHECKS = (count: number) => `for (let i = 0; i < ${count}; i++) await check("step " + i)\n`

describe("sessions of a long script run's retired tasks", () => {
  test("deleting a finished run removes them too, a refusal keeps it listed, and the receipt counts every task", async () => {
    const d = daemon()
    const id = await d.start(`${AGENTS}${CHECKS(297)}return "ok"`)
    await d.wait(() => d.run(id).state === "completed")
    const done = d.run(id)
    const retired = done.script!.retired!.sessions!
    expect(retired).toHaveLength(3)
    expect(done.tasks.some((task) => task.sessionId)).toBe(false)
    const receipt = d.store.automationLedger.page("workflow", id, "receipt").entries[0]!.data
    expect(receipt).toMatchObject({ done: 300, total: 300 })
    expect(endNotice(summarizeWorkflow(done))).toContain("300/300 tasks")

    d.busy.add(retired[0]!)
    expect(await d.workflows.handle({ type: "workflow.control", workflowId: id, action: "delete" })).toMatchObject({ ok: false })
    expect(d.run(id)).toBeDefined()
    d.busy.clear()
    d.deleted.length = 0
    expect(await d.workflows.handle({ type: "workflow.control", workflowId: id, action: "delete" })).toMatchObject({ ok: true })
    expect(d.deleted.sort()).toEqual([done.rootSessionId, ...d.created.filter((session) => session !== done.rootSessionId)].sort())
    expect(d.run(id)).toBeUndefined()
  }, 30_000)

  test("a retry limits them, and retention keeps them while the run is unfinished", async () => {
    const d = daemon({ hold: "wait here" })
    const id = await d.start(`${AGENTS}${CHECKS(260)}await agent("wait here")\nreturn "ok"`)
    await d.wait(() => d.held.length === 1)
    const live = d.run(id)
    const retired = live.script!.retired!.sessions!
    expect(retired).toHaveLength(3)

    d.clock.advance(100 * 86_400_000)
    d.store.cleanStorage({ olderThanDays: 90 })
    for (const session of workflowSessionIds(live)) expect(d.store.hasSession(session)).toBe(true)

    const held = live.tasks.find((task) => task.state === "running")!
    await d.workflows.handle({ type: "workflow.control", workflowId: id, action: "retry", taskId: held.id }, { local: true, limits: d.limits })
    for (const session of retired) expect(d.touched.has(session)).toBe(true)
  }, 30_000)

  test("a row stays for the save it finishes in, so the ledger keeps its end and result", async () => {
    // The oldest row finishes last, while paused, and its result takes the record past its bytes.
    const d = daemon({ hold: "be " })
    const id = await d.start(`await parallel([() => agent("be slow"), async () => {
      for (let i = 0; i < 300; i++) await check("step " + i, { label: "€".repeat(80) })
      await agent("be held")
    }])\nreturn "ok"`)
    await d.wait(() => d.held.length === 2)
    const slow = d.run(id).tasks[0]!
    expect(slow.title).toBe("be slow")
    await d.workflows.handle({ type: "workflow.control", workflowId: id, action: "pause" })
    d.held[0]!()
    await settle(20)
    const entries = d.store.automationLedger.page("workflow", id, undefined, { limit: 100 }).entries.filter((entry) => entry.taskId === slow.id)
    expect(entries.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["task.done", "task-result"]))
  }, 30_000)

  test("the ledger of a long run stays under its ceiling, keeps plan and receipt, and stops growing", async () => {
    const d = daemon()
    const id = await d.start(`return "ok"`)
    await d.wait(() => d.run(id).state === "completed")
    const base = d.run(id)
    // One call per pair of saves, as a run of any length does: its row runs, finishes, and has left by the next one.
    let last = base
    const call = (n: number) => {
      for (const state of ["running", "done"] as const) {
        const next = { ...last, state: "running" as const, tasks: [{ kind: "check" as const, id: `n${n}`, title: `step ${n}`, needs: [], state, attempt: 1, ...(state === "done" ? { result: "ok", endedAt: n } : {}) }], updatedAt: base.updatedAt + n }
        d.store.workflows.save(next)
        last = next
      }
    }
    const page = (category?: "artifact" | "receipt" | "event") => d.store.automationLedger.page("workflow", id, category, { limit: 100 })
    const db = new Database(path.join(d.dir, "mendd.db"))
    cleanups.push(() => db.close())
    const marks = () => db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM automation_ledger_seen WHERE owner = ?").get(id)!.n
    for (let n = 0; n < 1_100; n++) call(n)
    const seen = marks()
    const first = page()
    expect(first.retained).toBeLessThanOrEqual(WORKFLOW_ENTRY_CEILING)
    for (let n = 1_100; n < 1_300; n++) call(n)
    // What every save reads is what is retained, and that no longer grows.
    expect(page().retained).toBe(first.retained)
    expect(marks()).toBe(seen)
    expect(page().truncated).toBe(true)
    expect(page("receipt").retained).toBeGreaterThan(0)
    // The newest events stay, the last call's among them: the history does not end up empty.
    expect(page("event").retained).toBe(256)
    expect(page("event").entries[0]!.taskId).toBe("n1299")
    expect(d.store.automationLedger.page("workflow", id, "artifact", { limit: 100, before: 10 }).entries.map((entry) => entry.kind)).toContain("plan")
    // A dropped result is not written again by a save that still holds its row.
    const newest = page().latestSequence
    d.store.workflows.save(last)
    expect(page().latestSequence).toBe(newest)
  }, 30_000)

  test("a failure that cannot be stored keeps its row and is said once in the script log", async () => {
    const d = daemon({ journalRefuses: true })
    const id = await d.start(`for (const n of [1, 2]) await agent("answer " + n, { schema: { type: "object", required: ["a"] } }).catch(() => {})\nlog("after")\nreturn "ok"`)
    await d.wait(() => d.run(id).state === "completed")
    const done = d.run(id)
    expect(done.tasks.filter((task) => task.state === "failed")).toHaveLength(2)
    expect(done.script!.logs.filter((line) => line.includes("journal write failed"))).toHaveLength(1)
    expect(done.script!.logs).toContain("after")
  }, 30_000)
})
