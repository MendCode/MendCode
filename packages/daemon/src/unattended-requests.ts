import type { RequestId, SessionEvent, SessionId } from "@mendcode/protocol"

/**
 * Approvals and questions of a top-level session nobody is attached to (a bot, an ACP agent, an HTTP client's chat) used to wait for ever
 * and kept the turn running. After `minutes` unattended they are rejected with a reason the agent reads, so the turn ends cleanly.
 * A chat a person typed in, or has open in a terminal or a paired phone, keeps waiting for them (`personAnswers`).
 * Sessions started from another session's shell are `child-approvals.ts`'s. Nothing runs until such a request appears.
 */
export function createUnattendedRequests(deps: {
  /** Minutes an unattended request may wait; 0 waits for ever. Read when each request arrives and when its time is up. */
  minutes(): number
  /** Whether another session started this one from its shell (its requests are the child-approval module's). */
  isChild(sessionId: SessionId): boolean
  /** Whether a person will answer: they typed in the session or have it open. */
  attended(sessionId: SessionId): boolean
  resolve(input: { sessionId: SessionId; requestId: RequestId; decision: { kind: "deny"; reason?: string } }): Promise<unknown>
}) {
  const timers = new Map<RequestId, { sessionId: SessionId; timer: ReturnType<typeof setTimeout> }>()
  let stopped = false

  function arm(sessionId: SessionId, requestId: RequestId) {
    const minutes = deps.minutes()
    if (stopped || minutes <= 0) return
    const timer = setTimeout(() => {
      timers.delete(requestId)
      if (deps.minutes() <= 0) return
      // Someone opened the session meanwhile: they answer; the wait starts over if they leave without answering.
      if (deps.attended(sessionId)) return arm(sessionId, requestId)
      const reason = `No one was attached to this session to answer within ${minutes} minute${minutes === 1 ? "" : "s"}, so the request was rejected. Carry on without it, or stop.`
      void deps.resolve({ sessionId, requestId, decision: { kind: "deny", reason } }).catch(() => undefined)
    }, minutes * 60_000)
    timer.unref?.()
    timers.set(requestId, { sessionId, timer })
  }

  function drop(requestId: RequestId) {
    const held = timers.get(requestId)
    if (!held) return
    clearTimeout(held.timer)
    timers.delete(requestId)
  }

  return {
    observe(event: SessionEvent) {
      if (event.type === "server.request") {
        // A plan review is the user's decision to make; it is never answered for them.
        if (!event.async && !event.planReview && !deps.isChild(event.sessionId)) arm(event.sessionId, event.requestId)
      } else if (event.type === "server.request.resolved") drop(event.requestId)
      else if (event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.failed") {
        for (const [requestId, held] of timers) if (held.sessionId === event.sessionId) drop(requestId)
      }
    },
    pending: () => timers.size,
    stop() {
      stopped = true
      for (const requestId of [...timers.keys()]) drop(requestId)
    },
  }
}
