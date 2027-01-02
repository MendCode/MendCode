import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createClient } from "@mendcode/client"
import { createVirtualClock } from "@mendcode/kernel"
import { createIdFactory, type MemoryEntry, type Settings } from "@mendcode/protocol"
import { dreamOff, dreamTime } from "@mendcode/protocol/memory-config"
import { startDaemon } from "../src"
import { clearRepeats } from "../src/memory-maintenance"

const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const ids = createIdFactory()
const memory = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId: ids("memory"), scope: "user", text, category: "preferences", status: "saved", source: "agent", createdAt: 1, updatedAt: 1, ...patch })
const gone = (entries: MemoryEntry[]) => clearRepeats(entries).map(({ memoryId }) => entries.find((entry) => entry.memoryId === memoryId)!.text)

test("the daily Dream runs at 03:00 in full with nothing set, and can be turned off or moved", () => {
  expect(dreamTime({ tier: "full" } as Settings)).toBe("03:00")
  expect(dreamTime({ tier: "full", dreamAt: "05:30" } as Settings)).toBe("05:30")
  expect(dreamTime({ tier: "full", dreamAt: "off" } as Settings)).toBeUndefined()
  expect(dreamTime({ tier: "full", features: { memory_auto: false } } as Settings)).toBeUndefined()
  for (const tier of ["balanced", "minimalist"] as const) expect(dreamTime({ tier } as Settings)).toBeUndefined()
  expect(dreamTime({ tier: "balanced", dreamAt: "04:00" } as Settings)).toBe("04:00")
  expect(dreamOff({ tier: "full" } as Settings)).toBe("off")
  expect(dreamOff({ tier: "balanced" } as Settings)).toBeNull()
})

test("without a model only a memory another one says in full goes", () => {
  const long = memory("Reply to the user in Spanish with short direct answers")
  expect(gone([memory("Reply to the user in Spanish with short answers"), long])).toEqual(["Reply to the user in Spanish with short answers"])
  // One different word may be the whole point.
  expect(gone([memory("Deploy the web app to staging with the release script"), memory("Deploy the web app to production with the release script")])).toEqual([])
  expect(gone([memory("Always run the linter before each commit"), memory("Never run the linter before each commit")])).toEqual([])
  // The same words the other way around, or with one that narrows them, are another rule.
  expect(gone([memory("Copy staging database to production"), memory("Copy production database to staging")])).toEqual([])
  expect(gone([memory("Run every database migration test"), memory("Run every database migration test only")])).toEqual([])
  expect(gone([memory("Run the checks"), memory("Run the checks only on the Linux box with one process")])).toEqual([])
  // The user's own, pinned ones, and another project's stay.
  expect(gone([memory(long.text, { source: "user" }), memory(long.text, { pinned: true })])).toEqual([])
  expect(gone([memory(long.text, { scope: "project", directory: "/a" }), memory(long.text, { scope: "project", directory: "/b" })])).toEqual([])
})

async function boot(settings: Partial<Settings>) {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-tidy-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const clock = createVirtualClock(new Date(2026, 8, 27, 12, 0, 0).getTime())
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), clock, engine: ({ clock: c }) => createFauxEngine({ clock: c, deltaMs: 1 }) })
  cleanups.push(() => daemon.stop())
  const entries = [
    memory("Reply to the user in Spanish with short answers"), memory("Reply to the user in Spanish with short direct answers"),
    memory("The nightly backup of the database goes to the vault"), memory("Restoring the database starts from the nightly backup"),
  ]
  // Straight into the store: memories saved before this version, with no link and nothing merged.
  for (const entry of entries) daemon.store.memories.add(entry)
  const client = createClient({ socketPath: daemon.socketPath, name: "tidy" })
  await client.connect()
  cleanups.push(() => client.close())
  await client.send({ type: "settings.set", patch: settings })
  const state = () => ({ archived: entries.filter((entry) => daemon.store.memories.get(entry.memoryId)?.status === "archived").map((entry) => entry.text), links: daemon.store.memories.links(entries.map((entry) => entry.memoryId)).length })
  return { clock, daemon, entries, state }
}

test("old repeats are archived and old memories linked by themselves, with no Dream, no model and no setup", async () => {
  const { clock, daemon, entries, state } = await boot({ tier: "balanced" })
  expect(state()).toEqual({ archived: [], links: 0 })
  clock.advance(5 * 60_000)
  expect(state().archived).toEqual([entries[0]!.text])
  expect(state().links).toBeGreaterThanOrEqual(2)
  // And again every day, for what comes later.
  const late = memory("Reply to the user in Spanish with direct answers")
  daemon.store.memories.add(late)
  clock.advance(60 * 60_000)
  expect(daemon.store.memories.get(late.memoryId)?.status).toBe("saved")
  clock.advance(24 * 60 * 60_000)
  expect(daemon.store.memories.get(late.memoryId)?.status).toBe("archived")
})

test("someone who asked to approve memories by hand keeps the repeats, and memories not in use are left alone", async () => {
  const byHand = await boot({ tier: "balanced", memoryRequireApproval: true })
  byHand.clock.advance(5 * 60_000)
  expect(byHand.state().archived).toEqual([])
  expect(byHand.state().links).toBeGreaterThan(0)
  const unused = await boot({ tier: "minimalist" })
  unused.clock.advance(48 * 60 * 60_000)
  expect(unused.state()).toEqual({ archived: [], links: 0 })
})
