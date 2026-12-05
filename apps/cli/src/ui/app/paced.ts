/** The least time between two frames while output streams: 30 a second reads as live text, and a whole-screen frame costs a few ms. */
export const FRAME_GAP_MS = 33
/** A frame asked for after a rest still goes out after this short wait, so a key press answers as fast as before. */
const FRAME_WAIT_MS = 16
/** The least time between two asks of the daemon for the same list when its changes arrive as a stream (sub-agents at work). */
export const REFRESH_GAP_MS = 300

/**
 * A frame may take at most this share of the time: one that costs more (a wide terminal with panels, a slow machine) waits
 * longer before the next, so drawing a stream never takes more than about a sixth of a core, whatever the screen.
 */
export const FRAME_SHARE = 6
/** The longest gap the frame budget stretches to while output streams: 20 frames a second still reads as live text. */
export const FRAME_GAP_MAX_MS = 50

/**
 * The default frame scheduler: every request until the frame runs joins one frame (a function asked for twice runs once), and a
 * frame is never closer than `FRAME_GAP_MS` to the one before, or than `FRAME_SHARE` times what the recent frames cost, up to
 * `FRAME_GAP_MAX_MS`. Deltas that arrive between two frames are drawn together by the second.
 */
export function pacedFrames(clock: () => number = () => performance.now()): (fn: () => void) => void {
  let last = -Infinity
  /** What a frame costs, smoothed over the last few so one slow frame does not hold the next ones back. */
  let cost = 0
  let pending: Set<() => void> | undefined
  const gap = () => Math.min(FRAME_GAP_MAX_MS, Math.max(FRAME_GAP_MS, cost * FRAME_SHARE))
  return (fn) => {
    if (pending) {
      pending.add(fn)
      return
    }
    pending = new Set([fn])
    const wait = Math.max(FRAME_WAIT_MS, last + gap() - clock())
    void setTimeout(() => {
      const run = pending!
      pending = undefined
      last = clock()
      for (const each of run) each()
      cost = cost * 0.75 + (clock() - last) * 0.25
    }, wait)
  }
}

/**
 * `run` at most once per `gapMs`: the first call goes out at once, calls inside the gap fold into one that follows when it ends.
 * For a list asked again on every change of something that changes many times a second.
 */
export function paced(run: () => void, gapMs: number = REFRESH_GAP_MS, clock: () => number = () => performance.now()): () => void {
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    if (timer) return
    const wait = last + gapMs - clock()
    if (wait <= 0) {
      last = clock()
      run()
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      last = clock()
      run()
    }, wait)
    timer.unref?.()
  }
}
