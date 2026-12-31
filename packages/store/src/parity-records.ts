import type { Database } from "bun:sqlite"
import { TaskRecord, ExtractionJob, type SessionId } from "@mendcode/protocol"

const FAILED_KEPT = 20
/** Rows of the review record kept (one per review job or skip); older ones are pruned on every insert. */
export const REVIEW_LOG_KEPT = 300
const DAY_MS = 86_400_000

/** What one memory review did, or why it did not run. */
export type MemoryReviewRow = {
  at: number
  sessionId: string
  directory: string
  /** What asked for it: `turns`, `idle`, `compaction`, `retry`. */
  trigger: string
  /** Substantive user turns the digest covered. */
  turns: number
  /** Extractor calls made (attempts). */
  calls: number
  proposed: number
  outcome: "ran" | "failed" | "skipped"
  reason: string
}

/** Task states a restart acts on: the live ones it interrupts and the interrupted ones whose background record it settles. */
export const UNSETTLED_TASK_STATES = ["queued", "running", "needs_input", "interrupted"] as const
export type UnsettledTaskState = typeof UNSETTLED_TASK_STATES[number]
const UNSETTLED_SQL = `(${UNSETTLED_TASK_STATES.map((state) => `'${state}'`).join(", ")})`

/** The daemon is the only writer. Claims and admission never cross an await. */
export function createParityRecords(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS child_tasks (
    id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, payload TEXT NOT NULL
  ) WITHOUT ROWID`)
  // A restart's recovery reads the unsettled tasks (`unsettled`): a handful, among every task the data directory ever held.
  db.run(`CREATE INDEX IF NOT EXISTS child_tasks_unsettled ON child_tasks(id) WHERE json_extract(payload, '$.state') IN ${UNSETTLED_SQL}`)
  // One parent's tasks are asked for with every session tree and task list: without this each one read and parsed every task.
  db.run("CREATE INDEX IF NOT EXISTS child_tasks_parent ON child_tasks(json_extract(payload, '$.parentId'), id)")
  db.run(`CREATE TABLE IF NOT EXISTS memory_extractions (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(session_id, turn_id)
  )`)
  db.run(`CREATE TABLE IF NOT EXISTS memory_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, session_id TEXT NOT NULL, directory TEXT NOT NULL, trigger TEXT NOT NULL,
    turns INTEGER NOT NULL, calls INTEGER NOT NULL, proposed INTEGER NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL
  )`)
  db.run(`CREATE TABLE IF NOT EXISTS detached_sessions (
    id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE
  ) WITHOUT ROWID`)
  return {
    detached: {
      has(id: string) { return db.query("SELECT 1 FROM detached_sessions WHERE id = ?").get(id) !== null },
      set(id: string) { db.query("INSERT OR IGNORE INTO detached_sessions VALUES (?)").run(id) },
    },
    tasks: {
      transaction<T>(write: () => T) { return db.transaction(write)() },
      /** One batch of missing links. UNION stops cycles even in damaged trees. */
      ancestors(seeds: SessionId[], target: SessionId, root: SessionId) {
        return db.query<{ id: SessionId; parentId: SessionId }, [string, string, string]>(`WITH RECURSIVE links(id, parentId) AS (
          SELECT t.id, json_extract(t.payload, '$.parentId') FROM json_each(?) s CROSS JOIN child_tasks t WHERE t.id = s.value
          UNION
          SELECT t.id, json_extract(t.payload, '$.parentId') FROM links l JOIN child_tasks t ON t.id = l.parentId
          WHERE l.parentId NOT IN (?, ?)
        ) SELECT id, parentId FROM links`).all(JSON.stringify(seeds), target, root)
      },
      /** The actor may already have spliced the entry when persisting its queue failed. */
      discardDelivery(sessionId: string, queueId: string) {
        db.query("DELETE FROM queue_items WHERE session_id = ? AND queue_id = ?").run(sessionId, queueId)
      },
      /** A settled task can still have a personal turn or a delivery awaiting removal. */
      stopCandidates(prefix: string, waiting: SessionId[]): TaskRecord[] {
        return db.query<{ payload: string }, [string, string, number, string]>(`SELECT payload FROM child_tasks WHERE id IN (
          SELECT id FROM sessions WHERE active_turn IS NOT NULL
          UNION ALL SELECT value FROM json_each(?4)
          UNION ALL SELECT substr(key, ?3, instr(substr(key, ?3) || ':', ':') - 1) FROM meta WHERE key >= ?1 AND key < ?2
        ) AND json_extract(payload, '$.state') NOT IN ('queued', 'running', 'needs_input')`).all(prefix, `${prefix}￿`, prefix.length + 1, JSON.stringify(waiting))
          .map((row) => TaskRecord.parse(JSON.parse(row.payload)))
      },
      /**
       * Every task, or one parent's: a parent's are picked by SQLite, so a session tree or a task list (asked for every node and on
       * every chat switch) parses and validates only that parent's records, not every task the data directory ever held.
       */
      list(parentId?: string): TaskRecord[] {
        const rows = parentId === undefined
          ? db.query<{ payload: string }, []>("SELECT payload FROM child_tasks").all()
          : db.query<{ payload: string }, [string]>("SELECT payload FROM child_tasks WHERE json_extract(payload, '$.parentId') = ? ORDER BY id").all(parentId)
        return rows.map((row) => TaskRecord.parse(JSON.parse(row.payload)))
      },
      /** The tasks in `states` (a subset of `UNSETTLED_TASK_STATES`), read through their partial index, never by parsing every task. */
      unsettled(states: readonly UnsettledTaskState[] = UNSETTLED_TASK_STATES): TaskRecord[] {
        return db.query<{ payload: string }, []>(`SELECT payload FROM child_tasks WHERE json_extract(payload, '$.state') IN ${UNSETTLED_SQL}`).all()
          .map((row) => TaskRecord.parse(JSON.parse(row.payload)))
          .filter((task) => (states as readonly string[]).includes(task.state))
      },
      /** Each task's run number, read without validating whole records (the owner-wake check asks on every delivery round). */
      generations(): Map<string, number> {
        return new Map(db.query<{ id: string; generation: number | null }, []>("SELECT id, json_extract(payload, '$.generation') AS generation FROM child_tasks").all().map((row) => [row.id, row.generation ?? 0]))
      },
      /** One task by its id: a lookup made per session event must not read and parse every task the data directory ever held. */
      get(id: string): TaskRecord | undefined {
        const row = db.query<{ payload: string }, [string]>("SELECT payload FROM child_tasks WHERE id = ?").get(id)
        return row ? TaskRecord.parse(JSON.parse(row.payload)) : undefined
      },
      put(task: TaskRecord) {
        db.query("INSERT OR REPLACE INTO child_tasks VALUES (?, ?)").run(task.taskId, JSON.stringify(TaskRecord.parse(task)))
      },
    },
    /** The bounded record of memory reviews: yield per call (`proposed` over `calls`) and the reasons for skips. */
    reviews: {
      add(row: MemoryReviewRow) {
        db.query("INSERT INTO memory_reviews (at, session_id, directory, trigger, turns, calls, proposed, outcome, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(row.at, row.sessionId, row.directory, row.trigger, row.turns, row.calls, row.proposed, row.outcome, row.reason.slice(0, 200))
        // A row that spent calls in the last day stays even past the kept count: it is the daily cap's counter (capped at 500 a day).
        db.query("DELETE FROM memory_reviews WHERE id <= (SELECT MAX(id) FROM memory_reviews) - ? AND (calls = 0 OR at < ?)").run(REVIEW_LOG_KEPT, row.at - DAY_MS)
      },
      list(limit = REVIEW_LOG_KEPT): Array<MemoryReviewRow & { id: number }> {
        return db.query<MemoryReviewRow & { id: number }, [number]>("SELECT id, at, session_id AS sessionId, directory, trigger, turns, calls, proposed, outcome, reason FROM memory_reviews ORDER BY id DESC LIMIT ?").all(limit)
      },
      /** Extractor calls made at or after `since`. */
      callsSince(since: number): number {
        return db.query<{ calls: number | null }, [number]>("SELECT SUM(calls) AS calls FROM memory_reviews WHERE at >= ?").get(since)?.calls ?? 0
      },
    },
    extraction: {
      remove(jobId: string) { db.query("DELETE FROM memory_extractions WHERE id = ?").run(jobId) },
      list(): ExtractionJob[] {
        return db.query<{ payload: string }, []>("SELECT payload FROM memory_extractions ORDER BY rowid").all().map((row) => ExtractionJob.parse(JSON.parse(row.payload)))
      },
      put(job: ExtractionJob) {
        db.query("INSERT OR REPLACE INTO memory_extractions VALUES (?, ?, ?, ?)").run(job.jobId, job.sessionId, job.turnId, JSON.stringify(ExtractionJob.parse(job)))
      },
      /**
       * Writes the job's proposals and removes the job in one transaction: a finished job leaves no row (a row per turn grew every
       * session). A turn is observed once, from its live `turn.completed` event, so nothing is extracted twice after a restart.
       */
      settle(job: ExtractionJob, commit: () => number): number {
        return db.transaction(() => {
          const proposed = commit()
          db.query("DELETE FROM memory_extractions WHERE id = ?").run(job.jobId)
          return proposed
        })()
      },
      /** Only queued and running jobs (to resume them) and the newest FAILED_KEPT failed or skipped ones (to retry them) stay. */
      prune() {
        const terminal = this.list().filter((job) => !["queued", "running"].includes(job.state))
        for (const job of terminal.slice(0, Math.max(0, terminal.length - FAILED_KEPT))) db.query("DELETE FROM memory_extractions WHERE id = ?").run(job.jobId)
      },
    },
  }
}
