import { afterEach, expect, test } from "bun:test"
import type { ModelEvent, ModelRequest } from "@mendcode/engine-native"
import type { SessionId } from "@mendcode/protocol"
import { defineTool } from "@mendcode/tools"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { z } from "zod"
import { tellTool } from "../src/peer-tools"
import { boot, callTool, openSession, stop, until, type NativeHarness } from "./native-harness"

/**
 * What a peer's COMMANDS start holds the peer's tool limits, like what its turns start (docs/remote.md, "What a peer's turn starts"):
 * loops, workflows and sub-agents sent as `loop.*`, `workflow.*` and `task.run` by a full token, against the machine's own client.
 * Scripted model, temp directories, no network.
 */

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const host = (name: string) => defineTool({ name, description: name, permission: "read", args: z.object({}), execute: async () => ({ output: name, truncated: false, title: name, isError: false }) })
const HOST = ["webfetch", "memory", "tell"]
/** A workflow agent is never offered `tell`, with or without limits. */
const WORKFLOW_HOST = ["webfetch", "memory"]
type Seen = { who: string; tools: string[] }

/** One model for every session: the marker its prompt carries decides what it does. */
async function start(extra: { dir?: string; project?: string; realTell?: boolean } = {}) {
  const seen: Seen[] = []
  const attempts = new Map<string, number>()
  const brain = (request: ModelRequest): ModelEvent[] => {
    const text = JSON.stringify(request.messages)
    const lastUser = request.messages.map((message) => message.role).lastIndexOf("user")
    const prompt = JSON.stringify((request.messages[lastUser] as { content?: unknown } | undefined)?.content ?? "")
    const told = /TELL-TO:(ses_[A-Za-z0-9]+)/.exec(prompt)?.[1]
    if (told && !request.messages.slice(lastUser).some((message) => message.role === "tool")) { seen.push({ who: "TELLER", tools: request.tools.map((tool) => tool.name) }); return callTool("tell", { sessionId: told, text: "TOLD please answer" }) }
    const who = prompt.includes("[message from session") ? "TOLD" : ["LOOP-RUN", "WF-FAIL", "WF-TASK", "CHILD-A", "PARENT"].find((marker) => text.includes(marker)) ?? "other"
    seen.push({ who, tools: request.tools.map((tool) => tool.name) })
    if (who === "WF-FAIL") {
      const count = (attempts.get(who) ?? 0) + 1
      attempts.set(who, count)
      if (count <= 2) throw new Error("scripted 400 bad request")
    }
    return stop(`${who} done`)
  }
  const { realTell, ...dirs } = extra
  const h = await boot({ ...dirs, remote: true, extraTools: [host("webfetch"), host("memory"), realTell ? tellTool : host("tell")], provider: { id: "scripted", model: "script-1", async *stream(request) { yield* brain(request) } } })
  cleanups.push(() => h.cleanup())
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 2 } })
  return { h, seen }
}

const holds = (seen: Seen[], who: string) => seen.filter((entry) => entry.who === who).map((entry) => HOST.filter((name) => entry.tools.includes(name)))
const loopOf = (reply: { ok: boolean }) => (resultOf(reply) as { loop: { loopId: string; sessionId: SessionId } }).loop
/** The newest state a `loop.changed` broadcast gave this loop. */
const latestLoopState = (h: NativeHarness, loopId: string) => {
  for (const event of [...h.globals].reverse()) if (event.type === "loop.changed" && event.loop.loopId === loopId) return event.loop.state
  return undefined
}
/** The `result` of an accepted command. */
const resultOf = (reply: { ok: boolean }) => (reply as unknown as { result: Record<string, unknown> }).result
const MONITOR = { mode: "monitor" } as const
const MANUAL = { kind: "manual" } as const

test("a loop a peer creates with loop.create runs with the peer's limits; the machine's own client's does not", async () => {
  const { h, seen } = await start()
  const peer = await h.peer()
  const made = await peer.send({ type: "loop.create", name: "peer loop", directory: h.project, objective: "LOOP-RUN look around", trigger: MANUAL, budget: MONITOR, runNow: true })
  expect(made.ok).toBe(true)
  await until(() => seen.some((entry) => entry.who === "LOOP-RUN"), 12_000)
  expect(holds(seen, "LOOP-RUN")[0]).toEqual([])
  const own = await h.client.send({ type: "loop.create", name: "own loop", directory: h.project, objective: "LOOP-RUN look around", trigger: MANUAL, budget: MONITOR, runNow: true })
  expect(own.ok).toBe(true)
  await until(() => holds(seen, "LOOP-RUN").length === 2, 12_000)
  expect(holds(seen, "LOOP-RUN")[1]).toEqual(HOST)
})

test("a peer firing or running the machine's own loop limits that one run; pausing and resuming limit nothing; a peer's edit limits the loop with a mark until the machine's own edit clears it", async () => {
  const { h, seen } = await start()
  const own = loopOf(await h.client.send({ type: "loop.create", name: "owner loop", directory: h.project, objective: "LOOP-RUN look around", trigger: MANUAL, budget: MONITOR }))
  const finished = () => !["running", "verifying", "needs_input"].includes(latestLoopState(h, own.loopId) ?? "running")
  const run = async (client: { send: typeof h.client.send }, count: number) => {
    expect(await client.send({ type: "loop.control", loopId: own.loopId as never, action: "run" })).toMatchObject({ ok: true })
    await until(() => holds(seen, "LOOP-RUN").length === count, 12_000)
    await until(finished, 12_000)
    return holds(seen, "LOOP-RUN")[count - 1]
  }
  const markOf = async () => ((resultOf(await h.client.send({ type: "loop.list", directory: h.project })) as { loops: Array<{ loopId: string; limitedBy?: string }> }).loops.find((loop) => loop.loopId === own.loopId))?.limitedBy
  const peer = await h.peer()
  expect(await run(h.client, 1)).toEqual(HOST)
  // The peer runs it: that run holds the limits, the loop does not.
  expect(await run(peer, 2)).toEqual([])
  expect(await run(h.client, 3)).toEqual(HOST)
  expect(await markOf()).toBeUndefined()
  // Pause and resume from the peer change no content and limit nothing.
  for (const action of ["pause", "resume"] as const) expect(await peer.send({ type: "loop.control", loopId: own.loopId as never, action })).toMatchObject({ ok: true })
  expect(await markOf()).toBeUndefined()
  expect(await h.client.send({ type: "loop.control", loopId: own.loopId as never, action: "resume" })).toMatchObject({ ok: true })
  // A peer editing the content limits the loop, and says so.
  expect(await peer.send({ type: "loop.update", loopId: own.loopId as never, objective: "LOOP-RUN look around, edited" })).toMatchObject({ ok: true })
  expect(await markOf()).toMatch(/^limited: edited from token-/)
  expect(await run(h.client, 4)).toEqual([])
  // The machine's own edit gives it back, and the mark goes.
  expect(await h.client.send({ type: "loop.update", loopId: own.loopId as never, objective: "LOOP-RUN look around, confirmed" })).toMatchObject({ ok: true })
  expect(await markOf()).toBeUndefined()
  expect(await run(h.client, 5)).toEqual(HOST)
})

test("a workflow a peer starts with workflow.start holds the peer's limits in its agents; the machine's own client's does not", async () => {
  const { h, seen } = await start()
  const plan = { name: "wf", objective: "probe", tasks: [{ kind: "agent", id: "a", title: "A", prompt: "WF-TASK read it", mode: "read", needs: [] }] }
  const peer = await h.peer()
  expect(await peer.send({ type: "workflow.start", directory: h.project, plan } as never)).toMatchObject({ ok: true })
  await until(() => seen.some((entry) => entry.who === "WF-TASK"), 12_000)
  expect(holds(seen, "WF-TASK")[0]).toEqual([])
  expect(await h.client.send({ type: "workflow.start", directory: h.project, plan: { ...plan, name: "wf-own" } } as never)).toMatchObject({ ok: true })
  await until(() => holds(seen, "WF-TASK").length === 2, 12_000)
  expect(holds(seen, "WF-TASK")[1]).toEqual(WORKFLOW_HOST)
})

test("a failed task of the machine's own workflow, retried by a peer, runs again under the peer's limits with a mark; the machine's own retry takes them away", { timeout: 40_000 }, async () => {
  const { h, seen } = await start()
  const plan = { name: "wf-retry", objective: "probe", tasks: [{ kind: "agent", id: "a", title: "A", prompt: "WF-FAIL read it", mode: "read", needs: [] }] }
  const started = await h.client.send({ type: "workflow.start", directory: h.project, plan } as never)
  expect(started.ok).toBe(true)
  const workflowId = (resultOf(started) as { workflow: { workflowId: string } }).workflow.workflowId
  const task = () => h.store.workflows.all().find((run) => run.workflowId === workflowId)?.tasks[0]
  const markOf = async () => (resultOf(await h.client.send({ type: "workflow.list", directory: h.project })) as { workflows: Array<{ workflowId: string; limitedBy?: string }> }).workflows.find((run) => run.workflowId === workflowId)?.limitedBy
  const attempts = (count: number, failed = true) => until(() => holds(seen, "WF-FAIL").length >= count && (!failed || task()?.state === "failed"), 15_000)
  await attempts(1)
  expect(holds(seen, "WF-FAIL")[0]).toEqual(WORKFLOW_HOST)
  const peer = await h.peer()
  // A peer's approve, pause or resume would change no content; none is tried here because a failed run takes only a retry.
  expect(await peer.send({ type: "workflow.control", workflowId: workflowId as never, action: "retry", taskId: "a" })).toMatchObject({ ok: true })
  await attempts(2)
  expect(holds(seen, "WF-FAIL")[1]).toEqual([])
  expect(await markOf()).toMatch(/^limited: retried from token-/)
  expect(await h.client.send({ type: "workflow.control", workflowId: workflowId as never, action: "retry", taskId: "a" })).toMatchObject({ ok: true })
  await attempts(3, false)
  expect(holds(seen, "WF-FAIL")[2]).toEqual(WORKFLOW_HOST)
  expect(await markOf()).toBeUndefined()
})

test("task.run from a peer starts the sub-agent under the peer's limits even in a chat whose own turn has none; the machine's own client's does not", async () => {
  const { h, seen } = await start()
  const parent = await openSession(h)
  const peer = await h.peer()
  expect(await peer.send({ type: "task.run", sessionId: parent, input: { description: "a", prompt: "CHILD-A look" } })).toMatchObject({ ok: true })
  await until(() => seen.some((entry) => entry.who === "CHILD-A"), 12_000)
  expect(holds(seen, "CHILD-A")[0]).toEqual([])
  const [child] = h.store.tasks.list().filter((task) => task.parentId === parent)
  // The machine's own client resumes it: free, as the local user's own prompt.
  expect(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "again", prompt: "CHILD-A again", task_id: child!.taskId } })).toMatchObject({ ok: true })
  await until(() => holds(seen, "CHILD-A").length === 2, 12_000)
  expect(holds(seen, "CHILD-A")[1]).toEqual(HOST)
  // A peer resumes it again: held again.
  expect(await peer.send({ type: "task.run", sessionId: parent, input: { description: "once more", prompt: "CHILD-A once more", task_id: child!.taskId } })).toMatchObject({ ok: true })
  await until(() => holds(seen, "CHILD-A").length === 3, 12_000)
  expect(holds(seen, "CHILD-A")[2]).toEqual([])
})

test("a client clearing a restricted child's limits does not free it; and a fork of a restricted session holds them", async () => {
  const { h, seen } = await start()
  const parent = await openSession(h)
  const peer = await h.peer()
  await peer.send({ type: "task.run", sessionId: parent, input: { description: "a", prompt: "CHILD-A look" } })
  await until(() => seen.some((entry) => entry.who === "CHILD-A"), 12_000)
  const [child] = h.store.tasks.list().filter((task) => task.parentId === parent)
  expect(await h.client.send({ type: "session.run.configure", sessionId: child!.taskId, excludeTools: null } as never)).toMatchObject({ ok: true })
  await h.client.subscribe(child!.taskId, 0)
  await h.client.send({ type: "user.submit", sessionId: child!.taskId, text: "CHILD-A direct prompt", attachments: [] })
  await until(() => holds(seen, "CHILD-A").length === 2, 12_000)
  expect(holds(seen, "CHILD-A")[1]).toEqual([])
  const fork = await h.client.send({ type: "session.fork", sessionId: child!.taskId })
  expect(fork.ok).toBe(true)
  const forked = (resultOf(fork) as { sessionId: SessionId }).sessionId
  await h.client.subscribe(forked, 0)
  await h.client.send({ type: "user.submit", sessionId: forked, text: "CHILD-A in the fork", attachments: [] })
  await until(() => holds(seen, "CHILD-A").length === 3, 12_000)
  expect(holds(seen, "CHILD-A")[2]).toEqual([])
})

test("which tokens may send the commands that start work: read-only, bot and plain sync tokens are refused; a run token only reaches workflow controls", async () => {
  const { h } = await start()
  const read = await h.peer({ readOnly: true })
  const sync = await h.peer({ sync: true })
  const run = await h.peer({ sync: true, run: true })
  const bot = await h.peer({ botRoot: h.project })
  const plan = { name: "wf", objective: "probe", tasks: [{ kind: "agent", id: "a", title: "A", prompt: "WF-TASK read it", mode: "read", needs: [] }] }
  const parent = await openSession(h)
  const own = loopOf(await h.client.send({ type: "loop.create", name: "owner loop", directory: h.project, objective: "o", trigger: MANUAL, budget: MONITOR }))
  const commands = [
    { type: "loop.create", name: "x", directory: h.project, objective: "o", trigger: MANUAL, budget: MONITOR },
    { type: "loop.control", loopId: own.loopId, action: "run" },
    { type: "loop.update", loopId: own.loopId, name: "y" },
    { type: "loop.fire", loopId: own.loopId },
    { type: "workflow.start", directory: h.project, plan },
    { type: "task.run", sessionId: parent, input: { description: "a", prompt: "p" } },
    { type: "compound.start", input: { directory: h.project, profile: "x", prompt: "p", checks: [{ id: "c", command: "true" }], permission: "ask" as const } },
  ]
  for (const [name, client] of [["read-only", read], ["sync", sync], ["sync-run", run], ["bot", bot]] as const) {
    for (const command of commands) {
      const reply = await client.send(command as never)
      expect(reply.ok, `${name} token sent ${command.type}`).toBe(false)
      if (!reply.ok) expect(reply.error.code, `${name} token sent ${command.type}`).toBe("forbidden")
    }
  }
})


test("a full token's compound.start reaches the compound host (it is not refused), and the other tokens are", async () => {
  const { h } = await start()
  const peer = await h.peer()
  expect(await peer.send({ type: "compound.start", input: { directory: h.project, profile: "x", prompt: "p", checks: [{ id: "c", command: "true" }], permission: "ask" as const } })).toMatchObject({ ok: false, error: { code: "invalid_command", message: expect.stringContaining("[COMPOUND]") } })
})

test("a real tell from a chat of the machine's own user into a chat a peer started answers there under the peer's limits; a peer's turn cannot call tell at all", async () => {
  const { h, seen } = await start({ realTell: true })
  const peer = await h.peer()
  const made = await peer.send({ type: "session.create", directory: h.project })
  const target = (resultOf(made) as { sessionId: SessionId }).sessionId
  await peer.subscribe(target, 0)
  expect(await peer.send({ type: "user.submit", sessionId: target, text: "PEER-START hello", attachments: [], turnOptions: { excludeTools: [] } })).toMatchObject({ ok: true })
  await until(() => h.store.turns.list(target).some((turn) => turn.status !== "running"))
  const own = await openSession(h)
  await h.client.send({ type: "user.submit", sessionId: own, text: `TELL-TO:${target} please`, attachments: [] })
  await until(() => seen.some((entry) => entry.who === "TOLD"), 12_000)
  // The told chat answers under the exclusions of the peer's last prompt, including those of the tool the sender used.
  expect(holds(seen, "TOLD")[0]).toEqual([])
  // The sender is the machine's own user's chat: it was offered the real tell, and the peer's chat was not.
  expect(seen.find((entry) => entry.who === "TELLER")!.tools).toContain("tell")
  expect(seen.filter((entry) => entry.who === "TOLD").every((entry) => !entry.tools.includes("tell"))).toBe(true)
})

test("a loop, a workflow and a task a peer started keep their limits across a real daemon restart, whoever continues them", async () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-launch-dir-")))
  const project = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-launch-proj-")))
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }) })
  const first = await start({ dir, project })
  const peer = await first.h.peer()
  const plan = { name: "wf-restart", objective: "probe", tasks: [{ kind: "agent", id: "a", title: "A", prompt: "WF-FAIL read it", mode: "read", needs: [] }] }
  const workflow = await peer.send({ type: "workflow.start", directory: project, plan } as never)
  const workflowId = (resultOf(workflow) as { workflow: { workflowId: string } }).workflow.workflowId
  await until(() => first.h.store.workflows.all().find((run) => run.workflowId === workflowId)?.tasks[0]?.state === "failed", 15_000)
  const loop = loopOf(await peer.send({ type: "loop.create", name: "restart loop", directory: project, objective: "LOOP-RUN look", trigger: MANUAL, budget: MONITOR }))
  const parent = await openSession(first.h)
  await peer.send({ type: "task.run", sessionId: parent, input: { description: "a", prompt: "CHILD-A look" } })
  await until(() => first.seen.some((entry) => entry.who === "CHILD-A"), 12_000)
  const [child] = first.h.store.tasks.list().filter((task) => task.parentId === parent)
  await first.h.cleanup()

  // A second daemon over the same data directory: nothing of the first one is in memory.
  const second = await start({ dir, project })
  expect(await second.h.client.send({ type: "loop.control", loopId: loop.loopId as never, action: "run" })).toMatchObject({ ok: true })
  await until(() => second.seen.some((entry) => entry.who === "LOOP-RUN"), 12_000)
  expect(holds(second.seen, "LOOP-RUN")[0]).toEqual([])
  expect(await second.h.client.send({ type: "workflow.control", workflowId: workflowId as never, action: "retry", taskId: "a" })).toMatchObject({ ok: true })
  await until(() => second.seen.some((entry) => entry.who === "WF-FAIL"), 15_000)
  expect(holds(second.seen, "WF-FAIL")[0]).toEqual([])
  // The task's own chat, prompted by the machine's own client, still holds what it was started with.
  await second.h.client.subscribe(child!.taskId, 0)
  await second.h.client.send({ type: "user.submit", sessionId: child!.taskId, text: "CHILD-A direct prompt", attachments: [] })
  await until(() => second.seen.some((entry) => entry.who === "CHILD-A"), 12_000)
  expect(holds(second.seen, "CHILD-A")[0]).toEqual([])
}, 40_000)
