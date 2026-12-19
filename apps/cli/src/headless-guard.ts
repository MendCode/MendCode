/**
 * What keeps a headless client (`mendcode run`, `session send --wait` and the other one-shot commands) from outliving its
 * purpose. Loaded only by those commands; the interactive terminal never evaluates it.
 */

/** How long a headless client whose daemon went away waits for one to come back (a `daemon restart` starts the next itself). */
export const DAEMON_RETURN_MS = 30_000

/**
 * Calls `onOrphan` once the process that started this one is gone: an orphaned client must not keep waiting on a turn nobody
 * reads, nor reconnect to (and so restart) a daemon. A process started by init or a service manager (parent pid 1 from the
 * start) was never tied to a parent and is not watched. The timer does not keep the process alive.
 */
export function watchParent({ onOrphan, intervalMs = 1_000, parentPid = () => process.ppid }: { onOrphan(): void; intervalMs?: number; parentPid?(): number }) {
  const parent = parentPid()
  if (parent <= 1) return () => {}
  const timer = setInterval(() => {
    if (parentPid() === parent) return
    clearInterval(timer)
    onOrphan()
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

/**
 * A headless client never starts a daemon after it lost its own: one stopped on purpose stays stopped. It only waits for a
 * daemon someone else starts (a `daemon restart`, a terminal), up to `timeoutMs`; undefined when none came.
 */
export async function awaitDaemon<T>({ live, timeoutMs = DAEMON_RETURN_MS, pollMs = 200, now = Date.now, sleep = Bun.sleep }: { live(): Promise<T | undefined>; timeoutMs?: number; pollMs?: number; now?(): number; sleep?(ms: number): Promise<unknown> }): Promise<T | undefined> {
  const deadline = now() + timeoutMs
  for (;;) {
    const up = await live()
    if (up) return up
    if (now() >= deadline) return undefined
    await sleep(pollMs)
  }
}
