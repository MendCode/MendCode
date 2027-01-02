import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { openStore } from "@mendcode/store"
import { MAX_FRAME_BYTES, type SessionId } from "@mendcode/protocol"
import { pacer } from "../src/pacer"
import { createSessionAutomation } from "../src/session-automation"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "mc-freeze-"))
  let at = 1_000
  const store = openStore({ dir, now: () => at++ })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close())
  const automation = createSessionAutomation({ store, foreground: () => undefined, loops: () => [], tasks: () => [] })
  return { dir, store, automation }
}
const sid = (n: number) => `ses_01FREEZE0000${String(n).padStart(4, "0")}` as SessionId
const tid = (n: number) => `trn_01FREEZE0000${String(n).padStart(4, "0")}`

test("one read of the table gives every bot the chats a query of its own gave it", () => {
  const { dir, store, automation } = boot()
  for (let n = 0; n < 60; n++) {
    store.createSession({ id: sid(n), directory: dir, title: n % 7 ? `Chat ${n}` : "" })
    if (n % 3 === 0) store.setSessionAgent(sid(n), n % 2 ? "calm" : "loud")
    if (n % 5 === 0) store.sessionSink.append({ type: "session.permission", sessionId: sid(n), mode: "plan" } as never)
    if (n % 4 === 0) store.setSessionModel(sid(n), { model: n % 8 ? "acp:one/a" : "acp:one" } as never)
    if (n % 11 === 0) store.setSessionArchived(sid(n), true)
  }
  const roster = store.sessionRoster()
  for (const agent of ["calm", "loud", "build", "plan", "nobody"]) {
    expect([agent, roster.filter((chat) => chat.agent === agent).slice(0, 100).map((chat) => chat.sessionId)])
      .toEqual([agent, automation.list({ agent, roots: true, limit: 100 }).map((chat) => chat.sessionId)])
  }
  for (const model of ["acp:one", "acp:one/a", "acp:two"]) {
    expect([model, roster.filter((chat) => !chat.empty && chat.model?.startsWith(model)).map((chat) => chat.sessionId)])
      .toEqual([model, automation.list({ model, roots: true, limit: 100, hideEmpty: true }).map((chat) => chat.sessionId)])
  }
})

test("what a chat still asks is the same as reading its whole log, for any order of questions, answers and turn ends", () => {
  const { dir, store } = boot()
  const db = new Database(path.join(dir, "mendd.db"))
  cleanups.push(() => db.close())
  let seed = 7
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const insert = db.query("INSERT INTO events(session_id, seq, type, at, payload) VALUES (?, ?, ?, 1, ?)")
  const whole = db.query<{ seq: number }, [string]>(`SELECT e.seq FROM events e WHERE e.session_id = ?1 AND e.type = 'server.request'
    AND NOT EXISTS (SELECT 1 FROM events r WHERE r.session_id = e.session_id AND r.seq > e.seq AND ((r.type IN ('turn.completed', 'turn.failed', 'turn.cancelled', 'turn.interrupted') AND COALESCE(json_extract(e.payload, '$.async'), 0) = 0) OR (r.type = 'server.request.resolved' AND json_extract(r.payload, '$.requestId') = json_extract(e.payload, '$.requestId')))) ORDER BY e.seq DESC LIMIT 100`)
  let open = 0
  for (let n = 0; n < 120; n++) {
    const id = sid(n)
    store.createSession({ id, directory: dir, title: `Chat ${n}` })
    for (let seq = 10; seq < 10 + pick(14); seq++) {
      const requestId = `req_${pick(4)}`
      const kind = pick(6)
      if (kind < 3) insert.run(id, seq, "server.request", JSON.stringify({ type: "server.request", sessionId: id, requestId, kind: "question", ...(pick(2) ? { async: true } : {}) }))
      else if (kind < 5) insert.run(id, seq, "server.request.resolved", JSON.stringify({ type: "server.request.resolved", sessionId: id, requestId }))
      else insert.run(id, seq, ["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"][pick(4)]!, JSON.stringify({ sessionId: id, turnId: tid(n) }))
    }
    const expected = whole.all(id).map((row) => row.seq)
    open += expected.length
    expect([n, store.pendingRequestsOf(id).map((event) => event.seq)]).toEqual([n, expected])
  }
  expect(open).toBeGreaterThan(50)
})

test("a paced list is the same list, and others run while it is put together", async () => {
  const { dir, store, automation } = boot()
  for (let n = 0; n < 400; n++) store.createSession({ id: sid(n), directory: dir, title: `Chat ${n}` })
  let rests = 0
  const slow = { away: [], children: () => [] }
  const paced = await automation.listPaced({ limit: 400 }, slow, async () => { rests++; if (rests === 50) store.createSession({ id: sid(9_000), directory: dir, title: "Meanwhile" }) })
  expect(paced.map((chat) => chat.sessionId)).toEqual(automation.list({ limit: 401 }).map((chat) => chat.sessionId).filter((id) => id !== sid(9_000)))
  expect(rests).toBeGreaterThan(50)
})

test("a chat that leaves a page already read does not make the next page skip one", async () => {
  const { dir, store, automation } = boot()
  for (let n = 0; n < 600; n++) store.createSession({ id: sid(n), directory: dir, title: `Chat ${n}` })
  const all = store.listSessions({ limit: 500 }).map((chat) => chat.sessionId)
  let rests = 0
  const paced = await automation.listPaced({ limit: 600 }, { away: [], children: () => [] }, async () => { if (++rests === 50) store.deleteSession(all[0]!) })
  expect(new Set(paced.map((chat) => chat.sessionId).filter((id) => id !== all[0])).size).toBe(599)
})

test("a row read again for what happened meanwhile still passes the list's filters", async () => {
  const { dir, store, automation } = boot()
  const id = sid(1)
  store.createSession({ id, directory: dir, title: "Asking" })
  const db = new Database(path.join(dir, "mendd.db"))
  cleanups.push(() => db.close())
  const insert = db.query("INSERT INTO events(session_id, seq, type, at, payload) VALUES (?, ?, ?, 1, ?)")
  insert.run(id, 100, "server.request", JSON.stringify({ type: "server.request", sessionId: id, requestId: "req_1", kind: "question" }))
  db.query("UPDATE sessions SET last_seq = 100 WHERE id = ?").run(id)
  const options = { state: "waiting" as const }
  const paced = await automation.listPaced(options)
  expect(paced.map((chat) => chat.sessionId)).toEqual([id])
  expect(automation.reread(paced, options, new Set([id])).map((chat) => chat.sessionId)).toEqual([id])
  insert.run(id, 101, "server.request.resolved", JSON.stringify({ type: "server.request.resolved", sessionId: id, requestId: "req_1" }))
  db.query("UPDATE sessions SET last_seq = 101 WHERE id = ?").run(id)
  expect(automation.reread(paced, options, new Set([id]))).toEqual([])
})

test("a row read again still matches the search and the archive filter, also in a list asked by id", () => {
  const { dir, store, automation } = boot()
  const [renamed, archived] = [sid(1), sid(2)]
  for (const id of [renamed, archived]) store.createSession({ id, directory: dir, title: "invoice" })
  const found = automation.list({ search: "invoice" })
  store.renameSession(renamed, "Holiday")
  expect(automation.reread(found, { search: "invoice" }, new Set([renamed])).map((chat) => chat.sessionId)).toEqual([archived])
  const options = { ids: [archived] }
  const asked = automation.list(options)
  store.setSessionArchived(archived, true)
  expect(automation.reread(asked, options, new Set([archived]))).toEqual([])
})

test("a short list does not read every id of a long one", () => {
  const { dir, store, automation } = boot()
  for (let n = 0; n < 501; n++) store.createSession({ id: sid(n), directory: dir, title: `Chat ${n}` })
  const all = store.sessionIds.bind(store)
  let read = 0
  store.sessionIds = (query) => (read++, all(query))
  expect(automation.list({ limit: 1 })).toHaveLength(1)
  expect(read).toBe(0)
})

test("a chat too long for one answer is cut from its largest part, oldest first, without measuring it again for every entry", () => {
  const { dir, store, automation } = boot()
  const id = sid(1)
  store.createSession({ id, directory: dir, title: "Long" })
  const db = new Database(path.join(dir, "mendd.db"))
  cleanups.push(() => db.close())
  const insert = db.query("INSERT INTO events(session_id, seq, type, at, payload) VALUES (?, ?, 'notice', 1, ?)")
  db.transaction(() => { for (let seq = 10; seq < 510; seq++) insert.run(id, seq, JSON.stringify({ type: "notice", sessionId: id, text: `ñ${seq}`.padEnd(700, "x") })) })()
  db.query("UPDATE sessions SET last_seq = 509 WHERE id = ?").run(id)
  const answer = automation.inspect(id)!
  const bytes = Buffer.byteLength(JSON.stringify(answer))
  expect(answer.truncated).toBe(true)
  expect(bytes).toBeLessThanOrEqual(MAX_FRAME_BYTES - 8_000)
  // Exactly as many as fit: one more would not.
  expect(bytes).toBeGreaterThan(MAX_FRAME_BYTES - 8_000 - 1_000)
  expect(answer.events.at(-1)!.seq).toBe(509)
})

test("long answers asked at once take turns: whoever asks something short waits for one slice, not for all of them", async () => {
  const work = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) { /* busy */ } }
  let worst = 0
  let done = false
  const watch = (async () => { while (!done) { const at = performance.now(); await new Promise((resolve) => setImmediate(resolve)); worst = Math.max(worst, performance.now() - at) } })()
  await Promise.all(Array.from({ length: 12 }, async () => {
    const rest = pacer()
    await Promise.resolve()
    for (let n = 0; n < 6; n++) { work(5); await rest() }
  }))
  done = true
  await watch
  // Twelve in a row were 12 x 10 ms per round.
  expect(worst).toBeLessThan(90)
})
