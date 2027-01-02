import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort, TurnInput } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { startDaemon } from "../src"
import { CLAUDE_MODELS } from "../src/claude-models"
import { createEngineRouter } from "../src/engine-router"
import { modelEngine, resolveModel, type ModelCatalog } from "../src/models"
import { remoteTokens } from "../src/remote"
import { boot, stop, until } from "./native-harness"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })

test("a bot's native model reaches the real router instead of the Claude default", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-model-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "helper.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-luna\neffort: high\n---\nHelp.")
  writeFileSync(path.join(dir, "agents", "missing.md"), "---\ndescription: Helps\nmode: primary\nmodel: absent-model\n---\nHelp.")
  writeFileSync(path.join(dir, "agents", "external.md"), "---\ndescription: Helps\nmode: primary\nmodel: claude-opus-5-5\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: ["high", "low"] }, { id: "gpt-6-terra", name: "Terra", efforts: ["high", "low"] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  const compacted: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let handler!: (request: Request) => Promise<Response>
  let harness!: { args(sessionId: SessionId): string[] }
  const replies: unknown[] = []
  let checkBridge = false
  let store!: Store
  let notify!: (sessionId: SessionId, text: string) => void
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "mendd.sock"), log: () => {},
    info: { engine: "native", model: "gpt-6-luna" }, models: catalog,
    hostMcpListener: (fetch) => { handler = fetch; return { url: "http://127.0.0.1:23456/mcp", stop() {} } },
    engine: ({ store: s, harness: h, notify: n }) => {
      store = s
      harness = h
      notify = n
      const recording = (name: string): EnginePort => ({
        async runTurn(turn) {
          calls.push({ engine: name, selection: turn.selection })
          if (calls.length === 1) await held
          if (name === "claude" && checkBridge) {
            const server = JSON.parse(readFileSync(harness.args(turn.sessionId)[1]!, "utf8")).mcpServers.mendcode
            for (const [method, params] of [["initialize", { protocolVersion: "2025-06-18" }], ["tools/call", { name: "graph_find", arguments: {} }]] as const) {
              const response = await handler(new Request(server.url, { method: "POST", headers: { authorization: server.headers.Authorization, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }))
              replies.push(await response.json())
            }
          }
          return { status: "ok" }
        },
        needsCompaction: () => false, compact: async (turn) => { compacted.push({ engine: name, selection: turn.selection }); return { status: "ok" } },
        hostTools: async () => [{ name: "graph_find", description: "Find code", parameters: { type: "object", properties: {} } }],
        hostCall: async () => ({ output: "found", isError: false }),
      })
      return createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (sessionId, override) => modelEngine(override ?? resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: {}, catalog }), catalog) === "claude" })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir, agent: "helper" })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  await client.subscribe(sessionId, 0)
  expect(await client.send({ type: "user.submit", sessionId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  const deadline = Date.now() + 8000
  while (!calls.length && Date.now() < deadline) await Bun.sleep(10)
  expect(await client.send({ type: "user.submit", sessionId, text: "again", attachments: [] })).toMatchObject({ ok: true })
  expect(calls).toHaveLength(1)
  release()
  while (store.turns.list(sessionId).filter((turn) => turn.status !== "running").length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(store.turns.list(sessionId).map((turn) => turn.status)).toEqual(["completed", "completed"])
  expect(calls[0]).toEqual({ engine: "native", selection: { model: { model: "gpt-6-luna", effort: "high" } } })
  expect(store.sessionModel(sessionId)).toBeUndefined()
  expect(calls[1]).toEqual(calls[0])
  expect(await client.send({ type: "session.compact", sessionId })).toMatchObject({ ok: true })
  while (!compacted.length && Date.now() < deadline) await Bun.sleep(10)
  expect(compacted[0]).toEqual(calls[0])

  const external = await client.send({ type: "session.create", directory: dir, agent: "external", choice: { model: "gpt-6-luna" } })
  if (!external.ok) throw new Error(external.error.message)
  const externalId = external.result!.sessionId as SessionId
  expect(await client.send({ type: "session.compact", sessionId: externalId })).toMatchObject({ ok: true })
  while (compacted.length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(compacted[1]).toEqual({ engine: "claude", selection: { model: { model: "claude-opus-5-5" } } })

  const absent = await client.send({ type: "session.create", directory: dir, agent: "missing" })
  if (!absent.ok) throw new Error(absent.error.message)
  const missingId = absent.result!.sessionId as SessionId
  await client.subscribe(missingId, 0)
  expect(await client.send({ type: "user.submit", sessionId: missingId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  while (!store.readAfter(missingId, 0, 100).some((event) => event.type === "turn.failed") && Date.now() < deadline) await Bun.sleep(10)
  const failed = store.readAfter(missingId, 0, 100).find((event) => event.type === "turn.failed")
  expect(failed).toMatchObject({ error: { code: "engine_unavailable", message: expect.stringContaining("Bot missing names unavailable model absent-model; use /model") } })
  expect(calls).toHaveLength(2)
  expect(await client.send({ type: "session.compact", sessionId: missingId })).toMatchObject({ ok: true })
  while (store.readAfter(missingId, 0, 100).filter((event) => event.type === "turn.failed").length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(store.readAfter(missingId, 0, 100).filter((event) => event.type === "turn.failed")).toHaveLength(2)
  expect(store.readAfter(missingId, 0, 100).filter((event) => event.type === "turn.failed")[1]).toMatchObject({ error: { code: "engine_unavailable", message: expect.stringContaining("Bot missing names unavailable model absent-model; use /model") } })
  expect(compacted).toHaveLength(2)
  expect(await client.send({ type: "session.model.set", sessionId: missingId, choice: { model: "claude-opus" } })).toMatchObject({ ok: true })
  expect(await client.send({ type: "user.submit", sessionId: missingId, text: "retry", attachments: [] })).toMatchObject({ ok: true })
  while (!store.turns.list(missingId).some((turn) => turn.status === "completed") && Date.now() < deadline) await Bun.sleep(10)
  expect(calls[2]?.engine).toBe("claude")
  expect(store.turns.list(missingId).at(-1)?.status).toBe("completed")

  const picked = await client.send({ type: "session.create", directory: dir, agent: "helper", choice: { model: "claude-opus" } })
  if (!picked.ok) throw new Error(picked.error.message)
  const pickedId = picked.result!.sessionId as SessionId
  expect(await client.send({ type: "user.submit", sessionId: pickedId, text: "inherited", attachments: [] })).toMatchObject({ ok: true })
  while (!store.turns.list(pickedId).some((turn) => turn.status === "completed") && Date.now() < deadline) await Bun.sleep(10)
  expect(calls.at(-1)).toEqual(calls[0])
  expect(await client.send({ type: "session.model.set", sessionId: pickedId, choice: { model: "claude-opus" } })).toMatchObject({ ok: true })
  expect(await client.send({ type: "user.submit", sessionId: pickedId, text: "override", attachments: [], selection: { agent: "helper", model: { model: "gpt-6-luna", effort: "low" } } })).toMatchObject({ ok: true })
  while (store.turns.list(pickedId).filter((turn) => turn.status === "completed").length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(calls.at(-1)).toEqual({ engine: "native", selection: { agent: "helper", model: { model: "gpt-6-luna", effort: "low" } } })
  expect(store.sessionModel(pickedId)).toEqual({ model: "claude-opus" })
  const beforeAgentOverride = calls.length
  expect(await client.send({ type: "user.submit", sessionId: pickedId, text: "agent only", attachments: [], selection: { agent: "helper" } })).toMatchObject({ ok: true })
  await until(() => store.turns.list(pickedId).filter((turn) => turn.status === "completed").length === 3)
  expect(calls.slice(beforeAgentOverride)).toEqual([{ engine: "native", selection: { agent: "helper", model: { model: "gpt-6-luna", effort: "high" } } }])
  expect(store.sessionModel(pickedId)).toEqual({ model: "claude-opus" })
  const beforeMissing = calls.length
  expect(await client.send({ type: "user.submit", sessionId: pickedId, text: "missing override", attachments: [], selection: { agent: "missing" } })).toMatchObject({ ok: true })
  while (!store.readAfter(pickedId, 0, 100).some((event) => event.type === "turn.failed") && Date.now() < deadline) await Bun.sleep(10)
  expect(store.readAfter(pickedId, 0, 100).find((event) => event.type === "turn.failed")).toMatchObject({ error: { code: "engine_unavailable", message: expect.stringContaining("Bot missing names unavailable model absent-model") } })
  expect(calls).toHaveLength(beforeMissing)
  expect(await client.send({ type: "settings.set", patch: { tier: "balanced" } })).toMatchObject({ ok: true })
  checkBridge = true
  expect(await client.send({ type: "user.submit", sessionId: externalId, text: "bridge", attachments: [] })).toMatchObject({ ok: true })
  while ((replies.length < 2 || store.turns.list(externalId).at(-1)?.status !== "completed") && Date.now() < deadline) await Bun.sleep(10)
  expect(store.turns.list(externalId).at(-1)?.status).toBe("completed")
  expect(replies[0]).toMatchObject({ result: { instructions: expect.stringContaining("/tier thread_mcp on claude") } })
  expect(replies[1]).toMatchObject({ result: { content: [{ type: "text", text: "found" }], isError: false } })

  const noticeCalls = calls.length
  const beforeNotice = store.turns.list(sessionId).filter((turn) => turn.status === "completed").length
  notify(sessionId, "A notice")
  await until(() => store.turns.list(sessionId).filter((turn) => turn.status === "completed").length === beforeNotice + 1)
  expect(calls.slice(noticeCalls)).toEqual([calls[0]!])

  const conflicting = await client.send({ type: "session.create", directory: dir, agent: "helper", choice: { model: "claude-opus" } })
  if (!conflicting.ok) throw new Error(conflicting.error.message)
  const conflictingId = conflicting.result!.sessionId as SessionId
  const originalChoice = store.sessionModel(conflictingId)
  const choice = { model: "gpt-6-terra", effort: "low" as const }
  const beforeConflict = calls.length
  expect(await client.send({ type: "user.submit", sessionId: conflictingId, text: "other model", attachments: [], selection: { model: choice } })).toMatchObject({ ok: true })
  await until(() => store.turns.list(conflictingId).filter((turn) => turn.status === "completed").length === 1)
  expect(calls.slice(beforeConflict)).toEqual([{ engine: "native", selection: { model: choice } }])
  expect(store.sessionModel(conflictingId)).toEqual(originalChoice)
  expect(await client.send({ type: "user.submit", sessionId: conflictingId, text: "bot model", attachments: [] })).toMatchObject({ ok: true })
  await until(() => store.turns.list(conflictingId).filter((turn) => turn.status === "completed").length === 2)
  expect(calls.slice(beforeConflict)).toEqual([{ engine: "native", selection: { model: choice } }, calls[0]!])
  expect(store.sessionModel(conflictingId)).toEqual(originalChoice)

  const beforeExternalConflict = calls.length
  const externalCompleted = store.turns.list(externalId).filter((turn) => turn.status === "completed").length
  expect(await client.send({ type: "user.submit", sessionId: externalId, text: "other model", attachments: [], selection: { model: choice } })).toMatchObject({ ok: true })
  await until(() => store.turns.list(externalId).filter((turn) => turn.status === "completed").length === externalCompleted + 1)
  expect(calls.slice(beforeExternalConflict)).toEqual([{ engine: "claude", selection: { model: { model: "claude-opus-5-5" } } }])
  expect(store.sessionModel(externalId)).toEqual({ model: "gpt-6-luna" })
}, 12000)

test("a bot keeps its native model when main changes engines", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-main-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "helper.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-luna\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; model: string | undefined }> = []
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: ({ store }) => {
      const recording = (engine: string): EnginePort => ({ runTurn: async (turn) => { calls.push({ engine, model: turn.selection?.model?.model }); return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) })
      return createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (id, override) => modelEngine(override ?? resolveModel({ role: "main", session: store.sessionModel(id), roles: store.settings.get().models ?? {}, catalog }), catalog) === "claude" })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  expect(await client.send({ type: "settings.set", patch: { models: { main: { model: "claude-opus" } } } })).toMatchObject({ ok: true })
  const created = await client.send({ type: "session.create", directory: dir, agent: "helper" })
  if (!created.ok) throw new Error(created.error.message)
  const id = created.result!.sessionId as SessionId
  for (const [index, model] of ["claude-opus", "gpt-6-luna"].entries()) {
    expect(await client.send({ type: "settings.set", patch: { models: { main: { model } } } })).toMatchObject({ ok: true })
    expect(await client.send({ type: "user.submit", sessionId: id, text: "go", attachments: [] })).toMatchObject({ ok: true })
    const deadline = Date.now() + 8000
    while (daemon.store.turns.list(id).filter((turn) => turn.status === "completed").length <= index && Date.now() < deadline) await Bun.sleep(10)
    expect(daemon.store.turns.list(id).filter((turn) => turn.status === "completed")).toHaveLength(index + 1)
    expect(daemon.store.meta.get(`session.followed-default:${id}`)).toBeUndefined()
    expect(daemon.store.sessionModel(id)).toBeUndefined()
  }
  expect(calls).toEqual([{ engine: "native", model: "gpt-6-luna" }, { engine: "native", model: "gpt-6-luna" }])
})

test("a per-turn native model runs through the router even when the bot model is missing", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-override-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "missing.md"), "---\ndescription: Helps\nmode: primary\nmodel: absent-model\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: () => {
      const recording = (engine: string): EnginePort => ({ runTurn: async (turn) => { calls.push({ engine, selection: turn.selection }); return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) })
      return createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (_id, override) => modelEngine(override ?? catalog.defaults, catalog) === "claude" })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  const selection = { agent: "missing", model: { model: "gpt-6-luna" } }
  expect(await client.send({ type: "user.submit", sessionId, text: "go", attachments: [], selection })).toMatchObject({ ok: true })
  const deadline = Date.now() + 8000
  while (!daemon.store.turns.list(sessionId).some((turn) => turn.status !== "running") && Date.now() < deadline) await Bun.sleep(10)
  expect(daemon.store.turns.list(sessionId).at(-1)?.status).toBe("completed")
  expect(calls).toEqual([{ engine: "native", selection }])
})

test("an unlisted native bot model runs and compacts on native main", async () => {
  const h = await boot({ steps: [stop("answer"), stop("summary")] })
  cleanups.push(() => h.cleanup())
  mkdirSync(path.join(h.dir, "agents"))
  writeFileSync(path.join(h.dir, "agents", "newer.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-newer\n---\nHelp.")
  const created = await h.client.send({ type: "session.create", directory: h.project, agent: "newer" })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  expect(await h.client.send({ type: "user.submit", sessionId, text: "go", attachments: [] })).toMatchObject({ ok: true })
  await until(() => h.store.lastTurnStatus(sessionId) === "completed")
  expect(h.requests[0]?.model).toBe("gpt-6-newer")
  expect(h.store.sessionModel(sessionId)).toBeUndefined()
  expect(h.store.meta.get(`session.followed-default:${sessionId}`)).toBeUndefined()
  expect(await h.client.send({ type: "session.compact", sessionId })).toMatchObject({ ok: true })
  await until(() => h.requests.length >= 2)
  // Native compaction uses its own role model; an unlisted bot model must not be forced into its selection.
  expect(h.requests[1]?.model).toBeUndefined()
})

test("a Claude bot enforces its permission ceiling on a native main", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-permission-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "reader.md"), "---\ndescription: Reads\nmode: primary\nmodel: claude-opus-5-5\npermission: plan\n---\nRead.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; model: string | undefined; before: string; after: string }> = []
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: () => {
      const recording = (engine: string): EnginePort => ({ runTurn: async (turn) => { const before = turn.permissionMode(); turn.setPermissionMode("full"); calls.push({ engine, model: turn.selection?.model?.model, before, after: turn.permissionMode() }); return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) })
      return createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (_id, override) => modelEngine(override ?? catalog.defaults, catalog) === "claude" })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir, agent: "reader" })
  if (!created.ok) throw new Error(created.error.message)
  const id = created.result!.sessionId as SessionId
  expect(await client.send({ type: "session.permission.set", sessionId: id, mode: "full" })).toMatchObject({ ok: true })
  expect(await client.send({ type: "user.submit", sessionId: id, text: "go", attachments: [] })).toMatchObject({ ok: true })
  const deadline = Date.now() + 8000
  while (daemon.store.turns.list(id).at(-1)?.status !== "completed" && Date.now() < deadline) await Bun.sleep(10)
  expect(daemon.store.turns.list(id).at(-1)?.status).toBe("completed")
  expect(calls).toEqual([{ engine: "claude", model: "claude-opus-5-5", before: "plan", after: "plan" }])
})

test("a mirrored hub chat uses the hub bot and catalog", async () => {
  const root = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-hub-test-")))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const hubDir = path.join(root, "hub"), deviceDir = path.join(root, "device"), project = path.join(root, "project"), mirror = path.join(root, "mirror")
  for (const dir of [hubDir, deviceDir, project, mirror]) mkdirSync(dir, { recursive: true })
  for (const [dir, model] of [[hubDir, "gpt-6-luna"], [deviceDir, "claude-opus"]]) {
    mkdirSync(path.join(dir!, "agents"))
    writeFileSync(path.join(dir!, "agents", "helper.md"), `---\ndescription: Helps\nmode: primary\nmodel: ${model}\n---\nHelp.`)
  }
  const calls: Array<{ where: string; model: string | undefined }> = []
  const engine = (where: string) => (): EnginePort => ({ runTurn: async (turn) => { calls.push({ where, model: turn.selection?.model?.model }); return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) })
  const hub = await startDaemon({ dir: hubDir, socketPath: path.join(hubDir, "d.sock"), listen: "127.0.0.1:0", sync: { leaseMs: 60_000 }, log: () => {}, info: { engine: "native" }, models: { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }] }, engine: engine("hub") })
  cleanups.push(() => hub.stop())
  const hubClient = createClient({ socketPath: hub.socketPath, name: "local", reconnect: false })
  await hubClient.connect()
  cleanups.push(() => hubClient.close())
  const created = await hubClient.send({ type: "session.create", directory: project, agent: "helper" })
  if (!created.ok) throw new Error(created.error.message)
  const id = created.result!.sessionId as SessionId
  const token = remoteTokens(hubDir).create({ name: "device", sync: true, run: true }).token
  mkdirSync(path.join(deviceDir, "remote"))
  writeFileSync(path.join(deviceDir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(deviceDir, "remote", "hub.sync-token"), pathMap: [{ from: mirror, to: project }] }), { mode: 0o600 })
  const device = await startDaemon({ dir: deviceDir, socketPath: path.join(deviceDir, "d.sock"), sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 }, log: () => {}, info: { engine: "native" }, models: { selectable: true, defaults: { model: "claude-opus" }, list: () => CLAUDE_MODELS }, engine: engine("device") })
  cleanups.push(() => device.stop())
  const client = createClient({ socketPath: device.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  expect(await client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  expect(device.store.hasSession(id)).toBe(true)
  expect(await client.send({ type: "user.submit", sessionId: id, text: "go", attachments: [] })).toMatchObject({ ok: true })
  const deadline = Date.now() + 8000
  while (hub.store.turns.list(id).at(-1)?.status !== "completed" && Date.now() < deadline) await Bun.sleep(10)
  expect(hub.store.turns.list(id).at(-1)?.status).toBe("completed")
  expect(calls).toEqual([{ where: "hub", model: "gpt-6-luna" }])
  // The device's own agent file and default say nothing about a chat the hub runs.
  const read = await client.send({ type: "session.get", sessionId: id })
  expect(read.ok && (read.result as { session: { configuredModel?: unknown } }).session.configuredModel).toBeUndefined()
}, 30000)
