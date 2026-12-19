import { describe, expect, test } from "bun:test"
import { claudeUsageQuota } from "../src/claude-usage"

/** 2026-12-12 02:52 UTC. */
const NOW = Date.UTC(2026, 11, 12, 2, 52)
/** Claude Code's `/usage` page as it prints it (the contributors part varies and is ignored). */
const PAGE = [
  "You are currently using your subscription to power your Claude Code usage",
  "",
  "Current session: 12% used · resets 3am (America/New_York)",
  "Current week (all models): 74% used · day 7 of 7 · resets Dec 12 at 12pm (America/New_York)",
  "Current week (Fable): 0% used · resets Dec 12 at 12pm (America/New_York)",
  "",
  "What's contributing to your usage?",
  "Last 24h · 100 requests · 3 sessions",
  "  96%  Review sessions active over many hours",
].join("\n")

describe("Claude Code's /usage as a quota reading (free: Claude Code answers it itself)", () => {
  test("the session and the week, by the window ids its rate_limit_event uses, with their resets in the zone printed", () => {
    expect(claudeUsageQuota(PAGE, NOW)).toEqual({
      type: "quota.snapshot",
      provider: "claude",
      windows: [
        { id: "five_hour", label: "5h", usedPercent: 12, windowMinutes: 300, resetsAt: Date.UTC(2026, 11, 12, 8, 0) },
        { id: "seven_day", label: "7d", usedPercent: 74, windowMinutes: 10_080, resetsAt: Date.UTC(2026, 11, 12, 17, 0) },
      ],
      status: "allowed",
      fetchedAt: NOW,
      source: "claude code /usage",
    })
  })

  test("a per-model week and the contributors' percentages are not the account's windows; a missing reset is not guessed", () => {
    const quota = claudeUsageQuota("Current week (all models): 91% used\nCurrent week (Fable): 0% used\n  96%  Review sessions", NOW)!
    expect(quota.windows).toEqual([{ id: "seven_day", label: "7d", usedPercent: 91, windowMinutes: 10_080 }])
    expect(quota.status).toBe("warning")
    expect(claudeUsageQuota("Current week (all models): 100% used · resets Dec 12 at 12pm (America/New_York)", NOW)!.status).toBe("rejected")
  })

  test("a page with no window line is no reading", () => {
    expect(claudeUsageQuota("You are using an API key", NOW)).toBeUndefined()
    expect(claudeUsageQuota("", NOW)).toBeUndefined()
  })
})
