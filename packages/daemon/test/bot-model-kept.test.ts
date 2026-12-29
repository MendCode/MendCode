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

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })

test("a bot's native model reaches the real router instead of the Claude default", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-model-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "helper.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-luna\neffort: high\n---\nHelp.")
  writeFileSync(path.join(dir, "agents", "missing.md"), "---\ndescription: Helps\nmode: primary\nmodel: absent-model\n---\nHelp.")
  writeFileSync(path.join(dir, "agents", "external.md"), "---\ndescription: Helps\nmode: primary\nmodel: claude-opus-5-5\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: ["high"] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  const compacted: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let handler!: (request: Request) => Promise<Response>
  let harness!: { args(sessionId: SessionId): string[] }
  const replies: unknown[] = []
  let checkBridge = false
  let store!: Store
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "mendd.sock"), log: () => {},
    info: { engine: "native", model: "gpt-6-luna" }, models: catalog,
    hostMcpListener: (fetch) => { handler = fetch; return { url: "http://127.0.0.1:23456/mcp", stop() {} } },
    engine: ({ store: s, harness: h }) => {
      store = s
      harness = h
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
  expect(await client.send({ type: "user.submit", sessionId: pickedId, text: "override", attachments: [], selection: { agent: "helper", model: { model: "gpt-6-luna", effort: "high" } } })).toMatchObject({ ok: true })
  while (store.turns.list(pickedId).filter((turn) => turn.status === "completed").length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(calls.at(-1)).toEqual({ engine: "native", selection: { agent: "helper", model: { model: "gpt-6-luna", effort: "high" } } })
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
}, 12000)
