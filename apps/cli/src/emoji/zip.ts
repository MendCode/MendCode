import { deflateRawSync, inflateRawSync } from "node:zlib"

export type ZipEntry = { name: string; data: Uint8Array }

/** An emoji pack never holds more than this many files, nor more bytes than `MAX_ZIP_UNPACKED` once unpacked. */
export const MAX_ZIP_ENTRIES = 600
export const MAX_ZIP_UNPACKED = 48 * 1024 * 1024
/** The largest single file read out of a zip (an emoji picture is at most 1 MB; `pack.json` is far smaller). */
export const MAX_ZIP_FILE = 1024 * 1024

const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
const crc32 = (bytes: Uint8Array) => { let c = -1; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ -1) >>> 0 }

/** The files of a zip (stored or deflated). Directories are skipped; sizes and counts are bounded before anything is inflated. */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let at = view.length - 22; at >= Math.max(0, view.length - 22 - 65535); at--) if (view.readUInt32LE(at) === 0x06054b50) { end = at; break }
  if (end < 0) throw new TypeError("[EMOJI]: not a zip file")
  const count = view.readUInt16LE(end + 10)
  if (count > MAX_ZIP_ENTRIES) throw new RangeError(`[EMOJI]: the zip holds ${count} files, the limit is ${MAX_ZIP_ENTRIES}`)
  let at = view.readUInt32LE(end + 16)
  const out: ZipEntry[] = []
  let unpacked = 0
  for (let i = 0; i < count; i++) {
    if (at + 46 > view.length || view.readUInt32LE(at) !== 0x02014b50) throw new TypeError("[EMOJI]: the zip is damaged")
    const method = view.readUInt16LE(at + 10)
    const crc = view.readUInt32LE(at + 16)
    const packed = view.readUInt32LE(at + 20)
    const size = view.readUInt32LE(at + 24)
    const nameLength = view.readUInt16LE(at + 28)
    const extra = view.readUInt16LE(at + 30) + view.readUInt16LE(at + 32)
    const local = view.readUInt32LE(at + 42)
    const name = view.toString("utf8", at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extra
    if (name.endsWith("/")) continue
    if (size > MAX_ZIP_FILE) throw new RangeError(`[EMOJI]: ${name} is larger than ${MAX_ZIP_FILE / 1024} KB in the zip`)
    unpacked += size
    if (unpacked > MAX_ZIP_UNPACKED) throw new RangeError("[EMOJI]: the zip unpacks to too much")
    if (local + 30 > view.length || view.readUInt32LE(local) !== 0x04034b50) throw new TypeError("[EMOJI]: the zip is damaged")
    const start = local + 30 + view.readUInt16LE(local + 26) + view.readUInt16LE(local + 28)
    const body = view.subarray(start, start + packed)
    if (method !== 0 && method !== 8) throw new TypeError(`[EMOJI]: ${name} uses a zip method this does not read`)
    const data = method === 0 ? body : inflateRawSync(body, { maxOutputLength: size + 1 })
    if (data.length !== size) throw new RangeError(`[EMOJI]: ${name} is not the size the zip says`)
    if (crc32(data) !== crc) throw new RangeError(`[EMOJI]: ${name} fails its checksum, the zip is damaged`)
    out.push({ name, data: new Uint8Array(data) })
  }
  return out
}

/** A zip of `entries` (deflated), readable by every unzip tool. */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const raw = Buffer.from(entry.data)
    const packed = deflateRawSync(raw)
    const useDeflate = packed.length < raw.length
    const body = useDeflate ? packed : raw
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(useDeflate ? 8 : 0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(20, 6)
    head.writeUInt16LE(0x0800, 8)
    head.writeUInt16LE(useDeflate ? 8 : 0, 10)
    head.writeUInt32LE(crc, 16)
    head.writeUInt32LE(body.length, 20)
    head.writeUInt32LE(raw.length, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt32LE(offset, 42)
    locals.push(local, name, body)
    central.push(head, name)
    offset += local.length + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}
