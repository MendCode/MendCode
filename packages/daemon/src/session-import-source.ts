import { closeSync, constants, openSync, readdirSync, readSync, statSync } from "node:fs"
import { open } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileSignature, SESSION_IMPORT_MAX_BYTES, type SessionTranscript } from "@mendcode/protocol"
import { detectForeign, foreignTranscript, type ForeignKind } from "./session-import-foreign"

/** A foreign transcript can be long (tool output); this bounds what one import reads, before translation trims it. */
export const FOREIGN_MAX_BYTES = 64 * 1024 * 1024
const CANDIDATES = 12
const SCANNED_ROLLOUTS = 400

export type ForeignHomes = { claude?: string; codex?: string }
export const defaultHomes = (env: NodeJS.ProcessEnv = process.env): Required<ForeignHomes> => ({
  claude: env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude"),
  codex: env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex"),
})

export type BeforeResume = (externalId: string) => Promise<void>

// Reserve synchronously, before any disk I/O. A pack skips a busy id; a reader waits for a pack already in flight.
let pending: Map<string, Promise<void>> | undefined
let packing: Map<string, AbortController> | undefined
async function exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
  const locks = pending ??= new Map<string, Promise<void>>()
  const previous = locks.get(id)
  let release!: () => void
  const done = new Promise<void>((resolve) => { release = resolve })
  locks.set(id, done)
  try {
    if (previous) await previous
    return await work()
  } finally {
    if (locks.get(id) === done) locks.delete(id)
    release()
  }
}

export async function tryPackClaude<T>(id: string, pack: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  if (pending?.has(id)) return undefined
  return exclusive(id, async () => {
    const controller = new AbortController()
    const active = packing ??= new Map<string, AbortController>()
    active.set(id, controller)
    try { return await pack(controller.signal) } finally { active.delete(id) }
  })
}

/** Pass the raw restore function, not the already locked engine callback. */
export function withClaudeLog<T>(id: string, restore: BeforeResume, read: () => Promise<T>): Promise<T> {
  packing?.get(id)?.abort()
  return exclusive(id, async () => {
    await restore(id)
    return read()
  })
}

export function claudeBeforeResume(restore: BeforeResume): BeforeResume {
  return (id) => withClaudeLog(id, restore, async () => {})
}

/** Shared by the Claude engine and explicit readers. Private data directories have no implicit foreign home. */
export function claudeRestore(store: import("@mendcode/store").Store, dir: string, projectsDir: string): BeforeResume {
  return async externalId => {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(externalId)) return
    if (!projectsDir) {
      const target = path.join(dir, "claude-cold", `${externalId}.mzc`)
      if (statSync(target, { throwIfNoEntry: false }) || statSync(`${target}.pending`, { throwIfNoEntry: false })) throw new Error("[COLD]: restore with the original Claude home before resuming this session")
      return
    }
    const { restoreClaudeSession } = await import("./claude-cold/pack")
    if (await restoreClaudeSession({ projectsDir, coldDir: path.join(dir, "claude-cold"), externalId, privacy: store.privacyFiles })) {
      store.cold.forget("claude", externalId)
    }
  }
}

/** Regular file only, no symlink at the end, bounded, decoded leniently (transcripts may carry odd bytes). */
export async function readRegular(file: string, max = FOREIGN_MAX_BYTES, restore?: BeforeResume): Promise<{ text: string; mtime: number }> {
  if (restore && file.endsWith(".jsonl")) {
    const dir = path.dirname(file)
    const owner = path.basename(dir) === "subagents" ? path.basename(path.dirname(dir)) : path.basename(file, ".jsonl")
    return withClaudeLog(owner, restore, () => readRegular(file, max))
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error("Import source must be a regular file")
    if (info.size > max) throw new Error(`Import exceeds ${max} bytes`)
    return { text: await handle.readFile({ encoding: "utf8" }), mtime: Math.floor(info.mtimeMs) }
  } finally { await handle.close() }
}

const safe = <T>(read: () => T[]): T[] => { try { return read() } catch { return [] } }

/** Claude Code keeps a project's sessions in `projects/<path with every non-alphanumeric character as "-">/`. */
type ClaudeLogs = import("@mendcode/store").Store["cold"]["claudeLogs"]
function claudeFiles(home: string, directory: string, logs?: ClaudeLogs): Candidate[] {
  const root = path.join(home, "projects", path.resolve(directory).replace(/[^a-zA-Z0-9]/g, "-"))
  const files = safe(() => readdirSync(root)).filter(name => name.endsWith(".jsonl")).flatMap(name => safe(() => [candidate({ file: path.join(root, name), kind: "claude-code" })]))
  for (const { externalId, mtime } of logs?.(path.basename(root)) ?? []) {
    if (!/^[\w-]{1,160}$/.test(externalId)) continue
    const file = path.join(root, `${externalId}.jsonl`)
    if (!files.some(entry => entry.file === file)) files.push({ file, kind: "claude-code", mtime, version: `cold:${mtime}` })
  }
  return files
}

/** A transcript file: when it was last written (newest first) and `version`, which changes whenever its content does. */
type Candidate = { file: string; kind: ForeignKind; mtime: number; version: string }
function candidate({ file, kind }: { file: string; kind: ForeignKind }): Candidate {
  const info = statSync(file)
  return { file, kind, mtime: info.mtimeMs, version: fileSignature(info) }
}

/** Codex files by date; a rollout belongs to the project whose directory its first row (`session_meta`) names. */
function codexFiles(home: string, directory: string): Candidate[] {
  const root = path.join(home, "sessions")
  const wanted = path.resolve(directory)
  const sorted = (dir: string) => safe(() => readdirSync(dir)).sort().reverse()
  const out: Candidate[] = []
  let scanned = 0
  for (const year of sorted(root)) for (const month of sorted(path.join(root, year))) for (const day of sorted(path.join(root, year, month))) for (const name of sorted(path.join(root, year, month, day))) {
    if (!/^rollout-.*\.jsonl$/.test(name) || scanned >= SCANNED_ROLLOUTS) continue
    scanned++
    const file = path.join(root, year, month, day, name)
    try {
      const head = headOf(file)
      const meta = JSON.parse(head) as { type?: string; payload?: { cwd?: unknown }; cwd?: unknown }
      const cwd = meta.payload?.cwd ?? meta.cwd
      if (typeof cwd === "string" && path.resolve(cwd) === wanted) out.push(candidate({ file, kind: "codex" }))
    } catch { /* unreadable or foreign first line: not ours */ }
  }
  return out
}

function headOf(file: string): string {
  const buffer = Buffer.alloc(256 * 1024)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const read = readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, read).toString("utf8").split("\n")[0] ?? ""
  } finally { closeSync(fd) }
}

/** Newest first, from the tools' default locations; `from` narrows to one tool. */
export function latestCandidates({ directory, from, homes, logs }: { directory: string; from: "auto" | ForeignKind; homes: Required<ForeignHomes>; logs?: ClaudeLogs | undefined }) {
  const all = [...(from === "codex" ? [] : claudeFiles(homes.claude, directory, logs)), ...(from === "claude-code" ? [] : codexFiles(homes.codex, directory))]
  return all.sort((a, b) => b.mtime - a.mtime).slice(0, CANDIDATES)
}

/** The transcript text becomes a `mendcode-session@1` value, or undefined when it is already native JSON. */
export function translate({ text, from, mtime, now }: { text: string; from: "auto" | "mendcode" | ForeignKind; mtime: number; now: number }): { transcript: SessionTranscript; kind: ForeignKind } | { native: unknown } {
  if (from === "auto" || from === "mendcode") {
    try {
      const whole = JSON.parse(text) as unknown
      const record = whole && typeof whole === "object" ? whole as Record<string, unknown> : undefined
      if (record && (record.format === "mendcode-session@1" || "info" in record && "messages" in record)) return { native: whole }
      if (from === "mendcode") return { native: whole }
    } catch { if (from === "mendcode") throw new Error("Invalid session JSON") }
  }
  const kind = from === "claude-code" || from === "codex" ? from : detectForeign(text)
  if (!kind && Buffer.byteLength(text) > SESSION_IMPORT_MAX_BYTES) throw new Error(`Import exceeds ${SESSION_IMPORT_MAX_BYTES} bytes`)
  if (!kind) throw new Error("Unrecognized transcript: expected mendcode-session JSON or a Claude Code / Codex JSONL file")
  return { transcript: foreignTranscript(kind, text, { fallbackAt: mtime, now }), kind }
}
