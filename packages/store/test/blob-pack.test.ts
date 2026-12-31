import { expect, test } from "bun:test"
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { createBlobFiles } from "../src/blobs"
import { createSealedFiles } from "../src/sealed-file"
import { unpackImage } from "../src/image-pack"

function png() {
  function chunk(type: string, data: Buffer) {
    const out = Buffer.alloc(data.length + 12)
    out.writeUInt32BE(data.length)
    out.write(type, 4)
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
  }
  const header = Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0])
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc(256 * 769), { level: 0 })), chunk("IEND", Buffer.alloc(0))])
}

function fixture(run: (root: string, file: string, sha: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), "mend-pack-"))
  try {
    const files = createBlobFiles(root)
    const { sha256 } = files.write(png(), "image/png")
    const file = files.pathOf(sha256)
    utimesSync(file, 1, 1)
    run(root, file, sha256)
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test("open descriptors, recent reads and public paths prevent packing", () => fixture((root, file, sha) => {
  const files = createBlobFiles(root)
  const fd = openSync(file, "r")
  try { expect(files.pack(sha)).toBeUndefined() } finally { closeSync(fd) }
  files.read(sha)
  utimesSync(file, 1, 1)
  expect(files.pack(sha)).toBeUndefined()
  const next = createBlobFiles(root)
  expect(next.pathOf(sha)).toBe(file)
  expect(next.pack(sha)).toBeUndefined()
  expect(readFileSync(file)).toEqual(png())
}))

test("materialization can be packed again, and a fresh original heals strict sync", () => fixture((root, file, sha) => {
  const files = createBlobFiles(root)
  expect(files.pack(sha)).toBeDefined()
  const restored = files.read(sha)
  expect(files.materialize(sha)).toBe(file)
  utimesSync(file, 1, 1)
  const later = createBlobFiles(root)
  expect(later.pack(sha)).toBeDefined()
  expect(later.read(sha)).toEqual(restored)
  expect(later.stored(sha, png().length, true)).toBe(false)
  later.write(png(), "image/png")
  expect(later.stored(sha, png().length, true)).toBe(true)
  expect(existsSync(`${file}.mzi`)).toBe(false)
}))

test("a worker cannot retire an original supplied after publication", () => fixture((root, file, sha) => {
  const writer = createBlobFiles(root)
  const published = createBlobFiles(root).preparePack(sha)?.(() => true)
  expect(published).toBeDefined()
  expect(readFileSync(file)).toEqual(png())
  writer.write(png(), "image/png")
  expect(writer.retirePack(sha, published!.commit)).toBe(false)
  expect(readFileSync(file)).toEqual(png())
}))

test("hub or device configuration vetoes image packing", () => fixture((root) => {
  const files = createBlobFiles(path.join(root, "blobs"))
  const { sha256 } = files.write(png(), "image/png")
  const file = files.pathOf(sha256)
  utimesSync(file, 1, 1)
  for (const flag of ["sync.json", "sync-hub.json"]) {
    writeFileSync(path.join(root, flag), "{}")
    expect(createBlobFiles(path.join(root, "blobs")).pack(sha256)).toBeUndefined()
    expect(existsSync(file)).toBe(true)
    rmSync(path.join(root, flag))
  }
}))

test("one logical orphan, physical sizes, private conversion and authenticated restoration", () => fixture((root, file, sha) => {
  let enabled = false
  const privacy = { enabled: () => enabled, sealed: createSealedFiles(root, "chats", () => false) }
  const files = createBlobFiles(root, privacy)
  const result = files.pack(sha)
  expect(result?.before).toBe(png().length)
  expect(files.totalBytes()).toBe(result!.after)
  expect(files.scan().map((row) => row.name)).toEqual([sha])
  const packed = readFileSync(`${file}.mzi`)
  const restored = Buffer.from(unpackImage(packed))
  expect(files.has(sha)).toBe(true)
  expect(files.read(sha)).toEqual(restored)
  expect(files.stored(sha, png().length)).toBe(true)
  expect(files.originalBytes(sha)).toBe(png().length)
  expect(files.stored(sha, 1)).toBe(false)
  expect(files.readSize(sha, png().length)).toBe(restored.length)
  expect(existsSync(file)).toBe(false)
  enabled = true
  files.convert()
  expect(privacy.sealed.encrypted(readFileSync(`${file}.mzi`))).toBe(true)
  expect(privacy.sealed.encrypted(readFileSync(`${file}.mzi.info`))).toBe(true)
  expect(files.pathOf(sha)).toBe(file)
  expect(privacy.sealed.encrypted(readFileSync(file))).toBe(true)
  expect(files.read(sha)).toEqual(restored)
  enabled = false
  files.convert()
  expect(readFileSync(file)).toEqual(restored)
  expect(createBlobFiles(root).read(sha)).toEqual(restored)
  expect(createBlobFiles(root).originalBytes(sha)).toBe(png().length)
  writeFileSync(file, Buffer.alloc(restored.length))
  expect(() => files.read(sha)).toThrow("authentication")
  files.convert()
  expect(files.unreadable.has(file)).toBe(true)
  const size = files.totalBytes()
  expect(files.remove(sha)).toBe(size)
  expect(files.scan()).toEqual([])
}))

test("a damaged pack never publishes a normal file; two copies after interruption count once", () => fixture((root, file, sha) => {
  const files = createBlobFiles(root)
  expect(files.pack(sha)).toBeDefined()
  const damaged = readFileSync(`${file}.mzi`)
  damaged[damaged.length - 1] = damaged.at(-1)! ^ 1
  writeFileSync(`${file}.mzi`, damaged)
  expect(() => files.materialize(sha)).toThrow()
  expect(existsSync(file)).toBe(false)
  expect(readFileSync(`${file}.mzi`)).toEqual(damaged)
  writeFileSync(file, png())
  expect(files.read(sha)).toEqual(png())
  expect(files.scan()).toHaveLength(1)
  files.remove(sha)
  expect(files.has(sha)).toBe(false)
}))

// The receipt names the bytes one zlib produced; another (a new runtime, another machine) encodes the same pixels differently.
test("a package written with another zlib still opens and materializes", () => fixture((root, file, sha) => {
  expect(createBlobFiles(root).pack(sha)).toBeDefined()
  const receipt = `${file}.mzi.info`
  const [, original, , , packed] = readFileSync(receipt, "ascii").split(":")
  const body = `${sha}:${original}:${"0".repeat(64)}:1:${packed}`
  writeFileSync(receipt, `${body}:${new Bun.CryptoHasher("sha256").update(body).digest("hex")}`)
  const picture = Buffer.from(unpackImage(readFileSync(`${file}.mzi`)))
  expect(createBlobFiles(root).read(sha)).toEqual(picture)
  expect(createBlobFiles(root).materialize(sha)).toBe(file)
  expect(existsSync(`${file}.mzi`)).toBe(false)
  expect(createBlobFiles(root).read(sha)).toEqual(picture)
}))
