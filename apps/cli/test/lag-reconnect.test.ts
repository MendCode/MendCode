import { afterAll, expect, test } from "bun:test"
import { appHarness, cleanTemps, conversation, ids } from "./session-ui-harness"
import { createTranscript } from "../src/view/transcript"
import { createSubagents } from "../src/ui/app/subagents"

afterAll(cleanTemps)

test("a burst on the tasks page asks once per surface plus one trailing refresh", async () => {
  const h = appHarness({ reply: command => command.type === "task.list" ? { ok: true, result: { tasks: [] } } : undefined })
  h.app.applySettings({ onboarded: true })
  await h.type("/tasks\r")
  expect(h.app.page).toBe("tasks")
  const before = h.sentOf("task.list").length
  for (let i = 1; i <= 64; i++) h.app.onGlobal({ type: "task.changed", sessionId: ids("session"), parentId: h.sessionId, at: Date.now(), gseq: i })
  await Bun.sleep(140)
  expect(h.sentOf("task.list").length - before).toBe(4)
})

test("reconnection requests children even when the old connection never replied", async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const h = appHarness({ reply: (command) => {
    if (command.type !== "task.list") return undefined
    const reply = { ok: true as const, result: { tasks: [] } }
    return ++calls === 1 ? pending.then(() => reply) : reply
  } })
  h.app.onGlobal({ type: "task.changed", sessionId: ids("session"), parentId: h.sessionId, at: Date.now(), gseq: 1 })
  const before = h.sentOf("task.list").length
  expect(before).toBe(1)
  h.app.onConnection("reconnecting")
  h.app.onConnection("connected")
  await Bun.sleep(5)
  expect(h.sentOf("task.list").length).toBe(before + 1)
  release()
  await Bun.sleep(5)
  expect(h.sentOf("task.list").length).toBe(before + 1)
})

test("a late task page cannot replace a fresher result", async () => {
  const state = { sessionId: "p", childTasks: [] }
  const replies: ((reply: unknown) => void)[] = []
  const app = createSubagents({ state, requestFrame() {}, input: { send: () => new Promise(resolve => replies.push(resolve)) } } as never, {} as never)
  const old = app.loadTasks(), fresh = app.loadTasks()
  replies[1]!({ ok: true, result: { tasks: [{ taskId: "fresh" }] } })
  await fresh
  replies[0]!({ ok: true, result: { tasks: [] } })
  await old
  expect(state.childTasks).toEqual([{ taskId: "fresh" }])
})

test("a streaming answer reuses the same rows during a slow frame, but a delta invalidates them", () => {
  let clock = 0
  const t = createTranscript({ now: () => ++clock })
  const chat = conversation(ids("session"), event => t.apply(event))
  const turnId = ids("turn"), itemId = ids("item")
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.emit({ type: "item.started", itemId, turnId, kind: "agent_message" })
  chat.emit({ type: "item.delta", itemId, text: "unique answer" })
  const row = () => t.viewport(80, 10).find(line => line.text.includes("unique answer"))
  const first = row()
  expect(first).toBeDefined()
  expect(row()).toBe(first!)
  chat.emit({ type: "item.delta", itemId, text: " updated" })
  expect(row()?.text).toContain("updated")
})
