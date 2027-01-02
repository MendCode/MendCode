import { z } from "zod"
import { readdirSync } from "node:fs"
import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { SYNC_CHANGES_PAGE, createIdFactory } from "@mendcode/protocol"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { canonical } from "../src/sync/ingest"
import { syncEvents } from "../src/sync-blobs"
import { hubLacksFolders } from "../src/sync/run-peer"
import { HUB_KINDS, hubSamples } from "./hub-command-samples"

/**
 * Session sync between two daemons in this process, each on its own temp data dir: a hub with a loopback listener and a device
 * whose sync.json names it. No real host, model or user daemon is touched; the engine is a scripted echo.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-sync-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 5_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const echo = () => ({
  async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    input.emit({ type: "item.delta", itemId, text: "re: " })
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text}` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

type Daemon = Awaited<ReturnType<typeof startDaemon>>
type Client = ReturnType<typeof createClient>

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine: echo, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000 })
  await client.connect()
  let stopped = false
  const stop = async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() }
  cleanups.push(stop)
  return { dir, daemon, client, stop }
}

const LEASE_MS = 1_500
async function startHub() {
  const dir = tempDir("hub")
  return boot(dir, { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS } })
}
/** A device paired with `hub` through a sync-scoped token; rounds run only when the test asks (`sync now`). */
function pairDevice(hubDir: string, port: number, name = "laptop", connect?: string, options: { run?: boolean; pathMap?: Array<{ from: string; to: string }> } = {}) {
  const dir = tempDir("device")
  const token = remoteTokens(hubDir).create({ name, sync: true, ...(options.run ? { run: true } : {}) }).token
  mkdirSync(path.join(dir, "remote"), { recursive: true })
  writeFileSync(path.join(dir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(dir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: connect ?? `127.0.0.1:${port}` } } }), { mode: 0o600 })
  writeFileSync(path.join(dir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(dir, "remote", "hub.sync-token"), ...(options.pathMap ? { pathMap: options.pathMap } : {}) }), { mode: 0o600 })
  return { dir, token }
}
const startDevice = (dir: string) => boot(dir, { sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 } })

async function newSession(client: Client, directory: string) {
  const created = await client.send({ type: "session.create", directory })
  if (!created.ok) throw new Error(`session.create failed: ${JSON.stringify(created)}`)
  return created.result!.sessionId as SessionId
}
const events = (daemon: Daemon, sessionId: SessionId): SessionEvent[] => {
  const out: SessionEvent[] = []
  for (;;) {
    const page = daemon.store.readExactAfter(sessionId, out.at(-1)?.seq ?? 0, 1000)
    if (!page.length) return out
    out.push(...page)
  }
}
const turnsDone = (daemon: Daemon, sessionId: SessionId) => events(daemon, sessionId).filter((event) => event.type === "turn.completed").length
async function turn(node: { daemon: Daemon; client: Client }, sessionId: SessionId, text: string) {
  const before = turnsDone(node.daemon, sessionId)
  const sent = await node.client.send({ type: "user.submit", sessionId, text, attachments: [] })
  if (!sent.ok) return sent
  await until(() => turnsDone(node.daemon, sessionId) > before && node.daemon.store.lastTurnStatus(sessionId) !== "running" && !node.daemon.store.queueOf(sessionId).length, `turn "${text}"`)
  return sent
}
const syncNow = async (client: Client) => {
  const reply = await client.send({ type: "sync.control", input: { action: "now" } } as never)
  if (!reply.ok) throw new Error(`sync now failed: ${JSON.stringify(reply)}`)
  return reply.result as { sessions: Array<{ sessionId: string; owner: string; state: string; note?: string }> }
}
const control = (client: Client, action: string, sessionId: SessionId) => client.send({ type: "sync.control", input: { action, sessionId } } as never)
/** What both machines must agree on: every event, field for field (directories mapped to this machine's). */
const same = (a: SessionEvent[], b: SessionEvent[]) => expect(a.map(canonical)).toEqual(b.map(canonical))
const userTexts = (list: SessionEvent[]) => list.flatMap((event) => event.type === "queue.added" ? [event.text] : [])

test("a sync token sends only hello and sync.peer; a read-only token cannot sync; sync.control is local only", async () => {
  const hub = await startHub()
  const tokens = remoteTokens(hub.dir)
  const sync = createClient({ name: "dev", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: tokens.create({ name: "dev", sync: true }).token }, reconnect: false })
  const watch = createClient({ name: "watch", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: tokens.create({ name: "watch", readOnly: true }).token }, reconnect: false })
  const full = createClient({ name: "full", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: tokens.create({ name: "full" }).token }, reconnect: false })
  for (const client of [sync, watch, full]) { await client.connect(); cleanups.push(() => client.close()) }
  expect(tokens.list().find((entry) => entry.name === "dev")).toMatchObject({ scope: "sync", readOnly: false })
  expect(() => tokens.create({ name: "both", sync: true, readOnly: true })).toThrow()

  expect(await sync.send({ type: "sync.peer", input: { op: "hello" } } as never)).toMatchObject({ ok: true, result: { hub: true } })
  expect(await sync.send({ type: "sync.peer", input: { op: "hello" } } as never)).toMatchObject({ ok: true, result: { version: expect.any(String), protocolVersion: expect.any(Number), features: [] } })
  expect(await sync.send({ type: "session.list", limit: 5 })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("sync token") } })
  expect(await sync.send({ type: "settings.get" } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await sync.send({ type: "sync.control", input: { action: "status" } } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await watch.send({ type: "sync.peer", input: { op: "hello" } } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await full.send({ type: "sync.control", input: { action: "status" } } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  // Only preference settings sync: an authority or machine setting is refused on the hub, whoever sends it.
  expect(await sync.send({ type: "sync.peer", input: { op: "settings-put", patch: { permission: { bash: "allow" } } } } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await sync.send({ type: "sync.peer", input: { op: "settings-put", patch: { remoteEngines: ["acp"] } } } as never)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(await hub.client.send({ type: "sync.control", input: { action: "status" } } as never)).toMatchObject({ ok: true, result: { mode: "hub" } })
})

test("a device mirrors the hub's settled turns at the hub's seqs, refuses to write them and names the hub", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "first")
  await turn(hub, id, "second")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  const status = await syncNow(device.client)
  expect(status.sessions).toEqual([expect.objectContaining({ sessionId: id, owner: "hub", state: "ok" })])
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(device.daemon.store.sessionDirectory(id)).toBe(project)

  // Read-only here: a turn is refused with the hub's name and the way to take it over.
  const refused = await device.client.send({ type: "user.submit", sessionId: id, text: "here", attachments: [] })
  const why = refused.ok ? "" : refused.error.message
  expect(refused.ok).toBe(false)
  expect(why).toContain("owned by hub")
  expect(why).toContain(`mendcode sync take ${id}`)
  expect(events(device.daemon, id).length).toBe(events(hub.daemon, id).length)

  // A new turn on the hub arrives with the next round; a second round adds nothing (no duplicate).
  await turn(hub, id, "third")
  await syncNow(device.client)
  await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(userTexts(events(device.daemon, id))).toEqual(["first", "second", "third"])
  // Usage statistics stay with the machine that ran the turns.
  const db = new Database(path.join(device.dir, "mendd.db"), { readonly: true })
  try { expect(db.query("SELECT coalesce(sum(prompts), 0) AS n FROM usage_activity").get()).toMatchObject({ n: 0 }) } finally { db.close() }

  // Metadata three ways: a pin made here goes to the hub; a rename on the hub comes here.
  device.daemon.store.setSessionPinned(id, true)
  expect(await hub.client.send({ type: "session.rename", sessionId: id, title: "Renamed on the hub" })).toMatchObject({ ok: true })
  await syncNow(device.client)
  expect(hub.daemon.store.sessionPinnedAt(id)).toBeNumber()
  expect(device.daemon.store.sessionInfo(id)?.title).toBe("Renamed on the hub")
})

test("a session's permission mode never travels: a mirrored or pushed session.permission event is stored but changes nothing on the receiving machine", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  expect(await hub.client.send({ type: "session.permission.set", sessionId: id, mode: "full" } as never)).toMatchObject({ ok: true })
  await turn(hub, id, "first")
  expect(hub.daemon.store.permissionModeOf(id)).toBe("full")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  await syncNow(device.client)
  expect(events(device.daemon, id).some((event) => event.type === "session.permission" && event.mode === "full")).toBe(true)
  expect(device.daemon.store.permissionModeOf(id)).toBe("ask")
})

test("take: the device writes the session and the hub refuses its own writes naming the device; release hands it back with nothing lost or doubled", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "on the hub")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  await syncNow(device.client)

  expect(await control(device.client, "take", id)).toMatchObject({ ok: true, result: { owner: "this machine" } })
  await turn(device, id, "on the laptop")
  const blocked = await hub.client.send({ type: "user.submit", sessionId: id, text: "hub again", attachments: [] })
  expect(blocked).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("being written on laptop") } })
  // A second device cannot take what the first holds.
  const other = createClient({ name: "other", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "desktop", sync: true }).token }, reconnect: false })
  await other.connect()
  cleanups.push(() => other.close())
  expect(await other.send({ type: "sync.peer", input: { op: "lease", action: "acquire", sessionId: id } } as never)).toMatchObject({ ok: false, error: { code: "busy", message: expect.stringContaining("held by laptop") } })

  await syncNow(device.client)
  same(events(hub.daemon, id), events(device.daemon, id))
  expect(await control(device.client, "release", id)).toMatchObject({ ok: true, result: { owner: "hub" } })
  await turn(hub, id, "hub again")
  await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(userTexts(events(hub.daemon, id))).toEqual(["on the hub", "on the laptop", "hub again"])
  const seqs = events(hub.daemon, id).map((event) => event.seq)
  expect(new Set(seqs).size).toBe(seqs.length)
  expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
})

test("a resent push is an exact retry (stored once); a stale base is a conflict; a push without the lease is refused", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "one")
  const paired = pairDevice(hub.dir, hub.daemon.remotePort!)
  const device = await startDevice(paired.dir)
  await syncNow(device.client)
  await control(device.client, "take", id)
  const base = hub.daemon.store.lastSeq(id) ?? 0
  await turn(device, id, "two")
  const tail = events(device.daemon, id).filter((event) => event.seq > base)
  const raw = createClient({ name: "raw", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: paired.token }, reconnect: false })
  await raw.connect()
  cleanups.push(() => raw.close())
  const syncDb = new Database(path.join(paired.dir, "mendd.db"), { readonly: true })
  const epoch = syncDb.query<{ epoch: number }, [string]>("SELECT epoch FROM sync_sessions WHERE session_id = ?").get(id)!.epoch
  syncDb.close()
  const push = (input: Record<string, unknown>) => raw.send({ type: "sync.peer", input: { op: "push", sessionId: id, epoch, lastSeq: tail.at(-1)!.seq, events: tail, ...input } } as never)
  // The end of a turn whose opening pages the hub does not hold (it restarted, or let them go) is not stored as if it were whole.
  const before = events(hub.daemon, id).length
  const ending = tail.slice(tail.findIndex((event) => event.type === "item.completed"))
  expect(await push({ base, events: ending })).toMatchObject({ ok: false, error: { message: expect.stringContaining("went missing") } })
  expect(events(hub.daemon, id).length).toBe(before)
  expect(await push({ base })).toMatchObject({ ok: true, result: { stored: tail.length } })
  const stored = events(hub.daemon, id).length
  expect(await push({ base })).toMatchObject({ ok: true, result: { stored: 0 } })
  expect(events(hub.daemon, id).length).toBe(stored)
  // Seqs that do not rise, or a base the hub never had, are refused before anything is written.
  expect(await push({ base: tail.at(-1)!.seq, events: [...tail].reverse() })).toMatchObject({ ok: false })
  expect(await push({ base: tail.at(-1)!.seq + 5 })).toMatchObject({ ok: false, error: { code: "target_mismatch" } })
  expect(await push({ base, epoch: 99 })).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(events(hub.daemon, id).length).toBe(stored)
  same(events(hub.daemon, id), events(device.daemon, id))
})

test("a dead device's lease ends: the hub writes again, the device's late turn is fenced off and kept apart, nothing interleaves", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "before")
  const { dir } = pairDevice(hub.dir, hub.daemon.remotePort!)
  let device = await startDevice(dir)
  await syncNow(device.client)
  await control(device.client, "take", id)
  await turn(device, id, "unsent")
  await device.stop()

  // The lease runs out with nobody renewing it; the hub owns the session again.
  await until(async () => (await turn(hub, id, "after")).ok, "the hub writes after the lease ends", LEASE_MS * 4)
  expect(userTexts(events(hub.daemon, id))).toEqual(["before", "after"])

  // The device comes back: its lease ran out, so it starts no new turn and its late events never reach the hub.
  device = await startDevice(dir)
  expect(await device.client.send({ type: "user.submit", sessionId: id, text: "more", attachments: [] })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("lease") } })
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === id)).toMatchObject({ state: "diverged", owner: "this machine only" })
  expect(userTexts(events(hub.daemon, id))).toEqual(["before", "after"])
  expect(userTexts(events(device.daemon, id))).toEqual(["before", "unsent"])
  // Kept apart, the copy is this machine's own again: it can continue here.
  expect((await turn(device, id, "more")).ok).toBe(true)
})

test("a lease lost with nothing unsent turns the copy back into a mirror", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "a")
  const { dir } = pairDevice(hub.dir, hub.daemon.remotePort!)
  let device = await startDevice(dir)
  await syncNow(device.client)
  await control(device.client, "take", id)
  await device.stop()
  await until(async () => (await turn(hub, id, "b")).ok, "lease end", LEASE_MS * 4)
  device = await startDevice(dir)
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === id)).toMatchObject({ state: "ok", owner: "hub" })
  await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
})

test("handoff: a session made on the device moves to the hub's clone of the same git remote, at the same path inside it", async () => {
  const hub = await startHub()
  const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } })
  const repo = (label: string, remote: string) => {
    const top = tempDir(label)
    git(top, "init", "-q")
    git(top, "remote", "add", "origin", remote)
    mkdirSync(path.join(top, "pkg", "app"), { recursive: true })
    return top
  }
  const hubRepo = repo("hub-clone", "https://example.invalid/org/repo.git")
  const deviceRepo = repo("device-clone", "git@example.invalid:Org/Repo.git")
  // The hub knows its clone through one of its own sessions there.
  const known = await newSession(hub.client, hubRepo)
  await turn(hub, known, "hub work")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  await syncNow(device.client)
  const id = await newSession(device.client, path.join(deviceRepo, "pkg", "app"))
  await turn(device, id, "made here")
  expect(await control(device.client, "handoff", id)).toMatchObject({ ok: true, result: { owner: "hub" } })
  expect(hub.daemon.store.sessionDirectory(id)).toBe(path.join(hubRepo, "pkg", "app"))
  expect(userTexts(events(hub.daemon, id))).toEqual(["made here"])
  // The device keeps a mirror and the hub owns it now.
  expect(await device.client.send({ type: "user.submit", sessionId: id, text: "x", attachments: [] })).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect((await turn(hub, id, "continued on the hub")).ok).toBe(true)
  await syncNow(device.client)
  expect(userTexts(events(device.daemon, id))).toEqual(["made here", "continued on the hub"])
  expect(device.daemon.store.sessionDirectory(id)).toBe(path.join(deviceRepo, "pkg", "app"))
})

test("attachments copy in chunks; one over 8 MiB stays on the hub with a note; a long history arrives page by page", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  const small = hub.daemon.store.putBlob(new Uint8Array(300 * 1024).map((_, i) => i % 251), "application/octet-stream")
  const large = hub.daemon.store.putBlob(new Uint8Array(9 * 1024 * 1024).fill(7), "application/octet-stream")
  expect((await hub.client.send({ type: "user.submit", sessionId: id, text: "files", attachments: [small, large] })).ok).toBe(true)
  await until(() => turnsDone(hub.daemon, id) === 1 && hub.daemon.store.lastTurnStatus(id) !== "running", "turn with files")
  for (let i = 0; i < 40; i++) await turn(hub, id, `turn ${i}`)
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  let status = await syncNow(device.client)
  for (let round = 0; round < 20 && (device.daemon.store.lastSeq(id) ?? 0) < (hub.daemon.store.lastSeq(id) ?? 0); round++) status = await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(Buffer.from(device.daemon.store.readBlob(small.sha256))).toEqual(Buffer.from(hub.daemon.store.readBlob(small.sha256)))
  expect(() => device.daemon.store.readBlob(large.sha256)).toThrow()
  expect(status.sessions.find((session) => session.sessionId === id)?.note).toContain("over 8 MiB")
})

test("an attachment of exactly the size limit finishes over several rounds instead of restarting each one", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  const limit = hub.daemon.store.putBlob(new Uint8Array(8 * 1024 * 1024).map((_, i) => i % 249), "application/octet-stream")
  expect((await hub.client.send({ type: "user.submit", sessionId: id, text: "files", attachments: [limit] })).ok).toBe(true)
  await until(() => turnsDone(hub.daemon, id) === 1 && hub.daemon.store.lastTurnStatus(id) !== "running", "turn with the file")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  for (let round = 0; round < 8 && (device.daemon.store.lastSeq(id) ?? 0) < (hub.daemon.store.lastSeq(id) ?? 0); round++) await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(Buffer.from(device.daemon.store.readBlob(limit.sha256))).toEqual(Buffer.from(hub.daemon.store.readBlob(limit.sha256)))
})

test("a turn longer than one history page reaches the hub in parts, stored whole once the turn is settled", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "on the hub")
  const big = (() => ({
    async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
      for (let part = 0; part < 4; part++) {
        const itemId = input.newItemId()
        input.emit({ type: "item.started", itemId, kind: "agent_message" })
        input.emit({ type: "item.completed", itemId, status: "ok", text: "x".repeat(60_000) })
      }
      return { status: "ok" }
    },
    needsCompaction: () => false,
    compact: async () => ({ status: "ok" }),
  }) as unknown as EnginePort)
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!).dir, { engine: big, sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 } })
  await syncNow(device.client)
  expect(await control(device.client, "take", id)).toMatchObject({ ok: true })
  await turn(device, id, "a long one")
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === id)).toMatchObject({ state: "ok" })
  same(events(device.daemon, id), events(hub.daemon, id))
  expect(await control(device.client, "release", id)).toMatchObject({ ok: true })
})

test("a turn that needs more requests than one round allows still reaches the hub: each round goes on from the parts already sent", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "on the hub")
  const big = (() => ({
    async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
      for (let part = 0; part < 14; part++) {
        const itemId = input.newItemId()
        input.emit({ type: "item.started", itemId, kind: "agent_message" })
        input.emit({ type: "item.completed", itemId, status: "ok", text: "x".repeat(60_000) })
      }
      return { status: "ok" }
    },
    needsCompaction: () => false,
    compact: async () => ({ status: "ok" }),
  }) as unknown as EnginePort)
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!).dir, { engine: big, sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000, roundRequests: 6 } })
  await syncNow(device.client)
  expect(await control(device.client, "take", id)).toMatchObject({ ok: true })
  await turn(device, id, "a long one")
  for (let round = 0; round < 30 && (hub.daemon.store.lastSeq(id) ?? 0) < (device.daemon.store.lastSeq(id) ?? 0); round++) await syncNow(device.client)
  same(events(device.daemon, id), events(hub.daemon, id))
})

/** A bare remote, a clone on "this machine" with work pushed to a mend/wip branch (what `mendcode move` does first), and its snapshot. */
function movedProject() {
  const root = tempDir("move")
  const git = (cwd: string, ...args: string[]) => {
    const done = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" })
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`)
    return done.stdout.toString().trim()
  }
  const origin = path.join(root, "app.git")
  const work = path.join(root, "laptop", "app")
  git(root, "init", "-q", "--bare", "-b", "main", origin)
  mkdirSync(work, { recursive: true })
  git(work, "init", "-q", "-b", "main")
  writeFileSync(path.join(work, "a.txt"), "one\n")
  git(work, "add", ".")
  git(work, "commit", "-q", "-m", "first")
  git(work, "remote", "add", "origin", origin)
  git(work, "push", "-q", "origin", "main")
  writeFileSync(path.join(work, "a.txt"), "two\n")
  git(work, "commit", "-q", "-am", "work")
  const sha = git(work, "rev-parse", "HEAD")
  git(work, "push", "-q", "origin", `${sha}:refs/heads/mend/wip-main-1`)
  return { root, work, snapshot: { url: origin, project: { id: "example.com/org/app", rel: "" }, branch: "mend/wip-main-1", sha } }
}

test("a chat moved with its project's code continues on the hub in a checkout of that code, the hub's code folder holding the clone", async () => {
  const { root, work, snapshot } = movedProject()
  const codeRoot = path.join(root, "hub-home", "Code")
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS, codeRoots: [codeRoot] } })
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!, "laptop", undefined, { run: true }).dir)
  const id = await newSession(device.client, work)
  await turn(device, id, "work here")
  const moved = await device.client.send({ type: "sync.control", input: { action: "handoff", sessionId: id, code: snapshot } } as never)
  const checkout = path.join(codeRoot, `app-${snapshot.sha.slice(0, 7)}`)
  expect(moved).toMatchObject({ ok: true, result: { owner: "hub", directory: checkout } })
  expect(hub.daemon.store.sessionDirectory(id)).toBe(checkout)
  expect(readFileSync(path.join(checkout, "a.txt"), "utf8")).toBe("two\n")
  expect(readFileSync(path.join(codeRoot, "app", "a.txt"), "utf8")).toBe("one\n")
  expect(turnsDone(hub.daemon, id)).toBe(1)
})

test("moving a chat with code needs a run token: a sync token is refused before anything is cloned or handed over", async () => {
  const { root, work, snapshot } = movedProject()
  const codeRoot = path.join(root, "hub-home", "Code")
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS, codeRoots: [codeRoot] } })
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  const id = await newSession(device.client, work)
  await turn(device, id, "work here")
  const moved = await device.client.send({ type: "sync.control", input: { action: "handoff", sessionId: id, code: snapshot } } as never)
  expect(moved).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  expect(existsSync(codeRoot)).toBe(false)
  expect(hub.daemon.store.hasSession(id)).toBe(false)
})

test("a chat whose first turn is longer than one page is handed over whole", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const long = (() => ({
    async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
      for (let part = 0; part < 6; part++) {
        const itemId = input.newItemId()
        input.emit({ type: "item.started", itemId, kind: "agent_message" })
        input.emit({ type: "item.completed", itemId, status: "ok", text: "y".repeat(60_000) })
      }
      return { status: "ok" }
    },
    needsCompaction: () => false,
    compact: async () => ({ status: "ok" }),
  }) as unknown as EnginePort)
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!).dir, { engine: long, sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 } })
  const id = await newSession(device.client, project)
  await turn(device, id, "one long turn")
  expect(await control(device.client, "handoff", id)).toMatchObject({ ok: true })
  same(events(device.daemon, id), events(hub.daemon, id))
})

test("a title or pin changed here on a mirrored session reaches the hub even when the hub changes nothing", async () => {
  const hub = await startHub()
  const project = tempDir("project")
  const id = await newSession(hub.client, project)
  await turn(hub, id, "on the hub")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!).dir)
  await syncNow(device.client)
  await syncNow(device.client)
  device.daemon.store.renameSession(id, "renamed on the laptop")
  device.daemon.store.setSessionPinned(id, true)
  await syncNow(device.client)
  expect(hub.daemon.store.sessionInfo(id)?.title).toBe("renamed on the laptop")
  expect(hub.daemon.store.sessionPinnedAt(id)).toBeDefined()
})

test("memories and preference settings sync both ways; deletes travel; credentials, tokens and authority or machine settings never reach the wire", async () => {
  const hub = await startHub()
  const SECRETS = ["sk-device-provider-SECRET-1", "hub-channel-SECRET-2", "device-permission-SECRET-3", "device-shell-SECRET-4", "device-env-SECRET-5"]
  writeFileSync(path.join(hub.dir, "channels.json"), JSON.stringify({ telegram: { token: SECRETS[1] } }), { mode: 0o600 })
  // Everything between the two daemons goes through this relay, which keeps every byte.
  const seen: Buffer[] = []
  const relay = Bun.listen<{ upstream?: import("bun").Socket<undefined>; queue: Buffer[] }>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open(socket) {
        socket.data = { queue: [] }
        void Bun.connect({ hostname: "127.0.0.1", port: hub.daemon.remotePort!, socket: { data(_, data) { seen.push(Buffer.from(data)); socket.write(data) }, close() { socket.end() } } }).then((upstream) => {
          socket.data.upstream = upstream
          for (const chunk of socket.data.queue.splice(0)) upstream.write(chunk)
        })
      },
      data(socket, data) { seen.push(Buffer.from(data)); if (socket.data.upstream) socket.data.upstream.write(data); else socket.data.queue.push(Buffer.from(data)) },
      close(socket) { socket.data.upstream?.end() },
    },
  })
  cleanups.push(() => relay.stop(true))
  const paired = pairDevice(hub.dir, hub.daemon.remotePort!, "laptop", `127.0.0.1:${relay.port}`)
  writeFileSync(path.join(paired.dir, "providers.json"), JSON.stringify({ providers: [{ id: "x", type: "openai", apiKey: SECRETS[0] }] }), { mode: 0o600 })
  const device = await startDevice(paired.dir)
  expect(await device.client.send({ type: "settings.set", patch: { language: "es", coldAfterDays: 30, shellCommandPrefix: SECRETS[3], defaultAgent: SECRETS[2] } } as never)).toMatchObject({ ok: true })
  writeFileSync(path.join(paired.dir, "environment.enc"), SECRETS[4]!, { mode: 0o600 })
  const remembered = await device.client.send({ type: "memory.add", scope: "user", text: "prefers short answers", category: "preferences" } as never)
  expect(remembered.ok).toBe(true)
  expect(await hub.client.send({ type: "memory.add", scope: "user", text: "deploys from the hub", category: "workflow" } as never)).toMatchObject({ ok: true })
  await syncNow(device.client)
  await syncNow(device.client)
  const texts = (node: { daemon: Daemon }) => node.daemon.store.memories.list({}).map((memory) => memory.text).sort()
  expect(texts(hub)).toEqual(["deploys from the hub", "prefers short answers"])
  expect(texts(device)).toEqual(["deploys from the hub", "prefers short answers"])
  expect((hub.daemon.store.settings.get() as Record<string, unknown>).language).toBe("es")
  // An older MendCode refuses a settings patch over a key it does not know: this one stays on its machine, in both directions.
  expect(hub.daemon.store.settings.get().coldAfterDays).toBeUndefined()
  hub.daemon.store.settings.set({ coldAfterDays: 7 })
  await syncNow(device.client)
  expect(device.daemon.store.settings.get().coldAfterDays).toBe(30)
  expect((hub.daemon.store.settings.get() as Record<string, unknown>).shellCommandPrefix).toBeUndefined()
  expect((hub.daemon.store.settings.get() as Record<string, unknown>).defaultAgent).toBeUndefined()

  // A delete on the hub reaches the device as a tombstone.
  const hubMemory = hub.daemon.store.memories.list({}).find((memory) => memory.text === "deploys from the hub")!
  expect(await hub.client.send({ type: "memory.delete", memoryId: hubMemory.memoryId } as never)).toMatchObject({ ok: true })
  await syncNow(device.client)
  expect(texts(device)).toEqual(["prefers short answers"])

  const wire = Buffer.concat(seen).toString("latin1")
  expect(wire).toContain("prefers short answers")
  for (const secret of SECRETS) expect(wire.includes(secret), secret).toBe(false)
  for (const file of ["remote-tokens.json"]) expect(wire.includes(file)).toBe(false)
  for (const entry of remoteTokens(hub.dir).list()) expect(wire.includes(`"hash"`) && wire.includes(entry.name + "\",\"hash")).toBe(false)
})

test("random interleavings of turns, takes, releases and device restarts never lose, double or reorder an event", async () => {
  const done = { hubTurns: 0, deviceTurns: 0, refused: 0, moves: 0, restarts: 0 }
  for (const seed of [7, 19, 42]) {
    let state = seed
    const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const hub = await startHub()
    const project = tempDir("project")
    const id = await newSession(hub.client, project)
    const { dir } = pairDevice(hub.dir, hub.daemon.remotePort!)
    let device = await startDevice(dir)
    await syncNow(device.client)
    let held = false
    const sent: string[] = []
    for (let step = 0; step < 30; step++) {
      const pick = random()
      if (pick < 0.4) {
        // Either machine may try; only the one that owns the session at that moment may write it.
        const onDevice = random() < 0.5
        const text = `s${seed}-${step}`
        const reply = await turn(onDevice ? device : hub, id, text)
        if (reply.ok) { sent.push(text); done[onDevice ? "deviceTurns" : "hubTurns"]++ } else done.refused++
        expect(reply.ok).toBe(onDevice === held)
      } else if (pick < 0.6) {
        const reply = await control(device.client, held ? "release" : "take", id)
        if (reply.ok) { held = !held; done.moves++ }
      } else if (pick < 0.7) {
        await device.stop()
        device = await startDevice(dir)
        done.restarts++
      } else await syncNow(device.client)
    }
    if (held) expect(await control(device.client, "release", id)).toMatchObject({ ok: true })
    await syncNow(device.client)
    const hubEvents = events(hub.daemon, id)
    expect(userTexts(hubEvents)).toEqual(sent)
    same(events(device.daemon, id), hubEvents)
    const seqs = hubEvents.map((event) => event.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
    for (const fn of cleanups.splice(0).reverse()) await fn()
  }
  for (const count of Object.values(done)) expect(count).toBeGreaterThan(0)
}, 60_000)

test("without sync.json nothing of sync exists: no tables, no triggers, no hub file", async () => {
  const node = await boot(tempDir("plain"))
  const project = tempDir("project")
  const id = await newSession(node.client, project)
  await turn(node, id, "hello")
  await node.client.send({ type: "memory.add", scope: "user", text: "a fact", category: "preferences" } as never)
  const db = new Database(path.join(node.dir, "mendd.db"), { readonly: true })
  try { expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE 'sync_%'").all()).toEqual([]) } finally { db.close() }
  expect(await Bun.file(path.join(node.dir, "sync-hub.json")).exists()).toBe(false)
  expect(await node.client.send({ type: "sync.control", input: { action: "status" } } as never)).toMatchObject({ ok: true, result: { mode: "off" } })
})

/** An engine that asks for an approval on "ask …" and waits for a cancel on "wait …"; every other prompt is echoed. */
/** The engine factory is given the daemon's grant store, as the native engine is: an approval "for this session" leaves a grant there. */
const scripted = (daemon?: { grants?: { add(sessionId: SessionId, tool: string, permission: "execute"): void } }) => ({
  ...echo(),
  async runTurn(input: { sessionId: SessionId; text: string; signal: AbortSignal; newItemId(): string; emit(event: unknown): void; ask(request: unknown): Promise<{ kind: string; scope?: string }> }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    if (input.text.startsWith("wait")) {
      await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve(), { once: true }))
      input.emit({ type: "item.completed", itemId, status: "ok", text: "stopped" })
      return { status: "ok" }
    }
    const asked = input.text.startsWith("ask") ? await input.ask({ kind: "approval", title: "run it", detail: "echo hi", tool: "bash", permission: "execute" }) : undefined
    if (asked?.kind === "approve" && asked.scope === "session") daemon?.grants?.add(input.sessionId, "bash", "execute")
    const answer = asked?.kind ?? "none"
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text} (${answer})` })
    return { status: "ok" }
  },
}) as unknown as EnginePort

/** A hub whose project exists only there, and a device that knows it under a path that does not exist on this machine. */
async function runPair(options: { run: boolean }) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  const device = await startDevice(pairDevice(hub.dir, hub.daemon.remotePort!, "laptop", undefined, { run: options.run, pathMap: [{ from: here, to: hubFolder }] }).dir)
  await syncNow(device.client)
  return { hub, device, here, hubFolder, seed }
}
/** The same events with the project folder left out: a device knows the hub's folder under its own path. */
const sameElsewhere = (a: SessionEvent[], b: SessionEvent[]) => { const bare = (list: SessionEvent[]) => list.map((event) => canonical(event.type === "session.created" ? { ...event, directory: "" } : event)); expect(bare(a)).toEqual(bare(b)) }
const hubLast = (hub: { daemon: Daemon }, id: SessionId) => events(hub.daemon, id)
const texts = (list: SessionEvent[]) => list.flatMap((event) => event.type === "item.completed" && event.text ? [event.text] : [])

test("a device with a run token starts a chat in the hub's folder, the hub runs it, and the turn streams back through the mirror", async () => {
  const { hub, device, here } = await runPair({ run: true })
  const created = await device.client.send({ type: "session.create", directory: here, reuseEmpty: true })
  expect(created).toMatchObject({ ok: true })
  const id = (created as unknown as { result: { sessionId: SessionId } }).result.sessionId
  // The chat exists on the hub (it owns it), is a mirror here, and no chat was made in the missing local folder.
  expect(hub.daemon.store.hasSession(id)).toBe(true)
  expect(device.daemon.store.hasSession(id)).toBe(true)
  expect(device.daemon.store.sessionDirectory(id)).toBe(here)
  expect(hub.daemon.store.sessionDirectory(id)).not.toBe(here)
  // A chat a device starts begins in the hub's run-token mode (edits by default), whatever the hub's own default is; the hub can change it.
  expect(hub.daemon.store.permissionModeOf(id)).toBe("edits")
  expect(await hub.client.send({ type: "settings.set", patch: { syncRunPermission: "full" } } as never)).toMatchObject({ ok: true })
  const second = await device.client.send({ type: "session.create", directory: here, reuseEmpty: true })
  expect(hub.daemon.store.permissionModeOf((second as unknown as { result: { sessionId: SessionId } }).result.sessionId)).toBe("full")
  const sent = await device.client.send({ type: "user.submit", sessionId: id, text: "hello hub", attachments: [] })
  expect(sent).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, id) === 1, "the turn ran on the hub", 3_000)
  await until(() => texts(events(device.daemon, id)).includes("re: hello hub (none)"), "the reply reached the device")
  sameElsewhere(events(device.daemon, id), hubLast(hub, id))
  // The device wrote nothing of its own: its usage statistics stay empty, the hub's engine ran the turn.
  expect(userTexts(events(hub.daemon, id))).toEqual(["hello hub"])
})

test("a prompt to a mirrored hub chat runs on the hub; its approval is answered from the device and a running turn is cancelled from it", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => events(device.daemon, seed).some((event) => event.type === "server.request"), "the approval reached the device")
  const request = events(device.daemon, seed).find((event) => event.type === "server.request") as Extract<SessionEvent, { type: "server.request" }>
  expect(turnsDone(hub.daemon, seed)).toBe(1)
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: request.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(() => texts(events(device.daemon, seed)).includes("re: ask first (approve)"), "the approved turn finished and came back")
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))

  const startedBefore = events(device.daemon, seed).filter((event) => event.type === "turn.started").length
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "wait forever", attachments: [] })).toMatchObject({ ok: true })
  // The answer comes as soon as the hub took the prompt; the turn's start follows through the mirror.
  await until(() => events(device.daemon, seed).filter((event) => event.type === "turn.started").length > startedBefore && hub.daemon.store.lastTurnStatus(seed) === "running", "the second turn runs")
  const started = events(device.daemon, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>
  expect(await device.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) !== "running" && device.daemon.store.lastTurnStatus(seed) !== "running", "the cancel ended the turn on both")
  expect(events(hub.daemon, seed).some((event) => event.type === "turn.cancelled")).toBe(true)
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))
})

test("/compact on a mirrored hub chat is forwarded to the hub like a prompt, and a device cannot pick the compaction's model", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  const before = events(hub.daemon, seed).length
  const sent = await device.client.send({ type: "session.compact", sessionId: seed, instructions: "keep the decisions" })
  expect(sent).toMatchObject({ ok: true })
  expect(JSON.stringify(sent)).not.toContain("owned by")
  await until(() => events(hub.daemon, seed).length > before, "the hub took the compaction")
  const refused = await device.client.send({ type: "session.compact", sessionId: seed, model: { model: "other/model" } })
  expect(refused).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("cannot pick another") } })
  const plain = await runPair({ run: false })
  const blocked = await plain.device.client.send({ type: "session.compact", sessionId: plain.seed })
  expect(blocked).toMatchObject({ ok: false })
})

test("a session on the device messages a chat the hub owns: the message runs on the hub and the device's daemon keeps running", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  let threadsPort: ((sessionId: SessionId) => { message(request: { sessionId: string; text: string; elsewhere?: boolean }): Promise<{ ok: boolean; message?: string }> }) | undefined
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!, "laptop", undefined, { run: true, pathMap: [{ from: here, to: hubFolder }] }).dir, {
    sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 },
    engine: ((context: { threads: typeof threadsPort }) => ((threadsPort = context.threads), echo())) as never,
  })
  await syncNow(device.client)
  const local = await newSession(device.client, tempDir("local"))
  expect(await device.client.send({ type: "session.permission.set", sessionId: local, mode: "full" })).toMatchObject({ ok: true })
  const sent = await threadsPort!(local).message({ sessionId: seed, text: "hello from the laptop", elsewhere: true })
  expect(sent.message ?? "").not.toContain("owned by")
  await until(() => userTexts(events(hub.daemon, seed)).some((text) => text.includes("hello from the laptop")), "the message ran on the hub")
  // It is queued there as a notice, as it would be here: not the user's prompt, so it never ends a cancel or interrupts a turn.
  const queued = events(hub.daemon, seed).find((event) => event.type === "queue.added" && event.text.includes("hello from the laptop"))
  expect(queued).toMatchObject({ notice: true })
  // A device is a remote client: the turn its notice starts has a remote client's tools, kept with the queued notice.
  expect((queued as { turnOptions?: { excludeTools?: string[] } }).turnOptions?.excludeTools?.length ?? 0).toBeGreaterThan(0)
  // The device's daemon still answers: writing the hub's chat here would have thrown outside any reply and stopped it.
  expect(await device.client.send({ type: "session.list" } as never)).toMatchObject({ ok: true })
})

test("a notice for a hub chat needs a run token: a plain sync token is refused naming it", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const token = remoteTokens(hub.dir).create({ name: "plain", sync: true }).token
  const peer = createClient({ name: "plain", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  const refused = await peer.send({ type: "sync.peer", input: { op: "notice", sessionId: seed, text: "hi" } } as never)
  expect(refused).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("--sync --run") } })
  expect(userTexts(events(hub.daemon, seed))).toEqual(["first"])
})

test("a device's notice cannot start a hub chat on an engine remote clients may not run", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  hub.daemon.store.setSessionModel(seed, { model: "acp:helper" } as never)
  const token = remoteTokens(hub.dir).create({ name: "runner", sync: true, run: true } as never).token
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  const refused = await peer.send({ type: "sync.peer", input: { op: "notice", sessionId: seed, text: "run pi for me" } } as never)
  expect(refused).toMatchObject({ ok: false })
  expect(userTexts(events(hub.daemon, seed))).toEqual(["first"])
})

/** A device whose local engine records every turn it runs: a hub chat's turn must never reach it. */
async function deviceCountingTurns(hubDir: string, port: number, here: string, hubFolder: string, dir?: string, roundRequests?: number) {
  const ran: string[] = []
  let threadsPort: ((sessionId: SessionId) => { message(request: { sessionId: string; text: string; elsewhere?: boolean }): Promise<{ ok: boolean; message?: string }> }) | undefined
  const counting = () => ({ ...echo(), async runTurn(input: Parameters<ReturnType<typeof echo>["runTurn"]>[0]) { ran.push((input as { text: string }).text); return echo().runTurn(input) } }) as unknown as EnginePort
  const node = await boot(dir ?? pairDevice(hubDir, port, "laptop", undefined, { run: true, pathMap: [{ from: here, to: hubFolder }] }).dir, {
    sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000, ...(roundRequests ? { roundRequests } : {}) },
    engine: ((context: { threads: typeof threadsPort }) => ((threadsPort = context.threads), counting())) as never,
  })
  return { ...node, ran, threads: (sessionId: SessionId) => threadsPort!(sessionId) }
}

test("hub history keeps the image reference when only the device holds the original PNG", async () => {
  const folder = path.join(tempDir("hubroot"), "app")
  mkdirSync(folder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const id = await newSession(hub.client, folder)
  const original = Buffer.alloc(4096, 5)
  const ref = hub.daemon.store.putBlob(original, "image/png")
  expect((await hub.client.send({ type: "user.submit", sessionId: id, text: "look", attachments: [ref] })).ok).toBe(true)
  await until(() => turnsDone(hub.daemon, id) === 1 && hub.daemon.store.lastTurnStatus(id) === "completed", "image turn")
  const file = hub.daemon.store.blobPath(ref.sha256)
  const restored = Buffer.alloc(2048, 7)
  const hash = (data: Buffer) => new Bun.CryptoHasher("sha256").update(data).digest("hex")
  const body = `${ref.sha256}:${ref.bytes}:${hash(restored)}:${restored.length}:${"b".repeat(64)}`
  writeFileSync(`${file}.mzi.info`, `${body}:${hash(Buffer.from(body))}`)
  writeFileSync(file, restored)
  expect(hub.daemon.store.blobStored(ref.sha256, ref.bytes, true)).toBe(false)
  const port = hub.daemon.remotePort
  if (port === undefined) throw new Error("missing hub port")
  const here = path.join(tempDir("deviceroot"), "app")
  const { dir } = pairDevice(hub.dir, port, "laptop", undefined, { run: true, pathMap: [{ from: here, to: folder }] })
  const local = openStore({ dir })
  try { local.putBlob(original, ref.mime) } finally { local.close() }
  const device = await deviceCountingTurns(hub.dir, port, here, folder, dir)
  await syncNow(device.client)
  sameElsewhere(events(device.daemon, id), hubLast(hub, id))
  expect(device.daemon.store.sessionBlob(id, ref.sha256)?.bytes).toBe(original.length)
  expect(device.daemon.store.readBlob(ref.sha256)).toEqual(original)
})

test("a hub chat whose attachment is missing on the hub is still copied (with a note), and a message to it runs on the hub, never on the device", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  const image = hub.daemon.store.putBlob(new Uint8Array(4096).map((_, i) => i % 13), "image/png")
  expect((await hub.client.send({ type: "user.submit", sessionId: seed, text: "look", attachments: [image] })).ok).toBe(true)
  await until(() => turnsDone(hub.daemon, seed) === 1 && hub.daemon.store.lastTurnStatus(seed) !== "running", "turn with the image")
  rmSync(hub.daemon.store.blobPath(image.sha256))
  const here = path.join(tempDir("deviceroot"), "app")
  const device = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder)
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === seed)).toMatchObject({ state: "ok", note: expect.stringContaining("missing on hub") })
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))

  const local = await newSession(device.client, tempDir("local"))
  expect(await device.client.send({ type: "session.permission.set", sessionId: local, mode: "full" })).toMatchObject({ ok: true })
  await device.threads(local).message({ sessionId: seed, text: "hello from another project", elsewhere: true })
  await until(() => userTexts(events(hub.daemon, seed)).some((text) => text.includes("hello from another project")), "the message ran on the hub")
  expect(device.ran.some((text) => text.includes("hello from another project"))).toBe(false)
})

test("a hub chat whose copy stopped never runs on the device: prompts and messages are refused naming the hub, and the copy resumes on the hub's next change", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  const first = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder)
  await syncNow(first.client)
  expect(first.daemon.store.lastSeq(seed)).toBe(hub.daemon.store.lastSeq(seed))
  await first.stop()
  // A copy error of an earlier round (any but a turn too large to copy) left the copy stopped.
  const db = new Database(path.join(first.dir, "mendd.db"))
  db.query("UPDATE sync_sessions SET state = 'unsyncable', note = 'no such blob on the hub' WHERE session_id = ?").run(seed)
  db.close()
  const device = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder, first.dir)

  const prompt = await device.client.send({ type: "user.submit", sessionId: seed, text: "run here?", attachments: [] })
  expect(prompt).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("runs on hub") } })
  const local = await newSession(device.client, tempDir("local"))
  expect(await device.client.send({ type: "session.permission.set", sessionId: local, mode: "full" })).toMatchObject({ ok: true })
  const sent = await device.threads(local).message({ sessionId: seed, text: "hello from another project", elsewhere: true })
  expect(sent.ok).toBe(false)
  await Bun.sleep(100)
  expect(device.ran).toEqual([])
  expect(userTexts(events(device.daemon, seed))).toEqual(["first"])
  expect(await device.client.send({ type: "session.list" } as never)).toMatchObject({ ok: true })

  // The hub runs another turn: the device copies it and the chat is the hub's again, prompts included.
  await turn(hub, seed, "second")
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === seed)).toMatchObject({ state: "ok" })
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "third", attachments: [] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, seed) === 3, "the prompt ran on the hub")
  expect(device.ran).toEqual([])
})

/** An engine that holds a turn whose prompt says HOLD until `release()`; every other prompt is echoed. */
function holdingEngine() {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const engine = () => ({
    ...echo(),
    async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "agent_message" })
      if (input.text.includes("HOLD")) await gate
      input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text}` })
      return { status: "ok" }
    },
  }) as unknown as EnginePort
  return { engine, release: () => release() }
}

test("a device restarted while a hub chat's turn runs writes nothing to its copy: the hub's end is copied, and the next prompt runs on the hub", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const holding = holdingEngine()
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: holding.engine })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  const first = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder)
  await syncNow(first.client)
  // The hub runs a turn that waits; the device copies it while it runs.
  expect(await hub.client.send({ type: "user.submit", sessionId: seed, text: "HOLD", attachments: [] })).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "running", "the hub's turn runs")
  await until(async () => { await syncNow(first.client); return first.daemon.store.lastTurnStatus(seed) === "running" }, "the copy holds the running turn")
  await first.stop()
  holding.release()
  await until(() => turnsDone(hub.daemon, seed) === 2 && hub.daemon.store.lastTurnStatus(seed) !== "running", "the hub's turn ends")

  const device = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder, first.dir)
  expect(events(device.daemon, seed).filter((event) => event.type === "turn.interrupted")).toEqual([])
  const status = await syncNow(device.client)
  expect(status.sessions.find((session) => session.sessionId === seed)).toMatchObject({ state: "ok" })
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))

  // A prompt typed in the copy after the restart goes to the hub, as before it.
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "after the restart", attachments: [] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, seed) === 3, "the prompt ran on the hub")
  expect(device.ran).toEqual([])
  expect(userTexts(events(hub.daemon, seed))).toEqual(["first", "HOLD", "after the restart"])
}, 30_000)

test("a hub chat whose copy holds events written on the device is refused, and sync repair copies it afresh from the hub without writing the hub", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  const first = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder)
  await syncNow(first.client)
  await first.stop()
  // What an older build left: an event written here past the hub's end, and a copy that stopped on the hub's next event.
  const offline = openStore({ dir: first.dir })
  offline.sessionSink.append({ type: "foreground.state", sessionId: seed, state: "idle" })
  offline.close()
  const db = new Database(path.join(first.dir, "mendd.db"))
  db.query("UPDATE sync_sessions SET state = 'unsyncable', note = 'synced event is not after the stored end' WHERE session_id = ?").run(seed)
  db.close()
  await turn(hub, seed, "second")
  const hubBefore = hubLast(hub, seed)

  const device = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder, first.dir)
  const stuck = await syncNow(device.client)
  expect(stuck.sessions.find((session) => session.sessionId === seed)).toMatchObject({ state: "unsyncable" })
  const refused = await device.client.send({ type: "user.submit", sessionId: seed, text: "run here?", attachments: [] })
  expect(refused).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining(`mendcode sync repair ${seed}`) } })

  // A terminal showing the copy would stop hearing it once it is made again: repair waits until none has it open.
  const viewer = createClient({ socketPath: device.daemon.socketPath, name: "viewer" })
  await viewer.connect()
  await viewer.send({ type: "client.subscribe", sessionId: seed, afterSeq: 0 } as never)
  expect(await control(device.client, "repair", seed)).toMatchObject({ ok: false, error: { message: expect.stringContaining("open in a terminal") } })
  await viewer.send({ type: "client.unsubscribe", sessionId: seed } as never)
  viewer.close()
  expect(await control(device.client, "repair", seed)).toMatchObject({ ok: true, result: { repaired: true, lastSeq: hub.daemon.store.lastSeq(seed) } })
  expect(hubLast(hub, seed)).toEqual(hubBefore)
  sameElsewhere(events(device.daemon, seed), hubBefore)
  expect((await syncNow(device.client)).sessions.find((session) => session.sessionId === seed)).toMatchObject({ state: "ok" })
  // In step again: a second repair has nothing to do, and a prompt runs on the hub.
  expect(await control(device.client, "repair", seed)).toMatchObject({ ok: true, result: { repaired: false } })
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "third", attachments: [] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, seed) === 3, "the prompt ran on the hub")
  expect(device.ran).toEqual([])
  // A session made on the device is not a copy: nothing to repair.
  const local = await newSession(device.client, tempDir("local"))
  expect(await control(device.client, "repair", local)).toMatchObject({ ok: false, error: { message: expect.stringContaining("not a copy") } })
}, 30_000)

test("a session on the device that messages a hub chat gets the answer back as a notice, waits on it and reads it, and the waiting count drops", async () => {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const seed = await newSession(hub.client, hubFolder)
  await turn(hub, seed, "first")
  const here = path.join(tempDir("deviceroot"), "app")
  type Threads = { message(request: { sessionId: string; text: string; elsewhere?: boolean }): Promise<{ ok: boolean; message?: string }>; wait(request: { sessionId: string; timeoutSeconds?: number; elsewhere?: boolean }): Promise<{ ok: boolean; output?: string; message?: string }>; read(request: { sessionId: string }): Promise<{ ok: boolean; output?: string; message?: string }> }
  let threadsPort: ((sessionId: SessionId) => Threads) | undefined
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!, "laptop", undefined, { run: true, pathMap: [{ from: here, to: hubFolder }] }).dir, {
    sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 },
    engine: ((context: { threads: typeof threadsPort }) => ((threadsPort = context.threads), echo())) as never,
  })
  await syncNow(device.client)
  const local = await newSession(device.client, tempDir("local"))
  expect(await device.client.send({ type: "session.permission.set", sessionId: local, mode: "full" })).toMatchObject({ ok: true })
  const replies = () => userTexts(events(device.daemon, local)).filter((text) => text.startsWith("[reply from session"))
  const threads = threadsPort!(local)
  // More messages than the limit of messages waiting for an answer: each answer must free its place.
  for (const index of [1, 2, 3, 4, 5]) {
    const sent = await threads.message({ sessionId: seed, text: `question ${index}`, elsewhere: true })
    expect(sent).toMatchObject({ ok: true })
    await until(async () => { await syncNow(device.client); return replies().length >= index }, `the answer to question ${index} came back as a notice`)
    expect(replies().at(-1)).toContain(`re: [message from session ${local}`)
  }
  const waited = await threads.wait({ sessionId: seed, timeoutSeconds: 5, elsewhere: true })
  expect(waited.output ?? waited.message).not.toContain("still running after")
  expect(waited.output).toContain("state=idle")
  expect(waited.output).toContain("question 5")
  const read = await threads.read({ sessionId: seed })
  expect(read.ok).toBe(true)
  expect(read.output).toContain("question 5")
  // Only a session this one wrote to can be read from another project.
  const stranger = await newSession(device.client, tempDir("stranger"))
  expect((await threadsPort!(stranger).read({ sessionId: seed })).ok).toBe(false)
}, 60_000)

test("a plain sync token cannot run anything on the hub: the refusal names the hub and the way to allow it", async () => {
  const { hub, device, here, seed } = await runPair({ run: false })
  const created = await device.client.send({ type: "session.create", directory: here, reuseEmpty: true })
  expect(created).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("--sync --run") } })
  const refused = await device.client.send({ type: "user.submit", sessionId: seed, text: "here", attachments: [] })
  expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining("owned by hub") } })
  expect(turnsDone(hub.daemon, seed)).toBe(1)
})

test("a run token runs turns and the chat's own state and nothing else: no shell, files, settings, sub-agents, attachments or folders outside the hub's projects", async () => {
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: scripted })
  const folder = tempDir("project")
  const id = await newSession(hub.client, folder)
  const token = remoteTokens(hub.dir).create({ name: "runner", sync: true, run: true }).token
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  const refused = (message: string) => ({ ok: false, error: { code: "forbidden", message: expect.stringContaining(message) } })
  expect(await peer.send({ type: "settings.get" } as never)).toMatchObject(refused("--sync --run"))
  // The mode of one of its chats is the chat's own state, set directly; the launch card of a session's shell is not a device's.
  expect(await peer.send({ type: "session.permission.set", sessionId: id, mode: "full" } as never)).toMatchObject({ ok: true })
  expect(hub.daemon.store.permissionModeOf(id)).toBe("full")
  expect(await peer.send({ type: "session.permission.set", sessionId: id, mode: "full", launch: { text: "x", images: 0 } } as never)).toMatchObject(refused("directly"))
  expect(await peer.send({ type: "session.list", limit: 5 })).toMatchObject(refused("--sync --run"))
  expect(await peer.send({ type: "session.create", directory: folder, parentId: id })).toMatchObject(refused("no parent"))
  expect(await peer.send({ type: "session.create", directory: folder, agent: "build" })).toMatchObject(refused("no parent"))
  expect(await peer.send({ type: "session.create", directory: tempDir("elsewhere") })).toMatchObject(refused("not a project"))
  expect(await peer.send({ type: "session.create", directory: path.join(folder, "missing") })).toMatchObject(refused("not a project"))
  expect(await peer.send({ type: "user.submit", sessionId: id, text: "x", attachments: [{ sha256: "a".repeat(64), bytes: 1, mime: "text/plain" }] } as never)).toMatchObject(refused("not uploaded first"))
  // Pasted images and text ride with the prompt, but only once the device uploaded them: no file may be written here by a run token's file-put without it either.
  expect(await peer.send({ type: "sync.peer", input: { op: "file-put", sessionId: id, name: "a.txt", size: 1, offset: 0, data: "eA==" } } as never)).toMatchObject({ ok: true })
  expect(await peer.send({ type: "user.submit", sessionId: "ses_01M8C6XPXJAV89A3" as SessionId, text: "x", attachments: [] })).toMatchObject(refused("no such chat"))
  expect(await peer.send({ type: "request.resolve", sessionId: id, requestId: createIdFactory()("request"), decision: { kind: "approve", scope: "once", remember: { level: "user" } } } as never)).toMatchObject(refused("cannot save rules"))
  // What it may do: start a chat in a known folder, prompt it, and the hub's own turn runs.
  const made = await peer.send({ type: "session.create", directory: folder })
  expect(made).toMatchObject({ ok: true })
  const mine = (made as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(await peer.send({ type: "user.submit", sessionId: mine, text: "run", attachments: [] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, mine) === 1, "the hub ran the prompt")
})

test("with the hub unreachable, a chat in the hub's folder is refused saying the hub is not connected", async () => {
  const { hub, device, here } = await runPair({ run: true })
  await hub.stop()
  const created = await device.client.send({ type: "session.create", directory: here, reuseEmpty: true })
  expect(created).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("hub is not connected") } })
})

test("a mode picked on a device for a hub chat is the hub's mode, never a local one; a device's own default does not change it; a mode change with the hub away is held and said so, not lost", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  // The device's own default is for chats started here: setting it changes nothing of the hub's chat.
  const before = hub.daemon.store.permissionModeOf(seed)
  expect(await device.client.send({ type: "settings.set", patch: { defaultPermission: "full" } } as never)).toMatchObject({ ok: true })
  expect(hub.daemon.store.permissionModeOf(seed)).toBe(before)
  // The picker's 4th entry (ask, smart, edits, full) is the host's full, and the device's copy never holds a mode of its own.
  expect(await device.client.send({ type: "session.permission.set", sessionId: seed, mode: "full" })).toMatchObject({ ok: true })
  expect(hub.daemon.store.permissionModeOf(seed)).toBe("full")
  await until(() => modeShown(device.daemon, seed) === "full", "the device shows the hub's full")
  expect(device.daemon.store.permissionModeOf(seed)).not.toBe("full")
  // With the hub away the reply says the change is held, and the hub's mode is untouched.
  await hub.stop()
  expect(await device.client.send({ type: "session.permission.set", sessionId: seed, mode: "ask" })).toMatchObject({ ok: true, result: { held: true } })
  expect(modeShown(device.daemon, seed)).toBe("full")
})

/** A hub folder with subfolders, files and a hidden folder, under the pair's hub project. */
function seedHubFolders(hubFolder: string) {
  for (const name of ["alpha", "beta", ".hidden"]) mkdirSync(path.join(hubFolder, name), { recursive: true })
  mkdirSync(path.join(hubFolder, "alpha", "deep"), { recursive: true })
  writeFileSync(path.join(hubFolder, "file.txt"), "x")
}
const hubFolderOf = (hub: { daemon: Daemon }, id: SessionId) => hub.daemon.store.sessionDirectory(id)!

test("the folders of a chat that runs on the hub are listed by the hub, names only, and /cd changes the hub's chat and the mirror follows", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  const hubFolder = hubFolderOf(hub, seed)
  seedHubFolders(hubFolder)
  const listed = await device.client.send({ type: "session.dirs", sessionId: seed, path: "." })
  expect(listed).toMatchObject({ ok: true, result: { names: [".hidden", "alpha", "beta"], truncated: false } })
  expect(await device.client.send({ type: "session.dirs", sessionId: seed, path: "alpha/" })).toMatchObject({ ok: true, result: { names: ["deep"] } })
  const moved = await device.client.send({ type: "session.cd", sessionId: seed, path: "alpha" })
  expect(moved).toMatchObject({ ok: true, result: { directory: path.join(hubFolder, "alpha") } })
  expect(hub.daemon.store.sessionDirectory(seed)).toBe(path.join(hubFolder, "alpha"))
  await until(() => events(device.daemon, seed).some((event) => event.type === "session.workspace.changed"), "the mirror got the new folder")
  expect(device.daemon.store.sessionDirectory(seed)).not.toBe(path.join(hubFolder, "alpha")) // mapped through the device's path rule or kept as the hub's path, never a local folder
  expect(events(device.daemon, seed).filter((event) => event.type === "session.workspace.changed")).toHaveLength(1)
})

test("a run token lists and enters only folders inside the hub's projects, and says when a folder does not exist or the hub is unreachable", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  const hubFolder = hubFolderOf(hub, seed)
  seedHubFolders(hubFolder)
  const outside = tempDir("elsewhere")
  const refused = (message: string) => ({ ok: false, error: { code: "forbidden", message: expect.stringContaining(message) } })
  expect(await device.client.send({ type: "session.dirs", sessionId: seed, path: outside })).toMatchObject(refused("not a project"))
  expect(await device.client.send({ type: "session.dirs", sessionId: seed, path: "../.." })).toMatchObject(refused("not a project"))
  expect(await device.client.send({ type: "session.cd", sessionId: seed, path: outside })).toMatchObject(refused("not a project"))
  expect(await device.client.send({ type: "session.cd", sessionId: seed, path: "~" })).toMatchObject(refused("not a project"))
  expect(await device.client.send({ type: "session.cd", sessionId: seed, path: "nope" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such directory") } })
  expect(await device.client.send({ type: "session.cd", sessionId: seed, path: "file.txt" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such directory") } })
  expect(hub.daemon.store.sessionDirectory(seed)).toBe(hubFolder)
  await hub.stop()
  expect(await device.client.send({ type: "session.dirs", sessionId: seed, path: "." })).toMatchObject({ ok: false, error: { message: expect.stringContaining("hub is not connected") } })
  expect(await device.client.send({ type: "session.cd", sessionId: seed, path: "alpha" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("hub is not connected") } })
})

test("a plain sync token, or a hub that does not know the folder commands, gets one message naming the run token and the hub update for /cd and completion", async () => {
  const plain = await runPair({ run: false })
  seedHubFolders(hubFolderOf(plain.hub, plain.seed))
  const reply = await plain.device.client.send({ type: "session.cd", sessionId: plain.seed, path: "alpha" })
  const message = reply.ok ? "" : reply.error.message
  expect(message).toContain("older MendCode")
  expect(message).toContain("--sync --run")
  expect(plain.hub.daemon.store.sessionDirectory(plain.seed)).toBe(hubFolderOf(plain.hub, plain.seed))
  expect(await plain.device.client.send({ type: "session.dirs", sessionId: plain.seed, path: "." })).toMatchObject({ ok: false, error: { message: expect.stringContaining("older MendCode") } })
})

test("an older hub's answers to the folder commands are told apart from the hub's own refusals", () => {
  expect(hubLacksFolders({ code: "forbidden", message: "[SYNC]: a sync token only syncs sessions; to run turns on this machine from a device, make the token with `remote token create --sync --run`" })).toBe(true)
  expect(hubLacksFolders({ code: "invalid_command", message: "Invalid input" })).toBe(true)
  expect(hubLacksFolders({ code: "invalid_command", message: "[DAEMON]: No such directory" })).toBe(false)
  expect(hubLacksFolders({ code: "forbidden", message: "[SYNC]: that folder is not a project of this machine" })).toBe(false)
  expect(hubLacksFolders({ code: "busy", message: "[DAEMON]: Session or child is busy" })).toBe(false)
})

test("a chat the hub owns says so in the device's list (the hub's name and its real folder), shows the hub turn's running and waiting states, and runs nothing in the mapped local folder", async () => {
  const { hub, device, here, hubFolder, seed } = await runPair({ run: true })
  const listed = async () => {
    const reply = await device.client.send({ type: "session.list", limit: 50 })
    return (reply as unknown as { result: { sessions: Array<{ sessionId: string; directory: string; state: string; hub?: string; hubDirectory?: string }> } }).result.sessions.find((session) => session.sessionId === seed)!
  }
  // The folder is the mapped one; the hub's own folder and its name travel with the summary, and the hub's own list has neither.
  expect(await listed()).toMatchObject({ directory: here, hub: "hub", hubDirectory: hubFolder, state: "idle" })
  const onHub = (await hub.client.send({ type: "session.list", limit: 50 }) as unknown as { result: { sessions: Array<{ sessionId: string; hub?: string }> } }).result.sessions.find((session) => session.sessionId === seed)!
  expect(onHub.hub).toBeUndefined()
  // An approval the hub waits on shows as waiting here, a running hub turn as generating, and both end as idle.
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(async () => (await listed()).state === "waiting_approval", "the hub's approval shows as waiting in the device's list")
  expect(await listed()).toMatchObject({ pendingKind: "approval", pending: expect.any(String) })
  const request = events(device.daemon, seed).find((event) => event.type === "server.request") as Extract<SessionEvent, { type: "server.request" }>
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: request.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(async () => texts(events(device.daemon, seed)).includes("re: ask first (approve)") && (await listed()).state === "idle", "the settled chat is idle")
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "wait forever", attachments: [] })).toMatchObject({ ok: true })
  await until(async () => (await listed()).state === "generating", "the hub's running turn shows as generating")
  const started = events(device.daemon, seed).filter((event) => event.type === "turn.started").at(-1) as Extract<SessionEvent, { type: "turn.started" }>
  await device.client.send({ type: "turn.cancel", sessionId: seed, turnId: started.turnId })
  await until(async () => (await listed()).state === "idle", "the cancelled turn is idle")
  // The live copy of the hub's events names the folder from this machine's side; the label keeps the hub's own.
  expect(await listed()).toMatchObject({ hub: "hub", hubDirectory: hubFolder })
  // The prompts ran on the hub, and the mapped folder was never used: it does not even exist here.
  expect(turnsDone(hub.daemon, seed)).toBeGreaterThanOrEqual(2)
  expect(existsSync(here)).toBe(false)
})

test("a copy made before the hub's folder was kept gets it from the hub's change feed on the next round, without copying its events again", async () => {
  const { device, hubFolder, seed } = await runPair({ run: false })
  const listed = async (node: { client: Client }) => ((await node.client.send({ type: "session.list", limit: 50 })) as unknown as { result: { sessions: Array<{ sessionId: string; hub?: string; hubDirectory?: string }> } }).result.sessions.find((session) => session.sessionId === seed)!
  expect(await listed(device)).toMatchObject({ hub: "hub", hubDirectory: hubFolder })
  const stored = events(device.daemon, seed).length
  // The row as an older build left it: mirrored, with no folder of the hub's.
  const dir = device.dir
  await device.stop()
  const db = new Database(path.join(dir, "mendd.db"))
  db.run("UPDATE sync_sessions SET hub_dir = '' WHERE session_id = ?", [seed])
  db.close()
  const restarted = await startDevice(dir)
  expect(await listed(restarted)).toMatchObject({ hub: "hub" })
  expect((await listed(restarted)).hubDirectory).toBeUndefined()
  await syncNow(restarted.client)
  expect(await listed(restarted)).toMatchObject({ hub: "hub", hubDirectory: hubFolder })
  expect(events(restarted.daemon, seed).length).toBe(stored)
})

/** Bytes of a PNG header that the attachment check accepts. */
const PNG = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300_000, 7)])

test("a prompt with images and pasted text sent to a chat the hub owns reaches the hub with its attachments and runs there like a text prompt", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  const png = PNG()
  const stored = await device.client.send({ type: "attachment.put", name: "shot.png", data: Buffer.from(png.subarray(0, 120_000)).toString("base64") } as never)
  expect(stored).toMatchObject({ ok: true })
  // A bigger one than a frame carries: the whole file is made on the device, then uploaded in chunks.
  const big = Buffer.concat([png, Buffer.alloc(900_000, 3)])
  const first = (stored as unknown as { result: { attachment: { sha256: string; bytes: number; mime: string } } }).result.attachment
  const bigRef = device.daemon.store.putBlob(big, "image/png")
  const sent = await device.client.send({ type: "user.submit", sessionId: seed, text: "see [Image #1] and [Image #2]", attachments: [{ ...first, name: "shot.png" }, { ...bigRef, name: "big.png" }] } as never)
  expect(sent).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, seed) === 2, "the hub ran the prompt with its images", 4_000)
  const queued = events(hub.daemon, seed).filter((event): event is Extract<SessionEvent, { type: "queue.added" }> => event.type === "queue.added").at(-1)!
  expect(queued.attachments.map((ref) => ref.sha256)).toEqual([first.sha256, bigRef.sha256])
  expect(Buffer.from(hub.daemon.store.readBlob(bigRef.sha256)).equals(big)).toBe(true)
  await until(() => texts(events(device.daemon, seed)).some((text) => text.startsWith("re: see [Image #1]")), "the reply reached the device")
  sameElsewhere(events(device.daemon, seed), hubLast(hub, seed))
})

test("a file attached to a prompt of a hub chat is copied in pieces to the hub's uploads folder for that chat; a local chat keeps the file where it is", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  const source = tempDir("files")
  const file = path.join(source, "board.excalidraw")
  const body = Buffer.alloc(700_000)
  for (let i = 0; i < body.length; i++) body[i] = i % 251
  writeFileSync(file, body)
  const copied = await device.client.send({ type: "attachment.upload", sessionId: seed, path: file } as never)
  expect(copied).toMatchObject({ ok: true, result: { copied: true, size: body.length } })
  const hubPath = (copied as unknown as { result: { path: string } }).result.path
  expect(hubPath).toBe(path.join(hub.dir, "uploads", seed, "board.excalidraw"))
  expect(Buffer.from(await Bun.file(hubPath).arrayBuffer()).equals(body)).toBe(true)
  // The same name again keeps the first file for the message that named it.
  const again = await device.client.send({ type: "attachment.upload", sessionId: seed, path: file } as never)
  expect((again as unknown as { result: { path: string } }).result.path).toBe(path.join(hub.dir, "uploads", seed, "board-2.excalidraw"))
  expect(await Bun.file(hubPath).exists()).toBe(true)
  expect(readdirSync(path.join(hub.dir, "uploads", seed)).filter((entry) => entry.endsWith(".part"))).toEqual([])
  // The prompt then tells the hub's model the path there.
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: `read ${hubPath}`, attachments: [] })).toMatchObject({ ok: true })
  await until(() => turnsDone(hub.daemon, seed) === 2, "the hub ran the prompt")
  // A chat of this machine uses the file where it is.
  const local = await newSession(device.client, tempDir("localproject"))
  expect(await device.client.send({ type: "attachment.upload", sessionId: local, path: file } as never)).toMatchObject({ ok: true, result: { path: file, copied: false } })
  // Not a file, and a file over the limit, are said plainly.
  expect(await device.client.send({ type: "attachment.upload", sessionId: seed, path: source } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("not a file") } })
  // Deleting the chat takes its uploads with it.
  expect(await hub.client.send({ type: "session.delete", sessionId: seed } as never)).toMatchObject({ ok: true })
  await until(() => !existsSync(path.join(hub.dir, "uploads", seed)), "the uploads of the deleted chat were removed")
})

test("copying a file to the hub needs a run or full token, stays inside the chat's folder and refuses a file over 100 MB", async () => {
  const { hub, seed } = await runPair({ run: false })
  const plain = createClient({ name: "plain", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "plain", sync: true }).token }, reconnect: false })
  await plain.connect()
  cleanups.push(() => plain.close())
  expect(await plain.send({ type: "sync.peer", input: { op: "file-put", sessionId: seed, name: "a.txt", size: 1, offset: 0, data: "eA==" } } as never)).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("--sync --run") } })
  const full = createClient({ name: "full", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "full" }).token }, reconnect: false })
  await full.connect()
  cleanups.push(() => full.close())
  // A name with folders in it lands inside the chat's folder, never outside it.
  const stored = await full.send({ type: "sync.peer", input: { op: "file-put", sessionId: seed, name: "../../escape.txt", size: 1, offset: 0, data: "eA==" } } as never)
  expect(stored).toMatchObject({ ok: true, result: { stored: true, path: path.join(hub.dir, "uploads", seed, "escape.txt") } })
  expect(await full.send({ type: "sync.peer", input: { op: "file-put", sessionId: seed, name: "huge.bin", size: 100 * 1024 * 1024 + 1, offset: 0, data: "eA==" } } as never)).toMatchObject({ ok: false })
  expect(await full.send({ type: "sync.peer", input: { op: "file-put", sessionId: seed, name: "late.bin", size: 5, offset: 3, data: "eA==" } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("out of order") } })
})

test("a device browses the hub's folders with no chat open, and starts a chat in one of them by naming it as the hub's own, with `~` and `..` read on the hub", async () => {
  const { hub, device, seed, hubFolder } = await runPair({ run: true })
  seedHubFolders(hubFolder)
  expect(await device.client.send({ type: "session.dirs", path: hubFolder })).toMatchObject({ ok: true, result: { directory: hubFolder, names: [".hidden", "alpha", "beta"] } })
  expect(await device.client.send({ type: "session.dirs", path: path.join(hubFolder, "alpha", "..") })).toMatchObject({ ok: true, result: { directory: hubFolder } })
  const outside = tempDir("elsewhere")
  expect(await device.client.send({ type: "session.dirs", path: outside })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("not a project") } })
  // A folder of the hub that no local rule maps: the chat is made there, runs there, and the mirror follows.
  const created = await device.client.send({ type: "session.create", directory: path.join(hubFolder, "alpha"), hub: true })
  expect(created).toMatchObject({ ok: true })
  const id = (created as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(hub.daemon.store.sessionDirectory(id)).toBe(path.join(hubFolder, "alpha"))
  expect(device.daemon.store.hasSession(id)).toBe(true)
  // A folder the hub does not have is refused before any chat exists, naming the folder problem.
  const before = hub.daemon.store.listSessions({ limit: 50, roots: true, archived: true }).length
  expect(await device.client.send({ type: "session.create", directory: path.join(hubFolder, "missing"), hub: true })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such directory") } })
  expect(hub.daemon.store.listSessions({ limit: 50, roots: true, archived: true }).length).toBe(before)
})

test("a chat started on the hub may name a model, which the hub checks against its own list, and a device changes the model of one hub chat but never the hub's defaults", async () => {
  const { hub, device, seed, hubFolder } = await runPair({ run: true })
  const folder = path.join(hubFolder, "alpha")
  seedHubFolders(hubFolder)
  const before = hub.daemon.store.listSessions({ limit: 50, roots: true, archived: true }).length
  const refused = await device.client.send({ type: "session.create", directory: folder, hub: true, choice: { model: "no-such/model" } })
  expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining("model") } })
  expect(JSON.stringify(refused)).not.toMatch(/only syncs|no parent, agent/)
  expect(hub.daemon.store.listSessions({ limit: 50, roots: true, archived: true }).length).toBe(before)
  // The model of the hub's chat, from the device: the hub answers (here it has no such model); the defaults are never reachable.
  const set = await device.client.send({ type: "session.model.set", sessionId: seed, choice: { model: "no-such/model" } })
  expect(set).toMatchObject({ ok: false })
  expect(JSON.stringify(set)).not.toContain("only syncs")
  expect(await device.client.send({ type: "session.model.set", choice: { model: "no-such/model" } } as never)).toMatchObject({ ok: false })
  expect(hub.daemon.store.sessionModel(seed)).toBeUndefined()
})

test("a device reads the model list of a hub chat from the hub, so the model shown is the one the hub runs, and a plain token keeps its own list", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  hub.daemon.store.setSessionModel(seed, { model: "hub-model", effort: "high" })
  const listed = await device.client.send({ type: "models.list", sessionId: seed })
  expect(listed).toMatchObject({ ok: true, result: { session: { model: "hub-model", effort: "high" } } })
  // The defaults of the hub are not a device's to read: a list with no chat stays this machine's own.
  const own = await device.client.send({ type: "models.list" })
  expect(own).toMatchObject({ ok: true })
  expect((own as { result?: { session?: unknown } }).result?.session).toBeUndefined()
  const plain = await runPair({ run: false })
  plain.hub.daemon.store.setSessionModel(plain.seed, { model: "hub-model" })
  const fallback = await plain.device.client.send({ type: "models.list", sessionId: plain.seed })
  expect(fallback).toMatchObject({ ok: true })
  expect((fallback as { result?: { session?: unknown } }).result?.session).toBeUndefined()
})

test("starting on the hub or browsing its folders with a plain sync token names the run token, and with sync off asks for sync first", async () => {
  const { hub, device, hubFolder } = await runPair({ run: false })
  expect(await device.client.send({ type: "session.dirs", path: hubFolder })).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  expect(await device.client.send({ type: "session.create", directory: hubFolder, hub: true })).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  expect(hub.daemon.store.listSessions({ limit: 50, roots: true, archived: true }).filter((session) => session.directory === hubFolder)).toHaveLength(1)
  const alone = await boot(tempDir("alone"))
  expect(await alone.client.send({ type: "session.dirs", path: "/tmp" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("mendcode sync enable") } })
})

test("a polled tail of several large chats answers within one frame and the rest on the next ask", async () => {
  const hub = await startHub()
  const folder = tempDir("hubfolder")
  const ids: SessionId[] = []
  for (const label of ["a", "b", "c"]) {
    const id = await newSession(hub.client, folder)
    for (let n = 0; n < 3; n++) expect(await turn(hub, id, `${label}${n} ${"x".repeat(60_000)}`)).toMatchObject({ ok: true })
    ids.push(id)
  }
  const sync = createClient({ name: "dev", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "dev", sync: true }).token }, reconnect: false })
  await sync.connect()
  cleanups.push(() => sync.close())
  const cursors = new Map(ids.map((id) => [id, 0]))
  const seen = new Set<string>()
  for (let ask = 0; ask < 60 && seen.size < ids.length; ask++) {
    const reply = await sync.send({ type: "sync.peer", input: { op: "tail", sessions: [...cursors].map(([sessionId, after]) => ({ sessionId, after })), waitMs: 0 } } as never)
    expect(reply.ok).toBe(true)
    const pages = (reply.ok ? reply.result?.sessions : []) as Array<{ sessionId: SessionId; events: Array<{ seq: number }>; hasMore: boolean }>
    expect(pages.length).toBeGreaterThan(0)
    for (const page of pages) { cursors.set(page.sessionId, page.events.at(-1)!.seq); if (!page.hasMore) seen.add(page.sessionId) }
  }
  expect(seen.size).toBe(ids.length)
}, 60_000)

type DeviceThreads = {
  list(limit?: number, where?: Record<string, unknown>): { ok: boolean; output?: string; message?: string }
  message(request: { sessionId: string; text: string; elsewhere?: boolean }): Promise<{ ok: boolean; output?: string; message?: string }>
  wait(request: { sessionId: string; timeoutSeconds?: number; elsewhere?: boolean }): Promise<{ ok: boolean; output?: string; message?: string }>
  read(request: { sessionId: string }): { ok: boolean; output?: string; message?: string } | Promise<{ ok: boolean; output?: string; message?: string }>
  projectOf?(ref: string): string | undefined
}
/** A hub whose sessions use `threads`, and a plain-token device holding one session of its own (a Mac's, as far as the hub is concerned). */
async function hubAndDevice(deviceEngine: () => EnginePort) {
  let hubThreads: ((sessionId: SessionId) => DeviceThreads) | undefined
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS }, engine: ((context: { threads: typeof hubThreads }) => ((hubThreads = context.threads), echo())) as never })
  const deviceFolder = path.join(tempDir("deviceroot"), "studio")
  mkdirSync(deviceFolder, { recursive: true })
  const device = await boot(pairDevice(hub.dir, hub.daemon.remotePort!, "laptop").dir, { sync: { tickMs: 600_000, leaseMs: LEASE_MS, idleReleaseMs: 600_000 }, engine: deviceEngine as never })
  const mac = await newSession(device.client, deviceFolder)
  expect(await device.client.send({ type: "session.permission.set", sessionId: mac, mode: "full" })).toMatchObject({ ok: true })
  expect(await turn(device, mac, "first thing here")).toMatchObject({ ok: true })
  const sender = await newSession(hub.client, hubFolder)
  expect(await turn(hub, sender, "first")).toMatchObject({ ok: true })
  const threads = hubThreads!(sender)
  await syncNow(device.client)
  await until(() => threads.list().output?.includes("@laptop") === true, "the hub lists the device's session")
  return { hub, hubFolder, device, mac, sender, threads, threadsOf: (sessionId: SessionId) => hubThreads!(sessionId), setSenderMode: (mode: string) => hub.client.send({ type: "session.permission.set", sessionId: sender, mode } as never) }
}
const hubNotices = (hub: { daemon: Daemon }, sender: SessionId) => userTexts(events(hub.daemon, sender)).filter((text) => text.startsWith("[reply from session"))

test("a session on the hub lists a connected device's sessions marked with the device, messages one, and its answer comes back as a notice", async () => {
  const { hub, device, mac, sender, threads, setSenderMode } = await hubAndDevice(echo)
  const listed = threads.list().output!
  expect(listed).toContain("Sessions on connected devices")
  expect(listed).toContain("@laptop")
  expect(listed).toContain("studio")
  expect(listed).toContain(mac.slice(-8))
  // The device's list is its own; its transcript is not on the hub.
  expect(hub.daemon.store.hasSession(mac)).toBe(false)
  // Another machine's session needs the user's approval for each message, and the message never reaches a session above the sender's mode.
  expect(threads.projectOf?.(mac)).toContain("laptop")
  const refused = await threads.message({ sessionId: mac, text: "help me", elsewhere: true })
  expect(refused.ok).toBe(false)
  expect(refused.message).toContain("more authority")
  expect(userTexts(events(device.daemon, mac)).some((text) => text.includes("help me"))).toBe(false)
  expect(await setSenderMode("full")).toMatchObject({ ok: true })
  const sent = await threads.message({ sessionId: mac.slice(-8), text: "help me with the sensor", elsewhere: true })
  expect(sent.ok).toBe(true)
  await until(() => userTexts(events(device.daemon, mac)).some((text) => text.startsWith(`[message from session ${sender}`) && text.includes("help me with the sensor") && text.includes("on another machine")), "the message reached the device's session")
  await until(() => hubNotices(hub, sender).length === 1, "the answer came back to the hub's session")
  expect(hubNotices(hub, sender)[0]).toContain(`[reply from session ${mac}`)
  expect(hubNotices(hub, sender)[0]).toContain("on another machine")
  expect(hubNotices(hub, sender)[0]).toContain("re: [message from session")
  const waited = await threads.wait({ sessionId: mac, timeoutSeconds: 5, elsewhere: true })
  expect(waited.output).toContain("help me with the sensor")
  expect((await threads.read({ sessionId: mac })).output).toContain("Its history stays on laptop")
}, 60_000)

test("a device session's answer belongs to the hub session that wrote to it: another session of the hub reads none of it", async () => {
  const { hub, hubFolder, mac, sender, threads, threadsOf, setSenderMode } = await hubAndDevice(echo)
  expect(await setSenderMode("full")).toMatchObject({ ok: true })
  expect((await threads.message({ sessionId: mac, text: "private question", elsewhere: true })).ok).toBe(true)
  await until(() => hubNotices(hub, sender).length === 1, "the answer came back to the writer")
  expect((await threads.read({ sessionId: mac })).output).toContain("private question")
  const other = await newSession(hub.client, hubFolder)
  expect(await turn(hub, other, "first")).toMatchObject({ ok: true })
  const read = (await threadsOf(other).read({ sessionId: mac })).output ?? ""
  expect(read).toContain("(no answer yet)")
  expect(read).not.toContain("private question")
}, 60_000)

test("messages to a device keep the limits of local ones: three wait at once, a retry is not blocked after the answers, and a device that is away says so", async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const holding = () => ({
    ...echo(),
    async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "agent_message" })
      if (input.text.includes("HOLD")) await gate
      input.emit({ type: "item.completed", itemId, status: "ok", text: "done" })
      return { status: "ok" }
    },
  }) as unknown as EnginePort
  const { hub, device, mac, sender, threads, setSenderMode } = await hubAndDevice(holding)
  expect(await setSenderMode("full")).toMatchObject({ ok: true })
  for (const index of [1, 2, 3]) expect(await threads.message({ sessionId: mac, text: `HOLD ${index}`, elsewhere: true })).toMatchObject({ ok: true })
  const fourth = await threads.message({ sessionId: mac, text: "HOLD 4", elsewhere: true })
  expect(fourth.ok).toBe(false)
  expect(fourth.message).toContain("3 messages are already waiting")
  release()
  await until(() => hubNotices(hub, sender).length === 3, "the three answers came back")
  expect(await threads.message({ sessionId: mac, text: "after", elsewhere: true })).toMatchObject({ ok: true })
  await until(() => hubNotices(hub, sender).length === 4, "a message after the answers goes through")
  // The device leaves: its sessions are no longer listed and a message to one is refused.
  await device.stop()
  await until(() => threads.list().output?.includes("@laptop") === false, "the hub forgets the device that left", 15_000)
  expect((await threads.message({ sessionId: mac, text: "anyone?", elsewhere: true })).ok).toBe(false)
}, 60_000)

/** The last mode a chat's own events say it is in, as a terminal shows it. */
const modeShown = (daemon: Daemon, id: SessionId) => (events(daemon, id).filter((event) => event.type === "session.permission").at(-1) as Extract<SessionEvent, { type: "session.permission" }> | undefined)?.mode

test("the mode, grants, goal, undo, fork and model roles of a mirrored hub chat are changed on the hub, and the device shows the hub's state afterwards", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  // The permission mode (the Permissions screen's 1-4): set on the hub, shown here through the mirror, never written to this machine's copy.
  for (const mode of ["full", "plan", "smart", "edits"] as const) {
    expect(await device.client.send({ type: "session.permission.set", sessionId: seed, mode })).toMatchObject({ ok: true })
    expect(hub.daemon.store.permissionModeOf(seed)).toBe(mode)
    await until(() => modeShown(device.daemon, seed) === mode, `the device shows ${mode}`)
  }
  expect(device.daemon.store.permissionModeOf(seed)).not.toBe("plan")

  // Session grants live on the hub: the device lists, revokes and reads their history from it.
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask grant", attachments: [] })).toMatchObject({ ok: true })
  await until(() => events(device.daemon, seed).some((event) => event.type === "server.request"), "the approval reached the device")
  const request = events(device.daemon, seed).find((event) => event.type === "server.request") as Extract<SessionEvent, { type: "server.request" }>
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: request.requestId, decision: { kind: "approve", scope: "session" } })).toMatchObject({ ok: true })
  await until(() => texts(events(hub.daemon, seed)).includes("re: ask grant (approve)"), "the approved turn finished")
  const onHub = await hub.client.send({ type: "permissions.list", sessionId: seed })
  const grants = (onHub as unknown as { result: { grants: Array<{ grantId: string }> } }).result.grants
  expect(grants.length).toBeGreaterThan(0)
  expect(await device.client.send({ type: "permissions.list", sessionId: seed })).toMatchObject({ ok: true, result: { grants } })
  expect(await device.client.send({ type: "permissions.history", sessionId: seed })).toMatchObject({ ok: true })
  expect(await device.client.send({ type: "permissions.revoke", sessionId: seed, grantId: grants[0]!.grantId })).toMatchObject({ ok: true, result: { revoked: 1 } })
  expect(await device.client.send({ type: "permissions.list", sessionId: seed })).toMatchObject({ ok: true, result: { grants: [] } })
  expect(await hub.client.send({ type: "permissions.list", sessionId: seed })).toMatchObject({ ok: true, result: { grants: [] } })
  // The hub's refusal comes back to where the user acted.
  expect(await device.client.send({ type: "permissions.revoke", sessionId: seed, grantId: "nope" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such grant") } })

  // The goal is the chat's: set, paused and cleared on the hub, and the change comes back as the chat's own event.
  expect(await device.client.send({ type: "goal.set", sessionId: seed, objective: "ship it" })).toMatchObject({ ok: true })
  expect(events(hub.daemon, seed).some((event) => event.type === "goal.changed")).toBe(true)
  await until(() => events(device.daemon, seed).some((event) => event.type === "goal.changed"), "the goal reached the device")
  expect(await device.client.send({ type: "goal.update", sessionId: seed, status: "paused" })).toMatchObject({ ok: true })
  expect(await device.client.send({ type: "goal.clear", sessionId: seed })).toMatchObject({ ok: true })

  // Undo and redo run on the hub, which owns the files they restore; the answer is the hub's.
  const undone = await device.client.send({ type: "session.undo", sessionId: seed })
  expect(undone).toMatchObject({ ok: true })
  expect(await hub.client.send({ type: "session.redo", sessionId: seed })).toMatchObject({ ok: true })
  expect(await device.client.send({ type: "session.redo", sessionId: seed })).toMatchObject({ ok: false, error: { message: expect.stringContaining("nothing to redo") } })

  // A fork is made on the hub and copied here before the answer, so it opens at once.
  const forked = await device.client.send({ type: "session.fork", sessionId: seed })
  expect(forked).toMatchObject({ ok: true })
  const child = (forked as unknown as { result: { sessionId: SessionId } }).result.sessionId
  expect(hub.daemon.store.hasSession(child)).toBe(true)
  expect(device.daemon.store.hasSession(child)).toBe(true)

  // The model roles (the reviewer of the Permissions screen) are the hub's: the page names the chat, and nothing else of the settings goes.
  const roles = { permissionReviewer: { model: "fake/reviewer" } }
  expect(await device.client.send({ type: "settings.set", sessionId: seed, patch: { models: roles } } as never)).toMatchObject({ ok: true })
  expect(hub.daemon.store.settings.get().models).toMatchObject(roles)
  expect(device.daemon.store.settings.get().models).toBeUndefined()
  expect(await device.client.send({ type: "settings.set", sessionId: seed, patch: { theme: "x" } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("only the model roles") } })
})

test("what a device is not trusted with, or would only change on its own copy, is refused with the reason and the hub's name, never the generic notice", async () => {
  const { device, seed } = await runPair({ run: true })
  const samples = hubSamples(seed)
  expect(HUB_KINDS.refused.length).toBeGreaterThan(5)
  for (const type of HUB_KINDS.refused) {
    const reply = await device.client.send(samples[type] as never)
    expect(reply).toMatchObject({ ok: false, error: { code: "forbidden" } })
    const message = (reply as unknown as { error: { message: string } }).error.message
    expect(message).toContain("hub")
    expect(message).not.toContain("continue it there")
    expect(message).not.toContain("sync take")
  }
  // What the hub's run token does not allow comes back in the hub's words, where the user acted.
  const refused = async (command: Record<string, unknown>, text: string) => expect(await device.client.send(command as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining(text) } })
  await refused({ type: "session.permission.set", sessionId: seed, mode: "full", launch: { text: "go", images: 0 } }, "sets the mode of a chat on this machine directly")
  await refused({ type: "session.run.configure", sessionId: seed, addDirs: ["/tmp"] }, "extra folders and system prompts")
  await refused({ type: "session.run.configure", sessionId: seed, systemPrompt: "x" }, "extra folders and system prompts")
  await refused({ type: "session.context-window", sessionId: seed, tokens: 50_000, always: true }, "default for every chat")
  await refused({ type: "settings.set", sessionId: seed, patch: { models: {}, theme: "x" } }, "only the model roles")
})

test("a plain sync token is refused for every command a run token forwards, naming the token to make", async () => {
  const { device, seed } = await runPair({ run: false })
  const samples = hubSamples(seed)
  const forwarded = [...HUB_KINDS.held, ...HUB_KINDS.now, ...HUB_KINDS.asks]
  for (const type of forwarded) {
    const reply = await device.client.send(samples[type] as never)
    expect(reply).toMatchObject({ ok: false })
    expect(JSON.stringify(reply)).not.toContain("continue it there")
    expect(JSON.stringify(reply)).toMatch(/token/)
  }
  expect(await device.client.send({ type: "settings.set", sessionId: seed, patch: { models: {} } } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("token") } })
})

test("every command the table forwards or refuses has a sample, so a new one cannot be added without a test", () => {
  const samples = hubSamples(createIdFactory()("session"))
  for (const type of [...HUB_KINDS.held, ...HUB_KINDS.now, ...HUB_KINDS.asks, ...HUB_KINDS.refused]) expect(samples[type]?.type).toBe(type)
})

/** The unattended timeout is whole minutes; its one-minute timer runs as a few hundred milliseconds here. */
function shortMinute() {
  const real = globalThis.setTimeout
  globalThis.setTimeout = ((handler: never, ms?: number, ...rest: never[]) => real(handler, ms === 60_000 ? 400 : ms, ...rest)) as unknown as typeof setTimeout
  cleanups.push(() => { globalThis.setTimeout = real })
}
const denied = (daemon: Daemon, id: SessionId) => events(daemon, id).some((event) => event.type === "server.request.resolved" && event.resolution !== "answered")
const requestOf = (daemon: Daemon, id: SessionId) => events(daemon, id).find((event) => event.type === "server.request") as Extract<SessionEvent, { type: "server.request" }> | undefined

test("a hub chat a device has open is attended: its approval waits past the unattended timeout and runs when the device approves", async () => {
  shortMinute()
  const { hub, device, seed } = await runPair({ run: true })
  expect(await hub.client.send({ type: "settings.set", patch: { unattendedApprovalTimeout: 1 } } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(seed, events(device.daemon, seed).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => requestOf(device.daemon, seed) !== undefined, "the approval reached the device")
  await Bun.sleep(1_200)
  expect(requestOf(hub.daemon, seed)).toBeDefined()
  expect(events(hub.daemon, seed).some((event) => event.type === "server.request.resolved")).toBe(false)
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: requestOf(device.daemon, seed)!.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(() => texts(events(hub.daemon, seed)).includes("re: ask first (approve)"), "the approved call ran on the hub")
}, 30_000)

test("an unattended approval that ends at once, or whose daemon stops, leaves no timer to read a closed store", async () => {
  const { setTimeout: set, clearTimeout: clear } = globalThis
  const waiting = new Set<unknown>()
  let armed = 0
  globalThis.setTimeout = ((handler: never, ms?: number, ...rest: never[]) => { const timer = set(handler, ms, ...rest); if (ms === 7 * 60_000) { waiting.add(timer); armed++ } return timer }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((timer: never) => { waiting.delete(timer); clear(timer) }) as typeof clearTimeout
  cleanups.push(() => { globalThis.setTimeout = set; globalThis.clearTimeout = clear })
  // "ask and leave" ends its turn in the tick it asks in, before the module that times the request has loaded.
  const engine = () => { const base = scripted(); return { ...base, runTurn: async (input: Parameters<EnginePort["runTurn"]>[0]) => { if (input.text !== "ask and leave") return base.runTurn(input); void input.ask({ kind: "approval", title: "run it", detail: "echo hi", tool: "bash", permission: "execute" } as never); return { status: "ok" } } } as unknown as EnginePort }
  const solo = await boot(tempDir("solo"), { engine })
  const id = await newSession(solo.client, tempDir("solo-project"))
  expect(await solo.client.send({ type: "settings.set", patch: { unattendedApprovalTimeout: 7 } } as never)).toMatchObject({ ok: true })
  expect(await solo.client.send({ type: "user.submit", sessionId: id, text: "ask and leave", attachments: [] })).toMatchObject({ ok: true })
  await until(() => requestOf(solo.daemon, id) !== undefined && turnsDone(solo.daemon, id) === 1, "the turn asked and ended")
  await until(() => armed === 1 && waiting.size === 0, "the first request armed its timer and the end of its turn cleared it")
  const before = armed
  expect(await solo.client.send({ type: "user.submit", sessionId: id, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => armed === before + 1 && waiting.size === 1, "the second request waits")
  await solo.stop()
  expect(waiting.size).toBe(0)
}, 30_000)

test("a hub chat no device has open is rejected after the unattended timeout, and a device closing it starts the wait again", async () => {
  shortMinute()
  const { hub, device, seed } = await runPair({ run: true })
  expect(await hub.client.send({ type: "settings.set", patch: { unattendedApprovalTimeout: 1 } } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(seed, events(device.daemon, seed).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  // A program of the hub asks: nobody typed in this chat, so only a screen that has it open keeps its approval waiting.
  expect(await hub.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => requestOf(hub.daemon, seed) !== undefined, "the approval was asked on the hub")
  // The person leaves the chat on the device: the hub is told, and the wait that was running ends with the old message.
  await device.client.send({ type: "client.unsubscribe", sessionId: seed } as never)
  await until(() => denied(hub.daemon, seed), "nobody was attached, so the hub rejected it", 8_000)
  const reason = events(hub.daemon, seed).filter((event) => event.type === "item.completed").map((event) => (event as { text?: string }).text ?? "").join("\n")
  expect(reason).toContain("ask first (deny)")
}, 30_000)

test("a hub chat a person typed in from a device waits for them after they leave it", async () => {
  shortMinute()
  const { hub, device, seed } = await runPair({ run: true })
  expect(await hub.client.send({ type: "settings.set", patch: { unattendedApprovalTimeout: 1 } } as never)).toMatchObject({ ok: true })
  expect(await device.client.subscribe(seed, events(device.daemon, seed).at(-1)?.seq ?? 0)).toMatchObject({ ok: true })
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => requestOf(device.daemon, seed) !== undefined, "the approval reached the device")
  await device.client.send({ type: "client.unsubscribe", sessionId: seed } as never)
  await Bun.sleep(1_500)
  expect(denied(hub.daemon, seed)).toBe(false)
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: requestOf(device.daemon, seed)!.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(() => texts(events(hub.daemon, seed)).includes("re: ask first (approve)"), "the approved call ran on the hub")
}, 30_000)

test("a device without a run token does not count as attending the chat", async () => {
  shortMinute()
  const { hub, device, seed } = await runPair({ run: false })
  expect(await hub.client.send({ type: "settings.set", patch: { unattendedApprovalTimeout: 1 } } as never)).toMatchObject({ ok: true })
  await device.client.subscribe(seed, events(device.daemon, seed).at(-1)?.seq ?? 0)
  expect(await hub.client.send({ type: "user.submit", sessionId: seed, text: "ask first", attachments: [] })).toMatchObject({ ok: true })
  await until(() => denied(hub.daemon, seed), "the hub rejected it: a read-only device cannot answer", 8_000)
}, 30_000)

test("switching the mode while an approval waits changes the mode for the next call only, on the hub as in a local chat; the waiting one is still answered", async () => {
  const { hub, device, seed } = await runPair({ run: true })
  // Local chat on the hub: the pending approval stays pending after the mode changes.
  expect(await hub.client.send({ type: "user.submit", sessionId: seed, text: "ask local", attachments: [] })).toMatchObject({ ok: true })
  await until(() => requestOf(hub.daemon, seed) !== undefined, "the local approval is waiting")
  expect(await hub.client.send({ type: "session.permission.set", sessionId: seed, mode: "full" })).toMatchObject({ ok: true })
  await Bun.sleep(300)
  expect(events(hub.daemon, seed).some((event) => event.type === "server.request.resolved")).toBe(false)
  expect(await hub.client.send({ type: "request.resolve", sessionId: seed, requestId: requestOf(hub.daemon, seed)!.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(() => texts(events(hub.daemon, seed)).includes("re: ask local (approve)"), "the local approval ran")
  // The same from the device: the forwarded mode lands on the hub, the waiting request is untouched and the device still answers it.
  expect(await hub.client.send({ type: "session.permission.set", sessionId: seed, mode: "ask" })).toMatchObject({ ok: true })
  await until(() => events(device.daemon, seed).some((event) => event.type === "session.permission" && event.mode === "ask"), "the device saw the hub's mode")
  expect(await device.client.send({ type: "user.submit", sessionId: seed, text: "ask remote", attachments: [] })).toMatchObject({ ok: true })
  await until(() => events(device.daemon, seed).filter((event) => event.type === "server.request").length === 2, "the remote approval reached the device")
  const waiting = events(device.daemon, seed).filter((event) => event.type === "server.request").at(-1) as Extract<SessionEvent, { type: "server.request" }>
  expect(await device.client.send({ type: "session.permission.set", sessionId: seed, mode: "full" })).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.permissionModeOf(seed) === "full", "the hub took the device's mode")
  await Bun.sleep(300)
  expect(events(hub.daemon, seed).filter((event) => event.type === "server.request.resolved").length).toBe(1)
  expect(await device.client.send({ type: "request.resolve", sessionId: seed, requestId: waiting.requestId, decision: { kind: "approve", scope: "once" } })).toMatchObject({ ok: true })
  await until(() => texts(events(hub.daemon, seed)).includes("re: ask remote (approve)"), "the remote approval ran after the mode change")
}, 30_000)

for (const { cursorPassed, longHistory, why } of [{ why: "" }, { cursorPassed: true, why: " (its deletion was read before)" }, { cursorPassed: true, longHistory: true, why: " (and the hub's history takes several rounds)" }] as Array<{ cursorPassed?: true; longHistory?: true; why: string }>) {
  test(`a copy that shows a turn the hub never ended goes when the hub no longer has the chat${why}`, async () => {
    const hubFolder = path.join(tempDir("hubroot"), "app")
    mkdirSync(hubFolder, { recursive: true })
    const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: LEASE_MS } })
    const seed = await newSession(hub.client, hubFolder)
    await turn(hub, seed, "first")
    const here = path.join(tempDir("deviceroot"), "app")
    const first = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder)
    await syncNow(first.client)
    await first.stop()
    // What a run on the hub left in the copy: a turn that started and whose end never arrived.
    const ids = createIdFactory()
    const offline = openStore({ dir: first.dir })
    offline.sessionSink.append({ type: "turn.started", sessionId: seed, turnId: ids("turn"), queueId: ids("queue") })
    expect(offline.sessionsWithActiveTurn().map((entry) => entry.sessionId)).toEqual([seed])
    offline.close()
    if (longHistory) {
      const db = new Database(path.join(hub.dir, "mendd.db"))
      const gone = db.query("INSERT INTO sync_changes(kind, id, cseq, deleted, at) SELECT 'session', ?, max(cseq) + 1, 1, 0 FROM sync_changes")
      db.transaction(() => { for (let i = 0; i < SYNC_CHANGES_PAGE * 12; i++) gone.run(`ses_gone${i}`) })()
      db.close()
    }
    expect(await hub.client.send({ type: "session.delete", sessionId: seed } as never)).toMatchObject({ ok: true })
    if (cursorPassed) {
      const db = new Database(path.join(first.dir, "mendd.db"))
      db.query("INSERT OR REPLACE INTO sync_meta(key, value) VALUES ('session-cursor', '1000000')").run()
      db.close()
    }
    const device = await deviceCountingTurns(hub.dir, hub.daemon.remotePort!, here, hubFolder, first.dir, longHistory ? 8 : undefined)
    for (let round = 0; round < (longHistory ? 8 : 1) && device.daemon.store.hasSession(seed); round++) await syncNow(device.client)
    expect(device.daemon.store.hasSession(seed)).toBe(false)
    expect(device.daemon.store.sessionsWithActiveTurn()).toEqual([])
  }, 30_000)
}

test("what goes to the hub leaves out the service tiers an older hub would refuse", () => {
  const usage = { type: "usage.recorded", input: 1, tiers: ["default", null] } as unknown as SessionEvent
  expect(syncEvents({} as Parameters<typeof syncEvents>[0], [usage])).toEqual([{ type: "usage.recorded", input: 1 } as unknown as SessionEvent])
})

test("what a hub sends down and what is resent to it pass a v0.0.23-beta.1 device despite recorded service tiers", async () => {
  // That release's `usage.recorded` is strict, and these are all its keys (git show v0.0.23-beta.1:packages/protocol/src/events.ts).
  const released = z.strictObject(Object.fromEntries(["sessionId", "seq", "at", "type", "turnId", "provider", "model", "input", "output", "reasoning", "cacheRead", "cacheWrite", "costMicros", "profile", "thinkingDropped", "cacheTtl", "context", "contextWindow", "contextApprox", "partial", "compactAt"].map((key) => [key, z.unknown().optional()])))
  const hub = await startHub()
  const sessionId = await newSession(hub.client, tempDir("hubfolder"))
  expect(await turn(hub, sessionId, "hello")).toMatchObject({ ok: true })
  const base = events(hub.daemon, sessionId).at(-1)!.seq
  hub.daemon.store.sessionSink.append({ type: "usage.recorded", sessionId, turnId: createIdFactory()("turn"), provider: "openai", model: "m", input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, tiers: ["default", null] })
  const sync = createClient({ name: "dev", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: remoteTokens(hub.dir).create({ name: "dev", sync: true }).token }, reconnect: false })
  await sync.connect()
  cleanups.push(() => sync.close())
  const ask = async (input: Record<string, unknown>) => {
    const reply = await sync.send({ type: "sync.peer", input } as never)
    if (!reply.ok) throw new Error(reply.error.message)
    return reply.result as Record<string, any>
  }
  const history = (await ask({ op: "history", sessionId, after: base })).events as SessionEvent[]
  const tail = (await ask({ op: "tail", sessions: [{ sessionId, after: base }], waitMs: 0 })).sessions[0].events as SessionEvent[]
  for (const page of [history, tail]) {
    const usage = page.filter((event) => event.type === "usage.recorded")
    expect(usage).toHaveLength(1)
    expect(released.safeParse(usage[0]).error?.issues).toBeUndefined()
  }
  const lease = await ask({ op: "lease", action: "acquire", sessionId })
  expect(await ask({ op: "push", sessionId, base, epoch: lease.lease.epoch, lastSeq: history.at(-1)!.seq, events: history })).toMatchObject({ stored: 0 })
}, 30_000)
