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

/** The least time between two frames that answer keys: a key's echo goes out at once, a burst of keys is drawn at most every this many ms. */
export const INPUT_FRAME_GAP_MS = 8
/** How long after a key frames count as its echo: the key's handler may wait on the daemon before it asks for its frame. */
export const INPUT_WINDOW_MS = 50

/** A frame scheduler; `input()` says a key just arrived, so the frames asked for next are its echo and go out first. */
export type FrameSchedule = ((fn: () => void) => void) & { input?(): void }

/**
 * The default frame scheduler: every request until the frame runs joins one frame (a function asked for twice runs once), and a
 * frame is never closer than `FRAME_GAP_MS` to the one before, or than `FRAME_SHARE` times what the recent frames cost, up to
 * `FRAME_GAP_MAX_MS`. Deltas that arrive between two frames are drawn together by the second.
 *
 * Keys come first: after `input()` a frame waits neither the short beat nor the stream's gap, only `INPUT_FRAME_GAP_MS` since the
 * last frame, and a frame already waiting for its turn is moved up. Typing echoes at once while output streams or a game animates.
 */
export function pacedFrames(clock: () => number = () => performance.now()): FrameSchedule {
  let last = -Infinity
  /** What a frame costs, smoothed over the last few so one slow frame does not hold the next ones back. */
  let cost = 0
  let pending: Set<() => void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = Infinity
  let inputUntil = -Infinity
  const gap = () => Math.min(FRAME_GAP_MAX_MS, Math.max(FRAME_GAP_MS, cost * FRAME_SHARE))
  const draw = () => {
    const run = pending!
    pending = undefined
    timer = undefined
    due = Infinity
    last = clock()
    for (const each of run) each()
    cost = cost * 0.75 + (clock() - last) * 0.25
  }
  const arm = (wait: number) => {
    if (timer !== undefined) clearTimeout(timer)
    due = clock() + wait
    timer = setTimeout(draw, wait)
  }
  const inputWait = () => Math.max(0, last + INPUT_FRAME_GAP_MS - clock())
  const schedule: FrameSchedule = (fn) => {
    const echo = clock() < inputUntil
    if (pending) {
      pending.add(fn)
      // A key arrived while a stream's frame waits its gap: that frame carries the echo, so it goes out now.
      if (echo && due - clock() > inputWait()) arm(inputWait())
      return
    }
    pending = new Set([fn])
    arm(echo ? inputWait() : Math.max(FRAME_WAIT_MS, last + gap() - clock()))
  }
  schedule.input = () => {
    inputUntil = clock() + INPUT_WINDOW_MS
    if (pending && due - clock() > inputWait()) arm(inputWait())
  }
  return schedule
}

/**
 * The first call goes out at once. After idle, allow one earlier follow-up to catch siblings launched together;
 * sustained changes still fold into one refresh per gap.
 * For a list asked again on every change of something that changes many times a second.
 */
export function paced(run: () => void, gapMs: number = REFRESH_GAP_MS, clock: () => number = () => performance.now(), firstGapMs = gapMs): () => void {
  let last = -Infinity
  let gap = gapMs
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    if (timer) return
    const now = clock()
    const wait = last + gap - now
    if (wait <= 0) {
      gap = now - last >= 2 * gapMs ? firstGapMs : gapMs
      last = now
      run()
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      gap = gapMs
      last = clock()
      run()
    }, wait)
    timer.unref?.()
  }
}
