import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { appHarness, cleanTemps, tempDir } from "./session-ui-harness"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { createScreen } from "../src/ui/screen"
import { encodeImagePng } from "../src/ui/image-protocol"
import { paste } from "./inline-attachments-helpers"

afterEach(cleanTemps)

const ESC = "\x1b"

async function prompt(options: { profile?: Partial<TuiProfile>; graphics?: boolean; height?: number; refuse?: boolean } = {}) {
  const dataDir = tempDir()
  const graphics = options.graphics ?? true
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, images: graphics ? "kitty" : "off", ...options.profile })
  const png = encodeImagePng({ width: 400, height: 200, rgba: new Uint8Array(400 * 200 * 4).fill(200) })
  const sha256 = createHash("sha256").update(png).digest("hex")
  const env = { COLORTERM: "truecolor", MENDCODE_MOUSE: "0", KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" }
  const screen = createScreen({ columns: 100, rows: options.height ?? 34, write: () => {} }, env)
  const h = appHarness({
    dataDir, screen, env, width: 100, height: options.height ?? 34, imageAnswers: { cellPixels: { width: 10, height: 20 } },
    reply: (command) => {
      if (command.type === "attachment.paste") return { ok: true, result: { kind: "image", attachment: { sha256, bytes: 39_117, mime: "image/png" }, name: "shot.png", width: 400, height: 200 } } as never
      if (command.type !== "attachment.read") return undefined
      if (options.refuse) return { ok: false, error: { code: "target_mismatch", message: "no such attachment" } } as never
      return { ok: true, result: { sha256, mime: "image/png", bytes: png.length, offset: 0, data: Buffer.from(png).toString("base64"), done: true } } as never
    },
  })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.imagesReady
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(5)
      h.app.render()
    }
  }
  await settle()
  const pasteImage = async () => {
    await h.type(paste("/shots/shot.png"))
    await settle()
  }
  const title = () => h.text().findIndex((row) => row.includes("Image #1 · PNG · 400×200 · 38.2 KB"))
  const picture = () => h.placements.at(-1)!.find((placement) => placement.slot === "prompt:preview")
  return { h, settle, pasteImage, title, picture }
}

describe("the preview of a pasted image", () => {
  test("shows the picture over the prompt, inside its card, without moving the prompt", async () => {
    const p = await prompt()
    const before = p.h.text().findIndex((row) => row.includes("❭"))
    await p.pasteImage()
    const at = p.title()
    const lead = p.h.text().findIndex((row) => row.includes("[Image #1]"))
    expect(at).toBeGreaterThan(0)
    expect(lead).toBe(before)
    const picture = p.picture()!
    expect(picture).toMatchObject({ row: at + 2, cols: 40, rows: 10 })
    expect(picture.row + picture.rows).toBeLessThan(lead)
  })

  test("typing closes it; the cursor back on the token opens it again", async () => {
    const p = await prompt()
    await p.pasteImage()
    await p.h.type("look")
    expect(p.title()).toBe(-1)
    expect(p.picture()).toBeUndefined()
    await p.h.type(`${ESC}[H`)
    await p.settle()
    expect(p.title()).toBeGreaterThan(0)
    expect(p.picture()).toBeDefined()
  })

  test("the mouse over the token opens it and leaving closes it", async () => {
    const p = await prompt()
    await p.pasteImage()
    await p.h.type("look")
    const row = p.h.text().findIndex((line) => line.includes("[Image #1]"))
    const col = p.h.text()[row]!.indexOf("[Image #1]")
    await p.h.type(`${ESC}[<35;${col + 3};${row + 1}M`)
    await p.settle()
    expect(p.title()).toBeGreaterThan(0)
    await p.h.type(`${ESC}[<35;${col + 14};${row + 1}M`)
    expect(p.title()).toBe(-1)
  })

  test("sending or deleting the image closes it", async () => {
    const p = await prompt()
    await p.pasteImage()
    await p.h.type("\x7f\x7f")
    expect(p.h.app.editor.text).not.toContain("[Image")
    expect(p.title()).toBe(-1)
  })

  test("without graphics, or when the daemon does not serve it, the card is its one line of details", async () => {
    for (const options of [{ graphics: false }, { refuse: true }]) {
      const p = await prompt(options)
      await p.pasteImage()
      const lead = p.h.text().findIndex((row) => row.includes("[Image #1]"))
      expect(p.title()).toBeGreaterThan(0)
      expect(lead - p.title()).toBeLessThan(6)
      expect(p.picture()).toBeUndefined()
    }
  })

  test("a short terminal and the setting off", async () => {
    const short = await prompt({ height: 9 })
    await short.pasteImage()
    expect(short.picture()).toBeUndefined()
    const off = await prompt({ profile: { imagePreview: false } })
    await off.pasteImage()
    expect(off.title()).toBe(-1)
    expect(off.h.sentOf("attachment.read")).toHaveLength(0)
  })
})
