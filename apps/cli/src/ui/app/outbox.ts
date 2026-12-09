import type { CommandInput } from "@mendcode/client"

/**
 * Messages that could not reach the daemon because the link was down (a reply that never came, a closed connection).
 * Each is kept once, with the `clientRequestId` it was first sent under, and sent again when the connection returns or
 * after a growing pause. The daemon answers a repeated `clientRequestId` with the first answer, so a message it did
 * receive but could not confirm is never queued twice.
 */

type SendReply = { ok: true; result?: Record<string, unknown> | undefined } | { ok: false; error: { message: string } }

export type OutboxEntry = {
  sessionId: string
  /** The `user.submit` as first sent, `clientRequestId` included. */
  command: CommandInput
  text: string
}

/** Failures that say the link was down, not that the daemon refused the message. */
const LINK_DOWN = /^\[CLIENT\]: (?:no reply to |connection closed|not connected)/

export function linkDown(message: string): boolean {
  return LINK_DOWN.test(message)
}

export const OUTBOX_NOTICE = "offline · will send when reconnected"
/** Pauses between retries while the connection looks up but the daemon does not answer; the last one repeats. */
export const OUTBOX_RETRY_MS = [3_000, 8_000, 20_000, 45_000] as const

export function createOutbox({ send, connected, changed, sent, refused, setTimer = (run, ms) => setTimeout(run, ms), clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) }: {
  send(command: CommandInput): Promise<SendReply>
  connected(): boolean
  /** The entries held changed: the screen shows them. */
  changed(entries: readonly OutboxEntry[]): void
  /** An entry went through. */
  sent(entry: OutboxEntry, reply: SendReply): void
  /** The daemon answered with a refusal: the entry leaves the outbox and the caller keeps its text. */
  refused(entry: OutboxEntry, message: string): void
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}) {
  const entries: OutboxEntry[] = []
  let timer: unknown
  let attempt = 0
  let flushing = false

  const schedule = () => {
    if (timer !== undefined || entries.length === 0) return
    const wait = OUTBOX_RETRY_MS[Math.min(attempt, OUTBOX_RETRY_MS.length - 1)]!
    attempt++
    timer = setTimer(() => { timer = undefined; void flush() }, wait)
  }

  async function flush() {
    if (flushing) return
    flushing = true
    try {
      while (entries.length > 0) {
        const entry = entries[0]!
        if (!connected()) break
        const reply = await send(entry.command)
        if (reply.ok) { entries.shift(); changed(entries); sent(entry, reply); continue }
        if (linkDown(reply.error.message)) break
        entries.shift()
        changed(entries)
        refused(entry, reply.error.message)
      }
    } finally { flushing = false }
    if (entries.length === 0) { attempt = 0; return }
    schedule()
  }

  return {
    /** Keeps `entry` to send later; it is tried again at once when the connection is up. */
    hold(entry: OutboxEntry) {
      entries.push(entry)
      changed(entries)
      schedule()
    },
    /** The connection came back: everything held goes out now, in order. */
    reconnected() {
      if (timer !== undefined) { clearTimer(timer); timer = undefined }
      attempt = 0
      return flush()
    },
    count: () => entries.length,
    entries: () => entries as readonly OutboxEntry[],
    dispose() {
      if (timer !== undefined) clearTimer(timer)
      timer = undefined
      entries.length = 0
    },
  }
}
