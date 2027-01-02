import { expect, test } from "bun:test"
import { MAX_SYNC_BLOB_CHUNK_BYTES, type SessionEvent } from "@mendcode/protocol"
import { createBlobReads } from "../src/blob-reads"
import { createBlobStaging } from "../src/sync-blobs"

const mime = "image/png"
const original = { sha256: "a".repeat(64), bytes: 1, mime, name: "chat.png", label: "[Image #1]" }
const body = Buffer.alloc(MAX_SYNC_BLOB_CHUNK_BYTES + 7, 42)
const event = { type: "queue.added", attachments: [original] } as SessionEvent

test("attachment reads use restored EOF, including exact EOF and out-of-range requests", () => {
  let reads = 0
  const reader = createBlobReads({ read: () => { reads++; return Buffer.from("abcde") } })
  expect(reader.part(original.sha256, 0, 3)).toEqual({ offset: 0, bytes: 5, data: "YWJj", done: false })
  expect(reader.part(original.sha256, 3, 3)).toEqual({ offset: 3, bytes: 5, data: "ZGU=", done: true })
  expect(reads).toBe(1)
  expect(reader.size).toBe(0)
  expect(reader.part(original.sha256, 5, 3)).toMatchObject({ done: true, data: "" })
  expect(reader.part(original.sha256, 6, 3)).toBeUndefined()
})

test("a restored PNG with a different SHA stays local; no transfer alias or false acknowledgement", async () => {
  const source = createBlobStaging({
    hasBlob: (sha) => sha === original.sha256, originalBlobBytes: () => original.bytes,
    blobStored: (_, bytes, strict) => !strict && bytes === original.bytes,
    readBlob: () => body, putBlob: () => { throw new Error("unexpected write") },
  })
  const [copy] = source.events([event])
  if (copy?.type !== "queue.added") throw new Error("missing queue event")
  expect(copy.attachments).toEqual([])
  expect(original.bytes).toBe(1)
  expect(source.stored(original.sha256, original.bytes)).toBe(false)
  expect(source.stored(original.sha256, 17)).toBe(false)
  expect(source.events([copy])).toEqual([copy])
  expect(await source.read({ ...original, offset: 0 }, () => original)).toBeUndefined()
  expect(() => source.put({ ...original, offset: 0, data: "YQ==" })).toThrow("hash")
})

test("strict chunks still check scope, digest and EOF", async () => {
  const wire = { ...original, bytes: body.length, sha256: new Bun.CryptoHasher("sha256").update(body).digest("hex") }
  const info = (sha: string) => sha === wire.sha256 ? wire : undefined
  const source = createBlobStaging({ hasBlob: () => true, readBlob: () => body, putBlob: () => wire, originalBlobBytes: () => undefined, blobStored: () => true })
  const first = await source.read({ ...wire, offset: 0 }, info)
  expect(first).toMatchObject({ bytes: body.length, done: false, sha256: wire.sha256 })
  expect(await source.read({ ...wire, offset: MAX_SYNC_BLOB_CHUNK_BYTES }, () => undefined)).toBeUndefined()
  const last = await source.read({ ...wire, offset: MAX_SYNC_BLOB_CHUNK_BYTES }, info)
  expect(last).toMatchObject({ bytes: body.length, done: true })
  expect(await source.read({ ...wire, offset: body.length + 1 }, info)).toBeNull()
  let saved: Uint8Array | undefined
  const target = createBlobStaging({ hasBlob: () => !!saved, originalBlobBytes: () => undefined, blobStored: sha => sha === wire.sha256 && !!saved && body.equals(saved), readBlob: () => { throw new Error("unexpected read") }, putBlob(bytes) { saved = bytes; return wire } })
  expect(target.put({ ...wire, offset: 0, data: first!.data }).stored).toBe(false)
  expect(target.put({ ...wire, offset: last!.offset, data: last!.data }).stored).toBe(true)
  expect(saved).toEqual(body)
  expect(() => target.put({ ...original, offset: 0, data: "YQ==" })).toThrow("hash")
})

test("equal-length re-encodings cannot be served by the original digest", async () => {
  const source = createBlobStaging({ hasBlob: () => true, originalBlobBytes: () => 1, blobStored: () => false, readBlob: () => Buffer.from("x"), putBlob: () => original })
  expect(await source.read({ ...original, offset: 0 }, () => original)).toBeUndefined()
})

test("the chunks of one blob read it once, and every chunk still asks for access", async () => {
  const wire = { ...original, bytes: body.length, sha256: new Bun.CryptoHasher("sha256").update(body).digest("hex") }
  let reads = 0, present = true
  const source = createBlobStaging({ hasBlob: () => present, readBlob: () => { reads++; return body }, putBlob: () => wire, originalBlobBytes: () => undefined, blobStored: () => true })
  const at = (offset: number, allowed = true) => source.read({ ...wire, offset }, () => allowed ? wire : undefined)
  await at(0)
  expect(await at(MAX_SYNC_BLOB_CHUNK_BYTES, false)).toBeUndefined()
  expect(await at(MAX_SYNC_BLOB_CHUNK_BYTES)).toMatchObject({ done: true })
  expect(reads).toBe(1)
  await at(0)
  expect(reads).toBe(2)
  present = false
  expect(await at(MAX_SYNC_BLOB_CHUNK_BYTES)).toBeUndefined()
})
