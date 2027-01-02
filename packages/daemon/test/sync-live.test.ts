import { afterEach, expect, setSystemTime, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { canonical } from "../src/sync/ingest"
import { HUB_KINDS, hubSamples } from "./hub-command-samples"

/**
 * A chat running on the hub for a device (docs/sync.md, "Running on the hub"): its events reach the device as the hub stores them,
 * the device acts on its queue, and what it does while the hub is away waits and goes out when the link is back. Two daemons in this
 * process on temp data dirs; a TCP relay between them can be cut, paused or made to look like an older hub.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-live-${label}-`)))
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

const STREAM_DELTAS = 30
const STREAM_GAP_MS = 30
/** "stream": many deltas at a steady pace; "wait": runs until cancelled; anything else echoes. */
const engine = () => ({
  async runTurn(input: { text: string; signal: AbortSignal; newItemId(): string; emit(event: unknown): void }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    if (input.text.startsWith("stream")) {
      for (let i = 0; i < STREAM_DELTAS; i++) { input.emit({ type: "item.delta", itemId, text: `w${i} ` }); await Bun.sleep(STREAM_GAP_MS) }
    } else if (input.text.startsWith("wait")) {
      await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve(), { once: true }))
    }
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text}` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

type Relay = { port: number; delay(ms: number): void; cut(): void; pause(): void; resume(): void; blackhole(): void; olderHub(): void; prePushHub(): void; upBytes(): number; swallowDown(on: boolean): void; swallowUp(text: string | undefined): void; swallowed(): number }
/**
 * A TCP relay in front of the hub: `cut` drops every connection, `pause` also refuses new ones, `olderHub` hides the `tail` op like a
 * build that lacks it, `prePushHub` refuses a pushed tail like a build that knows only long polls (both start from new connections).
 */
function relay(target: number): Relay {
  let paused = false
  /** Connections are taken and nothing ever comes back, like a network that drops every packet. */
  let dropping = false
  let older = false
  let prePush = false
  /** Every answer of the hub reaches the device this much later, in the same order. */
  let lag = 0
  /** Hub answers are swallowed (the hub got the command, the device never learns it), or the device's chunks naming `text` never reach the hub. */
  let swallowingDown = false
  let swallowingUp: string | undefined
  let swallowedChunks = 0
  /** Bytes the device sent toward the hub. */
  let sentUp = 0
  const open = new Set<{ end(): void }>()
  type Writable = { write(data: Uint8Array): number; end(): void }
  type Side = { up?: Writable; early: Uint8Array[] }
  // A socket that is full takes part of a write: the rest waits here until it drains, so a burst of large frames arrives whole.
  const backlog = new WeakMap<object, Uint8Array[]>()
  const flush = (to: Writable) => {
    const queue = backlog.get(to)
    while (queue?.length) {
      const head = queue[0]!
      const taken = to.write(head)
      if (taken < head.length) { queue[0] = head.subarray(Math.max(taken, 0)); return }
      queue.shift()
    }
  }
  const send = (to: Writable, data: Uint8Array) => {
    const queue = backlog.get(to) ?? []
    backlog.set(to, queue)
    queue.push(data)
    flush(to)
  }
  const server = Bun.listen<Side>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      async open(socket) {
        socket.data = { early: [] }
        if (paused) { socket.end(); return }
        open.add(socket)
        if (dropping) return
        const up = await Bun.connect({ hostname: "127.0.0.1", port: target, socket: { data(_up, data) { if (swallowingDown) { swallowedChunks++; return } const bytes = new Uint8Array(data); if (lag) setTimeout(() => send(socket, bytes), lag); else send(socket, bytes) }, drain(up) { flush(up) }, close() { socket.end() }, error() {} } })
        open.add(up)
        socket.data.up = up
        for (const chunk of socket.data.early.splice(0)) send(up, chunk)
      },
      drain(socket) { flush(socket) },
      data(socket, data) {
        sentUp += data.byteLength
        if (swallowingUp && Buffer.from(data).includes(swallowingUp)) { swallowedChunks++; return }
        const bytes = older || prePush ? Buffer.from(Buffer.from(data).toString("utf8").replaceAll(older ? '"op":"tail"' : '"push":true', older ? '"op":"tailx"' : '"pushx":true')) : new Uint8Array(data)
        if (socket.data.up) send(socket.data.up, bytes)
        else socket.data.early.push(bytes)
      },
      close(socket) { open.delete(socket); socket.data.up?.end() },
      error() {},
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    port: server.port,
    delay: (ms) => { lag = ms },
    cut: () => { for (const socket of [...open]) socket.end(); open.clear() },
    pause() { paused = true; this.cut() },
    resume() { paused = false; if (dropping) { dropping = false; this.cut() } },
    blackhole() { dropping = true; this.cut() },
    olderHub() { older = true; this.cut() },
    prePushHub() { prePush = true; this.cut() },
    upBytes: () => sentUp,
    swallowDown: (on) => { swallowingDown = on },
    swallowUp: (text) => { swallowingUp = text },
    swallowed: () => swallowedChunks,
  }
}

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine, ...extra })
  const seen: SessionEvent[] = []
  const stamps = new Map<number, number>()
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000, onEvent: (event) => { seen.push(event); if (event.type === "item.delta") stamps.set(event.seq, performance.now()) } })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client, seen, stamps }
}
type Node = Awaited<ReturnType<typeof boot>>

const events = (node: Node, sessionId: SessionId): SessionEvent[] => {
  const out: SessionEvent[] = []
  for (;;) {
    const page = node.daemon.store.readExactAfter(sessionId, out.at(-1)?.seq ?? 0, 1000)
    if (!page.length) return out
    out.push(...page)
  }
}
const turnsDone = (node: Node, sessionId: SessionId) => events(node, sessionId).filter((event) => event.type === "turn.completed" || event.type === "turn.cancelled").length
/** The same events with the project folder left out: the device knows the hub's folder under its own path. */
const bare = (list: SessionEvent[]) => list.map((event) => canonical(event.type === "session.created" ? { ...event, directory: "" } : event))

/** A hub with a project only it has, a device with a run token that reaches it through the relay, and a chat both know. */
async function pair(deviceSync: { awayMs?: number } = {}, hubSync: { codeRoots?: string[]; diskFree?: (folder: string) => { freeBytes: number; totalBytes: number } | undefined } = {}) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hubDir = tempDir("hub")
  const hub = await boot(hubDir, { listen: "127.0.0.1:0", sync: { leaseMs: 60_000, ...hubSync } })
  const link = relay(hub.daemon.remotePort!)
  const seed = (await hub.client.send({ type: "session.create", directory: hubFolder }) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  await hub.client.send({ type: "user.submit", sessionId: seed, text: "first", attachments: [] })
  await until(() => turnsDone(hub, seed) === 1, "the seed turn")
  const here = path.join(tempDir("deviceroot"), "app")
  const deviceDir = tempDir("device")
  const token = remoteTokens(hubDir).create({ name: "laptop", sync: true, run: true }).token
  mkdirSync(path.join(deviceDir, "remote"), { recursive: true })
  writeFileSync(path.join(deviceDir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${link.port}` } } }), { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(deviceDir, "remote", "hub.sync-token"), pathMap: [{ from: here, to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(deviceDir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000, ...deviceSync } })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(seed, events(device, seed).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  return { hub, device, link, seed }
}
const submit = (node: Node, sessionId: SessionId, text: string) => node.client.send({ type: "user.submit", sessionId, text, attachments: [] })
const deviceStatus = async (device: Node) => {
  const reply = await device.client.send({ type: "sync.control", input: { action: "status" } } as never)
  if (!reply.ok) throw new Error(JSON.stringify(reply))
  return reply.result as { held?: number; live?: string; connected: boolean; away?: boolean; since?: number; health?: string }
}
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!

async function streamed(hub: Node, device: Node, seed: SessionId) {
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await submit(device, seed, "stream")).toMatchObject({ ok: true })
  await until(() => turnsDone(device, seed) === 2 && turnsDone(hub, seed) === 2, "the streamed turn reached the device")
}

test("a chat running on the hub streams to the device as the hub stores it, in order and without a gap", async () => {
  const { hub, device, seed } = await pair()
  await streamed(hub, device, seed)
  // The store has the turn a moment before the screen's subscriber has its last word.
  await until(() => device.stamps.size === STREAM_DELTAS, "every word reached the device's subscriber")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  const seqs = [...device.stamps.keys()]
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
  expect(device.stamps.size).toBe(STREAM_DELTAS)
  // The hub writes a word every 30 ms; the device has each within a polling tick of it (300 ms), mostly far less.
  const delays = seqs.map((seq) => device.stamps.get(seq)! - (hub.stamps.get(seq) ?? NaN))
  expect(delays.every(Number.isFinite)).toBe(true)
  expect(percentile(delays, 0.5)).toBeLessThan(100)
  expect(Math.max(...delays)).toBeLessThan(300)
}, 30_000)

test("a hub chat nobody holds open is still followed by push: a turn the hub starts there shows as running on the device at once, and its end too", async () => {
  const { hub, device, seed } = await pair()
  await until(async () => (await deviceStatus(device)).live === "pushed", "the open chat is followed by push")
  await device.client.send({ type: "client.unsubscribe", sessionId: seed })
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  // One wait stays on the hub for its recent chats; the device's round is ten minutes away.
  expect((await deviceStatus(device)).live).toBe("pushed")
  const before = performance.now()
  expect(await submit(hub, seed, "wait here")).toMatchObject({ ok: true })
  await until(() => device.daemon.store.lastTurnStatus(seed) === "running", "the hub's turn shows as running on the device")
  expect(performance.now() - before).toBeLessThan(1_000)
  const started = events(hub, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>
  expect(await hub.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })).toMatchObject({ ok: true })
  await until(() => device.daemon.store.lastTurnStatus(seed) !== "running", "the end reached the device")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
}, 30_000)

test("a chat opened on the device while the hub runs a turn is already copied, not waiting for the next polling round", async () => {
  const { hub, device, seed } = await pair()
  await device.client.send({ type: "client.unsubscribe", sessionId: seed })
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  // Someone else starts a turn on the hub; the device's round is ten minutes away, and no terminal holds the chat.
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await submit(hub, seed, "stream")).toMatchObject({ ok: true })
  await until(() => events(hub, seed).filter((event) => event.type === "item.delta").length >= 6, "the hub streams")
  await until(() => events(device, seed).filter((event) => event.type === "item.delta").length >= 3, "the running turn is copied while no terminal holds it")
  const before = performance.now()
  expect(await device.client.subscribe(seed, events(device, seed).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  await until(() => device.stamps.size >= 6, "the open chat caught up")
  expect(performance.now() - before).toBeLessThan(1_000)
  // And it goes on by push while it stays open.
  await until(() => turnsDone(device, seed) === 2 && turnsDone(hub, seed) === 2, "the turn reached the open chat")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
}, 30_000)

test("a hub without the tail op is followed by polling and the chat still arrives whole", async () => {
  const { hub, device, link, seed } = await pair()
  link.olderHub()
  await streamed(hub, device, seed)
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  expect(await deviceStatus(device)).not.toHaveProperty("live")
}, 30_000)

test("a hub that knows only long polls (no pushed tail) is followed by them: the stream arrives whole and in order", async () => {
  const { hub, device, link, seed } = await pair()
  link.prePushHub()
  await streamed(hub, device, seed)
  await until(() => device.stamps.size >= STREAM_DELTAS, "every word reached the device's subscriber")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  expect((await deviceStatus(device)).live).toBe("pushed")
}, 30_000)

test("without the tail op, a round copies a turn running on the hub as far as it got, and the next round takes only what is new", async () => {
  const { hub, device, link, seed } = await pair()
  link.olderHub()
  await device.client.send({ type: "client.unsubscribe", sessionId: seed })
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await submit(hub, seed, "wait here")).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running", "the turn runs on the hub")
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  expect(device.daemon.store.lastTurnStatus(seed)).toBe("running")
  const copied = events(device, seed).length
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  expect(events(device, seed).length).toBe(copied)
  const started = events(hub, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>
  expect(await hub.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) !== "running", "the turn ended on the hub")
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
}, 30_000)

test("a cut link in the middle of a stream is picked up again: every event arrives once and in order", async () => {
  const { hub, device, link, seed } = await pair()
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await submit(device, seed, "stream")).toMatchObject({ ok: true })
  await until(() => device.stamps.size >= 8, "the stream started")
  link.cut()
  await until(() => turnsDone(device, seed) === 2 && turnsDone(hub, seed) === 2, "the turn finished after the cut")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  const seqs = events(device, seed).map((event) => event.seq)
  expect(new Set(seqs).size).toBe(seqs.length)
}, 30_000)

test("the queue of a hub chat is acted on from the device: edit, move, steer, drop and send now run on the hub", async () => {
  const { hub, device, seed } = await pair()
  expect(await submit(device, seed, "wait for it")).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running", "the turn runs on the hub")
  for (const text of ["one", "two", "three", "four"]) expect(await submit(device, seed, text)).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.queueOf(seed).length === 4, "four queued on the hub")
  const queued = () => hub.daemon.store.queueOf(seed)
  const [one, two, three, four] = queued().map((entry) => entry.queueId)

  expect(await device.client.send({ type: "queue.edit", sessionId: seed, queueId: one!, text: "uno" })).toMatchObject({ ok: true })
  expect(queued().map((entry) => entry.text)).toEqual(["uno", "two", "three", "four"])

  expect(await device.client.send({ type: "queue.reorder", sessionId: seed, queueId: four!, to: "top" })).toMatchObject({ ok: true, result: { position: 0 } })
  expect(queued().map((entry) => entry.text)[0]).toBe("four")

  expect(await device.client.send({ type: "queue.remove", sessionId: seed, queueId: two! })).toMatchObject({ ok: true })
  expect(queued().map((entry) => entry.text)).toEqual(["four", "uno", "three"])

  expect(await device.client.send({ type: "queue.steer", sessionId: seed, queueId: three! })).toMatchObject({ ok: true })

  // Send now interrupts the waiting turn and starts that message next.
  expect(await device.client.send({ type: "queue.promote", sessionId: seed, queueId: one! })).toMatchObject({ ok: true })
  await until(() => events(hub, seed).some((event) => event.type === "turn.cancelled" || event.type === "turn.interrupted"), "send now stopped the waiting turn on the hub")
  // What the device shows is what the hub has.
  await until(() => bare(events(device, seed)).length === bare(events(hub, seed)).length, "the device caught up")
}, 30_000)

test("an action taken while the hub is away waits and goes out, in order, when the link is back", async () => {
  const { hub, device, link, seed } = await pair()
  const startedBefore = events(device, seed).filter((event) => event.type === "turn.started").length
  expect(await submit(device, seed, "wait for it")).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running" && events(device, seed).filter((event) => event.type === "turn.started").length > startedBefore, "the turn runs on the hub and its start reached the device")
  const started = events(device, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>

  link.pause()
  const queuedWhileAway = await submit(device, seed, "after the gap")
  expect(queuedWhileAway).toMatchObject({ ok: true, result: { held: true } })
  const cancel = await device.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })
  expect(cancel).toMatchObject({ ok: true, result: { held: true } })
  expect((await deviceStatus(device)).held).toBe(2)
  expect(hub.daemon.store.lastTurnStatus(seed)).toBe("running")

  link.resume()
  const resumedAt = Date.now()
  await until(() => events(hub, seed).some((event) => event.type === "turn.cancelled"), "the held cancel reached the hub")
  // The device looks for the hub again within a couple of seconds, not after a long back-off.
  expect(Date.now() - resumedAt).toBeLessThan(4_000)
  await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === "after the gap"), "the held prompt reached the hub")
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
  // Sent in the order given: the prompt first, then the cancel of the turn that was running.
  const types = events(hub, seed).map((event) => event.type)
  expect(types.lastIndexOf("queue.added")).toBeLessThan(types.lastIndexOf("turn.cancelled"))
}, 30_000)

const listed = async (device: Node, seed: SessionId) => {
  const reply = await device.client.send({ type: "session.list", limit: 20 } as never) as unknown as { result: { sessions: Array<{ sessionId: string; hub?: string; hubAway?: number }> } }
  return reply.result.sessions.find((session) => session.sessionId === seed)
}

test("a hub that stays out of reach marks its chats away, keeps a cancel and refuses a stop at once, and clears it all when the link is back", async () => {
  const { hub, device, link, seed } = await pair({ awayMs: 150 })
  const startedBefore = events(device, seed).filter((event) => event.type === "turn.started").length
  expect(await submit(device, seed, "wait for it")).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running" && events(device, seed).filter((event) => event.type === "turn.started").length > startedBefore, "the turn runs on the hub and its start reached the device")
  const started = events(device, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>
  expect(await listed(device, seed)).toMatchObject({ hub: "hub" })
  expect((await listed(device, seed))?.hubAway).toBeUndefined()

  link.pause()
  // The first command finds the link down; it is kept and shown as held.
  expect(await device.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })).toMatchObject({ ok: true, result: { held: true } })
  await until(async () => (await deviceStatus(device)).away === true, "the hub counts as away")
  expect(await deviceStatus(device)).toMatchObject({ connected: false, away: true, held: 1 })
  expect((await listed(device, seed))?.hubAway).toBeGreaterThan(0)
  // Away is known: a second command does not wait on a connection that cannot answer.
  const asked = Date.now()
  expect(await device.client.send({ type: "session.control", sessionId: seed, action: "stop" })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("hub is not connected") } })
  expect(await submit(device, seed, "while away")).toMatchObject({ ok: true, result: { held: true } })
  expect(Date.now() - asked).toBeLessThan(1_500)

  link.resume()
  await until(() => events(hub, seed).some((event) => event.type === "turn.cancelled"), "the held cancel reached the hub")
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
  await until(async () => (await listed(device, seed))?.hubAway === undefined, "the chat is no longer marked away")
  expect((await deviceStatus(device)).away).toBeUndefined()
  // Delivered once: a later round does not send it again.
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  await Bun.sleep(400)
  expect(events(hub, seed).filter((event) => event.type === "turn.cancelled")).toHaveLength(1)
}, 40_000)

test("a hub whose disk is nearly full says so, to its own status and to the device's, and stops saying it once there is room", async () => {
  let free = 2 * 1024 * 1024
  const { hub, device } = await pair({}, { diskFree: () => ({ freeBytes: free, totalBytes: 256 * 1024 * 1024 }) })
  const hubStatus = async () => (await hub.client.send({ type: "sync.control", input: { action: "status" } } as never) as unknown as { result: { health?: string } }).result.health
  expect(await hubStatus()).toContain("full (2 MB free of 256 MB)")
  await until(async () => (await deviceStatus(device)).health?.includes("full (2 MB free of 256 MB)") === true, "the device learned the hub's disk is full")
  free = 100 * 1024 * 1024
  const flipped = Date.now() + 31_000
  setSystemTime(new Date(flipped))
  try { expect(await hubStatus()).toBeUndefined() } finally { setSystemTime() }
}, 30_000)

test("a hub that is only briefly out of reach is not marked away", async () => {
  const { device, link, seed } = await pair({ awayMs: 60_000 })
  link.pause()
  expect(await submit(device, seed, "short gap")).toMatchObject({ ok: true, result: { held: true } })
  expect((await deviceStatus(device)).away).toBeUndefined()
  expect((await listed(device, seed))?.hubAway).toBeUndefined()
}, 30_000)

test("a prompt whose answer was lost with the link is not queued twice when it is sent again", async () => {
  const { hub, device, link, seed } = await pair()
  // Finish the connection's capability handshake before dropping replies, not the handshake itself.
  expect(await submit(device, seed, "warm up")).toMatchObject({ ok: true })
  await until(() => turnsDone(hub, seed) === 2, "the first prompt completed")
  const before = turnsDone(hub, seed)
  link.swallowDown(true)
  const sending = submit(device, seed, "only once")
  await until(() => turnsDone(hub, seed) > before || events(hub, seed).some((event) => event.type === "queue.added" && event.text === "only once"), "the hub received the prompt")
  link.cut()
  link.swallowDown(false)
  await sending
  await until(() => turnsDone(hub, seed) >= before + 1, "the prompt ran")
  await Bun.sleep(1_500)
  expect(turnsDone(hub, seed)).toBe(before + 1)
}, 30_000)

test("a held command whose link ends while it is sent stays held and reaches the hub once the link is back", async () => {
  const { hub, device, link, seed } = await pair()
  const before = turnsDone(hub, seed)
  link.pause()
  expect(await submit(device, seed, "after the drop")).toMatchObject({ ok: true, result: { held: true } })
  link.swallowUp('"user.submit"')
  link.resume()
  void device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  await until(() => link.swallowed() > 0, "the device tried to send the held prompt")
  link.cut()
  link.swallowUp(undefined)
  await until(() => turnsDone(hub, seed) >= before + 1, "the held prompt reached the hub")
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
  expect(turnsDone(hub, seed)).toBe(before + 1)
}, 40_000)

const prompt = (sessionId: SessionId, text: string, clientRequestId: string) => ({ type: "user.submit" as const, sessionId, text, attachments: [], clientRequestId })

test("a prompt sent while the network to the hub drops every packet is held within seconds, asked about again without a second copy, and reaches the hub once", async () => {
  const { hub, device, link, seed } = await pair()
  const before = turnsDone(hub, seed)
  link.blackhole()
  const started = Date.now()
  // A terminal waits 15 s for an answer: the device answers long before, instead of waiting out its 30 s connection timeout.
  expect(await device.client.send(prompt(seed, "through the gap", "req-gap"))).toMatchObject({ ok: true, result: { held: true } })
  expect(Date.now() - started).toBeLessThan(5_000)
  // The terminal asks again with the same request id: still waiting, and still one message.
  expect(await device.client.send(prompt(seed, "through the gap", "req-gap"))).toMatchObject({ ok: true, result: { held: true } })
  expect((await deviceStatus(device)).held).toBe(1)

  link.resume()
  await until(() => turnsDone(hub, seed) >= before + 1, "the held prompt reached the hub", 15_000)
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
  // Asked again once it went: the hub's answer, not a hold, and nothing is sent twice.
  const after = await device.client.send(prompt(seed, "through the gap", "req-gap"))
  expect(after.ok).toBe(true)
  expect((after as { result?: { held?: boolean } }).result?.held).toBeUndefined()
  await Bun.sleep(500)
  expect(turnsDone(hub, seed)).toBe(before + 1)
  expect(events(hub, seed).filter((event) => event.type === "queue.added" && event.text === "through the gap")).toHaveLength(1)
}, 40_000)

test("a held prompt the hub refuses, or one that waited too long, is answered with the reason to whoever asks about it again", async () => {
  const { hub, device, link, seed } = await pair()
  link.pause()
  expect(await device.client.send(prompt(seed, "too old", "req-old"))).toMatchObject({ ok: true, result: { held: true } })
  setSystemTime(new Date(Date.now() + 11 * 60_000))
  try {
    expect(await device.client.send(prompt(seed, "too old", "req-old"))).toMatchObject({ ok: false, error: { message: expect.stringContaining("was not sent") } })
  } finally { setSystemTime() }
  expect((await deviceStatus(device)).held).toBeUndefined()
  link.resume()
  await Bun.sleep(1_000)
  expect(events(hub, seed).some((event) => event.type === "queue.added" && event.text === "too old")).toBe(false)
}, 30_000)

test("the model of a hub chat is the hub's also while the hub is away: its last report, else the model its last call ran on", async () => {
  const { hub, device, link, seed } = await pair()
  hub.daemon.store.setSessionModel(seed, { model: "hub-model", effort: "medium" })
  expect(await device.client.send({ type: "models.list", sessionId: seed })).toMatchObject({ ok: true, result: { session: { model: "hub-model", effort: "medium" } } })
  link.blackhole()
  const started = Date.now()
  expect(await device.client.send({ type: "models.list", sessionId: seed })).toMatchObject({ ok: true, result: { session: { model: "hub-model", effort: "medium" } } })
  expect(Date.now() - started).toBeLessThan(5_000)
  // A prompt sent from here does not change the hub chat's model.
  expect(await device.client.send(prompt(seed, "keep the model", "req-model"))).toMatchObject({ ok: true })
  link.resume()
  await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === "keep the model") || turnsDone(hub, seed) > 1, "the prompt reached the hub", 15_000)
  expect(hub.daemon.store.sessionModel(seed)).toMatchObject({ model: "hub-model", effort: "medium" })
  expect(device.daemon.store.sessionModel(seed)).toBeUndefined()
}, 40_000)

test("a hub chat never asked while the hub was reachable shows the model its last call ran on, not this machine's default", async () => {
  const { hub, device, link, seed } = await pair()
  hub.daemon.store.sessionSink.append({ type: "usage.recorded", sessionId: seed, turnId: "trn_01M0000000000000" as never, provider: "claude", model: "claude-opus-5-5", input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } as never)
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  await until(() => events(device, seed).some((event) => event.type === "usage.recorded"), "the hub's last call reached the copy")
  link.pause()
  expect(await device.client.send({ type: "models.list", sessionId: seed })).toMatchObject({ ok: true, result: { effective: { model: "claude-opus-5-5" } } })
  expect(await device.client.send({ type: "session.get", sessionId: seed })).toMatchObject({ ok: true, result: { session: { usedModel: { model: "claude-opus-5-5", different: false } } } })
  expect(device.daemon.store.sessionModel(seed)).toBeUndefined()
}, 30_000)

test("a new chat is not held while the hub is away: it is refused saying the hub is not connected", async () => {
  const { device, link } = await pair()
  link.pause()
  const here = (await device.client.send({ type: "session.list", limit: 5 } as never) as unknown as { result: { sessions: Array<{ directory: string }> } }).result.sessions[0]!.directory
  const created = await device.client.send({ type: "session.create", directory: here, reuseEmpty: true })
  expect(created).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("hub is not connected") } })
}, 30_000)

test("an attachment staged while the prompt is written is already on the hub when the prompt goes, and a local chat stages nothing", async () => {
  const { hub, device, seed } = await pair()
  const bytes = new Uint8Array(900 * 1024)
  for (let at = 0; at < bytes.length; at++) bytes[at] = (at * 2654435761) >>> 24
  const ref = device.daemon.store.putBlob(bytes, "image/png")
  expect(hub.daemon.store.blobPath(ref.sha256) && (await Bun.file(hub.daemon.store.blobPath(ref.sha256)).exists())).toBe(false)
  expect(await device.client.send({ type: "attachment.stage", sessionId: seed, attachment: ref })).toMatchObject({ ok: true, result: { staged: true } })
  expect(Buffer.from(hub.daemon.store.readBlob(ref.sha256)).equals(Buffer.from(bytes))).toBe(true)
  const local = (await device.client.send({ type: "session.create", directory: tempDir("local") }) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(await device.client.send({ type: "attachment.stage", sessionId: local, attachment: ref })).toMatchObject({ ok: true, result: { staged: false } })
  // Sending the prompt finds it there: nothing more to copy.
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "see this", attachments: [ref] })).toMatchObject({ ok: true })
  await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === "see this"), "the prompt reached the hub")
}, 30_000)

test("a picture the hub already holds is not sent again, also after this machine's daemon restarted", async () => {
  const { hub, device, link, seed } = await pair()
  const bytes = new Uint8Array(900 * 1024)
  for (let at = 0; at < bytes.length; at++) bytes[at] = (at * 2246822519) >>> 24
  const ref = device.daemon.store.putBlob(bytes, "application/pdf")
  expect(await submit(device, seed, "first look").then(() => device.client.send({ type: "user.submit", sessionId: seed, text: "see this", attachments: [ref] }))).toMatchObject({ ok: true })
  await until(() => turnsDone(hub, seed) === 3, "both prompts ran on the hub")
  device.client.close()
  await device.daemon.stop()
  const again = await boot(device.dir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  const before = link.upBytes()
  expect(await again.client.send({ type: "user.submit", sessionId: seed, text: "and again", attachments: [ref] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub, seed) === 4, "the prompt ran on the hub")
  // A new connection, a question and the prompt: far less than one chunk of the picture.
  expect(link.upBytes() - before).toBeLessThan(64 * 1024)
}, 30_000)

test("a PNG over 2048 pixels goes to the hub as a smaller PNG and the prompt names that copy; this machine keeps the original", async () => {
  const { encodeImagePng } = await import("../../tools/src/pet-png")
  const { decodePng } = await import("../../tools/src/pet-decode")
  const { hub, device, seed } = await pair()
  const width = 3000
  const height = 1900
  const rgba = new Uint8Array(width * height * 4)
  let state = 7
  for (let at = 0; at < rgba.length; at += 4) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    rgba.set([(at / 4) % 251, ((at / 4) >> 8) & 255, (state >> 16) & 63, 255], at)
  }
  const original = encodeImagePng({ width, height, rgba })
  const ref = device.daemon.store.putBlob(original, "image/png")
  expect(await device.client.send({ type: "attachment.stage", sessionId: seed, attachment: ref })).toMatchObject({ ok: true, result: { staged: true } })
  expect(await Bun.file(hub.daemon.store.blobPath(ref.sha256)).exists()).toBe(false)
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "see this", attachments: [ref] })).toMatchObject({ ok: true })
  await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === "see this"), "the prompt reached the hub")
  const added = events(hub, seed).find((event) => event.type === "queue.added" && event.text === "see this") as unknown as { attachments: Array<{ sha256: string; bytes: number }> }
  const sent = added.attachments[0]! as { sha256: string; bytes: number; mime: string }
  expect(sent.sha256).not.toBe(ref.sha256)
  expect(sent.bytes).toBeLessThan(ref.bytes)
  expect(hub.daemon.store.readBlob(sent.sha256).length).toBe(sent.bytes)
  // Noise is photograph-like: a JPEG where macOS writes one, else a smaller PNG.
  if (sent.mime === "image/png") {
    const onHub = decodePng(hub.daemon.store.readBlob(sent.sha256))
    expect(Math.max(onHub.width, onHub.height)).toBe(2048)
  } else expect(sent.mime).toBe("image/jpeg")
  expect(device.daemon.store.readBlob(ref.sha256).length).toBe(original.length)
}, 60_000)

test("pulls that overlap fetch one attachment once: the picture arrives whole and the chat stays synced", async () => {
  const { hub, device, link, seed } = await pair()
  link.delay(120)
  const bytes = new Uint8Array(1200 * 1024)
  for (let at = 0; at < bytes.length; at++) bytes[at] = (at * 2654435761) >>> 24
  const ref = hub.daemon.store.putBlob(bytes, "application/pdf")
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await hub.client.send({ type: "user.submit", sessionId: seed, text: "with a file", attachments: [ref] })).toMatchObject({ ok: true })
  // The pushed tail, the open chat and several rounds all want the same picture at once.
  for (let round = 0; round < 8; round++) { void device.client.send({ type: "sync.control", input: { action: "now" } } as never); await Bun.sleep(60) }
  await until(() => turnsDone(device, seed) === 2 && turnsDone(hub, seed) === 2, "the prompt with the file reached the device")
  expect(device.daemon.store.readBlob(ref.sha256).length).toBe(bytes.length)
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  // Nothing was marked damaged: the next turn still arrives.
  expect(await submit(hub, seed, "after")).toMatchObject({ ok: true })
  await until(() => turnsDone(device, seed) === 3 && turnsDone(hub, seed) === 3, "the chat still follows the hub")
}, 30_000)

test("a title, pin or archive sent to the hub while the hub's output arrives does not set the stored position back: the chat keeps following", async () => {
  const { hub, device, link, seed } = await pair()
  link.delay(120)
  await hub.client.subscribe(seed, events(hub, seed).at(-1)?.seq ?? 0)
  expect(await submit(hub, seed, "stream")).toMatchObject({ ok: true })
  for (let round = 0; round < 12; round++) {
    device.daemon.store.renameSession(seed, `renamed ${round}`)
    void device.client.send({ type: "sync.control", input: { action: "now" } } as never)
    await Bun.sleep(40)
  }
  await until(() => turnsDone(device, seed) === 2 && turnsDone(hub, seed) === 2, "the streamed turn reached the device")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
  expect(await submit(hub, seed, "after")).toMatchObject({ ok: true })
  await until(() => turnsDone(device, seed) === 3 && turnsDone(hub, seed) === 3, "the chat still follows the hub")
  expect(bare(events(device, seed))).toEqual(bare(events(hub, seed)))
}, 45_000)

/** A noisy picture over 2048 pixels, which goes to a hub as a smaller copy (a JPEG where macOS writes one). */
async function bigPicture(seedValue: number) {
  const { encodeImagePng } = await import("../../tools/src/pet-png")
  const width = 3000
  const height = 1900
  const rgba = new Uint8Array(width * height * 4)
  let state = seedValue
  for (let at = 0; at < rgba.length; at += 4) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    rgba.set([(at / 4) % 251, ((at / 4) >> 8) & 255, (state >> 16) & 63, 255], at)
  }
  return encodeImagePng({ width, height, rgba })
}

test("a prompt with a large picture that waited for the hub goes out naming the smaller copy that was uploaded", async () => {
  const { hub, device, link, seed } = await pair()
  const ref = device.daemon.store.putBlob(await bigPicture(11), "image/png")
  // A turn runs on the hub, so the device looks for it again quickly when the link is back.
  expect(await submit(device, seed, "wait for it")).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running", "the turn runs on the hub")
  link.pause()
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "held with a picture", attachments: [ref] })).toMatchObject({ ok: true, result: { held: true } })
  link.resume()
  await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === "held with a picture"), "the held prompt reached the hub", 30_000)
  const added = events(hub, seed).find((event) => event.type === "queue.added" && event.text === "held with a picture") as unknown as { attachments: Array<{ sha256: string; bytes: number }> }
  const sent = added.attachments[0]!
  expect(sent.sha256).not.toBe(ref.sha256)
  expect(hub.daemon.store.readBlob(sent.sha256).length).toBe(sent.bytes)
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
}, 45_000)

test("the same picture attached twice keeps each prompt's own name and label", async () => {
  const { hub, device, seed } = await pair()
  const ref = device.daemon.store.putBlob(await bigPicture(13), "image/png")
  for (const [text, label] of [["first look", "[Image 1]"], ["second look", "[Image 2]"]] as const) {
    expect(await device.client.send({ type: "user.submit", sessionId: seed, text, attachments: [{ ...ref, name: `${label}.png`, label }] } as never)).toMatchObject({ ok: true })
    await until(() => events(hub, seed).some((event) => event.type === "queue.added" && event.text === text), `${text} reached the hub`)
  }
  const labels = ["first look", "second look"].map((text) => (events(hub, seed).find((event) => event.type === "queue.added" && event.text === text) as unknown as { attachments: Array<{ label?: string }> }).attachments[0]!.label)
  expect(labels).toEqual(["[Image 1]", "[Image 2]"])
}, 60_000)

test("a change to a hub chat waits while the hub is away and goes out in order when it is back; what cannot wait says the hub is away", async () => {
  const { hub, device, link, seed } = await pair()
  const samples = hubSamples(seed)
  link.pause()
  // Changes of the chat's own state are held, like a prompt.
  const held = HUB_KINDS.held.filter((type) => type !== "session.permission.set")
  const order = ["session.permission.set", ...held]
  for (const type of order) expect(await device.client.send(samples[type] as never)).toMatchObject({ ok: true, result: { held: true } })
  expect((await deviceStatus(device)).held).toBe(order.length)
  expect(hub.daemon.store.permissionModeOf(seed)).not.toBe("full")
  // An undo, a fork or a merge is never replayed later, and a read is of no use later: they say so now, naming the hub.
  for (const type of [...HUB_KINDS.now, ...HUB_KINDS.asks]) expect(await device.client.send(samples[type] as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("is not connected") } })
  expect(await device.client.send({ type: "settings.set", sessionId: seed, patch: { models: {} } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("is not connected") } })
  expect((await deviceStatus(device)).held).toBe(order.length)

  link.resume()
  await until(() => hub.daemon.store.permissionModeOf(seed) === "full", "the held mode change reached the hub")
  await until(async () => (await deviceStatus(device)).held === undefined, "nothing is held any more")
  expect(events(hub, seed).some((event) => event.type === "goal.changed")).toBe(true)
}, 30_000)

test("a hub that dropped and came back before the away time still announces the next time it stays out of reach", async () => {
  const { device, link, seed } = await pair({ awayMs: 300 })
  const changed: string[] = []
  const watcher = createClient({ socketPath: device.daemon.socketPath, name: "watcher", reconnect: false, timeoutMs: 10_000, onGlobal: (event) => { if (event.type === "session.activity" && event.sessionId === seed && event.hubAway) changed.push(event.sessionId) } })
  await watcher.connect()
  cleanups.push(() => watcher.close())
  link.pause()
  expect(await submit(device, seed, "short gap")).toMatchObject({ ok: true, result: { held: true } })
  link.resume()
  await until(async () => (await deviceStatus(device)).held === undefined && (await deviceStatus(device)).connected, "the link is back before the away time")
  changed.length = 0
  link.pause()
  expect(await submit(device, seed, "long gap")).toMatchObject({ ok: true, result: { held: true } })
  await until(() => changed.includes(seed), "the chat was announced as away")
}, 40_000)

test("a device stops at once while a round waits on a hub that does not answer, and the next daemon on its data dir catches up", async () => {
  const { hub, device, link, seed } = await pair()
  // The hub takes every request and never answers: a round is left waiting on its 30 s request timeout.
  link.swallowDown(true)
  void device.client.send({ type: "sync.control", input: { action: "now" } } as never).catch(() => {})
  await Bun.sleep(300)
  const stopping = performance.now()
  device.client.close()
  await device.daemon.stop()
  // A restart's next daemon opens the store only when this one lets go of it.
  expect(performance.now() - stopping).toBeLessThan(2_000)
  // The hub moves on meanwhile; once it answers again, a daemon started on the same data dir has every event, once.
  link.swallowDown(false)
  expect(await submit(hub, seed, "while the device restarted")).toMatchObject({ ok: true })
  await until(() => turnsDone(hub, seed) === 2, "the hub's turn")
  const next = await boot(device.dir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  expect(await next.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  await until(() => turnsDone(next, seed) === 2, "the restarted device caught up")
  expect(bare(events(next, seed))).toEqual(bare(events(hub, seed)))
}, 30_000)

for (const gone of ["refuses connections", "drops every packet"] as const) test(`a device stops at once while its live tail waits on a hub that ${gone}`, async () => {
  const { device, link } = await pair()
  // The tail's connection is lost; its retries back off (up to a minute) or hang on a connection that never opens.
  if (gone === "refuses connections") link.pause()
  else link.blackhole()
  await Bun.sleep(3_000)
  const stopping = performance.now()
  device.client.close()
  await device.daemon.stop()
  expect(performance.now() - stopping).toBeLessThan(500)
}, 30_000)

test("an undo whose answer was lost with the link is not sent again: it is refused saying it may have run, and it ran once", async () => {
  const { hub, device, link, seed } = await pair()
  expect(await submit(hub, seed, "second")).toMatchObject({ ok: true })
  await until(() => turnsDone(hub, seed) === 2 && turnsDone(device, seed) === 2, "two turns on both")
  const undone = () => events(hub, seed).filter((event) => event.type === "turn.reverted").length
  link.swallowDown(true)
  const sending = device.client.send({ type: "session.undo", sessionId: seed } as never)
  await until(() => undone() === 1, "the hub undid the last turn")
  link.cut()
  link.swallowDown(false)
  expect(await sending).toMatchObject({ ok: false, error: { message: expect.stringContaining("may have run there") } })
  await device.client.send({ type: "sync.control", input: { action: "now" } } as never)
  await until(async () => (await deviceStatus(device)).connected, "the link is back")
  await Bun.sleep(500)
  expect(undone()).toBe(1)
}, 30_000)

test("a held prompt that grows old while it is being sent takes no other with it: the one behind it still reaches the hub", async () => {
  const { hub, device, link, seed } = await pair()
  link.pause()
  expect(await device.client.send(prompt(seed, "in flight", "req-flight"))).toMatchObject({ ok: true, result: { held: true } })
  link.swallowDown(true)
  link.resume()
  void device.client.send({ type: "sync.control", input: { action: "now" } } as never).catch(() => {})
  const queued = (text: string) => events(hub, seed).filter((event) => event.type === "queue.added" && event.text === text).length
  // The hub never answers the connection's first message, so the prompt is on its way and waits.
  await until(() => link.swallowed() > 0, "the device is sending")
  setSystemTime(new Date(Date.now() + 11 * 60_000))
  try {
    expect(await device.client.send(prompt(seed, "behind it", "req-behind"))).toMatchObject({ ok: true })
  } finally { setSystemTime() }
  link.cut()
  link.swallowDown(false)
  await until(() => queued("behind it") === 1, "the prompt behind reached the hub", 20_000)
  await Bun.sleep(300)
  expect(queued("behind it")).toBe(1)
  expect(queued("in flight")).toBeLessThanOrEqual(1)
}, 40_000)

test("a device merges a fork of a hub chat back on the hub, and a model-role change is answered with the model roles only", async () => {
  const { hub, device, seed } = await pair()
  const forked = await device.client.send({ type: "session.fork", sessionId: seed } as never) as unknown as { ok: boolean; result: { sessionId: SessionId } }
  expect(forked.ok).toBe(true)
  const fork = forked.result.sessionId
  expect(await submit(device, fork, "work in the fork")).toMatchObject({ ok: true })
  await until(() => events(hub, fork).some((event) => event.type === "item.completed" && event.text === "re: work in the fork") && hub.daemon.store.lastTurnStatus(fork) !== "running", "the fork's turn")
  expect(await device.client.send({ type: "session.merge", sessionId: fork } as never)).toMatchObject({ ok: true, result: { fromSessionId: fork, intoSessionId: seed } })

  expect(await hub.client.send({ type: "settings.set", patch: { shellCommandPrefix: "private prefix" } } as never)).toMatchObject({ ok: true })
  const runner = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "runner", sync: true, run: true }).token }, reconnect: false, timeoutMs: 10_000 })
  await runner.connect()
  cleanups.push(() => runner.close())
  const roles = { permissionReviewer: { model: "fake/reviewer" } }
  const answered = await runner.send({ type: "settings.set", sessionId: seed, patch: { models: roles } } as never) as unknown as { ok: boolean; result: { settings: object } }
  expect(answered).toMatchObject({ ok: true, result: { settings: { models: roles } } })
  expect(Object.keys(answered.result.settings)).toEqual(["models"])
}, 30_000)

test("moving a chat with its code can be repeated after the last step failed, and a chat taken from the hub is not moved as new", async () => {
  const root = tempDir("move")
  const git = (cwd: string, ...args: string[]) => {
    const done = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" })
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`)
    return done.stdout.toString().trim()
  }
  const origin = path.join(root, "app.git")
  const work = path.join(root, "app")
  git(root, "init", "-q", "--bare", "-b", "main", origin)
  git(root, "init", "-q", "-b", "main", work)
  writeFileSync(path.join(work, "a.txt"), "one\n")
  git(work, "add", ".")
  git(work, "commit", "-q", "-m", "first")
  const sha = git(work, "rev-parse", "HEAD")
  git(work, "push", "-q", origin, "main", `${sha}:refs/heads/mend/wip-main-1`)
  const snapshot = { url: origin, project: { id: "example.com/org/app", rel: "" }, branch: "mend/wip-main-1", sha }
  const codeRoot = path.join(root, "hub-home", "Code")

  const { hub, device, link, seed } = await pair({}, { codeRoots: [codeRoot] })
  const id = (await device.client.send({ type: "session.create", directory: work }) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  await submit(device, id, "here")
  await until(() => turnsDone(device, id) === 1, "the turn here")
  const handoff = (sessionId: SessionId) => device.client.send({ type: "sync.control", input: { action: "handoff", sessionId, code: snapshot } } as never)
  link.swallowUp('"action":"release"')
  const first = handoff(id)
  await until(() => link.swallowed() > 0, "the last step was sent")
  link.cut()
  link.swallowUp(undefined)
  expect(await first).toMatchObject({ ok: false })
  expect(await handoff(id)).toMatchObject({ ok: true, result: { owner: "hub", directory: path.join(codeRoot, `app-${sha.slice(0, 7)}`) } })
  expect(turnsDone(hub, id)).toBe(1)

  expect(await device.client.send({ type: "sync.control", input: { action: "take", sessionId: seed } } as never)).toMatchObject({ ok: true })
  expect(await handoff(seed)).toMatchObject({ ok: false, error: { message: expect.stringContaining("the first time") } })
}, 40_000)
