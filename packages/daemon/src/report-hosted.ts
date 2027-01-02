import { spawn } from "node:child_process"
import path from "node:path"
import type { Command, UsageReport, UsageWasteReport } from "@mendcode/protocol"
import type { SessionStats, Store } from "@mendcode/store"
import type { WastePrice } from "./usage-waste"

type Asked<T extends Command["type"]> = Omit<Extract<Command, { type: T }>, "type" | "id" | "clientId">
type Shared = { dir: string; now: number; defaultDirectory?: string }
export type ReportRequest = Shared & (
  | { kind: "storage" }
  | { kind: "stats"; sessionId: string }
  | { kind: "usage"; query: Asked<"usage.query">; today: string }
  | { kind: "waste"; query: Asked<"usage.waste">; features: Record<"idle_compact" | "wait_cache", boolean> })
export type HostedReport = ReturnType<Store["storageReport"]> | Omit<UsageReport, "quotas"> | UsageWasteReport | SessionStats | null
/** What only the daemon knows of the models a report names: their prices and their providers' wire formats. */
export type Tariffs = { prices: Array<[provider: string, model: string, price: WastePrice]>; types: Array<[provider: string, type: string]> }
export type ReportAnswer = { ready: true } | { models: Array<[string, string]> } | { report: HostedReport } | { error: string }

/** A database this small is read faster than a process starts. */
const HOSTED_FROM_BYTES = 32 * 1024 * 1024
/** A chat of this many events answers its figures in a few milliseconds here. */
export const STATS_HERE_EVENTS = 1_000
/** A database never read since the machine started takes a while from a slow disk; past this the process is stuck. */
const TIMEOUT_MS = 120_000

/** Whether a heavy report must leave the daemon's loop. A private database lives in the daemon's memory: no other process can read it. */
export function hostsReports(store: Store): boolean {
  return !store.privacy.status().target && store.databaseBytes() >= HOSTED_FROM_BYTES
}

const running = new Map<string, Promise<HostedReport>>()
/** Report processes at once, and questions that may wait for one: each process reads the whole database. */
const MAX_RUNNING = 2
const MAX_WAITING = 32
const waiting: Array<() => void> = []
let processes = 0

async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (processes < MAX_RUNNING) processes++
  else if (waiting.length < MAX_WAITING) await new Promise<void>((resolve) => waiting.push(resolve))
  else throw new Error("[REPORT]: too many reports are being read; try again")
  try {
    return await run()
  } finally {
    // The place passes straight to the next one waiting.
    const next = waiting.shift()
    if (next) next()
    else processes--
  }
}

/** Runs a report in a process of its own (report-host.ts). The same question asked again meanwhile waits for the same answer. */
export function hostedReport<T extends HostedReport>(request: ReportRequest, tariffs: (models: Array<[string, string]>) => Tariffs = () => ({ prices: [], types: [] }), read = ask): Promise<T> {
  const { now: _now, ...question } = request
  const key = JSON.stringify(question)
  let report = running.get(key)
  if (!report) {
    report = inTurn(() => read(request, tariffs)).finally(() => running.delete(key))
    running.set(key, report)
  }
  return report as Promise<T>
}

function ask(request: ReportRequest, tariffs: (models: Array<[string, string]>) => Tariffs): Promise<HostedReport> {
  const compiled = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main)
  const args = compiled ? ["__report-host"] : [path.join(import.meta.dir, "report-host.ts")]
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json" })
    const timer = setTimeout(() => finish(() => reject(new Error("[REPORT]: it took too long"))), TIMEOUT_MS)
    let done = false
    function finish(settle: () => void) {
      if (done) return
      done = true
      clearTimeout(timer)
      child.kill("SIGKILL")
      settle()
    }
    child.on("error", (error) => finish(() => reject(error)))
    child.on("exit", (code) => finish(() => reject(new Error(`[REPORT]: the process ended early (${code})`))))
    child.on("message", (data) => {
      const answer = data as ReportAnswer
      try {
        if ("ready" in answer) child.send(request)
        else if ("models" in answer) child.send(tariffs(answer.models))
        else if ("error" in answer) finish(() => reject(new Error(answer.error)))
        else finish(() => resolve(answer.report))
      } catch (error) { finish(() => reject(error)) }
    })
  })
}
