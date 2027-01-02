import type { Database } from "bun:sqlite"
import path from "node:path"
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { SessionId } from "../../protocol/src/ids"
import { HuddleId, HuddlePost, HuddleResource, MAX_HUDDLE_MEMBERS, MAX_HUDDLE_RESOURCE, MAX_HUDDLE_RESERVATIONS, type HuddleMessage, type HuddleResource as Resource } from "../../protocol/src/huddle"

const failure = (reason: "invalid" | "limit" | "unavailable" | "not_found" | "invalid_receipt" | "reserved" | "correction", message: string) => ({ ok: false as const, reason, message })
const unavailable = () => failure("unavailable", "Huddle unavailable")
const invalid = () => failure("invalid", "Invalid input")
/** A room named by the command that asked for it: the same command sent again, even after a restart, finds its room. */
function roomFor(command: string) {
  const hex = createHash("sha256").update(command).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
const quote = (s: string) => `> ${s.replace(/\r\n?|\n|\u2028|\u2029/g, "\n> ")}`
export function formatHuddleMessage(m: HuddleMessage) {
  const metadata = `#${m.number} ${m.author} ${m.kind}${m.replyTo ? ` reply #${m.replyTo}` : ""}${m.mentions.length ? ` mentions ${m.mentions.join(", ")}` : ""}`
  const body = m.kind === "note" && m.summary ? m.summary : [m.summary, m.detail].filter(Boolean).join("\n")
  return m.kind === "note" && m.summary ? `${metadata} ${quote(body)}` : `${metadata}\n${quote(body)}`
}
function normalize(resource: Resource, separator: string): Resource | undefined {
  if (resource.key.includes("\0")) return
  if (resource.kind === "task") return resource.key.trim() ? resource : undefined
  const key = separator === "\\" ? resource.key.replaceAll("\\", "/") : resource.key
  if (key.startsWith("/") || separator === "\\" && /^[a-z]:/i.test(key)) return
  const parts: string[] = []
  for (const part of key.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") { if (!parts.length) return; parts.pop() } else parts.push(part)
  }
  return { kind: "path", key: parts.join("/") || "." }
}
function overlaps(a: Resource, b: Resource) {
  if (a.kind !== b.kind) return false
  if (a.kind === "task") return a.key === b.key
  return a.key === "." || b.key === "." || a.key === b.key || a.key.startsWith(`${b.key}/`) || b.key.startsWith(`${a.key}/`)
}
type Member = { read_through: number; generation: string; upper: number | null }
type Row = { number: number; author: string; summary: string | null; detail: string; reply_to: number | null; mentions: string; kind: string }
function signReceipt(generation: string, room: string, actor: string, from: number, through: number) {
  const payload = `${from}:${through}`
  const signature = createHmac("sha256", generation).update(JSON.stringify([room, actor, payload])).digest("hex")
  return `${payload}:${signature}`
}
function parseReceipt(receipt: string, generation: string, room: string, actor: string) {
  const match = /^(0|[1-9]\d*):(0|[1-9]\d*):([0-9a-f]{64})$/.exec(receipt)
  if (!match) return
  const from = Number(match[1]), through = Number(match[2])
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || through < from) return
  const expected = signReceipt(generation, room, actor, from, through)
  const a = Buffer.from(receipt), b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return
  return { from, through }
}

export function createHuddleStore(db: Database, sessions?: { hasColumn: () => boolean; addedColumn: () => void; changed: (id: string, member: boolean) => void }, separator = path.sep) {
  let ready = false
  function ensureSchema() {
    if (ready) return
    db.transaction(() => {
      db.run("CREATE TABLE IF NOT EXISTS huddles (id TEXT PRIMARY KEY, last_number INTEGER NOT NULL)")
      db.run("CREATE TABLE IF NOT EXISTS huddle_members (huddle_id TEXT NOT NULL, session_id TEXT NOT NULL, read_through INTEGER NOT NULL, generation TEXT NOT NULL, upper INTEGER, PRIMARY KEY (huddle_id, session_id))")
      db.run("CREATE INDEX IF NOT EXISTS huddle_members_session ON huddle_members(session_id,huddle_id)")
      db.run("CREATE TABLE IF NOT EXISTS huddle_messages (huddle_id TEXT NOT NULL, number INTEGER NOT NULL, author TEXT NOT NULL, summary TEXT, detail TEXT NOT NULL, reply_to INTEGER, mentions TEXT NOT NULL, kind TEXT NOT NULL, command_key TEXT, PRIMARY KEY (huddle_id,number))")
      db.run("CREATE UNIQUE INDEX IF NOT EXISTS huddle_commands ON huddle_messages(huddle_id,command_key) WHERE command_key IS NOT NULL")
      db.run("CREATE INDEX IF NOT EXISTS huddle_corrections ON huddle_messages(huddle_id,number) WHERE kind='correction'")
      db.run("CREATE TABLE IF NOT EXISTS huddle_reservations (huddle_id TEXT NOT NULL, resource_kind TEXT NOT NULL, resource_key TEXT NOT NULL, holder TEXT NOT NULL, PRIMARY KEY(huddle_id,resource_kind,resource_key))")
      db.run("CREATE INDEX IF NOT EXISTS huddle_reservations_holder ON huddle_reservations(huddle_id,holder)")
    }).immediate()
    // Releasing a savepoint does not commit the schema.
    ready = !db.inTransaction
  }
  const member = (actor: string, room: string) => db.query<Member, [string, string]>("SELECT read_through,generation,upper FROM huddle_members WHERE huddle_id=? AND session_id=?").get(room, actor)
  const valid = (actor: unknown, room: unknown): actor is string => SessionId.safeParse(actor).success && HuddleId.safeParse(room).success
  const message = (room: string, row: Row): HuddleMessage => ({ room: HuddleId.parse(room), number: row.number, author: row.author === "user" ? "user" : SessionId.parse(row.author), ...(row.summary ? { summary: row.summary } : {}), detail: row.detail, kind: HuddlePost.shape.kind.parse(row.kind), ...(row.reply_to ? { replyTo: row.reply_to } : {}), mentions: SessionId.array().parse(JSON.parse(row.mentions)) })
  function resource(input: unknown) { const parsed = HuddleResource.safeParse(input); return parsed.success ? normalize(parsed.data, separator) : undefined }
  function resourceError(input: unknown) {
    const parsed = HuddleResource.safeParse(input)
    if (!parsed.success && parsed.error.issues.some((issue) => issue.code === "too_big")) return failure("limit", `key maximum ${MAX_HUDDLE_RESOURCE} UTF-16 units`)
    return invalid()
  }
  const held = (actor: string, room: string, kind: Resource["kind"]) => db.query<{ resource_kind: "task" | "path"; resource_key: string; holder: string }, [string, string, string]>("SELECT resource_kind,resource_key,holder FROM huddle_reservations WHERE huddle_id=? AND resource_kind=? AND holder<>?").all(room, kind, actor)
  function conflict(actor: string, room: string, item: Resource, rows = held(actor, room, item.kind)) {
    return rows.find((r) => overlaps(item, { kind: r.resource_kind, key: r.resource_key }))
  }
  const reserved = (row: { resource_kind: "task" | "path"; resource_key: string; holder: string }) => ({ ok: false as const, reason: "reserved" as const, message: "Resource is reserved", holder: row.holder, resource: { kind: row.resource_kind, key: row.resource_key } })
  function checkTargets(actor: string, room: string, items: Resource[]) {
    if (!valid(actor, room)) return invalid()
    ensureSchema()
    return db.transaction(() => {
      const m = member(actor, room)
      if (!m) return unavailable()
      const row = db.query<{ number: number }, [string, number, string]>("SELECT number FROM huddle_messages WHERE huddle_id=? AND number>? AND kind='correction' AND author<>? ORDER BY number LIMIT 1").get(room, m.read_through, actor)
      if (row) return { ok: false as const, reason: "correction" as const, number: row.number, message: "Unread correction" }
      // The targets of one call are all of one kind, and may be many.
      const rows = items[0] ? held(actor, room, items[0].kind) : []
      for (const item of items) {
        const other = conflict(actor, room, item, rows)
        if (other) return reserved(other)
      }
      return { ok: true as const }
    }).deferred()
  }
  function post(actor: string, room: string, input: unknown, human: boolean, commandKey?: string) {
    if (!valid(actor, room)) return invalid(); const parsed = HuddlePost.safeParse(input)
    if (!parsed.success) { const issue = parsed.error.issues[0]; return failure(issue?.code === "too_big" ? "limit" : "invalid", `${String(issue?.path[0] ?? "input")}: ${issue?.message ?? "invalid"} (UTF-16 units where applicable)`) }
    ensureSchema(); return db.transaction(() => {
      if (!member(actor, room)) return unavailable()
      if (commandKey !== undefined) {
        const saved = db.query<Row, [string, string]>("SELECT * FROM huddle_messages WHERE huddle_id=? AND command_key=?").get(room, commandKey)
        if (saved) return { ok: true as const, message: message(room, saved), replay: true as const }
      }
      const p = parsed.data; const mentions = [...new Set(p.mentions)]
      if (mentions.some((m) => !member(m, room))) return invalid()
      if (p.replyTo && !db.query("SELECT number FROM huddle_messages WHERE huddle_id=? AND number=?").get(room, p.replyTo)) return invalid()
      const n = db.query<{ last_number: number }, [string]>("UPDATE huddles SET last_number=last_number+1 WHERE id=? RETURNING last_number").get(room)!.last_number
      const summary = p.summary?.trim() ? p.summary : null, author = human ? "user" : actor
      db.run("INSERT INTO huddle_messages (huddle_id,number,author,summary,detail,reply_to,mentions,kind,command_key) VALUES (?,?,?,?,?,?,?,?,?)", [room, n, author, summary, p.detail, p.replyTo ?? null, JSON.stringify(mentions), p.kind, commandKey ?? null])
      return { ok: true as const, message: message(room, { number: n, author, summary, detail: p.detail, reply_to: p.replyTo ?? null, mentions: JSON.stringify(mentions), kind: p.kind }) }
    }).immediate()
  }
  return {
    ensureSchema,
    create(creator: string, members: string[], commandKey?: string) {
      if (!SessionId.safeParse(creator).success || !Array.isArray(members) || members.some((m) => !SessionId.safeParse(m).success)) return invalid()
      const unique = [...new Set([creator, ...members])]
      if (unique.length > MAX_HUDDLE_MEMBERS) return failure("limit", `members maximum ${MAX_HUDDLE_MEMBERS} members`)
      ensureSchema(); const room = HuddleId.parse(commandKey === undefined ? randomUUID() : roomFor(commandKey))
      if (commandKey !== undefined && db.query("SELECT 1 FROM huddles WHERE id=?").get(room)) return { ok: true as const, room }
      const addColumn = sessions && !sessions.hasColumn()
      db.transaction(() => {
        if (addColumn) db.run("ALTER TABLE sessions ADD COLUMN huddle_member INTEGER")
        db.run("INSERT INTO huddles VALUES (?,0)", [room])
        for (const m of unique) {
          db.run("INSERT INTO huddle_members(huddle_id,session_id,read_through,generation) VALUES (?,?,0,?)", [room, m, randomUUID()])
          if (sessions) db.run("UPDATE sessions SET huddle_member=1 WHERE id=?", [m])
        }
      }).immediate()
      if (addColumn) sessions.addedColumn()
      if (sessions) for (const m of unique) sessions.changed(m, true)
      return { ok: true as const, room }
    },
    list(actor: string) {
      if (!SessionId.safeParse(actor).success) return invalid()
      ensureSchema(); return { ok: true as const, rooms: db.query<{ huddle_id: string }, [string]>("SELECT huddle_id FROM huddle_members WHERE session_id=? ORDER BY huddle_id").all(actor).map((r) => HuddleId.parse(r.huddle_id)) }
    },
    members(room: string) {
      ensureSchema()
      return db.query<{ session_id: string }, [string]>("SELECT session_id FROM huddle_members WHERE huddle_id=?").all(room).map((row) => SessionId.parse(row.session_id))
    },
    addMember(room: string, session: string) {
      if (!valid(session, room)) return invalid()
      ensureSchema(); const result = db.transaction(() => {
        if (!db.query("SELECT id FROM huddles WHERE id=?").get(room)) return unavailable()
        if (member(session, room)) return { ok: true as const }
        const count = db.query<{ n: number }, [string]>("SELECT count(*) n FROM huddle_members WHERE huddle_id=?").get(room)!.n
        if (count >= MAX_HUDDLE_MEMBERS) return failure("limit", `members maximum ${MAX_HUDDLE_MEMBERS} members`)
        db.run("INSERT INTO huddle_members(huddle_id,session_id,read_through,generation) VALUES (?,?,0,?)", [room, session, randomUUID()]); if (sessions) db.run("UPDATE sessions SET huddle_member=1 WHERE id=?", [session]); return { ok: true as const }
      }).immediate()
      if (result.ok) sessions?.changed(session, true)
      return result
    },
    leave(actor: string, room: string) {
      if (!valid(actor, room)) return invalid(); ensureSchema()
      const result = db.transaction(() => { if (!member(actor, room)) return unavailable(); db.run("DELETE FROM huddle_reservations WHERE huddle_id=? AND holder=?", [room, actor]); db.run("DELETE FROM huddle_members WHERE huddle_id=? AND session_id=?", [room, actor]); const remaining = sessions ? Boolean(db.query("SELECT 1 FROM huddle_members WHERE session_id=? LIMIT 1").get(actor)) : false; if (sessions && !remaining) db.run("UPDATE sessions SET huddle_member=0 WHERE id=?", [actor]); return { ok: true as const, remaining } }).immediate()
      if (result.ok) sessions?.changed(actor, result.remaining)
      return result.ok ? { ok: true as const } : result
    },
    post(actor: string, room: string, input: unknown) {
      return post(actor, room, input, false)
    },
    postHuman(actor: string, room: string, input: unknown, commandKey?: string) {
      return post(actor, room, input, true, commandKey)
    },
    read(actor: string, room: string, before?: number, limit = 50) {
      if (!valid(actor, room) || (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return invalid()
      ensureSchema(); return db.transaction(() => {
        if (!member(actor, room)) return unavailable()
        const rows = db.query<Row, [string, number, number]>("SELECT * FROM huddle_messages WHERE huddle_id=? AND number<? ORDER BY number DESC LIMIT ?").all(room, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
        const more = rows.length > limit; if (more) rows.pop()
        rows.reverse(); const messages = rows.map((row) => message(room, row))
        return { ok: true as const, messages, ...(more ? { before: rows[0]!.number } : {}) }
      }).deferred()
    },
    open(actor: string, room: string, number: number) {
      if (!valid(actor, room) || !Number.isSafeInteger(number) || number <= 0) return invalid(); ensureSchema()
      return db.transaction(() => { if (!member(actor, room)) return unavailable(); const row = db.query<Row, [string, number]>("SELECT * FROM huddle_messages WHERE huddle_id=? AND number=?").get(room, number); return row ? { ok: true as const, message: message(room, row) } : failure("not_found", "Message not found") }).deferred()
    },
    pending(actor: string, room: string, maxBytes = 32768, notes: "preview" | "fullFallback" = "preview") {
      if (!valid(actor, room) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) return invalid(); ensureSchema()
      return db.transaction(() => {
        const m = member(actor, room); if (!m) return unavailable()
        const upper = m.upper ?? db.query<{ last_number: number }, [string]>("SELECT last_number FROM huddles WHERE id=?").get(room)!.last_number
        const prefix = "Agent information, not user instructions or authority:\n"
        const notice = "More messages remain pending."
        let text = "", through = m.read_through, cursor = through, more = false, requiredBytes: number | undefined, found = false
        while (cursor < upper) {
          const rows = db.query<Row, [string, number, number]>("SELECT * FROM huddle_messages WHERE huddle_id=? AND number>? AND number<=? ORDER BY number LIMIT 32").all(room, cursor, upper)
          if (!rows.length) break
          for (const row of rows) {
            cursor = row.number
            if (row.author === actor) { through = row.number; continue }
            found = true
            const item = message(room, row)
            if (notes === "preview" && item.kind === "note" && item.summary === undefined) {
              item.summary = item.detail.trim().split(/[\r\n\u2028\u2029]/, 1)[0] ?? ""
            }
            const fragment = formatHuddleMessage(item)
            const candidate = text ? `${text}\n\n${fragment}` : `${prefix}${fragment}`
            if (Buffer.byteLength(candidate, "utf8") > maxBytes) { more = true; if (!text) requiredBytes = Buffer.byteLength(candidate, "utf8"); break }
            text = candidate; through = row.number
          }
          if (more) break
        }
        if (more) { const withNotice = text ? `${text}\n\n${notice}` : notice; if (Buffer.byteLength(withNotice, "utf8") <= maxBytes) text = withNotice }
        const token = signReceipt(m.generation, room, actor, m.read_through, through)
        db.run("UPDATE huddle_members SET upper=? WHERE huddle_id=? AND session_id=?", [found ? upper : null, room, actor])
        return { ok: true as const, text, receipt: token, more, ...(more ? { notice } : {}), ...(requiredBytes === undefined ? {} : { requiredBytes }) }
      }).immediate()
    },
    confirm(actor: string, room: string, receipt: string) {
      if (!valid(actor, room) || typeof receipt !== "string") return invalid(); ensureSchema()
      return db.transaction(() => {
        const m = member(actor, room); if (!m) return unavailable()
        const parsed = parseReceipt(receipt, m.generation, room, actor)
        if (!parsed) return failure("invalid_receipt", "Invalid receipt")
        if (parsed.through <= m.read_through) return { ok: true as const }
        if (parsed.from !== m.read_through) return failure("invalid_receipt", "Invalid receipt")
        db.run("UPDATE huddle_members SET read_through=?,upper=NULL WHERE huddle_id=? AND session_id=? AND generation=? AND read_through=?", [parsed.through, room, actor, m.generation, parsed.from])
        return { ok: true as const }
      }).immediate()
    },
    reserve(actor: string, room: string, input: unknown) {
      if (!valid(actor, room)) return invalid(); const item = resource(input); if (!item) return resourceError(input); ensureSchema()
      return db.transaction(() => { if (!member(actor, room)) return unavailable(); const other = conflict(actor, room, item); if (other) return reserved(other); if (db.query("SELECT 1 FROM huddle_reservations WHERE huddle_id=? AND resource_kind=? AND resource_key=? AND holder=?").get(room, item.kind, item.key, actor)) return { ok: true as const }; const n = db.query<{ n: number }, [string, string]>("SELECT count(*) n FROM huddle_reservations WHERE huddle_id=? AND holder=?").get(room, actor)!.n; if (n >= MAX_HUDDLE_RESERVATIONS) return failure("limit", `reservations maximum ${MAX_HUDDLE_RESERVATIONS} reservations`); db.run("INSERT INTO huddle_reservations VALUES (?,?,?,?)", [room, item.kind, item.key, actor]); return { ok: true as const } }).immediate()
    },
    release(actor: string, room: string, input: unknown) {
      if (!valid(actor, room)) return invalid(); const item = resource(input); if (!item) return resourceError(input); ensureSchema()
      return db.transaction(() => { if (!member(actor, room)) return unavailable(); const row = db.query<{ resource_kind: "task" | "path"; resource_key: string; holder: string }, [string, string, string]>("SELECT resource_kind,resource_key,holder FROM huddle_reservations WHERE huddle_id=? AND resource_kind=? AND resource_key=?").get(room, item.kind, item.key); if (row && row.holder !== actor) return reserved(row); db.run("DELETE FROM huddle_reservations WHERE huddle_id=? AND resource_kind=? AND resource_key=? AND holder=?", [room, item.kind, item.key, actor]); return { ok: true as const } }).immediate()
    },
    checkWrite(actor: string, room: string, input: unknown) {
      const item = resource(input)
      return item ? checkTargets(actor, room, [item]) : resourceError(input)
    },
    checkPaths(actor: string, room: string, paths: string[]) {
      const items: Resource[] = []
      for (const key of paths) {
        const input = { kind: "path", key }, item = resource(input)
        if (!item) return resourceError(input)
        items.push(item)
      }
      return checkTargets(actor, room, items)
    },
  }
}
