import { afterAll, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { FIRST_FRAME_HOLD_MS } from "../src/ui/app"
import { appHarness, cleanTemps, conversation, ids } from "./session-ui-harness"

afterAll(cleanTemps)

function history() {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let turn = 0; turn < 6; turn++) chat.exchange(`question ${turn}`, `answer number ${turn}`)
  const reply: WindowReply = { ok: true, window: { events, firstSeq: events[0]!.seq, lastSeq: events.at(-1)!.seq, sessionLastSeq: events.at(-1)!.seq, more: false } }
  return { sessionId, reply }
}

test("the first frame of a chat waits for its history: a frame asked for while it loads is not drawn around an empty chat", async () => {
  const { sessionId, reply } = history()
  let deliver: (value: WindowReply) => void = () => {}
  const h = appHarness({ sessionId, width: 100, height: 30, events: { loadWindow: () => new Promise<WindowReply>((resolve) => { deliver = resolve }) } })
  const started = h.app.start()
  await Bun.sleep(5)
  // A redraw asked for meanwhile (an extension, the sidebar's cards, a resize) draws nothing yet.
  h.app.render()
  expect(h.frames).toHaveLength(0)
  deliver(reply)
  await started
  // The first frame drawn already holds the newest answer.
  expect(h.frames.length).toBeGreaterThan(0)
  expect(h.frames[0]!.map((line) => line.map((span) => span.text).join("")).join("\n")).toContain("answer number 5")
})

test("a daemon that does not answer still gets a frame once the hold is over", async () => {
  const { sessionId } = history()
  const h = appHarness({ sessionId, width: 100, height: 30, events: { loadWindow: () => new Promise<WindowReply>(() => {}) } })
  void h.app.start()
  await Bun.sleep(5)
  h.app.render()
  expect(h.frames).toHaveLength(0)
  await Bun.sleep(FIRST_FRAME_HOLD_MS + 50)
  expect(h.frames.length).toBeGreaterThan(0)
})

test("a chat opened with a sub-agent at work draws its Agents strip in the first frame, not a request later", async () => {
  const { sessionId, reply } = history()
  const child = ids("session")
  const now = Date.now()
  const running = { taskId: child, parentId: sessionId, rootId: sessionId, depth: 1, generation: 1, description: "Watch the build", agent: "general", background: true, state: "running", result: "", createdAt: now - 60_000, updatedAt: now }
  let deliver: (value: WindowReply) => void = () => {}
  const h = appHarness({ sessionId, width: 100, height: 30, now: () => now, reply: (command) => command.type === "task.list" ? { ok: true, result: { tasks: [running] } } as never : undefined, events: { loadWindow: () => new Promise<WindowReply>((resolve) => { deliver = resolve }) } })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  const started = h.app.start()
  await Bun.sleep(5)
  // The sub-agents are asked for while the history is on its way, so they come with it.
  expect(h.sentOf("task.list")).toHaveLength(1)
  // The settings drew the home before the chat opened; the chat's first frame is the next one.
  const before = h.frames.length
  deliver(reply)
  await started
  const first = h.frames[before]!.map((line) => line.map((span) => span.text).join("")).join("\n")
  expect(first).toContain("answer number 5")
  expect(first).toMatch(/Agents\s+1 running/)
  expect(first).toContain("Watch the build")
  expect(h.sentOf("task.list")).toHaveLength(1)
})
