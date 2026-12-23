import { describe, expect, test } from "bun:test"
import { RetryableProviderError } from "@mendcode/engine-native"
import { dreamAlert, dreamAlertField, isTransientProviderError, retryDreamCall } from "../src/dream-retry"

const connect = () => new RetryableProviderError("[PROVIDER]: chatgpt Unable to connect", undefined, "network")
const stalled = () => new RetryableProviderError("[PROVIDER]: chatgpt no data for 120s, stream stalled", undefined, "network")
const server = () => new RetryableProviderError("[PROVIDER]: chatgpt 503 Service Unavailable")

function scripted(outcomes: Array<Error | string>) {
  let calls = 0
  return { call: async () => { const next = outcomes[calls++]!; if (next instanceof Error) throw next; return next }, calls: () => calls }
}

describe("retryDreamCall", () => {
  test("a connect failure, a stall and a 5xx are tried again with growing waits until the call succeeds", async () => {
    const waits: number[] = []
    const run = scripted([connect(), stalled(), "{}"])
    const attempts: number[][] = []
    const value = await retryDreamCall({ call: run.call, signal: new AbortController().signal, sleep: async (ms) => void waits.push(ms), onAttempt: (n, ms) => attempts.push(ms === undefined ? [n] : [n, ms]) })
    expect(attempts).toEqual([[1], [2, 30000], [2], [3, 120000], [3]])
    expect(value).toBe("{}")
    expect(run.calls()).toBe(3)
    expect(waits).toEqual([30_000, 120_000])
    const again = scripted([server(), "ok"])
    expect(await retryDreamCall({ call: again.call, signal: new AbortController().signal, sleep: async () => {} })).toBe("ok")
  })
  test("a plain network error without the retryable wrapper counts as transient", () => {
    expect(isTransientProviderError(Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ConnectionRefused" }))).toBe(true)
  })
  test("an auth failure or a 4xx answer is never retried", async () => {
    for (const message of ["[AUTH]: chatgpt login expired", "[PROVIDER]: chatgpt 401 Unauthorized", "[PROVIDER]: chatgpt 400 Bad Request", "[PROVIDER]: chatgpt 429 usage_limit_reached"]) {
      const run = scripted([new Error(message), "never"])
      await expect(retryDreamCall({ call: run.call, signal: new AbortController().signal, sleep: async () => { throw new Error("must not wait") } })).rejects.toThrow(message)
      expect(run.calls()).toBe(1)
    }
  })
  test("after the last try the error says how many tries were made, and no more are made", async () => {
    const run = scripted([connect(), connect(), connect(), "never"])
    await expect(retryDreamCall({ call: run.call, signal: new AbortController().signal, sleep: async () => {} })).rejects.toThrow("[PROVIDER]: chatgpt Unable to connect (after 3 tries)")
    expect(run.calls()).toBe(3)
  })
  test("a cancelled run stops at once instead of waiting", async () => {
    const controller = new AbortController()
    const run = scripted([connect(), "never"])
    await expect(retryDreamCall({ call: run.call, signal: controller.signal, sleep: async () => controller.abort() })).rejects.toThrow("Unable to connect")
    expect(run.calls()).toBe(1)
  })
})

describe("dreamAlert", () => {
  const run = (runId: number, status: "running" | "done" | "skipped" | "failed", error?: string) => ({ runId, status, startedAt: runId * 10, endedAt: runId * 10 + 1, ...(error ? { error } : {}) })
  test("the newest run failing after its tries is reported; a later success clears it", () => {
    const failed = [run(2, "failed", "[PROVIDER]: chatgpt Unable to connect (after 3 tries)"), run(1, "done")]
    expect(dreamAlert(failed)).toEqual({ at: 21, error: "[PROVIDER]: chatgpt Unable to connect (after 3 tries)" })
    expect(dreamAlertField(failed)).toEqual({ dreamAlert: { at: 21, error: "[PROVIDER]: chatgpt Unable to connect (after 3 tries)" } })
    expect(dreamAlert([run(3, "done"), ...failed])).toBeUndefined()
    expect(dreamAlertField([run(3, "skipped"), ...failed])).toEqual({})
  })
  test("a run still running or cut short by a stop is not an alert", () => {
    expect(dreamAlert([run(3, "running"), run(2, "done")])).toBeUndefined()
    expect(dreamAlert([run(2, "failed", "Interrupted: the daemon stopped")])).toBeUndefined()
    expect(dreamAlert([])).toBeUndefined()
  })
})
