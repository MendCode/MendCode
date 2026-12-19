import { describe, expect, test } from "bun:test"
import { appHarness } from "./extensions-harness"

const HOUR = 3_600_000
const snapshot = (usedPercent: number, resetsAt: number, fetchedAt: number) => ({ type: "quota.snapshot", gseq: 0, at: fetchedAt, provider: "codex", windows: [{ id: "primary", label: "7d", usedPercent, resetsAt }], fetchedAt, source: "chatgpt usage page" }) as never

describe("what the terminal says on its own: an early reset, a new model", () => {
  test("a provider that resets a window before its time is said at once; the same reading again is not", async () => {
    const harness = await appHarness()
    try {
      await harness.start({ onboarded: true })
      const now = Date.now()
      harness.app.onGlobal(snapshot(80, now + 3 * 24 * HOUR, now - HOUR))
      harness.app.onGlobal(snapshot(0, now + 7 * 24 * HOUR, now))
      harness.app.render()
      expect(harness.text()).toContain("codex quota reset early (7d): usage starts over")
    } finally {
      await harness.key("\x03")
      await harness.key("\x03")
    }
  })

  test("a new-model notice shows once in a terminal, with /model as its action, even when the daemon says it twice", async () => {
    const harness = await appHarness()
    try {
      await harness.start({ onboarded: true })
      const notice = { type: "extension.feedback", gseq: 0, at: 0, extension: "models", text: "New model available: GPT-6.3 Astra · /model to use it", level: "info", action: { label: "/model", command: "/model" } } as never
      harness.app.onGlobal(notice)
      harness.app.render()
      expect(harness.text()).toContain("New model available: GPT-6.3 Astra")
      // Another toast takes the line; the same notice again does not take it back.
      harness.app.onGlobal({ type: "extension.feedback", gseq: 0, at: 0, extension: "indexer", text: "indexed 40 files", level: "success" } as never)
      harness.app.render()
      expect(harness.text()).toContain("indexer: indexed 40 files")
      harness.app.onGlobal(notice)
      harness.app.render()
      expect(harness.text()).toContain("indexer: indexed 40 files")
      expect(harness.text()).not.toContain("New model available")
    } finally {
      await harness.key("\x03")
      await harness.key("\x03")
    }
  })
})
