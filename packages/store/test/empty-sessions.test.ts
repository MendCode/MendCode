import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type SessionId } from "@mendcode/protocol"
import { openStore } from "../src"
import { createEmptySessions } from "../src/empty-sessions"

const ids = createIdFactory()
const dirs: string[] = []
const dataDir = new Map<ReturnType<typeof openStore>, string>()
const stores: ReturnType<typeof openStore>[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function open() {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-empty-store-"))
  dirs.push(dir)
  let at = 1_000
  const store = openStore({ dir, now: () => (at += 10) })
  stores.push(store)
  dataDir.set(store, dir)
  return store
}
function chat(store: ReturnType<typeof openStore>, directory = "/project", title = "") {
  const id = ids("session")
  store.createSession({ id, directory, title })
  return id
}

describe("empty sessions", () => {
  test("a fresh chat is empty, with or without the default permission mode recorded after it", () => {
    const store = open()
    const plain = chat(store)
    const moded = chat(store)
    store.sessionSink.append({ type: "session.permission", sessionId: moded, mode: "edits" } as never)
    expect(store.emptySessions.has(plain)).toBe(true)
    expect(store.emptySessions.has(moded)).toBe(true)
    expect(store.emptySessions.list({ directory: "/project" }).map((entry) => entry.sessionId).sort()).toEqual([plain, moded].sort())
    expect(store.emptySessions.list({ directory: "/other" })).toEqual([])
  })

  test("each thing a person can leave in a chat keeps it: title, draft, queue entry, goal, setting, turn, child, archive, pin, explicit mark", () => {
    const store = open()
    const kept: Record<string, SessionId> = {}
    const make = (name: string, setup: (id: SessionId) => void) => {
      const id = chat(store)
      setup(id)
      kept[name] = id
    }
    make("title", (id) => store.renameSession(id, "Fix the build"))
    make("draft", (id) => store.drafts.set(id, "half a thought", []))
    make("queue", (id) => void store.sessionSink.append({ type: "queue.added", sessionId: id, queueId: ids("queue"), text: "later", attachments: [] } as never))
    make("goal", (id) => void store.goals.insert({ goalId: ids("goal"), sessionId: id, objective: "ship it" }))
    make("model", (id) => store.setSessionModel(id, { model: "faux:m" } as never))
    make("agent", (id) => store.setSessionAgent(id, "reviewer"))
    make("turn", (id) => {
      const turnId = ids("turn")
      store.sessionSink.append({ type: "turn.started", sessionId: id, turnId, queueId: ids("queue") } as never)
    })
    make("child", (id) => store.createSession({ id: ids("session"), directory: "/project", title: "", parentId: id }))
    make("archived", (id) => store.setSessionArchived(id, true))
    make("explicit", (id) => store.emptySessions.markExplicit(id))
    make("second permission change", (id) => {
      store.sessionSink.append({ type: "session.permission", sessionId: id, mode: "edits" } as never)
      store.sessionSink.append({ type: "session.permission", sessionId: id, mode: "full" } as never)
    })
    const lonely = chat(store)
    for (const [name, id] of Object.entries(kept)) expect(`${name}:${store.emptySessions.has(id)}`).toBe(`${name}:false`)
    expect(store.emptySessions.list().map((entry) => entry.sessionId)).toEqual([lonely])
  })

  test("with anyModel a chat on a chosen model is empty until something is written in it: a draft keeps it", () => {
    const store = open()
    const fresh = chat(store)
    store.setSessionModel(fresh, { model: "acp:hermes-ada" } as never)
    const drafted = chat(store)
    store.setSessionModel(drafted, { model: "acp:hermes-ada" } as never)
    store.drafts.set(drafted, "half a thought", [])
    expect(store.emptySessions.has(fresh)).toBe(false)
    expect(store.emptySessions.has(fresh, { anyModel: true })).toBe(true)
    expect(store.emptySessions.has(drafted, { anyModel: true })).toBe(false)
  })

  test("the project's default agent is not a setting; another agent is", () => {
    const store = open()
    store.settings.set({ defaultAgent: "reviewer" })
    const onDefault = chat(store)
    store.setSessionAgent(onDefault, "reviewer")
    const other = chat(store)
    store.setSessionAgent(other, "tester")
    expect(store.emptySessions.has(onDefault)).toBe(true)
    expect(store.emptySessions.has(other)).toBe(false)
  })

  test("hideEmpty leaves them out of a listing and keeps the rest, before the limit applies", () => {
    const store = open()
    const empties = Array.from({ length: 5 }, () => chat(store))
    const real = chat(store, "/project", "A real chat")
    const drafted = chat(store)
    store.drafts.set(drafted, "typed", [])
    const shown = store.listSessions({ hideEmpty: true, limit: 2 }).map((entry) => entry.sessionId)
    expect(shown.sort()).toEqual([real, drafted].sort())
    expect(store.listSessions({}).map((entry) => entry.sessionId).sort()).toEqual([...empties, real, drafted].sort())
  })

  test("removing an empty chat leaves nothing of it behind", () => {
    const store = open()
    const gone = chat(store)
    const kept = chat(store, "/project", "Kept")
    expect(store.deleteSession(gone)).toBe(true)
    expect(store.hasSession(gone)).toBe(false)
    expect(store.readAfter(gone, 0)).toEqual([])
    expect(store.hasSession(kept)).toBe(true)
  })
})

describe("empty sessions on a store with many chats", () => {
  function raw(store: ReturnType<typeof openStore>) {
    const db = new Database(path.join(dataDir.get(store)!, "mendd.db"))
    db.run("PRAGMA busy_timeout = 5000")
    return db
  }

  test("a chat kept only by a usage row keyed by day, or only by a child, is not empty to list, has or hideEmpty", () => {
    const store = open()
    const byDay = chat(store)
    const byTool = chat(store)
    const parent = chat(store)
    store.createSession({ id: ids("session"), directory: "/project", title: "a child", parentId: parent })
    const lonely = chat(store)
    const db = raw(store)
    try {
      db.query("INSERT INTO usage_session_days(day, session_id) VALUES ('2026-12-01', ?)").run(byDay)
      db.query("INSERT INTO usage_scope_tools(session_id, day, tool) VALUES (?, '2026-12-01', 'read')").run(byTool)
    } finally { db.close() }
    for (const id of [byDay, byTool, parent]) expect(store.emptySessions.has(id)).toBe(false)
    expect(store.emptySessions.list().map((entry) => entry.sessionId)).toEqual([lonely])
    expect(store.emptySessions.list({ directory: "/project" }).map((entry) => entry.sessionId)).toEqual([lonely])
    const shown = store.listSessions({ hideEmpty: true }).map((entry) => entry.sessionId)
    expect(shown.sort()).toEqual([byDay, byTool, parent].sort())
  })

  test("list, has and hideEmpty pick the same chats for every option, across projects", () => {
    const store = open()
    const made: SessionId[] = []
    for (let n = 0; n < 40; n++) {
      const id = chat(store, n % 3 === 0 ? "/a" : "/b")
      made.push(id)
      if (n % 5 === 1) store.drafts.set(id, "typed", [])
      if (n % 7 === 2) store.setSessionModel(id, { model: "faux:m" } as never)
      if (n % 11 === 3) store.emptySessions.markExplicit(id)
      if (n % 13 === 4) store.renameSession(id, "Named")
      if (n % 17 === 5) store.sessionSink.append({ type: "turn.started", sessionId: id, turnId: ids("turn"), queueId: ids("queue") } as never)
    }
    const db = raw(store)
    try { db.query("INSERT INTO usage_scope_daily(session_id, day, provider, model) VALUES (?, '2026-12-01', 'faux', 'm')").run(made[6]!) } finally { db.close() }
    const directoryOf = (id: SessionId) => (made.indexOf(id) % 3 === 0 ? "/a" : "/b")
    for (const options of [{}, { anyModel: true }, { explicit: true }, { explicit: true, anyModel: true }]) {
      const everywhere = store.emptySessions.list(options).map((entry) => entry.sessionId)
      if (!("explicit" in options)) expect([...everywhere].sort()).toEqual(made.filter((id) => store.emptySessions.has(id, options)).sort())
      for (const directory of ["/a", "/b", "/none"]) {
        const listed = store.emptySessions.list({ ...options, directory }).map((entry) => entry.sessionId)
        expect(listed).toEqual(everywhere.filter((id) => directoryOf(id) === directory))
      }
    }
    // Marked explicit at 3, 14, 25 and 36; 36 also has a draft.
    expect(store.emptySessions.list({ explicit: true }).map((entry) => entry.sessionId).sort()).toEqual([made[3]!, made[14]!, made[25]!].sort())
    const empty = new Set(store.emptySessions.list().map((entry) => entry.sessionId))
    expect(empty.size).toBeGreaterThan(0)
    expect(empty.has(made[6]!)).toBe(false)
    const shown = store.listSessions({ hideEmpty: true, limit: 500 }).map((entry) => entry.sessionId).sort()
    expect(shown).toEqual(made.filter((id) => !empty.has(id)).sort())
  })

  test("the cleanup starts from the untitled root chats through their own index", () => {
    const store = open()
    chat(store)
    const db = raw(store)
    try {
      const { sql, params } = createEmptySessions({ db, agents: () => [] }).condition("s", { many: true })
      const plan = db.query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN SELECT s.id FROM sessions s WHERE ${sql}`).all(...params).map((row) => row.detail)
      expect(plan).toContain("SCAN c USING INDEX sessions_blank")
    } finally { db.close() }
  })
})
