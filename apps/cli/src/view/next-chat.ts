import type { SessionSummary } from "@mendcode/protocol"
import { workflowOf } from "./session-label"
import { isDraftOnly } from "./session-query"
import { isAway, sessionMark, waitsOnYou } from "./sidebar"
import { NO_VISITS, visitOrder, type Visits } from "./visits"

/**
 * The chat that opens when the open one goes away (docs/sidebar.md "Tuck away and Later"): one that waits for an answer, else one that
 * finished and was not read, else the last one visited. Never one that works on its own, a sub-agent, a workflow's run or one that is
 * away; undefined when none is left.
 */
export function nextChat({ sessions, gone, unread, visits = NO_VISITS }: {
  sessions: readonly SessionSummary[]
  /** The chats that just went away. */
  gone: ReadonlySet<string>
  unread(session: SessionSummary): boolean
  visits?: Visits | undefined
}): SessionSummary | undefined {
  const able = sessions.filter((session) => !gone.has(session.sessionId) && !session.parentId && !isAway(session) && !isDraftOnly(session) && workflowOf(session) === undefined)
  const of = new Map(able.map((session) => [session.sessionId as string, session]))
  const order = visitOrder(able.map((session) => ({ id: session.sessionId, lastHumanAt: session.lastHumanAt, activityAt: session.updatedAt })), visits, "").map((id) => of.get(id)!)
  const marks = new Map(order.map((session) => [session, sessionMark(session, unread(session))]))
  const first = (wanted: (mark: ReturnType<typeof sessionMark>) => boolean) => order.find((session) => wanted(marks.get(session)!))
  return first(waitsOnYou)
    ?? order.find((session) => marks.get(session) === "unread" || marks.get(session) === "error" && unread(session))
    ?? first((mark) => mark === "idle" || mark === "error")
}
