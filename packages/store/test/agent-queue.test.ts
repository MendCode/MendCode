import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cancelPage, children, createAgentQueueStore, oldestReady, urgentReady } from "../src/agent-queue"
import { AgentQueueInput, MAX_ASSIGNMENT_BYTES } from "../../protocol/src/agent-queue"

const root = "ses_01J0000000000001"
const input = { root, parent: root, id: "task", arrival: 1, assignment: "  opaque\n" }
const other = "ses_01J0000000000002"
const dirs: string[] = [], connections: Database[] = []
afterEach(() => {
  for (const db of connections.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "agent-queue-"))
  dirs.push(dir)
  function open() {
    const db = new Database(join(dir, "test.db"))
    connections.push(db)
    return { db, ...createAgentQueueStore(db) }
  }
  return { open, ...open() }
}
function epoch(q: ReturnType<typeof createAgentQueueStore>, path = [root]) {
  const result = q.readEpoch(path[0]!, path.at(-1)!, path)
  if (!result.ok) throw new Error(result.message)
  return result.epoch
}

test("input: exact UTF-8 boundary, defaults and opaque text", () => {
  const assignment = "🌍".repeat(MAX_ASSIGNMENT_BYTES / 4)
  expect(AgentQueueInput.parse({ ...input, assignment }).assignment).toBe(assignment)
  const parsed: AgentQueueInput = AgentQueueInput.parse({ ...input, dependsOn: ["a", "a"] })
  expect(parsed).toEqual({ ...input, urgent: false, dependsOn: ["a"] })
  for (const patch of [{ assignment: assignment + "a" }, { parent: "bad" }, { root: "bad" }, { id: "" },
    { arrival: -1 }, { arrival: 1.1 }, { arrival: 2 ** 53 }, { permissions: true }, { dependsOn: [""] }]) {
    expect(AgentQueueInput.safeParse({ ...input, ...patch }).success).toBe(false)
  }
})

test("sparse lineage is rejected without registering sessions", () => {
  const q = setup(), leaf = "ses_01J0000000000003"
  q.cancelTree(root)
  expect(q.readEpoch(root, leaf, [root, other, , leaf] as string[])).toMatchObject({ ok: false, reason: "invalid" })
  expect(q.db.query("SELECT id FROM aq_sessions").all()).toEqual([])
})

test("lazy schema, idempotent inputs, isolated roots and exclusive claims across connections", () => {
  const q = setup(), second = q.open()
  expect(q.db.query("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([])
  const e = epoch(q), foreign = epoch(q, [other])
  expect(q.enqueue(input, e).ok).toBe(true)
  expect(q.enqueue({ ...input, assignment: "different" }, e)).toMatchObject({ reason: "conflict" })
  expect(q.enqueue({ ...input, dependsOn: [input.id] }, e)).toMatchObject({ reason: "invalid" })
  expect(q.enqueue({ ...input, id: "child", root: other, parent: other, dependsOn: [input.id] }, foreign)).toMatchObject({ reason: "unavailable" })
  expect(q.enqueue({ ...input, id: "child", dependsOn: [input.id] }, e).ok).toBe(true)
  expect(q.claim(2, 1)).toMatchObject([{ root, parent: root, id: input.id, assignment: input.assignment, generation: 1, mustRecheckParentPermissions: true }])
  expect(second.enqueue(input, e)).toEqual({ ok: true, state: "claimed" })
  expect(second.claim(2, 1)).toEqual([])
})

test("a failed edge write rolls back the task", () => {
  const q = setup(), e = epoch(q)
  q.enqueue(input, e)
  q.db.run("CREATE TRIGGER reject_edge BEFORE INSERT ON aq_edges BEGIN SELECT RAISE(ABORT,'edge'); END")
  expect(() => q.enqueue({ ...input, id: "b", dependsOn: [input.id] }, e)).toThrow("edge")
  expect(q.db.query("SELECT id FROM agent_queue WHERE id='b'").get()).toBeNull()
})

test("each transition checks token and generation independently", () => {
  const q = setup(), e = epoch(q)
  q.enqueue(input, e)
  const first = q.claim(1, 1)[0]!
  expect(q.done(first)).toBe(false)
  expect(q.release(first)).toBe(true)
  const next = q.claim(1, 1)[0]!
  expect(next.generation).toBe(2)
  const stale = [{ ...next, token: first.token }, { ...next, generation: first.generation }]
  for (const lease of stale) {
    expect(q.markSent(lease)).toBe(false)
    expect(q.release(lease)).toBe(false)
    expect(q.fail(lease, "failed")).toBe(false)
  }
  expect(q.markSent(next)).toBe(true)
  expect(q.markSent(next)).toBe(false)
  expect(q.release(next)).toBe(false)
  for (const lease of stale) expect(q.done(lease)).toBe(false)
  expect(q.done(next)).toBe(true)
  expect(q.done(next)).toBe(false)
})

test("a diamond unlocks only after both sides finish", () => {
  const q = setup(), e = epoch(q)
  q.enqueue(input, e)
  for (const id of ["b", "c"]) q.enqueue({ ...input, id, dependsOn: [input.id] }, e)
  q.enqueue({ ...input, id: "d", dependsOn: ["b", "b", "c"] }, e)
  for (const id of [input.id, "b", "c", "d"]) {
    const lease = q.claim(1, 1)[0]!
    expect(lease.id).toBe(id)
    expect(q.markSent(lease)).toBe(true)
    expect(q.done(lease)).toBe(true)
    expect(q.done(lease)).toBe(false)
    if (id === "b") expect(q.db.query("SELECT pending FROM agent_queue WHERE id='d'").get()).toEqual({ pending: 1 })
  }
})

test("failure crosses a long chain and cancels late consumers with the original cause", () => {
  const q = setup(), e = epoch(q)
  q.db.transaction(() => {
    for (let i = 0; i <= 2000; i++) q.enqueue({ ...input, id: `${i}`, dependsOn: i ? [`${i - 1}`] : [] }, e)
  })()
  const lease = q.claim(1, 1)[0]!
  expect(q.markSent(lease)).toBe(true)
  expect(q.fail(lease, "stopped")).toBe(true)
  expect(q.enqueue({ ...input, dependsOn: ["2000"] }, e)).toEqual({ ok: true, state: "cancelled" })
  expect(q.db.query("SELECT cause,reason FROM agent_queue WHERE id=?").get(input.id)).toEqual({ cause: "0", reason: "stopped" })
  expect(q.claim(1, 1)).toEqual([])
})

test("reopening retries only unsent claims and preserves age and terminal states", () => {
  const { open, ...initial } = setup()
  let q = initial
  function restart() {
    q.db.close()
    q = open()
    q.recover()
    q.recover()
  }
  const e = epoch(q)
  q.enqueue(input, e)
  restart()
  const first = q.claim(1, 1)[0]!
  restart()
  q.enqueue({ ...input, id: "a", arrival: 2 }, e)
  const retry = q.claim(1, 2)[0]!
  expect(retry.id).toBe(first.id)
  expect(retry.generation).toBe(2)
  expect(q.markSent(first)).toBe(false)
  expect(q.markSent(retry)).toBe(true)
  restart()
  expect(q.done(retry)).toBe(false)
  q.enqueue({ ...input, id: "blocked", dependsOn: [input.id] }, e)
  const a = q.claim(1, 2)[0]!
  expect(q.markSent(a) && q.done(a)).toBe(true)
  q.enqueue({ ...input, id: "b" }, e)
  expect(q.fail(q.claim(1, 2)[0]!, "failure")).toBe(true)
  restart()
  for (const [id, state] of [[input.id, "doubtful"], ["a", "done"], ["b", "failed"]] as const) {
    expect(q.db.query("SELECT state,token FROM agent_queue WHERE id=?").get(id)).toEqual({ state, token: null })
  }
  expect(q.claim(10, 2)).toEqual([])
})

test("stop fences even empty chats; fresh requests and unrelated roots survive", () => {
  const q = setup(), e = epoch(q), foreign = epoch(q, [other])
  expect(q.cancelTree(root)).toBe(0)
  expect(q.enqueue(input, e)).toMatchObject({ reason: "stale" })
  const fresh = epoch(q)
  expect(q.enqueue(input, fresh).ok).toBe(true)
  const lease = q.claim(1, 1)[0]!
  q.enqueue({ ...input, root: other, parent: other, id: "other" }, foreign)
  const second = q.open()
  expect(second.cancelTree(root)).toBe(1)
  expect(q.markSent(lease)).toBe(false)
  expect(q.release(lease)).toBe(false)
  expect(q.enqueue({ ...input, id: "late" }, fresh)).toMatchObject({ reason: "stale" })
  const reopened = q.open()
  reopened.recover()
  expect(reopened.enqueue(input, epoch(reopened))).toEqual({ ok: true, state: "cancelled" })
  expect(reopened.claim(2, 1).map(c => c.id)).toEqual(["other"])
  expect(q.enqueue({ ...input, id: "again" }, epoch(q)).ok).toBe(true)
  const sent = q.claim(1, 1)[0]!
  expect(q.markSent(sent)).toBe(true)
  expect(second.cancelTree(root)).toBe(1)
  expect(q.done(sent)).toBe(false)
  expect(second.cancelTree(root)).toBe(0)
})

test("branch stops reach grandchildren and explicit consumers, not independent siblings", () => {
  const q = setup(), leaf = "ses_01J0000000000003", sibling = "ses_01J0000000000004"
  const path = [root, other, leaf], old = epoch(q, path), sister = epoch(q, [root, sibling])
  expect(q.readEpoch(root, leaf, [root, leaf])).toMatchObject({ reason: "conflict" })
  expect(q.readEpoch(root, leaf, [root, other, other, leaf])).toMatchObject({ reason: "invalid" })
  expect(q.readEpoch(root, other, [other])).toMatchObject({ reason: "invalid" })
  const local = { ...input, parent: leaf }, adjacent = { ...input, parent: sibling }
  q.enqueue(local, old)
  const lease = q.claim(1, 1)[0]!
  q.enqueue({ ...adjacent, id: "dependent", dependsOn: [input.id] }, sister)
  q.enqueue({ ...adjacent, id: "indirect", dependsOn: ["dependent"] }, sister)
  q.enqueue({ ...adjacent, id: "independent" }, sister)
  expect(q.cancelTree(root, other)).toBe(3)
  expect(q.cancelTree(root, other)).toBe(0)
  expect(q.markSent(lease)).toBe(false)
  expect(q.db.query("SELECT cause,reason FROM agent_queue WHERE id='indirect'").get()).toEqual({ cause: input.id, reason: "cancelled" })
  expect(q.enqueue({ ...local, id: "late" }, old)).toMatchObject({ reason: "stale" })
  expect(q.enqueue({ ...local, id: "again" }, epoch(q, path)).ok).toBe(true)
  expect(q.enqueue({ ...adjacent, id: "new" }, sister).ok).toBe(true)
  expect(q.claim(10, 1).map(c => c.id)).toEqual(["again", "independent", "new"])
})

test("indexed ready and branch pages, then stop 10,000 blocked, waiting and claimed tasks", () => {
  const q = setup(), e = epoch(q)
  q.db.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const result = q.enqueue({ ...input, id: String(i), dependsOn: i >= 100 ? ["0"] : [] }, e)
      if (!result.ok) throw new Error(result.message)
    }
  })()
  function plan(sql: string, index: string, ...args: (string | number)[]) {
    const statement = q.db.prepare<{ detail: string }, (string | number)[]>(`EXPLAIN QUERY PLAN ${sql}`)
    const details = statement.all(...args).map(row => row.detail).join("\n")
    statement.finalize()
    expect(details).toContain(index)
    expect(details).not.toMatch(/TEMP B-TREE|SCAN agent_queue(?! USING (?:COVERING )?INDEX aq_urgent)/)
    expect(sql).toMatch(/LIMIT (1|256)\b/)
  }
  plan(urgentReady, "aq_urgent")
  plan(oldestReady, "aq_oldest", 1)
  plan(children, "aq_children", root, root, "")
  plan(cancelPage("parent"), "aq_parent", root)
  plan(cancelPage("root"), "aq_root", root)
  const leases = q.claim(32, 1)
  expect(leases.length).toBe(32)
  expect(q.cancelTree(root)).toBe(10_000)
  expect(q.cancelTree(root)).toBe(0)
  for (const lease of leases) expect(q.markSent(lease)).toBe(false)
  expect(q.claim(1, 1)).toEqual([])
})
