import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { SessionId } from "@mendcode/protocol"
import { openStore } from "../src"
import { ORPHAN_OBJECT } from "../src/event-objects"

/**
 * What a daemon start reads must not grow with the data directory: the records a restart acts on (open reviews, unfinished
 * commands, live tasks, open turns, running dream runs, workflows the ledger lacks) are found through an index, never a table scan.
 */
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-start-reads-")); dirs.push(dir)
  return { dir, store: openStore({ dir }) }
}

test("the unsettled tasks are the queued, running, waiting and interrupted ones, in the states asked for", () => {
  const { store } = setup()
  const root = "ses_01J00000000000000000000000" as SessionId
  store.createSession({ id: root, directory: "/project", title: "root" })
  const states = ["queued", "running", "needs_input", "completed", "failed", "cancelled", "interrupted"] as const
  states.forEach((state, index) => {
    const taskId = `ses_01J0000000000000000000000${index + 1}` as SessionId
    store.createSession({ id: taskId, directory: "/project", title: state, parentId: root })
    store.tasks.put({ taskId, parentId: root, rootId: root, depth: 1, generation: 1, description: state, agent: "explore", background: false, state, result: "", createdAt: 1, updatedAt: 2 })
  })
  expect(store.tasks.unsettled().map((task) => task.state).sort()).toEqual(["interrupted", "needs_input", "queued", "running"])
  expect(store.tasks.unsettled(["queued", "running", "needs_input"]).map((task) => task.state).sort()).toEqual(["needs_input", "queued", "running"])
  expect(store.tasks.unsettled(["interrupted"]).map((task) => task.description)).toEqual(["interrupted"])
  store.close()
})

test("a start's recovery reads go through an index, never a scan of every row", () => {
  const { dir, store } = setup()
  store.close()
  const db = new Database(path.join(dir, "mendd.db"))
  const plan = (sql: string) => db.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail)
  const reads = {
    permission_reviews: "SELECT payload FROM permission_reviews WHERE json_extract(payload, '$.status') IN ('reviewing', 'waiting_manual')",
    agent_commands: "SELECT payload FROM agent_commands WHERE json_extract(payload, '$.state') IN ('accepted', 'running')",
    child_tasks: "SELECT payload FROM child_tasks WHERE json_extract(payload, '$.state') IN ('queued', 'running', 'needs_input', 'interrupted')",
    sessions: "SELECT id, active_turn FROM sessions WHERE active_turn IS NOT NULL",
    dream_runs: "SELECT id, directory FROM dream_runs WHERE status = 'running'",
  }
  try {
    for (const [table, sql] of Object.entries(reads)) {
      const steps = plan(sql)
      expect(steps.some((step) => step.startsWith(`SCAN ${table} USING`) || step.startsWith(`SEARCH ${table} USING`))).toBe(true)
      expect(steps).not.toContain(`SCAN ${table}`)
    }
    // The workflows the ledger already knows are skipped on their ids alone: no step reads the table itself in full.
    const seed = plan("SELECT payload FROM workflows WHERE id IN (SELECT id FROM workflows WHERE id NOT IN (SELECT owner FROM automation_ledger_heads WHERE scope = 'workflow'))")
    expect(seed).not.toContain("SCAN workflows")
  } finally { db.close() }
})

test("deleting a chat checks its shared objects through an index, never against every message of every chat", () => {
  const { dir, store } = setup()
  store.close()
  const db = new Database(path.join(dir, "mendd.db"))
  try {
    const steps = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN DELETE FROM event_objects WHERE sha256 = ? AND ${ORPHAN_OBJECT}`).all("x").map((row) => row.detail)
    for (const table of ["engine_messages", "undone_messages"]) {
      expect(steps.some((step) => step.includes(`${table} USING`) && step.includes(`${table}_shared`))).toBe(true)
      expect(steps).not.toContain(`SCAN ${table}`)
    }
  } finally { db.close() }
})
