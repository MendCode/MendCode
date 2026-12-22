import type { SessionSummary } from "@mendcode/protocol"
import { sessionOrderAt, workflowOf } from "./session-label"
import { isDraftOnly } from "./session-query"
import { isAway, sessionMark, waitsOnYou } from "./sidebar"
import { NO_VISITS, visitOrder, type Visits } from "./visits"

/** The external agent a chat runs on, whichever of its models it uses. */
export const externalModel = (session: SessionSummary): string | undefined => session.model?.model.startsWith("acp:") ? session.model.model.split("/")[0] : undefined

/**
 * The chat that opens when the open one goes away (docs/sidebar.md "Tuck away and Later"): one that waits for an answer, else one that
 * finished and was not read, else the last one visited. Never one that works on its own, a sub-agent, a workflow's run or one that is
 * away; undefined when none is left.
 */
export function nextChat({ sessions, gone, unread, visits = NO_VISITS, tucked, hostOf }: {
  tucked?: SessionSummary | undefined
  /** The bot a chat belongs to. A chat that merely runs as an agent of yours has none: it stays with its folder. */
  hostOf?: ((session: SessionSummary) => string | undefined) | undefined
  sessions: readonly SessionSummary[]
  /** The chats that just went away. */
  gone: ReadonlySet<string>
  unread(session: SessionSummary): boolean
  visits?: Visits | undefined
}): SessionSummary | undefined {
  const able = sessions.filter((session) => !gone.has(session.sessionId) && !session.parentId && !isAway(session) && !isDraftOnly(session) && workflowOf(session) === undefined)
  if (tucked) {
    const group = (s: SessionSummary) => hostOf?.(s) ?? externalModel(s)
    const owner = group(tucked)
    const before = sessionOrderAt(tucked)
    let older: SessionSummary | undefined
    for (const chat of able) {
      if (group(chat) !== owner || (!owner && chat.directory !== tucked.directory)) continue
      const at = sessionOrderAt(chat)
      if (at >= before || (older && at <= sessionOrderAt(older))) continue
      const mark = sessionMark(chat, unread(chat))
      if (waitsOnYou(mark) || mark === "idle" || mark === "error" || mark === "unread") older = chat
    }
    return older
  }
  const of = new Map(able.map((session) => [session.sessionId as string, session]))
  const order = visitOrder(able.map((session) => ({ id: session.sessionId, lastHumanAt: session.lastHumanAt, activityAt: session.updatedAt })), visits, "").map((id) => of.get(id)!)
  const marks = new Map(order.map((session) => [session, sessionMark(session, unread(session))]))
  const first = (wanted: (mark: ReturnType<typeof sessionMark>) => boolean) => order.find((session) => wanted(marks.get(session)!))
  return first(waitsOnYou)
    ?? order.find((session) => marks.get(session) === "unread" || marks.get(session) === "error" && unread(session))
    ?? first((mark) => mark === "idle" || mark === "error")
}

/**
 * The chat under `from` in the list, else the one above it: what tucking a chat away opens. `rows` are the list's rows from top to bottom,
 * buttons and headers among them; `find` names the chats. A chat that works counts; the ones that went along or are away do not.
 */
export function nextInList({ rows, from, gone, find }: {
  rows: readonly string[]
  from: string
  gone: ReadonlySet<string>
  find(id: string): SessionSummary | undefined
}): SessionSummary["sessionId"] | undefined {
  const at = rows.indexOf(from)
  if (at < 0) return undefined
  const chat = (id: string) => {
    const found = gone.has(id) ? undefined : find(id)
    return found && !found.parentId && !isAway(found) ? found.sessionId : undefined
  }
  for (const id of [...rows.slice(at + 1), ...rows.slice(0, at).reverse()]) {
    const found = chat(id)
    if (found) return found
  }
  return undefined
}
