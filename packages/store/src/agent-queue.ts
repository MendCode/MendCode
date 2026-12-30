import type { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { SessionId } from "../../protocol/src/ids"
import { AgentQueueEpoch, AgentQueueInput, type AgentQueueClaim, type AgentQueueLease, type AgentQueueState } from "../../protocol/src/agent-queue"

function failure(reason: "invalid" | "limit" | "conflict" | "unavailable" | "stale") {
  return { ok: false as const, reason, message: `Queue request: ${reason}` }
}

const eligible = "WHERE state='waiting' AND pending=0"
export const urgentReady = `SELECT id FROM agent_queue INDEXED BY aq_urgent ${eligible} ORDER BY urgent DESC,arrival,id LIMIT 1`
export const oldestReady = `SELECT id FROM agent_queue INDEXED BY aq_oldest ${eligible} AND arrival<=? ORDER BY arrival,id LIMIT 1`
export const children = "SELECT id FROM aq_sessions WHERE root=? AND parent=? AND id>? ORDER BY id LIMIT 256"
export function cancelPage(scope: "root" | "parent") {
  return `UPDATE agent_queue SET state='cancelled',cause=id,reason='cancelled',token=NULL WHERE id IN
    (SELECT id FROM agent_queue INDEXED BY aq_${scope} WHERE ${scope}=? AND state IN ('waiting','claimed','sent') LIMIT 256) RETURNING id`
}
type Candidate = Pick<AgentQueueClaim, "id" | "assignment" | "root" | "parent" | "generation">
type Status = { state: AgentQueueState; cause: string | null; reason: string | null }

export function createAgentQueueStore(db: Database) {
  let ready = false
  function write<T>(body: () => T) {
    if (!ready) {
      db.transaction(() => {
        db.run(`CREATE TABLE IF NOT EXISTS aq_sessions (id TEXT PRIMARY KEY, root TEXT NOT NULL, parent TEXT, epoch INTEGER NOT NULL DEFAULT 0);
          CREATE INDEX IF NOT EXISTS aq_children ON aq_sessions(root,parent,id);
          CREATE TABLE IF NOT EXISTS agent_queue (
            id TEXT PRIMARY KEY, root TEXT NOT NULL, parent TEXT NOT NULL, rootEpoch INTEGER NOT NULL, parentEpoch INTEGER NOT NULL,
            generation INTEGER NOT NULL DEFAULT 1, arrival INTEGER NOT NULL, urgent INTEGER NOT NULL, assignment TEXT NOT NULL,
            state TEXT NOT NULL, token TEXT, reason TEXT, cause TEXT, dependencies INTEGER NOT NULL, pending INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS aq_urgent ON agent_queue(urgent DESC,arrival,id) ${eligible};
          CREATE INDEX IF NOT EXISTS aq_oldest ON agent_queue(arrival,id) ${eligible};
          CREATE INDEX IF NOT EXISTS aq_root ON agent_queue(root,state,id);
          CREATE INDEX IF NOT EXISTS aq_parent ON agent_queue(parent,state,id);
          CREATE INDEX IF NOT EXISTS aq_state ON agent_queue(state,id);
          CREATE TABLE IF NOT EXISTS aq_edges (task TEXT, dependency TEXT, PRIMARY KEY(task,dependency));
          CREATE INDEX IF NOT EXISTS aq_consumers ON aq_edges(dependency,task);
          CREATE TABLE IF NOT EXISTS aq_counter (id INTEGER PRIMARY KEY, grants INTEGER NOT NULL);
          INSERT OR IGNORE INTO aq_counter VALUES (1,0);
          CREATE TEMP TABLE IF NOT EXISTS aq_frontier (id TEXT PRIMARY KEY);
          CREATE TEMP TABLE IF NOT EXISTS aq_branches (id TEXT PRIMARY KEY);`)
      }).immediate()
      ready = !db.inTransaction
    }
    return db.transaction(body).immediate()
  }

  function epochs(root: SessionId, parent: SessionId) {
    const row = db.query<{ rootEpoch: number; parentEpoch: number }, [string, string]>(`SELECT r.epoch AS rootEpoch,p.epoch AS parentEpoch
      FROM aq_sessions r JOIN aq_sessions p ON r.id=p.root WHERE r.id=? AND p.id=?`).get(root, parent)
    return row && { root, parent, ...row }
  }

  function readEpoch(root: string, parent: string, lineage: string[]) {
    const r = SessionId.safeParse(root), p = SessionId.safeParse(parent)
    if (!r.success || !p.success || !Array.isArray(lineage) || lineage[0] !== root || lineage.at(-1) !== parent ||
      new Set(lineage).size !== lineage.length || !Array.from(lineage).every(id => SessionId.safeParse(id).success)) return failure("invalid")
    return write(() => {
      const lookup = db.query<{ root: string; parent: string | null }, [string]>("SELECT root,parent FROM aq_sessions WHERE id=?")
      for (const [i, id] of lineage.entries()) {
        const row = lookup.get(id)
        if (row && (row.root !== root || row.parent !== (lineage[i - 1] ?? null))) return failure("conflict")
      }
      for (const [i, id] of lineage.entries()) {
        db.query("INSERT OR IGNORE INTO aq_sessions(id,root,parent) VALUES (?,?,?)").run(id, root, lineage[i - 1] ?? null)
      }
      return { ok: true as const, epoch: epochs(r.data, p.data)! }
    })
  }

  function enqueue(input: AgentQueueInput, epoch: AgentQueueEpoch) {
    const parsed = AgentQueueInput.safeParse(input)
    if (!parsed.success) return failure(parsed.error.issues.some(i => i.message === "assignment limit") ? "limit" : "invalid")
    const { root, parent, id, arrival, urgent, assignment, dependsOn } = parsed.data
    if (!AgentQueueEpoch.safeParse(epoch).success || dependsOn.includes(id)) return failure("invalid")
    return write(() => {
      const current = epochs(root, parent)
      if (!current || epoch.root !== root || epoch.parent !== parent || current.rootEpoch !== epoch.rootEpoch ||
        current.parentEpoch !== epoch.parentEpoch) return failure("stale")
      const existing = db.query<Candidate & Status & { arrival: number; urgent: number; dependencies: number }, [string]>(
        "SELECT root,parent,arrival,urgent,assignment,dependencies,state FROM agent_queue WHERE id=?").get(id)
      if (existing) {
        if (existing.root !== root || existing.parent !== parent || existing.arrival !== arrival || existing.urgent !== +urgent ||
          existing.assignment !== assignment || existing.dependencies !== dependsOn.length ||
          dependsOn.some(dep => !db.query("SELECT 1 FROM aq_edges WHERE task=? AND dependency=?").get(id, dep))) return failure("conflict")
        return { ok: true as const, state: existing.state }
      }
      let pending = 0, cause: string | null = null, reason: string | null = null
      for (const dep of dependsOn) {
        const row = db.query<Status, [string, string]>("SELECT state,cause,reason FROM agent_queue WHERE id=? AND root=?").get(dep, root)
        if (!row) return failure("unavailable")
        if (row.state !== "done") pending++
        if (!cause && (row.state === "failed" || row.state === "cancelled")) {
          cause = row.cause ?? dep
          reason = row.reason
        }
      }
      const state = cause ? "cancelled" : "waiting"
      db.query(`INSERT INTO agent_queue(id,root,parent,rootEpoch,parentEpoch,arrival,urgent,assignment,dependencies,pending,state,cause,reason)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, root, parent, epoch.rootEpoch, epoch.parentEpoch, arrival, +urgent, assignment,
          dependsOn.length, pending, state, cause, reason)
      for (const dep of dependsOn) db.query("INSERT INTO aq_edges VALUES (?,?)").run(id, dep)
      return { ok: true as const, state }
    })
  }

  function claim(free: number, now: number): AgentQueueClaim[] {
    if (!Number.isSafeInteger(free) || free < 0 || !Number.isSafeInteger(now) || now < 0) throw new RangeError("Invalid places or time")
    if (!free) return []
    return write(() => {
      const { grants } = db.query<{ grants: number }, []>("SELECT grants FROM aq_counter WHERE id=1").get()!
      const claims: AgentQueueClaim[] = []
      while (claims.length < free) {
        const oldest = (grants + claims.length + 1) % 5 === 0
          ? db.query<{ id: string }, [number]>(oldestReady).get(now - 120_000) : null
        const next = oldest ?? db.query<{ id: string }, []>(urgentReady).get()
        if (!next) break
        const token = randomUUID()
        const row = db.query<Candidate, [string, string]>(`UPDATE agent_queue SET state='claimed',token=? ${eligible} AND id=?
          RETURNING id,root,parent,assignment,generation`).all(token, next.id)[0]
        if (!row) throw new Error("Queue reservation failed")
        claims.push({ ...row, token, mustRecheckParentPermissions: true })
      }
      if (claims.length) db.query("UPDATE aq_counter SET grants=? WHERE id=1").run(grants + claims.length)
      return claims
    })
  }

  const leased = "id=? AND token=? AND generation=?"
  function markSent({ id, token, generation }: AgentQueueLease) {
    return write(() => db.query(`UPDATE agent_queue SET state='sent' WHERE ${leased} AND state='claimed'
      AND rootEpoch=(SELECT epoch FROM aq_sessions WHERE id=agent_queue.root)
      AND parentEpoch=(SELECT epoch FROM aq_sessions WHERE id=agent_queue.parent)`).run(id, token, generation).changes === 1)
  }

  function release({ id, token, generation }: AgentQueueLease) {
    return write(() => db.query(`UPDATE agent_queue SET state='waiting',token=NULL,generation=generation+1
      WHERE ${leased} AND state='claimed'`).run(id, token, generation).changes === 1)
  }

  function consumers(id: string, visit: (task: string) => void) {
    let cursor = ""
    const page = db.query<{ task: string }, [string, string]>(`SELECT task FROM aq_edges
      WHERE dependency=? AND task>? ORDER BY task LIMIT 256`)
    for (;;) {
      const rows = page.all(id, cursor)
      for (const { task } of rows) visit(task)
      if (rows.length < 256) return
      cursor = rows.at(-1)!.task
    }
  }

  function done({ id, token, generation }: AgentQueueLease) {
    return write(() => {
      if (!db.query(`UPDATE agent_queue SET state='done',token=NULL WHERE ${leased} AND state='sent'`).run(id, token, generation).changes) return false
      consumers(id, task => db.query("UPDATE agent_queue SET pending=pending-1 WHERE id=? AND state='waiting'").run(task))
      return true
    })
  }

  // Only newly cancelled tasks enter the frontier, even at a diamond join.
  function propagate() {
    let count = 0
    const page = db.query<{ id: string }, []>("SELECT id FROM aq_frontier WHERE id>'' ORDER BY id LIMIT 256")
    for (;;) {
      const rows = page.all()
      if (!rows.length) return count
      for (const { id } of rows) {
        db.query("DELETE FROM aq_frontier WHERE id=?").run(id)
        consumers(id, task => {
          const changed = db.query(`UPDATE agent_queue SET state='cancelled',token=NULL,
            (cause,reason)=(SELECT cause,reason FROM agent_queue WHERE id=?) WHERE id=? AND state='waiting'`).run(id, task)
          if (changed.changes) {
            count++
            db.query("INSERT INTO aq_frontier VALUES (?)").run(task)
          }
        })
      }
    }
  }

  function fail({ id, token, generation }: AgentQueueLease, reason: string) {
    return write(() => {
      const changed = db.query(`UPDATE agent_queue SET state='failed',token=NULL,cause=id,reason=?
        WHERE ${leased} AND state IN ('claimed','sent')`).run(reason, id, token, generation)
      if (!changed.changes) return false
      db.query("INSERT INTO aq_frontier VALUES (?)").run(id)
      propagate()
      return true
    })
  }

  function recover() {
    return write(() => {
      for (const state of ["claimed", "sent"]) {
        const set = state === "claimed" ? "state='waiting',generation=generation+1" : "state='doubtful'"
        const page = db.query(`UPDATE agent_queue SET token=NULL,${set} WHERE id IN
          (SELECT id FROM agent_queue WHERE state=? ORDER BY id LIMIT 256)`)
        while (page.run(state).changes === 256) { /* each page leaves the source index range */ }
      }
    })
  }

  function cancelTree(root: string, parent = root) {
    if (!SessionId.safeParse(root).success || !SessionId.safeParse(parent).success) return 0
    return write(() => {
      if (!db.query("SELECT 1 FROM aq_sessions WHERE id=? AND root=?").get(parent, root)) return 0
      const whole = root === parent
      const cancel = db.query<{ id: string }, [string]>(cancelPage(whole ? "root" : "parent"))
      const push = db.query("INSERT INTO aq_branches VALUES (?)")
      const next = db.query<{ id: string }, []>("DELETE FROM aq_branches WHERE id IN (SELECT id FROM aq_branches WHERE id>'' ORDER BY id LIMIT 256) RETURNING id")
      let count = 0
      push.run(parent)
      for (;;) {
        const batch = next.all()
        if (!batch.length) break
        for (const { id } of batch) {
          db.query("UPDATE aq_sessions SET epoch=epoch+1 WHERE id=?").run(id)
          for (;;) {
            const rows = cancel.all(id)
            count += rows.length
            if (!whole) for (const row of rows) db.query("INSERT INTO aq_frontier VALUES (?)").run(row.id)
            if (rows.length < 256) break
          }
          // Edges never cross roots. Only branch stops can have external consumers.
          if (whole) continue
          let cursor = ""
          for (;;) {
            const page = db.query<{ id: string }, [string, string, string]>(children).all(root, id, cursor)
            for (const child of page) push.run(child.id)
            if (page.length < 256) break
            cursor = page.at(-1)!.id
          }
        }
      }
      return whole ? count : count + propagate()
    })
  }

  return { readEpoch, enqueue, claim, markSent, release, done, fail, recover, cancelTree }
}
