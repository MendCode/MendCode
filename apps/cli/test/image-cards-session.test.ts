import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { encodeImagePng } from "../src/ui/image-protocol"
import { createImageCards } from "../src/ui/app/image-cards"

const rgba = (width: number, height: number) => {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) data.set([200, 40, 40, 255], at)
  return { width, height, rgba: data }
}

test("pictures scrolled away are let go once the drawn ones pass a screen and two pictures of pixels; the ones on screen stay drawn", async () => {
  const cell = { width: 10, height: 20 }
  const pngs = Array.from({ length: 10 }, (_, i) => {
    const image = rgba(600, 200)
    image.rgba[0] = i
    const png = encodeImagePng(image)
    return { png, sha256: createHash("sha256").update(png).digest("hex") }
  })
  const bySha = new Map(pngs.map((p) => [p.sha256, p.png]))
  const input = {
    remote: undefined, screen: { inline: false, imageProtocol: "kitty", size: { width: 20, height: 10 } },
    send: async (command: { sha256: string }) => {
      const png = bySha.get(command.sha256)!
      return { ok: true, result: { sha256: command.sha256, mime: "image/png", bytes: png.length, offset: 0, data: Buffer.from(png).toString("base64"), done: true } }
    },
  }
  const state = { tuiProfile: { transcriptImages: true }, imageCellPixels: cell, transcript: { attachmentsOf: (id: string) => [{ sha256: pngs[Number(id)]!.sha256, mime: "image/png", bytes: 1 }] } }
  const cards = createImageCards({ input, state, requestFrame: () => {} } as never, { host: false })
  const idle = async () => { for (let i = 0; i < 400 && !cards.idle; i++) await Bun.sleep(5) }
  cards.ensure("ses_a" as never, pngs.map((_, i) => String(i)) as never)
  await idle()
  const budget = 20 * 10 * cell.width * cell.height * 4 + 2 * 72 * 16 * cell.width * cell.height * 4
  for (const { sha256 } of pngs) {
    expect(cards.place({ sha256, cols: 60, rows: 10 })).toBeUndefined()
    await idle()
    // Drawn now and still on screen: placed again at once, without being decoded again.
    expect(cards.place({ sha256, cols: 60, rows: 10 })).toBeDefined()
  }
  expect(cards.kept.bytes).toBeLessThanOrEqual(budget)
  expect(cards.kept.pictures).toBeLessThan(pngs.length)
  // The first pictures, far above the screen now, were let go: coming back to one decodes it again.
  expect(cards.place({ sha256: pngs[0]!.sha256, cols: 60, rows: 10 })).toBeUndefined()
  await idle()
  expect(cards.place({ sha256: pngs[0]!.sha256, cols: 60, rows: 10 })).toBeDefined()
}, 30_000)

test("a picture shared by two chats is read again by the chat on screen now, not by the first one that showed it", async () => {
  const png = encodeImagePng(rgba(120, 60))
  const sha256 = createHash("sha256").update(png).digest("hex")
  const readBy: string[] = []
  const input = {
    remote: undefined, screen: { inline: false, imageProtocol: "kitty" },
    send: async (command: { type: string; sessionId: string; offset?: number }) => {
      readBy.push(command.sessionId)
      return { ok: true, result: { sha256, mime: "image/png", bytes: png.length, offset: 0, data: Buffer.from(png).toString("base64"), done: true } }
    },
  }
  const state = { tuiProfile: { transcriptImages: true }, imageCellPixels: { width: 10, height: 20 }, transcript: { attachmentsOf: () => [{ sha256, mime: "image/png", bytes: png.length }] } }
  const cards = createImageCards({ input, state, requestFrame: () => {} } as never, { host: false })
  const idle = async () => { for (let i = 0; i < 200 && !cards.idle; i++) await Bun.sleep(5) }
  cards.ensure("ses_a" as never, ["item_1" as never])
  await idle()
  expect(cards.loaded).toBe(1)
  // The first draw uses the bytes kept from the size read; later draws read the picture again.
  cards.place({ sha256, cols: 12, rows: 3 })
  await idle()
  // The chat is switched, the first one is deleted and the scaled pictures are dropped: the redraw must ask as the chat on screen.
  cards.ensure("ses_b" as never, ["item_1" as never])
  cards.invalidate()
  readBy.length = 0
  cards.place({ sha256, cols: 12, rows: 3 })
  await idle()
  expect(readBy).toEqual(["ses_b"])
}, 15_000)
