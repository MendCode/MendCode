import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { CHATGPT_RESET_CREDITS_URL, CHATGPT_USAGE_URL, chatgptResetCreditExpiries, chatgptUsageQuota, readChatgptUsage } from "../src/chatgpt-usage"

const NOW = 1_797_043_600_000
/** The usage page's shape as the subscription backend answers it (values made up). */
const page = (patch: Record<string, unknown> = {}) => ({
  plan_type: "pro",
  rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 56, limit_window_seconds: 604_800, reset_after_seconds: 450_591, reset_at: 1_797_494_447 }, secondary_window: null },
  code_review_rate_limit: null,
  credits: { has_credits: true, unlimited: false, balance: "1234.5000000000" },
  promo: null,
  rate_limit_reset_credits: { available_count: 2, applicable_available_count: 0 },
  ...patch,
})

describe("ChatGPT's usage page as a quota reading (free: no model call)", () => {
  test("the windows, the credits and the early resets the account holds, in the same shape as the response headers", () => {
    expect(chatgptUsageQuota(page(), NOW)).toEqual({
      type: "quota.snapshot",
      provider: "codex",
      plan: "pro",
      windows: [{ id: "primary", label: "7d", usedPercent: 56, windowMinutes: 10_080, resetsAt: 1_797_494_447_000 }],
      credits: { remaining: 1234.5, unit: "credits" },
      resetCredits: { available: 2, usableNow: 0 },
      status: "allowed",
      fetchedAt: NOW,
      source: "chatgpt usage page",
    })
  })

  test("what the page does not say stays absent: a null window, unlimited credits, no reset credits; a reached limit is rejected", () => {
    const quota = chatgptUsageQuota(page({
      rate_limit: { limit_reached: true, primary_window: { used_percent: 100, limit_window_seconds: 18_000, reset_after_seconds: 600 }, secondary_window: { used_percent: 30, limit_window_seconds: 604_800 } },
      credits: { has_credits: true, unlimited: true, balance: "0" },
      rate_limit_reset_credits: null,
    }), NOW)!
    expect(quota.windows).toEqual([
      { id: "primary", label: "5h", usedPercent: 100, windowMinutes: 300, resetsAt: NOW + 600_000 },
      { id: "secondary", label: "7d", usedPercent: 30, windowMinutes: 10_080 },
    ])
    expect(quota).not.toHaveProperty("credits")
    expect(quota).not.toHaveProperty("resetCredits")
    expect(quota.status).toBe("rejected")
    expect(chatgptUsageQuota(page({ rate_limit: { primary_window: null, secondary_window: null } }), NOW)).toBeUndefined()
    expect(chatgptUsageQuota("junk", NOW)).toBeUndefined()
  })

  test("reading it sends the login's headers to the usage page and fails plainly on an error answer", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = []
    const answers = [new Response(JSON.stringify(page())), new Response("{}", { status: 401 })]
    const fetcher = async (url: string, init?: RequestInit) => {
      if (url === CHATGPT_RESET_CREDITS_URL) return new Response("{}", { status: 404 })
      calls.push({ url, headers: init?.headers as Record<string, string> })
      return answers.shift()!
    }
    const quota = await readChatgptUsage({ headers: async () => ({ authorization: "Bearer t", "chatgpt-account-id": "acct" }), fetch: fetcher, now: () => NOW })
    expect(quota.windows[0]!.usedPercent).toBe(56)
    expect(calls[0]).toMatchObject({ url: CHATGPT_USAGE_URL, headers: { authorization: "Bearer t", "chatgpt-account-id": "acct" } })
    await expect(readChatgptUsage({ headers: async () => ({}), fetch: fetcher })).rejects.toThrow("the usage page answered 401")
  })
})

describe("the reset credits' dates (a GET only: a reset is never applied)", () => {
  const credit = (patch: Record<string, unknown>) => ({ id: "c", reset_type: "codex_rate_limits", is_supported_by_plan: true, status: "available", granted_at: "2026-11-12T22:28:32.570193Z", expires_at: "2026-12-12T22:28:32.570193Z", title: "Full reset", ...patch })
  const list = { credits: [credit({ expires_at: "2026-12-26T06:01:47.624120Z" }), credit({}), credit({ status: "redeemed", expires_at: "2026-12-20T00:00:00Z" }), credit({ is_supported_by_plan: false, expires_at: "2026-12-21T00:00:00Z" }), credit({ expires_at: null })], available_count: 2 }

  test("only available credits the plan takes, soonest first", () => {
    expect(chatgptResetCreditExpiries(list)).toEqual([Date.parse("2026-12-12T22:28:32.570Z"), Date.parse("2026-12-26T06:01:47.624Z")])
    expect(chatgptResetCreditExpiries({ available_count: 2 })).toBeUndefined()
    expect(chatgptResetCreditExpiries({ credits: [] })).toEqual([])
  })

  test("the read asks the usage page and the credits list with GET, never the consume endpoint, and keeps the page's count when the list fails", async () => {
    const calls: Array<{ url: string; method?: string }> = []
    let listAnswer: Response | Error = new Response(JSON.stringify(list))
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.method ? { method: init.method } : {}) })
      if (url === CHATGPT_RESET_CREDITS_URL) { if (listAnswer instanceof Error) throw listAnswer; return listAnswer }
      return new Response(JSON.stringify(page()))
    }
    const quota = await readChatgptUsage({ headers: async () => ({ authorization: "Bearer t" }), fetch: fetcher, now: () => NOW })
    expect(quota.resetCredits).toEqual({ available: 2, usableNow: 0, expiresAt: [Date.parse("2026-12-12T22:28:32.570Z"), Date.parse("2026-12-26T06:01:47.624Z")] })
    expect(calls.every((call) => call.method === "GET" && !call.url.includes("consume"))).toBe(true)
    // A credit without a date counts: the page's count stays, whatever dates can be listed.
    listAnswer = new Response(JSON.stringify({ credits: [credit({ expires_at: null }), credit({})] }))
    expect((await readChatgptUsage({ headers: async () => ({}), fetch: fetcher, now: () => NOW })).resetCredits).toMatchObject({ available: 2, expiresAt: [Date.parse("2026-12-12T22:28:32.570Z")] })
    listAnswer = new Error("offline")
    expect((await readChatgptUsage({ headers: async () => ({}), fetch: fetcher, now: () => NOW })).resetCredits).toEqual({ available: 2, usableNow: 0 })
    expect(readFileSync(path.join(import.meta.dir, "../src/chatgpt-usage.ts"), "utf8")).not.toMatch(/method:\s*"POST"/)
  })
})
