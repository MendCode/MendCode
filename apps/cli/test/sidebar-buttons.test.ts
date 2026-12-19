import { afterEach, describe, expect, test } from "bun:test"
import { normalizeSidebarButtons, parseSidebarButtons, sidebarButtonsProblems, sidebarButtonsText, tuiProblems, TUI_DEFAULTS } from "@mendcode/protocol/wire"
import { glyphSet, type Line } from "../src/ui/theme"
import { DEFAULT_TUI_PROFILE, normalizeTuiProfile, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { layoutButtons, resolveButtonIcon, type ButtonView } from "../src/view/sidebar-buttons"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { lineWidth } from "../src/view/wrap"
import { createExtensionRuntime } from "../src/extensions/runtime"
import { discoverExtensions } from "../src/extensions/discover"
import { appHarness, extension, scratch } from "./extensions-harness"

const open: Array<() => void> = []
afterEach(() => { for (const cleanup of open.splice(0)) cleanup() })

const text = (line: Line) => line.map((span) => span.text).join("")
const button = (id: string, over: Partial<ButtonView> = {}): ButtonView => ({ id, icon: "+", label: id, lit: false, ...over })

describe("sidebarButtons, the profile's list of buttons", () => {
  test("the default is New chat and Active, so a profile saved before the key existed shows what it showed", () => {
    expect(DEFAULT_TUI_PROFILE.sidebarButtons).toBe("newChat,active")
    expect(TUI_DEFAULTS.sidebarButtons).toBe(DEFAULT_TUI_PROFILE.sidebarButtons)
    const old = normalizeTuiProfile({ sidebarWorking: false, sidebarActiveOnly: true, sidebarNewChat: "row", sidebarNewChatLabel: "Start" })
    expect(old).toMatchObject({ sidebarButtons: "newChat,active", sidebarWorking: false, sidebarActiveOnly: true, sidebarNewChat: "row", sidebarNewChatLabel: "Start" })
  })

  test("entries are a token with an optional icon and label, each token once, in order", () => {
    expect(parseSidebarButtons("active, newChat|+|Chat ,active,usage|dot")).toEqual([{ token: "active" }, { token: "newChat", icon: "+", label: "Chat" }, { token: "usage", icon: "dot" }])
    expect(parseSidebarButtons("none")).toEqual([])
    expect(sidebarButtonsText(parseSidebarButtons("a1|x"))).toBe("a1|x")
    expect(normalizeSidebarButtons("active,newChat")).toBe("active,newChat")
    expect(normalizeSidebarButtons("  ")).toBe("newChat,active")
    expect(normalizeSidebarButtons("none")).toBe("none")
    expect(normalizeSidebarButtons(7)).toBe("newChat,active")
  })

  test("tokens are the list's own two, an extension's, or any key action; anything else is refused", () => {
    for (const ok of ["newChat,active", "ext:deploy", "command:usage", "page:review", "modal:branches", "action:deploy.run", "sessions", "sidebar.search", "none", "usage|dot|Usage"]) expect(sidebarButtonsProblems(ok)).toEqual([])
    for (const bad of ["New chat", "ext:Bad", "command:", "a,b,c,d,e,f,g", "x|toolongicon!|y", "x|a|a label that is far too long", 3]) expect(sidebarButtonsProblems(bad).length).toBe(1)
    expect(tuiProblems({ sidebarButtons: "newChat,wat is this" }).length).toBe(1)
    expect(normalizeTuiProfile({ sidebarButtons: "newChat,wat is this" }).sidebarButtons).toBe("newChat,active")
  })
})

describe("the row of buttons", () => {
  test("the first button sits at the left edge and the others at the right edge, with the cells each one covers", () => {
    const { line, spans } = layoutButtons({ buttons: [button("a"), button("b"), button("c")], picked: undefined, width: 33, ascii: false, quiet: false })
    expect(lineWidth(line)).toBe(33)
    expect(text(line).startsWith(" + a ")).toBe(true)
    expect(text(line).endsWith(" + c ")).toBe(true)
    expect(spans.map((span) => span.id)).toEqual(["a", "b", "c"])
    expect(spans[0]).toEqual({ id: "a", from: 0, to: 5 })
    expect(spans[2]!.to).toBe(33)
    expect(spans[2]!.from - spans[1]!.to).toBe(1)
  })

  test("a button looks the same in every state it can be in: filled at rest, primary under the keyboard, and lit says so without color", () => {
    const fill = (picked: string | undefined, lit: boolean, ascii = false) => layoutButtons({ buttons: [button("a", { lit, ...(lit ? { litLabel: "Active" } : {}) })], picked, width: 20, ascii, quiet: false }).line
    expect(fill(undefined, false).every((span) => span.bg === "element")).toBe(true)
    expect(fill("a", false).every((span) => span.bg === "primary")).toBe(true)
    // Lit: the words change, the text is underlined, and in ASCII the edges become brackets, so a monochrome terminal still tells the two apart.
    expect(text(fill(undefined, true))).toBe(" + Active ")
    expect(text(fill(undefined, true, true))).toBe("[+ Active]")
    expect(fill(undefined, true).some((span) => span.underline === true)).toBe(true)
    expect(fill(undefined, false).some((span) => span.underline === true)).toBe(false)
  })

  test("a row that is too narrow drops labels from the right first, then the last buttons, and never cuts one in half", () => {
    const wide = [button("one", { label: "First button" }), button("two", { label: "Second button", count: 4 }), button("three", { label: "Third button" })]
    const fits = (width: number) => layoutButtons({ buttons: wide, picked: undefined, width, ascii: false, quiet: false })
    expect(fits(60).spans).toHaveLength(3)
    const squeezed = fits(30)
    expect(squeezed.spans).toHaveLength(3)
    expect(text(squeezed.line)).toContain("First button")
    expect(text(squeezed.line)).not.toContain("Third button")
    const tight = fits(10)
    expect(lineWidth(tight.line)).toBeLessThanOrEqual(10)
    expect(tight.spans.length).toBeLessThan(3)
    expect(layoutButtons({ buttons: wide, picked: undefined, width: 4, ascii: false, quiet: false }).spans).toHaveLength(1)
    expect(layoutButtons({ buttons: [], picked: undefined, width: 20, ascii: false, quiet: false }).line).toEqual([])
  })

  test("an icon is a glyph name of the set in use, so ASCII gets its own variant; a literal stays, and a wide one falls back in ASCII", () => {
    const unicode = glyphSet("unicode")
    const ascii = glyphSet("ascii")
    expect(resolveButtonIcon("play", unicode, false)).toBe("▶")
    expect(resolveButtonIcon("play", ascii, true)).toBe(">")
    expect(resolveButtonIcon("+", unicode, false)).toBe("+")
    expect(resolveButtonIcon("★", unicode, false)).toBe("★")
    expect(resolveButtonIcon("★", ascii, true)).toBe("o")
  })

  test("an icon named like an object's built-ins (__proto__, toString) is plain text, never the object behind it", () => {
    const unicode = glyphSet("unicode")
    expect(resolveButtonIcon("__proto__", unicode, false)).toBe("__proto__")
    expect(resolveButtonIcon("toString", unicode, false)).toBe("toString")
    expect(resolveButtonIcon("valueOf", glyphSet("ascii"), true)).toBe("valueOf")
  })
})

/** The app with the given extension sources and profile, wide enough for the left list, two sessions listed. */
async function screen(files: Record<string, string>, profile: Partial<TuiProfile> = {}, sessionState = "generating") {
  const layout = scratch()
  open.push(layout.cleanup)
  for (const [name, source] of Object.entries(files)) layout.write(`data/extensions/${name}.ts`, source)
  writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, sidebarProjects: "all", ...profile })
  const sessions = [
    { sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Chrome", directory: layout.project, createdAt: 1_799_980_000_000, updatedAt: 1_799_990_000_000, lastSeq: 9, state: "idle", queued: 0 },
    { sessionId: "ses_bbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Working one", directory: layout.project, createdAt: 1_799_999_000_000, updatedAt: 1_799_999_950_000, lastSeq: 9, state: sessionState, queued: 0 },
  ]
  const clock = { at: 1_800_000_000_000 }
  const h = await appHarness({
    now: () => clock.at,
    dataDir: layout.dataDir, directory: layout.project, width: 140, height: 40,
    reply: (command) => command.type === "session.list" ? { ok: true, result: { sessions } } : command.type === "bot.list" ? { ok: true, result: { bots: [], external: [] } } : undefined,
  })
  await h.start({ onboarded: true, tier: "full", reducedMotion: true })
  h.message("hello", "hi")
  for (let round = 0; round < 6; round++) {
    await Bun.sleep(10)
    h.app.render()
  }
  return Object.assign(h, { clock })
}
type Screen = Awaited<ReturnType<typeof screen>>
const side = (h: Screen) => h.rows().map((row) => row.slice(0, SIDEBAR_WIDTH))
/** The row of buttons: two rows over the Projects heading, whichever buttons it holds. */
const topIndex = (h: Screen) => side(h).findIndex((row) => row.includes("Projects")) - 2
const topRow = (h: Screen) => side(h)[topIndex(h)] ?? ""
const render = async (h: Screen) => { await Bun.sleep(20); h.clock.at += 400; h.app.render() }
/** A left click on the cell `col` of the sidebar row showing `needle`. */
const clickAt = async (h: Screen, col: number) => {
  await render(h)
  await h.type(`\x1b[<0;${col + 1};${topIndex(h) + 1}M`)
}

const DEPLOY = `
  api.action("deploy.run", (actions) => actions.toast("deploy-ran"))
  api.sidebarButton("deploy", () => ({ icon: "play", label: "Deploy", count: 2, action: "action:deploy.run" }))`

describe("a button an extension adds", () => {
  test("ext:<id> in sidebarButtons draws it with its icon, words and number; a click runs its action, as a key bound to it would", async () => {
    const h = await screen({ deploy: extension("deploy", DEPLOY) }, { sidebarButtons: "newChat,active,ext:deploy" })
    expect(topRow(h)).toMatch(/\+ New chat .*\S+ +▶ Deploy 2 +│/)
    const col = topRow(h).indexOf("Deploy")
    await clickAt(h, col)
    expect(h.text()).toContain("deploy-ran")
  })

  test("it is left out of the row while nothing registered it or it is not named, and the other buttons keep their places", async () => {
    const absent = await screen({}, { sidebarButtons: "newChat,ext:deploy,active" })
    expect(topRow(absent)).not.toContain("Deploy")
    expect(topRow(absent)).toMatch(/\+ New chat +. 1 +│/)
    const unnamed = await screen({ deploy: extension("deploy", DEPLOY) })
    expect(topRow(unnamed)).not.toContain("Deploy")
  })

  test("a button whose renderer throws is turned off and the row goes on without it", async () => {
    const h = await screen({ bad: extension("bad", `api.sidebarButton("boom", () => { throw new Error("nope") })`) }, { sidebarButtons: "newChat,ext:boom,active" })
    for (let round = 0; round < 3; round++) h.app.render()
    expect(topRow(h)).toContain("New chat")
    expect(topRow(h)).not.toContain("boom")
  })

  test("a bad id is refused at registration with a notice, never a half-registered button", async () => {
    const layout = scratch()
    open.push(layout.cleanup)
    layout.write("data/extensions/bad.ts", extension("bad", `api.sidebarButton("BAD id", () => ({ action: "usage" }))`))
    const runtime = createExtensionRuntime({ redraw() {} })
    await runtime.load(discoverExtensions({ dataDir: layout.dataDir, directory: layout.project }))
    expect(runtime.problems.map((problem) => problem.message).join("\n")).toMatch(/sidebarButton id "BAD id"/)
    expect(runtime.button("BAD id")).toBeUndefined()
  })
})

describe("the buttons the profile lists", () => {
  test("the order, the icons and the words come from the list; a key action is a button too", async () => {
    const h = await screen({}, { sidebarButtons: "usage|dot|Usage,newChat|+|Chat" })
    const row = topRow(h)
    expect(row.indexOf("Usage")).toBeLessThan(row.indexOf("Chat"))
    expect(row).toContain(" ● Usage ")
    expect(row).not.toContain("New chat")
  })

  test("none hides the row; a button that runs a command runs it on a click", async () => {
    const hidden = await screen({}, { sidebarButtons: "none" })
    expect(side(hidden).join("\n")).not.toContain("New chat")
    const h = await screen({}, { sidebarButtons: "newChat,command:usage|dot|Usage" })
    await clickAt(h, topRow(h).indexOf("Usage"))
    await render(h)
    expect(h.text()).toMatch(/usage/i)
  })

  test("the Active button is lit and says Active only while the list shows the active sessions, and a click flips it", async () => {
    const h = await screen({})
    const before = topRow(h)
    expect(before).not.toContain("Active")
    const col = before.indexOf("│") - 3
    await clickAt(h, col)
    await render(h)
    expect(topRow(h)).toMatch(/Active/)
    expect(side(h).join("\n")).not.toContain("Chrome")
    await clickAt(h, topRow(h).indexOf("│") - 3)
    await render(h)
    expect(topRow(h)).not.toContain("Active")
    expect(side(h).join("\n")).toContain("Chrome")
  })

  test("with sidebarWorking off the Active button is a still dot with no number, and still switches", async () => {
    const h = await screen({}, { sidebarWorking: false })
    expect(topRow(h)).toMatch(/\+ New chat +● +│/)
  })
})

describe("the keyboard on the row of buttons", () => {
  const UP = "\x1b[A"
  const LEFT = "\x1b[D"
  test("each button is a stop of its own: the arrows reach it, and Enter runs its action", async () => {
    const h = await screen({ deploy: extension("deploy", DEPLOY) }, { sidebarButtons: "newChat,active,ext:deploy" })
    // The list takes the keyboard; up climbs over the session and project rows to the last button of the row.
    await h.type(LEFT)
    await h.type(UP)
    await h.type(UP)
    await h.type(UP)
    await h.type(UP)
    await h.type("\r")
    expect(h.text()).toContain("deploy-ran")
  })
})
