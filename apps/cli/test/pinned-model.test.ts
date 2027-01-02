import { describe, expect, test } from "bun:test"
import type { ModelsReport } from "@mendcode/protocol"
import { compactFallback } from "../src/ui/app/compact-fallback"
import type { AppState } from "../src/ui/app/context"
import { usageInForce } from "../src/ui/app/usage-in-force"
import { nextEffortChoice } from "../src/ui/model-cycle"
import { botChoice, servedByProvider } from "../src/view/model-label"
import { variantOptions } from "../src/view/model-picker"

/** The catalog lists the family; a bot may name one version of it, which the list does not hold under that id. */
const PINNED = "claude-opus-5-6"
const efforts = ["low", "medium", "high", "xhigh"]
const report = {
  engine: "native", selectable: true, roles: {}, defaults: { model: "gpt-6-astra" }, effective: { model: PINNED, effort: "medium" },
  models: [
    { id: "gpt-6-astra", name: "GPT-6-Astra", efforts: [] },
    { id: "claude-opus", name: "Claude Opus · Claude Code", efforts, defaultEffort: "medium", engine: "claude", compactAtTokens: 475_000 },
  ],
} as unknown as ModelsReport
const call = { provider: "claude", model: PINNED, contextTokens: 175_840, contextWindow: 1_000_000 }
const state = { transcript: { lastUsage: call }, effectiveModel: { model: PINNED }, modelReport: report, settingsNow: {} } as unknown as AppState

describe("a chat whose bot names one version of a Claude model", () => {
  test("shows the effort it runs at, and the bot's own when it names one", () => {
    expect(botChoice<{ model: string }>({ model: PINNED }, report)).toEqual({ model: PINNED, effort: "medium" } as { model: string })
    expect(botChoice<{ model: string }>({ model: PINNED, effort: "high" }, report)).toEqual({ model: PINNED, effort: "high" } as { model: string })
    expect(botChoice<{ model: string }>({ model: "claude-unknown" }, report)).toEqual({ model: "claude-unknown" })
  })

  test("shows its context, measured against the family's compaction point", () => {
    expect(usageInForce(state)).toMatchObject({ contextTokens: 175_840 })
    expect(compactFallback(state)).toBe(475_000)
  })

  test("is served by Claude Code, and its effort can be changed", () => {
    expect(servedByProvider(PINNED, report)).toBe("claude")
    expect(nextEffortChoice(report)).toEqual({ model: PINNED, effort: "high" })
    expect(variantOptions(report).map((option) => option.name)).toEqual(["Default", ...efforts])
  })
})
