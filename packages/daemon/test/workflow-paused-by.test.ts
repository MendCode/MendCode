import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type WorkflowId, type WorkflowSummary } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import type { WorkflowPort } from "@mendcode/tools"
import { createInProcessScriptHost } from "../../workflows/src/script-inprocess"
import { createWorkflowsHost } from "../src/workflows"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function folder() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mendd-paused-by-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A host over runs that only wait for the user: no model is needed to pause or stop them. */
async function host() {
  const dir = folder()
  const ids = createIdFactory()
  const store = openStore({ dir })
  cleanups.push(() => store.close())
  /** The calls of the limits of the origin session's turns. */
  const limited: string[] = []
  const timers = new Set<{ at: number; run(): void }>()
  let now = Date.now()
  /** Moves the host's clock: nothing here waits for real time. */
  const advance = (ms: number) => {
    now += ms
    for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.run()
  }
  const workflows = createWorkflowsHost({
    store: store.workflows, definitions: store.workflowDefinitions,
    clock: { now: () => now, setTimer: (ms, fn) => { const timer = { at: now + ms, run: fn }; timers.add(timer); return { cancel: () => void timers.delete(timer) } } },
    ids, layersFor: () => [], defaultPermission: () => "full",
    journal: store.workflowJournal, scriptHost: createInProcessScriptHost(),
    limitsFor: (sessionId) => (sessionId === origin ? { start: () => void limited.push("start"), touch: () => void limited.push("touch"), untouch: () => void limited.push("untouch") } : undefined),
    createSession(input) { const id = ids("session"); store.createSession({ ...input, id }); return id },
    submit: async () => ({ queueId: ids("queue") }),
    cancelTurn: () => {}, deleteSession: () => true,
    runCheck: async () => ({ exitCode: 0, output: "ok" }), fingerprint: async () => "x", emit: () => {},
  })
  cleanups.push(() => workflows.dispose())
  const origin = ids("session")
  store.createSession({ id: origin, directory: dir, title: "origin" })
  const port = workflows.port(origin, dir) as Required<WorkflowPort>
  const start = async (name: string) => {
    const reply = await workflows.handle({ type: "workflow.start", directory: dir, plan: { name, objective: "o", tasks: [{ kind: "human", id: "sign_off", title: "Sign off", prompt: "Approve", needs: [] }] }, originSessionId: origin })
    if (!reply.ok) throw new Error(reply.message)
    return (reply.result!.workflow as WorkflowSummary).workflowId
  }
  const user = (workflowId: WorkflowId, action: "pause" | "resume" | "stop", reason?: string) => workflows.handle({ type: "workflow.control", workflowId, action, ...(reason ? { reason } : {}) })
  const reason = (workflowId: WorkflowId) => store.workflows.all().find((run) => run.workflowId === workflowId)!.reason
  return { workflows, port, start, user, reason, ids, origin, dir, limited, advance }
}

describe("a pause or a stop says who asked", () => {
  test("the workflow_control tool reads as an agent, the user's surfaces as the user, on the same run", async () => {
    const h = await host()
    const run = await h.start("one")
    const other = await h.start("two")
    expect(await h.port.control(run, "pause")).toMatchObject({ ok: true, output: expect.stringContaining("paused by an agent") })
    await h.user(other, "pause")
    expect(h.reason(run)).toBe("paused by an agent")
    expect(h.reason(other)).toBe("paused by the user")
    expect(await h.port.status(run)).toContain("paused by an agent")

    await h.user(run, "resume")
    await h.user(run, "stop")
    expect(h.reason(run)).toBe("stopped by the user")
    expect(await h.port.control(other, "stop")).toMatchObject({ ok: true })
    expect(h.reason(other)).toBe("stopped by an agent")
    // Stopping what is already over changes nothing.
    await h.port.control(run, "stop", { reason: "again" })
    expect(h.reason(run)).toBe("stopped by the user")
  })

  test("a given reason replaces the text, and an agent's still says an agent", async () => {
    const h = await host()
    const run = await h.start("one")
    await h.port.control(run, "pause", { reason: "waiting for the build" })
    expect(h.reason(run)).toBe("paused by an agent: waiting for the build")
    await h.user(run, "resume")
    await h.user(run, "pause", "lunch")
    expect(h.reason(run)).toBe("lunch")
    await h.user(run, "resume")
    await h.port.control(run, "stop", { reason: "x".repeat(500) })
    expect(h.reason(run)).toHaveLength(500)
    expect(h.reason(run)).toStartWith("stopped by an agent: xxx")
  })

  test("a run the tool started reads as the user's when the user pauses it, and the tool keeps its limits", async () => {
    const h = await host()
    const started = await h.port.start({ name: "mine", objective: "o", tasks: [{ kind: "human", id: "sign_off", title: "Sign off", prompt: "Approve", needs: [] }] })
    if (!started.ok) throw new Error(started.message)
    const run = started.workflowId as WorkflowId
    expect(h.limited).toEqual(["start"])
    await h.user(run, "pause")
    expect(h.reason(run)).toBe("paused by the user")
    await h.user(run, "resume")
    await h.user(run, "retry" as "resume")
    expect(h.limited).toEqual(["start"])
    await h.workflows.handle({ type: "workflow.control", workflowId: run, action: "pause" })
    expect(await h.port.control(run, "retry", { taskId: "sign_off" })).toMatchObject({ ok: true })
    expect(h.limited).toContain("touch")
    expect(h.limited).toContain("untouch")
  })

  test("a pause the budget made keeps its own reason", async () => {
    const h = await host()
    const script = `export const meta = { name: "s", description: "test", budget: { minutes: 1 } }\nreturn await agent("slow")`
    const reply = await h.workflows.handle({ type: "workflow.start", directory: h.dir, plan: { script }, originSessionId: h.origin })
    if (!reply.ok) throw new Error(reply.message)
    const run = (reply.result!.workflow as WorkflowSummary).workflowId
    for (let index = 0; index < 20; index++) await new Promise((resolve) => setImmediate(resolve))
    h.advance(60_000)
    expect(h.reason(run)).toStartWith("runtime cap reached (1 min)")
  })

  test("another directory's run is unknown to the tool", async () => {
    const h = await host()
    const run = await h.start("one")
    const elsewhere = h.workflows.port(h.origin, folder()) as Required<WorkflowPort>
    expect(await elsewhere.control(run, "pause")).toEqual({ ok: false, message: "unknown workflow in this project" })
    expect(await h.port.control(h.ids("workflow"), "pause")).toEqual({ ok: false, message: "unknown workflow in this project" })
    expect(h.reason(run)).toBeUndefined()
  })
})
