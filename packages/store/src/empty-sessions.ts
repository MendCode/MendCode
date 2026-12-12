import type { Database } from "bun:sqlite"
import type { SessionId } from "@mendcode/protocol"

/** Meta key set on a session an API client created on purpose (`session.create` without `reuseEmpty`): it is never treated as an empty chat. */
export const EXPLICIT_SESSION_KEY = "session.explicit:"

export type EmptySession = { sessionId: SessionId; directory: string; createdAt: number; updatedAt: number }

/**
 * An empty session is a chat nobody typed in: a root session without title, turns, draft, queue entry, goal, attachment, label,
 * child or any other record, running as the project's default agent and permission mode. It holds nothing, so it is never listed
 * for people and can be handed out again by the next "new chat" or removed without losing anything.
 *
 * The check is structural: every table that keeps rows per session is asked, so a table added later keeps its sessions alive
 * without this file knowing it. Its only events are `session.created` and the default permission mode recorded right after.
 */
export function createEmptySessions(input: { db: Database; agents: () => string[] }) {
  const { db } = input
  let tables: { schema: number; seek: string[]; scan: string[] } | undefined

  /**
   * Tables, other than the event log, that keep rows per session: `seek` reaches a session's rows through a key that starts with
   * `session_id`, `scan` has no such key (usage tables keyed by day first) and would be read whole for every chat asked about.
   * Asked again only when the schema changes.
   */
  function referencing() {
    const schema = db.query<{ schema: number }, []>("SELECT schema_version AS schema FROM pragma_schema_version").all()[0]!.schema
    if (tables?.schema === schema) return tables
    const rows = db
      .query<{ name: string; perChat: number }, []>(
        "SELECT m.name AS name, (SELECT COUNT(*) = 1 AND MAX(p.name = 'session_id') FROM pragma_table_info(m.name) p WHERE p.pk > 0) AS perChat FROM sqlite_master m WHERE m.type = 'table' AND m.name != 'events' AND m.name != 'sessions' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'session_id')",
      )
      .all()
    // Asked once per table and finalized: a query plan kept among the shared statements left the connection locked for a checkpoint.
    const seeks = (table: string) => {
      const plan = db.prepare<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN SELECT 1 FROM "${table}" WHERE session_id = ?`)
      try { return plan.all("").every((row) => !row.detail.startsWith("SCAN")) } finally { plan.finalize() }
    }
    const indexed = rows.filter((row) => seeks(row.name))
    // A table keyed by the session alone holds one chat's state (a draft, a digest, a sync record): what keeps a blank chat is
    // usually there, so it is asked first and the turn tables, deeper and many rows per chat, only for chats it did not keep.
    const seek = [...indexed.filter((row) => row.perChat), ...indexed.filter((row) => !row.perChat)].map((row) => row.name)
    tables = { schema, seek, scan: rows.filter((row) => !indexed.includes(row)).map((row) => row.name) }
    return tables
  }

  /** The checks that reach one session's rows through a key: its own columns, the explicit mark, its events and every `seek` table. */
  function keyed(alias: string, seek: string[], agents: string[], options: { anyModel?: boolean; explicit?: boolean }) {
    const agentIn = agents.length ? ` OR ${alias}.agent IN (${agents.map(() => "?").join(", ")})` : ""
    return [
      `${alias}.parent_id IS NULL AND ${alias}.archived_at IS NULL AND ${alias}.pinned_at IS NULL AND ${alias}.title = ''`,
      `${alias}.lifecycle IS NULL AND ${alias}.fanout IS NULL${options.anyModel ? "" : ` AND ${alias}.model IS NULL AND ${alias}.effort IS NULL AND ${alias}.model_options IS NULL`} AND ${alias}.active_turn IS NULL`,
      `(${alias}.agent IS NULL${agentIn})`,
      `${options.explicit ? "" : "NOT "}EXISTS (SELECT 1 FROM meta WHERE meta.key = '${EXPLICIT_SESSION_KEY}' || ${alias}.id)`,
      `NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = ${alias}.id AND e.type != 'session.created' AND NOT (e.type = 'session.permission' AND e.seq = 2))`,
      ...seek.map((table) => `NOT EXISTS (SELECT 1 FROM "${table}" t WHERE t.session_id = ${alias}.id)`),
    ]
  }

  /**
   * The SQL condition (and its parameters) that selects the empty sessions of the table aliased `s`.
   *
   * `many` is for a statement that weighs many sessions at once (the start's cleanup, a listing). It first narrows them with the
   * keyed checks, which read a few pages per chat, and only the chats still empty after that are compared with what has no
   * per-session key (child sessions, usage tables keyed by day), each read once into a set. A blank chat something else keeps,
   * such as a draft or a digest, so never makes a start read those tables whole, and the result is the same set of chats.
   * `directory` (with `many`) narrows the first step to one project.
   */
  function condition(alias = "s", options: { anyModel?: boolean; explicit?: boolean; many?: boolean; directory?: string } = {}) {
    const agents = input.agents()
    const { seek, scan } = referencing()
    if (!options.many) {
      const sql = [
        ...keyed(alias, seek, agents, options),
        `NOT EXISTS (SELECT 1 FROM sessions child WHERE child.parent_id = ${alias}.id)`,
        ...scan.map((table) => `NOT EXISTS (SELECT 1 FROM "${table}" t WHERE t.session_id = ${alias}.id)`),
      ].join(" AND ")
      return { sql, params: agents }
    }
    const narrowed = [...keyed("c", seek, agents, options), ...(options.directory === undefined ? [] : ["c.directory = ?"])].join(" AND ")
    const rest = [
      "blank.id NOT IN (SELECT parent_id FROM sessions WHERE parent_id IS NOT NULL)",
      ...scan.map((table) => `blank.id NOT IN (SELECT session_id FROM "${table}" WHERE session_id IS NOT NULL)`),
    ].join(" AND ")
    const sql = `${alias}.id IN (WITH blank AS MATERIALIZED (SELECT c.id FROM sessions c WHERE ${narrowed}) SELECT blank.id FROM blank WHERE ${rest})`
    return { sql, params: options.directory === undefined ? agents : [...agents, options.directory] }
  }

  return {
    condition,
    /** The empty sessions, newest first; `directory` limits them to one project. `explicit` lists the ones an API client made on purpose instead (a chat whose first turn failed), `anyModel` lets a chosen model (a bot's) pass. */
    list(options: { directory?: string; anyModel?: boolean; explicit?: boolean } = {}): EmptySession[] {
      const { sql, params } = condition("s", { ...options, many: true, ...(options.directory ? { directory: options.directory } : {}) })
      return db
        .query<{ id: string; directory: string; created_at: number; updated_at: number }, Array<string>>(`SELECT s.id, s.directory, s.created_at, s.updated_at FROM sessions s WHERE ${sql} ORDER BY MAX(s.updated_at, s.created_at) DESC, s.id DESC`)
        .all(...params)
        .map((row) => ({ sessionId: row.id as SessionId, directory: row.directory, createdAt: row.created_at, updatedAt: row.updated_at || row.created_at }))
    },
    /** Whether one session is empty right now. */
    /** `anyModel`: a chat on a chosen model (a bot's) still counts as empty when nothing else was written in it. */
    has(sessionId: SessionId, options: { anyModel?: boolean } = {}): boolean {
      const { sql, params } = condition("s", options)
      return db.query<{ n: number }, string[]>(`SELECT 1 AS n FROM sessions s WHERE s.id = ? AND ${sql}`).get(sessionId, ...params) !== null
    },
  }
}
export type EmptySessions = ReturnType<typeof createEmptySessions>
