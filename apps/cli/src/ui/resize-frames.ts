/** Frames drawn while the window is dragged are at least this far apart (60 a second). */
export const RESIZE_FRAME_MS = 16

/**
 * Paces the frames of a window being dragged. The first size is drawn at once; sizes that arrive before the next frame is due share
 * one frame, drawn with the newest of them, so the last size is always shown and a slow frame (a long chat) never queues others behind
 * it. A frame waits at least as long as the last one took to draw, which leaves the thread free for keys and streamed text.
 */
export function createResizeFrames({ draw, now = () => performance.now(), later = (run, ms) => void setTimeout(run, ms) }: { draw: () => void; now?: () => number; later?: (run: () => void, ms: number) => void }) {
  let due = -Infinity
  let pending = false
  function run() {
    pending = false
    const began = now()
    try {
      draw()
    } finally {
      const ended = now()
      due = Math.max(began + RESIZE_FRAME_MS, ended + (ended - began))
    }
  }
  return {
    /** The window has a new size: draws now, or once when the next frame is due. */
    request() {
      if (pending) return
      const wait = due - now()
      if (wait <= 0) return run()
      pending = true
      later(run, wait)
    },
  }
}
