import type { PetImage } from "../pets/decode"
import { interlaced, lzw, MAX_GIF_SIDE } from "../ui/gif"

/** Pixels a GIF may take to decode, over all its frames: sixty frames of 1000x1000. A small file can ask for far more. */
const MAX_DECODED_PIXELS = 60_000_000

export type Frame = { image: PetImage; delay: number }

/** A GIF's frames as full-canvas RGBA with the disposal methods applied, at most `maxFrames`, each passed through `each` at once (so sixty big frames never sit in memory); each frame keeps its own delay in ms (10 ms units in the file, 100 ms when it says none). */
export function decodeGifFrames(data: Uint8Array, maxFrames: number, each: (image: PetImage) => PetImage): Frame[] {
  const tag = String.fromCharCode(...data.subarray(0, 6))
  if (data.length < 14 || (tag !== "GIF87a" && tag !== "GIF89a")) throw new TypeError("[EMOJI]: not a GIF")
  const u16 = (at: number) => data[at]! | (data[at + 1]! << 8)
  const width = u16(6)
  const height = u16(8)
  if (width < 1 || height < 1 || width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) throw new RangeError(`[EMOJI]: GIF ${width}x${height} is out of range`)
  let pos = 13
  let globalTable: Uint8Array | undefined
  if (data[10]! & 0x80) {
    const size = 3 * (1 << ((data[10]! & 7) + 1))
    globalTable = data.subarray(pos, pos + size)
    pos += size
  }
  let canvas = new Uint8Array(width * height * 4)
  const frames: Frame[] = []
  let pixels = 0
  let transparent = -1
  let disposal = 0
  let delay = 100
  while (pos < data.length && frames.length < maxFrames) {
    const block = data[pos++]!
    if (block === 0x21) {
      const label = data[pos++]!
      if (label === 0xf9 && data[pos] === 4) {
        disposal = (data[pos + 1]! >> 2) & 7
        transparent = data[pos + 1]! & 1 ? data[pos + 4]! : -1
        delay = u16(pos + 2) * 10 || 100
      }
      while (pos < data.length && data[pos] !== 0) pos += data[pos]! + 1
      pos++
      continue
    }
    if (block !== 0x2c) break
    const left = u16(pos), top = u16(pos + 2), frameWidth = u16(pos + 4), frameHeight = u16(pos + 6)
    const flags = data[pos + 8]!
    pos += 9
    let table = globalTable
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 7) + 1))
      table = data.subarray(pos, pos + size)
      pos += size
    }
    if (!table) throw new TypeError("[EMOJI]: GIF has no color table")
    const minimum = data[pos++]!
    if (minimum < 2 || minimum > 8) throw new RangeError("[EMOJI]: bad GIF code size")
    const bytes: number[] = []
    while (pos < data.length && data[pos] !== 0) {
      const length = data[pos]!
      for (let i = 1; i <= length && pos + i < data.length; i++) bytes.push(data[pos + i]!)
      pos += length + 1
    }
    pos++
    // The frame's size is its own, not the canvas's: checked before anything of it is laid out.
    if ((pixels += Math.max(width * height, frameWidth * frameHeight)) > MAX_DECODED_PIXELS) throw new RangeError("[EMOJI]: the GIF is too large to decode")
    const before = disposal === 3 ? canvas.slice() : undefined
    const indices = lzw(bytes, minimum, frameWidth * frameHeight)
    const rows = flags & 0x40 ? interlaced(frameHeight) : Array.from({ length: frameHeight }, (_, y) => y)
    for (let i = 0; i < indices.length; i++) {
      const y = rows[Math.floor(i / frameWidth)]! + top
      const x = (i % frameWidth) + left
      const index = indices[i]!
      if (x >= width || y >= height || index === transparent || index * 3 + 2 >= table.length) continue
      canvas.set([table[index * 3]!, table[index * 3 + 1]!, table[index * 3 + 2]!, 255], (y * width + x) * 4)
    }
    frames.push({ image: each({ width, height, rgba: canvas.slice() }), delay: Math.max(20, delay) })
    if (disposal === 2) for (let y = top; y < Math.min(height, top + frameHeight); y++) canvas.fill(0, (y * width + left) * 4, (y * width + Math.min(width, left + frameWidth)) * 4)
    else if (before) canvas = before
    disposal = 0
    transparent = -1
    delay = 100
  }
  if (!frames.length) throw new TypeError("[EMOJI]: GIF has no image data")
  return frames
}
