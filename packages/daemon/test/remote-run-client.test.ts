import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { EnginePort } from "@mendcode/kernel"
import { createIdFactory, type ModelInfo, type SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteRefusalCode, runCapablePeer } from "../src/remote-policy"
import { remoteTokens } from "../src/remote"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mendd-run-client-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode) throw new Error(result.stderr.toString())
}

const MODELS: ModelInfo[] = [{ id: "gpt-6-luna", name: "GPT-6-Luna", efforts: [] }, { id: "claude:x", name: "claude", efforts: [], engine: "claude" } as ModelInfo, { id: "opencode:x", name: "opencode", efforts: [], engine: "opencode" } as ModelInfo]

async function boot(options: { pty?: boolean } = {}) {
  const dir = tempDir()
  const project = tempDir()
  let ran = 0
  const daemon = await startDaemon({
    dir, socketPath: path.join(dir, "mendd.sock"), listen: "127.0.0.1:0", log: () => {},
    info: { engine: "native", model: "gpt-6-luna" },
    models: { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => MODELS },
    ...(options.pty ? { pty: { enabled: true } } : {}),
    engine: () => ({ async runTurn() { ran += 1; return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) }) as EnginePort,
  })
  cleanups.push(() => daemon.stop())
  const local = createClient({ socketPath: daemon.socketPath, name: "local", reconnect: false })
  await local.connect()
  cleanups.push(() => local.close())
  const tokens = remoteTokens(dir)
  const remote = async (name: string, input: Parameters<typeof tokens.create>[0]) => {
    const client = createClient({ name, remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: tokens.create({ name, ...input }).token }, reconnect: false })
    await client.connect()
    cleanups.push(() => client.close())
    return client
  }
  const clients = { full: await remote("full", {}), run: await remote("run", { sync: true, run: true }), sync: await remote("syncer", { sync: true }), watch: await remote("watch", { readOnly: true }) }
  const created = await local.send({ type: "session.create", directory: project, choice: { model: "gpt-6-luna" } })
  if (!created.ok) throw new Error("session failed")
  return { dir, project, daemon, local, ...clients, sessionId: created.result!.sessionId as SessionId, ran: () => ran }
}

const refusal = (reply: { ok: boolean; error?: { code: string; message: string } }) => reply.ok ? undefined : { code: reply.error!.code, reason: remoteRefusalCode(reply.error!.message) }

test("runCapablePeer: a full token and a run token act on the host; read-only, sync-only and bot tokens do not", () => {
  expect(runCapablePeer({ readOnly: false })).toBe(true)
  expect(runCapablePeer({ readOnly: false, scope: "sync-run" })).toBe(true)
  expect(runCapablePeer({ readOnly: true })).toBe(false)
  expect(runCapablePeer({ readOnly: false, scope: "sync" })).toBe(false)
  expect(runCapablePeer({ readOnly: false, scope: "bot" })).toBe(false)
  expect(runCapablePeer(undefined)).toBe(false)
})

test("queue.list and the queue commands work for a full token and a run token; read-only and sync-only tokens stay denied", async () => {
  const h = await boot()
  const list = (client: typeof h.full) => client.send({ type: "queue.list", sessionId: h.sessionId } as never)
  expect(await list(h.full)).toMatchObject({ ok: true })
  expect(await list(h.run)).toMatchObject({ ok: true })
  expect(await list(h.sync)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await list(h.watch)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  for (const client of [h.full, h.run]) {
    expect(await client.send({ type: "queue.steer", sessionId: h.sessionId, queueId: "missing" } as never)).not.toMatchObject({ error: { code: "forbidden" } })
    expect(await client.send({ type: "queue.reorder", sessionId: h.sessionId, queueId: "missing", position: 0 } as never)).not.toMatchObject({ error: { code: "forbidden" } })
  }
})

test("terminals: a full or run token reaches pty.* only where the host turned PTY on; a sync-only or read-only token never; every refusal has a stable code", async () => {
  const off = await boot()
  expect(refusal(await off.full.send({ type: "pty.shells", directory: off.project } as never))).toEqual({ code: "invalid_command", reason: "pty_disabled" })
  expect(refusal(await off.run.send({ type: "pty.list", directory: off.project } as never))).toEqual({ code: "invalid_command", reason: "pty_disabled" })
  expect(refusal(await off.sync.send({ type: "pty.list", directory: off.project } as never))).toEqual({ code: "forbidden", reason: "pty_requires_full_token" })
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()

  const on = await boot({ pty: true })
  expect(await on.full.send({ type: "pty.list", directory: on.project } as never)).toMatchObject({ ok: true, result: { ptys: [] } })
  expect(await on.run.send({ type: "pty.list", directory: on.project } as never)).toMatchObject({ ok: true, result: { ptys: [] } })
  expect(await on.run.send({ type: "pty.shells", directory: on.project } as never)).toMatchObject({ ok: true })
  expect(refusal(await on.sync.send({ type: "pty.list", directory: on.project } as never))).toEqual({ code: "forbidden", reason: "pty_requires_full_token" })
  expect(refusal(await on.watch.send({ type: "pty.list", directory: on.project } as never))).toMatchObject({ code: "forbidden" })
  // A run token reaches only folders the daemon already works in.
  expect(refusal(await on.run.send({ type: "pty.list", directory: tempDir() } as never))).toEqual({ code: "forbidden", reason: "pty_folder_unknown" })
})

test("memory and bot editing stay local only with their stable codes; git commit needs a full token in a known folder; push stays local", async () => {
  const h = await boot()
  for (const client of [h.full, h.run]) {
    expect(refusal(await client.send({ type: "memory.list" } as never))).toMatchObject({ code: "forbidden" })
  }
  expect(refusal(await h.full.send({ type: "memory.add", scope: "user", text: "x", category: "preferences" } as never))).toEqual({ code: "forbidden", reason: "memory_local_only" })
  expect(refusal(await h.full.send({ type: "bot.delete", name: "x", memory: false } as never))).toEqual({ code: "forbidden", reason: "bots_edit_local_only" })
  // A run token sends only the commands its scope lists, so these never reach the handlers.
  expect(refusal(await h.run.send({ type: "bot.delete", name: "x", memory: false } as never))).toMatchObject({ code: "forbidden" })
  expect(refusal(await h.full.send({ type: "git.push", directory: h.project, sessionId: h.sessionId } as never))).toEqual({ code: "forbidden", reason: "git_push_local_only" })

  git(h.project, "init", "-q"); git(h.project, "config", "user.name", "t"); git(h.project, "config", "user.email", "t@example.invalid")
  writeFileSync(path.join(h.project, "a.txt"), "one\n")
  const commit = (client: typeof h.full, directory: string) => client.send({ type: "git.commit", directory, message: "add a", paths: ["a.txt"] } as never)
  expect(refusal(await commit(h.run, h.project))).toMatchObject({ code: "forbidden" })
  expect(refusal(await commit(h.sync, h.project))).toMatchObject({ code: "forbidden" })
  expect(refusal(await commit(h.watch, h.project))).toMatchObject({ code: "forbidden" })
  const elsewhere = tempDir()
  git(elsewhere, "init", "-q")
  expect(refusal(await commit(h.full, elsewhere))).toEqual({ code: "forbidden", reason: "git_folder_unknown" })
  expect(await commit(h.full, h.project)).toMatchObject({ ok: true })
  expect(existsSync(path.join(h.project, ".git"))).toBe(true)
  expect(Bun.spawnSync(["git", "-C", h.project, "log", "--format=%s"], { stdout: "pipe" }).stdout.toString().trim()).toBe("add a")
})

test("a full token runs a turn on Claude with the thread bridge on; opencode needs the host's listing", async () => {
  const h = await boot()
  expect(await h.local.send({ type: "settings.set", patch: { tier: "full", threadMcp: { claude: true } } } as never)).toMatchObject({ ok: true })
  const submit = (client: typeof h.full, model: string) => client.send({ type: "user.submit", sessionId: h.sessionId, text: "go", attachments: [], selection: { model: { model } } } as never)
  expect(await submit(h.full, "claude:x")).toMatchObject({ ok: true })
  expect(refusal(await submit(h.full, "opencode:x"))).toEqual({ code: "forbidden", reason: "engine_local_only" })
  expect(await h.local.send({ type: "settings.set", patch: { remoteEngines: ["opencode"] } } as never)).toMatchObject({ ok: true })
  expect(await submit(h.full, "opencode:x")).toMatchObject({ ok: true })
  expect(refusal(await submit(h.watch, "claude:x"))).toMatchObject({ code: "forbidden" })
})

test("a remote read of the end of a long chat is light: the last N messages in the history view, tool output capped, no reasoning", async () => {
  const h = await boot()
  const ids = createIdFactory()
  const sink = h.daemon.store.sessionSink
  for (let turn = 0; turn < 6; turn++) {
    const turnId = ids("turn"), user = ids("item"), thinking = ids("item"), tool = ids("item"), answer = ids("item")
    sink.append({ type: "turn.started", sessionId: h.sessionId, turnId, queueId: ids("queue") })
    sink.append({ type: "item.started", sessionId: h.sessionId, turnId, itemId: user, kind: "user_message" })
    sink.append({ type: "item.completed", sessionId: h.sessionId, itemId: user, status: "ok", text: `question ${turn}` })
    sink.append({ type: "item.started", sessionId: h.sessionId, turnId, itemId: thinking, kind: "reasoning" })
    sink.append({ type: "item.completed", sessionId: h.sessionId, itemId: thinking, status: "ok", text: "thinking ".repeat(1000) })
    sink.append({ type: "item.started", sessionId: h.sessionId, turnId, itemId: tool, kind: "tool_call", meta: { tool: "read" } })
    sink.append({ type: "item.completed", sessionId: h.sessionId, itemId: tool, status: "ok", text: "body ".repeat(10_000), toolInput: "{}" })
    sink.append({ type: "item.started", sessionId: h.sessionId, turnId, itemId: answer, kind: "agent_message" })
    sink.append({ type: "item.completed", sessionId: h.sessionId, itemId: answer, status: "ok", text: `answer ${turn}` })
    sink.append({ type: "turn.completed", sessionId: h.sessionId, turnId })
  }
  const read = (view: "full" | "history") => h.full.send({ type: "session.rest.read", directory: h.project, input: { operation: "messages", sessionId: h.sessionId, limit: 4, order: "desc", view } } as never)
  const full = await read("full"), light = await read("history")
  expect(light).toMatchObject({ ok: true })
  const size = (reply: unknown) => JSON.stringify(reply).length
  const items = (light as unknown as { result: { items: Array<{ parts: Array<{ type: string }> }> } }).result.items
  expect(items).toHaveLength(4)
  expect(items.some((message) => message.parts.some((part) => part.type === "reasoning"))).toBe(false)
  expect(size(light)).toBeLessThan(size(full) / 4)
  expect(size(light)).toBeLessThan(16_000)
})
