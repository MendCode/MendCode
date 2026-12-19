import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { readEventsWindow } from "../src/events-window"

const cleanups: Array<() => void> = []
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn() })
const ids = createIdFactory()

/** A session whose last turn is one long run of tool calls, as a sub-agent's session is: `calls` calls after one prompt. */
function longTurn(calls: number) {
  const dir = mkdtempSync(path.join(tmpdir(), "window-turn-start-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore({ dir })
  cleanups.push(() => store.close())
  const sessionId = ids("session")
  store.createSession({ id: sessionId, directory: dir, title: "sub-agent" })
  const append = (event: Record<string, unknown>) => store.sessionSink.append({ sessionId, ...event } as Parameters<typeof store.sessionSink.append>[0])
  const short = ids("turn")
  append({ type: "turn.started", turnId: short, queueId: ids("queue") })
  append({ type: "turn.completed", turnId: short })
  const turnId = ids("turn")
  append({ type: "turn.started", turnId, queueId: ids("queue") })
  const prompt = ids("item")
  append({ type: "item.started", turnId, itemId: prompt, kind: "user_message" })
  append({ type: "item.completed", itemId: prompt, status: "ok", text: "inspect every route" })
  for (let n = 0; n < calls; n++) {
    const itemId = ids("item")
    append({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "shell" } })
    append({ type: "item.completed", itemId, status: "ok", text: `output ${n}` })
  }
  append({ type: "turn.completed", turnId })
  return { store, sessionId, turnId }
}

test("the newest window that begins inside a turn carries that turn's start", () => {
  const { store, sessionId, turnId } = longTurn(300)
  const window = readEventsWindow({ store, sessionId, limit: 200 })
  expect(window.more).toBe(true)
  expect(window.events.some((event) => event.type === "turn.started")).toBe(false)
  expect(window.turnStarted).toMatchObject({ type: "turn.started", turnId })
  expect(window.turnStarted!.seq).toBeLessThan(window.firstSeq)
})

test("a window that holds the turn's start, the whole log, or an older page carries none", () => {
  const { store, sessionId } = longTurn(20)
  expect(readEventsWindow({ store, sessionId, limit: 200 }).turnStarted).toBeUndefined()
  const long = longTurn(300)
  const newest = readEventsWindow({ store: long.store, sessionId: long.sessionId, limit: 200 })
  expect(readEventsWindow({ store: long.store, sessionId: long.sessionId, before: newest.firstSeq, limit: 200 }).turnStarted).toBeUndefined()
  // The window begins exactly on the turn's start: nothing older is needed.
  const started = newest.turnStarted!.seq
  const from = readEventsWindow({ store: long.store, sessionId: long.sessionId, limit: long.store.lastSeq(long.sessionId)! - started + 1 })
  expect(from.events[0]).toMatchObject({ type: "turn.started" })
  expect(from.turnStarted).toBeUndefined()
})
