/**
 * A terminal's reply (a pixel size `Esc [ 4 ; h ; w t`, a colour, a device report) is one write, but a read can end inside it. A read
 * that ends on `Esc` or `Esc [` would be taken for the Esc key, which cancels a turn, and the rest of the reply for typed text. So a
 * read ending on one of those is held back briefly: the next read within the window continues it, and only silence makes it the key.
 *
 * The window runs from the moment the bytes arrived. A loop that was blocked (a long frame) runs its timers before it reads its input,
 * so a timer that fires late means bytes may be waiting unread: the window starts over instead of ending the hold.
 */
export const ESCAPE_HOLD_MS = 30
/** A timer this much later than due means the loop was blocked. */
const LAG_SLACK_MS = 15
/** A blocked loop restarts the window at most this many times, so a real Esc is never held for long. */
const MAX_RESTARTS = 4

/** Trailing `Esc`, `Esc [`, `Esc ]` or `Esc O` of a read. */
const TRAILING = /\x1b[[\]O]?$/
/** What can follow a lone Esc inside a terminal reply: a CSI, OSC, DCS, APC or PM introducer, or the `\` that ends a string. */
const CONTINUES_LONE = /^[[\]OP_^\\]/

export function createEscapeHold(input: {
  deliver: (text: string) => void
  holdMs?: number
  now?: () => number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}) {
  const { deliver, holdMs = ESCAPE_HOLD_MS, now = () => performance.now(), setTimer = (callback, ms) => setTimeout(callback, ms), clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) } = input
  let held = ""
  let timer: unknown
  let due = 0
  let restarts = 0

  function arm() {
    due = now() + holdMs
    timer = setTimer(fire, holdMs)
  }

  function fire() {
    timer = undefined
    if (now() - due > LAG_SLACK_MS && restarts < MAX_RESTARTS) {
      restarts++
      arm()
      return
    }
    release()
  }

  function release() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    restarts = 0
    const text = held
    held = ""
    if (text) deliver(text)
  }

  return {
    /** The text of one stdin read: delivered whole, or minus a trailing `Esc` / `Esc [` held for the next read. */
    feed(text: string) {
      let data = text
      if (held) {
        if (held === "\x1b" && !CONTINUES_LONE.test(data)) release()
        else {
          if (timer !== undefined) clearTimer(timer)
          timer = undefined
          restarts = 0
          data = held + data
          held = ""
        }
      }
      const tail = TRAILING.exec(data)
      if (!tail) return deliver(data)
      held = tail[0]
      const before = data.slice(0, tail.index)
      if (before) deliver(before)
      arm()
    },
    /** Ends the hold now: the held bytes are delivered as they are. */
    flush: release,
  }
}
