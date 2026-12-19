import { afterAll, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply, SessionSummary } from "@mendcode/protocol"
import { glyphSet, type Line } from "../src/ui/theme"
import { renderMultiSidebar, type MultiInput, type MultiSession } from "../src/view/sidebar-multi"
import { QUIET_FOLDED_PROJECTS, truncateName, truncateWords } from "../src/view/sidebar-quiet"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { DEFAULT_TUI_PROFILE, normalizeTuiProfile } from "../src/view/tui-profile"
import { textWidth } from "../src/view/wrap"
import { appHarness, cleanTemps, conversation, ids, NOW, plain } from "./session-ui-harness"

afterAll(cleanTemps)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe("quiet truncation keeps the meaningful part", () => {
  test("a title is cut after its last whole word when one ends near the cut", () => {
    expect(truncateWords("Rediseñar Orbit Studio con el panel", 20)).toBe("Rediseñar Orbit…")
    expect(truncateWords("Short title", 20)).toBe("Short title")
    expect(textWidth(truncateWords("Configurar WiFi del equipo de planta", 22))).toBeLessThanOrEqual(22)
  })

  test("a word boundary far from the cut wastes no room: the cut stays at the cell", () => {
    expect(truncateWords("Optimización almacenamiento", 20)).toBe("Optimización almace…")
    expect(truncateWords("Supercalifragilistic", 8)).toBe("Superca…")
  })

  test("a whole last word is kept and trailing separators go", () => {
    expect(truncateWords("Planta: estado Max, equipo y respaldo", 20)).toBe("Planta: estado Max…")
    expect(truncateWords("alpha beta gamma", 11)).toBe("alpha beta…")
  })

  test("a project name keeps both ends so names with one prefix stay apart", () => {
    expect(truncateName("telemetry-industrial-standard", 22)).toBe("telemetry-ind…standard")
    expect(textWidth(truncateName("telemetry-industrial-standard", 22))).toBe(22)
    expect(truncateName("telemetry-station", 22)).toBe("telemetry-station")
    expect(truncateName("averyveryverylongnamewithoutparts", 12)).toBe("averyveryve…")
    // A head that would fill the room exactly gives one character to the ellipsis.
    expect(truncateName("abcdefgh-tail", 12)).toBe("abcdefg…tail")
    // A tail longer than half the room is not kept: the end is cut instead.
    expect(truncateName("app-averyverylongtailpart", 12)).toBe("app-averyve…")
  })
})

const s = (directory: string, title: string, ago: number, extra: Partial<MultiSession> = {}): MultiSession => ({ sessionId: `ses_${directory.split("/").pop()}_${title.replace(/\W+/g, "_")}`, title, state: "idle", queued: 0, updatedAt: NOW - ago, createdAt: NOW - ago, directory, ...extra })
const sessions: MultiSession[] = [
  s("/work/app", "Open chat with a long title that runs past the row", 10 * MINUTE),
  s("/work/app", "Working now", 20 * MINUTE, { state: "generating", since: NOW - 30_000 }),
  s("/work/app", "Third one", 2 * HOUR),
  s("/work/app", "Fourth one", 3 * HOUR),
  s("/work/remote", "Remote chat today", 5 * HOUR, { hub: "edge-server-01" }),
  s("/work/remote", "Remote chat older", 2 * DAY, { hub: "edge-server-01" }),
  s("/work/mixed", "Local today", 4 * HOUR),
  s("/work/mixed", "Hub today", 6 * HOUR, { hub: "edge-server-01" }),
  ...Array.from({ length: 10 }, (_, n) => s(`/work/old-${n}`, `Old chat ${n}`, (3 + n) * DAY)),
]
const current = sessions[0]!.sessionId
const base: MultiInput = { sessions, current, directory: "/work/app", focused: false, height: 60, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), glyphs: glyphSet("unicode"), previewCount: 3, projects: { isProject: () => true, count: 0 }, style: "quiet" }
const draw = (over: Partial<MultiInput> = {}) => renderMultiSidebar({ ...base, ...over })
const text = (over: Partial<MultiInput> = {}) => draw(over).rows.map(plain)
const rowOf = (rows: readonly string[], needle: string) => rows.find((row) => row.includes(needle)) ?? ""
const right = (row: string) => row.replace(/[ │]+$/, "").length

describe("the quiet look of the left list", () => {
  test("project names are bold; ages and counts end in one column; no row carries a `+` until the keyboard is on it", () => {
    const { rows } = draw()
    const header = rows.find((line) => plain(line).includes("▾ app"))!
    expect(header.find((span) => span.text === "app")?.bold).toBe(true)
    const shown = rows.map(plain)
    expect(rowOf(shown, "▾ app")).toMatch(/\d \+ │$/)
    expect(right(rowOf(shown, "▾ app"))).toBe(right(rowOf(shown, "Third one")))
    expect(right(rowOf(shown, "▾ remote"))).toBe(right(rowOf(shown, "Remote chat today")))
    const picked = text({ focused: true, selected: "group:/work/app" })
    expect(rowOf(picked, "▾ app")).toMatch(/\d \+ │$/)
    // A project's `+` is always there for the pointer: a chat can start in any folder without moving the keyboard to it first.
    expect(draw().hits.filter((hit) => hit.plus).map((hit) => hit.id)).toContain("group:/work/app")
    expect(draw().hits.filter((hit) => hit.plus).every((hit) => hit.id.startsWith("group:"))).toBe(true)
  })

  test("no project header carries the remote mark; every remote chat's row does, and no row spells the hub's name", () => {
    const rows = text()
    expect(rowOf(rows, "▾ remote")).toMatch(/ 2 \+ │$/)
    expect(rowOf(rows, "▾ remote")).not.toContain("@")
    expect(rowOf(rows, "▾ mixed")).not.toContain("@")
    expect(rows.join("\n")).not.toContain("edge-server")
    expect(rowOf(rows, "Remote chat today")).toMatch(/@ +5h/)
    expect(rowOf(rows, "Hub today")).toMatch(/@ +6h/)
    expect(rowOf(rows, "Local today")).not.toContain("@")
  })

  test("an idle row has no mark; a working one keeps its spinner; titles break at a word", () => {
    const rows = text({ spinner: "⠋" })
    // Margin, marker, indent and the empty mark cells: the title starts where a working row's title does.
    expect(rowOf(rows, "Third one")).toMatch(/^ {7}Third one/)
    expect(rowOf(rows, "Working now")).toMatch(/^ {5}⠋ Working now/)
    expect(rowOf(rows, "Open chat with")).toContain("Open chat with a long…")
  })

  test("the open session's row is filled while the keyboard is elsewhere; with the keyboard in the list only its row is filled", () => {
    // The New chat button is filled in every look; the rows under it are what this is about.
    const filled = (rows: Line[]) => rows.slice(1).flatMap((line) => line.some((span) => span.bg === "element") ? [plain(line)] : [])
    expect(filled(draw().rows)).toEqual([rowOf(text(), "Open chat with")])
    const focused = draw({ focused: true, selected: "group:/work/remote" })
    expect(filled(focused.rows)).toEqual([rowOf(focused.rows.map(plain), "▾ remote")])
  })

  test("projects not used in the last day start folded, past a few of them the rest wait behind one row, and an open by hand wins", () => {
    const rows = text()
    for (const name of ["app", "remote", "mixed"]) expect(rowOf(rows, ` ${name} `)).toContain("▾")
    expect(rowOf(rows, "old-0")).toContain("▸")
    expect(rows.join("\n")).not.toContain("Old chat 0")
    expect(rows.filter((row) => row.includes("▸ old-")).length).toBe(QUIET_FOLDED_PROJECTS)
    expect(rowOf(rows, "more projects")).toContain(`${10 - QUIET_FOLDED_PROJECTS} more projects`)
    expect(rowOf(rows, "more projects")).not.toContain("+")
    const opened = text({ open: new Map([["/work/old-0", true]]) })
    expect(rowOf(opened, "old-0")).toContain("▾")
    expect(opened.join("\n")).toContain("Old chat 0")
  })

  test("no blank row between project groups: the only blank rows are before a section label and after the list", () => {
    const rows = text().map((row) => row.replace(/[ │]+$/, ""))
    const last = rows.findLastIndex((row) => row !== "")
    const blanks = rows.slice(0, last).flatMap((row, at) => row === "" ? [rows[at + 1]] : [])
    expect(blanks).toEqual(["   Projects                       13"])
    const at = rows.findIndex((row) => row.includes("▾ remote"))
    expect(rows[at - 1]).not.toBe("")
    const first = rows.findIndex((row) => row.includes("▸ old-0"))
    expect(rows[first + 1]).toContain("▸ old-1")
  })

  test("every row fits the sidebar's width", () => {
    for (const row of text()) expect(textWidth(row)).toBe(SIDEBAR_WIDTH)
  })

  test("without a style the list draws the classic look: a `+` on every project and every group open", () => {
    const rows = text({ style: undefined })
    expect(rowOf(rows, "▾ app")).toMatch(/\d \+ │$/)
    expect(rowOf(rows, "old-0")).toContain("▾")
    expect(rows.join("\n")).toContain("@edge-serv")
  })
})

describe("the sidebarStyle setting", () => {
  test("quiet is the default; classic is kept; anything else reads as the default", () => {
    expect(DEFAULT_TUI_PROFILE.sidebarStyle).toBe("quiet")
    expect(normalizeTuiProfile({ sidebarStyle: "classic" }).sidebarStyle).toBe("classic")
    expect(normalizeTuiProfile({ sidebarStyle: "loud" }).sidebarStyle).toBe("quiet")
    expect(normalizeTuiProfile({}).sidebarStyle).toBe("quiet")
  })

  const app = (style?: "quiet" | "classic") => {
    const sessionId = ids("session")
    const list: SessionSummary[] = [
      { sessionId, title: "Open chat", directory: "/work/app", createdAt: NOW - MINUTE, updatedAt: NOW - MINUTE, lastSeq: 9, state: "idle", queued: 0 } as SessionSummary,
      { sessionId: ids("session"), title: "Old chat", directory: "/work/old", createdAt: NOW - 5 * DAY, updatedAt: NOW - 5 * DAY, lastSeq: 9, state: "idle", queued: 0 } as SessionSummary,
    ]
    const h = appHarness({ width: 120, height: 30, mode: "balanced", sessionId, directory: "/work/app", now: () => NOW, profile: { sidebarProjects: "all", ...(style ? { sidebarStyle: style } : {}) }, inspectProject: async () => ({ git: true }), reply: (command: CommandInput) => command.type === "session.list" ? ({ ok: true, result: { sessions: list } } as CommandReply) : undefined })
    conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Hello", "Hi.")
    return h
  }
  const until = async (h: ReturnType<typeof app>, needle: string) => {
    for (let turn = 0; turn < 100; turn++) {
      h.app.render()
      const side = h.text().map((row) => row.slice(0, SIDEBAR_WIDTH)).join("\n")
      if (side.includes(needle)) return side
      await Bun.sleep(5)
    }
    throw new Error(`never drew ${needle}`)
  }

  test("the terminal draws the quiet look by default and the classic one when the profile says so", async () => {
    const quiet = await until(app(), "old")
    expect(quiet).toContain("▸ old")
    expect(quiet).toMatch(/▸ old +\d \+ │/)
    const classic = await until(app("classic"), "old")
    expect(classic).toContain("▾ old")
    expect(classic).toMatch(/\d \+ │/)
  })
})
