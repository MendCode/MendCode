import { expect, test } from "bun:test"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { createAskedRequests } from "../src/asked-requests"

const chatId = "ses_one" as SessionId
function setup() {
  const live = new Map<string, { turnId?: string; queue: string[] }>()
  const asked = createAskedRequests({ chat: (id) => live.get(id) })
  const send = (event: Record<string, unknown>) => asked.observe({ sessionId: chatId, at: 0, ...event } as unknown as SessionEvent)
  return { live, asked, send }
}

test("messages sent and taken back while a turn runs leave only the last few, and never what runs or waits", () => {
  const { live, asked, send } = setup()
  asked.add(chatId, "first", { queueId: "q-first", request: "the task" })
  send({ type: "turn.started", turnId: "t1", queueId: "q-first" })
  live.set(chatId, { turnId: "t1", queue: ["q-waits"] })
  asked.add(chatId, "waits", { queueId: "q-waits", request: "what waits" })
  for (let n = 0; n < 500; n++) asked.add(chatId, `m${n}`, { queueId: `q${n}`, request: "x" })
  expect(asked.size(chatId)).toBeLessThanOrEqual(11)
  expect([asked.of(chatId, "first"), asked.of(chatId, "waits")]).toEqual(["the task", "what waits"])
})

test("a turn's end lets go of its request, not of the one the next turn opened with before its start was told", () => {
  const { live, asked, send } = setup()
  asked.add(chatId, "one", { queueId: "q1", request: "one" })
  send({ type: "turn.started", turnId: "t1", queueId: "q1" })
  asked.add(chatId, "two", { queueId: "q2", request: "two" })
  live.set(chatId, { turnId: "t2", queue: [] })
  send({ type: "turn.completed", turnId: "t1" })
  expect([asked.of(chatId, "one"), asked.of(chatId, "two")]).toEqual([undefined, "two"])
  send({ type: "turn.started", turnId: "t2", queueId: "q2" })
  live.set(chatId, { queue: [] })
  send({ type: "turn.cancelled", turnId: "t2" })
  expect(asked.size(chatId)).toBe(0)
})

test("a waiting message that is rewritten asks what it says now", () => {
  const { asked, send } = setup()
  asked.add(chatId, "one", { queueId: "q1", request: "old words" })
  send({ type: "queue.edited", queueId: "q1", text: "new words" })
  expect(asked.of(chatId, "one")).toBe("new words")
})

test("chats at rest are let go when many are kept; the ones at work stay", () => {
  const { live, asked } = setup()
  live.set(chatId, { turnId: "t1", queue: [] })
  asked.add(chatId, "one", { queueId: "q1", request: "at work" })
  for (let n = 0; n < 100; n++) asked.add(`ses_${n}` as SessionId, "m", { queueId: "q", request: "x" })
  expect(asked.of(chatId, "one")).toBe("at work")
  expect(asked.size("ses_0" as SessionId)).toBe(0)
})
