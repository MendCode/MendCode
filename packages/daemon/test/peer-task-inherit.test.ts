import { afterEach, expect, test } from "bun:test"
import type { ModelEvent, ModelRequest } from "@mendcode/engine-native"
import type { SessionId } from "@mendcode/protocol"
import { defineTool, loopTool } from "@mendcode/tools"
import { z } from "zod"
import { remoteTurnOptions } from "../src/remote-policy"
import { workflowStartTool } from "../src/workflow-tools"
import { CLAUDE_MODELS } from "../src/claude-models"
import { boot, callTool, openSession, stop, until, type NativeHarness } from "./native-harness"

/**
 * What a peer's turn starts holds the peer's tool limits: `task` children (foreground, background, nested, resumed), the agents and audits
 * of a workflow, and every run of a loop. Scripted model, temp directories, no network.
 */

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const host = (name: string) => defineTool({ name, description: name, permission: "read", args: z.object({}), execute: async () => ({ output: name, truncated: false, title: name, isError: false }) })
const PEER = remoteTurnOptions({ excludeTools: [] })

type Seen = { who: string; tools: string[] }

/** One model for every session: what it does depends on the marker its prompt carries, so concurrent sessions cannot swap steps. */
async function start(extra: { dir?: string; project?: string } = {}) {
  const seen: Seen[] = []
  const outputs: string[] = []
  const brain = (request: ModelRequest): ModelEvent[] => {
    const text = JSON.stringify(request.messages)
    const lastUser = request.messages.map((message) => message.role).lastIndexOf("user")
    const called = request.messages.slice(lastUser).some((message) => message.role === "tool")
    const prompt = JSON.stringify((request.messages[lastUser] as { content?: unknown } | undefined)?.content ?? "")
    const who = ["AGAIN", "PARENT", "CHILD-A", "GRAND", "WF-TASK", "LOOP-RUN"].find((marker) => text.includes(marker)) ?? "other"
    seen.push({ who, tools: request.tools.map((tool) => tool.name) })
    const last = request.messages.at(-1)
    if (last?.role === "tool") outputs.push(String(last.output))
    if (who === "PARENT" && !called && prompt.includes("PARENT")) {
      if (prompt.includes("PARENT-WORKFLOW")) return callTool("workflow_start", { name: "wf", objective: "probe", tasks: [{ kind: "agent", id: "a", title: "A", prompt: "WF-TASK read it", mode: "read", needs: [] }, { kind: "agent", id: "b", title: "B", prompt: "WF-TASK then read the rest", mode: "read", needs: ["a"] }] })
      if (prompt.includes("PARENT-LOOP")) return callTool("loop", { action: "create", name: "probe loop", objective: "LOOP-RUN look around", trigger: "manual", mode: "fixed", maxRuns: 1, runNow: true })
      if (prompt.includes("PARENT-CROSS")) return callTool("task", { description: "x", prompt: "CHILD-A elsewhere", model: "claude-opus" })
      const resume = /RESUME-ID:([A-Za-z0-9_]+)/.exec(prompt)?.[1]
      if (resume) return callTool("task", { description: "again", prompt: "CHILD-A again", task_id: resume })
      if (prompt.includes("PARENT-BG")) return callTool("task", { description: "bg", prompt: "CHILD-A in the background", background: true })
      return callTool("task", { description: "a", prompt: prompt.includes("PARENT NEST") ? "CHILD-A NEST look" : "CHILD-A look" })
    }
    if (who === "CHILD-A" && text.includes("NEST") && !called) return callTool("task", { description: "g", prompt: "GRAND look" })
    return stop(`${who} done`)
  }
  const h = await boot({ ...extra, extraModels: CLAUDE_MODELS.filter((model) => model.id === "claude-opus"), extraTools: [host("webfetch"), host("memory"), host("tell"), workflowStartTool, loopTool], provider: { id: "scripted", model: "script-1", async *stream(request) { yield* brain(request) } } })
  cleanups.push(() => h.cleanup())
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 2 } })
  return { h, seen, outputs }
}

const submit = async (h: NativeHarness, sessionId: SessionId, text: string, turnOptions?: object) => {
  const before = h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length
  const ack = await h.client.send({ type: "user.submit", sessionId, text, attachments: [], ...(turnOptions ? { turnOptions } : {}) })
  if (!ack.ok) throw new Error(`submit refused: ${JSON.stringify(ack)}`)
  await until(() => h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length > before)
}
const HOST = ["webfetch", "memory", "tell"]
const holds = (seen: Seen[], who: string) => seen.filter((entry) => entry.who === who).map((entry) => HOST.filter((name) => entry.tools.includes(name)))

test("a peer's turn offers task, and the sub-agent holds the peer's exclusions; a local turn's holds none", async () => {
  const { h, seen } = await start()
  const peer = await openSession(h)
  await submit(h, peer, "PARENT launch a sub-agent", PEER)
  expect(seen.find((entry) => entry.who === "PARENT")!.tools).toContain("task")
  expect(holds(seen, "PARENT").flat()).toEqual([])
  expect(holds(seen, "CHILD-A")).toEqual([[]])
  const local = await openSession(h)
  await submit(h, local, "PARENT launch a sub-agent")
  expect(holds(seen, "CHILD-A")[1]).toEqual(HOST)
})

test("a nested sub-agent and a background one hold the peer's exclusions too", async () => {
  const { h, seen } = await start()
  const peer = await openSession(h)
  await submit(h, peer, "PARENT NEST launch a nested sub-agent", PEER)
  await until(() => seen.some((entry) => entry.who === "GRAND"))
  expect(holds(seen, "CHILD-A")).toEqual([[], []])
  expect(holds(seen, "GRAND")).toEqual([[]])
  await submit(h, peer, "PARENT-BG launch it in the background", PEER)
  await until(() => seen.filter((entry) => entry.who === "CHILD-A").length >= 3)
  expect(holds(seen, "CHILD-A").at(-1)).toEqual([])
})

test("a child resumed by a turn with other limits has those limits: lifted outside the peer's turn, applied again by a peer's", async () => {
  const { h, seen } = await start()
  const parent = await openSession(h)
  await submit(h, parent, "PARENT launch a sub-agent", PEER)
  const [child] = h.store.tasks.list().filter((task) => task.parentId === parent)
  expect(holds(seen, "CHILD-A")).toEqual([[]])
  // Outside any turn (a client's own run of that child) the peer's limits no longer apply.
  const resumed = await h.client.send({ type: "task.run", sessionId: parent, input: { description: "again", prompt: "CHILD-A again", task_id: child!.taskId } })
  expect(resumed.ok).toBe(true)
  await until(() => holds(seen, "CHILD-A").length === 2)
  expect(holds(seen, "CHILD-A")[1]).toEqual(HOST)
  // A later peer prompt that resumes it holds it again.
  await submit(h, parent, `PARENT-RESUME RESUME-ID:${child!.taskId}`, PEER)
  await until(() => holds(seen, "CHILD-A").length === 3)
  expect(holds(seen, "CHILD-A")[2]).toEqual([])
  // And a child a local prompt made is held by the peer prompt that resumes it.
  const local = await openSession(h)
  await submit(h, local, "PARENT launch a sub-agent")
  const [plain] = h.store.tasks.list().filter((task) => task.parentId === local)
  expect(holds(seen, "CHILD-A")[3]).toEqual(HOST)
  await submit(h, local, `PARENT-RESUME RESUME-ID:${plain!.taskId}`, PEER)
  await until(() => holds(seen, "CHILD-A").length === 5)
  expect(holds(seen, "CHILD-A")[4]).toEqual([])
})

test("a workflow a peer's turn starts holds the peer's exclusions in every agent, the later phases included", async () => {
  const { h, seen } = await start()
  const peer = await openSession(h)
  await submit(h, peer, "PARENT-WORKFLOW run it as a workflow", PEER)
  await until(() => seen.filter((entry) => entry.who === "WF-TASK").length === 2)
  // The second task starts after the first ended, outside the turn that started the workflow.
  expect(holds(seen, "WF-TASK")).toEqual([[], []])
  const agents = h.store.listSessions({ limit: 100, roots: false }).filter((session) => session.title.includes("wf"))
  expect(agents.length).toBeGreaterThanOrEqual(3)
  for (const agent of agents) expect(h.store.meta.get(`session.inherited-limits:${agent.sessionId}#`)).toBe("1")
  const control = await start()
  const local = await openSession(control.h)
  await submit(control.h, local, "PARENT-WORKFLOW run it as a workflow")
  await until(() => control.seen.filter((entry) => entry.who === "WF-TASK").length === 2)
  expect(holds(control.seen, "WF-TASK")).toEqual([["webfetch", "memory"], ["webfetch", "memory"]])
})

test("a loop a peer's turn creates runs with the peer's exclusions", async () => {
  const { h, seen } = await start()
  const peer = await openSession(h)
  await submit(h, peer, "PARENT-LOOP set up a loop", PEER)
  await until(() => seen.some((entry) => entry.who === "LOOP-RUN"), 12_000)
  expect(holds(seen, "LOOP-RUN")[0]).toEqual([])
  const control = await start()
  const local = await openSession(control.h)
  await submit(control.h, local, "PARENT-LOOP set up a loop")
  await until(() => control.seen.some((entry) => entry.who === "LOOP-RUN"), 12_000)
  expect(holds(control.seen, "LOOP-RUN")[0]).toEqual(HOST)
})

test("a sub-agent on another engine is refused when the turn limits tools, because that engine would ignore them", async () => {
  const { h, seen, outputs } = await start()
  await h.client.send({ type: "settings.set", patch: { tier: "full" } })
  const limited = await openSession(h)
  expect((await h.client.send({ type: "session.run.configure", sessionId: limited, excludeTools: ["webfetch"] })).ok).toBe(true)
  await submit(h, limited, "PARENT-CROSS use another engine")
  expect(outputs.join("\n")).toContain("would ignore the limits")
  expect(seen.some((entry) => entry.who === "CHILD-A")).toBe(false)
  expect(h.store.tasks.list().filter((task) => task.parentId === limited)).toEqual([])
  // The same request without limits is not refused for that reason.
  const free = await openSession(h)
  await submit(h, free, "PARENT-CROSS use another engine")
  expect(outputs.at(-1)).not.toContain("would ignore the limits")
})
