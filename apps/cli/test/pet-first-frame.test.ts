import { afterAll, describe, expect, test } from "bun:test"
import path from "node:path"
import type { ImagePlacement } from "../src/ui/image-layer"
import type { Line } from "../src/ui/theme"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { mendSpriteLines } from "../src/view/mend-sprite"
import { graphicsScreen } from "./mascot-scene"
import { appHarness, cleanTemps, tempDir } from "./session-ui-harness"

afterAll(() => cleanTemps())

const MENDGIRL = "builtin:mendgirl"
/** The built-in Mend's picture: every key the image layer keeps it by starts with its sprite id (`pets/mend-pet.ts`). */
const isMendPicture = (placement: ImagePlacement) => placement.key.startsWith("mend/")

/**
 * A graphics terminal (ghostty) whose saved profile chose MendGirl, a picture-only pet, for the start screen and the prompt.
 * Its image layer loads after the first frames, as in a real start (a dynamic import and the cell-size answer).
 */
function start(profile: Partial<TuiProfile>, terminal: Record<string, string> = { TERM_PROGRAM: "ghostty" }) {
  const dataDir = tempDir("mcev-pet-first-")
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  const [width, height] = [100, 32]
  const h = appHarness({
    dataDir, directory: tempDir("mcev-pet-first-project-"), width, height, mode: "full",
    screen: graphicsScreen(width, height) as never,
    env: { COLORTERM: "truecolor", ...terminal },
    pets: { dirs: [{ dir: "", source: "builtin" }, { dir: path.join(dataDir, "pets"), source: "user" }], cacheDir: path.join(dataDir, "pets-cache"), images: false },
    imageAnswers: { cellPixels: { width: 10, height: 20 } },
    reply: async (command) => (command.type === "profiles.list" ? { ok: true, result: { directory: dataDir, packages: [] } } : { ok: true }),
  })
  h.app.applySettings({ onboarded: true, tier: "full" })
  return h
}

/** Draws until the chosen pet's picture is placed (its module, the built-in sheet and the image layer each load in turn). */
async function untilPlaced(h: ReturnType<typeof start>, slot: string) {
  await h.app.imagesReady
  for (let turn = 0; turn < 40 && !h.placements.at(-1)?.some((placement) => placement.slot === slot); turn++) {
    h.app.render()
    await Bun.sleep(10)
  }
  return h.placements.at(-1)?.find((placement) => placement.slot === slot)
}

/** The colored spans of a row, as text a frame's row can be searched in. */
const colored = (line: Line) => JSON.stringify(line.filter((span) => span.fgHex).map(({ text, fgHex, bgHex }) => ({ text, fgHex, bgHex }))).slice(1, -1)
/**
 * Whether `frame` draws the built-in Mend in half blocks, on the start screen or beside the prompt (both are one pixel a pixel): its
 * antenna row and the two rows of its body, which no phase or beat changes (the eyes are the rows between).
 */
function drawsHalfBlockMend(frame: readonly Line[]): boolean {
  const mend = mendSpriteLines("idle", 1)
  const fixed = [0, mend.length - 2, mend.length - 1].map((row) => ({ row, text: colored(mend[row]!) }))
  return frame.some((_, at) => fixed.every(({ row, text }) => colored(frame[at + row] ?? []).includes(text)))
}

const noMend = (frames: readonly Line[][], placements: readonly ImagePlacement[][]) => {
  frames.forEach((frame, at) => expect({ frame: at, mend: drawsHalfBlockMend(frame) }).toEqual({ frame: at, mend: false }))
  placements.forEach((placed, at) => expect({ frame: at, mend: placed.filter(isMendPicture).map((placement) => placement.slot) }).toEqual({ frame: at, mend: [] }))
}

describe("a picture-only pet chosen in the profile", () => {
  test("the start screen's first frame, drawn before the image layer loads, holds no built-in Mend; MendGirl then arrives", async () => {
    const h = start({ logoKind: "both", homeMascot: MENDGIRL })
    h.app.render()
    expect(h.frames.length).toBeGreaterThan(0)
    // The first frame is drawn while the terminal's image layer is still loading.
    expect(h.placements.length).toBeGreaterThan(0)
    noMend(h.frames.slice(0, 1), h.placements.slice(0, 1))
    const placed = await untilPlaced(h, "home-pet")
    expect(placed?.key.startsWith("mend/")).toBe(false)
    expect(placed).toBeDefined()
    noMend(h.frames, h.placements)
  })

  test("a terminal without pictures still draws the built-in Mend in its place from the first frame", () => {
    const h = start({ logoKind: "both", homeMascot: MENDGIRL }, { TERM_PROGRAM: "Apple_Terminal" })
    h.app.render()
    expect(drawsHalfBlockMend(h.frames[0]!)).toBe(true)
  })

  test("the prompt's pet never shows the built-in Mend before MendGirl", async () => {
    const h = start({ pet: MENDGIRL })
    h.app.render()
    noMend(h.frames.slice(0, 1), h.placements.slice(0, 1))
    await untilPlaced(h, "pet")
    await h.app.petReady
    h.app.render()
    noMend(h.frames, h.placements)
  })
})
