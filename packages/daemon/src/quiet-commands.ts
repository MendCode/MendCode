import { hasTcpSockets } from "./process-sockets"

/**
 * Finds commands that hang. A command a session started may stop for good while its process stays alive (a program that waits on a
 * pipe nobody closes): nothing ends, so no exit notice comes, and the agent waits for hours. Once a minute, only while a session has
 * a process running, the process table is read; a command whose programs used no CPU and started nothing for `quietMs` is reported
 * once to its session, which decides. Nothing is ever stopped here.
 *
 * What waits on purpose is left alone: `sleep` and polling loops, watchers, and anything with a TCP socket (a server, `ssh`, a download).
 */
export type ProcessRow = { pid: number; parent: number; cpuMs: number; name: string }
/** A process a session started: one command, or an engine (Claude Code) whose shell children are the commands. */
export type WatchedProcess = { pid: number; sessionId: string; runs: "command" | "engine" | "session" }
export type QuietCommand = { root: number; pid: number; sessionId: string; name: string; command: string; quietMs: number }

export const QUIET_LIMITS = {
  checkMs: 60_000,
  /** `processLimits.quietMinutes` when unset. */
  quietMs: 5 * 60_000,
  /** CPU a program that only waits may still use in that time (its own timers). */
  idleCpuMs: 500,
  /** A quiet command that waits on purpose is not looked at again for this long. */
  recheckMs: 10 * 60_000,
} as const

export const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"])
/** Programs whose whole job is to wait, or that only pass on what the rest of their pipe prints. */
const WAITERS = new Set(["sleep", "tail", "caffeinate", "fswatch", "inotifywait", "wait4path", "watch", "watchman", "docker", "podman", "tmux", "screen", "ssh-agent", "gpg-agent", "cat", "tee", "grep", "egrep", "rg", "ugrep", "head", "sed", "awk", "gawk", "cut", "tr", "sort", "uniq", "wc", "less"])
/** A browser a script drives keeps animating its page while the script hangs: its CPU and its helpers say nothing about progress. */
const BROWSER = /chrom(?:e|ium)|headless_shell|firefox|webkit|msedge|playwright/i
const WATCHING = /(?:^|[\s:'"])(?:--?watch(?:All)?|watch|serve|dev|preview|daemon)(?=$|[\s:='";&|)])/
/** Claude Code runs each Bash call in a shell that first loads its snapshot; its other children (MCP servers, git) are not commands. */
const CLAUDE_COMMAND = /\/shell-snapshots?\//

const nameOf = (comm: string) => comm.trim().split("/").pop()!.replace(/^-/, "")

/** Milliseconds of `[[dd-]hh:]mm:ss[.cc]`, as `ps -o time` prints it. */
export function cpuTime(text: string): number {
  const [days, rest] = text.includes("-") ? text.split("-") as [string, string] : ["0", text]
  return Math.round((rest.split(":").reduce((total, part) => total * 60 + Number(part), 0) + Number(days) * 86_400) * 1000)
}

export function parseProcesses(text: string): ProcessRow[] {
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+)$/.exec(line)
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), cpuMs: cpuTime(match[3]!), name: nameOf(match[4]!) }] : []
  })
}

async function ps(args: string[]): Promise<string> {
  if (process.platform === "win32") return ""
  try {
    const child = Bun.spawn(["ps", ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } })
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000)
    try { return await new Response(child.stdout).text() } finally { clearTimeout(timer) }
  } catch {
    return ""
  }
}

export const readProcesses = async () => parseProcesses(await ps(["-A", "-o", "pid=,ppid=,time=,comm="]))
async function readArgs(pids: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>()
  if (!pids.length) return found
  for (const line of (await ps(["-ww", "-o", "pid=,args=", "-p", pids.join(",")])).split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line)
    if (match) found.set(Number(match[1]), match[2]!)
  }
  return found
}

/** Tells which shells an engine started run a chat's command, and not a hook, an MCP server or the engine's own git: each is asked once. */
export function createCommandShells(args: (pids: number[]) => Promise<Map<number, string>> = readArgs) {
  const kinds = new Map<number, boolean>()
  return {
    async of(shells: number[], live: { has(pid: number): boolean }): Promise<ReadonlySet<number>> {
      for (const pid of kinds.keys()) if (!live.has(pid)) kinds.delete(pid)
      const unknown = shells.filter((pid) => !kinds.has(pid))
      if (unknown.length) {
        const texts = await args(unknown)
        for (const pid of unknown) kinds.set(pid, CLAUDE_COMMAND.test(texts.get(pid) ?? ""))
      }
      return new Set(shells.filter((pid) => kinds.get(pid)))
    },
    clear: () => kinds.clear(),
  }
}

type Mark = { since: number; cpu: Map<number, number>; retryAt: number; reported?: QuietCommand }

export function createQuietCommands(options: {
  /** The live processes sessions started. */
  processes(): WatchedProcess[]
  report(quiet: QuietCommand): void
  /** How long a command may be quiet; 0 turns the watch off. */
  quietMs?(): number
  now?(): number
  table?(): Promise<ProcessRow[]>
  args?(pids: number[]): Promise<Map<number, string>>
  /** Whether any of these holds a TCP socket; undefined when this machine cannot tell. */
  sockets?(pids: number[]): Promise<boolean | undefined>
  checkMs?: number
}) {
  const now = options.now ?? Date.now
  const table = options.table ?? readProcesses
  const args = options.args ?? readArgs
  const sockets = options.sockets ?? hasTcpSockets
  const marks = new Map<number, Mark>()
  const commandShells = createCommandShells(args)
  let checking = false
  let stopped = false

  async function roots(watched: WatchedProcess[], children: Map<number, ProcessRow[]>, rows: Map<number, ProcessRow>) {
    const found: Array<{ pid: number; sessionId: string }> = []
    const candidates: Array<{ pid: number; sessionId: string }> = []
    for (const entry of watched) {
      if (!rows.has(entry.pid)) continue
      if (entry.runs === "command") { found.push(entry); continue }
      for (const child of children.get(entry.pid) ?? []) if (SHELLS.has(child.name)) candidates.push({ pid: child.pid, sessionId: entry.sessionId })
    }
    const commands = await commandShells.of(candidates.map((entry) => entry.pid), rows)
    return [...found, ...candidates.filter((entry) => commands.has(entry.pid))]
  }

  async function look() {
    const limit = options.quietMs?.() ?? QUIET_LIMITS.quietMs
    const watched = limit > 0 ? options.processes().filter((entry) => entry.runs !== "session") : []
    if (!watched.length) { marks.clear(); commandShells.clear(); return }
    const list = await table()
    if (stopped || !list.length) return
    const rows = new Map(list.map((row) => [row.pid, row]))
    const children = new Map<number, ProcessRow[]>()
    for (const row of list) { const at = children.get(row.parent); if (at) at.push(row); else children.set(row.parent, [row]) }
    const live = await roots(watched, children, rows)
    const seen = new Set(live.map((root) => root.pid))
    for (const pid of marks.keys()) if (!seen.has(pid)) marks.delete(pid)
    const at = now()
    for (const root of live) {
      const tree: ProcessRow[] = []
      const visited = new Set<number>()
      const walk = (pid: number) => {
        if (visited.has(pid)) return
        visited.add(pid)
        const row = rows.get(pid)
        if (row) tree.push(row)
        for (const child of children.get(pid) ?? []) walk(child.pid)
      }
      walk(root.pid)
      const programs = tree.filter((row) => !SHELLS.has(row.name) && !WAITERS.has(row.name))
      const scripted = programs.filter((row) => !BROWSER.test(row.name))
      // The program everything waits for: one that started nothing itself. A script whose only child is its browser may be waiting for
      // the page, so the browser's own work then counts as progress.
      const last = scripted.find((row) => !(children.get(row.pid)?.length))
      const counted = last ? scripted : programs
      const cpu = new Map(counted.map((row) => [row.pid, row.cpuMs]))
      const mark = marks.get(root.pid)
      const used = mark ? [...cpu].reduce((total, [pid, ms]) => total + Math.max(0, ms - (mark.cpu.get(pid) ?? ms)), 0) : 0
      const same = mark && mark.cpu.size === cpu.size && [...cpu.keys()].every((pid) => mark.cpu.has(pid))
      if (!mark || !same || used > QUIET_LIMITS.idleCpuMs) { marks.set(root.pid, { since: at, cpu, retryAt: 0 }); continue }
      const suspect = last ?? programs.find((row) => !(children.get(row.pid)?.length))
      if (!suspect || mark.reported || at - mark.since < limit || at < mark.retryAt) continue
      const texts = await args([root.pid, ...counted.map((row) => row.pid)])
      const waits = counted.some((row) => WATCHING.test(texts.get(row.pid) ?? "")) || (await sockets(counted.map((row) => row.pid))) !== false
      if (stopped) return
      if (waits) { mark.retryAt = at + QUIET_LIMITS.recheckMs; continue }
      mark.reported = { root: root.pid, pid: suspect.pid, sessionId: root.sessionId, name: suspect.name, command: texts.get(suspect.pid) ?? suspect.name, quietMs: at - mark.since }
      options.report(mark.reported)
    }
  }

  async function check() {
    if (checking || stopped) return
    checking = true
    try { await look() } catch { /* read again at the next check */ } finally { checking = false }
  }
  const timer = setInterval(() => void check(), options.checkMs ?? QUIET_LIMITS.checkMs)
  timer.unref?.()
  return {
    check,
    /** Whether a reported command is still as it was: a notice about one that went on or ended is dropped unread. */
    stillQuiet: (quiet: QuietCommand) => marks.get(quiet.root)?.reported === quiet && alive(quiet.pid),
    stop() { stopped = true; clearInterval(timer); marks.clear(); commandShells.clear() },
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" }
}
