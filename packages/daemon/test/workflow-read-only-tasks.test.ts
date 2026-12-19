import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createNativeEngine, type GrantStore, type ModelEvent, type ModelMessage, type ModelProvider } from "@mendcode/engine-native"
import type { SessionEvent, SessionId, WorkflowSummary } from "@mendcode/protocol"
import { read } from "@mendcode/tools"
import { startDaemon } from "../src"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const tempDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function until(check: () => boolean, ms = 8_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 10))
  }
}

const stop = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "finish", reason: "stop" }]
const callTool = (name: string, args: unknown): ModelEvent[] => [{ type: "tool_call", call: { callId: `call-${Math.random().toString(36).slice(2, 10)}`, name, args } }, { type: "finish", reason: "tool_calls" }]
const result = stop("Findings.\n\n```TASK_RESULT\nstatus: done\nsummary: researched\n```")

/** A daemon over the native engine with a scripted model; a read-only research workflow started from a session in `mode`. */
async function boot(script: (paths: { project: string; outside: string; elsewhere: string }) => ModelEvent[][]) {
  const dir = tempDir("mendd-wfro-")
  const project = tempDir("mendd-wfro-proj-")
  const outside = tempDir("mendd-wfro-out-")
  const elsewhere = tempDir("mendd-wfro-else-")
  writeFileSync(path.join(outside, "rules.md"), "outside rules\n")
  writeFileSync(path.join(elsewhere, "other.md"), "other\n")
  writeFileSync(path.join(project, "notes.md"), "project notes\n")
  const steps = [...script({ project, outside, elsewhere })]
  let sessionGrants: GrantStore | undefined
  const provider: ModelProvider = { id: "scripted", model: "script-1", async *stream() { yield* steps.shift() ?? result } }
  const daemon = await startDaemon({
    dir,
    socketPath: path.join(dir, "mendd.sock"),
    log: () => {},
    engine: ({ store, loops, loopRun, grants, runLimits }) =>
      (sessionGrants = grants, createNativeEngine({
        provider, tools: [read], grants, loops, loopRun, runLimits: (sessionId) => runLimits.get(sessionId),
        history: {
          load: async (sessionId) => {
            const messages = store.engineMessages.load(sessionId, "native") as ModelMessage[]
            return messages.length ? messages : undefined
          },
          save: async (sessionId, messages) => store.engineMessages.save(sessionId, "native", messages),
          replace: async (sessionId, messages) => store.engineMessages.replace(sessionId, "native", messages),
        },
        cwdFor: (sessionId) => store.sessionDirectory(sessionId) || project,
        system: () => "BASE",
        compactionPrompt: "SUMMARIZE",
      })),
  })
  cleanups.push(() => daemon.stop())
  const runs: WorkflowSummary[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "wfro", onEvent: (_event: SessionEvent) => {}, onGlobal: (event) => void (event.type === "workflow.changed" && runs.push(event.workflow)) })
  await client.connect()
  cleanups.push(() => client.close())
  const start = async (mode: "ask" | "full", granted?: string) => {
    const created = await client.send({ type: "session.create", directory: project })
    const origin = (created.ok ? created.result?.sessionId : undefined) as SessionId
    if (mode !== "ask") await client.send({ type: "session.permission.set", sessionId: origin, mode })
    if (granted) sessionGrants!.add(origin, "read", "read", path.join(granted, "*"), "external_directory")
    const plan = { name: "research", objective: "read-only research", tasks: [{ kind: "agent", id: "survey", title: "Survey", prompt: "survey the rules", mode: "read" }] }
    const started = await client.send({ type: "workflow.start", directory: project, plan, originSessionId: origin } as never)
    if (!started.ok) throw new Error(JSON.stringify(started))
    return { origin, workflowId: (started.result!.workflow as WorkflowSummary).workflowId }
  }
  const latest = (workflowId: string) => runs.filter((run) => run.workflowId === workflowId).at(-1)
  const taskSession = (workflowId: string) => latest(workflowId)?.tasks[0]?.sessionId as SessionId | undefined
  const requests = (sessionId: SessionId) => daemon.store.readAfter(sessionId, 0, 500).filter((event) => event.type === "server.request")
  return { daemon, project, outside, elsewhere, start, latest, taskSession, requests }
}

describe("a read-only workflow task does not stop for read-only calls", () => {
  test("started from a session in full access, it reads outside the project and repeats a call without any approval", async () => {
    const h = await boot(({ outside }) => [
      callTool("read", { path: path.join(outside, "rules.md") }),
      callTool("read", { path: "notes.md" }), callTool("read", { path: "notes.md" }), callTool("read", { path: "notes.md" }),
      result,
    ])
    const { workflowId } = await h.start("full")
    await until(() => h.latest(workflowId)?.state === "completed" || h.latest(workflowId)?.state === "needs_input" || h.latest(workflowId)?.state === "failed")
    expect(h.latest(workflowId)?.permission).toBe("full")
    expect(h.requests(h.taskSession(workflowId)!)).toEqual([])
    expect(h.latest(workflowId)?.state).toBe("completed")
  })

  test("started from a session that asks, it reads that session's approved directory freely and names any other it needs", async () => {
    const h = await boot(({ outside, elsewhere }) => [
      callTool("read", { path: path.join(outside, "rules.md") }),
      callTool("read", { path: path.join(elsewhere, "other.md") }),
      result,
    ])
    const { workflowId } = await h.start("ask", h.outside)
    await until(() => h.latest(workflowId)?.tasks[0]?.state === "needs_input" || h.latest(workflowId)?.state === "completed")
    const task = h.latest(workflowId)!.tasks[0]!
    expect(task.state).toBe("needs_input")
    expect(h.requests(task.sessionId!)).toHaveLength(1)
    expect(task.asking).toMatchObject({ tool: "read", title: "external directory access" })
    expect(task.asking!.detail).toContain(path.join(h.elsewhere, "*"))
  })
})
