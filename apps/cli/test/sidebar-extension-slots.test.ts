import { afterEach, describe, expect, test } from "bun:test"
import { tuiProblems } from "@mendcode/protocol/wire"
import { createExtensionRuntime } from "../src/extensions/runtime"
import { DEFAULT_TUI_PROFILE, normalizeTuiProfile, sidebarSectionsWith, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { appHarness, extension, scratch } from "./extensions-harness"

const open: Array<() => void> = []
afterEach(() => { for (const cleanup of open.splice(0)) cleanup() })

const reply = (result: unknown) => ({ ok: true, result })

/** The app with the given extension sources and profile, wide enough for the left list, two sessions listed. */
async function screen(files: Record<string, string>, profile: Partial<TuiProfile> = {}) {
  const layout = scratch()
  open.push(layout.cleanup)
  for (const [name, source] of Object.entries(files)) layout.write(`data/extensions/${name}.ts`, source)
  writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  const sessions = [
    { sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Chrome", directory: layout.project, createdAt: 1_799_999_000_000, updatedAt: 1_799_999_900_000, lastSeq: 9, state: "idle", queued: 0 },
    { sessionId: "ses_bbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Working one", directory: layout.project, createdAt: 1_799_999_000_000, updatedAt: 1_799_999_950_000, lastSeq: 9, state: "generating", queued: 0 },
  ]
  const h = await appHarness({
    dataDir: layout.dataDir, directory: layout.project, width: 140, height: 40,
    reply: (command) => command.type === "session.list" ? reply({ sessions }) : command.type === "bot.list" ? reply({ bots: [], external: [] }) : undefined,
  })
  await h.start({ onboarded: true, tier: "full", reducedMotion: true })
  h.message("hello", "hi")
  for (let round = 0; round < 6; round++) {
    await Bun.sleep(10)
    h.app.render()
  }
  return h
}
const side = (h: Awaited<ReturnType<typeof screen>>) => h.rows().map((row) => row.slice(0, SIDEBAR_WIDTH))

describe("sidebarSections names a section an extension draws", () => {
  test("sidebar:<id> is accepted in the list, anything else unknown is not, and the profile keeps it", () => {
    expect(tuiProblems({ sidebarSections: "projects,sidebar:notes,bots" })).toEqual([])
    expect(tuiProblems({ sidebarSections: "projects,sidebar:" }).length).toBe(1)
    expect(tuiProblems({ sidebarSections: "projects,notes" }).length).toBe(1)
    expect(normalizeTuiProfile({ sidebarSections: "sidebar:notes,projects,sidebar:notes" }).sidebarSections).toBe("sidebar:notes,projects")
    expect(normalizeTuiProfile({ sidebarSections: "sidebar:a b" }).sidebarSections).toBe("")
  })

  test("sections are placed by the list, appended after the layout's own when the list is empty, and bots stay out while they are off", () => {
    const base = { sidebarLayout: "projects-first" as const, sidebarSections: "" }
    expect(sidebarSectionsWith(base, { botsOn: false, extension: ["sidebar:a"] })).toEqual(["projects", "sidebar:a"])
    expect(sidebarSectionsWith(base, { botsOn: true, extension: ["sidebar:a"] })).toEqual(["projects", "bots", "sessions", "sidebar:a"])
    expect(sidebarSectionsWith({ ...base, sidebarSections: "sidebar:a,projects" }, { botsOn: true, extension: ["sidebar:b"] })).toEqual(["sidebar:a", "projects"])
    expect(sidebarSectionsWith({ ...base, sidebarSections: "sidebar:a,bots,projects" }, { botsOn: false, extension: [] })).toEqual(["sidebar:a", "projects"])
    expect(sidebarSectionsWith({ ...base, sidebarSections: "sessions" }, { botsOn: false, extension: [] })).toEqual(["projects"])
    expect(sidebarSectionsWith({ ...base, sidebarLayout: "scratch" }, { botsOn: true, extension: ["sidebar:a"] })).toEqual([])
  })
})

describe("a section an extension adds to the left list", () => {
  test("a view of sidebar:<id> draws under the projects with no setting, and what the view is given names the open chat", async () => {
    const h = await screen({ notes: extension("notes", `api.view("sidebar:notes", (input) => [[{ text: "NOTES " + input.sessions.length, fg: "primary" }], [{ text: "dir " + input.directory.length, fg: "muted" }]])`) })
    const rows = side(h)
    const at = rows.findIndex((row) => row.includes("NOTES 2"))
    expect(at).toBeGreaterThan(rows.findIndex((row) => row.includes("Projects")))
    expect(rows[at + 1]).toContain("dir ")
  })

  test("sidebarSections places it first and orders it among the built-in ones", async () => {
    const h = await screen({ notes: extension("notes", `api.view("sidebar:notes", () => [[{ text: "NOTES-HERE" }]])`) }, { sidebarSections: "sidebar:notes,projects" })
    const rows = side(h)
    expect(rows.findIndex((row) => row.includes("NOTES-HERE"))).toBeLessThan(rows.findIndex((row) => row.includes("Projects")))
  })

  test("an older api.slot('sidebar:<id>') draws on the left only when sidebarSections names it, and keeps drawing in the right panel", async () => {
    const files = { notes: extension("notes", `api.slot("sidebar:legacy", () => [[{ text: "LEGACY-ROW" }]])`) }
    expect(side(await screen(files)).join("\n")).not.toContain("LEGACY-ROW")
    expect(side(await screen(files, { sidebarSections: "projects,sidebar:legacy" })).join("\n")).toContain("LEGACY-ROW")
  })

  test("a view that throws three times is dropped and the list is the classic one again", async () => {
    const h = await screen({ notes: extension("notes", `api.view("sidebar:bad", () => { throw new Error("boom") })`) })
    for (let round = 0; round < 4; round++) h.app.render()
    const text = side(h).join("\n")
    expect(text).toContain("Chrome")
    expect(text).not.toContain("boom")
  })

  test("nothing registered and no setting: the list is the one it was, and the runtime reports no section", async () => {
    const h = await screen({})
    expect(side(h).join("\n")).not.toContain("NOTES")
    const runtime = createExtensionRuntime({ redraw() {} })
    expect(runtime.sidebarSectionIds()).toEqual([])
    expect(runtime.hasSidebarSection("sidebar:x")).toBe(false)
  })
})

describe("the New chat row", () => {
  test("sidebarNewChatLabel changes its words, in the button and in the plain row, and empty keeps New chat", async () => {
    const button = await screen({}, { sidebarProjects: "all", sidebarNewChatLabel: "Start" })
    expect(side(button).join("\n")).toContain(" + Start ")
    const row = await screen({}, { sidebarProjects: "all", sidebarNewChat: "row", sidebarNewChatLabel: "Start" })
    expect(side(row).join("\n")).toContain("+ Start…")
    const kept = await screen({}, { sidebarProjects: "all" })
    expect(side(kept).join("\n")).toContain(" + New chat ")
    expect(normalizeTuiProfile({ sidebarNewChatLabel: "  x  " }).sidebarNewChatLabel).toBe("x")
    expect(tuiProblems({ sidebarNewChatLabel: "y".repeat(25) }).length).toBe(1)
  })

  test("a view of sidebar.top draws the top row, its chip span is the working chip, and undefined keeps the button", async () => {
    const h = await screen({ top: extension("top", `api.view("sidebar.top", (input) => [[{ text: ">> " + input.label, fg: "accent" }, { text: " w" + input.working, fg: "primary", action: "working" }]])`) }, { sidebarProjects: "all" })
    const rows = side(h)
    expect(rows.some((row) => row.includes(">> New chat w1"))).toBe(true)
    expect(rows.join("\n")).not.toContain(" + New chat ")
    const kept = await screen({ top: extension("top", `api.view("sidebar.top", () => undefined)`) }, { sidebarProjects: "all" })
    expect(side(kept).join("\n")).toContain(" + New chat ")
  })
})
