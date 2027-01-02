import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { coldTextBytes, packColdSession, thawColdSession, thawAllText } from "../src/cold-text"
import { createCodec } from "../src/compress"
import { createDeltaFold } from "../src/delta-fold"
import { createEventObjects, SHARED_MESSAGE_INDEXES } from "../src/event-objects"
import { DDL } from "../src/schema"
import { createSealedTurns } from "../src/sealed-turns"
import { createTranscriptPrefix } from "../src/transcript-prefix"
import { decodeTurnBlock, encodeTurnBlock } from "../src/turn-blocks"

function fixture() {
  const db = new Database(":memory:", { strict: true })
  db.run(DDL)
  createTranscriptPrefix(db)
  createSealedTurns(db)
  db.run("CREATE INDEX events_message_item ON events(session_id,json_extract(payload,'$.itemId'),seq) WHERE type IN ('item.started','item.delta','item.completed')")
  createDeltaFold(db)
  for (const sql of SHARED_MESSAGE_INDEXES) db.run(sql)
  for (const id of ["a", "b"]) db.query("INSERT INTO sessions(id,directory,title,created_at) VALUES(?, '/', '', 1)").run(id)
  const objects = createEventObjects(db)
  const codec = createCodec({ objects })
  const read = (idx: number) => codec.unpackText(db.query<{ payload: string | Uint8Array }, [number]>("SELECT payload FROM engine_messages WHERE session_id='a' AND idx=?").get(idx)!.payload)
  const write = (idx: number, text: string) => db.query("INSERT INTO engine_messages VALUES('a','native',?,?)").run(idx, codec.packText(text))
  return { db, objects, codec, read, write }
}

const repeated = Array.from({ length: 64 }, (_, i) => `línea ${i}: ${Math.imul(i, 712367)} 🙂`).join("\n")
const message = (i: number) => JSON.stringify({ role: "user", content: repeated + i })

test("cold blocks resume by key, read by row and survive undo ownership and thaw", async () => {
  const { db, read, write, objects, codec } = fixture()
  try {
    for (let i = 0; i < 50; i++) write(i, message(i))
    let calls = 0
    const partial = await packColdSession(db, "a", { allow: async () => ++calls === 1 })
    expect(partial.after).toBeLessThan(partial.before)
    expect(read(49)).toBe(message(49))
    expect((await packColdSession(db, "a")).rows).toBeGreaterThan(0)
    for (const i of [49, 25, 0, 11, 12]) expect(read(i)).toBe(message(i))
    expect((await packColdSession(db, "a")).rows).toBe(0)
    db.run("INSERT INTO undone_messages SELECT 'b',1,engine,idx,payload FROM engine_messages WHERE idx=0")
    expect(await thawColdSession(db, "a")).toBeGreaterThan(0)
    expect(await thawColdSession(db, "a")).toBe(0)
    objects.sweep()
    expect(codec.unpackText(db.query<{ payload: Uint8Array }, []>("SELECT payload FROM undone_messages").get()!.payload)).toBe(message(0))
    expect(coldTextBytes(db)).toBeGreaterThan(0)
    expect(await thawAllText(db)).toBe(1)
    expect(coldTextBytes(db)).toBe(0)
    expect(codec.unpackText(db.query<{ payload: Uint8Array }, []>("SELECT payload FROM undone_messages").get()!.payload)).toBe(message(0))
    write(50, message(50))
    for (let i = 0; i <= 50; i++) expect(read(i)).toBe(message(i))
  } finally { db.close() }
})

test("thaw retains the shared block on an empty slice or truncated reference", async () => {
  const { db, write, objects } = fixture()
  try {
    for (let i = 0; i < 8; i++) write(i, message(i))
    await packColdSession(db, "a")
    expect(coldTextBytes(db)).toBeGreaterThan(0)
    const row = db.query<{ payload: Uint8Array }, []>("SELECT payload FROM engine_messages WHERE idx=0").get()
    if (row === null) throw new Error("missing test message")
    const damaged = Buffer.from(row.payload)
    damaged.writeUInt32BE(0, 5)
    const replace = db.query("UPDATE engine_messages SET payload=? WHERE idx=0")
    replace.run(damaged)
    await expect(thawAllText(db)).rejects.toThrow()
    expect(objects.stats().objects).toBeGreaterThan(0)
    replace.run(row.payload.subarray(0, 41))
    expect(() => coldTextBytes(db)).toThrow("[COLD]")
    replace.run(row.payload)
    expect(await thawAllText(db)).toBeGreaterThan(0)
  } finally { db.close() }
})

test("a bad readback rolls back the whole group including its object", async () => {
  const { db, read, write, objects } = fixture()
  try {
    for (let i = 0; i < 8; i++) write(i, message(i))
    db.run(`CREATE TRIGGER damage AFTER UPDATE ON engine_messages WHEN NEW.idx=3 AND typeof(NEW.payload)='blob'
      BEGIN UPDATE engine_messages SET payload='bad' WHERE idx=3; END`)
    await expect(packColdSession(db, "a")).rejects.toThrow("[COLD]")
    expect(objects.stats().objects).toBe(0)
    for (let i = 0; i < 8; i++) expect(read(i)).toBe(message(i))
  } finally { db.close() }
})

test("a shared output needs every owner asleep; keep its lookup and dedup key", async () => {
  const { db, objects } = fixture()
  try {
    const characters = Array.from(repeated)
    const text = Array.from({ length: 500 }, (_, i) => `${i % 33}: ${i * 53} ${i % 17} ${characters.slice(0, i % 99).join("")}`).join("\n")
    const hash = objects.put(text)
    for (const id of ["a", "b"]) objects.refer(hash, id)
    const old = objects.load(hash)
    await packColdSession(db, "a")
    expect(objects.load(hash)).toBe(old)
    db.run("UPDATE sessions SET active_turn='turn' WHERE id='b'")
    await packColdSession(db, "a", { isCold: () => true })
    expect(objects.load(hash)).toBe(old)
    db.run("UPDATE sessions SET active_turn=NULL")
    await packColdSession(db, "a", { isCold: () => true })
    expect(objects.put(text)).toBe(hash)
    expect(Buffer.from(Bun.zstdDecompressSync(Buffer.from(objects.load(hash)!, "base64"))).toString()).toBe(text)
    expect(objects.stats().objects).toBe(1)
  } finally { db.close() }
})

test("sealed turns, tuple archives and snapshot sides retain exact bytes; MDL stays native", async () => {
  const { db, codec } = fixture()
  try {
    const rows = [{ seq: 1, at: 1, type: "item.completed", payload: message(0) }]
    db.query("INSERT INTO turn_blocks VALUES('a',1,1,1,1,1,?)").run(encodeTurnBlock(rows))
    const tuples = JSON.stringify(Array.from({ length: 600 }, (_, i) => [i, i * 20, `piece ${i % 7}`]))
    const insert = db.query("INSERT INTO folded_deltas VALUES('a',?,601,1,?)")
    insert.run("x", Bun.zstdCompressSync(Buffer.from(tuples), { level: 1 }))
    const mdl = Buffer.from("MDL2" + "x".repeat(64))
    insert.run("y", mdl)
    const raw = Buffer.from(repeated.repeat(10))
    const ref = codec.packContent(raw, o => db.query("INSERT INTO snap_objects VALUES(?,?,0,?)").run(o.sha256, o.bytes, raw))
    db.query("INSERT INTO turn_files(session_id,turn_id,path,before_state,before_content) VALUES('a','t','file','present',?)").run(ref)
    await packColdSession(db, "a")
    const data = (sql: string) => db.query<{ data: Uint8Array }, []>(sql).get()!.data
    expect(decodeTurnBlock(data("SELECT data FROM turn_blocks"))).toEqual(rows)
    expect(Buffer.from(Bun.zstdDecompressSync(data("SELECT data FROM folded_deltas WHERE item_id='x'"))).toString()).toBe(tuples)
    expect(Buffer.from(data("SELECT data FROM folded_deltas WHERE item_id='y'"))).toEqual(mdl)
    expect(Buffer.from(Bun.zstdDecompressSync(data("SELECT data FROM snap_objects WHERE z=1")))).toEqual(raw)
  } finally { db.close() }
})
