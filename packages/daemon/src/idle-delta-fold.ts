import type { Clock, TimerHandle } from "@mendcode/kernel"

/** While the user types in the terminal hosting the daemon, a step due now looks again after this long instead of running. */
export const TYPING_RETRY_MS = 200

/**
 * Deferred, bounded maintenance. A busy daemon postpones work; shutdown cancels its only timer. `delayMs` is how long an idle
 * daemon waits before a step. By default the first step is armed at once and the schedule ends when a step reports `complete`;
 * with `wake`, nothing is armed until `wake()` is called (more work arrived), so a step that has nothing to do costs nothing.
 *
 * A step runs on the thread that may also draw a terminal (solo mode), so each is kept to a few milliseconds: `againMs` is the
 * wait before the next step of unfinished work (small steps close together), `typing` holds a step back while keys arrive, and
 * `watch` names the step to the loop watch while it runs.
 */
export function createIdleDeltaFold(input: { clock: Clock; busy(): boolean; step(): { complete: boolean }; warn(error: unknown): void; delayMs?: number; onWake?: boolean; againMs?: number; typing?(): boolean; watch?(): () => void }) {
  let timer: TimerHandle | undefined
  let stopped = false
  const delayMs = input.delayMs ?? 30_000
  const againMs = input.againMs ?? 250
  const arm = (delay = delayMs) => {
    if (stopped || timer) return
    timer = input.clock.setTimer(delay, () => {
      timer = undefined
      if (stopped) return
      if (input.typing?.()) { arm(TYPING_RETRY_MS); return }
      if (input.busy()) { arm(); return }
      const done = input.watch?.()
      try { if (!input.step().complete) arm(againMs) }
      catch (error) { input.warn(error); arm() }
      finally { done?.() }
    })
  }
  if (!input.onWake) arm()
  return {
    wake() { arm() },
    dispose() { stopped = true; timer?.cancel(); timer = undefined },
  }
}
