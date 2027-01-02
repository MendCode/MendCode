import type { Database } from "bun:sqlite"
import type { Codec } from "./compress"

type Key = string | number
type Value = string | Uint8Array
type Cursor = { phase: number; key: Key[]; stamp: string }
type Options = {
  /** In production the low priority child performs the expensive level-15 work. */
  compress?: (raw: Uint8Array) => Promise<Uint8Array>
  /** Live daemon check, including open terminals and engines. Without it only the supplied owner is trusted. */
  isCold?: (id: string) => boolean
  /** Revalidate daemon-only activity between batches, outside the write lock. */
  allow?: () => Promise<boolean>
}
type Result = { before: number; after: number; rows: number; cursor?: Cursor }
const MAX = 512 * 1024
const BLOCK = 32768
const LIMIT = 24
const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
const equal = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0
const size = (v: Value) => typeof v === "string" ? Buffer.byteLength(v) : v.length
export const compressCold = (raw: Uint8Array) => Bun.zstdCompressSync(raw, { level: 15 })

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error("[COLD]: verification failed; rolling back")
}

// Bun's single-shot compressor writes a frame content size. Never inflate an
// unknown-size frame or trust the stored size of a compressed row as a RAM cap.
function inflate(frame: Uint8Array) {
  const b = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)
  if (b.length < 6 || b.readUInt32LE() !== 0xfd2fb528) return
  const flags = b[4]!
  const single = flags & 32
  const width = [single ? 1 : 0, 2, 4, 8][flags >> 6]!
  if (!width || width > 4 || (flags & 3)) return
  const length = b.readUIntLE(single ? 5 : 6, width) + (width === 2 ? 256 : 0)
  if (length > MAX) return
  const raw = Bun.zstdDecompressSync(frame)
  check(raw.length === length)
  return raw
}

function idle(db: Database, id: string) {
  return db.query<{ stamp: string }, [string]>(`SELECT updated_at || ':' || last_seq AS stamp FROM sessions
    WHERE id = ?1 AND active_turn IS NULL AND NOT EXISTS (SELECT 1 FROM queue_items WHERE session_id = ?1)`).get(id)?.stamp
}

// Model-only outputs and the undo stack have no event_object_refs. Cover both
// partial indexes and conservatively include inherited readers of each owner.
function safeObject(db: Database, hash: string, cold: (id: string) => boolean) {
  const readers = db.query<{ session_id: string }, [string]>(`WITH RECURSIVE readers(session_id) AS (
    SELECT session_id FROM event_object_refs WHERE sha256 = ?1
    UNION SELECT session_id FROM engine_messages WHERE substr(payload,1,5)=X'004D5A3145' AND lower(hex(substr(payload,10,32)))=?1
    UNION SELECT session_id FROM undone_messages WHERE substr(payload,1,5)=X'004D5A3145' AND lower(hex(substr(payload,10,32)))=?1
    UNION SELECT p.session_id FROM readers r JOIN engine_prefix p ON p.parent_id=r.session_id
    LIMIT 65) SELECT session_id FROM readers`)
  let count = 0
  for (const row of readers.all(hash)) {
    if (++count > 64 || !cold(row.session_id)) return false
    // A transcript prefix may have millions of addresses. Don't scan them to
    // prove a negative: defer such objects until no inherited reader remains.
    if (db.query("SELECT 1 FROM transcript_prefix WHERE parent_id=? LIMIT 1").get(row.session_id)) return false
  }
  return count > 0
}

type Message = { engine: string; idx: number; payload: Value; text: string; raw: Buffer }
function messages(db: Database, id: string, codec: Codec) {
  const get = db.query<{ payload: Value }, [string, string, number]>("SELECT payload FROM engine_messages WHERE session_id=? AND engine=? AND idx=?")
  const put = db.query("UPDATE engine_messages SET payload=? WHERE session_id=? AND engine=? AND idx=? AND payload=?")
  return (row: Omit<Message, "raw">, value: Value) => {
    check(put.run(value, id, row.engine, row.idx, row.payload).changes === 1)
    const read = get.get(id, row.engine, row.idx)
    check(!!read && codec.unpackText(read.payload) === row.text)
  }
}

async function codecs(db: Database) {
  const { createCodec, coldMessageRef } = await import("./compress")
  const { createEventObjects } = await import("./event-objects")
  const objects = createEventObjects(db)
  return { codec: createCodec({ objects }), objects, coldMessageRef }
}

// A block is an ordinary shared zstd object. Never nest an E reference inside
// another: GC must see every referenced hash directly, even after undo or fork.
async function packMessages(db: Database, id: string, rows: Message[], api: Awaited<ReturnType<typeof codecs>>, cold: () => boolean, result: Result, high: typeof compressCold | NonNullable<Options["compress"]>) {
  if (!rows.length) return
  const put = messages(db, id, api.codec)
  const before = rows.reduce((n, row) => n + size(row.payload), 0)
  const singles: Value[] = []
  for (const { raw, payload } of rows) {
    const frame = await high(raw)
    if (frame.length + 9 >= size(payload)) { singles.push(payload); continue }
    const head = Buffer.from([0, 77, 90, 49, 90, 0, 0, 0, 0])
    head.writeUInt32BE(raw.length, 5)
    singles.push(Buffer.concat([head, frame]))
  }
  const alone = singles.reduce((n, v) => n + size(v), 0)
  const plain = rows.length > 1 ? Buffer.concat(rows.map(r => r.raw)) : undefined
  const frame = plain && await high(plain)
  // Include the object's key and record overhead, not just its compressed body.
  const grouped = frame && frame.length + 96 + rows.length * 46 < alone
  if (!grouped && alone === before) return
  db.transaction(() => {
    if (!cold()) return
    let after = 0
    let offset = 0
    let hash: string | undefined
    if (grouped && frame && plain) {
      db.query("INSERT OR IGNORE INTO meta(key,value) VALUES(?, '1')").run(`cold.group:${id}`)
      hash = sha(frame)
      const inserted = db.query("INSERT OR IGNORE INTO event_objects(sha256,bytes,data) VALUES(?,?,?)").run(hash, plain.length, frame)
      if (inserted.changes) after += frame.length + 96
      const stored = api.objects.load(hash)
      check(!!stored && equal(Bun.zstdDecompressSync(Buffer.from(stored, "base64")), plain))
    }
    let changed = 0
    rows.forEach((row, i) => {
      const value = hash ? api.coldMessageRef(hash, offset, row.raw.length) : singles[i]!
      offset += row.raw.length
      after += size(value)
      if (value !== row.payload) { put(row, value); changed++ }
    })
    result.rows += changed
    result.before += before
    result.after += after
  }).immediate()
}

const snapshots = ["turn_files", "turn_files", "turn_call_files"] as const
const sides = ["before_content", "after_content", "before_content"] as const

/** Only the owner's connection writes. Each commit is independently readable; the checkpoint
 * follows the data so a hard cut can at most repeat the last slice. */
export async function packColdSession(db: Database, sessionId: string, options: Options = {}) {
  const key = `cold.text.v1:${sessionId}`
  const saved = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key=?").get(key)
  let cursor = saved ? JSON.parse(saved.value) as Cursor : undefined
  const total = { rows: 0, before: 0, after: 0 }
  const stamp = idle(db, sessionId)
  if (!stamp) return total
  do {
    if (options.allow && !await options.allow()) break
    if (idle(db, sessionId) !== stamp || (options.isCold && !options.isCold(sessionId))) break
    const part = await slice(db, sessionId, options, cursor, stamp)
    total.rows += part.rows
    total.before += part.before
    total.after += part.after
    if (options.isCold && !options.isCold(sessionId)) break
    cursor = part.cursor
    if (!cursor) db.query("DELETE FROM meta WHERE key=?").run(key)
    else {
      db.query("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)").run(key, JSON.stringify(cursor))
      await Bun.sleep(0)
    }
  } while (cursor)
  return total
}

async function slice(db: Database, sessionId: string, options: Options, cursor: Cursor | undefined, stamp: string): Promise<Result> {
  const api = await codecs(db)
  const { EVENT_DICTIONARY_V1 } = await import("./event-dictionary")
  const { inflateRawSync } = await import("node:zlib")
  const result: Result = { rows: 0, before: 0, after: 0 }
  const cold = (id = sessionId) => (options.isCold?.(id) ?? id === sessionId) &&
    (id === sessionId ? idle(db, id) === stamp : !!idle(db, id))
  if (!stamp || !cold()) return result
  let { phase, key } = cursor?.stamp === stamp ? cursor : { phase: 0, key: [] as Key[] }
  let budget = MAX
  let remaining = LIMIT
  let group: Message[] = []
  let length = 0
  const high = options.compress ?? compressCold
  async function flush() {
    await packMessages(db, sessionId, group, api, cold, result, high)
    group = []
    length = 0
  }
  while (phase < 9 && remaining > 0 && budget > 0) {
    if (phase === 0) {
      const row = db.query<{ engine: string; idx: number; payload: Value | null }, Key[]>(`SELECT engine,idx,
        CASE WHEN octet_length(payload)<=${MAX} THEN payload END AS payload FROM engine_messages
        WHERE session_id=? AND (engine,idx)>(?,?) ORDER BY engine,idx LIMIT 1`).get(sessionId, key[0] ?? "", key[1] ?? -1)
      if (!row) { await flush(); phase++; key = []; continue }
      key = [row.engine, row.idx]
      remaining--
      const payload = row.payload
      if (!payload) continue
      try {
        if (typeof payload !== "string") {
          if (api.codec.textBytes(payload) > MAX || payload[4] === 69) continue
          if (payload[4] === 90 && !inflate(payload.subarray(9))) continue
          if (payload[4] !== 90 && payload[4] !== 68) continue
        }
        const text = api.codec.unpackText(payload)
        const raw = Buffer.from(text)
        if (raw.toString() !== text || raw.length > MAX) continue
        budget -= raw.length
        if (length + raw.length > BLOCK || group.length >= 12) await flush()
        group.push({ engine: row.engine, idx: row.idx, payload, text, raw })
        length += raw.length
      } catch (cause) { throw new Error("[COLD]: model message retained", { cause }) }
      continue
    }

    // Keyset walks only; no OFFSET, full-session payload arrays or long-lived
    // SQLite iterators across a write. Snapshot sides are already hash refs.
    const turn = phase === 1
    const delta = phase === 2
    const event = phase === 3 || phase >= 7
    const table = turn ? "turn_blocks" : delta ? "folded_deltas" : event ? "event_objects" : "snap_objects"
    const column = turn ? "first_seq" : delta ? "item_id" : "sha256"
    let address: Key | undefined
    if (phase < 4) {
      const source = event ? "event_object_refs" : table
      address = db.query<{ k: Key }, Key[]>(`SELECT ${column} AS k FROM ${source} WHERE session_id=? AND ${column}>? ORDER BY ${column} LIMIT 1`).get(sessionId, key[0] ?? (turn ? -1 : ""))?.k
      if (address === undefined) { phase++; key = []; continue }
      key = [address]
    } else if (phase >= 7) {
      const undo = phase === 8
      const fields = undo ? "n,engine,idx" : "engine,idx"
      const row = db.query<{ n?: number; engine: string; idx: number; hash: string }, Key[]>(`SELECT ${fields},lower(hex(substr(payload,10,32))) AS hash
        FROM ${undo ? "undone_messages" : "engine_messages"} WHERE session_id=? AND (${fields})>(${undo ? "?,?,?" : "?,?"})
        AND substr(payload,1,5)=X'004D5A3145' AND substr(payload,42,1)<>X'00' ORDER BY ${fields} LIMIT 1`)
        .get(sessionId, ...(key.length ? key : undo ? [-1, "", -1] : ["", -1]))
      if (!row) { phase++; key = []; continue }
      key = undo ? [row.n!, row.engine, row.idx] : [row.engine, row.idx]
      if (!db.query("SELECT 1 FROM event_object_refs WHERE sha256=? AND session_id=?").get(row.hash, sessionId)) address = row.hash
    } else {
      const side = sides[phase - 4]!
      const fields = phase === 6 ? "turn_id,item_id,path" : "turn_id,path"
      const row = db.query<{ turn_id: string; item_id?: string; path: string; hash: string | null }, Key[]>(`SELECT ${fields},
        CASE WHEN substr(${side},1,5)=X'004D5A3146' THEN lower(hex(substr(${side},10,32))) END AS hash
        FROM ${snapshots[phase - 4]} WHERE session_id=? AND (${fields})>(${phase === 6 ? "?,?,?" : "?,?"}) ORDER BY ${fields} LIMIT 1`)
        .get(sessionId, ...(key.length ? key : phase === 6 ? ["", "", ""] : ["", ""]))
      if (!row) { phase++; key = []; continue }
      key = phase === 6 ? [row.turn_id, row.item_id!, row.path] : [row.turn_id, row.path]
      address = row.hash ?? undefined
    }
    remaining--
    if (address === undefined) continue
    const snap = phase >= 4 && phase <= 6
    const where = `${turn || delta ? "session_id=? AND " : ""}${column}=?`
    const args = turn || delta ? [sessionId, address] : [address]
    const select = db.query<{ data: Uint8Array; z: number }, Key[]>(`SELECT data,${snap ? "z" : "1 AS z"} FROM ${table} WHERE ${where} AND length(data)<=${MAX}`)
    const old = select.get(...args)
    if (!old || old.data.length < 32) continue
    const data = old.data
    if (event && !safeObject(db, String(address), cold)) continue
    if (turn && (Buffer.from(data.subarray(0, 4)).toString() !== "\0MB1" || (data[4] !== 1 && data[4] !== 2))) continue
    try {
      // MDL1/2 are not zstd. Leave their length codec and migration untouched.
      const raw = turn && data[4] === 2 ? inflateRawSync(data.subarray(5), { dictionary: EVENT_DICTIONARY_V1, maxOutputLength: BLOCK })
        : !old.z ? data : inflate(turn ? data.subarray(5) : data)
      if (!raw) continue
      budget -= raw.length
      if (snap) check(sha(raw) === address)
      // An event key identifies its original level-3 frame, not the plain
      // bytes. Retain that identity (and put/preview dedup) across repacks.
      if (event && sha(data) !== address) continue
      const frame = await high(raw)
      const next = turn ? Buffer.concat([Buffer.from([0, 77, 66, 49, 1]), frame]) : frame
      if (next.length >= data.length) continue
      // sha(data) was checked above. Keep the original frame's lookup key.
      check(equal(Bun.zstdDecompressSync(frame), raw))
      db.transaction(() => {
        if (!cold() || (event && !safeObject(db, String(address), cold))) return
        const update = db.query(`UPDATE ${table} SET data=?${snap ? ",z=1" : ""} WHERE ${where} AND data=?${snap ? " AND z=?" : ""}`)
        if (!update.run(next, ...args, data, ...(snap ? [old.z] : [])).changes) return
        const stored = select.get(...args)
        check(!!stored && stored.z === 1 && equal(stored.data, next))
        check(equal(Bun.zstdDecompressSync(turn ? stored.data.subarray(5) : stored.data), raw))
        result.before += data.length
        result.after += next.length
        result.rows++
      }).immediate()
    } catch (cause) { throw new Error(`[COLD]: ${table} row retained`, { cause }) }
  }
  await flush()
  if (phase < 9) result.cursor = { phase, key, stamp }
  return result
}

/** Before a resumed session writes model history. Only grouped model rows
 * need materializing; all other codecs are normal writable representations. */
export async function thawColdSession(db: Database, id: string) {
  const api = await codecs(db)
  const put = messages(db, id, api.codec)
  // Unlike a bulk orphan sweep, probe the two partial hash indexes for this
  // one block only. A fork or undo stash may still hold its final reference.
  const drop = db.query(`DELETE FROM event_objects WHERE sha256=?1
    AND NOT EXISTS (SELECT 1 FROM event_object_refs WHERE sha256=?1)
    AND NOT EXISTS (SELECT 1 FROM engine_messages WHERE substr(payload,1,5)=X'004D5A3145' AND lower(hex(substr(payload,10,32)))=?1)
    AND NOT EXISTS (SELECT 1 FROM undone_messages WHERE substr(payload,1,5)=X'004D5A3145' AND lower(hex(substr(payload,10,32)))=?1)`)
  const next = db.query<{ engine: string; idx: number; payload: Uint8Array }, [string, string, number]>(`SELECT engine,idx,payload FROM engine_messages
    WHERE session_id=? AND (engine,idx)>(?,?) AND substr(payload,1,5)=X'004D5A3145' AND substr(payload,42,1)=X'00'
    ORDER BY engine,idx LIMIT 1`)
  let engine = ""
  let idx = -1
  let count = 0
  for (;;) {
    const row = next.get(id, engine, idx)
    if (!row) return count
    engine = row.engine
    idx = row.idx
    const text = api.codec.unpackText(row.payload)
    db.transaction(() => {
      put({ ...row, text }, api.codec.packText(text))
      drop.run(Buffer.from(row.payload.subarray(9, 41)).toString("hex"))
    }).immediate()
    if (++count % LIMIT === 0) await Bun.sleep(0)
  }
}

const groupedRow = "substr(payload,1,5)=X'004D5A3145' AND substr(payload,42,1)=X'00'"

/** Downgrade also covers a grouped row whose only reader is redo. */
export function coldTextBytes(db: Database) {
  let bytes = 0
  for (const table of ["engine_messages", "undone_messages"]) {
    if (db.query(`SELECT 1 FROM ${table} WHERE substr(payload,1,5)=X'004D5A3145' AND (length(payload)<42 OR substr(payload,42,1) NOT IN (X'00',X'7B')) LIMIT 1`).get()) {
      throw new RangeError("[COLD]: invalid shared message header")
    }
    for (const row of db.query<{ head: Uint8Array }, []>(`SELECT substr(payload,6,4) AS head FROM ${table} WHERE ${groupedRow}`).iterate()) {
      bytes += Buffer.from(row.head).readUInt32BE() + 256
    }
  }
  return bytes
}

export async function thawAllText(db: Database) {
  const { codec, objects } = await codecs(db)
  let count = 0
  const sessions = db.query<{ session_id: string }, []>(`SELECT DISTINCT session_id FROM engine_messages WHERE ${groupedRow}`).all()
  for (const row of sessions) count += await thawColdSession(db, row.session_id)
  const next = db.query<{ session_id: string; n: number; engine: string; idx: number; payload: Uint8Array }, Key[]>(`SELECT * FROM undone_messages
    WHERE (session_id,n,engine,idx)>(?,?,?,?) AND ${groupedRow} ORDER BY session_id,n,engine,idx LIMIT 1`)
  let key: Key[] = ["", -1, "", -1]
  for (;;) {
    const row = next.get(...key)
    if (!row) break
    key = [row.session_id, row.n, row.engine, row.idx]
    const text = codec.unpackText(row.payload)
    db.transaction(() => {
      check(db.query("UPDATE undone_messages SET payload=? WHERE session_id=? AND n=? AND engine=? AND idx=? AND payload=?").run(codec.packText(text), ...key, row.payload).changes === 1)
      const disk = db.query<{ payload: Value }, Key[]>("SELECT payload FROM undone_messages WHERE session_id=? AND n=? AND engine=? AND idx=?").get(...key)
      check(!!disk && codec.unpackText(disk.payload) === text)
    }).immediate()
    if (++count % LIMIT === 0) await Bun.sleep(0)
  }
  if (count) objects.sweep()
  check(coldTextBytes(db) === 0)
  return count
}
