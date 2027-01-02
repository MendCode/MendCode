export type PauseClock = {
  now(): number
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
}

export function createNoticeGuard() {
  const reported = new Set<string>()
  return (kind: "pause" | "headers", notify: () => void, log?: (message: string) => void) => {
    try { notify() } catch {
      if (!log || reported.has(kind)) return
      reported.add(kind)
      try { log(`[PROVIDER]: ${kind} notice failed`) } catch { reported.delete(kind) }
    }
  }
}

/** Only a temporary 429 creates state. Callers sleep independently, never behind another upload. */
export function createProviderPause(clock: PauseClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
}) {
  const deadlines = new Map<string, number>()
  const guard = createNoticeGuard()
  const scatter = () => Math.floor(Math.random() * 251)
  function remaining(key: string) {
    const until = deadlines.get(key)
    if (until === undefined) return 0
    const left = until - clock.now()
    if (left <= 0) deadlines.delete(key)
    return Math.max(0, left)
  }
  return {
    limited(key: string, ms: number) {
      const now = clock.now()
      for (const [id, until] of deadlines) if (until <= now) deadlines.delete(id)
      const until = Math.max(deadlines.get(key) ?? 0, now + ms)
      deadlines.set(key, until)
      return until - now + scatter()
    },
    wait(key: string, signal: AbortSignal, notify?: (kind: "pause", ms: number) => void, log?: (message: string) => void) {
      const delay = remaining(key)
      if (!delay) return
      return new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout>
        const abort = () => { clock.clearTimeout(timer); reject(signal.reason) }
        const sleep = (ms: number) => {
          // What is reported is what is slept, scatter included: a deadline moved by it loses nothing to the pause.
          const held = Math.min(ms + scatter(), 2_147_483_647)
          timer = clock.setTimeout(() => {
            const left = remaining(key)
            if (left) return sleep(left)
            signal.removeEventListener("abort", abort)
            resolve()
          }, held)
          guard("pause", () => notify?.("pause", held), log)
        }
        signal.throwIfAborted()
        signal.addEventListener("abort", abort, { once: true })
        sleep(delay)
      })
    },
  }
}

export const providerPause = createProviderPause()
