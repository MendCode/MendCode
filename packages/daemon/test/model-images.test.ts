import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createNativeEngine, createResponsesProvider, memoryHistory } from "@mendcode/engine-native"
import { createIdFactory, type BlobRef } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { encodeImagePng } from "../../tools/src/pet-png"
import { decodePng } from "../../tools/src/pet-decode"
import { modelWebp } from "@mendcode/tools/image-downscale"

// Deterministic dashboard: sidebar, rows, variable-length text strokes, fine background grain.
function screen(seed: number, width = 1280, height = 800) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0, at = 0; y < height; y++) for (let x = 0; x < width; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const text = y % 28 < 12 && x % 8 < 5 && x % 330 < 100 + y % 210
    const tone = text ? 199 : x < 240 ? 22 : y % 28 === 27 ? 61 : 37
    rgba[at++] = tone + (seed >>> 29)
    rgba[at++] = tone + 6 + ((seed >>> 24) & 7)
    rgba[at++] = tone + 12 + ((seed >>> 20) & 7)
    rgba[at++] = x < 2 ? 0 : 255
  }
  return encodeImagePng({ width, height, rgba })
}

test("15 PNGs: historical tool pictures and new attachments shrink once; original and wire bytes survive reopen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "model-images-"))
  let store = openStore({ dir })
  try {
    const refs = Array.from({ length: 15 }, (_, i) => store.putBlob(screen(i), "image/png"))
    const ids = createIdFactory()
    async function send(light: boolean) {
      const history = memoryHistory(), sessionId = ids("session")
      await history.save(sessionId, refs.slice(0, -1).map((ref, i) => ({ role: "user", content: i % 2 ? "[image from read call]" : "old", attachments: [ref], lightImages: [0] })))
      let size = 0, digest = "", images = 0
      const provider = createResponsesProvider({ id: "chatgpt", model: "test", baseUrl: "https://invalid.example", headers: async () => ({}), fetch: async (_, init) => {
        const body = String(init.body)
        size = Buffer.byteLength(body)
        const urls = JSON.parse(body).input.flatMap((item: { content: unknown }) => Array.isArray(item.content) ? item.content.filter(p => p.type === "input_image").map(p => p.image_url) : [])
        images = urls.length
        digest = Bun.SHA256.hash(JSON.stringify(urls), "hex")
        return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
      } })
      const engine = createNativeEngine({ provider, history, tools: [], cwdFor: () => dir, system: () => "system", compactionPrompt: "summarize", readBlob: async ref => store.readBlob(ref.sha256),
        ...(light ? { modelImage: (ref: BlobRef) => store.modelImage(ref, async bytes => (await import("@mendcode/tools/image-downscale")).modelWebp(bytes)) } : {}) })
      expect(await engine.runTurn({ sessionId, turnId: ids("turn"), text: "new", attachments: refs.slice(-1), signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode() {}, newItemId: () => ids("item"), emit() {}, ask: async () => ({ kind: "deny" }) })).toEqual({ status: "ok" })
      expect(images).toBe(15)
      return { size, digest }
    }
    const before = await send(false), after = await send(true)
    console.log(`15 PNGs: ${before.size} -> ${after.size} JSON bytes`)
    expect(after.size).toBeLessThan(before.size)
    const original = refs[0]!
    expect(store.readBlob(original.sha256).equals(screen(0))).toBe(true)
    const path = join(dir, "model-images", original.sha256)
    const bytes = readFileSync(path)
    const metadata = await new Bun.Image(bytes).metadata()
    expect(metadata).toMatchObject({ format: "webp", width: 1280, height: 800 })
    const decoded = decodePng(await new Bun.Image(bytes).png().bytes(), { maxSide: 2048, maxPixels: 4_194_304 })
    expect(decoded.rgba[3]).toBe(0)
    expect(decoded.rgba[43]).toBe(255)
    store.privacy.set(true)
    expect(readFileSync(path).equals(bytes)).toBe(false)
    store.close(); store = openStore({ dir })
    let conversions = 0
    expect((await store.modelImage(original, async () => { conversions++; return undefined })).bytes).toEqual(bytes)
    expect(conversions).toBe(0)
    expect(await send(true)).toEqual(after)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
}, 30000)

test("two conversions across stores, but cache hits bypass both occupied slots", async () => {
  const dir = mkdtempSync(join(tmpdir(), "model-images-")), a = openStore({ dir }), b = openStore({ dir: join(dir, "b") })
  const gate = Promise.withResolvers<void>()
  let active = 0, peak = 0
  const convert = async (bytes: Uint8Array) => { peak = Math.max(peak, ++active); await gate.promise; active--; return bytes }
  try {
    const cached = a.putBlob(screen(99, 80, 60), "image/png")
    await a.modelImage(cached, modelWebp)
    const jobs = [a, b, a, b].map((store, i) => store.modelImage(store.putBlob(screen(i, 80, 60), "image/png"), convert))
    await Bun.sleep(5)
    expect((await a.modelImage(cached, convert)).mime).toBe("image/webp")
    gate.resolve(); await Promise.all(jobs)
    expect(peak).toBe(2)
  } finally { gate.resolve(); a.close(); b.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("image cache retries transient errors, repairs truncated WebP, prunes orphan and evicts least recently read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "model-images-")), store = openStore({ dir })
  try {
    const [a,b,c] = [1,2,3].map(i => store.putBlob(screen(i, 80, 60), "image/png")) as [BlobRef,BlobRef,BlobRef]
    const file = (ref: BlobRef) => join(dir, "model-images", ref.sha256)
    await store.modelImage(a, async () => { throw new Error("temporary") })
    const copy = await store.modelImage(a, modelWebp)
    expect(copy.mime).toBe("image/webp")
    writeFileSync(file(a), copy.bytes.slice(0, -2))
    expect((await store.modelImage(a, modelWebp)).bytes).toEqual(copy.bytes)
    const other = await store.modelImage(b, modelWebp)
    await store.modelImage(c, modelWebp)
    utimesSync(file(a), 1, 1); utimesSync(file(b), 2, 2)
    await store.modelImage(a, modelWebp)
    const orphan = join(dir, "model-images", "f".repeat(64))
    writeFileSync(orphan, copy.bytes)
    store.trimModelImages(copy.bytes.length + readFileSync(file(c)).length)
    expect(other.mime).toBe("image/webp")
    expect([file(a),file(b),file(c),orphan].map(f => existsSync(f))).toEqual([true,false,true,false])
    expect(store.readBlob(b.sha256).equals(screen(2,80,60))).toBe(true)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("original MIME on unknown routes even when the fallback supports WebP", async () => {
  const ids = createIdFactory()
  for (const route of ["unknown", "google", "anthropic", "openai", "chatgpt"]) {
    let converted = 0, sent = ""
    const engine = createNativeEngine({ provider: { id: "chatgpt", model: "m", idFor: () => route, async *stream(req) {
      const msg = req.messages.at(-1)!
      if (msg.role === "user") sent = msg.images![0]!.mime
      yield { type: "text", delta: "ok" }; yield { type: "finish", reason: "stop" }
    } }, tools: [], history: memoryHistory(), system: () => "sys", cwdFor: () => "/repo", compactionPrompt: "summary", readBlob: async () => Buffer.from("original"), modelImage: async () => { converted++; return { mime: "image/webp", bytes: Buffer.from("copy") } } })
    await engine.runTurn({ sessionId: ids("session"), turnId: ids("turn"), text: "new", attachments: [{ mime: "image/png", bytes: 8, sha256: "a".repeat(64) }], signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode() {}, newItemId: () => ids("item"), emit() {}, ask: async () => ({ kind: "deny" }) })
    const supported = ["anthropic", "openai", "chatgpt"].includes(route)
    expect(converted).toBe(Number(supported)); expect(sent).toBe(supported ? "image/webp" : "image/png")
  }
})

test("coalesce only identical images; remember no saving; failed conversion keeps the original", async () => {
  const dir = mkdtempSync(join(tmpdir(), "model-images-")), store = openStore({ dir })
  try {
    const ref = store.putBlob(screen(1, 30, 20), "image/png")
    let calls = 0
    const read = () => store.modelImage(ref, async bytes => { calls++; return bytes })
    await Promise.all([read(), read()]); expect((await read()).mime).toBe(ref.mime)
    expect(calls).toBe(1)
    const broken = store.putBlob(Buffer.from("broken"), "image/png")
    expect(await store.modelImage(broken, async () => { throw new Error("decode") })).toEqual({ mime: broken.mime, bytes: Buffer.from("broken") })
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})
