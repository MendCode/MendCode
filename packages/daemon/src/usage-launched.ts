import type { UsageHarness, UsageReport } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"

/**
 * `usage.query`'s `launched` (docs/usage.md, "Chats and sub-agents"): who opened the range's chats and how many sub-agents ran.
 * Worked out when asked, from rows already stored, a slice at a time so a long range does not hold the daemon.
 */

const pause = () => new Promise<void>((resolve) => setImmediate(resolve))

/** The start of a local day, `add` days on (by calendar, so a day with a clock change keeps its length). */
function dayStart(day: string, add = 0) {
  const at = new Date(`${day}T00:00:00`)
  at.setDate(at.getDate() + add)
  return at.getTime()
}

export async function usageLaunched(input: { store: Store; from: string; to: string; /** Absent for the global scope. */ directories?: readonly string[] | undefined; harnesses?: readonly UsageHarness[] | undefined }): Promise<NonNullable<UsageReport["launched"]>> {
  const { from, to, directories } = input
  const store = await input.store.usageLaunched()
  const range = { from: dayStart(from), to: dayStart(to, 1), directories }
  const chats = { person: 0, agents: 0, automatic: 0, unknown: 0 }
  let children = 0
  for (const row of store.created(range)) {
    if (row.child) children += row.count
    else chats[row.origin === "tui" || row.origin === "cli" ? "person" : row.origin === "agent" ? "agents" : row.origin === "auto" ? "automatic" : "unknown"] += row.count
  }
  const claude = await store.claudeAgents(range, pause)
  return {
    chats,
    subagents: {
      mendcode: { count: children, tokens: (input.harnesses ?? []).reduce((sum, row) => sum + (row.subagents?.tokens ?? 0), 0) },
      // No tokens: what Claude Code reports for an agent is the size of its last context, not what it spent.
      ...(claude ? { claude: { count: claude, partial: true } } : {}),
    },
    ...(directories ? {} : { deleted: store.deleted({ from, to }) }),
  }
}
