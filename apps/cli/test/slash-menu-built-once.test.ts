import { afterAll, expect, mock, test } from "bun:test"
import * as menu from "../src/view/slash-menu"

// Counts the menu builds; the build itself is the real one.
let builds = 0
const real = menu.slashMenuModel
mock.module("../src/view/slash-menu", () => ({ ...menu, slashMenuModel: (...args: Parameters<typeof real>) => { builds++; return real(...args) } }))
const { appHarness, cleanTemps } = await import("./session-ui-harness")

afterAll(cleanTemps)

test("the slash menu of a typed command word is built once, not on every frame and key that reads it", async () => {
  const h = appHarness({ width: 120, height: 40 })
  await h.app.start()
  await h.type("/rest")
  const shown = h.text().join("\n")
  expect(shown).toContain("/restart")
  builds = 0
  // Frames, and the keys' own reads of the menu at the screen's size, reuse it.
  h.app.render()
  h.app.render()
  expect(builds).toBe(0)
  expect(h.text().join("\n")).toBe(shown)
  // Anything it is built from changes it: a new character is a new menu.
  await h.type("x")
  expect(builds).toBeGreaterThan(0)
  expect(h.text().join("\n")).toContain("/restx")
})
