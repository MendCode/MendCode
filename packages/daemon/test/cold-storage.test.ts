import { expect, test } from "bun:test"
import { createVirtualClock } from "@mendcode/kernel"
import { coldHostSafe, createColdStorage } from "../src/cold-storage"
import { coldStep } from "../src/cold-storage-worker"

type Deps = Parameters<typeof coldStep>[1]
function fixture() {
  const calls: string[] = []
  let saved: ReturnType<Deps["load"]>
  const rows: ReturnType<Deps["sessions"]> = [
    { id: "small", bytes: 3, updatedAt: 1, active: false, images: ["shared"] },
    { id: "heavy", bytes: 99, updatedAt: 1, active: false, externalId: "external", images: ["shared", "hot"] },
    { id: "recent", bytes: 123, updatedAt: 101, active: false, images: ["hot"] },
    { id: "queued", bytes: 200, updatedAt: 2, active: true, images: [] },
  ]
  const deps: Deps = {
    sessions: () => rows, load: () => saved, save: state => { saved = structuredClone(state) },
    allow: async () => true,
    packBlob: sha => calls.push(sha), packColdSession: id => calls.push(id), packClaudeSession: id => calls.push(id),
  }
  return { calls, deps, run: (now = 500) => coldStep({ now, cutoff: 100 }, { ...deps }) }
}

test("one part per step, largest first; only all-cold images, once; resume across workers", async () => {
  const { run, calls } = fixture()
  await run()
  expect(calls).toEqual(["heavy"])
  await run(); await run(); await run()
  expect(await run()).toBe(86_400_000)
  expect(calls).toEqual(["heavy", "external", "shared", "small"])
})

test("activity during selection leaves the cursor and budget untouched", async () => {
  const { deps, run, calls } = fixture()
  deps.allow = async () => "defer" as const
  expect(await run()).toBe(60_000)
  expect(deps.load()).toBeUndefined()
  deps.allow = async () => true
  await run()
  expect(calls).toEqual(["heavy"])
})

test("an attached or live co-owner vetoes the shared image", async () => {
  const { deps, run, calls } = fixture()
  deps.allow = async ids => !ids.includes("small")
  await run(); await run(); await run(); await run(); await run()
  expect(calls).toEqual(["heavy", "external"])
})

test("even a failed operation spends one rolling hourly slot", async () => {
  const { deps, run, calls } = fixture()
  deps.limit = 1
  deps.packColdSession = () => { throw new Error("unreadable") }
  await expect(run()).rejects.toThrow("unreadable")
  expect(await run(501)).toBe(3_599_999)
  await run(3_600_500)
  expect(calls).toEqual(["external"])
})

test("resource brakes", () => {
  const load = { diskFree: 5 * 1024 ** 3 }
  expect(coldHostSafe(load)).toBe(true)
  expect(coldHostSafe(load, 20)).toBe(false)
  expect(coldHostSafe({ ...load, heat: 1 })).toBe(false)
  expect(coldHostSafe({ ...load, cpuIdle: 0.05 })).toBe(false)
  expect(coldHostSafe({ ...load, macMemory: 2 })).toBe(false)
  expect(coldHostSafe({ diskFree: load.diskFree - 1 })).toBe(false)
  expect(coldHostSafe({})).toBe(false)
})

test("no startup work, postpones keys, busy, disabled and pressure; drains one worker on shutdown", async () => {
  const clock = createVirtualClock(0)
  let busy = true, keys = true, days: number | undefined = 0, safe = false, calls = 0
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const scheduler = createColdStorage({ clock, dir: "unused", projectsDir: "unused", delayMs: 10,
    busy: () => busy, typing: () => keys, coldAfterDays: () => days, held: () => false, safe: async () => safe,
    warn: message => { throw new Error(message) },
    run: async (_, allow) => { calls++; await pending; expect(allow([])).toBe(false); return 0 },
  })
  const advance = async (ms: number) => { clock.advance(ms); await Promise.resolve(); await Promise.resolve() }
  expect(calls).toBe(0)
  expect(clock.pendingTimers()).toBe(0)
  days = 3; scheduler.configure()
  await advance(10); keys = false
  await advance(200)
  await advance(10); busy = false
  await advance(10); safe = true; days = undefined; scheduler.configure()
  expect(clock.pendingTimers()).toBe(0)
  await advance(10); days = 0; scheduler.configure()
  await advance(10); days = 3; scheduler.configure()
  expect(calls).toBe(0)
  await advance(10); await advance(100_000)
  expect(calls).toBe(1)
  const stopped = scheduler.dispose()
  finish(); await stopped
  await advance(100_000)
  expect(calls).toBe(1)
})
