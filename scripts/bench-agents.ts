// Measure native child tasks against a local provider that never completes its response.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { freemem, totalmem } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { SessionId } from "@mendcode/protocol"
import { z } from "../packages/daemon/node_modules/zod"
import { processStats } from "./perf-proc"

const ROOT = path.join(import.meta.dir, "..")
const positive = z.number().int().positive().safe()
const PER_PARENT = 64

export function parseArgs(args: string[]) {
  if (args.length !== 2 || args[0] !== "--agents" || !/^\d+(,\d+)*$/.test(args[1] ?? "")) throw new Error("usage: --agents N[,N...]")
  return args[1]!.split(",").map((n) => positive.parse(Number(n)))
}

export function summary(input: { requested: number; waiting: number; idleMB: number | null; waitingMB: number | null; cpuMs: number | null; elapsedMs: number | null; stopMs: number | null; errors: string[] }) {
  return { ...input, memoryPerAgentMB: input.waiting && input.waitingMB !== null && input.idleMB !== null ? (input.waitingMB - input.idleMB) / input.waiting : null, cpuPercent: input.elapsedMs && input.cpuMs !== null ? input.cpuMs / input.elapsedMs * 100 : null }
}

export function workloadReady(waiting: number, admitted: number) {
  return waiting > 0 && waiting === admitted
}

export async function bounded<T>(start: () => Promise<T>, check: () => void): Promise<T> {
  check()
  let timer: ReturnType<typeof setInterval> | undefined
  try { return await Promise.race([start(), new Promise<never>((_, reject) => { timer = setInterval(() => { try { check() } catch (error) { reject(error) } }, 100) })]) }
  finally { if (timer) clearInterval(timer) }
}

export function sameStreams<T>(snapshot: Map<string, T | undefined>, pending: Map<string, T>) {
  return [...snapshot].every(([marker, stream]) => stream !== undefined && pending.get(marker) === stream)
}

export function availableMemory() {
  if (process.platform === "darwin") {
    const result = Bun.spawnSync(["/usr/bin/vm_stat"], { stdout: "pipe", stderr: "pipe" })
    const text = result.stdout.toString()
    const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1])
    const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, "m").exec(text)?.[1])
    const available = (pages("Pages free") + pages("Pages inactive")) * pageSize
    if (result.exitCode !== 0 || !Number.isFinite(available)) throw new SafetyError("available memory unavailable")
    return available
  }
  if (process.platform === "linux") {
    const kb = Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1])
    if (!Number.isFinite(kb)) throw new SafetyError("available memory unavailable")
    return kb * 1024
  }
  return freemem()
}

class SafetyError extends Error {}
let interrupted = false
const interrupt = () => { interrupted = true }

async function measure(requested: number) {
  let dir: string | undefined
  let child: ReturnType<typeof spawnDaemon> | undefined
  let client: ReturnType<typeof createClient> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  let diagnostics = ""
  let stderr: Promise<void> | undefined
  const pending = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
  const ids = new Map<string, string>()
  const errors: string[] = []
  let waiting = 0, idleMB: number | null = null, waitingMB: number | null = null, cpuMs: number | null = null, elapsedMs: number | null = null, stopMs: number | null = null
  let cancelled = false
  const deadline = Date.now() + 30_000
  let lastMemoryCheck = 0
  const check = () => {
    if (interrupted) throw new SafetyError("interrupted")
    if (Date.now() >= deadline) throw new SafetyError("step timeout")
    if (Date.now() - lastMemoryCheck >= 1000) {
      lastMemoryCheck = Date.now()
      const available = availableMemory(), reserve = Math.max(1024 ** 3, totalmem() * 0.1)
      if (available < reserve) throw new SafetyError(`memory safety limit: available ${Math.round(available / 1048576)} MiB, reserve ${Math.ceil(reserve / 1048576)} MiB`)
    }
  }
  const safe = <T>(start: () => Promise<T>) => bounded(start, check)
  try {
    check()
    dir = mkdtempSync(path.join(ROOT, ".bench-agents-"))
    const home = path.join(dir, "home"), project = path.join(dir, "project")
    mkdirSync(home); mkdirSync(project)
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
      const body = await req.text()
      const marker = /benchmark-agent-\d+/.exec(body)?.[0]
      if (!marker || pending.has(marker)) return new Response("invalid or duplicate inference", { status: 400 })
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        pending.set(marker, controller)
        req.signal.addEventListener("abort", () => { if (pending.get(marker) === controller) pending.delete(marker) }, { once: true })
      } }), { headers: { "content-type": "text/event-stream" } })
    } })
    check()
    child = spawnDaemon(dir, home, project)
    const readerErr = child.stderr.getReader()
    stderr = (async () => { while (true) { const chunk = await readerErr.read(); if (chunk.done) break; diagnostics = (diagnostics + new TextDecoder().decode(chunk.value)).slice(-2000) } })()
    const reader = child.stdout.getReader(), decoder = new TextDecoder()
    let text = ""
    while (!text.includes("\n")) { const chunk = await safe(() => reader.read()); if (chunk.done) throw new Error("daemon exited before ready"); text += decoder.decode(chunk.value) }
    const socket = z.object({ socketPath: z.string() }).parse(JSON.parse(text.split("\n")[0]!)).socketPath
    client = createClient({ socketPath: socket, name: "bench-agents", reconnect: false })
    await safe(() => client!.connect())
    const send = async (command: Parameters<ReturnType<typeof createClient>["send"]>[0]) => { const result = await safe(() => client!.send(command)); if (!result.ok) throw new Error(`${command.type}: ${result.error.code}: ${result.error.message}`); return result.result }
    await send({ type: "providers.set", provider: "bench", providerType: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: "test", enabled: true, models: [{ id: "bench" }] })
    // The daemon runs 4 children of a parent unless told otherwise, and never more than 64: larger samples use several parents.
    const limit = Math.min(requested, PER_PARENT)
    await send({ type: "settings.set", patch: { subagentMaxChildren: limit, subagentMaxDescendants: limit } })
    const parents: SessionId[] = []
    for (let i = 0; i < Math.ceil(requested / PER_PARENT); i++) {
      const created = await send({ type: "session.create", directory: project })
      const sessionId = z.string().parse(created?.sessionId) as SessionId
      await send({ type: "session.permission.set", sessionId, mode: "full" })
      await send({ type: "session.model.set", sessionId, choice: { model: "bench:bench" } })
      parents.push(sessionId)
    }
    const idle = processStats(child.pid); if (!idle) throw new Error("daemon stats unavailable")
    idleMB = idle.rssMB
    for (let i = 0; i < requested; i++) {
      const marker = `benchmark-agent-${i}`
      try {
        const result = await send({ type: "task.run", sessionId: parents[Math.floor(i / PER_PARENT)]!, input: { description: "Benchmark", prompt: `Wait ${marker}`, background: true } })
        ids.set(marker, z.object({ task: z.object({ taskId: z.string() }) }).parse(result).task.taskId)
      } catch (error) { if (error instanceof SafetyError) throw error; errors.push(String(error)); break }
    }
    const running = async () => {
      const tasks: { taskId: string; state: string }[] = []
      for (const sessionId of parents) tasks.push(...z.array(z.object({ taskId: z.string(), state: z.string() })).parse((await send({ type: "task.list", sessionId }))?.tasks))
      return tasks.filter((task) => task.state === "running")
    }
    while (true) {
      const tasks = await running()
      waiting = [...ids].filter(([marker, id]) => pending.has(marker) && tasks.some((task) => task.taskId === id)).length
      if (waiting === ids.size || tasks.length < ids.size) break
      await safe(() => Bun.sleep(50))
    }
    if (!workloadReady(waiting, ids.size)) errors.push(`incomplete workload: ${waiting} of ${ids.size} admitted agents waiting`)
    else {
      const streams = new Map([...ids.keys()].map((marker) => [marker, pending.get(marker)]))
      const before = processStats(child.pid); if (!before) throw new Error("daemon stats unavailable")
      const started = performance.now(); await safe(() => Bun.sleep(500)); const elapsed = performance.now() - started
      const after = processStats(child.pid); if (!after) throw new Error("daemon stats unavailable")
      const tasks = await running()
      if (sameStreams(streams, pending) && [...ids].every(([, id]) => tasks.some((task) => task.taskId === id))) { waitingMB = after.rssMB; cpuMs = after.cpuMs - before.cpuMs; elapsedMs = elapsed }
      else errors.push("incomplete workload during sampling")
    }
    const stopStart = performance.now()
    for (const sessionId of parents) await send({ type: "session.control", sessionId, action: "stop" })
    while ((await running()).length) await safe(() => Bun.sleep(50))
    stopMs = performance.now() - stopStart
  } catch (error) {
    cancelled = error instanceof SafetyError
    errors.push(String(error))
  } finally {
    const dispose = async (name: string, fn: () => void | Promise<void>) => { try { await fn() } catch (error) { errors.push(`${name}: ${String(error)}`) } }
    await dispose("client cleanup", () => client?.close())
    await dispose("provider streams cleanup", () => { for (const controller of pending.values()) { try { controller.close() } catch (error) { errors.push(`provider stream: ${String(error)}`) } } })
    await dispose("provider cleanup", () => { server?.stop(true) })
    await dispose("daemon cleanup", async () => { if (child) { child.kill("SIGTERM"); const timer = setTimeout(() => child?.kill("SIGKILL"), 2000); try { await child.exited; await stderr } finally { clearTimeout(timer) } } })
    await dispose("directory cleanup", () => { if (dir) rmSync(dir, { recursive: true, force: true }) })
  }
  if (diagnostics && errors.length) errors.push(`daemon stderr: ${diagnostics.replaceAll(dir ?? "", "[temporary]").replace(/(?:sk|key|token|secret)[-_:= ]+\S+/gi, "[redacted]").slice(-1000)}`)
  console.log(JSON.stringify(summary({ requested, waiting, idleMB, waitingMB, cpuMs, elapsedMs, stopMs, errors })))
  return { cancelled, failed: errors.length > 0 }
}

function spawnDaemon(dir: string, home: string, project: string) {
  return Bun.spawn([process.execPath, path.join(ROOT, "apps/cli/src/entry.ts"), "__daemon", "--dir", dir, "--engine", "native", "--cwd", project, "--local-only"], { cwd: project, env: { PATH: process.env.PATH, HOME: home, TMPDIR: dir }, stdout: "pipe", stderr: "pipe" })
}

if (import.meta.main) {
  process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt)
  try {
    for (const size of parseArgs(process.argv.slice(2))) {
      const result = await measure(size)
      if (result.failed) process.exitCode = 1
      if (result.cancelled || interrupted) break
    }
  } catch (error) { console.error(String(error)); process.exitCode = 1 }
  finally { process.off("SIGINT", interrupt); process.off("SIGTERM", interrupt) }
}
