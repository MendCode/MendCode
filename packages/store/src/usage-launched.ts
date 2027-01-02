import type { Database } from "bun:sqlite"
import { decodeTurnBlockWith } from "./turn-blocks"

/** `from` and `to` are epoch ms, `to` exclusive; without `directories` every session counts. */
export type LaunchedRange = { from: number; to: number; directories?: readonly string[] | undefined }

/** The mark a sub-agent's end carries (engine-claude's stream mapper), as stored. */
const AGENT_END = '"agentEnd":true'
/** Work done in one go before the caller's `pause` runs, so a long range never holds the daemon. */
const SLICE_MS = 8

/**
 * What was opened in a range (`usage.query`'s `launched`): chats and child sessions from the `sessions` table, Claude Code's own
 * sub-agents from the ends their chats recorded (what `session.stats` reads for one session). Loaded and read only when asked.
 */
export function createUsageLaunched(db: Database) {
  /** Copies of another machine's chats were not opened here. Only a machine that ever synced has the table of copies. */
  const own = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_sessions'").get()
    ? (id: string) => ` AND ${id} NOT IN (SELECT session_id FROM sync_sessions WHERE role = 'mirror')` : () => ""
  const visible = (range: LaunchedRange, id: string) => own(id) + (range.directories ? ` AND ${id} IN (SELECT id FROM sessions WHERE directory IN (SELECT value FROM json_each(?3)))` : "")
  const values = (range: LaunchedRange): [number, number, ...string[]] => [range.from, range.to, ...(range.directories ? [JSON.stringify(range.directories)] : [])]

  return {
    /** Sessions created in the range, by who opened them (`origin`, null when it was not recorded) and whether they have a parent. */
    created(range: LaunchedRange): Array<{ origin: string | null; child: number; count: number }> {
      return db.query<{ origin: string | null; child: number; count: number }, Array<string | number>>(`SELECT origin, parent_id IS NOT NULL AS child, COUNT(*) AS count
        FROM sessions WHERE created_at >= ?1 AND created_at < ?2${visible(range, "id")} GROUP BY origin, child`).all(...values(range))
    },
    /** Sessions with usage on these local days that no longer exist. Their folder went with them, so there is no scoped count. */
    deleted(days: { from: string; to: string }): number {
      return db.query<{ n: number }, [string, string]>(`SELECT COUNT(DISTINCT d.session_id) AS n FROM usage_session_days d
        WHERE d.day BETWEEN ?1 AND ?2 AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = d.session_id)`).get(days.from, days.to)?.n ?? 0
    },
    /**
     * Claude Code sub-agents that ended in the range, each once however many times it was started again. One that ran inside
     * another sub-agent or inside a Workflow call reports no end of its own and is not here.
     */
    async claudeAgents(range: LaunchedRange, pause: () => Promise<void>): Promise<number> {
      // The candidate query below is part of the first slice.
      let started = performance.now()
      const sessions = db.query<{ id: string }, Array<string | number>>(`SELECT s.id FROM sessions s WHERE MAX(s.updated_at, s.created_at) >= ?1 AND s.created_at < ?2${visible(range, "s.id")}
        AND (EXISTS (SELECT 1 FROM engine_bindings b WHERE b.session_id = s.id AND b.engine = 'claude') OR s.id IN (SELECT session_id FROM usage_scope_daily WHERE provider = 'claude'))`).all(...values(range))
      // By sequence in bounded pages, marked or not, so one large chat never holds the daemon for its whole scan.
      const live = db.query<{ seq: number; payload: string | null }, [string, string, number, number, number]>("SELECT seq, CASE WHEN instr(payload, ?1) > 0 THEN payload END AS payload FROM events WHERE session_id = ?2 AND seq > ?3 AND type = 'item.completed' AND at >= ?4 AND at < ?5 ORDER BY seq LIMIT 200")
      const keys = db.query<{ first: number }, [string, number, number]>("SELECT first_seq AS first FROM turn_blocks WHERE session_id = ? AND last_at >= ? AND first_at < ?")
      const block = db.query<{ data: Uint8Array }, [string, number]>("SELECT data FROM turn_blocks WHERE session_id = ? AND first_seq = ?")
      let count = 0
      const breathe = async () => {
        if (performance.now() - started < SLICE_MS) return
        await pause()
        started = performance.now()
      }
      for (const { id } of sessions) {
        const agents = new Set<string>()
        const note = (payload: string) => {
          const meta = (JSON.parse(payload) as { meta?: { agentEnd?: unknown; agentParent?: unknown } }).meta
          if (meta?.agentEnd === true && typeof meta.agentParent === "string") agents.add(meta.agentParent)
        }
        const scanLive = async () => {
          for (let after = 0;;) {
            const page = live.all(AGENT_END, id, after, range.from, range.to)
            for (const row of page) if (row.payload !== null) note(row.payload)
            if (!page.length) break
            after = page.at(-1)!.seq
            await breathe()
          }
        }
        const blocks = () => keys.all(id, range.from, range.to).map((row) => row.first)
        const sealed = new Set(blocks())
        // Live rows first: a turn sealed during a pause is then read twice, never missed, and the set keeps each agent once.
        await scanLive()
        for (const first of blocks()) {
          sealed.add(first)
          const data = block.get(id, first)?.data
          for (const row of data ? decodeTurnBlockWith(data, AGENT_END) : []) {
            if (row.type === "item.completed" && row.at >= range.from && row.at < range.to && row.payload.includes(AGENT_END)) note(row.payload)
          }
          await breathe()
        }
        // A fork unseals a whole chat at once, and its rows may then be behind the live scan: they are read once more.
        const left = new Set(blocks())
        if ([...sealed].some((first) => !left.has(first))) await scanLive()
        await breathe()
        count += agents.size
      }
      return count
    },
  }
}
export type UsageLaunchedStore = ReturnType<typeof createUsageLaunched>
