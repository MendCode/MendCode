import { afterEach, describe, expect, test } from "bun:test"
import { glyph, glyphSet, marksFor, setGlyphMode } from "../src/ui/theme"
import { botStateMark } from "../src/view/bot-state-mark"
import { todoMark } from "../src/view/dock"
import { renderMultiSidebar } from "../src/view/sidebar-multi"
import { textWidth } from "../src/view/wrap"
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

describe("the marks views route through the set", () => {
  const NAMES = ["pick", "fold", "unfold", "child", "dash", "bullet", "idleDot", "pending", "cross", "box", "tick", "checked", "warn", "botWorking", "botIdle", "botWaiting", "botProblem", "hub"] as const

  test("a chat on another machine is marked with a cloud in Nerd Font glyphs and @ otherwise", () => {
    const draw = (ascii: boolean) => renderMultiSidebar({ sessions: [{ sessionId: "s1", title: "Chat", state: "idle", queued: 0, updatedAt: 1, directory: "/work/app", hub: "vps" }] as never, current: "s1", directory: "/work/app", focused: true, selected: "s1", height: 12, now: 2, sections: ["projects"], scope: "all", icons: false, open: new Map(), ascii, style: "quiet" } as never).rows.map((row) => row.map((span) => span.text).join("")).join("\n")
    setGlyphMode("nerd")
    expect(draw(false)).toContain(" ")
    expect(draw(false)).not.toContain("@ ")
    // The cloud draws wider than its one counted cell, so two spaces follow it.
    expect(draw(false)).toContain("  ")
    expect(draw(true)).toContain("@ ")
    setGlyphMode("unicode")
    expect(draw(false)).toContain("@ ")
    expect(draw(false)).not.toContain("")
  })

  test("every set names every mark, each one cell wide, and the ASCII ones are printable ASCII", () => {
    for (const mode of ["unicode", "nerd", "ascii"] as const) for (const name of NAMES) {
      const mark = glyphSet(mode)[name]
      expect(mark, `${mode} ${name}`).toBeDefined()
      expect(textWidth(mark), `${mode} ${name}`).toBe(1)
      if (mode === "ascii") expect(mark, name).toMatch(/^[\x20-\x7e]$/)
    }
  })

  test("marksFor gives ASCII's own set for an ascii flag and the running set otherwise", () => {
    setGlyphMode("nerd")
    expect(marksFor(true).pick).toBe(">")
    expect(marksFor(false).ok).toBe(glyphSet("nerd").ok)
    expect(marksFor(undefined).fold).toBe("▸")
  })

  test("a bot's state mark and a todo's mark come from the set, so a mode changes them", () => {
    setGlyphMode("unicode")
    expect(["working", "idle", "waiting", "problem"].map((state) => botStateMark(state as "idle", marksFor(false)))).toEqual(["●", "◌", "…", "!"])
    expect(["working", "idle", "waiting", "problem"].map((state) => botStateMark(state as "idle", marksFor(true)))).toEqual(["*", "o", "~", "!"])
    expect((["done", "in_progress", "cancelled", "pending"] as const).map((status) => todoMark(status).glyph)).toEqual(["✓", "▸", "×", "□"])
    setGlyphMode("ascii")
    expect((["done", "in_progress", "cancelled", "pending"] as const).map((status) => todoMark(status).glyph)).toEqual(["+", ">", "x", "#"])
    setGlyphMode("nerd")
    expect(todoMark("done").glyph).toBe(glyphSet("nerd").ok)
  })

  test("the full sidebar draws its fold, pick and bot marks in the set it was handed", () => {
    const draw = (ascii: boolean) => renderMultiSidebar({ sessions: [{ sessionId: "s1", title: "Chat", state: "idle", queued: 0, updatedAt: 1, directory: "/work/app" }] as never, current: "s1", directory: "/work/app", focused: true, selected: "s1", height: 12, now: 2, sections: ["projects"], scope: "all", icons: false, open: new Map(), ascii }).rows.map((row) => row.map((span) => span.text).join("")).join("\n")
    expect(draw(true)).toMatch(/^.*v /m)
    expect(draw(true)).not.toMatch(/[▾▸›]/)
    expect(draw(false)).toMatch(/▾ /)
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
