import { expect, spyOn, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createIdFactory, encodeFrame, HuddleId, type GlobalEvent } from "@mendcode/protocol"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { SessionId } from "../../protocol/src/ids"
import { createHuddleStore } from "../../store/src/huddles"
import { openStore } from "../../store/src"
import { createHuddleHost } from "../src/huddle-host"
import { createHuddleTool } from "../src/huddle-tool"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

const a = "ses_0000000000000001", b = "ses_0000000000000002", outsider = "ses_0000000000000003"

test("deletion and cleanup free reservations after reopening and preserve room history", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-delete-"))
  const one = SessionId.parse(a), two = SessionId.parse(b), other = SessionId.parse(outsider)
  let time = Date.now()
  const options = { dir, now: () => time }
  let store = openStore(options)
  try {
    for (const id of [one, two, other]) store.createSession({ id, directory: dir, title: "session" })
    const host = createHuddleHost(store), created = host.create(one, [two, other])
    if (created.ok === false) throw new Error(created.message)
    const room = created.room
    expect(host.forSession(one).post(room, { detail: "saved" }).ok).toBe(true)
    for (const id of [one, other]) expect(host.forSession(id).reserve(room, { kind: "path", key: id }).ok).toBe(true)
    store.setSessionArchived(other, true)
    store.close(); store = openStore(options)
    const reopened = createHuddleHost(store), reader = reopened.forSession(two)
    for (const id of [one, two, other]) store.sessionDirectoryHuddle(id)
    for (const id of [one, other]) expect(reader.checkWrite(dir, [id])).toBe(`Reserved by ${id}`)
    expect(store.deleteSession(one)).toBe(true)
    time += 3 * 86400000
    expect(store.cleanStorage({ olderThanDays: 1, protect: new Set([two]) }).sessionIds).toEqual([other])
    expect(reopened.members(room)).toEqual([two])
    for (const id of [one, other]) {
      expect(reopened.member(id)).toBe(false)
      expect(reader.checkWrite(dir, [id])).toBeUndefined()
      expect(reader.reserve(room, { kind: "path", key: id }).ok).toBe(true)
    }
    expect(reader.open(room, 1)).toMatchObject({ ok: true, message: { author: one, detail: "saved" } })
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("deleting without Huddle runs no Huddle SQL", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-empty-")), store = openStore({ dir })
  const id = SessionId.parse(a)
  store.createSession({ id, directory: dir, title: "session" })
  const query = spyOn(Database.prototype, "query"), run = spyOn(Database.prototype, "run")
  try {
    expect(store.deleteSession(id)).toBe(true)
    for (const [sql] of [...query.mock.calls, ...run.mock.calls]) expect(sql).not.toMatch(/huddle|sqlite_master|sqlite_schema/i)
  } finally { query.mockRestore(); run.mockRestore(); store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("only Windows path reservations treat both separators alike", () => {
  for (const separator of [path.win32.sep, path.posix.sep]) {
    const db = new Database(":memory:")
    try {
      const rooms = createHuddleStore(db, undefined, separator), created = rooms.create(a, [b])
      if (created.ok === false) throw new Error(created.message)
      const room = created.room, key = "src\\two"
      expect(rooms.reserve(a, room, { kind: "path", key }).ok).toBe(true)
      expect(rooms.checkPaths(b, room, [key]).ok).toBe(false)
      expect(rooms.checkPaths(b, room, ["src/two"]).ok).toBe(separator === "/")
      expect(rooms.release(a, room, { kind: "path", key: "src/two" }).ok).toBe(true)
      expect(rooms.checkPaths(b, room, [key]).ok).toBe(separator === "\\")
      expect(rooms.reserve(a, room, { kind: "task", key }).ok).toBe(true)
      expect(rooms.reserve(b, room, { kind: "task", key: "src/two" }).ok).toBe(true)
    } finally { db.close() }
  }
})

test("workspace writes check secondary Huddle members even in a linked worktree", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-scope-")), project = path.join(dir, "app"), linked = path.join(dir, "linked")
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: dir }).exitCode).toBe(0)
  git("init", "-q", "app")
  const repo = (...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: project }).exitCode).toBe(0)
  repo("-c", "user.name=user", "-c", "user.email=user@example.com", "commit", "--no-gpg-sign", "--allow-empty", "-qm", "base")
  repo("worktree", "add", "--detach", linked)
  const token = remoteTokens(dir).create({ name: "user" }).token
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "daemon.sock"), defaultDirectory: project, http: { enabled: true }, httpListen: false, extensionsEnabled: false, engine: ({ clock }) => createFauxEngine({ clock }) })
  daemon.store.settings.set({ tier: "full" })
  const client = createClient({ socketPath: daemon.socketPath, name: "terminal" })
  try {
    await client.connect()
    const one = SessionId.parse(a), two = SessionId.parse(b), ids = createIdFactory(), clientId = ids("client")
    daemon.store.createSession({ id: one, directory: project, title: "app" })
    daemon.store.createSession({ id: two, directory: linked, title: "linked" })
    const command = async (value: object) => {
      const response = await daemon.httpAdapter?.fetch(new Request("http://127.0.0.1:4096/command", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ ...value, id: ids("command"), clientId }) }))
      return response?.text()
    }
    expect(await command({ type: "huddle.create", sessionId: one, members: [two] })).toContain("target_mismatch")
    const created = await client.send({ type: "huddle.create", sessionId: one, members: [] })
    if (created.ok === false) throw new Error(created.error.message)
    const room = HuddleId.parse(created.result?.room)
    expect(await command({ type: "huddle.add", sessionId: one, member: two, room })).toContain("target_mismatch")
    expect(await client.send({ type: "huddle.add", sessionId: one, member: two, room })).toMatchObject({ ok: true })
  } finally { client.close(); await daemon.stop(); rmSync(dir, { recursive: true, force: true }) }
})

test("human messages are visible to the access session and pages enforce membership", () => {
  const db = new Database(":memory:")
  try {
    const store = createHuddleStore(db), created = store.create(a, [b])
    if (!created.ok) throw new Error(created.message)
    const room = created.room
    expect(store.postHuman(outsider, room, { detail: "forged" }).ok).toBe(false)
    expect(store.postHuman(a, room, { detail: "human" })).toMatchObject({ ok: true, message: { author: "user" } })
    expect(store.post(b, room, { detail: "agent" }).ok).toBe(true)
    const pending = store.pending(a, room)
    if (!pending.ok) throw new Error(pending.message)
    expect(pending.text).toContain("user note")
    const last = store.read(a, room, undefined, 1)
    if (!last.ok) throw new Error(last.message)
    expect(last.messages.map((m) => m.number)).toEqual([2])
    expect(last.before).toBe(2)
    const first = store.read(a, room, last.before, 1)
    if (!first.ok) throw new Error(first.message)
    expect(first.messages.map((m) => m.author)).toEqual(["user"])
    expect(store.read(outsider, room).ok).toBe(false)
    expect(store.read(a, room, undefined, 101).ok).toBe(false)
  } finally { db.close() }
})

test("a lost post reply can be replayed after reopening without another message or event", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-replay-")), one = SessionId.parse(a)
  let store = openStore({ dir }), events = 0
  try {
    store.createSession({ id: one, directory: "/srv/app", title: "one" })
    const host = createHuddleHost(store, () => events++), created = host.create(one, [])
    if (!created.ok) throw new Error(created.message)
    const ids = createIdFactory(), command = { clientId: ids("client"), id: ids("command") }
    const original = host.forSession(one).post(created.room, { detail: "first" }, command)
    expect(original).toMatchObject({ ok: true, message: { number: 1, author: "user" } })
    store.close(); store = openStore({ dir })
    const view = createHuddleHost(store, () => events++).forSession(one)
    expect(view.post(created.room, { detail: "first" }, command)).toEqual(original)
    expect(events).toBe(1)
    expect(view.post(created.room, { detail: "first" }, { ...command, id: ids("command") })).toMatchObject({ message: { number: 2 } })
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("failed live delivery warns without disclosing the saved post", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-event-")), store = openStore({ dir })
  try {
    const one = SessionId.parse(a), warnings: string[] = []
    store.createSession({ id: one, directory: "/srv/app", title: "one" })
    const host = createHuddleHost(store, (message) => { throw new Error(message.detail) }, (text) => warnings.push(text))
    const created = host.create(one, [])
    if (!created.ok) throw new Error(created.message)
    const view = host.forSession(one), detail = "private message"
    expect(view.post(created.room, { detail }).ok).toBe(true)
    expect(view.read(created.room)).toMatchObject({ messages: [{ detail }] })
    expect(warnings).toEqual([expect.stringContaining("live event failed")])
    expect(warnings.join()).not.toContain(detail)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("session-bound tool cannot forge an author and checks all write targets", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-host-")), store = openStore({ dir })
  try {
    const one = SessionId.parse(a), two = SessionId.parse(b)
    store.createSession({ id: one, directory: "/srv/app", title: "one" })
    store.createSession({ id: two, directory: "/srv/app", title: "two" })
    const host = createHuddleHost(store), created = host.create(one, [two])
    if (!created.ok) throw new Error(created.message)
    const room = created.room, sender = host.forSession(one), receiver = host.forSession(two)
    const tool = createHuddleTool(sender)
    expect(tool.args.safeParse({ action: "post", detail: "hello", author: b }).success).toBe(false)
    expect(sender.post(room, { detail: "hello" })).toMatchObject({ ok: true, message: { author: one } })
    expect(sender.reserve(room, { kind: "path", key: "src/two" }).ok).toBe(true)
    expect(receiver.checkWrite("/srv/app", ["src/one", "/srv/app/src/two"])).toContain(one)
    expect(receiver.checkWrite("/srv/app", ["/outside/file", "../src/two"])).toBeUndefined()
    expect(receiver.checkWrite("/srv/app", ["../outside", "src/two"])).toContain(one)
    expect(sender.post(room, { kind: "correction", detail: "change" }).ok).toBe(true)
    expect(receiver.checkWrite("/srv/app", ["/outside/file"])).toContain("correction #2")
    expect(receiver.checkWrite("/srv/app", ["../src/two"])).toContain("correction #2")
    expect(receiver.checkWrite("/srv/app", ["src/two"])).toContain("correction #2")
    expect(sender.leave(room).ok).toBe(true)
    expect(sender.post(room, { detail: "late" }).ok).toBe(false)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("rolling back first schema creation does not leave the store ready", () => {
  const db = new Database(":memory:")
  try {
    const rooms = createHuddleStore(db)
    expect(() => db.transaction(() => {
      rooms.list(a)
      throw new Error("rollback")
    }).immediate()).toThrow("rollback")
    const created = rooms.create(a, [b])
    if (!created.ok) throw new Error(created.message)
    expect(rooms.postHuman(a, created.room, { detail: "retry" }, "key").ok).toBe(true)
  } finally { db.close() }
})

test("failed first room creation does not cache the rolled-back membership column", () => {
  const db = new Database(":memory:"), members = new Set<string>()
  let column = false
  try {
    db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY)")
    db.run("INSERT INTO sessions VALUES (?)", [a])
    db.run("CREATE TRIGGER fail_update BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT,'injected'); END")
    const rooms = createHuddleStore(db, { hasColumn: () => column, addedColumn: () => { column = true }, changed: (id) => { members.add(id) } })
    expect(() => rooms.create(a, [])).toThrow("injected")
    expect(column).toBe(false)
    expect(members.size).toBe(0)
    db.run("DROP TRIGGER fail_update")
    expect(rooms.create(a, []).ok).toBe(true)
    expect(column).toBe(true)
    expect(members.has(a)).toBe(true)
  } finally { db.close() }
})

test("failed first delivery after reopening allows posting and retry on the same store", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-first-")), one = SessionId.parse(a), two = SessionId.parse(b)
  let store = openStore({ dir })
  try {
    for (const id of [one, two]) store.createSession({ id, directory: "/srv/app", title: "session" })
    const initial = store.openHuddleStore(createHuddleStore), created = initial.create(one, [two])
    if (!created.ok) throw new Error(created.message)
    expect(initial.post(one, created.room, { detail: "before" }).ok).toBe(true)
    store.close(); store = openStore({ dir })
    const rooms = store.openHuddleStore(createHuddleStore)
    const broken = { ...rooms, confirm() { throw new Error("confirmation failed") } }
    expect(() => store.commitHuddleTail(two, 0, broken, (pages) => pages)).toThrow("confirmation failed")
    expect(rooms.postHuman(one, created.room, { detail: "after" }, "key").ok).toBe(true)
    expect(store.commitHuddleTail(two, 0, rooms, (pages) => pages)).toEqual([{ room: created.room, text: expect.stringMatching(/before[\s\S]*after/) }])
    expect(store.commitHuddleTail(two, 1, rooms, (pages) => pages)).toEqual([])
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("membership survives restart and history and receipts roll back together", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-engine-"))
  const one = SessionId.parse(a), two = SessionId.parse(b)
  let store = openStore({ dir })
  try {
    store.createSession({ id: one, directory: "/srv/app", title: "one" })
    store.createSession({ id: two, directory: "/srv/app", title: "two" })
    expect(store.sessionDirectoryHuddle(one)?.huddleMember).toBeNull()
    let rooms = store.openHuddleStore(createHuddleStore)
    const created = rooms.create(one, [two]); if (!created.ok) throw new Error(created.message)
    const room = created.room
    expect(store.sessionDirectoryHuddle(one)?.huddleMember).toBe(1)
    expect(rooms.post(one, room, { detail: "pending" }).ok).toBe(true)
    const broken = { ...rooms, confirm: () => ({ ok: false as const, reason: "invalid_receipt" as const, message: "injected" }) }
    expect(() => store.commitHuddleTail(two, 0, broken, (pages) => pages)).toThrow("injected")
    expect(store.engineMessages.load(two, "native")).toEqual([])
    store.close(); store = openStore({ dir }); rooms = store.openHuddleStore(createHuddleStore)
    expect(store.sessionDirectoryHuddle(two)?.huddleMember).toBe(1)
    expect(store.commitHuddleTail(two, 0, rooms, (pages) => pages)).toHaveLength(1)
    expect(store.engineMessages.load(two, "native")).toHaveLength(1)
    expect(store.commitHuddleTail(two, 1, rooms, (pages) => pages)).toEqual([])
    expect(rooms.leave(two, room).ok).toBe(true)
    expect(store.sessionDirectoryHuddle(two)?.huddleMember).toBeNull()
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("ordinary protocol traffic leaves all five Huddle schemas unbuilt", () => {
  const probe = Bun.spawnSync([process.execPath, "-e", `
    const { lazyStats } = await import("./src/lazy")
    const p = await import("./src")
    const ids = p.createIdFactory()
    const body = { type: "client.unsubscribe", id: ids("command"), clientId: ids("client"), sessionId: ids("session") }
    if (!p.decodeFrame(JSON.stringify({ v: p.PROTOCOL_VERSION, kind: "command", body })).ok) throw new Error("bad command")
    const counts = [p.HuddleId, p.HuddleKind, p.HuddlePost, p.HuddleResource, p.HuddleMessage].map(schema => {
      const before = lazyStats.built
      void schema.parse
      return lazyStats.built - before
    })
    console.log(JSON.stringify(counts))
  `], { cwd: path.join(import.meta.dir, "../../protocol") })
  expect(probe.stderr.toString()).toBe("")
  expect(probe.exitCode).toBe(0)
  expect(JSON.parse(probe.stdout.toString())).toEqual([1, 1, 1, 1, 1])
})

test("nonmember lookup executes only its directory statement, including cache hits and restart", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-query-"))
  const one = SessionId.parse(a), two = SessionId.parse(b), other = SessionId.parse(outsider)
  const executed: string[] = []
  const query = Database.prototype.query
  const queries = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
    return new Proxy(query.call(this, sql), {
      get(target, key) {
        const value = Reflect.get(target, key, target)
        if (typeof value !== "function") return value
        return (...args: unknown[]) => {
          if (["get", "all", "values", "run", "iterate"].includes(String(key))) executed.push(sql)
          return value.apply(target, args)
        }
      },
    }) as never
  })
  let store = openStore({ dir })
  function check() {
    executed.length = 0
    for (let i = 0; i < 2; i++) {
      expect(store.sessionDirectoryHuddle(other)?.directory).toBe("/srv/app")
      expect(store.huddleMember(other)).toBe(false)
    }
    expect(executed).toEqual(Array(2).fill(expect.stringMatching(/^SELECT directory, .* FROM sessions WHERE id/)))
  }
  try {
    for (const id of [one, two, other]) store.createSession({ id, directory: "/srv/app", title: "session" })
    check()
    const rooms = store.openHuddleStore(createHuddleStore)
    expect(rooms.create(one, [two]).ok).toBe(true)
    check()
    store.close(); store = openStore({ dir })
    check()
  } finally { queries.mockRestore(); store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("replaying a socket post after reopening returns the original without another live event", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-retry-")), socketPath = path.join(dir, "daemon.sock")
  const ids = createIdFactory(), clientId = ids("client"), id = ids("command"), sessionId = SessionId.parse(a)
  const events: GlobalEvent[] = []
  let room: unknown
  try {
    for (const replay of [false, true]) {
      const daemon = await startDaemon({ dir, socketPath, engine: ({ clock }) => createFauxEngine({ clock }) })
      daemon.store.settings.set({ tier: "full" })
      const client = createClient({ socketPath, name: "observer", onGlobal: (event) => events.push(event) })
      let frames = ""
      const raw = await Bun.connect({ unix: socketPath, socket: { data: (_socket, data) => { frames += data.toString() } } })
      try {
        await client.connect()
        if (!replay) {
          daemon.store.createSession({ id: sessionId, directory: dir, title: "session" })
          const created = await client.send({ type: "huddle.create", sessionId, members: [] })
          if (!created.ok) throw new Error(created.error.message)
          room = created.result!.room
        }
        const target = HuddleId.parse(room)
        await client.subscribe(sessionId)
        raw.write(encodeFrame({ v: 1, kind: "command", body: { type: "hello", id: ids("command"), clientId, protocolVersion: 1, client: { name: "raw", version: "0" }, capabilities: [] } }))
        raw.write(encodeFrame({ v: 1, kind: "command", body: { type: "huddle.post", id, clientId, sessionId, room: target, post: { detail: "once", kind: "note", mentions: [] } } }))
        const deadline = Date.now() + 3000
        while (!frames.split("\n").slice(0, -1).some((line) => line.includes(id)) && Date.now() < deadline) await Bun.sleep(5)
        expect(JSON.parse(frames.split("\n").find((line) => line.includes(id))!)).toMatchObject({ kind: "ack", result: { message: { number: 1, detail: "once" } } })
        expect(await client.send({ type: "huddle.read", sessionId, room: target })).toMatchObject({ result: { messages: [{ number: 1 }] } })
        expect(events.filter((event) => event.type === "huddle.message")).toHaveLength(1)
        if (replay) expect(await client.send({ type: "huddle.post", sessionId, room: target, post: { detail: "once", kind: "note", mentions: [] } })).toMatchObject({ result: { message: { number: 2 } } })
      } finally { raw.end(); client.close(); await daemon.stop() }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("socket commands, restricted peers, retry and one event per subscriber", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-socket-")), project = mkdtempSync(path.join(tmpdir(), "huddle-project-"))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "daemon.sock"), listen: "127.0.0.1:0", defaultDirectory: project, engine: ({ clock }) => createFauxEngine({ clock }) })
  daemon.store.settings.set({ tier: "full" })
  const events: GlobalEvent[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "huddle-test", onGlobal: (event) => events.push(event) })
  const tokens = remoteTokens(dir), full = tokens.create({ name: "full" }), restricted = tokens.create({ name: "restricted", readOnly: true }), sync = tokens.create({ name: "sync", sync: true })
  const remote = createClient({ name: "remote", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: full.token } })
  const readonly = createClient({ name: "restricted", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: restricted.token } })
  const agent = createClient({ socketPath: daemon.socketPath, name: "agent", capabilities: ["caller:agent"] })
  const syncClient = createClient({ name: "sync", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: sync.token } })
  const outsiderEvents: GlobalEvent[] = []
  const observer = createClient({ socketPath: daemon.socketPath, name: "observer", onGlobal: (event) => outsiderEvents.push(event) })
  let raw: Awaited<ReturnType<typeof Bun.connect>> | undefined
  try {
    await client.connect(); await remote.connect(); await readonly.connect(); await agent.connect(); await syncClient.connect(); await observer.connect()
    const one = SessionId.parse(a), two = SessionId.parse(b), three = SessionId.parse(outsider)
    for (const id of [one, two, three]) daemon.store.createSession({ id, directory: project, title: "session" })
    const created = await client.send({ type: "huddle.create", sessionId: one, members: [two] })
    if (!created.ok) throw new Error(created.error.message)
    const room = created.result!.room as import("../../protocol/src/huddle").HuddleId
    expect(await client.send({ type: "huddle.add", sessionId: one, room, member: three })).toMatchObject({ ok: true, result: { room } })
    expect(await client.send({ type: "huddle.list", sessionId: two })).toMatchObject({ ok: true, result: { rooms: [room] } })
    expect(await readonly.send({ type: "huddle.list", sessionId: two })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(await syncClient.send({ type: "huddle.list", sessionId: two })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(await agent.send({ type: "huddle.post", sessionId: two, room, post: { detail: "forged", mentions: [], kind: "note" } })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(await client.send({ type: "huddle.create", sessionId: one, members: [SessionId.parse("ses_0000000000000004")] })).toMatchObject({ ok: false, error: { code: "unknown_session" } })
    const foreign = SessionId.parse("ses_0000000000000005")
    daemon.store.createSession({ id: foreign, directory: "/srv/other", title: "other" })
    await observer.subscribe(foreign)
    expect(await remote.send({ type: "huddle.create", sessionId: one, members: [foreign] })).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    const isolated = await client.send({ type: "huddle.create", sessionId: foreign, members: [] })
    if (!isolated.ok) throw new Error(isolated.error.message)
    expect(await client.send({ type: "huddle.read", sessionId: one, room: isolated.result!.room as typeof room })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    await client.subscribe(one); await client.subscribe(two)
    for (const [failure, code] of [["database is locked", "busy"], ["disk full", "internal"]]) {
      const run = Database.prototype.run
      const writes = spyOn(Database.prototype, "run").mockImplementation(function (this: Database, ...args: Parameters<typeof run>) {
        if (args[0].startsWith("INSERT INTO huddle_messages")) throw new Error(failure)
        return run.apply(this, args)
      })
      try {
        expect(await client.send({ type: "huddle.post", sessionId: one, room, post: { detail: "failed", mentions: [], kind: "note" } })).toMatchObject({ ok: false, error: { code } })
      } finally { writes.mockRestore() }
    }
    expect(events.some((event) => event.type === "huddle.message")).toBe(false)
    const unrelated = SessionId.parse("ses_0000000000000006")
    daemon.store.createSession({ id: unrelated, directory: project, title: "unrelated" })
    await observer.subscribe(unrelated)
    const directories = spyOn(daemon.store, "sessionDirectory")
    try {
      expect(await remote.send({ type: "huddle.post", sessionId: two, room, post: { detail: "hello", mentions: [], kind: "note" } })).toMatchObject({ ok: true, result: { message: { author: "user", number: 1 } } })
      expect(directories.mock.calls.some(([id]) => id === one)).toBe(true)
      expect(directories.mock.calls.filter(([id]) => id === foreign || id === unrelated)).toHaveLength(0)
    } finally { directories.mockRestore() }
    expect(events.filter((event) => event.type === "huddle.message")).toHaveLength(1)
    expect(outsiderEvents.filter((event) => event.type === "huddle.message")).toHaveLength(0)
    expect(await client.send({ type: "huddle.read", sessionId: one, room })).toMatchObject({ ok: true, result: { messages: [{ author: "user", detail: "hello" }] } })
    expect(await client.send({ type: "huddle.post", sessionId: one, room, post: { detail: "forged", author: two } as never })).toMatchObject({ ok: false, error: { code: "invalid_command" } })
    const ids = createIdFactory(), clientId = ids("client"), commandId = ids("command")
    let frames = ""
    raw = await Bun.connect({ unix: daemon.socketPath, socket: { data: (_socket, data) => { frames += data.toString() } } })
    raw.write(encodeFrame({ v: 1, kind: "command", body: { type: "hello", id: ids("command"), clientId, protocolVersion: 1, client: { name: "raw", version: "0" }, capabilities: [] } }))
    const post = encodeFrame({ v: 1, kind: "command", body: { type: "huddle.post", id: commandId, clientId, sessionId: one, room, post: { detail: "once", kind: "note", mentions: [] } } })
    raw.write(post); raw.write(post)
    const deadline = Date.now() + 3000
    while (frames.split(commandId).length < 3 && Date.now() < deadline) await Bun.sleep(5)
    expect(frames.split(commandId)).toHaveLength(3)
    const read = await client.send({ type: "huddle.read", sessionId: one, room })
    expect(read).toMatchObject({ ok: true, result: { messages: [{ number: 1 }, { number: 2, detail: "once" }] } })
  } finally { raw?.end(); client.close(); remote.close(); readonly.close(); agent.close(); syncClient.close(); observer.close(); await daemon.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }) }
})

test("a client bound to one checkout gets no live event through a sibling's member", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-live-")), project = path.join(dir, "app"), linked = path.join(dir, "linked")
  const git = (cwd: string, ...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd }).exitCode).toBe(0)
  git(dir, "init", "-q", "app")
  git(project, "-c", "user.name=user", "-c", "user.email=user@example.com", "commit", "--no-gpg-sign", "--allow-empty", "-qm", "base")
  git(project, "worktree", "add", "--detach", linked)
  const token = remoteTokens(dir).create({ name: "user" }).token
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "daemon.sock"), defaultDirectory: project, http: { enabled: true }, listen: "127.0.0.1:0", extensionsEnabled: false, engine: ({ clock }) => createFauxEngine({ clock }) })
  daemon.store.settings.set({ tier: "full" })
  const events: GlobalEvent[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "terminal" })
  const bound = createClient({ name: "bound", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token, httpUrl: daemon.httpUrl!, directory: linked }, onGlobal: (event) => events.push(event) })
  const delivered = () => events.filter((event) => event.type === "huddle.message")
  try {
    const one = SessionId.parse(a), two = SessionId.parse(b)
    daemon.store.createSession({ id: one, directory: project, title: "app" })
    daemon.store.createSession({ id: two, directory: linked, title: "linked" })
    await client.connect()
    expect(await client.send({ type: "workspace.create", name: "linked", directory: linked, adapter: "local" })).toMatchObject({ ok: true })
    await bound.connect()
    const created = await client.send({ type: "huddle.create", sessionId: one, members: [two] })
    if (!created.ok) throw new Error(created.error.message)
    const room = HuddleId.parse(created.result!.room)
    expect(await bound.subscribe(one)).toMatchObject({ ok: true })
    expect(await bound.send({ type: "huddle.read", sessionId: one, room })).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
    expect(await client.send({ type: "huddle.post", sessionId: one, room, post: { detail: "sibling only", mentions: [], kind: "note" } })).toMatchObject({ ok: true })
    await bound.send({ type: "session.list" })
    expect(delivered()).toHaveLength(0)
    expect(await bound.subscribe(two)).toMatchObject({ ok: true })
    expect(await client.send({ type: "huddle.post", sessionId: one, room, post: { detail: "own member", mentions: [], kind: "note" } })).toMatchObject({ ok: true })
    const deadline = Date.now() + 3000
    while (!delivered().length && Date.now() < deadline) await Bun.sleep(5)
    expect(delivered()).toHaveLength(1)
    expect(JSON.stringify(delivered()[0])).toContain("own member")
  } finally { bound.close(); client.close(); await daemon.stop(); rmSync(dir, { recursive: true, force: true }) }
})

test("reservations name the same file from any folder of the checkout", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "huddle-sub-")), root = path.join(dir, "app"), sub = path.join(root, "src"), other = path.join(root, "web")
  for (const folder of [path.join(root, ".git"), sub, other]) mkdirSync(folder, { recursive: true })
  const store = openStore({ dir })
  try {
    const one = SessionId.parse(a), two = SessionId.parse(b)
    store.createSession({ id: one, directory: root, title: "one" })
    store.createSession({ id: two, directory: sub, title: "two" })
    const host = createHuddleHost(store), created = host.create(one, [two])
    if (!created.ok) throw new Error(created.message)
    const room = created.room, top = host.forSession(one), below = host.forSession(two)
    expect(top.reserve(room, { kind: "path", key: "src/file.ts" }).ok).toBe(true)
    expect(below.checkWrite(sub, ["file.ts"])).toContain(one)
    expect(below.checkWrite(sub, ["../src/file.ts"])).toContain(one)
    expect(below.reserve(room, { kind: "path", key: "file.ts" }).ok).toBe(false)
    expect(below.reserve(room, { kind: "path", key: "own.ts" }).ok).toBe(true)
    expect(top.checkWrite(root, ["src/own.ts"])).toContain(two)
    expect(top.checkWrite(root, ["own.ts"])).toBeUndefined()
    expect(below.checkWrite(other, ["file.ts"])).toBeUndefined()
    expect(below.release(room, { kind: "path", key: "own.ts" }).ok).toBe(true)
    expect(top.checkWrite(root, ["src/own.ts"])).toBeUndefined()
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})
