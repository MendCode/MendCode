import type { BotListReport, SessionSummary } from "@mendcode/protocol"
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs"
import { mkdir, open, rename, unlink } from "node:fs/promises"
import { dirname, join } from "node:path"

export const COPY_ROWS = 400
export const COPY_BYTES = 64 * 1024
export const sidebarCopyPath = (dir: string) => join(dir, "tui", "sidebar-copy.json")

type Chat = Pick<SessionSummary, "sessionId" | "title" | "directory" | "createdAt" | "updatedAt" | "lastHumanAt" | "parentId" | "launchedBy" | "named"> & { host?: string | undefined }
type Group = { name: string; displayName?: string | undefined; team?: string | undefined; external?: string | undefined }
export type SidebarCopy = { version: 1; rows: (Chat | Group)[] }
const empty = '{"version":1,"rows":[]}\n'
const text = (value: unknown): value is string => typeof value === "string" && !/\p{Cc}/u.test(value)
const id = (value: unknown) => text(value) && /^ses_[0-9A-HJKMNP-TV-Z]{16}(?:[0-9A-HJKMNP-TV-Z]{10})?$/.test(value)
const time = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const groupKeys = new Set(["name", "displayName", "team", "external"])
const chatKeys = new Set(["sessionId", "title", "directory", "createdAt", "updatedAt", "lastHumanAt", "parentId", "launchedBy", "named", "host"])

/** Validate just the display fields here: loading the protocol schemas would load the whole protocol in the terminal. */
function valid(value: unknown): value is SidebarCopy {
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 || !("rows" in value) || !Array.isArray(value.rows) || value.rows.length > COPY_ROWS || Object.keys(value).length !== 2) return false
  const groups = new Set<string>()
  const chats = new Set<string>()
  for (const row of value.rows) {
    if (!row || typeof row !== "object") return false
    if ("name" in row) {
      if (Object.keys(row).some((key) => !groupKeys.has(key)) || !text(row.name) || !row.name || ![row.displayName, row.team].every((v) => v === undefined || text(v))) return false
      if (row.external === undefined ? !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(row.name) : !text(row.external) || !/^xbot:[^:]+:.+$/.test(row.external)) return false
      const host = row.external ?? row.name
      if (groups.has(host)) return false
      groups.add(host)
    } else {
      if (Object.keys(row).some((key) => !chatKeys.has(key)) || !id(row.sessionId) || chats.has(row.sessionId) || !text(row.title) || !text(row.directory)) return false
      if (!time(row.createdAt) || !time(row.updatedAt) || (row.lastHumanAt !== undefined && !time(row.lastHumanAt))) return false
      if (![row.parentId, row.launchedBy].every((v) => v === undefined || id(v)) || (row.named !== undefined && typeof row.named !== "boolean") || (row.host !== undefined && !groups.has(row.host))) return false
      chats.add(row.sessionId)
    }
  }
  return true
}

export function readSidebarCopy(dir: string | undefined) {
  if (!dir) return undefined
  try {
    const fd = openSync(sidebarCopyPath(dir), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > COPY_BYTES || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600))) return undefined
      const bytes = Buffer.alloc(info.size + 1)
      if (readSync(fd, bytes) !== info.size) return undefined
      const raw = new TextDecoder("utf8", { fatal: true }).decode(bytes.subarray(0, info.size))
      const copy: unknown = JSON.parse(raw)
      if (!valid(copy) || !copy.rows.length) return undefined
      const bots: BotListReport = { bots: [], external: [], problems: [] }
      const sessions: SessionSummary[] = []
      const hosts = new Map<string, string>()
      for (const row of copy.rows) {
        if ("sessionId" in row) {
          const { host, ...chat } = row
          if (host) hosts.set(chat.sessionId, host)
          sessions.push({ ...chat, lastSeq: 0, queued: 0, state: "idle" })
        } else if (row.external) {
          const [, origin, ...id] = row.external.split(":")
          bots.external.push({ origin: origin!, id: id.join(":"), name: row.name, state: "idle" })
        } else bots.bots.push({ name: row.name, identity: { origin: "mendcode", displayName: row.displayName, team: row.team }, description: "", file: "", state: "idle", projects: [] })
      }
      return { raw, bots, sessions, hosts }
    } finally { closeSync(fd) }
  } catch { return undefined }
}

/** The list supplies its stops in display order. Charge each group and chat against the same two limits. */
export function sidebarBytes(rows: Iterable<Chat | Group>) {
  let bytes = Buffer.byteLength(empty)
  const parts: string[] = []
  const groups = new Set<string>()
  for (const row of rows) {
    if ("name" in row) {
      if (![row.name, row.displayName, row.team, row.external].every((v) => v === undefined || text(v))) continue
    } else if (!text(row.title) || !text(row.directory) || (row.host && !groups.has(row.host))) continue
    const line = JSON.stringify(row)
    const size = Buffer.byteLength(line) + (parts.length ? 1 : 0)
    if (size > COPY_BYTES - Buffer.byteLength(empty)) continue
    if (bytes + size > COPY_BYTES) break
    if ("name" in row) groups.add(row.external ?? row.name)
    parts.push(line)
    bytes += size
    if (parts.length === COPY_ROWS) break
  }
  return `{"version":1,"rows":[${parts.join(",")}]}\n`
}

/** One replacement in flight. A failed save leaves the comparison against the last successful one. */
export function sidebarWriter(dir: string, previous = empty) {
  const file = sidebarCopyPath(dir)
  let pending: string | undefined
  let writing = false
  let latest = previous
  async function save(bytes: string) {
    const temp = `${file}.${crypto.randomUUID()}.tmp`
    let ours = false
    try {
      await mkdir(dirname(file), { recursive: true })
      const handle = await open(temp, "wx", 0o600)
      ours = true
      try { await handle.writeFile(bytes) } finally { await handle.close() }
      await rename(temp, file)
      return true
    } catch {
      if (ours) {
        try { await unlink(temp) } catch { return false }
      }
      return false
    }
  }
  async function write(bytes: string) {
    latest = pending = bytes
    if (writing) return
    writing = true
    while (pending !== undefined) {
      const next = pending
      pending = undefined
      if (next !== previous && await save(next)) previous = next
    }
    writing = false
  }
  /** A deleted chat leaves the file even while the list is too stale to save whole. */
  const forget = (sessionId: string) => {
    if (latest.includes(`"sessionId":${JSON.stringify(sessionId)}`)) void write(sidebarBytes((JSON.parse(latest) as SidebarCopy).rows.filter((row) => !("sessionId" in row) || row.sessionId !== sessionId)))
  }
  return Object.assign(write, { forget })
}
