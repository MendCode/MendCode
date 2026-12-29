import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type ItemId, type SessionId } from "@mendcode/protocol"
import { openStore, type Store } from "../src"
import { ITEM_ROWS, ITEM_ROWS_ALL, STARTS_BEFORE } from "../src/item-rows"

const ids = createIdFactory()
const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function open() {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-item-rows-"))
  const store = openStore({ dir })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close())
  const sessionId = ids("session")
  store.createSession({ id: sessionId, directory: "/repo", title: "t" })
  return { store, dir, sessionId }
}

function turn(store: Store, sessionId: SessionId, options: { toolStatus?: "ok" | "error" } = {}) {
  const turnId = ids("turn")
  const tool = ids("item")
  const answer = ids("item")
  store.sessionSink.append({ type: "turn.started", sessionId, turnId, queueId: ids("queue") })
  store.sessionSink.append({ type: "item.started", sessionId, turnId, itemId: tool, kind: "tool_call", meta: { tool: "read" } })
  store.sessionSink.append({ type: "item.completed", sessionId, itemId: tool, status: options.toolStatus ?? "ok", text: "output" })
  store.sessionSink.append({ type: "item.started", sessionId, turnId, itemId: answer, kind: "agent_message" })
  store.sessionSink.append({ type: "item.completed", sessionId, itemId: answer, status: "ok", text: "answer" })
  store.sessionSink.append({ type: "turn.completed", sessionId, turnId })
  return { turnId, tool, answer }
}

/** The schema of a real store, with the temp table its connection keeps for sealed rows. */
function plan(dir: string, sql: string, params: Array<string | number>) {
  const db = new Database(path.join(dir, "mendd.db"), { readonly: true })
  try {
    db.run("CREATE TEMP TABLE sealed_rows (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(session_id, seq)) WITHOUT ROWID")
    db.run("CREATE INDEX temp.sealed_rows_item ON sealed_rows(session_id, json_extract(payload, '$.itemId'), seq) WHERE type IN ('item.started', 'item.delta', 'item.completed')")
    return db.query<{ detail: string }, Array<string | number>>(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((row) => row.detail)
  } finally {
    db.close()
  }
}

test("an item is sought on its index in every branch, never by reading its session", () => {
  const { store, dir, sessionId } = open()
  const { answer } = turn(store, sessionId)
  for (const rows of [ITEM_ROWS, ITEM_ROWS_ALL]) {
    const steps = plan(dir, `SELECT seq FROM (${rows}) WHERE type = 'item.completed' ORDER BY seq DESC LIMIT 1`, [sessionId, answer, JSON.stringify([sessionId])])
    // The inherited rows are sought by address: the prefix is never read whole for an item.
    expect(steps.filter((step) => /^(SEARCH|SCAN) (p|transcript_prefix)\b/.test(step))).toEqual([expect.stringMatching(/USING (COVERING )?INDEX transcript_prefix_parent \(parent_id=\? AND parent_seq=\? AND session_id=\?\)/)])
    const events = steps.filter((step) => /^(SEARCH|SCAN) (o|e|s|temp\.sealed_rows|sealed_rows)\b/.test(step))
    expect(events).toHaveLength(rows === ITEM_ROWS ? 2 : 3)
    for (const step of events) expect(step).toMatch(/USING INDEX (events_message_item|sealed_rows_item) \(session_id=\? AND <expr>=\?/)
  }
})

test("a page of starts reads each branch in key order, without sorting the session", () => {
  const { store, dir, sessionId } = open()
  turn(store, sessionId)
  const steps = plan(dir, STARTS_BEFORE, [sessionId, 1000, 64])
  for (const table of ["events", "p"]) expect(steps.some((step) => step.startsWith(`SEARCH ${table} USING PRIMARY KEY (session_id=? AND seq<?)`))).toBe(true)
  // Only the merge of the three pages sorts.
  expect(steps.filter((step) => step.includes("TEMP B-TREE")).length).toBeLessThanOrEqual(1)
})

test("recall finds one item exactly when its page shows it", () => {
  const { store, sessionId } = open()
  const good = turn(store, sessionId)
  const failed = turn(store, sessionId, { toolStatus: "error" })
  const page = store.recall.page(sessionId, Number.MAX_SAFE_INTEGER, 100).map((start) => start.itemId)
  expect(page).toEqual([failed.answer, good.answer, good.tool])
  for (const itemId of [good.tool, good.answer, failed.tool, failed.answer]) {
    expect(store.recall.item(sessionId, itemId)?.itemId).toBe(page.includes(itemId) ? itemId : undefined as never)
  }
  expect(store.recall.item(sessionId, ids("item") as ItemId)).toBeUndefined()
  // Pages continue from a cursor without a gap or a repeat.
  const first = store.recall.page(sessionId, Number.MAX_SAFE_INTEGER, 2)
  const rest = store.recall.page(sessionId, first.at(-1)!.seq, 100)
  expect([...first, ...rest].map((start) => start.itemId)).toEqual(page)
})

test("a fork, and a fork of it, find the items they share with their parent and their own", () => {
  const { store, sessionId } = open()
  const shared = turn(store, sessionId)
  const fork = (from: SessionId, throughTurnId: string) => {
    const id = ids("session")
    store.createSession({ id, directory: "/repo", title: "fork" })
    store.forkConversation(from, id, { throughTurnId, cuts: {} })
    return id
  }
  const child = fork(sessionId, shared.turnId)
  const later = turn(store, sessionId)
  const own = turn(store, child)
  const grandchild = fork(child, own.turnId)
  for (const id of [child, grandchild]) {
    const page = store.recall.page(id, Number.MAX_SAFE_INTEGER, 100)
    expect(page.map((start) => start.itemId)).toEqual([own.answer, own.tool, shared.answer, shared.tool])
    for (const start of page) {
      expect(store.recall.item(id, start.itemId)).toEqual(start)
      expect(store.itemStart(id, start.itemId)).toMatchObject({ sessionId: id, seq: start.seq, itemId: start.itemId })
    }
    // What the parent did after the fork is not the fork's.
    expect(store.recall.item(id, later.answer)).toBeUndefined()
    expect(store.itemStart(id, later.answer)).toBeUndefined()
  }
  // Two forks of one parent: once it is deleted, the second reads the shared rows from the first, never its parent before.
  const siblings = [fork(sessionId, shared.turnId), fork(sessionId, shared.turnId)]
  for (const id of siblings) expect(store.itemStart(id, shared.answer)?.itemId).toBe(shared.answer)
  // Deleting the parent hands its rows to a fork; the forks still find every item, also those asked for before.
  for (const [gone, left] of [[sessionId, [child, grandchild]], [child, [grandchild]]] as const) {
    store.deleteSession(gone)
    for (const id of left) {
      const page = store.recall.page(id, Number.MAX_SAFE_INTEGER, 100)
      expect(page.map((start) => start.itemId)).toEqual([own.answer, own.tool, shared.answer, shared.tool])
      for (const start of page) expect(store.itemStart(id, start.itemId)?.itemId).toBe(start.itemId)
    }
    for (const id of siblings) {
      expect(store.itemStart(id, shared.answer)?.itemId).toBe(shared.answer)
      expect(store.recall.page(id, Number.MAX_SAFE_INTEGER, 100).map((start) => start.itemId)).toEqual([shared.answer, shared.tool])
    }
  }
})
