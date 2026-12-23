import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import { agentProcesses } from "@mendcode/tools"
import { isBackgroundNotice, quietNotice } from "../src/background-notice"
import { hasTcpSockets } from "../src/process-sockets"
import { cpuTime, createQuietCommands, parseProcesses, type ProcessRow, type QuietCommand, type WatchedProcess } from "../src/quiet-commands"

const MIN = 60_000
const row = (pid: number, parent: number, name: string, cpuMs = 0): ProcessRow => ({ pid, parent, name, cpuMs })

function rig(input: { processes?: WatchedProcess[]; args?: Record<number, string>; sockets?: boolean | undefined; quietMs?: number } = {}) {
  let clock = 0
  let rows: ProcessRow[] = []
  const reports: QuietCommand[] = []
  const asked = { table: 0, sockets: 0 }
  const watch = createQuietCommands({
    processes: () => input.processes ?? [{ pid: 10, sessionId: "s1", runs: "command" }],
    report: (quiet) => reports.push(quiet),
    quietMs: () => input.quietMs ?? 5 * MIN,
    now: () => clock,
    table: async () => { asked.table++; return rows },
    args: async (pids) => new Map(pids.map((pid) => [pid, input.args?.[pid] ?? ""])),
    sockets: async () => { asked.sockets++; return "sockets" in input ? input.sockets : false },
    checkMs: 1_000_000,
  })
  /** One check a minute for `minutes`, each with the table `at(minute)`. */
  const run = async (minutes: number, at: (minute: number) => ProcessRow[]) => {
    for (let minute = 0; minute <= minutes; minute++) { rows = at(minute); await watch.check(); clock += MIN }
  }
  return { watch, reports, run, asked }
}

describe("commands that hang", () => {
  test("a Claude Code script stuck on a child that waits for ever is reported once, though its browser keeps working", async () => {
    // The hang of 2026-12-19: node in spawnSync, ffmpeg waiting on its input, a headless browser drawing beside it.
    const r = rig({ processes: [{ pid: 5, sessionId: "s1", runs: "engine" }], args: { 10: "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-a.sh && eval 'node all.mjs'", 20: "/bin/sh -c exec git log", 12: "ffmpeg -v error -i - -f rawvideo -" } })
    await r.run(28, (minute) => [row(5, 1, "claude", minute * 4000), row(10, 5, "zsh"), row(11, 10, "node", 50_000), row(13, 11, "chrome-headless-shell", minute * 3000), row(14, 13, "chrome-headless-shell", minute * 900), row(12, 11, "ffmpeg", 20), row(20, 5, "sh"), row(21, 20, "git")])
    expect(r.reports).toMatchObject([{ root: 10, pid: 12, sessionId: "s1", name: "ffmpeg", quietMs: 5 * MIN }])
  })

  test("work resets the clock: CPU used, or another program started", async () => {
    const busy = rig()
    await busy.run(30, (minute) => [row(10, 1, "sh"), row(11, 10, "cc", minute * 600)])
    const stepping = rig()
    await stepping.run(30, (minute) => [row(10, 1, "sh"), row(11, 10, "make", 100), row(100 + Math.floor(minute / 4), 11, "cc")])
    expect([...busy.reports, ...stepping.reports]).toEqual([])
  })

  test("what waits on purpose is left alone", async () => {
    const sleeping = rig()
    await sleeping.run(40, () => [row(10, 1, "zsh"), row(11, 10, "sleep")])
    const polling = rig()
    await polling.run(40, (minute) => [row(10, 1, "bash"), row(100 + minute, 10, "sleep")])
    const following = rig()
    await following.run(40, () => [row(10, 1, "zsh"), row(11, 10, "tail"), row(12, 10, "grep")])
    const watching = rig({ args: { 11: "node node_modules/.bin/tsc --watch" } })
    await watching.run(40, () => [row(10, 1, "zsh"), row(11, 10, "node")])
    expect([...sleeping.reports, ...polling.reports, ...following.reports, ...watching.reports]).toEqual([])
  })

  test("a program with a socket is left alone and not asked about every minute; a machine that cannot tell stays silent", async () => {
    const server = rig({ sockets: true })
    await server.run(40, () => [row(10, 1, "node")])
    expect(server.reports).toEqual([])
    expect(server.asked.sockets).toBeLessThan(5)
    const unknown = rig({ sockets: undefined })
    await unknown.run(40, () => [row(10, 1, "node")])
    expect(unknown.reports).toEqual([])
  })

  test("a script that waits for a page that still works is not stuck; once the page stops too, it is", async () => {
    const r = rig()
    const tree = (page: number) => [row(10, 1, "sh"), row(11, 10, "node", 900), row(12, 11, "chrome", page)]
    await r.run(20, (minute) => tree(minute * 2000))
    expect(r.reports).toEqual([])
    await r.run(8, () => tree(40_000))
    expect(r.reports).toHaveLength(1)
  })

  test("a command that goes on after its notice can be reported again, and its old notice is void", async () => {
    const r = rig({ processes: [{ pid: 10, sessionId: "s1", runs: "command" }] })
    // The test's own pid, so that the process is alive.
    const tree = (cpu: number) => [row(10, 1, "sh"), row(process.pid, 10, "convert", cpu)]
    await r.run(6, () => tree(0))
    expect(r.reports).toHaveLength(1)
    expect(r.watch.stillQuiet(r.reports[0]!)).toBe(true)
    await r.run(7, () => tree(9000))
    expect(r.watch.stillQuiet(r.reports[0]!)).toBe(false)
    expect(r.reports).toHaveLength(2)
  })

  test("with nothing running, or turned off, the process table is not read", async () => {
    const none = rig({ processes: [] })
    await none.run(5, () => [])
    const off = rig({ quietMs: 0 })
    await off.run(5, () => [row(10, 1, "ffmpeg")])
    expect([none.asked.table, off.asked.table, off.reports.length]).toEqual([0, 0, 0])
  })
})

test("ps output is read on macOS and Linux, names with spaces included", () => {
  expect(["0:00.05", "77:40.20", "00:01:02", "1-02:00:00"].map(cpuTime)).toEqual([50, 4_660_200, 62_000, 93_600_000])
  expect(parseProcesses("  12   1   0:01.50 /Applications/Some App/bin/Tool Two\n 7 12 00:00:03 -zsh\njunk")).toEqual([row(12, 1, "Tool Two", 1500), row(7, 12, "zsh", 3000)])
})

test("the notice names the stuck program, and a restored queue knows it", () => {
  const text = quietNotice({ root: 1, pid: 41492, sessionId: "s", name: "ffmpeg", command: "ffmpeg -i -\n -f rawvideo -", quietMs: 5 * MIN })
  expect(text.split("\n").slice(0, 2)).toEqual(["[quiet command ffmpeg (pid 41492): no activity for 5 min]", "ffmpeg -i - -f rawvideo -"])
  expect(isBackgroundNotice(text)).toBe(true)
})

describe.skipIf(process.platform === "win32")("real processes", () => {
  const open: ChildProcess[] = []
  afterEach(() => { for (const child of open.splice(0)) child.kill("SIGKILL") })
  const started = (script: string) => {
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] })
    open.push(child)
    return new Promise<ChildProcess>((resolve) => child.stdout!.once("data", () => resolve(child)))
  }

  test("a process that waits for input that never comes is found; a server is not, and a process that ended is not listed", async () => {
    const stuck = await started("process.stdin.resume(); console.log('up')")
    const server = await started("Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') }); console.log('up')")
    expect([await hasTcpSockets([stuck.pid!]), await hasTcpSockets([stuck.pid!, server.pid!])]).toEqual([false, true])
    const tracked = agentProcesses.agent(stuck.pid, "stuck", "command")
    const served = agentProcesses.agent(server.pid, "server", "command")
    const mine = () => agentProcesses.running().filter((entry) => entry.pid === stuck.pid || entry.pid === server.pid)
    const reports: QuietCommand[] = []
    const watch = createQuietCommands({ processes: mine, report: (quiet) => reports.push(quiet), quietMs: () => 300, checkMs: 1_000_000 })
    try {
      await watch.check()
      await new Promise((resolve) => setTimeout(resolve, 400))
      await watch.check()
      expect(reports).toMatchObject([{ pid: stuck.pid, sessionId: "stuck" }])
    } finally {
      watch.stop(); tracked.exited(); served.exited()
    }
    expect(mine()).toEqual([])
  }, 20_000)
})
