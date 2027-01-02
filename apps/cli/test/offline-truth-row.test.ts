import { describe, expect, spyOn, test } from "bun:test"
import { providerWait } from "@mendcode/engine-native/network-wait"
import { createIdFactory, TurnRetrying } from "@mendcode/protocol"
import { createTurnState } from "../src/view/turn-state"
import { renderWorkingRow } from "../src/view/working-row"
import { textWidth } from "../src/view/wrap"

const ids = createIdFactory()
const sessionId = ids("session")
const turnId = ids("turn")
const event = { type: "turn.retrying", sessionId, turnId, seq: 1, at: 0, attempt: 1, nextAt: 155000, message: "OpenAI is not answering" } as const

function row(width: number, retry: ReturnType<typeof createTurnState>["retry"], now = 125000) {
  return renderWorkingRow({ width, margin: 0, spinner: "*", phase: "Generating...", now, ...(retry ? { retry } : {}), parts: [] }).map((span) => span.text).join("")
}

describe("provider wait row", () => {
  test("changing the engine wording keeps the provider row", () => {
    const wording = spyOn(providerWait, "message").mockImplementation((name) => `Waiting for ${name}`)
    try {
      const state = createTurnState()
      state.apply(TurnRetrying.parse({ ...event, message: providerWait.message("Gemini") }))
      expect(row(60, state.retry)).toBe("* Gemini not answering · 2m 5s  [retrying in 30s]")
    } finally { wording.mockRestore() }
  })

  test("legacy schema and both widths retain the countdown", () => {
    const state = createTurnState()
    state.apply(TurnRetrying.parse(event))
    for (const width of [60, 120]) {
      const text = row(width, state.retry)
      expect(text).toBe("* OpenAI not answering · 2m 5s  [retrying in 30s]")
      expect(textWidth(text)).toBeLessThanOrEqual(width)
    }
    expect(row(60, state.retry, -1)).toContain("0s")
    expect(row(60, state.retry, 154999)).toContain("[retrying in 1s]")
    expect(row(60, state.retry, 155000)).toContain("[retrying]")
    state.apply(TurnRetrying.parse({ ...event, seq: 2, at: 5000, attempt: 2 }))
    expect(state.retry?.unresponsive?.since).toBe(0)
    state.apply(TurnRetrying.parse({ ...event, seq: 3, offlineSince: 0 }))
    expect(row(60, state.retry)).toBe("* Offline · waiting for network · 2m 5s  [retrying in 30s]")
    state.apply(TurnRetrying.parse({ ...event, seq: 4, at: 10000 }))
    expect(state.retry?.unresponsive?.since).toBe(10000)
    state.apply(TurnRetrying.parse({ ...event, seq: 5, message: "OpenAI is not answering soon" }))
    expect(row(60, state.retry)).toContain("Retrying")
  })
})
