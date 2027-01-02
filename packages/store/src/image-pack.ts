// MZI/1, big endian: magic, version, PNG, codec, reserved, original length,
// original SHA-256, prefix length, compressed length, palette size, reserved,
// SHA-256 of everything except that digest, PNG prefix, palette, frame, PNG suffix.
// The prefix and suffix include every byte outside the contiguous IDAT run.
const HEADER = 88
const MAX_FILE = 64 * 1024 * 1024
const MAX_RAW = 96 * 1024 * 1024
const MAX_SIDE = 16384
const ZSTD = 1, BROTLI = 2

function crc32(bytes: Uint8Array) {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let v = i
    for (let bit = 0; bit < 8; bit++) v = (v >>> 1) ^ ((v & 1) ? 0xedb88320 : 0)
    table[i] = v
  }
  let crc = -1
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8)
  return ~crc >>> 0
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("[STORE]: invalid image")
}

function view(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function hash(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest()
}

function checksum(file: Buffer) {
  return new Bun.CryptoHasher("sha256").update(file.subarray(0, 56)).update(file.subarray(HEADER)).digest()
}

function geometry(png: Buffer) {
  check(png.length >= 33 && png.readUInt32BE(0) === 0x89504e47 && png.readUInt32BE(4) === 0x0d0a1a0a)
  check(png.readUInt32BE(8) === 13 && png.toString("latin1", 12, 16) === "IHDR")
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  const depth = png[24]!, type = png[25]!
  check(width && height && width <= MAX_SIDE && height <= MAX_SIDE)
  check(!png[26] && !png[27] && !png[28]) // No Adam7 in this version.
  const channels = [1, 0, 3, 1, 2, 0, 4][type]
  check(channels && [1, 2, 4, 8, 16].includes(depth))
  check(type === 3 ? depth <= 8 : type === 0 || depth >= 8)
  const step = Math.ceil(channels * depth / 8)
  const stride = 1 + Math.ceil(width * channels * depth / 8)
  const size = stride * height
  check(size <= MAX_RAW)
  return { width, height, depth, type, step, stride, size }
}
type Shape = ReturnType<typeof geometry>

function parse(png: Buffer) {
  check(png.length <= MAX_FILE)
  const shape = geometry(png)
  let start = 0, end = 0, length = 0, colors = 0, count = 0
  for (let p = 8; p + 12 <= png.length;) {
    const n = png.readUInt32BE(p), next = p + 12 + n
    check(next <= png.length && ++count <= 65536)
    const name = png.toString("latin1", p + 4, p + 8)
    check(/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(name))
    check(crc32(png.subarray(p + 4, next - 4)) === png.readUInt32BE(next - 4))
    switch (name) {
      case "IHDR": check(p === 8); break
      case "PLTE":
        check(!start && !colors && n && n % 3 === 0 && n <= 768 && shape.type !== 0 && shape.type !== 4)
        colors = n / 3
        check(shape.type !== 3 || colors <= 2 ** shape.depth)
        break
      case "IDAT":
        check(!start || end === p)
        start ||= p
        end = next
        length += n
        break
      case "IEND": {
        check(!n && next === png.length && length && (shape.type !== 3 || colors))
        const prefix = png.subarray(0, start), suffix = png.subarray(end)
        let data = png.subarray(start + 8, start + 8 + length)
        if (end - start !== length + 12) {
          check(length <= shape.size * 2)
          data = Buffer.allocUnsafe(length)
          for (let i = start, j = 0; i < end;) {
            const len = png.readUInt32BE(i)
            png.copy(data, j, i + 8, i + 8 + len)
            i += len + 12
            j += len
          }
        }
        const { inflateSync } = require("node:zlib") as typeof import("node:zlib")
        const pixels = inflateSync(data, { maxOutputLength: shape.size })
        check(pixels.length === shape.size)
        unfilter(pixels, shape.stride, shape.step)
        if (shape.type === 3 && colors < 2 ** shape.depth) {
          const mask = 2 ** shape.depth - 1
          for (let y = 1; y < pixels.length; y += shape.stride) {
            for (let b = 0; b < shape.width * shape.depth; b += shape.depth) {
              check(((pixels[y + (b >> 3)]! >> (8 - shape.depth - (b & 7))) & mask) < colors)
            }
          }
        }
        return { shape, prefix, suffix, pixels }
      }
      default: check(png[p + 4]! & 32)
    }
    p = next
  }
  throw new Error("[STORE]: missing PNG end")
}

function paeth(a: number, b: number, c: number) {
  const x = Math.abs(b - c), y = Math.abs(a - c), z = Math.abs(a + b - 2 * c)
  return x <= y && x <= z ? a : y <= z ? b : c
}

function predict(mode: number, a: number, b: number, c: number) {
  return mode === 1 ? a : mode === 2 ? b : mode === 3 ? (a + b) >> 1 : paeth(a, b, c)
}

function unfilter(buf: Uint8Array, stride: number, step: number) {
  for (let row = 0; row < buf.length; row += stride) {
    const mode = buf[row]!
    check(mode <= 4)
    if (!mode) continue
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + step
      buf[i] = buf[i]! + predict(mode, left ? buf[i - step]! : 0, row ? buf[i - stride]! : 0,
        left && row ? buf[i - stride - step]! : 0)
    }
    buf[row] = 0
  }
}

function cost(n: number) {
  const d = Math.abs(((n + 128) & 255) - 128)
  return d ? 33 - Math.clz32(d) : 0
}

// Bottom-up and right-to-left: both neighbours are still original samples.
function filter(buf: Uint8Array, stride: number, step: number) {
  const scores = new Uint32Array(5)
  for (let row = buf.length - stride; row >= 0; row -= stride) {
    scores.fill(0)
    for (let i = row + 1; i < row + stride; i++) {
      const x = buf[i]!, left = i > row + step
      const a = left ? buf[i - step]! : 0, b = row ? buf[i - stride]! : 0
      const c = left && row ? buf[i - stride - step]! : 0
      scores[0]! += cost(x)
      scores[1]! += cost(x - a)
      scores[2]! += cost(x - b)
      scores[3]! += cost(x - ((a + b) >> 1))
      scores[4]! += cost(x - paeth(a, b, c))
    }
    let mode = 0
    for (let k = 1; k <= 4; k++) if (scores[k]! < scores[mode]!) mode = k
    buf[row] = mode
    if (!mode) continue
    for (let i = row + stride - 1; i > row; i--) {
      const left = i > row + step
      buf[i] = buf[i]! - predict(mode, left ? buf[i - step]! : 0, row ? buf[i - stride]! : 0,
        left && row ? buf[i - stride - step]! : 0)
    }
  }
}

// Subtract green independently in each byte lane, including both lanes of 16-bit samples.
function color(buf: Uint8Array, s: Shape, sign: number) {
  if (s.type !== 2 && s.type !== 6) return
  const lane = s.depth / 8
  for (let row = 0; row < buf.length; row += s.stride) {
    for (let i = row + 1; i < row + s.stride; i += s.step) {
      for (let j = i; j < i + lane; j++) {
        const g = sign * buf[j + lane]!
        buf[j] = buf[j]! + g
        buf[j + lane * 2] = buf[j + lane * 2]! + g
      }
    }
  }
}

function palette(buf: Buffer, s: Shape) {
  if (s.step === 1 || s.size < 1024) return
  const indices = new Map<number | bigint, number>()
  const key = (i: number) => s.step === 8 ? buf.readBigUInt64BE(i) : buf.readUIntBE(i, s.step)
  const table = Buffer.allocUnsafe(256 * s.step)
  for (let row = 0; row < buf.length; row += s.stride) {
    for (let i = row + 1; i < row + s.stride; i += s.step) {
      const value = key(i)
      if (indices.has(value)) continue
      if (indices.size === 256) return
      buf.copy(table, indices.size * s.step, i, i + s.step)
      indices.set(value, indices.size)
    }
  }
  let out = 0
  for (let row = 0; row < buf.length; row += s.stride) {
    buf[out++] = 0
    for (let i = row + 1; i < row + s.stride; i += s.step) buf[out++] = indices.get(key(i))!
  }
  return table.subarray(0, indices.size * s.step)
}

// Bun's zstd decoder has no output cap. Admit just one single-segment frame
// with an explicit, exact content size; do not allow appended frames.
function checkFrame(frame: Buffer, size: number) {
  check(frame.readUInt32LE(0) === 0xfd2fb528 && (frame[4]! & 0x3b) === 0x20)
  const bytes = 1 << (frame[4]! >> 6)
  check(bytes <= 4 && frame.readUIntLE(5, bytes) + (bytes === 2 ? 256 : 0) === size)
  let p = 5 + bytes
  for (;;) {
    const block = frame.readUIntLE(p, 3), type = (block >> 1) & 3
    check(type !== 3 && (block >>> 3) <= 131072)
    p += 3 + (type === 1 ? 1 : block >>> 3)
    if (block & 1) break
  }
  check(p + (frame[4]! & 4) === frame.length)
}

function encode(source: Buffer) {
  const { shape: s, pixels, prefix, suffix } = parse(source)
  const digest = hash(pixels)
  const table = palette(pixels, s)
  const stride = table ? s.width + 1 : s.stride
  const data = pixels.subarray(0, stride * s.height)
  if (!table) color(data, s, -1)
  filter(data, stride, table ? 1 : s.step)
  const budget = Math.floor(source.length * 0.9) - HEADER - prefix.length - suffix.length - (table?.length ?? 0)
  if (budget <= 0) return
  const { brotliCompressSync, constants } = require("node:zlib") as typeof import("node:zlib")
  // Bound the expensive Brotli search on large captures. Larger zstd windows
  // need a separate window descriptor, so use Brotli for those frames too.
  const codec = data.length > 1024 * 1024 && data.length <= 4 * 1024 * 1024 ? ZSTD : BROTLI
  const frame = codec === ZSTD ? Bun.zstdCompressSync(data, { level: 16 }) : brotliCompressSync(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: data.length <= 1024 * 1024 ? 10 : 9,
      [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  })
  const length = HEADER + prefix.length + (table?.length ?? 0) + frame.length + suffix.length
  if (frame.length > budget || length > s.size) return
  const packed = Buffer.alloc(length)
  packed.write("MZI", 0)
  packed[3] = 1
  packed[4] = 1
  packed[5] = codec
  packed.writeUInt32BE(source.length, 8)
  packed.set(hash(source), 12)
  packed.writeUInt32BE(prefix.length, 44)
  packed.writeUInt32BE(frame.length, 48)
  packed.writeUInt16BE(table ? table.length / s.step : 0, 52)
  packed.set(prefix, HEADER)
  if (table) packed.set(table, HEADER + prefix.length)
  packed.set(frame, HEADER + prefix.length + (table?.length ?? 0))
  packed.set(suffix, packed.length - suffix.length)
  packed.set(checksum(packed), 56)
  return { packed, digest, prefix, suffix }
}

function decode(file: Buffer) {
  check(file.length >= HEADER && file.length <= MAX_FILE && file.readUInt32BE(0) === 0x4d5a4901)
  check(file[4] === 1 && !file.readUInt16BE(6) && !file.readUInt16BE(54))
  const original = file.readUInt32BE(8)
  check(original <= MAX_FILE && file.length <= original * 0.9 && file.subarray(56, HEADER).equals(checksum(file)))
  const prefix = file.subarray(HEADER, HEADER + file.readUInt32BE(44))
  const s = geometry(prefix), count = file.readUInt16BE(52)
  check(file.length <= s.size && count <= 256 && (!count || s.step > 1))
  const start = HEADER + prefix.length, pos = start + count * s.step
  const end = pos + file.readUInt32BE(48)
  check(end > pos && end + 12 <= file.length)
  const frame = file.subarray(pos, end), suffix = file.subarray(end)
  const stride = count ? s.width + 1 : s.stride, size = stride * s.height
  const { brotliDecompressSync, deflateSync } = require("node:zlib") as typeof import("node:zlib")
  let data: Uint8Array
  if (file[5] === ZSTD) {
    checkFrame(frame, size)
    data = Bun.zstdDecompressSync(frame)
  } else {
    check(file[5] === BROTLI)
    data = brotliDecompressSync(frame, { maxOutputLength: size })
  }
  check(data.length === size)
  unfilter(data, stride, count ? 1 : s.step)
  if (count) {
    const expanded = new Uint8Array(s.size)
    let out = 0
    for (let row = 0; row < size; row += stride) {
      out++
      for (let i = row + 1; i < row + stride; i++) {
        const index = data[i]!
        check(index < count)
        const offset = start + index * s.step
        for (let j = 0; j < s.step; j++) expanded[out++] = file[offset + j]!
      }
    }
    data = expanded
  } else color(data, s, 1)
  const maxOutputLength = 2 * s.size - file.length
  let idat = deflateSync(data, { level: 1, maxOutputLength })
  if (prefix.length + 12 + idat.length + suffix.length > original) {
    idat = deflateSync(data, { level: 6, maxOutputLength })
  }
  return { idat, prefix, suffix, size: s.size }
}

function restore(file: Buffer) {
  const { idat, prefix, suffix, size } = decode(file)
  const p = prefix.length, length = p + 12 + idat.length + suffix.length
  check(length <= MAX_FILE && length + idat.length + file.length <= 3 * size)
  const png = Buffer.allocUnsafe(length)
  png.set(prefix)
  png.writeUInt32BE(idat.length, p)
  png.write("IDAT", p + 4)
  png.set(idat, p + 8)
  png.writeUInt32BE(crc32(png.subarray(p + 4, p + 8 + idat.length)), p + 8 + idat.length)
  png.set(suffix, p + 12 + idat.length)
  return png
}

export function unpackImage(packed: Uint8Array): Uint8Array {
  try { return restore(view(packed)) }
  catch { throw new Error("[STORE]: invalid packed image") }
}

export function packImage(bytes: Uint8Array): Uint8Array | undefined {
  try {
    const result = encode(view(bytes))
    if (!result) return
    const png = restore(result.packed)
    if (png.length > bytes.length || png.length + result.packed.length > 2 * geometry(png).size) return
    const restored = parse(png)
    if (result.prefix.equals(restored.prefix) && result.suffix.equals(restored.suffix)
      && result.digest.equals(hash(restored.pixels))) return result.packed
  } catch { /* Unsupported, damaged or not exactly reversible: keep the source. */ }
  return undefined
}
