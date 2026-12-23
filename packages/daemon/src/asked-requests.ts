import { startedQueueIds, type SessionEvent, type SessionId } from "@mendcode/protocol"

/** Messages of a chat that neither wait nor opened the turn: read while it runs, or taken back. The newest are kept. */
const READ_KEPT = 8
/** With more chats than this, the ones that neither work nor have a message waiting are let go. */
const CHATS_KEPT = 64

/** Characters kept of a request rewritten while it waited. */
const REQUEST_KEPT = 1_000

interface Asked { queueId: string; request: string; /** The turn it opened. */ turnId?: string }

/**
 * What a person asked in the messages that came with more around it (files, instructions), for quick answers. In memory only and bounded:
 * per chat what waits in its queue, what opened its turn and the last few it read; a chat at rest keeps nothing.
 */
export function createAskedRequests({ chat }: { /** What runs and waits in a chat now. */ chat: (sessionId: SessionId) => { turnId?: string | undefined; queue: readonly string[] } | undefined }) {
  const chats = new Map<SessionId, Map<string, Asked>>()
  const rests = (sessionId: SessionId) => { const now = chat(sessionId); return !now?.turnId && !now?.queue.length }
  return {
    of: (sessionId: SessionId, messageId: string) => chats.get(sessionId)?.get(messageId)?.request,
    size: (sessionId: SessionId) => chats.get(sessionId)?.size ?? 0,
    add(sessionId: SessionId, messageId: string, asked: { queueId: string; request: string }) {
      const messages = chats.get(sessionId) ?? new Map<string, Asked>()
      const queue = new Set(chat(sessionId)?.queue)
      const read = [...messages].filter(([, entry]) => entry.turnId === undefined && !queue.has(entry.queueId))
      for (const [id] of read.slice(0, Math.max(0, read.length - READ_KEPT))) messages.delete(id)
      messages.set(messageId, asked)
      chats.set(sessionId, messages)
      if (chats.size > CHATS_KEPT) for (const id of chats.keys()) if (id !== sessionId && rests(id)) chats.delete(id)
    },
    observe(event: SessionEvent) {
      const messages = chats.get(event.sessionId)
      if (!messages) return
      if (event.type === "turn.started") {
        const opened = new Set<string>(startedQueueIds(event))
        for (const entry of messages.values()) if (opened.has(entry.queueId)) entry.turnId = event.turnId
      } else if (event.type === "queue.edited") {
        for (const entry of messages.values()) if (entry.queueId === event.queueId) entry.request = event.text.slice(0, REQUEST_KEPT)
      } else if (event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted" || event.type === "turn.failed") {
        for (const [id, entry] of messages) if (entry.turnId === event.turnId) messages.delete(id)
        // The next turn may have begun already, its start still to be told: what it opened with is not dropped here.
        if (!messages.size || rests(event.sessionId)) chats.delete(event.sessionId)
      }
    },
  }
}
