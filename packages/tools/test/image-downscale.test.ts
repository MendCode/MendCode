import { expect, test } from "bun:test"
import { deflateSync } from "node:zlib"
import { decodePng } from "../src/pet-decode"
import { encodeImagePng } from "../src/pet-png"
import { shrinkForHub } from "../src/image-downscale"

/** A flat picture with a few stripes, like a screenshot: it compresses far below a photograph. */
function flat(width: number, height: number, alpha = 255) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([(x >> 6) & 255, 200, (y >> 5) & 255, alpha], (y * width + x) * 4)
  return { width, height, rgba }
}

test("a screenshot over 2048 pixels goes as a smaller PNG of 2048 pixels, with the same shape", async () => {
  const original = encodeImagePng(flat(3000, 1800))
  const sent = await shrinkForHub(original)
  expect(sent?.mime).toBe("image/png")
  expect(sent!.bytes.length).toBeLessThan(original.length)
  const image = decodePng(sent!.bytes)
  expect([image.width, image.height]).toEqual([2048, 1229])
})

test("a picture that already fits, a see-through picture that would grow, and bytes that are no PNG are sent as they are", async () => {
  expect(await shrinkForHub(encodeImagePng(flat(2000, 1500)))).toBeUndefined()
  expect(await shrinkForHub(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).toBeUndefined()
  expect(await shrinkForHub(new Uint8Array(0))).toBeUndefined()
})

/** A PNG written by hand: the pet encoder refuses sides over 4096, which is what these pictures are. */
function wide(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (data: Uint8Array) => { let c = 0xffffffff; for (const byte of data) c = table[(c ^ byte) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, body.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(body, 8)
    view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)))
    return out
  }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 2, 0, 0, 0], 8)
  const raw = new Uint8Array((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set([(x >> 6) & 255, 200, (y >> 5) & 255], y * (width * 3 + 1) + 1 + x * 3)
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

test("a screenshot wider than 4096 pixels is shrunk too, not sent whole because a pet sheet may not be that big", async () => {
  const original = wide(5120, 1440)
  const sent = await shrinkForHub(original)
  expect(sent).toBeDefined()
  const image = decodePng(sent!.bytes)
  expect([image.width, image.height]).toEqual([2048, 576])
  expect(sent!.bytes.length).toBeLessThan(original.length)
})

test("a picture past the pixel bound is sent as it is instead of being read into memory", async () => {
  expect(await shrinkForHub(wide(8000, 6000))).toBeUndefined()
})
