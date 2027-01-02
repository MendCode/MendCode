import { redactSecrets, type SessionEvent } from "@mendcode/protocol"

/** `chars` bounds the whole digest; the user's messages get up to `user` of it, the agent's answers the rest, `agent` each at most. */
export const REVIEW_DIGEST_LIMITS = { chars: 3_000, user: 2_400, agent: 200, minUser: 80 } as const

/** Texts MendCode or another agent writes on the user's side of a chat, for events older than the `notice` mark. */
const WRITTEN_FOR_USER = /^(\[background task |\[quiet command |Background command |Internal child-task notification|\[workflow |\[reply from session |goal · continuing|daemon restarted · resumed)/
const TAG = /<\/?[a-z_]+[^>]*>/g

/** The longest per-line cap that fits `budget`: short lines stay whole, long ones share what is left. */
function fairCap(lengths: readonly number[], budget: number) {
  const sorted = [...lengths].sort((a, b) => a - b)
  let left = budget
  for (const [index, length] of sorted.entries()) {
    const share = Math.floor(left / (sorted.length - index))
    if (length > share) return share
    left -= length
  }
  return Number.POSITIVE_INFINITY
}

/** Head and tail of a long message: what the user wants is often the last thing said. */
function clip(text: string, cap: number, gap = " … ") {
  if (text.length <= cap) return text
  if (cap < 40) return text.slice(0, cap)
  const head = Math.ceil((cap - gap.length) * .6)
  return text.slice(0, head) + gap + text.slice(head + gap.length - cap)
}

/**
 * What the after-turn memory review reads: every message the user wrote in the range, each shortened only as much as the budget
 * needs, and after each turn the agent's answer in what is left, so the next user line reads as the reaction to it. Notices,
 * sub-agent briefs and shell commands are not the user speaking and are left out; no tool output. Secrets are redacted. Pure.
 */
export function reviewDigest(events: readonly SessionEvent[], limits = REVIEW_DIGEST_LIMITS): string {
  const skipped = new Set<string>()
  const agentItems = new Set<string>()
  const turns: Array<{ user: string[]; agent: string }> = []
  let current: { user: string[]; agent: string } | undefined
  for (const event of events) {
    if (event.type === "turn.started") turns.push((current = { user: [], agent: "" }))
    if (event.type === "item.started") {
      if (event.kind === "agent_message") agentItems.add(event.itemId)
      else if (event.kind !== "user_message" || event.meta?.notice === true || event.meta?.shell === true || event.meta?.agentParent !== undefined) skipped.add(event.itemId)
    }
    if (event.type !== "item.completed" || !event.text || skipped.has(event.itemId)) continue
    const plain = redactSecrets(event.text).text.trim()
    const text = plain.replace(TAG, " ").replace(/\s+/g, " ").trim()
    if (!text) continue
    if (!current) turns.push((current = { user: [], agent: "" }))
    if (agentItems.has(event.itemId)) current.agent = text
    else if (!WRITTEN_FOR_USER.test(plain)) current.user.push(text)
  }
  let kept = turns.flatMap((turn) => turn.user.map((user, i) => ({ user, agent: i === turn.user.length - 1 ? turn.agent : "" })))
  if (!kept.length) return ""
  const userLengths = () => kept.map((turn) => turn.user.length + 7)
  // More messages than fit at the floor: the first request and the newest ones, like the session digest.
  while (kept.length > 1 && fairCap(userLengths(), limits.user) < limits.minUser) kept = [kept[0]!, ...kept.slice(2)]
  const userCap = fairCap(userLengths(), limits.user) - 7
  const users = kept.map((turn) => `user: ${clip(turn.user, userCap, "\n…\nuser: ")}`)
  const room = Math.max(0, limits.chars - users.reduce((sum, line) => sum + line.length + 1, 0))
  const agentCap = Math.min(limits.agent, fairCap(kept.map((turn) => (turn.agent ? turn.agent.length + 8 : 0)), room) - 8)
  return kept.flatMap((turn, index) => [users[index]!, ...(turn.agent && agentCap >= 40 ? [`agent: ${clip(turn.agent, agentCap)}`] : [])]).join("\n")
}
