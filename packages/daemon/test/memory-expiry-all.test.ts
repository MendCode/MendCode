import { afterEach, expect, test } from "bun:test"
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createVirtualClock } from "@mendcode/kernel"
import { createIdFactory, MemoryConfigPatch, type MemoryEntry, type SessionId } from "@mendcode/protocol"
import { startDaemon, type MemoryAccess } from "../src/daemon"
import { dreamProjectSkip } from "../src/dream-projects"
import { expiredPending } from "../src/memory-maintenance"

const day = 86_400_000
const ids = createIdFactory()
const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function boot(extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "expiry-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const clock = createVirtualClock(Date.UTC(2026, 8, 1))
  let propose!: MemoryAccess["propose"]
  const daemon = await startDaemon({ dir, clock, socketPath: path.join(dir, "m.sock"), ...extra, engine: ({ memory }) => {
    propose = (entry) => memory.propose(entry)
    return createFauxEngine({ clock, deltaMs: 1 })
  } })
  cleanup.push(() => daemon.stop())
  const changes: string[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "expiry", onGlobal: (event) => {
    if (event.type === "memory.changed") changes.push(`${event.change}:${event.memoryId}`)
  } })
  await client.connect()
  cleanup.push(() => client.close())
  const { store } = daemon
  function seed(text: string, patch: Partial<MemoryEntry> = {}) {
    const memoryId = ids("memory")
    store.memories.add({ memoryId, scope: "project", directory: "/srv/acme", text, source: "agent", status: "pending", category: "commands", ...patch })
    return memoryId
  }
  async function until(done: () => boolean) {
    for (let i = 0; i < 200 && !done(); i++) { clock.advance(10); await Bun.sleep(5) }
    expect(done()).toBe(true)
  }
  async function turn(directory = "/srv/app", existing?: SessionId) {
    const sessionId = existing ?? (await client.send({ type: "session.create", directory, title: "" }) as { ok: true; result: { sessionId: SessionId } }).result.sessionId
    const completed = () => store.readAfter(sessionId, 0).filter((event) => event.type === "turn.completed").length
    const before = completed()
    expect((await client.send({ type: "user.submit", sessionId, text: "Explain how this project handles releases", attachments: [] })).ok).toBe(true)
    await until(() => completed() > before)
    return sessionId
  }
  return { client, clock, changes, dir, propose, seed, store, turn, until }
}

test("a turn elsewhere archives once, drops revisions without applying them and leaves restored memories saved", async () => {
  const { client, clock, changes, seed, store, turn } = await boot()
  const old = seed("Build with bun", { profile: "company" })
  const target = seed("Keep the release script", { status: "saved" })
  const update = seed("Replace the script", { kind: "update", targetId: target })
  const archive = seed("Retire the script", { kind: "archive", targetId: target })
  const pinned = seed("Pinned revision", { kind: "update", targetId: target, pinned: true })
  const manual = seed("Written by user", { source: "user" })
  const draft = seed("Assistant draft", { details: { action: { kind: "edit-memory", text: "New text", targetID: target } } })
  clock.advance(15 * day)
  const fresh = seed("Use the new CLI")
  await turn()
  expect(store.memories.get(old)).toMatchObject({ memoryId: old, text: "Build with bun", directory: "/srv/acme", profile: "company", scope: "project", category: "commands", source: "agent", status: "archived", reason: "Proposal not decided in time" })
  expect(store.memories.get(target)).toMatchObject({ status: "saved", text: "Keep the release script" })
  for (const id of [update, archive]) expect(store.memories.get(id)).toBeUndefined()
  for (const id of [pinned, manual, draft, fresh]) expect(store.memories.get(id)?.status).toBe("pending")
  await turn()
  expect(changes.sort()).toEqual([`updated:${old}`, `deleted:${update}`, `deleted:${archive}`].sort())
  expect((await client.send({ type: "memory.update", memoryId: old, status: "saved" })).ok).toBe(true)
  expect(store.memories.get(old)?.status).toBe("saved")
  expect((await client.send({ type: "memory.update", memoryId: fresh, status: "saved", pinned: true })).ok).toBe(true)
  clock.advance(15 * day)
  await turn()
  expect(store.memories.get(old)?.status).toBe("saved")
  expect(store.memories.get(fresh)).toMatchObject({ status: "saved", pinned: true })
})

test("a disabled trigger still sweeps each unopened project and profile under its own current policy", async () => {
  const { clock, seed, store, turn } = await boot()
  const sessionId = await turn()
  const session = seed("Session only", { scope: "session", sessionId })
  const short = seed("Short limit")
  const long = seed("Long limit", { directory: "/srv/long" })
  const off = seed("No expiry", { directory: "/srv/off" })
  const disabled = seed("No memory", { directory: "/srv/app" })
  const missing = seed("Inherited limit", { directory: "/srv/missing" })
  const users = ["company", "personal"].map((profile) => seed(profile, { scope: "user", directory: undefined, profile }))
  const projects = { "/srv/app": { memoryEnabled: false }, "/srv/acme": { memoryPendingDays: 1, memoryGenerate: false, memoryUse: false },
    "/srv/long": { memoryPendingDays: 30 }, "/srv/off": { memoryPendingDays: 0 } }
  store.settings.set({ memoryPendingDays: 5, memoryProjects: projects })
  clock.advance(6 * day)
  await turn()
  for (const id of [short, missing, ...users]) expect(store.memories.get(id)?.status).toBe("archived")
  for (const id of [long, off, disabled, session]) expect(store.memories.get(id)?.status).toBe("pending")
  store.settings.set({ memoryPendingDays: 0, memoryProjects: { ...projects, "/srv/long": { memoryPendingDays: 2 } } })
  await turn()
  expect(store.memories.get(long)?.status).toBe("archived")
  store.settings.set({ memoryEnabled: false, memoryPendingDays: 1, memoryProjects: { "/srv/off": { memoryEnabled: true } } })
  await turn()
  expect(store.memories.get(off)?.status).toBe("archived")
  expect(store.memories.get(disabled)?.status).toBe("pending")
})

test("only creation strictly before the cutoff counts, never a pin or non-pending row", () => {
  const now = 30 * day
  for (const days of [undefined, 3]) {
    const cutoff = now - (days ?? 14) * day
    const old: MemoryEntry = { memoryId: ids("memory"), source: "agent", scope: "user", category: "commands", text: "Use bun", status: "pending", createdAt: cutoff - 1, updatedAt: now }
    const kept: MemoryEntry[] = [{ ...old, pinned: true }, { ...old, status: "saved" }, { ...old, status: "archived" }, ...[cutoff, cutoff + 1, now + 1].map((createdAt) => ({ ...old, createdAt }))]
    expect(expiredPending(kept, { now, days })).toEqual([])
    expect(expiredPending([old], { now, days })).toEqual([{ memoryId: old.memoryId, action: "archive" }])
    expect(expiredPending([old], { now, days: 0 })).toEqual([])
  }
})

test("project expiry validates before updating settings and preserves zero", async () => {
  for (const patch of [{}, ...[0, 1, 365].map((memoryPendingDays) => ({ memoryPendingDays }))]) expect(MemoryConfigPatch.safeParse(patch).success).toBe(true)
  for (const memoryPendingDays of [-1, 366, 1.5, "1", false, null]) expect(MemoryConfigPatch.safeParse({ memoryPendingDays }).success).toBe(false)
  expect(MemoryConfigPatch.safeParse({ unknown: true }).success).toBe(false)
  const { client, store } = await boot()
  const config = (memoryPendingDays: number, memoryUse: boolean) => client.memoryControl("/srv/app", { operation: "config", project: true, patch: { memoryPendingDays, memoryUse } })
  expect(await client.memoryControl("/srv/app", { operation: "status" })).toMatchObject({ result: { config: { memoryPendingDays: 14 } } })
  expect(await config(0, false)).toMatchObject({ ok: true, result: { config: { memoryPendingDays: 0 } } })
  expect((await config(366, true)).ok).toBe(false)
  expect(store.settings.get().memoryProjects?.["/srv/app"]).toMatchObject({ memoryPendingDays: 0, memoryUse: false })
})

test("a memory asked for in a temporary or missing folder is kept, and manual saving still works", async () => {
  const { changes, client, dir, propose, store } = await boot()
  const asked = propose({ directory: "/srv/missing", scope: "project", text: "Use bun there", category: "commands" })
  expect(asked.outcome).toBe("pending")
  expect((await client.send({ type: "memory.add", directory: dir, scope: "project", text: "Run tests manually", category: "commands" })).ok).toBe(true)
  const saved = store.memories.list({ directory: dir })
  expect(saved).toMatchObject([{ source: "user", status: "saved" }])
  expect(changes).toEqual([`added:${asked.memoryId}`, `added:${saved[0]!.memoryId}`])
})

// The checkout itself may be under a temporary root, which Dream excludes first; the fixture needs a writable place outside them.
const root = process.platform === "darwin" ? "/Users/Shared" : "/dev/shm"
function writable() {
  try { accessSync(root, constants.W_OK); return !tmpdir().startsWith(root) } catch { return false }
}

test.skipIf(!writable())("tool-created checkout parents exclude a full clone", () => {
  const home = mkdtempSync(path.join(root, "expiry-"))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const clone = path.join(home, "worktrees", "acme")
  mkdirSync(path.join(clone, ".git"), { recursive: true })
  expect(dreamProjectSkip(clone, { home })).toBe("a folder of clones made by a tool")
})

test("a queued extraction cannot redirect a proposal to an eligible project after its source becomes excluded", async () => {
  let eligible = true
  let calls = 0
  const { store, propose, turn, until } = await boot({
    dreamEligible: (directory) => directory === "/srv/acme" || eligible,
    extractMemory: async () => {
      calls++
      eligible = false
      return [{ scope: "user", text: "In acme always use the deployment script", category: "commands", quote: "handles releases" }]
    },
  })
  store.settings.set({ memoryGenerate: true, memoryReviewEveryTurns: 2 })
  expect(propose({ scope: "project", directory: "/srv/acme", text: "Use bun for tests", category: "commands" }).outcome).toBe("pending")
  const sessionId = await turn()
  await turn("/srv/app", sessionId)
  await until(() => calls === 1 && store.extraction.list().length === 0)
  expect(store.memories.list({}).map((entry) => entry.text)).toEqual(["Use bun for tests"])
  // What someone asks to remember is kept there too: only automatic proposals skip the folder.
  expect(propose({ scope: "session", sessionId, text: "Release locally", category: "commands" }).outcome).toBe("pending")
  expect(propose({ scope: "user", text: "Prefer concise reports", category: "commands" }).outcome).toBe("pending")
})

test("scheduled Dream revises nothing once its project is excluded", async () => {
  let eligible = true
  let reply = ""
  const { client, seed, store, turn, until } = await boot({
    dreamEligible: () => eligible,
    dream: { complete: async () => { eligible = false; return reply } },
  })
  const target = seed("Release with the old script", { status: "saved" })
  const other = seed("Tests run with jest", { status: "saved" })
  reply = JSON.stringify({ proposals: [], updates: [{ id: target, text: "Release with bun run release", why: "s" }], archives: [{ id: other, why: "old" }], notes: "" })
  await turn("/srv/acme")
  store.settings.set({ dreamAt: "00:00" })
  store.meta.set("dream.window", "2000-01-01")
  expect((await client.send({ type: "daemon.tick", scheduler: "dream", execute: true })).ok).toBe(true)
  await until(() => store.dreamRuns.list("/srv/acme")[0]?.status === "done")
  expect(store.memories.list({}).map((entry) => entry.memoryId).sort()).toEqual([target, other].sort())
  expect(store.dreamRuns.list("/srv/acme")[0]?.proposed).toBe(0)
})

test("manual Dream can still propose in an excluded project", async () => {
  const text = "Releases are cut with bun run release"
  const { client, store, turn, until } = await boot({ dreamEligible: () => false,
    dream: { complete: async () => JSON.stringify({ proposals: [{ text, scope: "project", category: "commands", why: "s" }], notes: "" }) } })
  await turn("/srv/acme")
  expect((await client.send({ type: "dream.run", directory: "/srv/acme" })).ok).toBe(true)
  await until(() => store.dreamRuns.list("/srv/acme")[0]?.status === "done")
  expect(store.memories.list({ status: "pending" }).map((entry) => entry.text)).toEqual([text])
})
