import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort, TurnInput } from "@mendcode/kernel"
import type { ModelChoice, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { CLAUDE_MODELS } from "../src/claude-models"
import { withAcpEngine } from "../../engine-acp/src/router"
import { withPiEngine } from "../../engine-pi/src/router"
import { withCodexEngine } from "../src/codex-router"
import { createEngineRouter } from "../src/engine-router"
import { modelEngine, resolveModel, type ModelCatalog } from "../src/models"
import { until } from "./native-harness"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

test("a native bot automatically compacts on native with Claude main", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-auto-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "helper.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-luna\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, ...CLAUDE_MODELS] }
  const calls: string[] = []
  let needed = true
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: ({ store }) => {
      const recording = (name: string): EnginePort => ({
        runTurn: async () => { calls.push(`${name}:turn`); return { status: "ok" } },
        needsCompaction: () => { calls.push(`${name}:needs`); const answer = needed; needed = false; return answer },
        compact: async () => { calls.push(`${name}:compact`); return { status: "ok", compacted: true } },
      })
      return createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (id, override) => modelEngine(override ?? resolveModel({ role: "main", session: store.sessionModel(id), roles: store.settings.get().models ?? {}, catalog }), catalog) === "claude" })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir, agent: "helper" })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  expect(await client.send({ type: "user.submit", sessionId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  await until(() => daemon.store.turns.list(sessionId).at(-1)?.status === "completed")
  expect(daemon.store.readAfter(sessionId, 0, 100)).toContainEqual(expect.objectContaining({ type: "compaction.updated", reason: "auto", state: "packed" }))
  expect(calls).toEqual(["native:turn", "native:needs", "native:compact"])
})

test("an automatic compaction keeps the model its turn ran with when another engine's model is picked meanwhile", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-auto-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, "agents"))
  writeFileSync(path.join(dir, "agents", "helper.md"), "---\ndescription: Helps\nmode: primary\nmodel: gpt-6-luna\n---\nHelp.")
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "claude-opus" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, { id: "codex:gpt-6-luna", name: "Codex Luna", engine: "codex" as const, efforts: [] }, ...CLAUDE_MODELS] }
  const calls: string[] = []
  let needed = true
  let change = async () => {}
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: ({ store }) => {
      const recording = (name: string): EnginePort => ({
        runTurn: async () => {
          calls.push(`${name}:turn`)
          await change()
          return { status: "ok" }
        },
        needsCompaction: () => { calls.push(`${name}:needs`); const answer = needed; needed = false; return answer },
        compact: async () => { calls.push(`${name}:compact`); return { status: "ok", compacted: true } },
      })
      const engineOf = (id: SessionId, override?: ModelChoice) => modelEngine(override ?? resolveModel({ role: "main", session: store.sessionModel(id), roles: store.settings.get().models ?? {}, catalog }), catalog)
      const inner = createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (id, override) => engineOf(id, override) === "claude" })
      return withCodexEngine({ base: inner, usesCodex: (id, override) => engineOf(id, override) === "codex", create: async () => ({ ...recording("codex"), stop: () => {} }) })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir, agent: "helper" })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  change = async () => { expect(await client.send({ type: "session.model.set", sessionId, choice: { model: "codex:gpt-6-luna" } })).toMatchObject({ ok: true }) }
  expect(await client.send({ type: "user.submit", sessionId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  await until(() => daemon.store.turns.list(sessionId).at(-1)?.status === "completed")
  expect(daemon.store.readAfter(sessionId, 0, 100)).toContainEqual(expect.objectContaining({ type: "compaction.updated", reason: "auto", state: "packed" }))
  expect(calls).toEqual(["native:turn", "native:needs", "native:compact"])
})

test("an empty automatic compaction retries on the same engine after importing history", async () => {
  const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "compact-retry-test-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const catalog: ModelCatalog = { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, ...CLAUDE_MODELS] }
  const calls: string[] = []
  let defaultClaude = false
  let needed = true
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
    engine: ({ store }) => {
      const native: EnginePort = {
        runTurn: async (turn) => {
          calls.push("native:turn")
          const itemId = turn.newItemId()
          turn.emit({ type: "item.started", itemId, kind: "agent_message" })
          turn.emit({ type: "item.completed", itemId, status: "ok", text: "answer" })
          return { status: "ok" }
        },
        needsCompaction: () => { calls.push("native:needs"); const answer = needed; needed = false; return answer },
        compact: async (turn) => {
          calls.push("native:compact")
          if (calls.filter((call) => call === "native:compact").length === 1) {
            store.handoff.markSeen(turn.sessionId, "claude", turn.turnId)
            store.handoff.markSeen(turn.sessionId, "native", "previous")
            defaultClaude = true
            return { status: "ok", empty: true }
          }
          expect(store.engineMessages.load(turn.sessionId, "native").length).toBeGreaterThan(0)
          return { status: "ok", compacted: true }
        },
      }
      const claude: EnginePort = { runTurn: async () => { calls.push("claude:turn"); return { status: "ok" } }, needsCompaction: () => { calls.push("claude:needs"); return false }, compact: async () => { calls.push("claude:compact"); return { status: "ok", compacted: true } } }
      return createEngineRouter({ primary: native, claude: async () => claude, usesClaude: (_id, choice) => choice ? modelEngine(choice, catalog) === "claude" : defaultClaude })
    },
  })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await client.connect()
  cleanups.push(() => client.close())
  const created = await client.send({ type: "session.create", directory: dir })
  if (!created.ok) throw new Error(created.error.message)
  const sessionId = created.result!.sessionId as SessionId
  expect(await client.send({ type: "user.submit", sessionId, text: "hello", attachments: [] })).toMatchObject({ ok: true })
  await until(() => daemon.store.turns.list(sessionId).at(-1)?.status !== "running")
  expect(daemon.store.turns.list(sessionId).at(-1)?.status).toBe("completed")
  expect(calls).toEqual(["native:turn", "native:needs", "native:compact", "native:compact"])
  expect(await client.send({ type: "session.compact", sessionId })).toMatchObject({ ok: true })
  await until(() => calls.includes("claude:compact"))
  expect(calls.at(-1)).toBe("claude:compact")
})

test("automatic compaction follows the engine of the last turn, not the current session model", async () => {
  let defaultClaude = true
  let needed = true
  const calls: string[] = []
  const engine = (name: string): EnginePort => ({
    runTurn: async () => { calls.push(`${name}:turn`); return { status: "ok" } },
    needsCompaction: () => { calls.push(`${name}:needs`); return needed },
    compact: async () => { calls.push(`${name}:compact`); return { status: "ok" } },
    liveContext: async () => { calls.push(`${name}:context`); return undefined },
    contextReport: async () => { calls.push(`${name}:report`); return {} as never },
  })
  const router = createEngineRouter({ primary: engine("native"), claude: async () => engine("claude"), usesClaude: (_id, choice) => choice ? choice.model === "claude" : defaultClaude })
  const sessionId = "session" as SessionId
  const run = async (model: string) => router.runTurn({ sessionId, selection: { model: { model } } } as TurnInput)
  const pack = async (model?: string) => { expect(router.needsCompaction(sessionId)).toBe(true); await router.compact({ sessionId, ...(model ? { selection: { model: { model } } } : {}) } as Parameters<EnginePort["compact"]>[0]) }

  await run("native")
  await pack("claude")
  expect(calls).toEqual(["native:turn", "native:needs", "native:compact"])
  calls.length = 0
  defaultClaude = false
  await run("claude")
  defaultClaude = true
  await pack("native")
  expect(calls).toEqual(["claude:turn", "claude:needs", "claude:compact"])
  calls.length = 0
  needed = false
  defaultClaude = false
  expect(router.needsCompaction(sessionId)).toBe(false)
  expect(calls).toEqual(["claude:needs"])
  await router.liveContext?.(sessionId)
  expect(calls).toEqual(["claude:needs", "claude:context"])
  await expect(router.contextReport?.(sessionId)).rejects.toThrow("Claude Code manages")
  needed = true
  defaultClaude = true
  calls.length = 0
  await run("native")
  await router.liveContext?.(sessionId)
  await router.contextReport?.(sessionId)
  expect(calls).toEqual(["native:turn", "native:context", "native:report"])
  calls.length = 0
  await pack()
  expect(calls).toEqual(["native:needs", "native:compact"])
  router.forget?.(sessionId)
  calls.length = 0
  await pack()
  expect(calls).toEqual(["claude:needs", "claude:compact"])
})

const outer = [
  { name: "Codex default, native bot", bot: "gpt-6-luna", override: undefined, main: "codex:gpt-6" },
  { name: "Claude default, missing bot model replaced for one turn", bot: "gone-model", override: "gpt-6-luna", main: "claude-opus" },
]
for (const { name, bot, override, main, approved } of outer.flatMap((entry) => [false, true].map((approved) => ({ ...entry, approved })))) {
  test(`automatic compaction packs the turn that ran, behind the outer routers: ${name}${approved ? ", plan approved inside it" : ""}`, async () => {
    const dir = realpathSync(mkdtempSync(path.join(process.cwd(), "bot-outer-test-")))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(path.join(dir, "agents"))
    writeFileSync(path.join(dir, "agents", "helper.md"), `---\ndescription: Helps\nmode: primary\nmodel: ${bot}\n---\nHelp.`)
    const catalog: ModelCatalog = { selectable: true, defaults: { model: main }, list: () => [{ id: "gpt-6-luna", name: "Luna", efforts: [] }, { id: "codex:gpt-6", name: "Codex", efforts: [], engine: "codex" }, ...CLAUDE_MODELS] }
    const calls: string[] = []
    let needed = true
    const daemon = await startDaemon({
      dir, socketPath: path.join(dir, "d.sock"), log: () => {}, info: { engine: "native" }, models: catalog,
      engine: ({ store }) => {
        const recording = (engine: string): EnginePort => ({
          runTurn: async (turn) => { calls.push(`${engine}:turn`); if (approved) turn.setPermissionMode?.("edits"); return { status: "ok" } },
          needsCompaction: () => { const answer = needed; needed = false; return answer },
          compact: async () => { calls.push(`${engine}:compact`); return { status: "ok", compacted: true } },
        })
        const engineOf = (id: SessionId, choice?: ModelChoice) => modelEngine(choice ?? resolveModel({ role: "main", session: store.sessionModel(id), roles: {}, catalog }), catalog)
        const inner = createEngineRouter({ primary: recording("native"), claude: async () => recording("claude"), usesClaude: (id, choice) => engineOf(id, choice) === "claude" })
        return withPiEngine({ pi: async () => recording("pi"), usesPi: () => false, base: withCodexEngine({
          usesCodex: (id, choice) => engineOf(id, choice) === "codex", create: async () => ({ ...recording("codex"), stop() {} }),
          base: withAcpEngine({ acp: async () => recording("acp"), usesAcp: () => false, base: inner }),
        }) })
      },
    })
    cleanups.push(() => daemon.stop())
    const client = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
    await client.connect()
    cleanups.push(() => client.close())
    const created = await client.send({ type: "session.create", directory: dir, agent: "helper" })
    if (!created.ok) throw new Error(created.error.message)
    const sessionId = created.result!.sessionId as SessionId
    expect(await client.send({ type: "user.submit", sessionId, text: "hello", attachments: [], ...(override ? { selection: { model: { model: override } } } : {}) })).toMatchObject({ ok: true })
    await until(() => daemon.store.turns.list(sessionId).at(-1)?.status !== "running")
    expect(daemon.store.turns.list(sessionId).at(-1)?.status).toBe("completed")
    expect(calls).toEqual(["native:turn", "native:compact"])
  })
}
