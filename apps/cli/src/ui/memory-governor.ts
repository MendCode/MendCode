/**
 * Keeps the client's resident memory near what it really holds. A frame builds a few hundred KB of short-lived rows,
 * spans and strings; the runtime collects them late, so the process asks the OS for fresh pages until a collection runs
 * (about 45 MB over the first hundred frames, 25 to 40 MB more after scrolling a long history: docs/performance.md).
 * A full collection every few frames costs about 2 ms on a client heap of 10 to 25 MB and keeps the process reusing the
 * pages it has.
 */
export const FRAMES_PER_COLLECTION = 8

/**
 * The first frames build the screen (home, panels, catalogs) and leave the most garbage of the session; collecting every
 * `STARTUP_FRAMES_PER_COLLECTION` of them keeps the start peak, and with it the resident size of an idle prompt, about
 * 5 MB lower, for a dozen 2 ms collections at a time nothing streams.
 */
export const STARTUP_FRAMES = 24
export const STARTUP_FRAMES_PER_COLLECTION = 2

/**
 * A collection is never run within this long of a key: with the daemon in the same process the heap is the daemon's too, and a
 * full collection of it takes tens of milliseconds that the next key's echo would wait for. The one that is due runs once the
 * keys rest this long (a timer), or at the first frame after that.
 */
export const INPUT_QUIET_MS = 400

/**
 * Keys that never rest (a held key, scrolling a long history) still get a full collection after this many skipped ones, so
 * the process does not grow for as long as they last: one pause every few intervals instead of one every interval.
 */
export const MAX_SKIPPED_COLLECTIONS = 3

/**
 * While the window is dragged every frame lays the whole chat out again and leaves far more garbage than a normal one. Every this many of
 * them ask for an asynchronous collection, so the process reuses its pages, and only every second one counts towards the next full
 * collection: a drag over a long chat peaks lower and takes less CPU than with full collections alone.
 */
export const RESIZED_FRAMES_PER_NUDGE = 4

export type MemoryGovernor = { /** `resized`: the frame laid everything out again for another window size. */ frame(resized?: boolean): void; /** A key arrived: a due collection waits until the keys rest. */ noteInput(): void; dispose(): void }

/**
 * While keys arrive the due full collection waits, but frames keep leaving garbage: an asynchronous collection request
 * (microseconds on the thread) keeps the process reusing its pages instead of growing until the keys rest.
 */
function runtimeNudge() {
  if (typeof Bun !== "undefined") Bun.gc(false)
}

function runtimeCollect() {
  if (typeof Bun !== "undefined") Bun.gc(true)
}

/**
 * Hands the pages a collection freed back to the system. Only the start-up collections do it: that is where the peak that sets the
 * prompt's resident size builds (2 MB lower at the prompt, 4 MB lower peak, 3 MB lower after a first turn). Doing it after every
 * collection of a turn as well gained 1 MB more for about a third more CPU on the allocator's scavenging thread while the turn ran.
 */
function runtimeRelease() {
  if (typeof Bun !== "undefined") Bun.shrink()
}

/** A collection that costs more than this stretches the wait to the next one in proportion (the design point above is 2 ms). */
export const COLLECTION_BUDGET_MS = 4

/**
 * Counts drawn frames and collects every `every` of them. `every` of 0 turns it off (`MENDCODE_GC_FRAMES=0`); `collect`
 * is replaceable so tests can watch the schedule without running a collection.
 *
 * A full collection costs time in proportion to the heap, and the interval above assumes a 10 to 25 MB client. When one takes
 * `ms` milliseconds the next waits `every * ceil(ms / COLLECTION_BUDGET_MS)` frames, so a heap that grew (a long history, a
 * large transcript, a test process holding hundreds of files) pays a bounded share of the frames instead of a stall every
 * `every` of them: a 250 ms collection once stretched a 100-frame test to 8 s, and past the 15 s limit on a CI runner.
 */
export function createMemoryGovernor(options: { every?: number; startupFrames?: number; collect?: () => void; release?: () => void; now?: () => number; later?: (run: () => void, ms: number) => () => void; nudge?: () => void } = {}): MemoryGovernor {
  const every = options.every ?? FRAMES_PER_COLLECTION
  const startupFrames = options.startupFrames ?? STARTUP_FRAMES
  const collect = options.collect ?? runtimeCollect
  const release = options.release ?? runtimeRelease
  const now = options.now ?? (() => performance.now())
  const later = options.later ?? unrefTimer
  const nudge = options.nudge ?? runtimeNudge
  const intervalAt = (drawn: number) => drawn < startupFrames ? Math.min(every, STARTUP_FRAMES_PER_COLLECTION) : every
  let frames = 0
  let drawn = 0
  let resizes = 0
  let wait = intervalAt(0)
  let lastInput = -Infinity
  let skipped = 0
  let deferred: (() => void) | undefined
  const typing = () => now() - lastInput < INPUT_QUIET_MS
  function run() {
    deferred?.()
    deferred = undefined
    frames = 0
    skipped = 0
    const started = now()
    collect()
    if (drawn <= startupFrames) release()
    wait = intervalAt(drawn) * Math.max(1, Math.ceil((now() - started) / COLLECTION_BUDGET_MS))
  }
  /** The due collection waits for the keys to rest; a key meanwhile moves it on again. */
  function defer() {
    if (deferred) return
    deferred = later(() => {
      deferred = undefined
      if (typing()) return defer()
      run()
    }, Math.max(1, lastInput + INPUT_QUIET_MS - now()))
  }
  return {
    frame(resized = false) {
      drawn++
      if (resized && every > 0) {
        if (++resizes % RESIZED_FRAMES_PER_NUDGE === 0) nudge()
        if (resizes % 2) return
      }
      if (every <= 0 || ++frames < wait) return
      if (typing() && skipped < MAX_SKIPPED_COLLECTIONS) {
        skipped++
        frames = 0
        nudge()
        return defer()
      }
      run()
    },
    noteInput() { lastInput = now() },
    dispose() { deferred?.(); deferred = undefined },
  }
}

function unrefTimer(run: () => void, ms: number) {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/** `MENDCODE_GC_FRAMES`: a whole number of frames between collections, 0 for never; anything else keeps the default. */
export function framesPerCollection(env: Record<string, string | undefined>) {
  const value = env.MENDCODE_GC_FRAMES
  if (value === undefined || !/^\d{1,4}$/.test(value)) return FRAMES_PER_COLLECTION
  return Number(value)
}
