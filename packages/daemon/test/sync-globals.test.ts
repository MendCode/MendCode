import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

/** What a remote token hears of the daemon's broadcasts (docs/sync.md, "What a token hears"). */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-globals-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const engine = () => ({
  async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text}` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort
async function until(check: () => boolean, what: string, ms = 8_000) {
  const start = Date.now()
  while (!check()) { if (Date.now() - start > ms) throw new Error(`timed out: ${what}`); await Bun.sleep(10) }
}

test("a sync token hears only the live tail and progress events; a read-only token keeps hearing activity; a bot hears no broadcast", async () => {
  const dir = tempDir("hub")
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine, listen: "127.0.0.1:0", sync: { leaseMs: 60_000 } })
  const folder = path.join(tempDir("folder"), "app")
  mkdirSync(folder, { recursive: true })
  const heard = new Map<string, string[]>()
  const attach = async (name: string, remote?: { token: string }) => {
    const list: string[] = []
    heard.set(name, list)
    const client = remote
      ? createClient({ name, remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token: remote.token }, reconnect: false, onGlobal: (body) => { list.push(body.type) } })
      : createClient({ socketPath: daemon.socketPath, name, reconnect: false, onGlobal: (body) => { list.push(body.type) } })
    await client.connect()
    cleanups.push(() => client.close())
    return client
  }
  const tokens = remoteTokens(dir)
  const local = await attach("local")
  await attach("sync", tokens.create({ name: "d1", sync: true }))
  await attach("run", tokens.create({ name: "d2", sync: true, run: true }))
  await attach("read", tokens.create({ name: "d3", readOnly: true }))
  await attach("bot", tokens.create({ name: "d4", botRoot: folder }))
  cleanups.push(() => daemon.stop())
  const made = (await local.send({ type: "session.create", directory: folder } as never)) as unknown as { result: { sessionId: string } }
  await local.send({ type: "user.submit", sessionId: made.result.sessionId, text: "hello", attachments: [] } as never)
  await local.send({ type: "settings.set", patch: { theme: "dark" } } as never)
  await until(() => (heard.get("local") ?? []).includes("session.activity"), "the local terminal hears activity")
  await until(() => (heard.get("read") ?? []).includes("session.activity"), "a read-only token still hears activity")
  await Bun.sleep(300)
  for (const name of ["sync", "run", "bot"]) expect(heard.get(name), name).toEqual([])
  expect(heard.get("read")).not.toContain("settings.changed")
})
