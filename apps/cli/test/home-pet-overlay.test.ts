import { afterEach, describe, expect, test } from "bun:test"
import { coverOf, uncovered } from "../src/ui/app/image-cover"
import type { ImagePlacement } from "../src/ui/image-layer"
import { mascotScene, petStore } from "./mascot-scene"
import { smoothSample } from "./mascot-sample"
import { cleanTemps } from "./session-ui-harness"

afterEach(cleanTemps)

const picture = (row: number, col: number, cols: number, rows: number): ImagePlacement => ({ slot: "home-pet", key: "k", image: { width: 1, height: 1, rgba: new Uint8Array(4) }, row, col, cols, rows })

describe("pictures under cards", () => {
  test("a picture a card does not touch stays; one it overlaps, even by a single cell, goes", () => {
    const card = coverOf({ rows: ["abcd", "abcd"], top: 10, left: 20, measure: (row) => row.length })
    expect(card).toEqual({ top: 10, left: 20, height: 2, width: 4 })
    const apart = picture(2, 5, 10, 5)
    const above = picture(5, 20, 4, 5)
    const left = picture(10, 10, 10, 2)
    const touching = picture(5, 20, 4, 6)
    expect(uncovered([apart, above, left, touching], [card])).toEqual([apart, above, left])
    expect(uncovered([touching], [])).toEqual([touching])
  })
})

describe("the home pet while a picker is open", () => {
  test("the model picker leaves the pet drawn where it does not cover it, and it is there after closing", async () => {
    const store = petStore()
    const pet = await store.importImage(smoothSample(), { name: "Smooth" })
    const scene = await mascotScene({ store, ref: pet.ref, width: 300, height: 75, graphics: { env: { TERM_PROGRAM: "ghostty" }, cell: { width: 10, height: 20 } } })
    const { h } = scene
    expect(scene.placement()).toBeDefined()
    await h.type("\x18m")
    h.app.render()
    expect(h.text().join("\n")).toContain("this session")
    expect(h.placements.at(-1)!.filter((placement) => placement.slot === "home-pet")).toHaveLength(1)
    await h.type("\x1b")
    h.app.render()
    expect(scene.placement()).toBeDefined()
    await h.type("\x03")
  })
})
