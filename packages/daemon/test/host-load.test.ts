import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import os from "node:os"
import { mkdtempSync, rmSync } from "node:fs"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { GlobalEvent, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { CALM, commandProcesses, createHostLoad, createLoadReader, engineShells, HOST_LOAD, nextLevels, type LoadReport, type LoadSample } from "../src/host-load"
import type { ProcessRow, WatchedProcess } from "../src/quiet-commands"

const calm: LoadSample = { loadPerCpu: 0.5, cpuIdle: 0.6, macMemory: 1, heat: 0 }
const row = (pid: number, parent: number, name: string, cpuMs = 0): ProcessRow => ({ pid, parent, name, cpuMs })

describe("levels", () => {
  test("the processor is short only with a high load and no idle time, and is left well below where it was entered", () => {
    expect(nextLevels(CALM, { loadPerCpu: 2, cpuIdle: 0.5 }).cpu).toBe("none")
    expect(nextLevels(CALM, { loadPerCpu: 1.4, cpuIdle: 0 }).cpu).toBe("none")
    const elevated = nextLevels(CALM, { loadPerCpu: 1.6, cpuIdle: 0.02 })
    expect(elevated.cpu).toBe("elevated")
    expect(nextLevels(elevated, { loadPerCpu: 1.2, cpuIdle: 0.15 }).cpu).toBe("elevated")
    expect(nextLevels(elevated, { loadPerCpu: 0.5, cpuIdle: 0.15 }).cpu).toBe("none")
    expect(nextLevels(elevated, { loadPerCpu: 3.2, cpuIdle: 0 }).cpu).toBe("severe")
  })

  test("memory, heat and disk follow what the system says; a missing reading is calm", () => {
    expect(nextLevels(CALM, {})).toEqual(CALM)
    expect([1, 2, 4].map((macMemory) => nextLevels(CALM, { macMemory }).memory)).toEqual(["none", "elevated", "severe"])
    expect([0, 1, 2, 3].map((heat) => nextLevels(CALM, { heat }).heat)).toEqual(["none", "none", "elevated", "severe"])
    expect(nextLevels(CALM, { memorySome: 40, memoryFull: 20, memoryAvailable: 0.5 }).memory).toBe("none")
    expect(nextLevels(CALM, { memorySome: 40, memoryFull: 2, memoryAvailable: 0.05 }).memory).toBe("elevated")
    expect(nextLevels(CALM, { diskFree: 4 * 1024 ** 3, diskTotal: 1024 ** 4 }).disk).toBe("severe")
    expect(nextLevels(CALM, { diskFree: 40 * 1024 ** 3, diskTotal: 1024 ** 4 }).disk).toBe("none")
  })
})

test("a chat owns what its commands started, never the engine, its helpers or another chat's engine", () => {
  const rows = [row(10, 1, "claude"), row(11, 10, "zsh"), row(12, 11, "tsc"), row(13, 10, "node"), row(14, 10, "sh"), row(15, 14, "node"), row(20, 1, "sh"), row(21, 20, "cargo"), row(22, 21, "claude"), row(30, 1, "Safari")]
  const watched: WatchedProcess[] = [{ pid: 10, sessionId: "a", runs: "engine" }, { pid: 20, sessionId: "b", runs: "command" }, { pid: 22, sessionId: "c", runs: "engine" }]
  // The engine's other shell runs an MCP server.
  expect(engineShells(watched, rows)).toEqual([11, 14])
  expect([...commandProcesses(watched, rows, new Set([11]))]).toEqual([[11, "a"], [12, "a"], [20, "b"], [21, "b"]])
})

function setup(rowsAt: (tick: number) => ProcessRow[] = () => [], processes: WatchedProcess[] = [{ pid: 20, sessionId: "b", runs: "command" }], args: Record<number, string> = {}) {
  let sample = calm
  let at = 0
  let tick = 0
  let reads = 0
  const reports: LoadReport[] = []
  const nice = new Map<number, number>()
  const load = createHostLoad({
    read: () => sample, working: () => true, now: () => at,
    processes: () => processes,
    args: async (pids) => new Map(pids.map((pid) => [pid, args[pid] ?? ""])),
    table: async () => { reads++; return rowsAt(tick) },
    publish: (report) => reports.push(report),
    priority: { get: (pid) => nice.get(pid) ?? 0, set: (pid, value) => { nice.set(pid, value) } },
  })
  const next = async (value: LoadSample) => { sample = value; at += HOST_LOAD.checkMs; tick++; await load.check() }
  return { load, next, reports, nice, reads: () => reads, wait: (ms: number) => { at += ms } }
}

describe("the watch", () => {
  const busy = (tick: number) => [row(20, 1, "sh"), row(21, 20, "tsc", tick * 30_000), row(22, 20, "tail", tick * 10), row(30, 1, "Game", tick * 12_000)]
  const severe: LoadSample = { ...calm, loadPerCpu: 4, cpuIdle: 0 }

  test("a calm machine reads no process, says nothing and changes nothing", async () => {
    const { load, next, reports, nice, reads } = setup(busy)
    for (let index = 0; index < 4; index++) await next(calm)
    expect([reads(), reports.length, nice.size, load.note("b")]).toEqual([0, 0, 0, undefined])
  })

  test("only a chat's heavy commands get a lower priority; the terminals hear once who uses the most, and once that it ended", async () => {
    const { next, reports, nice } = setup(busy)
    for (let index = 0; index < 4; index++) await next(severe)
    expect([...nice]).toEqual([[21, HOST_LOAD.nice]])
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ level: "severe", kinds: ["cpu"], top: { sessionId: "b", name: "tsc", cores: 3 } })
    await next(calm)
    expect(reports.slice(1)).toMatchObject([{ level: "none", kinds: [] }])
  })

  test("a command in a shell_session is a chat's command too", async () => {
    const { next, reports, nice } = setup(busy, [{ pid: 20, sessionId: "b", runs: "session" }])
    for (let index = 0; index < 4; index++) await next(severe)
    expect([...nice]).toEqual([[21, HOST_LOAD.nice]])
    expect(reports[0]!.top?.sessionId).toBe("b")
  })

  test("turned off while the processes are being read, it lowers nothing and says nothing", async () => {
    let on = true
    let reads = 0
    let at = 0
    const nice: number[] = []
    const reports: LoadReport[] = []
    const load = createHostLoad({
      read: () => severe, working: () => on, enabled: () => on, now: () => at,
      processes: () => [{ pid: 20, sessionId: "b", runs: "command" }], args: async () => new Map(),
      table: async () => { if (++reads === 2) on = false; return busy(reads) },
      publish: (report) => reports.push(report), priority: { get: () => 0, set: (pid) => void nice.push(pid) },
    })
    for (let index = 0; index < 2; index++) { at += HOST_LOAD.checkMs; await load.check() }
    expect([reads, nice, reports]).toEqual([2, [], []])
  })

  test("the load shown follows a large change, not every sample", async () => {
    const { next, reports } = setup(busy)
    for (let index = 0; index < 4; index++) await next(severe)
    const first = reports.length
    await next({ ...severe, loadPerCpu: 4.2 })
    expect(reports).toHaveLength(first)
    await next({ ...severe, loadPerCpu: 2 })
    expect(reports).toHaveLength(first + 1)
    expect(reports.at(-1)!.load!).toBeLessThan(reports[0]!.load!)
  })

  test("a shell the engine opens for itself keeps its priority and is no chat's command", async () => {
    const { next, reports, nice } = setup((tick) => [row(5, 1, "claude", tick * 20_000), row(6, 5, "zsh"), row(7, 6, "tsc", tick * 10_000), row(8, 5, "sh"), row(9, 8, "mcp-server", tick * 30_000)],
      [{ pid: 5, sessionId: "a", runs: "engine" }], { 6: "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-a.sh && eval 'tsc'", 8: "/bin/sh -c mcp-server" })
    for (let index = 0; index < 3; index++) await next(severe)
    expect([...nice]).toEqual([[7, HOST_LOAD.nice]])
    expect(reports.at(-1)!.top).toEqual({ name: "mcp-server", cores: 3 })
  })

  test("the user hears of a severe level only once it held as well, whatever came before it", async () => {
    const { next, reports } = setup()
    for (const macMemory of [2, 2, 4, 2, 4]) await next({ ...calm, macMemory })
    expect(reports).toEqual([])
    await next({ ...calm, macMemory: 4 })
    expect(reports).toMatchObject([{ level: "severe", kinds: ["memory"] }])
    const heat = setup()
    for (const value of [2, 3]) await heat.next({ ...calm, heat: value })
    expect(heat.reports).toMatchObject([{ level: "elevated", kinds: ["heat"] }])
  })

  test("the lower exit limit counts only for a level that already held: one reading at the limit is not confirmed by a lesser one", async () => {
    for (const [first, second] of [
      [{ ...calm, loadPerCpu: 3.2, cpuIdle: 0 }, { ...calm, loadPerCpu: 1.3, cpuIdle: 0.2 }],
      [{ ...calm, diskFree: 4 * 1024 ** 3, diskTotal: 1024 ** 4 }, { ...calm, diskFree: 5.5 * 1024 ** 3, diskTotal: 1024 ** 4 }],
    ] as LoadSample[][]) {
      const { load, next, reports } = setup()
      await next(first!)
      await next(second!)
      expect([reports, load.note("b")]).toEqual([[], undefined])
    }
  })

  test("a processor reading and then a heat reading hold nothing: no priority changes", async () => {
    const { next, nice } = setup(busy)
    await next(severe)
    await next({ ...calm, heat: 2 })
    expect(nice.size).toBe(0)
    await next({ ...calm, heat: 2 })
    expect([...nice]).toEqual([[21, HOST_LOAD.nice]])
  })

  test("a process table that could not be read is no start to count from", async () => {
    const { next, nice } = setup((tick) => tick === 2 ? [] : [row(20, 1, "sh"), row(21, 20, "tsc", 3_600_000)])
    for (let index = 0; index < 4; index++) await next(severe)
    expect(nice.size).toBe(0)
  })

  test("the terminals hear when the same chat's busiest command becomes another", async () => {
    const { next, reports } = setup((tick) => [row(20, 1, "sh"), tick < 4 ? row(21, 20, "tsc", tick * 30_000) : row(23, 20, "cargo", (tick - 3) * 30_000)])
    for (let index = 0; index < 4; index++) await next(severe)
    expect(reports.map((report) => report.top?.name)).toEqual(["tsc", "cargo"])
  })

  test("one bad reading is not enough for the agent; it is told once, again after a while, and each chat on its own", async () => {
    const { load, next, reports, wait } = setup(busy)
    const elevated: LoadSample = { ...calm, macMemory: 2 }
    await next(elevated)
    expect(load.note("b")).toBeUndefined()
    await next(elevated)
    expect(load.note("b")).toContain("low on memory")
    expect(load.note("b")).toBeUndefined()
    expect(load.note("c")).toContain("one at a time")
    wait(HOST_LOAD.tellAgainMs)
    expect(load.note("b")).toContain("[load]")
    // An ordinary memory warning is for the agents, not a line on the user's screen.
    expect(reports).toEqual([])
  })

  test("the watch ends when no chat works, and takes back what it showed", async () => {
    let working = true
    const reports: LoadReport[] = []
    const load = createHostLoad({ read: () => ({ macMemory: 4 }), working: () => working, processes: () => [], publish: (report) => reports.push(report), checkMs: 5 })
    load.arm()
    try {
      while (!reports.length) await Bun.sleep(5)
      working = false
      while (reports.length < 2) await Bun.sleep(5)
      await Bun.sleep(30)
      expect(reports.map((report) => report.level)).toEqual(["severe", "none"])
    } finally { load.stop() }
  }, 5_000)
})

test.skipIf(process.platform === "win32")("this machine is read, and a real busy command ends at the lower priority while this process keeps its own", async () => {
  const read = createLoadReader({ folder: os.tmpdir() })
  read()
  await Bun.sleep(50)
  const sample = read()
  // An idle machine can have a load of 0.
  expect(sample.loadPerCpu).toBeGreaterThanOrEqual(0)
  expect(sample.cpuIdle).toBeGreaterThanOrEqual(0)
  expect(sample.diskFree).toBeGreaterThan(0)
  if (process.platform === "darwin") expect([1, 2, 4]).toContain(sample.macMemory!)
  const child = spawn("/bin/sh", ["-c", `"${process.execPath}" -e "for(;;);"; true`], { stdio: "ignore", detached: true })
  try {
    const before = os.getPriority(process.pid)
    let heavy: number | undefined
    const load = createHostLoad({
      read: () => ({ loadPerCpu: 4, cpuIdle: 0 }), working: () => true, publish: () => {},
      processes: () => [{ pid: child.pid!, sessionId: "busy", runs: "command" }],
      priority: { get: (pid) => { heavy = pid; return os.getPriority(pid) }, set: os.setPriority },
    })
    // A machine that is itself overloaded may give the loop less than half a core in one reading.
    for (let index = 0; index < 12 && heavy === undefined; index++) { await load.check(); await Bun.sleep(700) }
    expect(heavy).toBeGreaterThan(1)
    // A test run that is itself at a lower priority hands it down: it is never raised.
    expect(os.getPriority(heavy!)).toBe(Math.max(before, HOST_LOAD.nice))
    expect(os.getPriority(process.pid)).toBe(before)
    // Its group, so the busy command never outlives a failed check.
  } finally { process.kill(-child.pid!, "SIGKILL") }
}, 20_000)

test("in the daemon: terminals hear of it while a turn runs, one that opens later too, its agent once, and nobody once it is off", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mendd-load-"))
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }), hostLoad: { read: () => ({ macMemory: 4 }), checkMs: 10 } })
  const open = async (globals: GlobalEvent[]) => {
    const client = createClient({ socketPath: daemon.socketPath, name: "owner", capabilities: ["extension-dialogs"], onGlobal: (event) => void globals.push(event) })
    await client.connect()
    return client
  }
  const heard = (globals: GlobalEvent[]) => globals.flatMap((event) => event.type === "host.load" ? [event.kinds.join()] : [])
  const until = async (check: () => boolean) => { const end = Date.now() + 6_000; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(10) } }
  const first: GlobalEvent[] = []
  const second: GlobalEvent[] = []
  const clients = [await open(first)]
  try {
    const created = await clients[0]!.send({ type: "session.create", directory: dir, title: "t" })
    const sessionId = (created.ok ? created.result?.sessionId : undefined) as SessionId
    expect(daemon.loadNote(sessionId)).toBeUndefined()
    await clients[0]!.send({ type: "user.submit", sessionId, text: "/hang", attachments: [] })
    await until(() => heard(first).length === 1)
    clients.push(await open(second))
    await until(() => heard(second).length === 1)
    expect([heard(first), heard(second)]).toEqual([["memory"], ["memory"]])
    expect(daemon.loadNote(sessionId)).toContain("low on memory")
    expect(daemon.loadNote(sessionId)).toBeUndefined()
    await clients[0]!.send({ type: "settings.set", patch: { features: { load_watch: false } } })
    await until(() => heard(first).length === 2)
    expect(heard(first)).toEqual(["memory", ""])
    expect(daemon.loadNote("another")).toBeUndefined()
  } finally {
    for (const client of clients) client.close()
    await daemon.stop()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
