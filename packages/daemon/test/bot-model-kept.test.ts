import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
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
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: ["high"] }, ...CLAUDE_MODELS] }
  const calls: Array<{ engine: string; selection: TurnInput["selection"] }> = []
  let store!: Store
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "mendd.sock"), log: () => {},
    info: { engine: "native", model: "gpt-6-luna" }, models: catalog,
    engine: ({ store: s }) => {
      store = s
      const recording = (name: string): EnginePort => ({
        async runTurn(turn) { calls.push({ engine: name, selection: turn.selection }); return { status: "ok" } },
        needsCompaction: () => false, compact: async () => ({ status: "ok" }),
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
  while (!store.turns.list(sessionId).some((turn) => turn.status !== "running") && Date.now() < deadline) await Bun.sleep(10)
  expect(store.turns.list(sessionId).at(-1)?.status).toBe("completed")
  expect(calls).toEqual([{ engine: "native", selection: { model: { model: "gpt-6-luna", effort: "high" } } }])
  expect(store.sessionModel(sessionId)).toBeUndefined()
  expect(await client.send({ type: "user.submit", sessionId, text: "again", attachments: [] })).toMatchObject({ ok: true })
  while (store.turns.list(sessionId).filter((turn) => turn.status !== "running").length < 2 && Date.now() < deadline) await Bun.sleep(10)
  expect(calls[1]).toEqual(calls[0])

  const absent = await client.send({ type: "session.create", directory: dir, agent: "missing" })
  if (!absent.ok) throw new Error(absent.error.message)
  const missingId = absent.result!.sessionId as SessionId
  await client.subscribe(missingId, 0)
  expect(await client.send({ type: "user.submit", sessionId: missingId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  while (!store.readAfter(missingId, 0, 100).some((event) => event.type === "turn.failed") && Date.now() < deadline) await Bun.sleep(10)
  const failed = store.readAfter(missingId, 0, 100).find((event) => event.type === "turn.failed")
  expect(failed).toMatchObject({ error: { code: "engine_unavailable", message: expect.stringContaining("Bot missing names unavailable model absent-model; use /model") } })
  expect(calls).toHaveLength(2)
  expect(await client.send({ type: "session.model.set", sessionId: missingId, choice: { model: "claude-opus" } })).toMatchObject({ ok: true })
  expect(await client.send({ type: "user.submit", sessionId: missingId, text: "retry", attachments: [] })).toMatchObject({ ok: true })
  while (calls.length < 3 && Date.now() < deadline) await Bun.sleep(10)
  expect(calls[2]?.engine).toBe("claude")
})
