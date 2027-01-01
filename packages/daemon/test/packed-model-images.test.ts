import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openStore } from "@mendcode/store"
import { encodeImagePng } from "../../tools/src/pet-png"
import { modelWebp } from "@mendcode/tools/image-downscale"

/** A picture whose PNG packs well: noise-free bands. */
function picture() {
  const width = 640, height = 400
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) rgba.set([(i % width) & 0xf8, Math.floor(i / width) & 0xf8, 80, 255], i * 4)
  return encodeImagePng({ width, height, rgba })
}

test("a packed picture keeps its light copy through trimming, stays packed, and gives the same pixels again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "packed-model-"))
  const bytes = picture()
  const first = openStore({ dir })
  const ref = first.putBlob(bytes, "image/png")
  const light = await first.modelImage(ref, modelWebp)
  first.close()
  const file = join(dir, "blobs", ref.sha256.slice(0, 2), ref.sha256)
  const store = openStore({ dir })
  try {
    // Opening reads each file's header, which Linux records as a use; a picture used in the last hour is not packed.
    utimesSync(file, 1, 1)
    store.settings.set({ coldAfterDays: 3 })
    const prepared = store.packBlob(ref.sha256)
    expect(prepared).toBeDefined()
    expect([existsSync(file), existsSync(`${file}.mzi`)]).toEqual([false, true])

    store.trimModelImages()
    expect([existsSync(file), existsSync(`${file}.mzi`)]).toEqual([false, true])
    let conversions = 0
    const again = await store.modelImage(ref, async () => { conversions++; return undefined })
    expect(conversions).toBe(0)
    expect(Buffer.from(again.bytes).equals(Buffer.from(light.bytes))).toBe(true)

    // Without the light copy, the picture is read from its package, which stays as it is.
    rmSync(join(dir, "model-images", ref.sha256))
    const rebuilt = await store.modelImage(ref, modelWebp)
    expect(Buffer.from(rebuilt.bytes).equals(Buffer.from(light.bytes))).toBe(true)
    expect(readFileSync(join(dir, "model-images", ref.sha256)).length).toBeGreaterThan(1)
    expect([existsSync(file), existsSync(`${file}.mzi`)]).toEqual([false, true])
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
