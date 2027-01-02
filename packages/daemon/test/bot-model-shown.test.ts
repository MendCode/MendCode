import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createUsageCalls } from "../../store/src/usage-calls"
import { BotList, BotListReport, createIdFactory, SessionSummary, type SessionId } from "@mendcode/protocol"
import path from "node:path"
import { boot, openSession, put } from "./native-harness"

test("last model follows sequence and reads provider from the same call", () => {
  const db = new Database(":memory:")
  try {
    db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY)")
    db.run("INSERT INTO sessions VALUES ('session')")
    const calls = createUsageCalls({ db, dayOf: () => "2026-01-01" })
    expect(calls.lastModel("session")).toBeUndefined()
    const insert = db.query("INSERT INTO usage_calls VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, NULL, NULL, NULL, NULL, NULL)")
    insert.run("session", 1, 100, "2026-01-01", "turn", "first", "a")
    insert.run("session", 2, 100, "2026-01-01", "turn", "second", "b")
    db.run("INSERT INTO usage_compactions VALUES ('session', 3, 100, '2026-01-01', 'auto', 'packed', 1)")
    expect(calls.lastModel("session")).toEqual({ model: "b", provider: "second" })
  } finally { db.close() }
})

test("diagnostic fields are optional and selector is bounded", () => {
  const ids = createIdFactory()
  const command = { id: ids("command"), clientId: ids("client"), type: "bot.list" as const }
  expect(BotList.safeParse(command).success).toBe(true)
  expect(BotList.safeParse({ ...command, showModelFor: "x".repeat(201) }).success).toBe(false)
  const session = { sessionId: ids("session"), title: "", directory: "/srv/app", createdAt: 1, updatedAt: 1, lastSeq: 0, state: "idle", queued: 0 }
  expect(SessionSummary.safeParse(session).success).toBe(true)
  expect(SessionSummary.safeParse({ ...session, configuredModel: { model: "model-a", variant: "high" }, usedModel: { model: "model-a", provider: "example", different: false } }).success).toBe(true)
  expect(SessionSummary.safeParse({ ...session, usedModel: { model: "model-a", provider: "example" } }).success).toBe(false)
})

test("diagnostics read only the requested bot's visible root chats", async () => {
  const h = await boot({})
  try {
    put(path.join(h.dir, "agents", "calm.md"), "---\ndescription: Review\nmode: primary\nmodel: gpt-6-sol\nbot:\n  shape: circle\n  color: success\n---\nReview.")
    put(path.join(h.dir, "agents", "other.md"), "---\ndescription: Review\nmode: primary\nbot:\n  shape: circle\n  color: success\n---\nReview.")
    const first = await openSession(h)
    const second = await openSession(h)
    const other = await openSession(h)
    const later = await openSession(h)
    const child = await h.client.send({ type: "session.create", directory: h.project, parentId: first, agent: "calm" })
    expect(child.ok).toBe(true)
    expect(await h.client.send({ type: "session.agent.set", sessionId: later, agent: "calm" })).toMatchObject({ ok: true })
    expect(await h.client.send({ type: "session.place", items: [{ sessionId: later, place: "later" }] })).toMatchObject({ ok: true })
    for (const sessionId of [first, second]) await h.client.send({ type: "session.agent.set", sessionId, agent: "calm" })
    await h.client.send({ type: "session.agent.set", sessionId: other, agent: "other" })
    const ids = createIdFactory()
    h.store.sessionSink.append({ type: "usage.recorded", sessionId: first, turnId: ids("turn"), provider: "example", model: "different", input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    const original = h.store.usageCalls.lastModel
    const reads: string[] = []
    h.store.usageCalls.lastModel = (id) => { reads.push(id); return original(id) }
    await h.client.send({ type: "bot.list" })
    await h.client.send({ type: "bot.list", fresh: true })
    await h.client.send({ type: "session.list" })
    expect(reads).toEqual([])
    const listed = await h.client.send({ type: "bot.list", showModelFor: "calm" })
    expect(listed.ok).toBe(true)
    if (!listed.ok) throw new Error(listed.error.message)
    const report = BotListReport.parse(listed.result)
    const sessions = report.bots.find((bot) => bot.name === "calm")!.projects.flatMap((project) => project.sessions)
    expect(sessions.find((session) => session.sessionId === first)).toMatchObject({ configuredModel: { model: "gpt-6-sol" }, usedModel: { provider: "example", model: "different", different: true } })
    expect(sessions.find((session) => session.sessionId === second)).toMatchObject({ configuredModel: { model: "gpt-6-sol" } })
    expect(sessions.find((session) => session.sessionId === second)?.usedModel).toBeUndefined()
    expect(sessions).toHaveLength(2)
    expect(report.bots.find((bot) => bot.name === "other")!.projects[0]!.sessions[0]!.configuredModel).toBeUndefined()
    expect(reads.sort()).toEqual([first, second].sort())
    reads.length = 0
    expect(await h.client.send({ type: "session.inspect", sessionId: first })).toMatchObject({ ok: true, result: { session: { usedModel: { model: "different", different: true } } } })
    expect(reads).toEqual([first])
    const inspected = await h.client.send({ type: "session.inspect", sessionId: first })
    expect(inspected.ok && JSON.stringify(inspected.result?.children)).not.toContain("configuredModel")
    expect(await h.client.send({ type: "session.get", sessionId: ids("session") })).toMatchObject({ ok: false, error: { code: "unknown_session" } })
  } finally { await h.cleanup() }
})

test("model priorities, variants, unknown names and calls are resolved per chat", async () => {
  const h = await boot({})
  try {
    put(path.join(h.dir, "agents", "calm.md"), "---\ndescription: Review\nmode: primary\nmodel: gpt-6-sol\nvariant: high\nbot:\n  shape: circle\n  color: success\n---\nReview.")
    put(path.join(h.dir, "agents", "missing.md"), "---\ndescription: Review\nmode: primary\nmodel: retired-model\nvariant: high\nbot:\n  shape: circle\n  color: success\n---\nReview.")
    const ids = createIdFactory()
    const call = (sessionId: SessionId, model: string, provider = "example") => h.store.sessionSink.append({ type: "usage.recorded", sessionId, turnId: ids("turn"), provider, model, input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    const inspect = async (sessionId: SessionId) => {
      const result = await h.client.send({ type: "session.get", sessionId })
      if (!result.ok) throw new Error(result.error.message)
      return result.result!.session as { configuredModel: { model: string; variant?: string }; usedModel?: { model: string; provider: string; different: boolean } }
    }
    const bot = await openSession(h)
    const picked = await openSession(h)
    const inherited = await openSession(h)
    const empty = await openSession(h)
    const unknown = await openSession(h)
    for (const sessionId of [bot, picked]) expect(await h.client.send({ type: "session.agent.set", sessionId, agent: "calm" })).toMatchObject({ ok: true })
    await h.client.send({ type: "session.agent.set", sessionId: unknown, agent: "missing" })
    h.store.setSessionModel(bot, { model: "gpt-6-luna" })
    expect(await h.client.send({ type: "session.model.set", sessionId: picked, choice: { model: "gpt-6-luna", variant: "high" } })).toMatchObject({ ok: true })
    h.store.setSessionModel(inherited, { model: "gpt-6-luna", variant: "high" })
    call(bot, "gpt-6-sol")
    call(picked, "gpt-6-luna")
    call(inherited, "other")
    call(unknown, "retired-model")
    expect(await inspect(bot)).toMatchObject({ configuredModel: { model: "gpt-6-sol", variant: "high" }, usedModel: { model: "gpt-6-sol", different: false } })
    expect(await inspect(picked)).toMatchObject({ configuredModel: { model: "gpt-6-luna", variant: "high" }, usedModel: { different: false } })
    expect(await inspect(inherited)).toMatchObject({ configuredModel: { model: "gpt-6-luna", variant: "high" }, usedModel: { model: "other", different: true } })
    expect(await inspect(unknown)).toMatchObject({ configuredModel: { model: "retired-model", variant: "high" }, usedModel: { different: false } })
    expect(await inspect(empty)).toEqual(expect.objectContaining({ configuredModel: { model: "script-1" } }))
    expect((await inspect(empty)).usedModel).toBeUndefined()
    await h.client.send({ type: "settings.set", patch: { models: { main: { model: "gpt-6-sol", variant: "high" } } } })
    expect((await inspect(empty)).configuredModel).toMatchObject({ model: "gpt-6-sol", variant: "high" })
    call(unknown, "other")
    expect((await inspect(unknown)).usedModel).toEqual({ model: "other", provider: "example", different: true })
  } finally { await h.cleanup() }
})

test("catalog references compare equally in both directions", async () => {
  const h = await boot({ extraModels: [{ id: "claude-opus", name: "Opus", engine: "claude", efforts: [] }] })
  try {
    const ids = createIdFactory()
    for (const [configured, used] of [["chatgpt/gpt-6-luna", "gpt-6-luna"], ["gpt-6-luna", "chatgpt/gpt-6-luna"]]) {
      const id = await openSession(h)
      h.store.setSessionModel(id, { model: configured! })
      h.store.sessionSink.append({ type: "usage.recorded", sessionId: id, turnId: ids("turn"), provider: "example", model: used!, input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
      expect(await h.client.send({ type: "session.get", sessionId: id })).toMatchObject({ ok: true, result: { session: { usedModel: { different: false } } } })
    }
  } finally { await h.cleanup() }
})

test("Claude family aliases and full ids compare equally in both directions", async () => {
  const h = await boot({ extraModels: [{ id: "claude-opus", name: "Opus", engine: "claude", efforts: [] }] })
  try {
    const ids = createIdFactory()
    const checks: boolean[] = []
    for (const [configured, used] of [["claude-opus", "claude-opus-5-6"], ["claude-opus-5-6", "claude-opus"], ["opus", "claude-opus-5-6"], ["claude-opus-5-5", "claude-opus-5-6"], ["gpt-6.1-terra", "gpt-6.3-astra"], ["claude-opus", "claude-opus-fast"]]) {
      const id = await openSession(h)
      h.store.setSessionModel(id, { model: configured! })
      h.store.sessionSink.append({ type: "usage.recorded", sessionId: id, turnId: ids("turn"), provider: "example", model: used!, input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
      const result = await h.client.send({ type: "session.get", sessionId: id })
      if (!result.ok) throw new Error(result.error.message)
      checks.push((result.result!.session as { usedModel: { different: boolean } }).usedModel.different)
    }
    expect(checks).toEqual([false, false, false, true, true, true])
  } finally { await h.cleanup() }
})

test("external bot diagnostics deduplicate local chats and never send the selector to connectors", async () => {
  const requests: Array<{ fresh?: boolean | undefined; bot?: string | undefined } | undefined> = []
  const connector = { id: "example", list: async (input?: { fresh?: boolean | undefined; bot?: string | undefined }) => {
    requests.push(input)
    return [{ origin: "example", id: "remote", name: "Remote", state: "idle" as const, chat: "gpt-6-sol", also: ["gpt-6-sol"], recent: [{ id: "remote-only" }] }]
  } }
  const h = await boot({ botConnectors: [connector] })
  try {
    const id = await openSession(h)
    h.store.setSessionModel(id, { model: "gpt-6-sol" })
    h.store.renameSession(id, "Local")
    const ids = createIdFactory()
    h.store.sessionSink.append({ type: "usage.recorded", sessionId: id, turnId: ids("turn"), provider: "example", model: "gpt-6-luna", input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    const original = h.store.usageCalls.lastModel
    const reads: string[] = []
    h.store.usageCalls.lastModel = (sessionId) => { reads.push(sessionId); return original(sessionId) }
    const result = await h.client.send({ type: "bot.list", showModelFor: "remote", fresh: true })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    const remote = BotListReport.parse(result.result).external[0]!
    const sessions = remote.projects!.flatMap((project) => project.sessions)
    expect(sessions.length).toBeGreaterThan(1)
    expect(sessions.every((session) => session.usedModel?.different === true)).toBe(true)
    expect(reads).toEqual([id])
    expect(requests.every((request) => !request || !("showModelFor" in request))).toBe(true)
    h.store.usageCalls.lastModel = () => { throw new Error("storage unavailable") }
    expect(await h.client.send({ type: "bot.list", showModelFor: "remote" })).toMatchObject({ ok: false, error: { code: "internal", message: "storage unavailable" } })
  } finally { await h.cleanup() }
})

test("a Codex model reported without its prefix is the configured one", async () => {
  const h = await boot({ extraModels: [{ id: "codex:gpt-6-luna", name: "Luna", efforts: [] }] })
  try {
    const sessionId = await openSession(h)
    expect(await h.client.send({ type: "session.model.set", sessionId, choice: { model: "codex:gpt-6-luna" } })).toMatchObject({ ok: true })
    h.store.sessionSink.append({ type: "usage.recorded", sessionId, turnId: createIdFactory()("turn"), provider: "codex", model: "gpt-6-luna", input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    expect(await h.client.send({ type: "session.inspect", sessionId })).toMatchObject({ ok: true, result: { session: { usedModel: { model: "gpt-6-luna", different: false } } } })
  } finally { await h.cleanup() }
})
