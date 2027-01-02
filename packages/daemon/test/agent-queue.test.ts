import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAgentQueueStore } from "../../store/src/agent-queue"
import { createAgentQueueScheduler } from "../src/agent-queue"

const root = "ses_01J0000000000001"
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function database() {
  const dir = mkdtempSync(join(tmpdir(), "scheduler-"))
  dirs.push(dir)
  return join(dir, "test.db")
}
function setup(file: string, now: number) {
  const db = new Database(file)
  const store = createAgentQueueStore(db)
  const result = store.readEpoch(root, root, [root])
  if (!result.ok) throw new Error(result.message)
  const { epoch } = result
  function add(id: string, urgent = false, arrival = 0) {
    const queued = store.enqueue({ id, root, parent: root, assignment: id, arrival, urgent }, epoch)
    if (!queued.ok) throw new Error(queued.message)
  }
  return { db, store, add, ...createAgentQueueScheduler(store, () => now) }
}

test("startup entry points do not load the queue; invalid or zero places never touch storage", () => {
  for (const file of ["../src/daemon.ts", "../../store/src/index.ts", "../../protocol/src/index.ts"]) {
    expect(readFileSync(join(import.meta.dir, file), "utf8")).not.toContain("agent-queue")
  }
  const scheduler = createAgentQueueScheduler({ claim() { throw new Error("unexpected write") } })
  expect(scheduler.claim(0)).toEqual([])
  for (const count of [-1, 1.5, Infinity, NaN]) expect(() => scheduler.claim(count)).toThrow(RangeError)
})

for (const age of [119_999, 120_000]) {
  test(`fifth grant at ${age}ms across batches and restart`, () => {
    const file = database(), q = setup(file, age)
    q.add("normal")
    for (const id of ["b", "a", "c", "d"]) q.add(id, true, 1)
    expect(q.claim(3).map(c => c.id)).toEqual(["a", "b", "c"])
    q.add("e", true, 2)
    expect(q.claim(1)[0]?.id).toBe("d")
    q.db.close()
    const reopened = setup(file, age)
    reopened.add("f", true, 3)
    expect(reopened.claim(1)[0]?.id).toBe(age === 120_000 ? "normal" : "e")
    reopened.db.close()
  })
}

test("10,000 tasks finish exactly once in at most 32 places", () => {
  const q = setup(database(), 120_000)
  q.db.transaction(() => {
    for (let i = 0; i < 10_000; i++) q.add(String(i), i % 2 === 0)
  })()
  const finished = new Set<string>()
  let peak = 0
  for (;;) {
    const batch = q.claim(32)
    if (!batch.length) break
    peak = Math.max(peak, batch.length)
    q.db.transaction(() => {
      for (const lease of batch) {
        if (finished.has(lease.id) || !q.store.markSent(lease) || !q.store.done(lease)) throw new Error("Invalid completion")
        finished.add(lease.id)
      }
    })()
  }
  expect(peak).toBe(32)
  expect(finished.size).toBe(10_000)
  expect(q.db.query("SELECT count(*) AS n FROM agent_queue WHERE state='done'").get()).toEqual({ n: 10_000 })
  q.db.close()
})
