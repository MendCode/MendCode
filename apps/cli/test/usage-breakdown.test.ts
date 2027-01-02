import { describe, expect, test } from "bun:test"
import type { UsageDay, UsageReport } from "@mendcode/protocol"
import { statsText } from "../src/stats"
import { cacheHit, costText, daysWithAuxiliary, harnessLabel, periodTotals, providerRows, totalsOf } from "../src/view/usage-breakdown"
import { dayTokens } from "../src/view/usage-heatmap"
import { createUsagePageState, renderUsagePage, usagePageKey } from "../src/view/usage-page"
import { textWidth } from "../src/view/wrap"

const TODAY = "2026-09-26"
const NOW = Date.parse(`${TODAY}T12:00:00`)

function day(date: string, patch: Partial<UsageDay> = {}): UsageDay {
  return { day: date, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, costMicros: 0, costUnknownCalls: 0, calls: 0, sessions: 0, ...patch }
}

function report(): UsageReport {
  return {
    from: "2025-09-27", to: TODAY, quotas: [], sessions: 3,
    days: [
      day(TODAY, { input: 10_000, output: 2_000, reasoning: 500, cacheRead: 40_000, cacheWrite: 5_000, calls: 12, costMicros: 30_000, costUnknownCalls: 8, sessions: 2 }),
      day("2026-09-01", { input: 5_000, output: 1_000, cacheRead: 9_000, calls: 3, costMicros: 1_000, sessions: 1 }),
    ],
    models: [
      { provider: "claude", model: "claude-opus-5", input: 9_000, output: 2_000, reasoning: 500, cacheRead: 40_000, cacheWrite: 5_000, calls: 8, costMicros: 0, costUnknownCalls: 8 },
      { provider: "anthropic", model: "claude-sonnet-5", input: 6_000, output: 1_000, cacheRead: 9_000, cacheWrite: 0, calls: 7, costMicros: 31_000, costUnknownCalls: 0 },
    ],
    harnesses: [
      { harness: "claude-code", calls: 8, sessions: 1, input: 9_000, output: 2_000, reasoning: 500, cacheRead: 40_000, cacheWrite: 5_000, costMicros: 0, costUnknownCalls: 8, subagents: { calls: 2, sessions: 1, tokens: 3_000 } },
      { harness: "native", calls: 7, sessions: 2, input: 6_000, output: 1_000, reasoning: 0, cacheRead: 9_000, cacheWrite: 0, costMicros: 31_000, costUnknownCalls: 0 },
    ],
    auxiliary: [
      { role: "title", provider: "chatgpt", model: "gpt-6-luna", input: 1_000, output: 50, reasoning: 0, cacheRead: 200, cacheWrite: 0, calls: 2, costMicros: 0, costUnknownCalls: 2 },
      { role: "prReview", provider: "anthropic", model: "opus", input: 7_000, output: 7_000, reasoning: 0, cacheRead: 0, cacheWrite: 0, calls: 1, costMicros: 0, costUnknownCalls: 1 },
    ],
    auxiliaryDays: [{ day: TODAY, input: 1_000, output: 50, reasoning: 0, cacheRead: 200, cacheWrite: 0, calls: 2, costMicros: 0, costUnknownCalls: 2 }],
  }
}

const plain = (lines: ReturnType<typeof renderUsagePage>) => lines.map((line) => line.map((span) => span.text).join(""))
const render = (input: { report?: UsageReport; tab: number; width?: number }) =>
  renderUsagePage({ report: input.report ?? report(), state: { ...createUsagePageState(TODAY), tab: input.tab }, today: TODAY, width: input.width ?? 140, height: 80, now: NOW })

describe("usage totals", () => {
  test("reasoning is part of output and is not counted a second time", () => {
    expect(dayTokens(day(TODAY, { input: 10, output: 20, reasoning: 15, cacheRead: 30, cacheWrite: 40 }))).toBe(100)
  })

  test("the calls outside turns join the days, and a day with only such calls appears", () => {
    const days = daysWithAuxiliary([day(TODAY, { input: 1, calls: 1, sessions: 1 })], [{ day: "2026-09-20", input: 5, output: 1, reasoning: 0, cacheRead: 2, cacheWrite: 0, calls: 1, costMicros: 0, costUnknownCalls: 1 }, { day: TODAY, input: 3, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, calls: 1, costMicros: 0, costUnknownCalls: 1 }])
    expect(days.map((entry) => [entry.day, entry.input, entry.calls, entry.sessions])).toEqual([["2026-09-20", 5, 1, 0], [TODAY, 4, 2, 1]])
  })

  test("today, 7 and 30 days and the range each count every call, cache included", () => {
    const periods = periodTotals(report(), TODAY, { label: "Last 12 months", from: "2025-09-27" })
    expect(periods.map((period) => period.label)).toEqual(["Today", "7 days", "30 days", "Last 12 months"])
    expect(periods[0]!.totals).toMatchObject({ input: 11_000, cacheRead: 40_200, cacheWrite: 5_000, calls: 14, tokens: 11_000 + 2_050 + 40_200 + 5_000 })
    expect(periods[1]!.totals.tokens).toBe(periods[0]!.totals.tokens)
    expect(periods[2]!.totals.tokens).toBe(periods[0]!.totals.tokens + 15_000)
  })

  test("a cost is known, partly known or unknown; never a guessed zero", () => {
    expect(costText(30_000, 0, 3)).toBe("$0.03")
    expect(costText(30_000, 2, 3)).toBe("$0.03+")
    expect(costText(0, 3, 3)).toBe("unknown")
    expect(costText(0, 0, 0, 500)).toBe("unknown")
    expect(costText(0, 0, 0, 0)).toBe("—")
    expect(cacheHit({ input: 10, cacheRead: 80, cacheWrite: 10 })).toBe("80%")
    expect(cacheHit({ input: 0 })).toBe("—")
    expect(totalsOf([{ input: 1, output: 2, calls: 1, costMicros: 0 }]).tokens).toBe(3)
  })

  test("harness names", () => {
    expect(["native", "claude-code", "codex", "pi", "acp:gemini", "imported:codex", "unattributed"].map(harnessLabel)).toEqual(["Native", "Claude Code", "Codex", "pi", "ACP · gemini", "Imported · codex", "Deleted sessions"])
  })
})

describe("/usage Tokens and Models", () => {
  test("Tokens shows the periods and a harness table whose total is the page's total, cache columns included", () => {
    for (const width of [140, 100, 60]) {
      const lines = render({ tab: 2, width })
      const all = plain(lines)
      for (const needle of ["Totals", "By harness", "Today", "7 days", "30 days", "Claude Code", "Native", "Outside turns", "Total", "Cache hit"]) expect(all.join("\n")).toContain(needle)
      for (const line of lines) expect(textWidth(line.map((span) => span.text).join(""))).toBe(width)
    }
    const all = plain(render({ tab: 2 }))
    const header = all.find((line) => line.includes("cache r") && line.includes("harness"))!
    expect(header).toMatch(/harness +tokens +input +output +cache r +cache w +hit +cost +calls/)
    // Every call: turns (15K in, 3K out, 49K read, 5K written) plus 1,250 outside turns; the reviewer's attribution row is not added.
    const total = all.filter((line) => /│ Total /.test(line)).at(-1)!
    expect(total).toContain("73.3K")
    expect(all.find((line) => line.includes("Claude Code ") && line.includes("unknown"))).toBeDefined()
    expect(all.find((line) => line.includes("Native ") && line.includes("$0.03"))).toBeDefined()
    expect(all.join("\n")).toContain("Claude Code: 3,000 tok from 1 sub-agent session (inside its row)")
    expect(all.find((line) => line.includes("73.3K tokens"))).toBeDefined()
  })

  test("Tokens says when there is nothing yet, and when the daemon is too old for harnesses", () => {
    const empty = plain(render({ report: { from: "2025-09-27", to: TODAY, days: [], models: [], quotas: [] }, tab: 2 })).join("\n")
    expect(empty).toContain("No model calls in this range yet")
    const { harnesses: _harnesses, ...older } = report()
    expect(plain(render({ report: older, tab: 2 })).join("\n")).toContain("does not report harnesses yet")
  })

  test("Models has cache columns and hit rate per model, a total row, and keeps an older daemon's zero cost unknown", () => {
    const all = plain(render({ tab: 3 }))
    const opus = all.find((line) => line.includes("claude/claude-opus-5"))!
    expect(opus).toMatch(/claude\/claude-opus-5 +56K +9,000 +2,000 +40K +5,000 +74% +unknown +8/)
    expect(all.find((line) => /│ Total +72K/.test(line))).toBeDefined()
    const older = { ...report(), models: [{ provider: "codex", model: "gpt-5.6", input: 100, output: 10, calls: 3, costMicros: 0 }] }
    expect(plain(render({ report: older, tab: 3 })).find((line) => line.includes("codex/gpt-5.6"))).toContain("unknown")
  })
})

test("mendcode usage prints every call's totals, cache hit and the harness rows", () => {
  const text = statsText(report(), { kind: "usage" })
  expect(text).toContain("By Harness")
  expect(text).toMatch(/Claude Code +56K tok · 74% hit · unknown/)
  expect(text).toMatch(/Outside turns +1,250 tok/)
  expect(text).toMatch(/Tokens +73\.3K/)
  expect(text).toContain("Cache hit")
})

describe("chats and sub-agents", () => {
  const launched: NonNullable<UsageReport["launched"]> = {
    chats: { person: 26, agents: 226, automatic: 10, unknown: 2 },
    subagents: { mendcode: { count: 780, tokens: 1_900_000 }, claude: { count: 1_003, partial: true } },
    deleted: 288,
  }
  const sessions = [{ sessionId: "ses_a", title: "first chat", directory: "/a", tokens: 9, ms: 1, turns: 1 }, { sessionId: "ses_b", title: "second chat", directory: "/b", tokens: 8, ms: 1, turns: 1 }]
  const insights: NonNullable<UsageReport["insights"]> = { streak: { current: 0, longest: 0 }, efforts: [], skills: [], topSessions: sessions }

  test("mendcode stats says who opened the chats, how many sub-agents ran, and what was deleted", () => {
    const text = statsText({ ...report(), launched }, { kind: "stats" })
    expect(text).toContain("Chats & Sub-agents")
    for (const row of [/Chats opened +264/, /by you +26/, /by other agents +226/, /by MendCode itself +10/, /not recorded +2/, /MendCode sub-agents +780 · 1\.9M tok/, /Claude Code sub-agents +1,003\+/, /Deleted sessions +288/, /Sessions with usage +3/]) expect(text).toMatch(row)
    expect(text).toContain("already in the totals")
    // The sub-agents' tokens are not added to the total.
    expect(text).toMatch(/ Tokens +73\.3K/)
  })

  test("a daemon without the field leaves the block out and prints the rest", () => {
    const text = statsText(report(), { kind: "stats" })
    expect(text).not.toContain("Chats & Sub-agents")
    expect(text).toContain("By Harness")
    const page = plain(render({ report: { ...report(), insights }, tab: 5 })).join("\n")
    expect(page).not.toContain("Chats & sub-agents")
    expect(page).toContain("first chat")
  })

  test("the provider rows add up to every call of the report", () => {
    const rows = providerRows(report())
    expect(rows.map((row) => row.name)).toEqual(["claude", "anthropic", "Outside turns"])
    expect(rows.reduce((sum, row) => sum + row.totals.tokens, 0)).toBe(totalsOf(daysWithAuxiliary(report().days, report().auxiliaryDays)).tokens)
    expect(statsText(report(), { kind: "stats" })).toMatch(/By Provider[\s\S]*claude +56K tok/)
    expect(plain(render({ tab: 3 })).join("\n")).toContain("By provider")
  })

  test("calls outside turns come from the complete daily figures, not the capped list", () => {
    const row = providerRows({ ...report(), auxiliary: [] }).find((entry) => entry.name === "Outside turns")
    expect(row?.totals.calls).toBe(totalsOf(report().auxiliaryDays!).calls)
  })

  test("a report from a daemon without the daily outside figures adds none to the providers either", () => {
    const { auxiliaryDays: _days, ...older } = report()
    expect(providerRows(older).map((row) => row.name)).not.toContain("Outside turns")
  })

  test("a project's stats do not claim to count deleted sessions", () => {
    const text = statsText({ ...report(), sessions: 3, scope: { kind: "project", directory: "/work/app" } }, { kind: "stats" })
    expect(text).toContain("chats and sub-agents together")
    expect(text).not.toContain("deleted")
  })

  test("on a short terminal, up at the first session shows the block above the list; down returns to the session", () => {
    const value = { ...report(), insights, launched }
    const draw = (state: ReturnType<typeof createUsagePageState>) => plain(renderUsagePage({ report: value, state, today: TODAY, width: 60, height: 14, now: NOW })).join("\n")
    const first = { ...createUsagePageState(TODAY), tab: 5 }
    expect(draw(first)).toContain("› first")
    const top = usagePageKey(first, "\x1b[A", TODAY, value)
    expect(draw(top)).toContain("Chats opened")
    expect(draw(usagePageKey(top, "\x1b[B", TODAY, value))).toContain("› first")
  })

  test("on a very short terminal every row of the Sessions tab can be reached, with sessions or without", () => {
    for (const topSessions of [insights.topSessions, []]) {
      const value = { ...report(), insights: { ...insights, topSessions }, launched }
      const draw = (state: ReturnType<typeof createUsagePageState>) => plain(renderUsagePage({ report: value, state, today: TODAY, width: 60, height: 9, now: NOW }))
      const whole = plain(renderUsagePage({ report: value, state: { ...createUsagePageState(TODAY), tab: 5 }, today: TODAY, width: 60, height: 200, now: NOW })).filter((line) => line.trim())
      let state = { ...createUsagePageState(TODAY), tab: 5 }
      const seen = new Set(draw(state))
      for (const key of [...Array<string>(20).fill("\x1b[A"), ...Array<string>(40).fill("\x1b[B")]) {
        state = usagePageKey(state, key, TODAY, value)
        for (const line of draw(state)) seen.add(line)
      }
      expect(whole.slice(4).filter((line) => !seen.has(line) && !line.includes("›") && !/first|second/.test(line))).toEqual([])
    }
  })

  test("/usage shows the block above the sessions at every width, and the selected session stays on screen", () => {
    for (const width of [40, 60, 100, 180]) {
      const lines = plain(render({ report: { ...report(), insights, launched }, tab: 5, width }))
      expect(lines.join("\n")).toMatch(/Chats opened +264/)
      for (const line of lines) expect(textWidth(line)).toBeLessThanOrEqual(width)
      const low = plain(renderUsagePage({ report: { ...report(), insights, launched }, state: { ...createUsagePageState(TODAY), tab: 5, sessionIndex: 1 }, today: TODAY, width, height: 14, now: NOW })).join("\n")
      expect(low).toContain("› second")
    }
  })
})
