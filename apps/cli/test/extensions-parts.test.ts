import { afterEach, describe, expect, test } from "bun:test"
import { footerRowsProblems, tuiProblems } from "@mendcode/protocol/wire"
import { createExtensionRuntime } from "../src/extensions/runtime"
import { discoverExtensions } from "../src/extensions/discover"
import { createToasts } from "../src/ui/toasts"
import { toastMs, TOAST_MS } from "../src/view/toast"
import { DEFAULT_TUI_PROFILE, normalizeTuiProfile, normalizeStatParts, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { appHarness, extension, scratch } from "./extensions-harness"
import { NOW, quotaScene } from "./footer-rows-fixture"

const open: Array<() => void> = []
afterEach(() => { for (const cleanup of open.splice(0)) cleanup() })

/** An app with the given extension sources and profile, one finished turn, drawn in a wide terminal. */
async function screen(files: Record<string, string>, profile: Partial<TuiProfile>, size = { width: 160, height: 30 }) {
  const layout = scratch()
  open.push(layout.cleanup)
  for (const [name, source] of Object.entries(files)) layout.write(`data/extensions/${name}.ts`, source)
  writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  const h = await appHarness({ dataDir: layout.dataDir, directory: layout.project, ...size })
  await h.start({ onboarded: true, tier: "full", reducedMotion: true })
  for (const event of quotaScene("fresh")) h.app.onGlobal(event as never)
  h.message("hello", "hi")
  h.app.render()
  return h
}

describe("api.footerSegment and api.stat", () => {
  test("ext:<id> places an extension's footer segment in a row, between the built-in ones", async () => {
    const h = await screen({ clock: extension("clock", `api.footerSegment("mood", (ctx) => [{ text: "mood:" + ctx.state, fg: "success" }])`) }, { footerRows: [["model", "ext:mood", "directory"]] })
    expect(h.text()).toMatch(/mood:idle/)
  })

  test("a plain string is one span, an unknown id and a segment of an extension that is not loaded draw nothing", async () => {
    const h = await screen({ clock: extension("clock", `api.footerSegment("hello", () => "hi there")`) }, { footerRows: [["ext:hello", "ext:missing", "directory"]] })
    expect(h.text()).toMatch(/hi there/)
    expect(h.text()).not.toMatch(/ext:missing/)
  })

  test("the segment is asked only while a row names it", async () => {
    const h = await screen({ clock: extension("clock", `globalThis.__asked = 0; api.footerSegment("x", () => { globalThis.__asked++; return "x" })`) }, { footerRows: [["directory"]] })
    expect((globalThis as unknown as { __asked: number }).__asked).toBe(0)
    expect(h.text()).not.toMatch(/\bx\b.*\n/)
  })

  test("a segment that throws is turned off and reported, the row keeps its other segments", async () => {
    const h = await screen({ bad: extension("bad", `api.footerSegment("boom", () => { throw new Error("nope") })`) }, { footerRows: [["ext:boom", "directory"]] })
    expect(h.text()).toMatch(/project/)
    const temp = scratch()
    open.push(temp.cleanup)
    temp.write("data/extensions/bad.ts", extension("bad", `api.footerSegment("boom", () => { throw new Error("nope") }); api.stat("boom", () => { throw new Error("nope") })`))
    const runtime = createExtensionRuntime({ redraw() {} })
    await runtime.load(discoverExtensions({ dataDir: temp.dataDir, directory: temp.project }))
    expect(runtime.part("footer", "boom", {} as never, 40)).toEqual([])
    expect(runtime.hasPart("footer", "boom")).toBe(false)
    expect(runtime.hasPart("stat", "boom")).toBe(true)
    expect(runtime.problems.map((problem) => problem.message).join("\n")).toMatch(/footerSegment ext:boom disabled: nope/)
    runtime.dispose()
  })

  test("api.stat feeds topbarStats next to the built-in figures", async () => {
    const h = await screen({ mood: extension("mood", `api.stat("mood", (stats) => [{ text: "calls=" + stats.calls, fg: "info" }])`) }, { topbarStats: "ctx,ext:mood" })
    expect(h.text()).toMatch(/calls=\d/)
  })

  test("a later extension takes an id over from an earlier one", async () => {
    const h = await screen({
      a: extension("first", `api.footerSegment("same", () => "from-first")`),
      b: extension("second", `api.footerSegment("same", () => "from-second")`),
    }, { footerRows: [["ext:same"]] })
    expect(h.text()).toMatch(/from-second/)
    expect(h.text()).not.toMatch(/from-first/)
  })

  test("an id that is not lower case letters, digits, - and _ fails the extension at load", async () => {
    const temp = scratch()
    open.push(temp.cleanup)
    temp.write("data/extensions/bad.ts", extension("bad", `api.footerSegment("BAD id", () => "x")`))
    temp.write("data/extensions/bad2.ts", extension("bad2", `api.stat("a:b", () => "x")`))
    const runtime = createExtensionRuntime({ redraw() {} })
    await runtime.load(discoverExtensions({ dataDir: temp.dataDir, directory: temp.project }))
    const messages = runtime.problems.map((problem) => problem.message).join("\n")
    expect(messages).toMatch(/footerSegment id "BAD id"/)
    expect(messages).toMatch(/stat id "a:b"/)
    runtime.dispose()
  })
})

describe("footer.quota", () => {
  test("a view of footer.quota draws the quota segment from the usage readings, and undefined keeps the built-in bars", async () => {
    const view = `api.view("footer.quota", (input) => input.provider === "codex" ? [[{ text: "CX " + input.windows.map((w) => w.window + "=" + w.usedPercent).join(","), fg: "accent" }]] : undefined)`
    const h = await screen({ q: extension("q", view) }, { footerRows: [["quota:codex"], ["quota:claude"]] })
    const text = h.text()
    expect(text).toMatch(/CX 7d=8/)
    expect(text).toMatch(/CLAUDE/)
  })

  test("without a view the footer is the built-in one", async () => {
    const h = await screen({}, { footerRows: [["quota:codex"]] })
    expect(h.text()).toMatch(/CODEX/)
  })
})

describe("profile values", () => {
  test("ext:<name> is a valid footer row entry and top bar stat, nothing else with a colon is", () => {
    expect(footerRowsProblems([["model", "ext:clock-2"]])).toEqual([])
    expect(footerRowsProblems([["ext:Bad"]])).toHaveLength(1)
    expect(footerRowsProblems([["model:x"]])).toHaveLength(1)
    expect(tuiProblems({ topbarStats: "ctx,ext:mood" })).toEqual([])
    expect(tuiProblems({ topbarStats: "ctx,mood" })).toHaveLength(1)
    expect(normalizeStatParts("ctx,ext:mood,nope,ext:mood")).toBe("ctx,ext:mood")
  })
})

describe("toast time and place", () => {
  test("toastSeconds is 0..60, normalised, with 5 by default", () => {
    expect(DEFAULT_TUI_PROFILE).toMatchObject({ toastSeconds: 5, toastPosition: "prompt" })
    expect(tuiProblems({ toastSeconds: 61 })).toHaveLength(1)
    expect(tuiProblems({ toastSeconds: 0 })).toEqual([])
    expect(tuiProblems({ toastPosition: "left" })).toHaveLength(1)
    expect(normalizeTuiProfile({ toastSeconds: 99, toastPosition: "corner" })).toMatchObject({ toastSeconds: 60, toastPosition: "corner" })
    expect(normalizeTuiProfile({ toastSeconds: "x", toastPosition: "x" })).toMatchObject({ toastSeconds: 5, toastPosition: "prompt" })
  })

  test("the time scales info and success, warnings stay 1.6 times as long, errors never time out, 0 keeps all", () => {
    expect(toastMs("info", undefined)).toBe(TOAST_MS.info)
    expect(toastMs("info", 5)).toBe(5000)
    expect(toastMs("warning", 5)).toBe(8000)
    expect(toastMs("success", 10)).toBe(10_000)
    expect(toastMs("info", 0)).toBeUndefined()
    const timers: number[] = []
    const toasts = createToasts(() => {}, { set: (_fn, ms) => (timers.push(ms), 1), clear: () => {} }, () => 2)
    toasts.show({ variant: "info", message: "a" })
    toasts.show({ variant: "error", message: "b" })
    toasts.show({ variant: "info", message: "c" }, 123)
    expect(timers).toEqual([2000, 123])
  })

  test("toastPosition corner floats the chat's notice in the top right instead of the row above the prompt", async () => {
    const show = async (toastPosition: "prompt" | "corner") => {
      const h = await screen({}, { toastPosition })
      await h.type("/footer icons glyph")
      await h.key("\r")
      return h.rows()
    }
    const above = await show("prompt")
    const corner = await show("corner")
    const at = (rows: string[]) => rows.findIndex((row) => row.includes("footer icons: glyph"))
    expect(at(above)).toBeGreaterThan(5)
    expect(at(corner)).toBeLessThan(3)
    expect(NOW).toBeGreaterThan(0)
  })
})

describe("the pet view slot", () => {
  const view = `api.view("pet", (input) => input.phase === "idle" ? [[{ text: "(o_o) " + input.kind + " " + input.phase, fg: "accent" }], [{ text: "/|\\\\" }]] : undefined)`

  test("a pet view draws the pet in the corner from the phase, and returning nothing keeps Mend", async () => {
    const h = await screen({ pet: extension("pet", view) }, {})
    expect(h.text()).toMatch(/\(o_o\) \w+ idle/)
    h.working()
    expect(h.text()).not.toMatch(/\(o_o\)/)
  })

  test("without a pet view nothing of it is drawn", async () => {
    const h = await screen({}, {})
    expect(h.text()).not.toMatch(/\(o_o\)/)
  })
})

describe("actionable notices from a terminal extension", () => {
  const ran = () => (globalThis as unknown as { __ran?: number }).__ran ?? 0
  const source = `globalThis.__ran = 0; api.command("decide", "ask", (args, a) => a.toast("PR 12 needs a decision", { level: "warning", action: { label: "Open", run: () => { globalThis.__ran++ } } }))`

  test("a run action waits for the user: Enter on the notice runs it once, the toast goes", async () => {
    const h = await screen({ pilot: extension("pilot", source) }, {})
    await h.type("/decide")
    await h.key("\r")
    h.app.render()
    expect(h.text()).toContain("PR 12 needs a decision")
    expect(h.text()).toContain("enter Open")
    expect(ran()).toBe(0)
    await h.key("\r")
    expect(ran()).toBe(1)
    h.app.render()
    expect(h.text()).not.toContain("enter Open")
  })

  test("F4 shows the detail with the button and Enter there runs the action and returns to the chat", async () => {
    const h = await screen({ pilot: extension("pilot", source) }, {})
    await h.type("/decide")
    await h.key("\r")
    await h.key("\x1bOS")
    h.app.render()
    expect(h.text()).toContain("enter  Open")
    expect(ran()).toBe(0)
    await h.key("\r")
    expect(ran()).toBe(1)
    h.app.render()
    expect(h.text()).not.toContain("enter  Open")
  })

  test("Enter in the F4 detail runs the notice it shows, even after a newer actionable notice arrived", async () => {
    const both = `globalThis.__ranA = 0; globalThis.__ranB = 0; api.command("pair", "two", (args, a) => { a.toast("first notice", { action: { label: "Open", run: () => { globalThis.__ranA++ } } }); setTimeout(() => a.toast("second notice", { action: { label: "Open", run: () => { globalThis.__ranB++ } } }), 20) })`
    const h = await screen({ pilot: extension("pilot", both) }, {})
    await h.type("/pair")
    await h.key("\r")
    await h.key("\x1bOS")
    await Bun.sleep(60)
    await h.key("\r")
    const counts = globalThis as unknown as { __ranA?: number; __ranB?: number }
    expect(counts.__ranA).toBe(1)
    expect(counts.__ranB).toBe(0)
  })

  test("F6 runs the last actionable notice after its toast went away", async () => {
    const h = await screen({ pilot: extension("pilot", source) }, {})
    await h.type("/decide")
    await h.key("\r")
    await h.key("\x1b")
    await h.key("\x1b[17~")
    expect(ran()).toBe(1)
  })

  test("a notice without an action, or an action without a label, is a plain notice", async () => {
    delete (globalThis as unknown as { __ran?: number }).__ran
    const h = await screen({ pilot: extension("pilot", `api.command("plain", "x", (args, a) => a.toast("just a note", { action: { label: "", run: () => { globalThis.__ran = 99 } } }))`) }, {})
    await h.type("/plain")
    await h.key("\r")
    h.app.render()
    expect(h.text()).toContain("just a note")
    expect(h.text()).not.toContain("enter ")
    await h.key("\x1b[17~")
    expect((globalThis as unknown as { __ran?: number }).__ran).toBeUndefined()
  })
})
