import { afterAll, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { createTranscript } from "../src/view/transcript"
import { appHarness, cleanTemps, conversation, ids } from "./session-ui-harness"

afterAll(cleanTemps)

function slice(events: SessionEvent[], from: number, to: number, more: boolean): WindowReply {
  const part = events.slice(from, to)
  return { ok: true, window: { events: part, firstSeq: part[0]?.seq ?? 0, lastSeq: part.at(-1)?.seq ?? 0, sessionLastSeq: events.at(-1)?.seq ?? 0, more } }
}

test("a chat opened on a window that begins inside the last turn still closes it with how long it took", async () => {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  conversation(sessionId, (event) => events.push(event)).exchange("go", Array.from({ length: 60 }, (_, n) => `line ${n}`).join("\n\n"))
  // The newest events only: the turn's `turn.started` and its first message are before the window.
  const cut = 3
  const h = appHarness({
    sessionId,
    width: 100,
    height: 24,
    events: {
      loadWindow: async () => slice(events, cut, events.length, true),
      loadBefore: async (_id, seq) => {
        const to = events.findIndex((event) => event.seq === seq)
        return slice(events, Math.max(0, to - 200), to, to - 200 > 0)
      },
    },
  })
  await h.app.start()
  expect(h.text().join("\n")).toMatch(/took \d+s · ended \d{1,2}:\d{2} [AP]M/)
})

/** One long turn: a prompt, many tool calls with their usage, then the answer, as a sub-agent's session is. */
function longTurn(sessionId: ReturnType<typeof ids>) {
  const events: SessionEvent[] = []
  const chat = conversation(sessionId as never, (event) => events.push(event))
  const turnId = ids("turn")
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  const prompt = ids("item")
  chat.emit({ type: "item.started", turnId, itemId: prompt, kind: "user_message" })
  chat.emit({ type: "item.completed", itemId: prompt, status: "ok", text: "inspect every route" })
  for (let n = 0; n < 40; n++) {
    const itemId = ids("item")
    chat.emit({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "shell" } })
    chat.emit({ type: "item.completed", itemId, status: "ok", text: `output ${n}` })
    chat.emit({ type: "usage.recorded", turnId, provider: "p", model: "m", input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
  }
  const answer = ids("item")
  chat.emit({ type: "item.started", turnId, itemId: answer, kind: "agent_message" })
  chat.emit({ type: "item.completed", itemId: answer, status: "ok", text: Array.from({ length: 40 }, (_, n) => `finding ${n}`).join("\n\n") })
  chat.emit({ type: "turn.completed", turnId })
  return events
}

test("a window that carries its turn's start draws the closing line with no page read back", async () => {
  const sessionId = ids("session")
  const events = longTurn(sessionId)
  const cut = 60
  const before: number[] = []
  const h = appHarness({
    sessionId,
    width: 100,
    height: 24,
    events: {
      loadWindow: async () => {
        const reply = slice(events, cut, events.length, true)
        return reply.ok ? { ok: true, window: { ...reply.window, turnStarted: events[0]! } } : reply
      },
      loadBefore: async (_id, seq) => {
        before.push(seq)
        const to = events.findIndex((event) => event.seq === seq)
        return slice(events, Math.max(0, to - 200), to, to - 200 > 0)
      },
    },
  })
  await h.app.start()
  expect(h.text().join("\n")).toMatch(/took \d+m \d+s · ended \d{1,2}:\d{2} [AP]M/)
  expect(before).toEqual([])
})

test("a turn seeded from its start draws as the whole turn does once the page holding its start is read", () => {
  const sessionId = ids("session")
  const events = longTurn(sessionId)
  const cut = 60
  const appearance = { messageMeta: "compact" as const }
  const whole = createTranscript({ appearance })
  for (const event of events) whole.apply(event)
  const seeded = createTranscript({ appearance })
  seeded.seedTurnStart(events[0] as Extract<SessionEvent, { type: "turn.started" }>)
  for (const event of events.slice(cut)) seeded.apply(event)
  // How long it took is known at once; its calls are the window's until the rest of the turn is read.
  expect(seeded.viewport(100, 6, 0).map((line) => line.text).join("\n")).toMatch(/21 calls · \d+m \d+s/)
  seeded.prepend(events.slice(0, cut))
  expect(seeded.viewport(100, 6, 0).map((line) => line.text).join("\n")).toMatch(/40 calls · \d+m \d+s/)
  while (seeded.loadOlder()) { /* lays out every block, as `whole` does */ }
  while (whole.loadOlder()) { /* the same */ }
  const rows = (transcript: typeof whole) => transcript.viewport(100, 10_000, 0).map((line) => line.text)
  expect(rows(seeded)).toEqual(rows(whole))
})
