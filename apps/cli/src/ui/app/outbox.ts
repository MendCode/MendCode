import type { CommandInput } from "@mendcode/client"

/**
 * Messages that have not reached the machine that runs their chat yet: the link to this machine's daemon was down (a reply that
 * never came, a closed connection), or the daemon holds the message because the hub that runs the chat is out of reach. Each is kept
 * once, shown as waiting, with the `clientRequestId` it was first sent under, and sent again (asked about again) until there is an
 * answer. The daemon answers a repeated `clientRequestId` with what became of the first send, so a message is never queued twice and
 * never leaves the screen without an answer: it is delivered, or it is refused and comes back to the prompt with the reason. The
 * messages of one chat go in order; a chat whose hub is out of reach does not hold back the others.
 */

type SendReply = { ok: true; result?: Record<string, unknown> | undefined } | { ok: false; error: { message: string } }

export type OutboxEntry = {
  sessionId: string
  /** The `user.submit` as first sent, `clientRequestId` included. */
  command: CommandInput
  /** The row's preview. */
  text: string
  /** What was typed, whole: it goes back into the prompt when the message is refused. */
  typed?: string
  /** The text with the comments sent along with it, when it had some. */
  whole?: string
  /** Puts the message back into the empty prompt as it was composed: text, pastes, files and images. */
  restore?(): void
  /** Undoes what holding the message took as sent: its comments and the editor selection wait for the next message again. False when the comments found no room. */
  unsent?(): boolean
  /** Shown in the chat as sent (a chat another machine runs), under this key: no waiting row of its own, the message says it waits. */
  inChat?: { transcript: Pick<import("../../view/transcript").Transcript, "sending">; key: string }
}

/** Failures that say the link was down, not that the daemon refused the message. */
const LINK_DOWN = /^\[CLIENT\]: (?:no reply to |connection closed|not connected)/

export function linkDown(message: string): boolean {
  return LINK_DOWN.test(message)
}

/** The daemon took the message but holds it: the machine that runs the chat is out of reach, and it is sent when that is back. */
export function heldForHub(reply: SendReply): boolean {
  return reply.ok && reply.result?.held === true
}

/** The line under a message that did not go: the refusal without its `[TAG]: ` prefix. */
export function notSent(message: string): string {
  return `not sent · ${message.replace(/^\[[A-Z_]+\]:\s*/, "")}`
}

export const OUTBOX_NOTICE ="offline · will send when reconnected"
export const OUTBOX_HUB_NOTICE = "the machine that runs this chat is out of reach · will send when it is back"
/** Pauses between retries while the connection looks up but the daemon does not answer; the last one repeats. */
export const OUTBOX_RETRY_MS = [3_000, 8_000, 20_000, 45_000] as const
/** How often a message the daemon holds for the hub is asked about: a local question, so the row goes soon after it was delivered. */
export const OUTBOX_HUB_RETRY_MS = 2_000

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
  /** What is left waits on a hub (the daemon holds it), not on this machine's daemon. */
  let hubWait = false

  const schedule = () => {
    if (timer !== undefined || entries.length === 0) return
    const wait = hubWait ? OUTBOX_HUB_RETRY_MS : OUTBOX_RETRY_MS[Math.min(attempt, OUTBOX_RETRY_MS.length - 1)]!
    if (!hubWait) attempt++
    timer = setTimer(() => { timer = undefined; void flush() }, wait)
  }

  async function flush() {
    if (flushing) return
    flushing = true
    try {
      /** Chats whose hub is out of reach: their later messages wait behind the one held. */
      const held = new Set<string>()
      for (let entry = entries[0]; entry; entry = entries.find((one) => !held.has(one.sessionId))) {
        if (!connected()) break
        const reply = await send(entry.command)
        if (heldForHub(reply)) { hubWait = true; held.add(entry.sessionId); continue }
        if (!reply.ok && linkDown(reply.error.message)) { hubWait = false; break }
        const at = entries.indexOf(entry)
        if (at >= 0) entries.splice(at, 1)
        hubWait = held.size > 0
        changed(entries)
        if (reply.ok) sent(entry, reply)
        else refused(entry, reply.error.message)
      }
    } finally { flushing = false }
    if (entries.length === 0) { attempt = 0; hubWait = false; return }
    schedule()
  }

  return {
    /** Keeps `entry` to send later; it is tried again at once when the connection is up. `hub`: the daemon already holds it for the hub. */
    hold(entry: OutboxEntry, hub = false) {
      if (entries.length === 0) hubWait = hub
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
