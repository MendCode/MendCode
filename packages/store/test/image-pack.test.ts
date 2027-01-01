import { expect, test } from "bun:test"
import { deflateSync, inflateSync } from "node:zlib"
import { packImage, unpackImage } from "../src/image-pack"

function chunk(name: string, body = Buffer.alloc(0)) {
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length)
  out.write(name, 4)
  out.set(body, 8)
  let crc = -1
  for (const byte of out.subarray(4, -4)) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  out.writeUInt32BE(~crc >>> 0, out.length - 4)
  return out
}

function fixture(type: number, bits: number, width = 257, height = 80, few = false, interlace = 0) {
  const channels = [1, 0, 3, 1, 2, 0, 4][type]!
  const step = Math.ceil(bits * channels / 8), stride = 1 + Math.ceil(width * bits * channels / 8)
  const raw = Buffer.alloc(stride * height), filtered = Buffer.alloc(raw.length)
  for (let y = 0; y < height; y++) {
    const row = y * stride, mode = y % 5
    filtered[row] = mode
    for (let x = 1; x < stride; x++) {
      const i = row + x
      raw[i] = few ? (((x - 1) / step | 0) % 3) * 41 + (x % step) : x * 13 + y * 7 + (x % step) * y
      const a = x > step ? raw[i - step]! : 0, b = y ? raw[i - stride]! : 0
      const c = y && x > step ? raw[i - step - stride]! : 0
      const p = a + b - c
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const pick = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      filtered[i] = raw[i]! - [0, a, b, (a + b) >> 1, pick][mode]!
    }
  }
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, bits, type, 0, 0, interlace])
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  const prefix = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    ...(type === 3 ? [chunk("PLTE", Buffer.alloc(3 * 2 ** bits, 77)), chunk("tRNS", Buffer.from([0, 255]))] : []),
    chunk("tEXt", Buffer.from("Key\0before"))])
  const suffix = Buffer.concat([chunk("vpAg", Buffer.from([7, 0, 255])), chunk("tEXt", Buffer.from("Key\0after")), chunk("IEND")])
  const z = deflateSync(filtered, { level: 0 })
  const png = Buffer.concat([prefix, chunk("IDAT", z.subarray(0, 5)), chunk("IDAT", z.subarray(5)), suffix])
  return { prefix, suffix, raw, png }
}

function roundTrip(f: ReturnType<typeof fixture>) {
  const source = Buffer.from(f.png)
  const packed = Buffer.from(packImage(new Uint8Array(source.buffer, source.byteOffset, source.length))!)
  expect(source.equals(f.png)).toBe(true)
  expect(packed.length).toBeLessThanOrEqual(source.length * 0.9)
  expect(packed.readUInt32BE(8)).toBe(source.length)
  expect(packed.subarray(12, 44).equals(new Bun.CryptoHasher("sha256").update(source).digest())).toBe(true)
  const png = Buffer.from(unpackImage(packed)), p = f.prefix.length
  expect(png.subarray(0, p).equals(f.prefix)).toBe(true)
  expect(png.subarray(-f.suffix.length).equals(f.suffix)).toBe(true)
  const data = png.subarray(p + 8, p + 8 + png.readUInt32BE(p))
  expect(png.subarray(p, -f.suffix.length).equals(chunk("IDAT", Buffer.from(data)))).toBe(true)
  expect(inflateSync(data).equals(f.raw)).toBe(true)
  return packed
}

for (const [type, depths] of [[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]] as const) {
  for (const depth of depths) test(`PNG type ${type}, ${depth} bits: filters, padding, chunks and samples`, () => {
    roundTrip(fixture(type, depth))
  })
}

test("palette preserves all RGBA16 lanes; larger high-color frame uses zstd", () => {
  expect(roundTrip(fixture(6, 16, 512, 80, true)).readUInt16BE(52)).toBe(3)
  expect(roundTrip(fixture(6, 8, 1024, 300))[5]).toBe(1)
})

test("skip JPEG, Adam7, oversized sides, damaged CRC, tiny and over-inflating streams", () => {
  expect(packImage(Buffer.from([255, 216, 255, 217]))).toBeUndefined()
  expect(packImage(fixture(0, 8, 100, 100, false, 1).png)).toBeUndefined()
  expect(packImage(fixture(0, 1, 16385, 2).png)).toBeUndefined()
  const { png, prefix, suffix } = fixture(0, 8, 1, 1)
  expect(packImage(png)).toBeUndefined()
  const bomb = chunk("IDAT", deflateSync(Buffer.alloc(1024 * 1024)))
  expect(packImage(Buffer.concat([prefix, bomb, suffix]))).toBeUndefined()
  const bad = fixture(6, 8).png
  bad[29]! ^= 1
  expect(packImage(bad)).toBeUndefined()
})

test("reject damaged headers, payload, metadata and truncation", () => {
  const packed = roundTrip(fixture(2, 8))
  for (const i of [0, 3, 8, 12, 48, 52, 56, 100, packed.length - 60, packed.length - 1]) {
    const bad = Buffer.from(packed)
    bad[i]! ^= 1
    expect(() => unpackImage(bad)).toThrow("[STORE]:")
  }
  expect(() => unpackImage(packed.subarray(0, -1))).toThrow("[STORE]:")
})
