import { expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import { FRAME_GAP_MAX_MS, FRAME_GAP_MS, pacedFrames } from "../src/ui/app/paced"
import { keepLast } from "../src/ui/app/frame-memo"
import { createScreen, sameSpans } from "../src/ui/screen"
import { setColorOverrides, type Line } from "../src/ui/theme"
import { createTranscript } from "../src/view/transcript"
import { ids, NOW } from "./session-ui-harness"

const ENV = { MENDCODE_MOUSE: "0", MENDCODE_TERMINAL_TITLE: "0", MENDCODE_TERMINAL_MODE: "0", MENDCODE_GC_FRAMES: "0" }

function screenOf(columns = 40, rows = 6) {
  const writes: string[] = []
  const screen = createScreen({ write: (data) => void writes.push(data), columns, rows, isTTY: false }, ENV)
  return { screen, writes, rowsWritten: (data: string) => [...data.matchAll(/\x1b\[(\d+);1H/g)].map((match) => Number(match[1])) }
}

const frameRows = (text: string[]): Line[] => text.map((row, i) => [{ text: row, fg: i === 0 ? "primary" : "text" }])

test("deltas that arrive while a frame waits are drawn by that one frame", async () => {
  let now = 0
  const schedule = pacedFrames(() => now)
  let frames = 0
  const render = () => void frames++
  for (let delta = 0; delta < 20; delta++) schedule(render)
  await Bun.sleep(40)
  expect(frames).toBe(1)
  // Two parts asked for in the same wait run once each, in one frame.
  const drawn: string[] = []
  now = 1_000
  schedule(() => drawn.push("chat"))
  schedule(() => drawn.push("panel"))
  schedule(() => drawn.push("chat-again"))
  await Bun.sleep(40)
  expect(drawn).toEqual(["chat", "panel", "chat-again"])
})

test("a frame that costs more stretches the gap to the next, never past its ceiling", async () => {
  let now = 0
  const schedule = pacedFrames(() => now)
  let started = 0
  // Each frame takes 30 ms of the clock: six times that is past the ceiling, so the gap stops there.
  const slow = () => { started = now; now += 30 }
  for (let frame = 0; frame < 8; frame++) {
    schedule(slow)
    await Bun.sleep(FRAME_GAP_MAX_MS + 10)
    now += FRAME_GAP_MAX_MS
  }
  // Asked for right as the last frame started: a cheap screen would draw it after FRAME_GAP_MS, this one waits the ceiling.
  now = started
  let ran = false
  schedule(() => { ran = true })
  await Bun.sleep(FRAME_GAP_MS + 6)
  expect(ran).toBe(false)
  await Bun.sleep(FRAME_GAP_MAX_MS)
  expect(ran).toBe(true)
  expect(FRAME_GAP_MAX_MS).toBeLessThanOrEqual(66)
})

test("cheap frames keep the usual gap", async () => {
  let now = 0
  const schedule = pacedFrames(() => now)
  schedule(() => undefined)
  await Bun.sleep(25)
  let ran = false
  schedule(() => { ran = true })
  await Bun.sleep(FRAME_GAP_MS + 15)
  expect(ran).toBe(true)
})

test("a frame with the same spans as the screen writes no row, and only a changed row is written again", () => {
  const { screen, writes, rowsWritten } = screenOf()
  screen.enter()
  screen.draw(frameRows(["top bar", "one", "two", "three", "status", ""]))
  writes.length = 0
  // Fresh arrays with the same content: nothing to write but the cursor.
  screen.draw(frameRows(["top bar", "one", "two", "three", "status", ""]))
  expect(rowsWritten(writes.join(""))).toEqual([])
  writes.length = 0
  screen.draw(frameRows(["top bar", "one", "two", "three and more", "status", ""]))
  expect(rowsWritten(writes.join(""))).toEqual([4])
})

test("new per-role colours draw the same rows again in the new colour", () => {
  const { screen, writes, rowsWritten } = screenOf()
  screen.enter()
  try {
    screen.draw(frameRows(["top bar", "one", "two", "three", "status", ""]))
    writes.length = 0
    setColorOverrides({ text: "#ff0000" })
    screen.draw(frameRows(["top bar", "one", "two", "three", "status", ""]))
    const written = writes.join("")
    expect(rowsWritten(written)).toEqual([2, 3, 4, 5])
    expect(written).toMatch(/38;(?:5;196|2;255;0;0)m/)
  } finally { setColorOverrides({}) }
})

test("a row changed in place after it was drawn is still written again", () => {
  const { screen, writes, rowsWritten } = screenOf()
  screen.enter()
  const rows = frameRows(["a", "b", "c", "d", "e", ""])
  screen.draw(rows)
  writes.length = 0
  rows[2]![0]!.text = "c changed"
  rows[3]![0]!.bold = true
  screen.draw(rows)
  expect(rowsWritten(writes.join(""))).toEqual([3, 4])
})

test("spans compare by text and every style key", () => {
  expect(sameSpans([{ text: "a", fg: "text" }], [{ text: "a", fg: "text" }])).toBe(true)
  expect(sameSpans([{ text: "a", fg: "text" }], [{ text: "a", fg: "muted" }])).toBe(false)
  expect(sameSpans([{ text: "a" }], [{ text: "a", bold: false }])).toBe(false)
  expect(sameSpans([{ text: "a" }, { text: "b" }], [{ text: "ab" }])).toBe(false)
})

test("the last value is kept while its key is the same", () => {
  const keep = keepLast<number>()
  let builds = 0
  const build = () => ++builds
  expect(keep("a", build)).toBe(1)
  expect(keep("a", build)).toBe(1)
  expect(keep("b", build)).toBe(2)
  expect(keep("a", build)).toBe(3)
})

test("a streaming answer is laid out once per pass, and again after the next delta", async () => {
  const sessionId = ids("session")
  const turnId = ids("turn")
  const itemId = ids("item")
  let layouts = 0
  const t = createTranscript({ now: () => NOW, hooks: { markdown: (text) => (layouts++, text), tool: () => undefined, generation: () => 0 } })
  let seq = 0
  const apply = (event: Record<string, unknown>) => t.apply({ sessionId, seq: ++seq, at: NOW, ...event } as SessionEvent)
  apply({ type: "turn.started", turnId, queueId: ids("queue") })
  apply({ type: "item.started", turnId, itemId, kind: "agent_message" })
  apply({ type: "item.delta", itemId, text: "The first words of the answer" })
  // What one frame asks: the total, the viewport (which counts every block), the total again.
  layouts = 0
  t.totalLines(60)
  const shown = t.viewport(60, 10).map((line) => line.text).join("\n")
  t.totalLines(60)
  expect(layouts).toBe(1)
  expect(shown).toContain("The first words of the answer")
  await Promise.resolve()
  apply({ type: "item.delta", itemId, text: " and more of them" })
  layouts = 0
  const next = t.viewport(60, 10).map((line) => line.text).join("\n")
  expect(layouts).toBe(1)
  expect(next).toContain("and more of them")
})

test("a running block drawn from the clock or the animation frame alone is laid out again when only they move", () => {
  const sessionId = ids("session")
  const turnId = ids("turn")
  const itemId = ids("item")
  let clock = NOW
  let tick = 0
  let layouts = 0
  const t = createTranscript({ now: () => clock, frame: () => tick, hooks: { markdown: (text) => text, tool: () => (layouts++, undefined), generation: () => 0 } })
  let seq = 0
  const apply = (event: Record<string, unknown>) => t.apply({ sessionId, seq: ++seq, at: clock, ...event } as SessionEvent)
  apply({ type: "turn.started", turnId, queueId: ids("queue") })
  apply({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "image_generation" } })
  const rows = () => t.viewport(90, 40).map((line) => line.text)
  // All in one synchronous pass: no delta, no microtask in between.
  const first = rows()
  layouts = 0
  expect(rows()).toEqual(first)
  expect(layouts).toBe(0)
  clock += 280
  expect(rows()).not.toEqual(first)
  expect(layouts).toBeGreaterThan(0)
  layouts = 0
  tick += 1
  rows()
  expect(layouts).toBeGreaterThan(0)
})

test("streamed answer text leaves the tools revision alone; a tool call moves it", () => {
  const sessionId = ids("session")
  const turnId = ids("turn")
  const answer = ids("item")
  const t = createTranscript({ now: () => NOW })
  let seq = 0
  const apply = (event: Record<string, unknown>) => t.apply({ sessionId, seq: ++seq, at: NOW, ...event } as SessionEvent)
  apply({ type: "turn.started", turnId, queueId: ids("queue") })
  apply({ type: "item.started", turnId, itemId: answer, kind: "agent_message" })
  const before = t.toolsRevision
  for (let i = 0; i < 50; i++) apply({ type: "item.delta", itemId: answer, text: `word ${i} ` })
  expect(t.toolsRevision).toBe(before)
  expect(t.revision).toBeGreaterThan(before)
  const tool = ids("item")
  apply({ type: "item.started", turnId, itemId: tool, kind: "tool_call", meta: { tool: "read: src/a.ts" } })
  expect(t.toolsRevision).toBeGreaterThan(before)
  const withTool = t.toolsRevision
  apply({ type: "item.delta", itemId: tool, text: "output line\n" })
  expect(t.toolsRevision).toBeGreaterThan(withTool)
})
