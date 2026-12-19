import type { GlobalEventDraft } from "@mendcode/kernel"
import { parseResetTime } from "./usage-limit-reset"

type QuotaDraft = Extract<GlobalEventDraft, { type: "quota.snapshot" }>

/** The windows Claude Code's `/usage` names, by the ids its `rate_limit_event` uses, so readings of either source describe the same window. */
const WINDOWS: Record<string, { id: string; label: string; minutes: number }> = {
  session: { id: "five_hour", label: "5h", minutes: 300 },
  week: { id: "seven_day", label: "7d", minutes: 10_080 },
}

/**
 * Claude Code's `/usage` text as a quota snapshot: `Current session: 12% used · resets 3am (America/New_York)` and `Current week (all
 * models): 74% used · … · resets Dec 12 at 12pm (America/New_York)`. A per-model week (`Current week (Fable)`) is not the account's
 * window and is left out. A reset the text does not give is absent, never guessed. Undefined when no window line is found.
 */
export function claudeUsageQuota(text: string, now: number): QuotaDraft | undefined {
  const windows: QuotaDraft["windows"] = []
  for (const match of text.matchAll(/^\s*Current (session|week)(?:\s*\(([^)]*)\))?\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used\b(.*)$/gim)) {
    const [, kind, scope, percent, rest] = match
    if (scope && !/^all models$/i.test(scope.trim())) continue
    const window = WINDOWS[kind!.toLowerCase()]!
    if (windows.some((entry) => entry.id === window.id)) continue
    const resetsAt = parseResetTime(rest ?? "", now)
    windows.push({ id: window.id, label: window.label, usedPercent: Math.min(100, Math.max(0, Number(percent))), windowMinutes: window.minutes, ...(resetsAt !== undefined ? { resetsAt } : {}) })
  }
  if (windows.length === 0) return undefined
  return {
    type: "quota.snapshot",
    provider: "claude",
    windows,
    status: windows.some((window) => window.usedPercent >= 100) ? "rejected" : windows.some((window) => window.usedPercent >= 90) ? "warning" : "allowed",
    fetchedAt: now,
    source: "claude code /usage",
  }
}
