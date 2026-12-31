import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { join } from "node:path"
import { createClient } from "@mendcode/client"
import { CHATGPT_PLAN_ROUTE, createResponsesProvider } from "@mendcode/engine-native"
import { createIdFactory, type SessionId, type TaskRecord, type TurnId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { answer, boot, callTool, hang, openSession, say, stop, until, type NativeHarness } from "./native-harness"

const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0).reverse()) await h.cleanup() })
const start = async (options: Parameters<typeof boot>[0] = {}) => { const h = await boot(options); all.push(h); return h }
const taskOf = (reply: { ok: boolean; result?: Record<string, unknown> }): TaskRecord => { expect(reply.ok).toBe(true); return reply.result?.task as TaskRecord }
const list = (h: NativeHarness, parent: SessionId) => h.store.tasks.list().filter((task) => task.parentId === parent)

test("accumulated spawn cap survives completed children and still permits task resumption", async () => {
  const h = await start({ steps: [stop("first"), stop("resume")] })
  const parent = await openSession(h)
  const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "One", prompt: "go" } }))
  h.store.meta.set(`orchestration.spawns:${parent}`, "256")
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "New", prompt: "go" } })).ok).toBe(false)
  expect(taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Resume", prompt: "go", task_id: child.taskId } })).generation).toBe(2)
})

test("a person's message starts the spawn and receipt budgets again; a program's does not", async () => {
  const h = await start({ steps: ["program", "person", "child", "program", "person", "child"].map((text) => stop(text)) })
  const parent = await openSession(h)
  const run = (id: string) => h.client.send({ type: "task.run", sessionId: parent, input: { description: id, prompt: "go", clientRequestId: id } })
  // A person's terminal shows dialogs; the harness's own client is a program.
  const person = createClient({ socketPath: h.daemon.socketPath, name: "mendcode", capabilities: ["extension-dialogs"] })
  await person.connect()
  const keys = [`orchestration.spawns:${parent}`, `orchestration.task-request-count:${parent}`]
  for (const key of keys) {
    h.store.meta.set(key, `256 ${h.store.sessionSummary(parent)!.lastHumanAt ?? 0}`)
    expect((await run(`${key} spent`)).ok).toBe(false)
    await say(h, parent, "go on")
    expect((await run(`${key} still spent`)).ok).toBe(false)
    await say({ ...h, client: person }, parent, "go on")
    const wrote = h.store.sessionSummary(parent)!.lastHumanAt!
    taskOf(await run(`${key} again`))
    for (const each of keys) expect(h.store.meta.get(each)).toBe(`1 ${wrote}`)
    h.store.meta.set(key, `256 ${wrote}`)
    expect((await run(`${key} spent again`)).ok).toBe(false)
    h.store.meta.set(key, "0")
  }
  person.close()
})

test("a count an older build left stands until a person writes after the update, over restarts too", async () => {
  const mark = "orchestration.budgets-since"
  const writeIn = async (h: NativeHarness, text: string) => {
    const person = createClient({ socketPath: h.daemon.socketPath, name: "mendcode", capabilities: ["extension-dialogs"] })
    await person.connect()
    await say({ ...h, client: person }, parent, text)
    person.close()
  }
  const close = async (h: NativeHarness) => { await h.daemon.stop(); h.client.close(); await Bun.sleep(2) }
  const old = await start({ steps: [stop("before")] })
  const parent = await openSession(old)
  const run = (h: NativeHarness, id: string) => h.client.send({ type: "task.run", sessionId: parent, input: { description: id, prompt: "go", clientRequestId: id } })
  const spawns = `orchestration.spawns:${parent}`, receipts = `orchestration.task-request-count:${parent}`
  // Each limit on its own, by its reason: with both spent, one would hide that the other lets the call through.
  const refusesBoth = async (h: NativeHarness) => {
    for (const key of [spawns, receipts]) expect(h.store.meta.get(key)).toBe("256")
    for (const [key, reason] of [[spawns, "accumulated-spawn limit"], [receipts, "Task receipt limit"]] as const) {
      const other = key === spawns ? receipts : spawns
      h.store.meta.set(other, "0")
      expect(JSON.stringify(await run(h, reason))).toContain(`${reason} reached`)
      h.store.meta.set(other, "256")
    }
  }
  await writeIn(old, "before the update")
  await close(old)
  // What an older build leaves: a count with no time, and no mark.
  const left = openStore({ dir: old.dir })
  left.meta.set(spawns, "256"); left.meta.set(receipts, "256"); left.meta.delete(mark)
  left.close()

  const updated = await start({ dir: old.dir, project: old.project })
  const marked = updated.store.meta.get(mark)
  expect(Number(marked)).toBeGreaterThan(updated.store.sessionSummary(parent)!.lastHumanAt!)
  await refusesBoth(updated)
  await close(updated)

  const again = await start({ dir: old.dir, project: old.project, steps: [stop("after"), stop("child")] })
  expect(again.store.meta.get(mark)).toBe(marked)
  await refusesBoth(again)
  await writeIn(again, "after the update")
  taskOf(await run(again, "again"))
  const wrote = again.store.sessionSummary(parent)!.lastHumanAt!
  for (const key of [spawns, receipts]) expect(again.store.meta.get(key)).toBe(`1 ${wrote}`)
})

test("task request retries return the original child and reject changed prompts", async () => {
  const h = await start({ steps: [stop("one response")] })
  const parent = await openSession(h)
  const input = { description: "One", prompt: "go", clientRequestId: "lost-ack" }
  const first = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input }))
  const replay = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input }))
  expect(replay.taskId).toBe(first.taskId)
  expect(list(h, parent)).toHaveLength(1)
  expect(h.requests).toHaveLength(1)
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { ...input, prompt: "changed" } })).ok).toBe(false)
})

test("a receipt that fails to save leaves no queued child and keeps no place", async () => {
  const h = await start({ steps: [stop("done")] })
  const parent = await openSession(h)
  h.store.settings.set({ ...h.store.settings.get(), subagentMaxChildren: 1 })
  const db = new Database(join(h.dir, "mendd.db"))
  db.run("CREATE TRIGGER block_receipt BEFORE INSERT ON meta WHEN NEW.key LIKE 'orchestration.task-request:%' BEGIN SELECT RAISE(ABORT, 'blocked receipt'); END")
  const input = { description: "One", prompt: "go", clientRequestId: "blocked" }
  expect((await h.client.send({ type: "task.run", sessionId: parent, input })).ok).toBe(false)
  expect(list(h, parent)).toHaveLength(0)
  db.run("DROP TRIGGER block_receipt")
  db.close()
  taskOf(await h.client.send({ type: "task.run", sessionId: parent, input }))
  expect(list(h, parent)).toHaveLength(1)
})

test("plan requests from chat, children with and without a preference, and workflow follow live settings", async () => {
  const bodies: unknown[] = [], surveys: unknown[] = []
  let settings = () => ({})
  const provider = createResponsesProvider({ ...CHATGPT_PLAN_ROUTE, id: "chatgpt", model: "gpt-6-sol", headers: async () => ({}), fastSettings: () => settings(),
    fetch: async (_, init) => {
      const body = JSON.parse(String(init.body))
      bodies.push(body.service_tier)
      if (JSON.stringify(body.input).includes("survey-plan-fast")) surveys.push(body.service_tier)
      const delta = "ok\n```TASK_RESULT\nstatus: done\nsummary: done\n```"
      return new Response([{ type: "response.output_text.delta", delta }, { type: "response.completed", response: {} }].map(e => `data: ${JSON.stringify(e)}\n\n`).join(""))
    } })
  const h = await start({ provider })
  settings = () => h.store.settings.get()
  // Let children inherit a GPT model rather than the harness default (script-1).
  h.store.settings.set({ models: { main: { model: "gpt-6-sol" } } })
  const parent = await openSession(h)
  await say(h, parent, "standard")
  h.store.settings.set({ tier: "full", fastGpt: true })
  await say(h, parent, "fast")
  const child = () => h.client.send({ type: "task.run", sessionId: parent, input: { description: "Child", prompt: "check" } })
  expect(taskOf(await child()).state).toBe("completed")
  h.store.settings.set({ models: { main: { model: "gpt-6-sol" }, subagent: { model: "gpt-6-sol", fast: false } } })
  expect(taskOf(await child()).state).toBe("completed")
  expect(bodies).toEqual([undefined, "priority", "priority", "priority"])
  const plan = { name: "research", objective: "check", tasks: [{ kind: "agent", id: "survey", title: "Survey", prompt: "survey-plan-fast", mode: "read" }] }
  expect((await h.client.send({ type: "workflow.start", directory: h.project, plan, originSessionId: parent } as never)).ok).toBe(true)
  await until(() => h.globals.some(e => e.type === "workflow.changed" && e.workflow.state === "completed"))
  expect(surveys).toContain("priority")
  expect(bodies.slice(4).every(t => t === "priority")).toBe(true)
  h.store.settings.set({ fastGpt: false, models: { subagent: { model: "gpt-6-sol", fast: true } } })
  expect(taskOf(await child()).state).toBe("completed")
  expect(bodies.at(-1)).toBe("priority")
})

test("native task tool forwards an explicit configured engine/model to the child registry in full tier", async () => {
  const h = await start({ steps: [callTool("task", { description: "Check", prompt: "check", engine: "native", model: "gpt-6-sol" }), stop("child done"), stop("parent done")] })
  const parent = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { tier: "full", fastGpt: true } })
  await say(h, parent, "delegate")
  const child = list(h, parent)[0]!
  expect(child.state).toBe("completed")
  expect(h.store.sessionModel(child.taskId)?.model).toBe("gpt-6-sol")
  expect(h.requests[1]!.model).toBe("gpt-6-sol")
  const mode = "model: gpt-6-sol · rápido pedido, sin confirmar"
  expect(JSON.stringify(h.requests[2]!.messages)).toContain(mode)
  const status = await h.client.send({ type: "task.status", sessionId: parent, taskId: child.taskId })
  expect(status.ok && status.result?.text).toContain(mode)
})

test("the task tool's effort starts the child with that effort; a differing variant or an unknown effort is refused naming the valid ones", async () => {
  const h = await start({ steps: [callTool("task", { description: "Check", prompt: "check", model: "gpt-6-sol", effort: "high" }), stop("child done"), callTool("task", { description: "Clash", prompt: "check", model: "gpt-6-sol", effort: "high", variant: "low" }), callTool("task", { description: "Bad", prompt: "check", model: "gpt-6-sol", effort: "nope" }), stop("parent done")] })
  const parent = await openSession(h)
  await say(h, parent, "delegate")
  const [child] = list(h, parent)
  expect(h.store.sessionModel(child!.taskId)).toMatchObject({ model: "gpt-6-sol", variant: "high" })
  expect(list(h, parent)).toHaveLength(1)
  const outputs = JSON.stringify(h.requests.at(-1)!.messages)
  expect(outputs).toContain("effort high and variant low differ")
  expect(outputs).toContain("unknown variant nope for gpt-6-sol; use ")
})

test("a model that writes Claude Code's subagent_type general-purpose gets the general sub-agent, not an unknown-agent error", async () => {
  const h = await start({ steps: [callTool("task", { description: "Check", prompt: "check", subagent_type: "general-purpose" }), stop("child done"), stop("parent done")] })
  const parent = await openSession(h)
  await say(h, parent, "delegate")
  const child = list(h, parent)[0]!
  expect(child).toMatchObject({ state: "completed", agent: "general" })
})

test("task owns a child transcript and resumes its saved conversation by task_id", async () => {
  const h = await start({ steps: [stop("first result"), stop("second result")] })
  const parent = await openSession(h)
  const first = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Research", prompt: "Find the entry point", agent: "explore" } }))
  expect(first).toMatchObject({ parentId: parent, depth: 1, generation: 1, state: "completed", result: "first result", agent: "explore" })
  expect(h.store.engineMessages.load(parent, "native")).toEqual([])
  expect(h.requests[0]!.tools.some((tool) => tool.name === "write")).toBe(false)
  const second = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Continue", prompt: "Explain its caller", task_id: first.taskId } }))
  expect(second).toMatchObject({ taskId: first.taskId, agent: "explore", generation: 2, state: "completed", result: "second result" })
  expect(h.requests[1]!.messages.some((message) => message.role === "assistant" && message.content === "first result")).toBe(true)
  const events = h.store.readAfter(first.taskId, 0, 100)
  expect(events.filter((event) => event.type === "turn.completed")).toHaveLength(2)
  expect((await h.client.tasks(parent)).ok).toBe(true)
})

test("task model and variant overrides persist; bad variants and cross-parent resume are refused", async () => {
  const h = await start({ steps: [stop("done")] })
  const parent = await openSession(h)
  const other = await openSession(h)
  const task = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "check", model: "gpt-6-sol#high" } }))
  expect(h.store.sessionModel(task.taskId)).toMatchObject({ model: "gpt-6-sol", variant: "high" })
  expect(h.requests[0]!.model).toBe("gpt-6-sol")
  for (const input of [
    { description: "bad", prompt: "bad", model: "gpt-6-sol", variant: "nope" },
    { description: "bad", prompt: "bad", model: "gpt-6-sol#high", variant: "low" },
    { description: "bad", prompt: "bad", task_id: task.taskId },
  ]) expect((await h.client.send({ type: "task.run", sessionId: input.task_id ? other : parent, input })).ok).toBe(false)
  expect(h.requests).toHaveLength(1)
})

test("a task model written loosely resolves to its one catalog id; an unknown one names the ids it probably meant", async () => {
  const h = await start({ steps: [stop("done")] })
  const parent = await openSession(h)
  const task = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "check", model: "GPT-6-SOL" } }))
  expect(h.store.sessionModel(task.taskId)?.model).toBe("gpt-6-sol")
  const unknown = await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "check", model: "sol-6.1" } })
  expect(JSON.stringify(unknown)).toContain("unknown model sol-6.1; use an exact id such as gpt-6-sol")
  const nothingNear = await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "check", model: "zzz" } })
  expect(JSON.stringify(nothingNear)).toContain("unknown model zzz; `mendcode models` lists the ids")
})

test("background returns before completion; status waits once and cancellation ends the exact child", async () => {
  const h = await start({ steps: [hang] })
  const parent = await openSession(h)
  const task = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Working", prompt: "Wait", background: true } }))
  await until(() => h.requests.length === 1)
  const waited = await h.client.send({ type: "task.status", sessionId: parent, taskId: task.taskId, action: "wait", timeoutMs: 1 })
  expect(waited.ok && waited.result?.text).toContain("wait_timed_out: true")
  expect((await h.client.send({ type: "task.status", sessionId: createIdFactory()("session"), taskId: task.taskId })).ok).toBe(false)
  await h.client.send({ type: "task.status", sessionId: parent, taskId: task.taskId, action: "cancel" })
  await until(() => list(h, parent)[0]!.state === "cancelled")
  expect(h.store.turns.list(task.taskId)[0]!.status).toBe("cancelled")
})

test("configured admission caps are active-only and nested tasks preserve the root", async () => {
  const h = await start({ steps: [hang, stop("nested"), stop("replacement")] })
  const parent = await openSession(h)
  // Owner wake off: the cancelled background child must not start a parent turn that takes the replacement's scripted step.
  await h.client.send({ type: "settings.set", patch: { subagentMaxChildren: 1, subagentMaxDescendants: 2, subagentOwnerWake: false } })
  const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "One", prompt: "Wait", background: true } }))
  await until(() => h.requests.length === 1)
  // At depth 1 the child is offered no `task` of its own.
  expect(h.requests[0]!.tools.some((tool) => tool.name === "task")).toBe(false)
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Two", prompt: "Go", background: true } })).ok).toBe(false)
  expect((await h.client.send({ type: "task.run", sessionId: child.taskId, input: { description: "Nested", prompt: "Go" } })).ok).toBe(false)
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 2 } })
  const nested = taskOf(await h.client.send({ type: "task.run", sessionId: child.taskId, input: { description: "Nested", prompt: "Go" } }))
  expect(nested).toMatchObject({ depth: 2, rootId: parent, parentId: child.taskId })
  await h.client.send({ type: "task.status", sessionId: parent, taskId: child.taskId, action: "cancel" })
  await until(() => list(h, parent)[0]!.state === "cancelled")
  const replacement = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Replacement", prompt: "Go" } }))
  expect(replacement.state).toBe("completed")
})

test("restart retains a stopped child and task_id continues the same persisted context", async () => {
  const h = await start({ steps: [stop("before restart")] })
  const parent = await openSession(h)
  const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Work", prompt: "Start" } }))
  await h.daemon.stop()
  h.client.close()
  const next = await start({ dir: h.dir, project: h.project, steps: [stop("after restart")] })
  const resumed = taskOf(await next.client.send({ type: "task.run", sessionId: parent, input: { description: "Resume", prompt: "Continue", task_id: child.taskId } }))
  expect(resumed).toMatchObject({ taskId: child.taskId, generation: 2, state: "completed" })
  expect(next.requests[0]!.messages.some((message) => message.role === "assistant" && message.content === "before restart")).toBe(true)
})

test("task and task_status model tools use the daemon child registry", async () => {
  const h = await start({ steps: [callTool("task", { description: "Find", prompt: "Find files", subagent_type: "explore" }), stop("found"), callTool("task_status", { action: "list" }), stop("parent done")] })
  const parent = await openSession(h)
  await say(h, parent, "Research")
  const task = list(h, parent)[0]!
  expect(task.state).toBe("completed")
  expect(h.requests[2]!.messages.at(-1)).toMatchObject({ role: "tool", name: "task", output: expect.stringContaining(task.taskId) })
  expect(h.requests[3]!.messages.at(-1)).toMatchObject({ role: "tool", name: "task_status", output: expect.stringContaining(task.taskId) })
  expect(h.store.engineMessages.load(task.taskId, "native")).not.toEqual([])
})

test("detachment is persisted without cancelling its running turn", async () => {
  const h = await start({ steps: [hang] })
  const parent = await openSession(h)
  await h.client.send({ type: "user.submit", sessionId: parent, text: "work", attachments: [] })
  await until(() => h.requests.length === 1)
  expect((await h.client.send({ type: "session.detach", sessionId: parent })).ok).toBe(true)
  expect(h.store.detached.has(parent)).toBe(true)
  expect(h.store.sessionsWithActiveTurn().some((session) => session.sessionId === parent)).toBe(true)
})

test("zero depth disables delegation; a descendant cap covers the entire active tree", async () => {
  const h = await start({ steps: [hang] })
  const parent = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 0 } })
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Disabled", prompt: "Go" } })).ok).toBe(false)
  await h.client.send({ type: "settings.set", patch: { subagentDepth: 3, subagentMaxChildren: 4, subagentMaxDescendants: 1 } })
  const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Root child", prompt: "Wait", background: true } }))
  await until(() => h.requests.length === 1)
  const nested = await h.client.send({ type: "task.run", sessionId: child.taskId, input: { description: "Nested", prompt: "Go", background: true } })
  expect(nested.ok).toBe(false)
  if (!nested.ok) expect(nested.error.message).toContain("descendant limit")
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Active resume", prompt: "Go", task_id: child.taskId } })).ok).toBe(false)
  expect(h.requests).toHaveLength(1)
})

test("cancelling a foreground parent task also cancels its running child", async () => {
  const h = await start({ steps: [callTool("task", { description: "Foreground", prompt: "Wait" }), hang] })
  const parent = await openSession(h)
  await h.client.send({ type: "user.submit", sessionId: parent, text: "Delegate", attachments: [] })
  await until(() => h.requests.length === 2)
  const child = list(h, parent)[0]!
  const turnId = h.store.turns.list(parent)[0]!.turnId as TurnId
  await h.client.send({ type: "turn.cancel", sessionId: parent, turnId })
  await until(() => list(h, parent)[0]?.state === "cancelled")
  expect(h.store.turns.list(child.taskId)[0]?.status).toBe("cancelled")
})

test("a cancel that spares the agents stops the parent's turn and leaves its foreground child running in the background", async () => {
  const h = await start({ steps: [callTool("task", { description: "Foreground", prompt: "Wait" }), hang] })
  const parent = await openSession(h)
  await h.client.send({ type: "user.submit", sessionId: parent, text: "Delegate", attachments: [] })
  await until(() => h.requests.length === 2)
  const turnId = h.store.turns.list(parent)[0]!.turnId as TurnId
  expect((await h.client.send({ type: "turn.cancel", sessionId: parent, turnId, spareAgents: true })).ok).toBe(true)
  await until(() => h.store.turns.list(parent)[0]?.status === "cancelled")
  await until(() => list(h, parent)[0]?.background === true)
  const child = list(h, parent)[0]!
  expect(child.state).toBe("running")
  expect(h.store.turns.list(child.taskId)[0]?.status).not.toBe("cancelled")
})

test("a child detached from /tasks survives its parent's plain cancel", async () => {
  const h = await start({ steps: [callTool("task", { description: "Foreground", prompt: "Wait" }), hang] })
  const parent = await openSession(h)
  await h.client.send({ type: "user.submit", sessionId: parent, text: "Delegate", attachments: [] })
  await until(() => h.requests.length === 2)
  const child = list(h, parent)[0]!
  expect((await h.client.send({ type: "task.status", sessionId: parent, taskId: child.taskId, action: "detach" })).ok).toBe(true)
  const turnId = h.store.turns.list(parent)[0]!.turnId as TurnId
  await h.client.send({ type: "turn.cancel", sessionId: parent, turnId })
  await until(() => h.store.turns.list(parent)[0]?.status === "cancelled")
  await Bun.sleep(50)
  expect(list(h, parent)[0]?.state).toBe("running")
})

test("a child's record keeps what it spent and the files it wrote, summed over its generations", async () => {
  const h = await start({ steps: [callTool("write", { path: "notes.txt", content: "a\n" }), answer("wrote it", { input: 1200, output: 80 }), answer("again", { input: 300, output: 20 })] })
  const parent = await openSession(h)
  const first = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Write", prompt: "Write notes.txt" } }))
  expect(first.stats).toEqual({ input: 1200, output: 80, calls: 1, files: ["notes.txt"] })
  const second = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Again", prompt: "Once more", task_id: first.taskId } }))
  expect(second.stats).toEqual({ input: 1500, output: 100, calls: 1, files: ["notes.txt"] })
})

test("a child resumed with task_id and another model goes on with its own history on that model, and keeps it after", async () => {
  const h = await start({ steps: [stop("first answer"), stop("second answer"), stop("third answer")] })
  const parent = await openSession(h)
  const task = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "first prompt", model: "gpt-6-sol" } }))
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "second prompt", task_id: task.taskId, model: "gpt-6-luna" } })).ok).toBe(true)
  expect(h.requests.map((request) => request.model)).toEqual(["gpt-6-sol", "gpt-6-luna"])
  expect(JSON.stringify(h.requests[1])).toContain("first prompt")
  expect(JSON.stringify(h.requests[1])).toContain("first answer")
  expect((await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Check", prompt: "third prompt", task_id: task.taskId } })).ok).toBe(true)
  expect(h.requests[2]!.model).toBe("gpt-6-luna")
  expect(h.store.sessionModel(task.taskId)).toMatchObject({ model: "gpt-6-luna" })
})

test("a streamed answer reads the task table no more than a one-word answer: no whole-table read per event", async () => {
  // Every event of every session is shown to the task registry. With one read of all the tasks the data directory ever held per
  // event, twenty children streaming at once kept the daemon from answering a terminal that opened their parent.
  const reads = async (deltas: number) => {
    const words = Array.from({ length: deltas }, (_, index) => ({ type: "text" as const, delta: `word${index} ` }))
    const h = await start({ steps: [[...words, { type: "finish", reason: "stop" }], [...words, { type: "finish", reason: "stop" }]] })
    const parent = await openSession(h)
    let count = 0
    const whole = h.store.tasks.list
    h.store.tasks.list = () => { count++; return whole() }
    const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Stream", prompt: "go" } }))
    expect(child.state).toBe("completed")
    // A session that is no one's child streams too, and is not looked up in the whole table either.
    await say(h, parent, "and you")
    return count
  }
  // The whole table is not read per delta: 300 deltas cost about what one does (a slow machine may add a read or two).
  expect(await reads(300)).toBeLessThanOrEqual(await reads(1) + 2)
})

test("a background sub-agent blocked on an approval is announced to its parent", async () => {
  const h = await start({ shell: true, steps: [callTool("shell", { command: "echo from-child" }), hang, stop("noted")] })
  const parent = await openSession(h, "ask")
  const child = taskOf(await h.client.send({ type: "task.run", sessionId: parent, input: { description: "Asks", prompt: "go", background: true } }))
  await until(() => h.store.tasks.get(child.taskId)?.state === "needs_input")
  await until(() => JSON.stringify(h.requests).includes("blocked waiting for the user's approval"))
  const told = h.requests.map((request) => JSON.stringify(request.messages)).find((text) => text.includes("blocked waiting for the user's approval"))!
  expect(told).toContain(child.taskId)
  expect(told).toContain("rejected after 10 minutes")
}, 15_000)
