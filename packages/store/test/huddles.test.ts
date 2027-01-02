import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHuddleStore } from "../src/huddles"
import { openStore } from "../src"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function setup() { const dir = mkdtempSync(path.join(tmpdir(), "huddle-")); dirs.push(dir); const db = new Database(path.join(dir, "test.db")); return { db, store: createHuddleStore(db) } }
const session = (n: number) => `ses_${n.toString().padStart(16, "0")}`
function roomOf(result: ReturnType<ReturnType<typeof createHuddleStore>["create"]>) { if (!result.ok) throw new Error(result.message); return result.room }

test("schema is lazy and persists", () => {
  const { db, store } = setup()
  try { expect(db.query("SELECT name FROM sqlite_master WHERE name='huddles'").get()).toBeNull(); const room = roomOf(store.create(session(1), [])); expect(db.query("SELECT name FROM sqlite_master WHERE name='huddles'").get()).not.toBeNull(); expect(store.list(session(1))).toEqual({ ok: true, rooms: [room] }) } finally { db.close() }
})

test("twenty members receive 190 messages each in order across pages", () => {
  const { db, store } = setup()
  try {
    const members = Array.from({ length: 20 }, (_, i) => session(i + 1)); const room = roomOf(store.create(members[0]!, members))
    for (let i = 0; i < 200; i++) expect(store.post(members[i % 20]!, room, { summary: `message ${i + 1}`, detail: "detail" }).ok).toBe(true)
    for (const actor of members) {
      const received: number[] = []
      for (;;) { const delivery = store.pending(actor, room, 700); if (!delivery.ok) throw new Error(delivery.message); received.push(...Array.from(delivery.text.matchAll(/#(\d+) ses_/g), (m) => Number(m[1]))); expect(store.confirm(actor, room, delivery.receipt).ok).toBe(true); if (!delivery.more) break }
      expect(received).toEqual(Array.from({ length: 200 }, (_, i) => i + 1).filter((n) => members[(n - 1) % 20] !== actor))
    }
    expect(db.query<{ n: number }, []>("SELECT count(*) n FROM huddle_messages").get()!.n).toBe(200)
  } finally { db.close() }
})

test("unconfirmed reads repeat and confirmed reads advance", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); store.post(session(1), room, { detail: "hello" }); const a = store.pending(session(2), room); const b = store.pending(session(2), room); if (!a.ok || !b.ok) throw new Error("delivery"); expect(a.text).toBe(b.text); expect(store.confirm(session(2), room, b.receipt).ok).toBe(true); const c = store.pending(session(2), room); if (!c.ok) throw new Error(c.message); expect(c.text).toBe("") } finally { db.close() }
})

test("full kinds and missing summaries retain detail", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); for (const kind of ["decision", "correction", "blocker"]) store.post(session(1), room, { kind, summary: "line", detail: `full ${kind}\nsecond` }); store.post(session(1), room, { detail: "full note" }); const d = store.pending(session(2), room); if (!d.ok) throw new Error(d.message); for (const text of ["full decision", "full correction", "full blocker", "full note", "> second"]) expect(d.text).toContain(text) } finally { db.close() }
})

test("overlapping reservations reveal the holder", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); expect(store.reserve(session(1), room, { kind: "path", key: "src/a" }).ok).toBe(true); expect(store.reserve(session(2), room, { kind: "path", key: "src" })).toMatchObject({ ok: false, reason: "reserved", holder: session(1) }) } finally { db.close() }
})

test("correction blocks writing until confirmed", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); const path = { kind: "path", key: "src/a" }; store.post(session(1), room, { kind: "correction", detail: "fix" }); expect(store.checkWrite(session(2), room, path)).toMatchObject({ ok: false, reason: "correction" }); const d = store.pending(session(2), room); if (!d.ok) throw new Error(d.message); store.confirm(session(2), room, d.receipt); expect(store.checkWrite(session(2), room, path)).toEqual({ ok: true }) } finally { db.close() }
})

test("nonmembers cannot read or post and size limits reject excess", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [])); expect(store.open(session(2), room, 1)).toMatchObject({ ok: false, reason: "unavailable" }); expect(store.post(session(2), room, { detail: "x" })).toMatchObject({ ok: false, reason: "unavailable" }); expect(store.post(session(1), room, { detail: "x".repeat(8001) })).toMatchObject({ ok: false, reason: "limit" }) } finally { db.close() }
})

test("byte budget does not skip the first large message", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); store.post(session(1), room, { detail: "😀".repeat(100) }); store.post(session(1), room, { detail: "small" }); const d = store.pending(session(2), room, 10); if (!d.ok) throw new Error(d.message); expect(d.text).toBe(""); expect(d.more).toBe(true); expect(d.requiredBytes).toBeGreaterThan(10); store.confirm(session(2), room, d.receipt); const full = store.pending(session(2), room, 2000); if (!full.ok) throw new Error(full.message); expect(full.text).toContain("😀".repeat(100)); expect(full.text).toContain("small") } finally { db.close() }
})

test("new posts stay pending after a prepared delivery is confirmed", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); store.post(session(1), room, { detail: "first" }); const first = store.pending(session(2), room); if (!first.ok) throw new Error(first.message); store.post(session(1), room, { detail: "second" }); const again = store.pending(session(2), room); if (!again.ok) throw new Error(again.message); expect(again.text).toBe(first.text); expect(store.confirm(session(2), room, again.receipt).ok).toBe(true); const next = store.pending(session(2), room); if (!next.ok) throw new Error(next.message); expect(next.text).toContain("second") } finally { db.close() }
})

test("unicode delivery fits its exact UTF-8 byte budget", () => {
  const { db, store } = setup(); try { const room = roomOf(store.create(session(1), [session(2)])); store.post(session(1), room, { detail: "😀 café" }); const full = store.pending(session(2), room); if (!full.ok) throw new Error(full.message); const size = Buffer.byteLength(full.text); const short = store.pending(session(2), room, size - 1); if (!short.ok) throw new Error(short.message); expect(short.text).toBe(short.notice!); expect(short.requiredBytes).toBe(size); const exact = store.pending(session(2), room, size); if (!exact.ok) throw new Error(exact.message); expect(exact.text).toBe(full.text); expect(Buffer.byteLength(exact.text)).toBe(size) } finally { db.close() }
})

test("a blocked first message includes the notice exactly when it fits", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), room = roomOf(store.create(a, [b]))
    store.post(a, room, { detail: "large message" })
    const notice = "More messages remain pending.", size = Buffer.byteLength(notice)
    const below = store.pending(b, room, size - 1), exact = store.pending(b, room, size)
    if (!below.ok || !exact.ok) throw new Error("delivery")
    expect(below.text).toBe(""); expect(exact.text).toBe(notice)
    expect(exact.more).toBe(true); expect(exact.requiredBytes).toBeGreaterThan(size)
    expect(exact.receipt).toBe(below.receipt)
    expect(store.confirm(b, room, exact.receipt).ok).toBe(true)
    const full = store.pending(b, room); if (!full.ok) throw new Error(full.message)
    expect(full.text).toContain("large message")
  } finally { db.close() }
})

test("receipts survive repeated preparations and reject other memberships", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), c = session(3), room = roomOf(store.create(a, [b, c]))
    store.post(a, room, { detail: "first" }); store.post(a, room, { detail: "second" })
    const small = store.pending(b, room, 125), large = store.pending(b, room, 1000)
    if (!small.ok || !large.ok) throw new Error("delivery")
    expect(small.more).toBe(true)
    expect(store.confirm(c, room, large.receipt)).toMatchObject({ reason: "invalid_receipt" })
    expect(store.confirm(b, room, `${large.receipt}x`)).toMatchObject({ reason: "invalid_receipt" })
    expect(store.confirm(b, room, large.receipt).ok).toBe(true)
    expect(store.confirm(b, room, small.receipt).ok).toBe(true)
    expect(store.confirm(b, room, large.receipt).ok).toBe(true)
    store.leave(b, room); store.addMember(room, b)
    expect(store.confirm(b, room, large.receipt)).toMatchObject({ reason: "invalid_receipt" })
  } finally { db.close() }
})

test("each size and count limit accepts its maximum and rejects one more", () => {
  const { db, store } = setup()
  try {
    const members = Array.from({ length: 100 }, (_, i) => session(i + 1)), a = members[0]!
    const room = roomOf(store.create(a, members))
    expect(store.create(a, [...members, session(101)])).toMatchObject({ reason: "limit", message: expect.stringContaining("100") })
    expect(store.addMember(room, session(101))).toMatchObject({ reason: "limit" })
    expect(store.post(a, room, { detail: "d".repeat(8000), summary: "s".repeat(256), mentions: members }).ok).toBe(true)
    for (const input of [{ detail: "d".repeat(8001) }, { detail: "x", summary: "s".repeat(257) }, { detail: "x", mentions: [...members, a] }]) {
      expect(store.post(a, room, input)).toMatchObject({ reason: "limit" })
    }
    expect(store.reserve(a, room, { kind: "task", key: "x".repeat(4096) }).ok).toBe(true)
    expect(store.reserve(a, room, { kind: "task", key: "x".repeat(4097) })).toMatchObject({ reason: "limit" })
    for (let i = 0; i < 99; i++) expect(store.reserve(a, room, { kind: "task", key: `task-${i}` }).ok).toBe(true)
    expect(store.reserve(a, room, { kind: "task", key: "overflow" })).toMatchObject({ reason: "limit" })
    expect(store.reserve(a, room, { kind: "task", key: "task-0" }).ok).toBe(true)
    const next = store.post(a, room, { detail: "next" }); if (!next.ok) throw new Error(next.message); expect(next.message.number).toBe(2)
  } finally { db.close() }
})

test("schema is absent on startup and data survives closing and reopening", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-start-")); dirs.push(dir)
  await import("../../daemon/src/huddle")
  const opened = openStore({ dir }); opened.close()
  let db = new Database(path.join(dir, "mendd.db"))
  let room = ""
  try {
    const names = () => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'huddle%'").all()
    expect(names()).toEqual([])
    const store = createHuddleStore(db); expect(names()).toEqual([])
    room = roomOf(store.create(session(1), [session(2)])); store.post(session(1), room, { detail: "persistent" })
    expect(names()).toHaveLength(4)
  } finally { db.close() }
  db = new Database(path.join(dir, "mendd.db"))
  try { const store = createHuddleStore(db); expect(store.open(session(2), room, 1)).toMatchObject({ ok: true, message: { detail: "persistent" } }); expect(store.list(session(2))).toMatchObject({ rooms: [room] }) } finally { db.close() }
  for (const file of ["packages/store/src/index.ts", "packages/daemon/src/index.ts"]) expect(readFileSync(file, "utf8")).not.toContain("./huddle")
})

test("two connections serialize conflicting file and folder reservations", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-lock-")); dirs.push(dir)
  const file = path.join(dir, "test.db"), db1 = new Database(file), db2 = new Database(file)
  try {
    db1.run("PRAGMA busy_timeout=0"); db2.run("PRAGMA busy_timeout=0")
    const first = createHuddleStore(db1), second = createHuddleStore(db2), a = session(1), b = session(2)
    const room = roomOf(first.create(a, [b])); second.list(b)
    for (const [held, requested] of [["same/file", "same/file"], ["src/file", "src"], ["folder", "folder/file"]]) {
      let attempted = false, busy = false
      const intercepted = new Proxy(db1, { get(target, prop) {
        if (prop === "query") return (sql: string) => {
          const statement = target.query(sql)
          if (!sql.includes("holder<>?")) return statement
          return new Proxy(statement, { get(query, method) {
            if (method === "all") return (...args: Parameters<typeof statement.all>) => {
              if (!attempted) { attempted = true; try { second.reserve(b, room, { kind: "path", key: requested! }) } catch (error) { expect(error).toMatchObject({ code: "SQLITE_BUSY" }); busy = true } }
              return query.all(...args)
            }
            const value = Reflect.get(query, method, query); return typeof value === "function" ? value.bind(query) : value
          } })
        }
        const value = Reflect.get(target, prop, target); return typeof value === "function" ? value.bind(target) : value
      } })
      const contender = createHuddleStore(intercepted); contender.list(a)
      expect(contender.reserve(a, room, { kind: "path", key: held! }).ok).toBe(true)
      expect(attempted).toBe(true); expect(busy).toBe(true)
      expect(second.reserve(b, room, { kind: "path", key: requested! })).toMatchObject({ reason: "reserved", holder: a, resource: { kind: "path", key: held } })
    }
    expect(second.reserve(b, room, { kind: "path", key: "src2" }).ok).toBe(true)
    expect(second.release(b, room, { kind: "path", key: "src/file" })).toMatchObject({ reason: "reserved", holder: a })
    first.leave(a, room)
    expect(second.reserve(b, room, { kind: "path", key: "src/./file" }).ok).toBe(true)
  } finally { db2.close(); db1.close() }
})

test("failed insertion rolls back the number", () => {
  const { db, store } = setup()
  try {
    const room = roomOf(store.create(session(1), []))
    db.run("CREATE TRIGGER fail_huddle BEFORE INSERT ON huddle_messages BEGIN SELECT RAISE(ABORT, 'test failure'); END")
    expect(() => store.post(session(1), room, { detail: "first" })).toThrow()
    db.run("DROP TRIGGER fail_huddle")
    const posted = store.post(session(1), room, { detail: "second" }); if (!posted.ok) throw new Error(posted.message)
    expect(posted.message.number).toBe(1)
  } finally { db.close() }
})

test("access checks do not reveal rooms and invalid inputs do not consume numbers", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), outsider = session(3)
    const room = roomOf(store.create(a, [b])), other = roomOf(store.create(b, [])), missing = "00000000-0000-4000-8000-000000000000"
    const resource = { kind: "path", key: "src" }
    store.post(b, other, { detail: "other" })
    for (const r of [room, missing]) {
      for (const result of [store.open(outsider, r, 1), store.post(outsider, r, { detail: "x" }), store.pending(outsider, r), store.confirm(outsider, r, "x"), store.reserve(outsider, r, resource), store.release(outsider, r, resource), store.checkWrite(outsider, r, resource), store.leave(outsider, r)]) expect(result).toMatchObject({ ok: false, reason: "unavailable", message: "Huddle unavailable" })
    }
    expect(store.list(outsider)).toEqual({ ok: true, rooms: [] })
    for (const input of [{ detail: "" }, { detail: " ", kind: "note" }, { detail: "x", kind: "other" }, { detail: "x", summary: "a\nb" }, { detail: "x", replyTo: 1 }, { detail: "x", mentions: [outsider] }, { detail: "x", author: b }]) expect(store.post(a, room, input)).toMatchObject({ ok: false, reason: "invalid" })
    expect(store.post("not-an-id", room, { detail: "x" })).toMatchObject({ reason: "invalid" })
    const good = store.post(a, room, { detail: "first" }); if (!good.ok) throw new Error(good.message); expect(good.message.number).toBe(1)
    expect(store.open(b, room, 2)).toMatchObject({ reason: "not_found" })
  } finally { db.close() }
})

test("references, own messages and open preserve reading state", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), room = roomOf(store.create(a, [b]))
    store.post(b, room, { detail: "own" })
    store.post(a, room, { summary: "short", detail: "hidden detail", mentions: [b, b], replyTo: 1 })
    const opened = store.open(b, room, 2); if (!opened.ok) throw new Error(opened.message)
    expect(opened.message).toMatchObject({ replyTo: 1, mentions: [b], detail: "hidden detail" })
    const delivery = store.pending(b, room); if (!delivery.ok) throw new Error(delivery.message)
    expect(delivery.text).toContain("short"); expect(delivery.text).not.toContain("hidden detail"); expect(delivery.text).not.toContain("own")
    expect(store.confirm(b, room, delivery.receipt).ok).toBe(true)
    store.post(b, room, { detail: "own tail" })
    const tail = store.pending(b, room); if (!tail.ok) throw new Error(tail.message); expect(tail.text).toBe(""); expect(store.confirm(b, room, tail.receipt).ok).toBe(true)
    store.post(a, room, { detail: "new" })
    const next = store.pending(b, room); if (!next.ok) throw new Error(next.message); expect(next.text).toContain("new")
  } finally { db.close() }
})

test("corrections beyond a page block until each is confirmed", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), room = roomOf(store.create(a, [b])), item = { kind: "task", key: "task" }
    store.post(b, room, { kind: "correction", detail: "own" })
    store.post(a, room, { summary: "first", detail: "x" })
    store.post(a, room, { kind: "correction", detail: "correction one" })
    store.post(a, room, { kind: "correction", detail: "correction two" })
    expect(store.checkWrite(b, room, item)).toMatchObject({ reason: "correction", number: 3 })
    store.open(b, room, 3)
    const page = store.pending(b, room, 130); if (!page.ok) throw new Error(page.message)
    expect(page.more).toBe(true); expect(store.checkWrite(b, room, item)).toMatchObject({ number: 3 })
    store.confirm(b, room, page.receipt); expect(store.checkWrite(b, room, item)).toMatchObject({ number: 3 })
    expect(store.reserve(a, room, item).ok).toBe(true)
    const firstCorrection = store.pending(b, room, 120); if (!firstCorrection.ok) throw new Error(firstCorrection.message)
    expect(firstCorrection.text).toContain("correction one"); expect(firstCorrection.text).not.toContain("correction two")
    expect(store.confirm(b, room, firstCorrection.receipt).ok).toBe(true)
    expect(store.checkWrite(b, room, item)).toMatchObject({ reason: "correction", number: 4 })
    const rest = store.pending(b, room); if (!rest.ok) throw new Error(rest.message)
    expect(store.confirm(b, room, rest.receipt).ok).toBe(true)
    expect(store.checkWrite(b, room, item)).toMatchObject({ reason: "reserved", holder: a })
    const own = { kind: "task", key: "own task" }
    expect(store.reserve(b, room, own).ok).toBe(true)
    expect(store.checkWrite(b, room, own)).toEqual({ ok: true })
  } finally { db.close() }
})

test("reservation normalization distinguishes paths tasks and literal metacharacters", () => {
  const { db, store } = setup()
  try {
    const a = session(1), b = session(2), room = roomOf(store.create(a, [b])), other = roomOf(store.create(b, []))
    const reserve = (actor: string, key: string) => store.reserve(actor, room, { kind: "path", key })
    expect(reserve(a, "src//part/../file/").ok).toBe(true)
    expect(reserve(b, "src/file/child")).toMatchObject({ reason: "reserved", holder: a })
    expect(reserve(b, "src/file2").ok).toBe(true)
    expect(reserve(b, "src/%_").ok).toBe(true)
    expect(reserve(a, "src/other").ok).toBe(true)
    expect(reserve(a, "../escape")).toMatchObject({ reason: "invalid" })
    expect(store.reserve(b, room, { kind: "task", key: "src/file" }).ok).toBe(true)
    expect(store.reserve(b, other, { kind: "path", key: "src/file" }).ok).toBe(true)
    expect(store.checkWrite(b, room, { kind: "path", key: "src/file" })).toMatchObject({ reason: "reserved", holder: a })
    expect(store.release(a, room, { kind: "path", key: "src/file" }).ok).toBe(true)
    expect(reserve(b, "src/file").ok).toBe(true)
  } finally { db.close() }
})

test("member message and correction queries use indexes", () => {
  const { db, store } = setup()
  try {
    roomOf(store.create(session(1), []))
    for (const sql of ["SELECT huddle_id FROM huddle_members WHERE session_id='x'", "SELECT * FROM huddle_messages WHERE huddle_id='x' AND number>1 ORDER BY number LIMIT 32", "SELECT number FROM huddle_messages WHERE huddle_id='x' AND number>1 AND kind='correction' ORDER BY number LIMIT 1"]) {
      const plan = db.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail).join(" ")
      expect(plan).toContain("SEARCH"); expect(plan).toContain("INDEX")
    }
  } finally { db.close() }
})

test("a create sent again with its command finds its room", () => {
  const { db, store } = setup()
  try {
    const room = roomOf(store.create(session(1), [session(2)], "command"))
    expect(roomOf(createHuddleStore(db).create(session(1), [session(2)], "command"))).toBe(room)
    expect(roomOf(store.create(session(1), [session(2)], "another"))).not.toBe(room)
    expect(db.query<{ n: number }, []>("SELECT count(*) n FROM huddles").get()!.n).toBe(2)
  } finally { db.close() }
})

test("many targets read the reservations once", () => {
  const { db, store } = setup()
  try {
    const room = roomOf(store.create(session(1), [session(2)]))
    store.reserve(session(2), room, { kind: "path", key: "other" })
    let reads = 0
    const query = db.query.bind(db)
    db.query = ((sql: string) => { if (sql.includes("holder<>?")) reads++; return query(sql) }) as typeof db.query
    expect(store.checkPaths(session(1), room, ["a", "b", "c"]).ok).toBe(true)
    expect(reads).toBe(1)
  } finally { db.close() }
})

test("one delivery takes one page's worth from all rooms together and leaves the rest pending", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-budget-")); dirs.push(dir)
  const store = openStore({ dir })
  try {
    const one = session(1) as never, two = session(2) as never
    for (const id of [one, two]) store.createSession({ id, directory: "/srv/app", title: "session" })
    const rooms = store.openHuddleStore(createHuddleStore)
    for (let i = 0; i < 8; i++) expect(rooms.post(one, roomOf(rooms.create(one, [two])), { detail: "x".repeat(7_500) }).ok).toBe(true)
    const first = store.commitHuddleTail(two, 0, rooms, (pages) => pages) as { text: string }[]
    expect(first).toHaveLength(4)
    expect(store.commitHuddleTail(two, 4, rooms, (pages) => pages)).toHaveLength(4)
    expect(store.commitHuddleTail(two, 8, rooms, (pages) => pages)).toEqual([])
  } finally { store.close() }
})

test("rooms that stay busy do not keep the others waiting for good", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-turns-")); dirs.push(dir)
  const store = openStore({ dir })
  try {
    const one = session(1) as never, two = session(2) as never
    for (const id of [one, two]) store.createSession({ id, directory: "/srv/app", title: "session" })
    const rooms = store.openHuddleStore(createHuddleStore)
    const post = (room: string) => expect(rooms.post(one, room as never, { detail: "x".repeat(7_500) }).ok).toBe(true)
    const all = Array.from({ length: 6 }, () => String(roomOf(rooms.create(one, [two]))))
    all.forEach(post)
    const served = new Set<string>()
    for (let call = 0, length = 0; call < 12; call++) {
      const pages = store.commitHuddleTail(two, length, rooms, (sent) => sent) as { room: string }[]
      length += pages.length
      for (const page of pages) { served.add(page.room); post(page.room) }
    }
    expect(served.size).toBe(6)
  } finally { store.close() }
})
