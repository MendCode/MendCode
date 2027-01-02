import { readFileSync, statfsSync } from "node:fs"
import os from "node:os"
import { createCommandShells, readProcesses, SHELLS, type ProcessRow, type WatchedProcess } from "./quiet-commands"

/**
 * Notices when this machine cannot keep up while chats work (docs/host-load.md). Nothing waits and nothing is stopped: the heavy
 * commands of the chats get a lower priority, so the system and the user's own programs go first and the commands still use every
 * free core; each chat is told once, so its agent stops adding heavy runs; the terminals show what uses the most.
 *
 * The readings are a few system calls every `checkMs`, only while a chat works. The process table is read only while the machine is
 * short of processor or hot.
 */
export type LoadLevel = "none" | "elevated" | "severe"
export type LoadKind = "cpu" | "memory" | "heat" | "disk"
export type LoadLevels = Record<LoadKind, LoadLevel>
export type LoadSample = {
  /** One-minute load average per core, and the share of processor time idle since the previous sample. */
  loadPerCpu?: number | undefined
  cpuIdle?: number | undefined
  /** macOS `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. */
  macMemory?: number | undefined
  /** Linux `/proc/pressure/memory` averages over 10 s, in percent, and the share of memory available. */
  memorySome?: number | undefined
  memoryFull?: number | undefined
  memoryAvailable?: number | undefined
  /** macOS thermal pressure: 0 nominal, 1 moderate, 2 heavy, 3 or more trapping. */
  heat?: number | undefined
  diskFree?: number | undefined
  diskTotal?: number | undefined
}
/** What uses the most processor: a chat's command, or (`sessionId` unset) a program no chat started. */
export type LoadTop = { sessionId?: string; name: string; cores: number }
export type LoadReport = { level: LoadLevel; kinds: LoadKind[]; cores: number; load?: number; top?: LoadTop }

export const HOST_LOAD = {
  checkMs: 10_000,
  /** A level must hold for this many samples in a row before anyone hears of it. */
  sustained: 2,
  /** A chat is told again only after this long. */
  tellAgainMs: 15 * 60_000,
  /** A command below this many cores is left at its priority. */
  heavyCores: 0.5,
  /** `nice` of a heavy command. Only an administrator can raise it back, so it must cost nothing on a free machine, and it does not. */
  nice: 10,
} as const

export const CALM: LoadLevels = { cpu: "none", memory: "none", heat: "none", disk: "none" }
const RANK = { none: 0, elevated: 1, severe: 2 } as const
/** A level is left only well below where it was entered, so it does not flicker. */
const EXIT = 0.4
const BUSY_IDLE = 0.1
const GIB = 1024 ** 3
const worst = (levels: LoadLevel[]) => levels.reduce((left, right) => RANK[right] > RANK[left] ? right : left, "none")

function cpuLevel(before: LoadLevel, load: number, idle: number): LoadLevel {
  const holds = (level: "elevated" | "severe", limit: number) => RANK[before] >= RANK[level]
    ? load >= limit * EXIT && idle < BUSY_IDLE / EXIT
    : load >= limit && idle < BUSY_IDLE
  return holds("severe", 3) ? "severe" : holds("elevated", 1.5) ? "elevated" : "none"
}

function memoryLevel(sample: LoadSample): LoadLevel {
  if (sample.macMemory !== undefined) return sample.macMemory >= 4 ? "severe" : sample.macMemory >= 2 ? "elevated" : "none"
  if (sample.memorySome === undefined || (sample.memoryAvailable ?? 0) > 0.1) return "none"
  return (sample.memoryFull ?? 0) >= 10 ? "severe" : sample.memorySome >= 10 ? "elevated" : "none"
}

/** The levels after `sample`. A reading this machine does not give counts as calm. */
export function nextLevels(before: LoadLevels, sample: LoadSample): LoadLevels {
  const { loadPerCpu, cpuIdle, heat = 0, diskFree, diskTotal } = sample
  return {
    cpu: loadPerCpu === undefined || cpuIdle === undefined ? "none" : cpuLevel(before.cpu, loadPerCpu, cpuIdle),
    memory: memoryLevel(sample),
    heat: heat >= 3 ? "severe" : heat >= 2 ? "elevated" : "none",
    disk: diskFree !== undefined && diskTotal !== undefined && diskFree < Math.min(5 * GIB, diskTotal * 0.05) * (before.disk === "none" ? 1 : 1.25) ? "severe" : "none",
  }
}

type Native = { memory(): number | undefined; heat(): number | undefined }
function macReadings(): Native | undefined {
  try {
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi")
    const { symbols } = dlopen("libSystem.B.dylib", {
      sysctlbyname: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
      notify_register_check: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
      notify_get_state: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.u32 },
    })
    const memoryName = Buffer.from("kern.memorystatus_vm_pressure_level\0")
    const value = new Int32Array(1)
    const size = new BigUint64Array(1)
    const token = new Int32Array(1)
    const state = new BigUint64Array(1)
    const hot = symbols.notify_register_check(ptr(Buffer.from("com.apple.system.thermalpressurelevel\0")), ptr(token)) === 0
    return {
      memory() {
        size[0] = 4n
        return symbols.sysctlbyname(ptr(memoryName), ptr(value), ptr(size), null, 0n) === 0 ? value[0] : undefined
      },
      heat: () => hot && symbols.notify_get_state(token[0]!, ptr(state)) === 0 ? Number(state[0]) : undefined,
    }
  } catch {
    return undefined
  }
}

function linuxMemory(): Pick<LoadSample, "memorySome" | "memoryFull" | "memoryAvailable"> {
  try {
    const pressure = readFileSync("/proc/pressure/memory", "utf8")
    const info = readFileSync("/proc/meminfo", "utf8")
    const field = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(info)?.[1])
    return {
      memorySome: Number(/^some avg10=([\d.]+)/m.exec(pressure)?.[1]),
      memoryFull: Number(/^full avg10=([\d.]+)/m.exec(pressure)?.[1] ?? 0),
      memoryAvailable: field("MemAvailable") / field("MemTotal"),
    }
  } catch {
    return {}
  }
}

/** Reads this machine; `folder` is on the disk to watch. */
export function createLoadReader({ folder, platform = process.platform }: { folder: string; platform?: NodeJS.Platform }): () => LoadSample {
  const native = platform === "darwin" ? macReadings() : undefined
  let before: { idle: number; total: number } | undefined
  return () => {
    const cores = os.cpus()
    const now = { idle: 0, total: 0 }
    for (const { times } of cores) { now.idle += times.idle; now.total += times.user + times.nice + times.sys + times.irq + times.idle }
    const spent = before ? now.total - before.total : 0
    const cpuIdle = before && spent > 0 ? (now.idle - before.idle) / spent : undefined
    before = now
    let disk: { diskFree: number; diskTotal: number } | undefined
    try { const stats = statfsSync(folder); disk = { diskFree: stats.bavail * stats.bsize, diskTotal: stats.blocks * stats.bsize } } catch { /* unknown */ }
    return {
      // Windows has no load average.
      ...(platform === "win32" || !cores.length ? {} : { loadPerCpu: os.loadavg()[0]! / cores.length }),
      cpuIdle,
      ...(native ? { macMemory: native.memory(), heat: native.heat() } : platform === "linux" ? linuxMemory() : {}),
      ...disk,
    }
  }
}

/** Cores each process used between two readings of the table. */
export function coresUsed(before: ReadonlyMap<number, number>, rows: readonly ProcessRow[], elapsedMs: number): Map<number, number> {
  const used = new Map<number, number>()
  // One that was not there before used all its time since; one that took a dead one's number would come out negative.
  for (const row of rows) used.set(row.pid, Math.max(0, row.cpuMs - (before.get(row.pid) ?? 0)) / Math.max(1, elapsedMs))
  return used
}

/** The shells engines started: a chat's commands, but also hooks, MCP servers and the engine's own git. */
export function engineShells(watched: readonly WatchedProcess[], rows: readonly ProcessRow[]): number[] {
  const engines = new Set(watched.filter((entry) => entry.runs === "engine").map((entry) => entry.pid))
  return rows.filter((row) => engines.has(row.parent) && SHELLS.has(row.name)).map((row) => row.pid)
}

/** The processes of each chat's commands: below a command, or below one of `shells`, those of an engine that run a command. Engines themselves are never in it. */
export function commandProcesses(watched: readonly WatchedProcess[], rows: readonly ProcessRow[], shells: ReadonlySet<number>): Map<number, string> {
  const live = new Set(rows.map((row) => row.pid))
  const children = new Map<number, number[]>()
  for (const row of rows) { const at = children.get(row.parent); if (at) at.push(row.pid); else children.set(row.parent, [row.pid]) }
  const engines = new Set(watched.filter((entry) => entry.runs === "engine").map((entry) => entry.pid))
  const owner = new Map<number, string>()
  const walk = (pid: number, sessionId: string) => {
    if (owner.has(pid) || engines.has(pid)) return
    owner.set(pid, sessionId)
    for (const child of children.get(pid) ?? []) walk(child, sessionId)
  }
  for (const entry of watched) {
    if (!live.has(entry.pid)) continue
    if (entry.runs !== "engine") walk(entry.pid, entry.sessionId)
    else for (const child of children.get(entry.pid) ?? []) if (shells.has(child)) walk(child, entry.sessionId)
  }
  return owner
}

const LABEL: Record<LoadKind, string> = { cpu: "out of free processor time", memory: "low on memory", heat: "hot and slowed down by the system", disk: "almost out of disk space" }

/** The line a chat's agent reads once, after a tool result. */
export function loadNote(kinds: readonly LoadKind[]): string {
  const advice = kinds.every((kind) => kind === "disk")
    ? "Avoid writing large files and remove the temporary ones you made."
    : "Keep working, but run heavy commands (builds, test suites, benchmarks) one at a time and only the part you need; light commands are fine."
  return `[load] This computer is ${kinds.map((kind) => LABEL[kind]).join(" and ")}, from all the work on it. Nothing is blocked. ${advice}`
}

export function createHostLoad(options: {
  read(): LoadSample
  /** Whether any chat works; the watch ends when none does. */
  working(): boolean
  /** Whether the user still wants the watch: asked again after the slow reads, before anything is changed or said. */
  enabled?(): boolean
  /** The live processes chats started. */
  processes(): WatchedProcess[]
  /** The state for the terminals, when it changes. */
  publish(report: LoadReport): void
  now?(): number
  table?(): Promise<ProcessRow[]>
  args?(pids: number[]): Promise<Map<number, string>>
  priority?: { get(pid: number): number; set(pid: number, nice: number): void }
  checkMs?: number
}) {
  const now = options.now ?? Date.now
  const table = options.table ?? readProcesses
  const priority = options.priority ?? { get: os.getPriority, set: os.setPriority }
  const commandShells = createCommandShells(options.args)
  const cores = Math.max(1, os.cpus().length)
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** Samples in a row each kind has been above calm. */
  const held: Record<LoadKind, number> = { cpu: 0, memory: 0, heat: 0, disk: 0 }
  /** Samples in a row each kind has been severe. */
  const severe: Record<LoadKind, number> = { cpu: 0, memory: 0, heat: 0, disk: 0 }
  let last: { at: number; cpu: Map<number, number> } | undefined
  let shown = "none"
  let shownLoad = 0
  const told = new Map<string, number>()
  const off = () => stopped || options.enabled?.() === false
  const strained = () => (Object.keys(held) as LoadKind[]).filter((kind) => held[kind] >= HOST_LOAD.sustained)

  /** The levels that have held: only these are left at the lower limit, a first reading confirms nothing. */
  const confirmed = (): LoadLevels => {
    const level = (kind: LoadKind): LoadLevel => severe[kind] >= HOST_LOAD.sustained ? "severe" : held[kind] >= HOST_LOAD.sustained ? "elevated" : "none"
    return { cpu: level("cpu"), memory: level("memory"), heat: level("heat"), disk: level("disk") }
  }

  /** Lowers the chats' heavy commands (`lower`) and finds what uses the most. The first reading only sets the start of the count. */
  async function lookAtProcesses(lower: boolean): Promise<LoadTop | undefined> {
    const rows = await table()
    // A table that could not be read: counting from nothing would charge every process its whole life.
    if (!rows.length) { last = undefined; return undefined }
    const at = now()
    const before = last
    last = { at, cpu: new Map(rows.map((row) => [row.pid, row.cpuMs])) }
    if (!before || off()) return undefined
    const used = coresUsed(before.cpu, rows, at - before.at)
    const watched = options.processes()
    const owner = commandProcesses(watched, rows, await commandShells.of(engineShells(watched, rows), new Set(rows.map((row) => row.pid))))
    if (off()) return undefined
    const chats = new Map<string, LoadTop & { most: number }>()
    let other: LoadTop | undefined
    for (const row of rows) {
      const share = used.get(row.pid)!
      const sessionId = owner.get(row.pid)
      if (!sessionId) { if (share > (other?.cores ?? 0)) other = { name: row.name, cores: share }; continue }
      const chat = chats.get(sessionId) ?? { sessionId, name: row.name, cores: 0, most: 0 }
      chat.cores += share
      if (share > chat.most) { chat.most = share; chat.name = row.name }
      chats.set(sessionId, chat)
      if (!lower || share < HOST_LOAD.heavyCores) continue
      try { if (priority.get(row.pid) < HOST_LOAD.nice) priority.set(row.pid, HOST_LOAD.nice) } catch { /* it ended, or is not ours */ }
    }
    const chat = [...chats.values()].sort((left, right) => right.cores - left.cores)[0]
    const top = chat && chat.cores >= (other?.cores ?? 0) ? { sessionId: chat.sessionId!, name: chat.name, cores: chat.cores } : other
    return top && top.cores >= HOST_LOAD.heavyCores ? { ...top, cores: Math.round(top.cores * 10) / 10 } : undefined
  }

  function publish(load: number | undefined, top: LoadTop | undefined) {
    // The agents hear of a busy machine; the user only of one in trouble: a level that is severe, or a processor slowed down by heat.
    const grave = (kind: LoadKind) => severe[kind] >= HOST_LOAD.sustained
    const kinds = strained().filter((kind) => kind === "heat" || grave(kind))
    const level = worst(kinds.map((kind) => grave(kind) ? "severe" : "elevated"))
    // The figures move at every sample; the terminals hear of another state, another culprit or a load a quarter away from the one shown.
    const key = kinds.length ? `${level}:${kinds.join()}:${top?.sessionId ?? ""}:${top?.name ?? ""}` : "none"
    const figure = load === undefined ? 0 : Math.round(load * cores)
    if (key === shown && (key === "none" || Math.abs(figure - shownLoad) * 4 <= shownLoad)) return
    shown = key
    shownLoad = figure
    options.publish({ level, kinds, cores, ...(load !== undefined ? { load: figure } : {}), ...(top ? { top } : {}) })
  }

  async function check() {
    const sample = options.read()
    const levels = nextLevels(confirmed(), sample)
    for (const kind of Object.keys(held) as LoadKind[]) {
      held[kind] = levels[kind] === "none" ? 0 : held[kind] + 1
      severe[kind] = levels[kind] === "severe" ? severe[kind] + 1 : 0
    }
    const busy = levels.cpu !== "none" || levels.heat !== "none"
    if (!busy) last = undefined
    const top = busy ? await lookAtProcesses(strained().some((kind) => kind === "cpu" || kind === "heat")) : undefined
    if (!off()) publish(sample.loadPerCpu, top)
  }

  function calm() {
    for (const kind of Object.keys(held) as LoadKind[]) held[kind] = severe[kind] = 0
    commandShells.clear()
    last = undefined
    if (shown !== "none") { shown = "none"; options.publish({ level: "none", kinds: [], cores }) }
  }

  function schedule() {
    timer = setTimeout(async () => {
      if (!options.working()) { timer = undefined; return calm() }
      try { await check() } catch { /* read again at the next check */ }
      if (!stopped) schedule()
    }, options.checkMs ?? HOST_LOAD.checkMs)
    timer.unref?.()
  }

  return {
    /** A chat began to work: the watch runs until none does. */
    arm() { if (!timer && !stopped) { options.read(); schedule() } },
    check,
    /** The line for a chat's agent, once per `tellAgainMs` while the machine is short of something. */
    note(sessionId: string): string | undefined {
      const kinds = strained()
      if (!kinds.length) return undefined
      const at = now()
      if (at - (told.get(sessionId) ?? -Infinity) < HOST_LOAD.tellAgainMs) return undefined
      for (const [id, since] of told) if (at - since >= HOST_LOAD.tellAgainMs) told.delete(id)
      told.set(sessionId, at)
      return loadNote(kinds)
    },
    stop() { stopped = true; clearTimeout(timer); timer = undefined },
  }
}
export type HostLoad = ReturnType<typeof createHostLoad>
