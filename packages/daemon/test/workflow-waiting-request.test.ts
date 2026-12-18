import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type QueueId, type SessionEvent, type SessionId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import type { WorkflowPort } from "@mendcode/tools"
import { workflowControlTool } from "../src/workflow-tools"
import { createWorkflowsHost } from "../src/workflows"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(check: () => boolean, ms = 10_000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timeout waiting for condition")
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** A host whose task sessions are driven by hand: the test plays the events a real task session would send. */
function host() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mendd-waiting-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const ids = createIdFactory()
  const store = openStore({ dir })
  cleanups.push(() => store.close())
  const submitted: Array<{ sessionId: SessionId; queueId: QueueId }> = []
  const answered: Array<{ sessionId: SessionId; requestId?: string | undefined; decision: unknown }> = []
  const workflows = createWorkflowsHost({
    store: store.workflows, definitions: store.workflowDefinitions,
    clock: { now: () => Date.now(), setTimer: (ms, fn) => { const timer = setTimeout(fn, ms); return { cancel: () => clearTimeout(timer) } } },
    ids, layersFor: () => [], defaultPermission: () => "full",
    createSession(input) { const id = ids("session"); store.createSession({ ...input, id }); return id },
    submit: async ({ sessionId }) => { const queueId = ids("queue"); submitted.push({ sessionId, queueId }); return { queueId } },
    cancelTurn: () => {}, deleteSession: () => true,
    runCheck: async () => ({ exitCode: 0, output: "ok" }), fingerprint: async () => "x", emit: () => {},
    ledger: (workflowId, category, query) => (store.automationLedger.known("workflow", workflowId) ? store.automationLedger.page("workflow", workflowId, category, query) : undefined),
    answerRequest: async (input) => (answered.push(input), { ok: true, answered: "read · external directory access" }),
  })
  cleanups.push(() => workflows.dispose())
  const origin = ids("session")
  store.createSession({ id: origin, directory: dir, title: "origin" })
  let seq = 0
  const play = (sessionId: SessionId, patch: Record<string, unknown>) => workflows.observe({ sessionId, seq: ++seq, at: Date.now(), ...patch } as SessionEvent)
  return { workflows, store, submitted, answered, origin, dir, ids, play, port: workflows.port(origin, dir) as Required<WorkflowPort> }
}

const plan = {
  name: "research",
  objective: "read-only research",
  tasks: [
    { kind: "agent" as const, id: "audit", title: "Audit", prompt: "Audit the runtime", mode: "read" as const, needs: [] },
    { kind: "human" as const, id: "sign_off", title: "Sign off", prompt: "Approve the audit", needs: [] },
  ],
}

describe("a workflow task waiting on an approval says what it asks for and how to answer it", () => {
  test("workflow_status and workflow_events name the tool and its arguments, and approve answers that request from the starting chat", async () => {
    const h = host()
    const started = await h.workflows.handle({ type: "workflow.start", directory: h.dir, plan, originSessionId: h.origin })
    expect(started).toMatchObject({ ok: true })
    await until(() => h.submitted.length > 0)
    const { sessionId, queueId } = h.submitted[0]!
    const turnId = h.ids("turn"), requestId = h.ids("request")
    h.play(sessionId, { type: "turn.started", turnId, queueId })
    h.play(sessionId, { type: "server.request", turnId, requestId, kind: "approval", title: "external directory access", detail: "external_directory: /srv/rules/*\n\n/srv/rules/notes.md", tool: "read", permission: "read" })
    const workflowId = started.ok ? (started.result!.workflow as { workflowId: string }).workflowId : ""
    await until(() => h.store.workflows.all().some((run) => run.tasks.some((task) => task.asking)))

    const status = await h.port.status(workflowId)
    expect(status).toContain("- audit: needs_input — waits for approval: read · external directory access: external_directory: /srv/rules/* /srv/rules/notes.md")
    expect(status).toContain("workflow_control action approve or deny")
    expect(status).toContain("/workflows (y or n)")
    const events = await h.port.ledger(workflowId, "events")
    expect(events).toContain("task.needs_input [audit] — Audit: waits for approval: read · external directory access")
    expect(events).toContain("workflow_control action approve or deny")

    expect(await h.port.previewAnswer(workflowId, "audit")).toContain("read · external directory access: external_directory: /srv/rules/*")
    const approved = await h.port.control(workflowId, "approve", { taskId: "audit" })
    expect(approved).toMatchObject({ ok: true, output: "Approved for audit: read · external directory access" })
    expect(h.answered).toEqual([{ sessionId, requestId, decision: { kind: "approve", scope: "once" } }])
  })

  test("a human step and a task that does not wait are never answered from the chat", async () => {
    const h = host()
    const started = await h.workflows.handle({ type: "workflow.start", directory: h.dir, plan, originSessionId: h.origin })
    const workflowId = started.ok ? (started.result!.workflow as { workflowId: string }).workflowId : ""
    await until(() => h.submitted.length > 0)
    expect(await h.port.control(workflowId, "approve", { taskId: "sign_off" })).toMatchObject({ ok: false, message: expect.stringContaining("/workflows") })
    expect(await h.port.control(workflowId, "deny", { taskId: "audit" })).toMatchObject({ ok: false, message: expect.stringContaining("not waiting") })
    expect(h.answered).toEqual([])
  })

  test("approving from the chat always asks the user first, in every permission mode; denying does not", () => {
    expect(workflowControlTool.approvalFor?.({ workflowId: "w", action: "approve", taskId: "audit" }, { mode: "full" })).toBe(true)
    expect(workflowControlTool.approvalFor?.({ workflowId: "w", action: "deny", taskId: "audit" }, { mode: "full" })).toBe(false)
  })
})
