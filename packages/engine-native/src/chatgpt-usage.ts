import type { GlobalEventDraft } from "@mendcode/kernel"
import { windowLabel } from "./chatgpt-quota"

type QuotaDraft = Extract<GlobalEventDraft, { type: "quota.snapshot" }>
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/**
 * The subscription's own usage page (what Codex's `/status` and chatgpt.com's Codex usage read): the windows, the credits and the
 * early resets the account was granted, read with the login MendCode already uses. A read, not a model call: it spends no quota.
 */
export const CHATGPT_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
const FETCH_TIMEOUT_MS = 10_000

type Window = { used_percent?: unknown; limit_window_seconds?: unknown; reset_at?: unknown; reset_after_seconds?: unknown } | null | undefined
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined

/**
 * The usage page as a quota snapshot, `codex` like the response headers. What the page does not say stays absent: a window it lists
 * as null is not reported (never 0%), credits are kept only when the account has a finite balance, and the early resets only when the
 * page names them (`rate_limit_reset_credits`). Undefined when the page carries no window.
 */
export function chatgptUsageQuota(body: unknown, fetchedAt: number): QuotaDraft | undefined {
  if (!body || typeof body !== "object") return undefined
  const page = body as { plan_type?: unknown; rate_limit?: { limit_reached?: unknown; primary_window?: Window; secondary_window?: Window } | null; credits?: { has_credits?: unknown; unlimited?: unknown; balance?: unknown } | null; rate_limit_reset_credits?: { available_count?: unknown; applicable_available_count?: unknown } | null }
  const windows = (["primary", "secondary"] as const).flatMap((id) => {
    const window = page.rate_limit?.[`${id}_window`]
    const used = finite(window?.used_percent)
    const seconds = finite(window?.limit_window_seconds)
    if (used === undefined || !seconds || seconds <= 0) return []
    const minutes = Math.round(seconds / 60)
    const resetAt = finite(window?.reset_at) ?? (finite(window?.reset_after_seconds) !== undefined ? fetchedAt / 1_000 + finite(window?.reset_after_seconds)! : undefined)
    return [{ id, label: windowLabel(minutes), usedPercent: Math.min(100, Math.max(0, used)), windowMinutes: minutes, ...(resetAt ? { resetsAt: Math.round(resetAt * 1_000) } : {}) }]
  })
  if (windows.length === 0) return undefined
  const balance = page.credits?.has_credits === true && page.credits.unlimited !== true ? finite(page.credits.balance) : undefined
  const available = finite(page.rate_limit_reset_credits?.available_count)
  const usable = finite(page.rate_limit_reset_credits?.applicable_available_count)
  const whole = (value: number | undefined) => value !== undefined && value >= 0 ? Math.floor(value) : undefined
  return {
    type: "quota.snapshot",
    provider: "codex",
    ...(typeof page.plan_type === "string" && page.plan_type ? { plan: page.plan_type.slice(0, 64) } : {}),
    windows,
    ...(balance !== undefined && balance >= 0 ? { credits: { remaining: balance, unit: "credits" as const } } : {}),
    ...(whole(available) !== undefined ? { resetCredits: { available: whole(available)!, usableNow: whole(usable) ?? 0 } } : {}),
    status: page.rate_limit?.limit_reached === true ? "rejected" : windows.some((window) => window.usedPercent >= 90) ? "warning" : "allowed",
    fetchedAt,
    source: "chatgpt usage page",
  }
}

/**
 * The account's reset credits, one by one (what Codex's reset screen and the ChatGPT app's "Usage limit resets" list): only a GET.
 * Applying one is a separate POST (`…/consume`) that MendCode never sends.
 */
export const CHATGPT_RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits"

/**
 * When each reset credit the account can still use expires (epoch ms, soonest first): `status: "available"`, not refused by the plan,
 * with a readable `expires_at`. Undefined when the answer has no list.
 */
export function chatgptResetCreditExpiries(body: unknown): number[] | undefined {
  const credits = body && typeof body === "object" ? (body as { credits?: unknown }).credits : undefined
  if (!Array.isArray(credits)) return undefined
  return credits.flatMap((credit) => {
    if (!credit || typeof credit !== "object") return []
    const entry = credit as { status?: unknown; is_supported_by_plan?: unknown; expires_at?: unknown }
    if (entry.status !== "available" || entry.is_supported_by_plan === false || typeof entry.expires_at !== "string") return []
    const at = Date.parse(entry.expires_at)
    return Number.isFinite(at) && at > 0 ? [at] : []
  }).sort((a, b) => a - b).slice(0, 16)
}

/** Reads the usage page now, and the reset credits' dates beside it; rejects when the page cannot be read or carries no window. */
export async function readChatgptUsage(input: { headers(): Promise<Record<string, string>>; fetch?: Fetch; now?: () => number; signal?: AbortSignal }): Promise<QuotaDraft> {
  const headers = await input.headers()
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const get = (url: string) => (input.fetch ?? fetch)(url, { method: "GET", headers: { ...headers, accept: "application/json" }, signal })
  // The dates are extra: a list that cannot be read leaves the count the usage page gave.
  const [response, expiries] = await Promise.all([get(CHATGPT_USAGE_URL), get(CHATGPT_RESET_CREDITS_URL).then(async (answer) => answer.ok ? chatgptResetCreditExpiries(await answer.json()) : undefined).catch(() => undefined)])
  if (!response.ok) throw new Error(`the usage page answered ${response.status}`)
  const quota = chatgptUsageQuota(await response.json(), (input.now ?? Date.now)())
  if (!quota) throw new Error("the usage page listed no window")
  if (!expiries) return quota
  return { ...quota, resetCredits: { available: quota.resetCredits?.available ?? expiries.length, usableNow: quota.resetCredits?.usableNow ?? 0, expiresAt: expiries } }
}
