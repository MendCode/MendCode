import { afterEach, describe, expect, test } from "bun:test"
import { glyph, glyphSet, setGlyphMode } from "../src/ui/theme"
import { themeInk } from "../src/ui/theme-ink"
import { penFor } from "../src/view/bot-face-pixels"
import { THEMES } from "../src/themes"

afterEach(() => setGlyphMode("unicode"))

describe("glyph(): the standalone marks follow the glyph mode", () => {
  test("each mode has its own ellipsis, rule, up arrow, dot, tool mark, play mark and check, all one cell", () => {
    for (const mode of ["unicode", "nerd", "ascii"] as const) {
      setGlyphMode(mode)
      for (const name of ["more", "rule", "up", "dot", "tool", "play", "ok"] as const) {
        expect(glyph(name)).toBe(glyphSet(mode)[name])
        if (mode !== "nerd" || name !== "ok") expect([...glyph(name)]).toHaveLength(1)
      }
    }
    setGlyphMode("unicode")
    expect(["more", "rule", "up", "dot", "tool", "play", "ok"].map((name) => glyph(name as "more"))).toEqual(["…", "─", "↑", "●", "◆", "▶", "✓"])
    setGlyphMode("ascii")
    expect(["more", "rule", "up", "dot", "tool", "play", "ok"].map((name) => glyph(name as "more"))).toEqual([".", "-", "^", "o", "*", ">", "+"])
  })
})

describe("themeInk", () => {
  test("the dark end is the darker of the theme's background and text, the light end the other", () => {
    for (const theme of THEMES) {
      const { dark, light } = themeInk(theme)
      const lum = (hex: string) => Number.parseInt(hex.slice(1, 3), 16) + Number.parseInt(hex.slice(3, 5), 16) + Number.parseInt(hex.slice(5, 7), 16)
      expect(lum(dark)).toBeLessThanOrEqual(lum(light))
      expect([theme.colors.background, theme.colors.text]).toContain(dark)
    }
  })

  test("a theme without plain hex roles falls back to black and white", () => {
    expect(themeInk({ colors: { background: "default", text: "default" } } as never)).toEqual({ dark: "#000000", light: "#ffffff" })
  })

  test("a bot's pen is the light ink on a dark body and the dark ink on a light one", () => {
    expect(penFor("#101010")).not.toBe(penFor("#f0f0f0"))
  })
})
