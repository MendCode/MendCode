import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { open, readdir } from "node:fs/promises"
import path from "node:path"
import type { Store } from "@mendcode/store"
import type { SessionId } from "@mendcode/protocol"

type Engine = "claude" | "codex" | "pi"
type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number }
type Day = Counts & { day: string }
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0
const zero = (): Counts => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }

/** Pure, metadata-only JSONL extraction. Never returns prompts, tool input/output or credentials. */
export function parseRecovery(text: string, engine: Engine) {
  const parser = createRecoveryParser(engine)
  for (const line of text.split("\n")) parser.line(line)
  return parser.result()
}

/** `parseRecovery` one line at a time, so a log of any size is read without holding it whole. */
export function createRecoveryParser(engine: Engine) {
  const ids = new Set<string>()
  const calls = new Map<string, Day>()
  let cumulative = zero()
  let skipped = 0
  function line(text: string) {
    if (!text.trim()) return
    let row: any
    try { row = JSON.parse(text) } catch { skipped++; return }
    if (!row || typeof row !== "object") { skipped++; return }
    if (engine === "claude" && typeof row.sessionId === "string") ids.add(row.sessionId)
    if (engine === "codex" && row.type === "session_meta" && typeof row.payload?.id === "string") ids.add(row.payload.id)
    if (engine === "pi" && row.type === "session" && typeof row.id === "string") ids.add(row.id)
    const at = typeof row.timestamp === "number" ? row.timestamp : Date.parse(row.timestamp)
    let key: string | undefined
    let values: Counts | undefined
    if (engine === "claude" && row.type === "assistant" && row.message?.usage && row.message.model !== "<synthetic>") {
      key = row.message.id
      const u = row.message.usage
      values = { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), cacheWrite: count(u.cache_creation_input_tokens) }
    } else if (engine === "pi" && row.type === "message" && row.message?.role === "assistant" && row.message.usage) {
      key = row.id
      const u = row.message.usage
      values = { input: count(u.input), output: count(u.output), cacheRead: count(u.cacheRead), cacheWrite: count(u.cacheWrite) }
    } else if (engine === "codex" && row.type === "event_msg" && row.payload?.type === "token_count") {
      const u = row.payload.info?.total_token_usage
      if (!u) { skipped++; return }
      const total = { input: Math.max(0, count(u.input_tokens) - count(u.cached_input_tokens)), output: count(u.output_tokens), cacheRead: count(u.cached_input_tokens), cacheWrite: 0 }
      values = zero()
      for (const k of Object.keys(values) as (keyof Counts)[]) {
        values[k] = Math.max(0, total[k] - cumulative[k])
        cumulative[k] = Math.max(cumulative[k], total[k])
      }
      key = `codex:${calls.size}`
    }
    if (!values) return
    if (typeof key !== "string" || !key || !Number.isFinite(at)) { skipped++; return }
    const old = calls.get(key)
    if (old) for (const k of Object.keys(values) as (keyof Counts)[]) values[k] = Math.max(values[k], old[k])
    calls.set(key, { ...values, day: old?.day ?? dayOf(at) })
  }
  function result() {
    const days = new Map<string, Day>()
    for (const call of calls.values()) {
      const day = days.get(call.day) ?? { day: call.day, ...zero() }
      for (const k of Object.keys(zero()) as (keyof Counts)[]) day[k] += call[k]
      days.set(call.day, day)
    }
    return { ids: [...ids], days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)), skipped }
  }
  return { line, result }
}

/** A log is streamed, so its size bounds only the time a preview takes; past this it is refused. */
const MAX_LOG_BYTES = 1024 * 1024 * 1024
const MAX_AGENT_LOGS = 500
const CHUNK_BYTES = 1024 * 1024

/** One log, line by line: a regular file (never a link) of at most 1 GiB, read up to the size it had when opened, following nothing. */
async function readLogLines(name: string, onLine: (line: string) => void) {
  const file = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_LOG_BYTES) throw new Error("Session file must be a regular file of at most 1 GiB")
    const decoder = new TextDecoder()
    const buffer = Buffer.alloc(CHUNK_BYTES)
    let offset = 0
    let rest = ""
    while (offset < stat.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(CHUNK_BYTES, stat.size - offset), offset)
      if (!bytesRead) throw new Error("Session file changed; preview again")
      offset += bytesRead
      const lines = (rest + decoder.decode(buffer.subarray(0, bytesRead), { stream: true })).split("\n")
      rest = lines.pop() ?? ""
      for (const line of lines) onLine(line)
    }
    onLine(rest + decoder.decode())
  } finally { await file.close() }
}

/** The sub-agent logs Claude Code keeps beside a session's log; none when it ran no agent. */
async function claudeAgentLogs(sessionLog: string) {
  const folder = path.join(sessionLog.slice(0, -".jsonl".length), "subagents")
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const logs = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl")).map((entry) => path.join(folder, entry.name)).sort()
  if (logs.length > MAX_AGENT_LOGS) throw new Error(`More than ${MAX_AGENT_LOGS} sub-agent logs; recovery refused`)
  return logs
}

export async function recoverUsage(store: Store, command: { sessionId: SessionId; engine: Engine; action: "preview" | "apply" | "undo"; file?: string | undefined; fingerprint?: string | undefined }, restore?: import("./session-import-source").BeforeResume) {
  if (!store.hasSession(command.sessionId)) throw new Error("Unknown MendCode session")
  if (store.sessionsWithActiveTurn().some((s) => s.sessionId === command.sessionId)) throw new Error("Stop the session before recovering usage")
  if (command.action === "undo") { store.usageRecovery.undo(command.sessionId, command.engine); return { undone: true } }
  const binding = store.engineBindings.get(command.sessionId, command.engine)
  if (!binding) throw new Error("This session has no binding for the selected harness")
  if (store.engineBindings.owners(command.engine, binding).length !== 1) throw new Error("Shared harness binding is ambiguous; recovery refused")
  if (!command.file?.endsWith(".jsonl")) throw new Error("Select a harness session .jsonl file")
  const parser = createRecoveryParser(command.engine)
  const file = command.file
  const read = async () => {
    await readLogLines(file, parser.line)
    // Keep the reservation through the last sub-agent, not just the main log.
    if (command.engine === "claude") for (const log of await claudeAgentLogs(file)) await readLogLines(log, parser.line)
  }
  if (command.engine === "claude" && restore) {
    const { withClaudeLog } = await import("./session-import-source")
    await withClaudeLog(binding, restore, read)
  } else await read()
  const parsed = parser.result()
  const matches = command.engine === "pi" ? command.file === binding : parsed.ids.length === 1 && parsed.ids[0] === binding
  if (!matches) throw new Error("Log does not match this session's harness binding")
  if (!parsed.days.length) throw new Error("No supported usage records found")
  if (store.engineBindings.get(command.sessionId, command.engine) !== binding) throw new Error("Harness binding changed; preview again")
  if (store.sessionsWithActiveTurn().some((s) => s.sessionId === command.sessionId)) throw new Error("Session became active; preview again")
  const rows = store.usageRecovery.preview(command.sessionId, command.engine, parsed.days)
  const fingerprint = createHash("sha256").update(JSON.stringify({ binding, sessionId: command.sessionId, engine: command.engine, rows })).digest("hex")
  if (command.action === "apply") {
    if (command.fingerprint !== fingerprint) throw new Error("Preview changed or missing; preview again before applying")
    store.usageRecovery.save(rows.map((row) => row.observed))
  }
  return { action: command.action, fingerprint, engine: command.engine, rows, skipped: parsed.skipped, warning: "Conservative daily reconciliation; partial logs may undercount. No costs, reasoning or call counts are inferred." }
}
