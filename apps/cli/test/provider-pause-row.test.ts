import { expect, test } from "bun:test"
import { createIdFactory, OPENAI_LIMIT_NEAR, OPENAI_SHORT_PAUSE, TurnRetrying } from "@mendcode/protocol"
import { createApp } from "../src/ui/app"
import { glyphs, type Line } from "../src/ui/theme"
import { createTurnState } from "../src/view/turn-state"
import { renderWorkingRow } from "../src/view/working-row"
import { textWidth } from "../src/view/wrap"

test("old retry events still parse and the state retains the shared pause", () => {
  const ids = createIdFactory()
  const event = TurnRetrying.parse({ type: "turn.retrying", sessionId: ids("session"), turnId: ids("turn"), seq: 1, at: 1, nextAt: 20_001, attempt: 1, message: OPENAI_SHORT_PAUSE })
  const state = createTurnState()
  state.apply(event)
  expect(state.retry).toEqual({ nextAt: 20_001, attempt: 1, message: OPENAI_SHORT_PAUSE, localTime: new Date(20_001).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }) })
  state.apply({ ...event, seq: 2, nextAt: 30_001 })
  expect(state.retry?.nextAt).toBe(30_001)
})

test("short limit rows fit the real margin and keep the local time", () => {
  const ids = createIdFactory()
  const state = createTurnState()
  const nextAt = new Date(2025, 0, 2, 17, 42).getTime()
  const event = TurnRetrying.parse({ type: "turn.retrying", sessionId: ids("session"), turnId: ids("turn"), seq: 1, at: 1, nextAt, attempt: 1, message: OPENAI_SHORT_PAUSE })
  for (const width of [60, 120]) {
    state.apply({ ...event, seq: width })
    const line = renderWorkingRow({ width, margin: 2, spinner: "*", phase: "Generating...", retry: state.retry, now: nextAt })
    expect(line.map((s) => s.text).join("")).toBe(width === 60 ? "  * OpenAI pause · 5:42 PM · not your weekly quota" : "  * OpenAI short pause · back at 5:42 PM · not your weekly quota")
    expect(textWidth(line.map((s) => s.text).join(""))).toBeLessThanOrEqual(width)
    expect(line[1]?.fg).toBe("warning")
    state.apply({ ...event, seq: width + 1, message: OPENAI_LIMIT_NEAR })
    const near = renderWorkingRow({ width, margin: 2, spinner: "*", phase: "Generating...", retry: state.retry, now: nextAt + 1 })
    expect(near.map((s) => s.text).join("")).toBe("  * OpenAI short limit is near · slowing down")
    expect(textWidth(near.map((s) => s.text).join(""))).toBeLessThanOrEqual(width)
    expect(near[1]?.fg).toBe("warning")
  }
  state.apply({ ...event, seq: 122, nextAt: nextAt + 60_000 })
  expect(state.retry?.localTime).toBe("5:43 PM")
  state.apply({ ...event, seq: 123, message: "ordinary retry" })
  const ordinary = renderWorkingRow({ width: 120, margin: 2, spinner: "*", phase: "Generating...", retry: state.retry, now: nextAt })
  expect(ordinary.map((s) => s.text).join("")).toContain("ordinary retry [retrying in 0s attempt #1]")
  expect(ordinary[1]?.fg).toBe("error")
})

test("progress and every turn ending clear the near warning", () => {
  const ids = createIdFactory()
  const sessionId = ids("session"), turnId = ids("turn"), itemId = ids("item")
  const state = createTurnState()
  let seq = 0
  const near = () => state.apply(TurnRetrying.parse({ type: "turn.retrying", sessionId, turnId, seq: ++seq, at: 1, nextAt: 1, attempt: 1, message: OPENAI_LIMIT_NEAR }))
  near()
  state.apply({ type: "item.started", sessionId, turnId, itemId, kind: "reasoning", seq: ++seq, at: 1 })
  expect(state.retry).toBeUndefined()
  near()
  state.apply({ type: "item.delta", sessionId, itemId, text: "x", seq: ++seq, at: 1 })
  expect(state.retry).toBeUndefined()
  for (const ending of [
    { type: "turn.completed" as const },
    { type: "turn.cancelled" as const, by: "user" as const },
    { type: "turn.interrupted" as const, reason: "restart" as const },
    { type: "turn.failed" as const, error: { code: "error", message: "error" } },
  ]) {
    near()
    state.apply({ ...ending, sessionId, turnId, seq: ++seq, at: 1 })
    expect(state.retry).toBeUndefined()
  }
})

test("once the request has left, the row stops naming a time that has passed", async () => {
  const ids = createIdFactory()
  const sessionId = ids("session"), turnId = ids("turn")
  let clock = 1_800_000_000_000
  let frame = ""
  const app = createApp({
    sessionId, directory: "/work/app", exit() {}, schedule: (fn) => fn(), glyphs: glyphs({}), now: () => clock, random: () => 0,
    screen: { size: { width: 120, height: 30 }, draw: (rows: Line[]) => void (frame = rows.map((line) => line.map((span) => span.text).join("")).join("\n")) } as unknown as Parameters<typeof createApp>[0]["screen"],
    send: (async () => ({ ok: true })) as never,
  })
  app.applySettings({ onboarded: true } as never)
  let seq = 0
  const event = async (value: Record<string, unknown>) => { app.onEvent({ sessionId, seq: ++seq, at: clock, ...value } as never); await Bun.sleep(30) }
  await event({ type: "turn.started", turnId, model: "gpt-test" })
  await event({ type: "foreground.state", state: "responding", turnId })
  await event({ type: "item.started", turnId, itemId: ids("item"), kind: "compaction" })
  await event({ type: "turn.retrying", turnId, nextAt: clock + 60_000, attempt: 1, message: OPENAI_SHORT_PAUSE })
  expect(frame).toContain("OpenAI short pause")
  clock += 61_000
  app.applySettings({ onboarded: true } as never)
  await Bun.sleep(30)
  expect(frame).not.toContain("OpenAI")
  expect(frame).not.toContain("no response")
})
