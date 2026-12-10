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
