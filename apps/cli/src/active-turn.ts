import type { SessionEvent } from "@mendcode/protocol"

const ENDED: ReadonlySet<string> = new Set(["turn.completed", "turn.cancelled", "turn.failed", "turn.interrupted"])
/** Pages read back from the end before giving up; a turn longer than this is found by a full replay instead. */
const MAX_PAGES = 40

export type EventsPage = { ok: true; events: SessionEvent[]; firstSeq: number; more: boolean } | { ok: false; code: string; message: string }

/**
 * The turn a session runs now, read from the end of its log a window at a time (`session.events` with `before`): the newest
 * `turn.started` with no end after it. A long session is never replayed whole, since a whole replay can outgrow what the daemon
 * buffers for one client, which then cuts the connection. `unknown` when no start or end was found within `MAX_PAGES` windows.
 */
export async function activeTurnFromEnd(read: (before: number | undefined) => Promise<EventsPage>): Promise<{ turnId?: string; unknown?: true } | { code: string; error: string }> {
  let before: number | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const window = await read(before)
    if (!window.ok) return { code: window.code, error: window.message }
    for (let index = window.events.length - 1; index >= 0; index--) {
      const event = window.events[index]!
      if (ENDED.has(event.type)) return {}
      if (event.type === "turn.started") return { turnId: event.turnId }
    }
    if (!window.more || !window.events.length) return {}
    before = window.firstSeq
  }
  return { unknown: true }
}
