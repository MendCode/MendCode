import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { applyLook, LOOK_GROUPS, LOOK_MACHINE_KEYS, lookKeys, mergeLook, parseLookGroups } from "../src/sync/look"
import { parseSyncConfig } from "../src/sync/config"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-look-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const writeProfile = (dir: string, profile: Record<string, unknown>, at: number) => {
  mkdirSync(path.join(dir, "tui"), { recursive: true })
  const file = path.join(dir, "tui", "profile.json")
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 })
  utimesSync(file, at / 1000, at / 1000)
}
const readProfile = (dir: string) => JSON.parse(readFileSync(path.join(dir, "tui", "profile.json"), "utf8")) as Record<string, unknown>

test("groups name their own keys; layout is the rest; machine and approval keys are in none", () => {
  const theme = lookKeys(["theme"])
  const pet = lookKeys(["pet"])
  const layout = lookKeys(["layout"])
  expect(theme.has("theme")).toBe(true)
  expect(pet.has("pet") && pet.has("homeMascot")).toBe(true)
  expect(layout.has("sidebar") && layout.has("diffView")).toBe(true)
  expect(layout.has("theme") || layout.has("pet")).toBe(false)
  const all = lookKeys(LOOK_GROUPS)
  for (const key of ["processMode", "keyProtocol", "logoFont", "glyphs", "sidebarHiddenProjects", "todayLastVisit", "copyOnSelect", "fileOpener", "turnNotify"]) expect(all.has(key), key).toBe(false)
  for (const key of LOOK_MACHINE_KEYS) expect(all.has(key), key).toBe(false)
})

test("look groups parse from on, off or a list, and refuse a name that is not one", () => {
  expect(parseLookGroups("off")).toEqual([])
  expect(parseLookGroups("on")).toEqual([...LOOK_GROUPS])
  expect(parseLookGroups("theme,pet,theme")).toEqual(["theme", "pet"])
  expect(parseLookGroups("theme,sound")).toMatchObject({ error: expect.stringContaining("sound") })
  expect(parseSyncConfig(JSON.stringify({ remote: "vps", tokenFile: "/t", look: ["pet"] })).look).toEqual(["pet"])
  expect(parseSyncConfig(JSON.stringify({ remote: "vps", tokenFile: "/t" })).look).toEqual([])
  expect(() => parseSyncConfig(JSON.stringify({ remote: "vps", tokenFile: "/t", look: ["fonts"] }))).toThrow("look")
})

test("with no last sync the newer profile wins; later, the side that changed wins and a double change goes to the newer", () => {
  const keys = lookKeys(["theme", "pet"])
  expect(mergeLook({ keys, local: { theme: "ink", pet: "builtin:a" }, remote: { theme: "mend", pet: "off" }, seen: undefined, localAt: 20, remoteAt: 10 })).toEqual({ push: { theme: "ink", pet: "builtin:a" }, take: {} })
  expect(mergeLook({ keys, local: { theme: "ink" }, remote: { theme: "mend" }, seen: undefined, localAt: 10, remoteAt: 20 }).take).toEqual({ theme: "mend" })
  // Only the hub changed since the last sync: taken, even when this machine's file is newer for another reason.
  expect(mergeLook({ keys, local: { theme: "ink" }, remote: { theme: "paper" }, seen: { theme: "ink" }, localAt: 99, remoteAt: 1 })).toEqual({ push: {}, take: { theme: "paper" } })
  expect(mergeLook({ keys, local: { theme: "dusk" }, remote: { theme: "ink" }, seen: { theme: "ink" }, localAt: 1, remoteAt: 99 })).toEqual({ push: { theme: "dusk" }, take: {} })
  expect(mergeLook({ keys, local: { theme: "a" }, remote: { theme: "b" }, seen: { theme: "c" }, localAt: 5, remoteAt: 9 })).toEqual({ push: {}, take: { theme: "b" } })
  // A key removed on one side travels as null; a key outside the groups never does.
  expect(mergeLook({ keys, local: {}, remote: { pet: "off" }, seen: { pet: "off" }, localAt: 5, remoteAt: 1 }).push).toEqual({ pet: null })
  expect(mergeLook({ keys, local: { processMode: "auto" }, remote: { processMode: "daemon" }, seen: {}, localAt: 5, remoteAt: 1 })).toEqual({ push: {}, take: {} })
})

test("applying a look writes the keys of the groups with a backup, drops a value the profile refuses, keeps every other key and ignores machine keys", () => {
  const dir = tempDir("apply")
  writeProfile(dir, { theme: "mend", processMode: "daemon", logoFont: "slant", pet: "off" }, 1_000_000)
  const result = applyLook(dir, { theme: "ink", pet: null, density: "not-a-density", processMode: "auto", logoFont: "big" }, lookKeys(LOOK_GROUPS))
  expect(result.applied.sort()).toEqual(["pet", "theme"])
  expect(result.skipped.sort()).toEqual(["density", "logoFont", "processMode"])
  expect(readProfile(dir)).toEqual({ theme: "ink", processMode: "daemon", logoFont: "slant" })
  expect(readdirSync(path.join(dir, "tui", "backups")).length).toBeGreaterThan(0)
})

const echo = () => ({
  async runTurn() { return { status: "ok" } },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort
async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine: echo, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000 })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client }
}
const syncNow = async (client: ReturnType<typeof createClient>) => {
  const reply = await client.send({ type: "sync.control", input: { action: "now" } } as never)
  if (!reply.ok) throw new Error(`sync now failed: ${JSON.stringify(reply)}`)
  return reply.result as { look?: { groups: string[]; at: number } }
}

test("two daemons keep the look in step for the groups turned on: newest first, then each change, and never a machine key or a group left off", async () => {
  const hubDir = tempDir("hub")
  const hub = await boot(hubDir, { listen: "127.0.0.1:0", sync: { leaseMs: 1_500 } })
  const deviceDir = tempDir("device")
  const token = remoteTokens(hubDir).create({ name: "laptop", sync: true }).token
  mkdirSync(path.join(deviceDir, "remote"), { recursive: true })
  writeFileSync(path.join(deviceDir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(deviceDir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(deviceDir, "remote", "hub.sync-token"), look: ["theme", "pet"] }), { mode: 0o600 })
  const now = Date.now()
  writeProfile(hubDir, { theme: "mend", pet: "off", density: "compact", processMode: "daemon" }, now - 100_000)
  writeProfile(deviceDir, { theme: "ink", pet: "builtin:mascot", density: "spacious", processMode: "auto", logoFont: "slant" }, now - 1_000)
  const device = await boot(deviceDir, { sync: { tickMs: 600_000, leaseMs: 1_500, idleReleaseMs: 600_000 } })

  const status = await syncNow(device.client)
  expect(status.look?.groups).toEqual(["theme", "pet"])
  // The device's profile is newer: its theme and pet reach the hub; the layout group is off, so density and the machine keys stay.
  expect(readProfile(hubDir)).toEqual({ theme: "ink", pet: "builtin:mascot", density: "compact", processMode: "daemon" })

  // The hub's owner changes the theme later; the next look round (every sixth) brings it to the device and leaves the device's other keys.
  writeProfile(hubDir, { ...readProfile(hubDir), theme: "paper" }, Date.now() + 5_000)
  for (let round = 0; round < 6; round++) await syncNow(device.client)
  expect(readProfile(deviceDir)).toEqual({ theme: "paper", pet: "builtin:mascot", density: "spacious", processMode: "auto", logoFont: "slant" })
  expect(readProfile(hubDir).theme).toBe("paper")
})
