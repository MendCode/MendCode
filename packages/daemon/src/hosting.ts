/**
 * How `./main` runs when another program hosts the daemon in its own process (the terminal's solo mode, docs/design/memory-single-process.md).
 * Set before importing `./main`; a daemon started as the `__daemon` process leaves it untouched and behaves as before: it reads
 * `process.argv`, prints its ready line, owns SIGINT/SIGTERM and exits when it is asked to shut down.
 */
export type Hosting = {
  active: boolean
  /** The daemon's flags (`--dir`, `--cwd`, `--engine`, ...) in place of `process.argv`. */
  argv?: string[]
  /** Where the daemon's own log lines go: a hosted process owns the terminal, so they must not reach stderr. */
  log?: (level: "info" | "warn" | "error", message: string) => void
  /** The daemon accepted `daemon.shutdown` and released everything it owned; the host decides what the process does next. */
  onStopped?: () => void
  /** `performance.now()` of the last key the hosting terminal read: background work waits while keys arrive (`yieldToKeys`). */
  inputAt?: number | undefined
}

export const hosting: Hosting = { active: false }

/** Background work holds off this long after a key of the hosting terminal: long enough to cover the key's echo and the next key of a word. */
export const TYPING_REST_MS = 150
/** The longest one `yieldToKeys` waits for the keys to rest: background work is slowed by typing, never stopped by it. */
const TYPING_WAIT_MAX_MS = 1_000

/** True while the terminal that hosts this daemon is being typed in. */
export function typing(now = performance.now()) {
  return hosting.inputAt !== undefined && now - hosting.inputAt < TYPING_REST_MS
}

/** One turn of the event loop: a key, a frame or a socket that waits runs before the next slice of long work. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/**
 * Between two slices of background work (pruning, copying a hub chat): a turn of the event loop, and while the user types in
 * the terminal hosting this daemon, a wait for the keys to rest (at most a second), so the typing is echoed first.
 */
export async function yieldToKeys() {
  await breathe()
  const until = performance.now() + TYPING_WAIT_MAX_MS
  while (typing() && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, TYPING_REST_MS / 3))
}

/** A warning for whoever runs the daemon: its log when a terminal hosts it (that terminal's screen is the chat), stderr otherwise. */
export function warnLine(message: string) {
  if (hosting.log) hosting.log("warn", message)
  else process.stderr.write(`${message}\n`)
}
