import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import { createIdFactory, type SessionId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { setSyncTrace } from "../src/sync/device"

/**
 * The device is told by its hub when there is news (a pushed `sync.feed`), so an idle device asks nothing and does no scan; what changes
 * here (a rename, a finished turn) is what the next round looks at. Two daemons in this process on temp data dirs; the device's data
 * holds a large fixture (many sessions, memories and saved workflow runs) that no round may walk or parse again.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  setSyncTrace(undefined)
  for (const fn of cleanups.splice(0).reverse()) await fn()
})
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-feed-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await Bun.sleep(20)
  }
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

/** A TCP relay in front of the hub; `olderHub` hides the `feed` field of a tail like a hub built before it. */
function relay(target: number) {
  let older = false
  const open = new Set<{ end(): void }>()
  const server = Bun.listen<{ up?: { write(data: Uint8Array): number; end(): void }; early: Uint8Array[] }>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      async open(socket) {
        socket.data = { early: [] }
        open.add(socket)
        const up = await Bun.connect({ hostname: "127.0.0.1", port: target, socket: { data(_up, data) { socket.write(new Uint8Array(data)) }, close() { socket.end() }, error() {} } })
        open.add(up)
        socket.data.up = up
        for (const chunk of socket.data.early.splice(0)) up.write(chunk)
      },
      data(socket, data) {
        const bytes = older ? Buffer.from(Buffer.from(data).toString("utf8").replaceAll('"feed":', '"feedx":')) : new Uint8Array(data)
        if (socket.data.up) socket.data.up.write(bytes)
        else socket.data.early.push(bytes)
      },
      close(socket) { open.delete(socket); socket.data.up?.end() },
      error() {},
    },
  })
  cleanups.push(() => server.stop(true))
  return { port: server.port, olderHub() { older = true; for (const socket of [...open]) socket.end(); open.clear() } }
}

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 20_000 })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client }
}
type Node = Awaited<ReturnType<typeof boot>>
const status = async (device: Node) => {
  const reply = await device.client.send({ type: "sync.control", input: { action: "status" } } as never)
  if (!reply.ok) throw new Error(JSON.stringify(reply))
  return reply.result as { connected: boolean; feed?: boolean; live?: string; sessions: Array<{ sessionId: string; title: string; role: string }> }
}
const createChat = async (node: Node, directory: string, text: string) => {
  const created = await node.client.send({ type: "session.create", directory } as never) as unknown as { result: { sessionId: SessionId } }
  const sessionId = created.result.sessionId
  await node.client.send({ type: "user.submit", sessionId, text, attachments: [] } as never)
  return sessionId
}
const turnsDone = (node: Node, sessionId: SessionId) => {
  let count = 0
  for (let page = node.daemon.store.readExactAfter(sessionId, 0, 1000), after = 0; page.length; after = page.at(-1)!.seq, page = node.daemon.store.readExactAfter(sessionId, after, 1000)) count += page.filter((event) => event.type === "turn.completed").length
  return count
}

/** A device whose data already holds a large fixture, and a hub it syncs with. `tickMs` is the device's polling pace (a hub with the feed makes it a slow check). */
async function pair(input: { tickMs: number; fixture?: boolean; throughRelay?: boolean }) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hubDir = tempDir("hub")
  const hub = await boot(hubDir, { listen: "127.0.0.1:0", sync: { leaseMs: 60_000 } })
  const link = relay(hub.daemon.remotePort!)
  const deviceDir = tempDir("device")
  if (input.fixture) {
    // Before the device starts: memories through the store, and large saved workflow runs straight into the table (nothing may parse them).
    const store = openStore({ dir: deviceDir })
    const ids = createIdFactory()
    for (let index = 0; index < 400; index++) store.memories.add({ memoryId: ids("memory"), scope: "user", text: `fixture memory ${index} ${"word ".repeat(40)}`, category: "commands", status: "saved", source: "user" })
    store.close()
    const raw = new Database(path.join(deviceDir, "mendd.db"))
    const insert = raw.query("INSERT INTO workflows(id, directory, state, payload, updated_at) VALUES (?, ?, ?, ?, ?)")
    for (let index = 0; index < 150; index++) insert.run(`workflow_fixture${index}`, `/fixture/${index % 10}`, index % 25 === 0 ? "running" : "completed", JSON.stringify({ padding: "x".repeat(20_000), index }), index)
    raw.close()
  }
  const token = remoteTokens(hubDir).create({ name: "laptop", sync: true, run: true }).token
  mkdirSync(path.join(deviceDir, "remote"), { recursive: true })
  writeFileSync(path.join(deviceDir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${input.throughRelay ? link.port : hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(deviceDir, "remote", "hub.sync-token"), pathMap: [{ from: path.join(deviceDir, "app"), to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(deviceDir, { sync: { tickMs: input.tickMs, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  return { hub, device, link, hubFolder }
}

test("an idle device asks the hub nothing: the hub's feed brings news, a slow check does the rest", async () => {
  const { hub, device, hubFolder } = await pair({ tickMs: 600_000 })
  const requests: string[] = []
  setSyncTrace((label) => { if (label.startsWith("req:")) requests.push(label); return () => {} })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  await until(async () => (await status(device)).feed === true, "the hub's feed reached the device")
  requests.length = 0
  await Bun.sleep(2_500)
  // Nothing changed anywhere: no question to the hub, not even `changes` or `memories`.
  expect(requests).toEqual([])
  // News on the hub reaches the device with no round of its own asking.
  const seed = await createChat(hub, hubFolder, "first")
  await until(() => turnsDone(hub, seed) === 1, "the hub's turn")
  await until(async () => (await status(device)).sessions.some((row) => row.sessionId === seed), "the hub's chat was copied by the feed", 6_000)
  await until(() => turnsDone(device, seed) === 1, "its turn was copied")
}, 40_000)

test("a rename of a hub chat's copy goes to the hub by itself, without waiting for a round", async () => {
  const { hub, device, hubFolder } = await pair({ tickMs: 600_000 })
  const seed = await createChat(hub, hubFolder, "first")
  await until(() => turnsDone(hub, seed) === 1, "the hub's turn")
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  await until(async () => (await status(device)).sessions.some((row) => row.sessionId === seed), "the copy exists")
  expect(await device.client.send({ type: "session.rename", sessionId: seed, title: "renamed here" } as never)).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.sessionInfo(seed)?.title === "renamed here", "the hub has the new title", 6_000)
}, 40_000)

test("a hub that does not know the feed is polled as before: its news still arrives", async () => {
  const { hub, device, link, hubFolder } = await pair({ tickMs: 300, throughRelay: true })
  link.olderHub()
  await until(async () => (await status(device)).connected, "the device reached the hub again")
  const seed = await createChat(hub, hubFolder, "first")
  await until(() => turnsDone(hub, seed) === 1, "the hub's turn")
  await until(async () => (await status(device)).sessions.some((row) => row.sessionId === seed), "polling copied the chat", 10_000)
  expect(await status(device)).not.toHaveProperty("feed")
}, 40_000)

test("with a large fixture no step of a sync round holds the loop for long, and an idle round parses no large row", async () => {
  const { hub, device, hubFolder } = await pair({ tickMs: 600_000, fixture: true })
  // Chats on this machine too (listed to the hub by the roster).
  for (let index = 0; index < 40; index++) await createChat(device, path.join(device.dir, "app"), `local ${index}`)
  const seed = await createChat(hub, hubFolder, "first")
  await until(() => turnsDone(hub, seed) === 1, "the hub's turn")
  const sync = () => device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  // The first rounds pull memories, list the roster and copy the chat: they may be slow to finish but never hold the loop.
  expect(await sync()).toMatchObject({ ok: true })
  await until(async () => (await status(device)).feed === true, "the feed")

  let lag = 0
  let last = performance.now()
  const monitor = setInterval(() => { const at = performance.now(); lag = Math.max(lag, at - last - 10); last = at }, 10)
  cleanups.push(() => clearInterval(monitor))
  const parsed: number[] = []
  const parse = JSON.parse
  // Only a saved run of the fixture counts (its padding marks it): other daemons of the same test process parse their own things.
  JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => { if (typeof text === "string" && text.includes('"padding"')) parsed.push(text.length); return parse(text, reviver) }) as typeof JSON.parse
  cleanups.push(() => { JSON.parse = parse })
  const slowest: number[] = []
  const steps: string[] = []
  setSyncTrace((label) => {
    const start = performance.now()
    return () => { if (!label.startsWith("req:")) { steps.push(`${label} ${Math.round(performance.now() - start)}`); slowest.push(performance.now() - start) } }
  })
  const lags: number[] = []
  for (let round = 0; round < 5; round++) {
    lag = 0
    parsed.length = 0
    last = performance.now()
    expect(await sync()).toMatchObject({ ok: true })
    lags.push(lag)
    // A round with nothing new reads no saved workflow run (20 KB each).
    expect(parsed).toEqual([])
  }
  JSON.parse = parse
  // The loop is held for 50 ms at most by any round (the middle of five, so a busy machine's one hiccup does not count).
  expect([...lags].sort((a, b) => a - b)[2]!).toBeLessThan(50)
  expect(steps.length).toBeGreaterThan(0)
}, 120_000)
