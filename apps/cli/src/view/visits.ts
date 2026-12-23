/**
 * Where a person has been, for the "Go to" window (docs/sidebar.md "Go to"). A visit is a message written in a chat, or staying in it for
 * `VISIT_MS`; passing through one is not. Kept by this terminal for as long as it runs: what was written comes with the sessions themselves
 * (`lastHumanAt`). No timer: whether a stay counted is worked out when the chat is left or the window opens.
 */
export type Visits = {
  /** When each chat was last stayed in. */
  at: ReadonlyMap<string, number>
  /** The chats gone through with the window since the last visit, in order: pressing the key again goes on, it never bounces back. */
  walk: readonly string[]
}
export const NO_VISITS: Visits = { at: new Map(), walk: [] }
export const VISIT_MS = 5000
const MAX_KEPT = 200

/** The visits with the open chat's stay counted, if it was one. */
export function withStay(visits: Visits, { id, openedAt, now, lastHumanAt }: { id: string; openedAt: number; now: number; lastHumanAt?: number | undefined }): Visits {
  if (now - openedAt < VISIT_MS && (lastHumanAt ?? 0) < openedAt) return visits
  const at = new Map(visits.at)
  at.delete(id)
  at.set(id, now)
  if (at.size > MAX_KEPT) at.delete(at.keys().next().value!)
  return { at, walk: [] }
}

export type VisitedChat = { id: string; lastHumanAt?: number | undefined; activityAt: number }

/**
 * The chats in the order the window offers them: the last visited first, then those of the walk, then the open one, then the never
 * visited by their activity. The open chat is never first, and with every visited chat walked the next one is one never visited.
 */
export function visitOrder(chats: readonly VisitedChat[], visits: Visits, current: string): string[] {
  const visitedAt = (chat: VisitedChat) => Math.max(visits.at.get(chat.id) ?? 0, chat.lastHumanAt ?? 0)
  const walked = new Set(visits.walk)
  const others = chats.filter((chat) => chat.id !== current && !walked.has(chat.id))
  const visited = others.filter((chat) => visitedAt(chat) > 0).sort((a, b) => visitedAt(b) - visitedAt(a))
  const never = others.filter((chat) => visitedAt(chat) === 0).sort((a, b) => b.activityAt - a.activityAt)
  const known = new Set(chats.map((chat) => chat.id))
  return [
    ...(visited.length ? visited : never.splice(0, 1)).map((chat) => chat.id),
    ...visits.walk.filter((id) => id !== current && known.has(id)),
    ...(known.has(current) ? [current] : []),
    ...never.map((chat) => chat.id),
  ]
}
