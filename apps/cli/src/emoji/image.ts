import { decodePng, type PetImage } from "../pets/decode"
import { encodeImagePng } from "../ui/image-protocol"
import { resizeRgba } from "../ui/image-fit"
import { decodeCardImage, sniffImage } from "../ui/image-decode"
import { decodeGifFrames } from "./gif-frames"

/** The side of the square an emoji is stored at: Discord's emoji are 32 to 48 px. */
export const EMOJI_SIDE = 40
/** Frames kept of an animated emoji. */
export const MAX_FRAMES = 60
/** The largest picture an emoji is made from (a file or a download). */
export const MAX_EMOJI_BYTES = 1024 * 1024
/** Canvas of an animated WebP is refused above this many pixels per side, before anything is allocated. */
const MAX_CANVAS_SIDE = 2048
const MAGIC = "MCEA"

/** A normalized emoji: `EMOJI_SIDE` square frames and the time each shows, in ms (one frame for a still one). */
export type EmojiImage = { frames: PetImage[]; delays: number[] }

/** `image` scaled to fit the square, centered on a transparent one. */
export function fitSquare(image: PetImage): PetImage {
  const scale = EMOJI_SIDE / Math.max(image.width, image.height)
  const width = Math.max(1, Math.min(EMOJI_SIDE, Math.round(image.width * scale)))
  const height = Math.max(1, Math.min(EMOJI_SIDE, Math.round(image.height * scale)))
  const scaled = width === image.width && height === image.height ? image : resizeRgba(image, width, height)
  const rgba = new Uint8Array(EMOJI_SIDE * EMOJI_SIDE * 4)
  const left = Math.floor((EMOJI_SIDE - width) / 2)
  const top = Math.floor((EMOJI_SIDE - height) / 2)
  for (let y = 0; y < height; y++) rgba.set(scaled.rgba.subarray(y * width * 4, (y + 1) * width * 4), ((top + y) * EMOJI_SIDE + left) * 4)
  return { width: EMOJI_SIDE, height: EMOJI_SIDE, rgba }
}

/** What a picture's bytes are, by their own signature: a still or animated kind, or nothing this reads. */
export function emojiKind(bytes: Uint8Array): "png" | "jpeg" | "gif" | "webp" | "emoji" | undefined {
  if (String.fromCharCode(...bytes.subarray(0, 4)) === MAGIC) return "emoji"
  return sniffImage(bytes)
}

/** Any PNG, JPEG, GIF or WebP (animated ones too) as a normalized emoji. Untrusted input: size and canvas are checked before decoding. */
export async function normalizeEmoji(bytes: Uint8Array): Promise<EmojiImage> {
  if (bytes.byteLength > MAX_EMOJI_BYTES) throw new RangeError(`[EMOJI]: the picture is ${Math.ceil(bytes.byteLength / 1024)} KB, the limit is ${MAX_EMOJI_BYTES / 1024} KB`)
  const kind = emojiKind(bytes)
  if (!kind) throw new TypeError("[EMOJI]: not a PNG, JPEG, GIF or WebP picture")
  if (kind === "emoji") return decodeStored(bytes)
  if (kind === "gif") {
    const frames = decodeGifFrames(bytes, MAX_FRAMES, fitSquare)
    return { frames: frames.map((frame) => frame.image), delays: frames.map((frame) => frame.delay) }
  }
  if (kind === "webp") {
    const animated = await decodeAnimatedWebp(bytes)
    if (animated) return animated
  }
  return { frames: [fitSquare(await decodeCardImage(bytes))], delays: [0] }
}

/** The bytes to store and their extension: a PNG for a still emoji, one `.anim` container for an animated one. */
export function encodeEmoji(image: EmojiImage): { ext: "png" | "anim"; bytes: Uint8Array } {
  if (image.frames.length === 1) return { ext: "png", bytes: encodeImagePng(image.frames[0]!) }
  const parts = image.frames.map((frame, index) => {
    const png = encodeImagePng(frame)
    const head = Buffer.alloc(6)
    head.writeUInt16BE(Math.min(65535, image.delays[index] ?? 100), 0)
    head.writeUInt32BE(png.length, 2)
    return Buffer.concat([head, png])
  })
  const header = Buffer.alloc(8)
  header.write(MAGIC, 0, "ascii")
  header[4] = 1
  header[5] = EMOJI_SIDE
  header.writeUInt16BE(image.frames.length, 6)
  return { ext: "anim", bytes: Buffer.concat([header, ...parts]) }
}

/** Stored bytes (a PNG or an `.anim` container) read back; refuses anything of another size or with too many frames. */
export function decodeStored(bytes: Uint8Array): EmojiImage {
  const checked = (image: PetImage) => {
    if (image.width !== EMOJI_SIDE || image.height !== EMOJI_SIDE) throw new RangeError(`[EMOJI]: a stored emoji is ${EMOJI_SIDE}x${EMOJI_SIDE}`)
    return image
  }
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) return { frames: [checked(decodePng(bytes))], delays: [0] }
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.length < 8 || view[4] !== 1 || view[5] !== EMOJI_SIDE) throw new TypeError("[EMOJI]: unknown emoji container")
  const count = view.readUInt16BE(6)
  if (count < 1 || count > MAX_FRAMES) throw new RangeError(`[EMOJI]: an animated emoji has 1 to ${MAX_FRAMES} frames`)
  const frames: PetImage[] = []
  const delays: number[] = []
  let at = 8
  for (let i = 0; i < count; i++) {
    if (at + 6 > view.length) throw new RangeError("[EMOJI]: the emoji container is cut short")
    const delay = view.readUInt16BE(at)
    const length = view.readUInt32BE(at + 2)
    if (at + 6 + length > view.length) throw new RangeError("[EMOJI]: the emoji container is cut short")
    frames.push(checked(decodePng(view.subarray(at + 6, at + 6 + length))))
    delays.push(Math.max(20, delay))
    at += 6 + length
  }
  return { frames, delays }
}

const u24 = (data: Uint8Array, at: number) => data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16)
const chunkOf = (type: string, body: Uint8Array) => {
  const out = Buffer.alloc(8 + body.length + (body.length & 1))
  out.write(type, 0, "ascii")
  out.writeUInt32LE(body.length, 4)
  out.set(body, 8)
  return out
}

/** The frames of an animated WebP composed on its canvas, or undefined for a still one. Each frame is rebuilt as a plain WebP and decoded with the pet decoder. */
async function decodeAnimatedWebp(data: Uint8Array): Promise<EmojiImage | undefined> {
  if (String.fromCharCode(...data.subarray(12, 16)) !== "VP8X" || !(data[20]! & 0x02)) return undefined
  const width = 1 + u24(data, 24)
  const height = 1 + u24(data, 27)
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE) throw new RangeError(`[EMOJI]: WebP ${width}x${height} is too large`)
  const { decodeImageBytes } = await import("../pets/decode")
  const canvas = new Uint8Array(width * height * 4)
  const frames: PetImage[] = []
  const delays: number[] = []
  let dispose: { x: number; y: number; w: number; h: number } | undefined
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  for (let at = 30; at + 8 <= view.length && frames.length < MAX_FRAMES;) {
    const type = view.toString("ascii", at, at + 4)
    const size = view.readUInt32LE(at + 4)
    const body = view.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size & 1)
    if (type !== "ANMF" || body.length < 24) continue
    const x = 2 * u24(body, 0), y = 2 * u24(body, 3), w = 1 + u24(body, 6), h = 1 + u24(body, 9)
    const duration = u24(body, 12)
    const flags = body[15]!
    if (x + w > width || y + h > height) throw new RangeError("[EMOJI]: a WebP frame lies outside its canvas")
    let alpha: Buffer | undefined
    let picture: Buffer | undefined
    for (let sub = 16; sub + 8 <= body.length;) {
      const subType = Buffer.from(body.subarray(sub, sub + 4)).toString("ascii")
      const subSize = Buffer.from(body.subarray(sub + 4, sub + 8)).readUInt32LE(0)
      const part = body.subarray(sub + 8, sub + 8 + subSize)
      if (subType === "ALPH") alpha = chunkOf("ALPH", part)
      else if (subType === "VP8 " || subType === "VP8L") picture = chunkOf(subType, part)
      sub += 8 + subSize + (subSize & 1)
    }
    if (!picture) continue
    const vp8x = Buffer.alloc(10)
    if (alpha) vp8x[0] = 0x10
    vp8x.writeUIntLE(w - 1, 4, 3)
    vp8x.writeUIntLE(h - 1, 7, 3)
    const payload = Buffer.concat([Buffer.from("WEBP"), ...(alpha ? [chunkOf("VP8X", vp8x), alpha] : []), picture])
    const head = Buffer.alloc(8)
    head.write("RIFF", 0, "ascii")
    head.writeUInt32LE(payload.length, 4)
    const piece = await decodeImageBytes(Buffer.concat([head, payload]))
    if (dispose) for (let row = dispose.y; row < dispose.y + dispose.h; row++) canvas.fill(0, (row * width + dispose.x) * 4, (row * width + dispose.x + dispose.w) * 4)
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const from = (row * piece.width + col) * 4
        const to = ((y + row) * width + x + col) * 4
        const a = piece.rgba[from + 3]! / 255
        if (flags & 2 || a === 1) canvas.set(piece.rgba.subarray(from, from + 4), to)
        else if (a > 0) {
          const back = canvas[to + 3]! / 255
          const out = a + back * (1 - a)
          for (let c = 0; c < 3; c++) canvas[to + c] = Math.round((piece.rgba[from + c]! * a + canvas[to + c]! * back * (1 - a)) / out)
          canvas[to + 3] = Math.round(out * 255)
        }
      }
    }
    frames.push(fitSquare({ width, height, rgba: canvas.slice() }))
    delays.push(Math.max(20, duration || 100))
    dispose = flags & 1 ? { x, y, w, h } : undefined
  }
  return frames.length ? { frames, delays } : undefined
}
