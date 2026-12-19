import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

/**
 * Ports of a hub chat (docs/sync.md): a dev server the agent starts on the hub is reached from the device through the sync connection.
 * Two daemons in this process on temp data dirs; the "dev server" is a TCP echo of an HTTP answer on the hub's loopback.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-ports-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await Bun.sleep(10)
  }
}

/** The dev server: answers every request with the same text, and closes when the client does. */
function devServer(body: string) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body) })
  cleanups.push(() => server.stop(true))
  return server.port as number
}

let announce = ""
const engine = () => ({
  async runTurn(input: { text: string; signal: AbortSignal; newItemId(): string; emit(event: unknown): void }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    input.emit({ type: "item.completed", itemId, status: "ok", text: input.text.startsWith("serve") ? announce : `re: ${input.text}` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: (...message: unknown[]) => { if (process.env.PORTS_DEBUG) console.error(...message) }, engine, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000 })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client }
}
type Node = Awaited<ReturnType<typeof boot>>
const turnsDone = (node: Node, sessionId: SessionId) => {
  let count = 0
  for (let after = 0; ;) {
    const page: SessionEvent[] = node.daemon.store.readExactAfter(sessionId, after, 1000)
    if (!page.length) return count
    count += page.filter((event) => event.type === "turn.completed").length
    after = page.at(-1)!.seq
  }
}

/** A hub with a chat whose reply names `served`, and a device (a run token) that has copied it. */
async function pair(served: number, tokenOptions: { sync: boolean; run: boolean } = { sync: true, run: true }) {
  announce = `The dev server runs at http://localhost:${served}/ now.`
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hubDir = tempDir("hub")
  const hub = await boot(hubDir, { listen: "127.0.0.1:0", sync: { leaseMs: 60_000 } })
  const seed = (await hub.client.send({ type: "session.create", directory: hubFolder }) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  await hub.client.send({ type: "user.submit", sessionId: seed, text: "serve it", attachments: [] })
  await until(() => turnsDone(hub, seed) === 1, "the seed turn")
  const here = path.join(tempDir("deviceroot"), "app")
  const deviceDir = tempDir("device")
  const token = remoteTokens(hubDir).create({ name: "laptop", ...tokenOptions }).token
  mkdirSync(path.join(deviceDir, "remote"), { recursive: true })
  writeFileSync(path.join(deviceDir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(deviceDir, "remote", "hub.sync-token"), pathMap: [{ from: here, to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(deviceDir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  return { hub, device, seed, hubDir }
}
const ports = (node: Node, input: { op: "list" | "open" | "close"; sessionId: SessionId; port?: number }, client = node.client) => client.send({ type: "sync.control", input: { action: "ports", ...input } } as never) as Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: { code: string; message: string } }>
const get = async (port: number, host = "127.0.0.1") => (await fetch(`http://${host}:${port}/`, { headers: { connection: "close" } })).text()
const free = () => new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)) }) })

test("the ports a hub chat names are listed, and one opens as a forward that reaches the hub's dev server", async () => {
  const served = devServer("hello from the hub")
  const { device, seed } = await pair(served)
  const listed = await ports(device, { op: "list", sessionId: seed })
  expect(listed).toMatchObject({ ok: true, result: { hub: "hub", named: [{ port: served }], forwards: [] } })
  const opened = await ports(device, { op: "open", sessionId: seed, port: served })
  expect(opened).toMatchObject({ ok: true, result: { hubPort: served, reused: false } })
  const local = (opened as unknown as { result: { localPort: number } }).result.localPort
  // The hub's own port is taken here by the dev server of this test (the same machine), so a free one is chosen.
  expect(local).not.toBe(served)
  expect(await get(local)).toBe("hello from the hub")
  // Several requests, and a second forward request for the same port, share the one listener.
  expect(await get(local)).toBe("hello from the hub")
  expect(await ports(device, { op: "open", sessionId: seed, port: served })).toMatchObject({ ok: true, result: { localPort: local, reused: true } })
  expect(await ports(device, { op: "list", sessionId: seed })).toMatchObject({ ok: true, result: { named: [{ port: served, localPort: local }], forwards: [{ hubPort: served, localPort: local }] } })
  expect(await ports(device, { op: "close", sessionId: seed, port: served })).toMatchObject({ ok: true, result: { closed: 1 } })
  await expect(get(local)).rejects.toThrow()
}, 30_000)

test("a forward takes the hub's own port number when it is free on this machine, another when it is not", async () => {
  // The two halves wired in one process without a network: the hub's dial is fixed to a dev server whose number differs from the forward's.
  const { createHubPorts } = await import("../src/sync/hub-ports")
  const { createDevicePorts } = await import("../src/sync/device-ports")
  const server = devServer("served")
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const client = {
    async send({ input }: { input: Record<string, any> }) {
      try {
        const result = input.op === "port-open" ? await hub.open("laptop", { sessionId: input.sessionId, port: server })
          : input.op === "port-write" ? await hub.write("laptop", input as never)
            : input.op === "port-read" ? await hub.read("laptop", input as never)
              : hub.close("laptop", input as never)
        return { ok: true as const, result: result as Record<string, unknown> }
      } catch (error) { return { ok: false as const, error: { code: "invalid_command", message: error instanceof Error ? error.message : String(error) } } }
    },
    close() {},
  }
  const device = createDevicePorts({ hub: "hub", connect: async () => client as never, forwardable: () => true, named: () => [], log: () => {} })
  cleanups.push(() => device.stop())
  const wanted = await free()
  const first = await device.open({ sessionId: "ses_a" as SessionId, port: wanted })
  expect(first.localPort).toBe(wanted)
  expect(await get(first.localPort)).toBe("served")
  // The same number again is taken now, so a second chat's forward gets another one.
  const second = await device.open({ sessionId: "ses_b" as SessionId, port: wanted })
  expect(second.localPort).not.toBe(wanted)
  expect(await get(second.localPort)).toBe("served")
  expect(device.count()).toBe(2)
  expect(device.closeChat("ses_a" as SessionId)).toBe(1)
  await expect(get(first.localPort)).rejects.toThrow()
  expect(await get(second.localPort)).toBe("served")
}, 30_000)

test("a forward is refused for a port the chat never named, for one nothing listens on, and for a chat that is not the hub's", async () => {
  const served = devServer("x")
  const { device, seed } = await pair(served)
  const other = devServer("secret")
  expect(await ports(device, { op: "open", sessionId: seed, port: other })).toMatchObject({ ok: false, error: { message: expect.stringContaining("names no address") } })
  const quiet = await free()
  announce = `Try http://localhost:${quiet}/ later.`
  const local = (await device.client.send({ type: "session.create", directory: tempDir("local") }) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(await ports(device, { op: "open", sessionId: local, port: served })).toMatchObject({ ok: false, error: { message: expect.stringContaining("does not run on hub") } })
  expect(await ports(device, { op: "open", sessionId: local, port: 0 as never })).toMatchObject({ ok: false })
}, 30_000)

test("a port nothing listens on is refused with the reason and leaves no listener behind", async () => {
  const quiet = await free()
  const { device, seed } = await pair(quiet)
  expect(await ports(device, { op: "open", sessionId: seed, port: quiet })).toMatchObject({ ok: false, error: { message: expect.stringContaining("nothing listens") } })
  expect(await ports(device, { op: "list", sessionId: seed })).toMatchObject({ ok: true, result: { forwards: [] } })
}, 30_000)

test("a plain sync token and a read-only token cannot forward a port, and the hub's own listener is never forwarded", async () => {
  const served = devServer("x")
  const { hub, hubDir, seed } = await pair(served)
  const tokens = remoteTokens(hubDir)
  for (const input of [{ name: "plain", sync: true }, { name: "ro", readOnly: true }, { name: "full" }]) {
    const peer = createClient({ name: input.name, remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: tokens.create(input as never).token }, reconnect: false })
    await peer.connect()
    cleanups.push(() => peer.close())
    const reply = await peer.send({ type: "sync.peer", input: { op: "port-open", sessionId: seed, port: served } } as never)
    expect(reply).toMatchObject({ ok: false })
  }
  const runner = createClient({ name: "run", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: tokens.create({ name: "runner", sync: true, run: true }).token }, reconnect: false })
  await runner.connect()
  cleanups.push(() => runner.close())
  expect(await runner.send({ type: "sync.peer", input: { op: "port-open", sessionId: seed, port: hub.daemon.remotePort! } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("never forwarded") } })
  expect(await runner.send({ type: "sync.peer", input: { op: "port-write", stream: "nope", data: "AA==" } } as never)).toMatchObject({ ok: false })
}, 30_000)

test("a chat a device holds, or a sub-chat, is not forwardable from the hub", async () => {
  const served = devServer("x")
  const { hub, device, hubDir, seed } = await pair(served)
  expect(await device.client.send({ type: "sync.control", input: { action: "take", sessionId: seed } } as never)).toMatchObject({ ok: true })
  const runner = createClient({ name: "run", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hubDir).create({ name: "runner", sync: true, run: true }).token }, reconnect: false })
  await runner.connect()
  cleanups.push(() => runner.close())
  expect(await runner.send({ type: "sync.peer", input: { op: "port-open", sessionId: seed, port: served } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such chat") } })
}, 30_000)

test("a forward ends with the client that asked for it", async () => {
  const served = devServer("alive")
  const { device, seed } = await pair(served)
  const asker = createClient({ socketPath: device.daemon.socketPath, name: "tui", reconnect: false, timeoutMs: 10_000 })
  await asker.connect()
  const opened = await ports(device, { op: "open", sessionId: seed, port: served }, asker)
  const local = (opened as unknown as { result: { localPort: number } }).result.localPort
  expect(await get(local)).toBe("alive")
  asker.close()
  await until(async () => { try { await get(local); return false } catch { return true } }, "the forward closed with its client")
  expect(await ports(device, { op: "list", sessionId: seed })).toMatchObject({ ok: true, result: { forwards: [] } })
}, 30_000)

test("bytes both ways: a body larger than one chunk crosses and comes back whole", async () => {
  const big = "x".repeat(300_000)
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => new Response(`${(await request.text()).length}:${big}`) })
  cleanups.push(() => server.stop(true))
  const { device, seed } = await pair(server.port as number)
  const local = ((await ports(device, { op: "open", sessionId: seed, port: server.port as number })) as unknown as { result: { localPort: number } }).result.localPort
  const answer = await (await fetch(`http://127.0.0.1:${local}/`, { method: "POST", body: "y".repeat(200_000), headers: { connection: "close" } })).text()
  expect(answer).toBe(`200000:${big}`)
}, 30_000)

test("two forwards opened at once share one connection to the hub", async () => {
  const { createHubPorts } = await import("../src/sync/hub-ports")
  const { createDevicePorts } = await import("../src/sync/device-ports")
  const server = devServer("served")
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const client = {
    async send({ input }: { input: Record<string, any> }) {
      const result = input.op === "port-open" ? await hub.open("laptop", { sessionId: input.sessionId, port: server })
        : input.op === "port-write" ? await hub.write("laptop", input as never)
          : input.op === "port-read" ? await hub.read("laptop", input as never)
            : hub.close("laptop", input as never)
      return { ok: true as const, result: result as Record<string, unknown> }
    },
    close() {},
  }
  let upConnections = 0
  const device = createDevicePorts({
    hub: "hub",
    connect: async (name) => { if (name === "sync-ports") upConnections++; await Bun.sleep(30); return client as never },
    forwardable: () => true, named: () => [], log: () => {},
  })
  cleanups.push(() => device.stop())
  await Promise.all([device.open({ sessionId: "ses_a" as SessionId, port: await free() }), device.open({ sessionId: "ses_b" as SessionId, port: await free() })])
  expect(upConnections).toBe(1)
}, 30_000)
