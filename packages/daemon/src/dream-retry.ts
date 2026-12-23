import { isNetworkError, RetryableProviderError } from "@mendcode/engine-native"
import type { DreamRun } from "@mendcode/protocol"

/**
 * Tries of one Dream model call, and the waits between them (30 s, then 2 min). The completion already retries a dropped
 * request for about 30 s (completion-retry.ts); this layer rides out an outage that lasts minutes, so a nightly run that
 * meets one is not lost. Bounded: three tries in all, never open-ended.
 */
export const DREAM_CALL_TRIES = 3
export const DREAM_CALL_WAITS_MS = [30_000, 120_000]

/** A failure that passes by itself: no connection, a stalled or unfinished stream, a 5xx, a 429 without a quota marker. Auth and other 4xx answers are not. */
export function isTransientProviderError(error: unknown): boolean {
  return error instanceof RetryableProviderError || isNetworkError(error)
}

function abortableSleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => (clearTimeout(timer), signal.removeEventListener("abort", done), resolve())
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

/**
 * Runs one Dream model call, trying again after a transient failure. The sleep lives only inside a running Dream job, so
 * nothing is scheduled at start-up. The error after the last try says how many tries were made, which the run record and
 * the "dream failed" notice then show.
 */
export async function retryDreamCall<T>(input: {
  call: () => Promise<T>
  signal: AbortSignal
  tries?: number
  onAttempt?: (attempt: number, waitMs?: number) => void
  waitsMs?: readonly number[]
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}): Promise<T> {
  const { call, signal, tries = DREAM_CALL_TRIES, waitsMs = DREAM_CALL_WAITS_MS, sleep = abortableSleep } = input
  for (let attempt = 1; ; attempt++) {
    try {
      input.onAttempt?.(attempt)
      return await call()
    } catch (error) {
      if (signal.aborted || !isTransientProviderError(error)) throw error
      if (attempt >= tries) {
        const message = error instanceof Error ? error.message : String(error)
        throw tries > 1 ? new Error(`${message} (after ${tries} tries)`, { cause: error }) : error
      }
      const wait = waitsMs[Math.min(attempt - 1, waitsMs.length - 1)] ?? 0
      input.onAttempt?.(attempt + 1, wait)
      await sleep(wait, signal)
      if (signal.aborted) throw error
    }
  }
}

/**
 * The failure `memory status` shows: the project's newest finished Dream run, only when it failed (not when a stop cut it short).
 * A later run that succeeds or is skipped clears it, so it is shown while it is true and never added to a log.
 */
export function dreamAlert(runs: ReadonlyArray<Pick<DreamRun, "runId" | "status" | "error" | "endedAt" | "startedAt">>, interruptedPrefix = "Interrupted"): { at: number; error: string } | undefined {
  const last = runs.filter((run) => run.status !== "running").sort((a, b) => b.runId - a.runId)[0]
  if (!last || last.status !== "failed" || last.error?.startsWith(interruptedPrefix)) return undefined
  return { at: last.endedAt ?? last.startedAt, error: last.error ?? "Dream failed" }
}

/** `{ dreamAlert }` for a status result, or nothing when the newest run did not fail. */
export function dreamAlertField(runs: Parameters<typeof dreamAlert>[0]): { dreamAlert?: { at: number; error: string } } {
  const alert = dreamAlert(runs)
  return alert ? { dreamAlert: alert } : {}
}
