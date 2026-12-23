import { describe, expect, test } from "bun:test"
import { renderMultiSidebar, type MultiInput, type MultiSession } from "../src/view/sidebar-multi"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { chatFolder } from "../src/view/session-label"
import { glyphSet, setGlyphMode } from "../src/ui/theme"

const NOW = 1_800_000_000_000
const chat = (id: string, extra: Partial<MultiSession> = {}): MultiSession => ({ sessionId: id, title: `chat ${id}`, directory: "/work/app", updatedAt: NOW - 60_000, state: "idle", queued: 0, lastSeq: 3, ...extra })
const input = (sessions: MultiSession[]): MultiInput => ({ sessions, current: "a", directory: "/work/app", focused: false, height: 40, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), projects: { isProject: () => true, count: 10 } })
const lines = (sessions: MultiSession[]) => renderMultiSidebar(input(sessions)).rows.map((row) => row.map((span) => span.text).join("").slice(0, SIDEBAR_WIDTH))

describe("a chat the hub runs is marked in the sidebar, its project is not", () => {
  test("a project with local and remote chats has no mark on its header; only its remote chat's row carries the hub's name", () => {
    const mixed = lines([chat("a"), chat("b", { hub: "work-hub" })])
    expect(mixed.find((line) => line.includes("chat b"))).toContain("@work")
    expect(mixed.find((line) => line.includes("chat a"))).not.toContain("@")
    expect(mixed.find((line) => /[▾▸] app/.test(line))).not.toContain("@")
    expect(lines([chat("a")]).join("\n")).not.toContain("@")
  })

  test("a project whose chats all run on the hub has no mark on its header; each chat row has it", () => {
    const remote = lines([chat("a", { hub: "work-hub" }), chat("b", { hub: "work-hub" })])
    expect(remote.find((line) => /[▾▸] app/.test(line))).not.toContain("@")
    expect(remote.find((line) => line.includes("chat a"))).toContain("@work")
    expect(remote.find((line) => line.includes("chat b"))).toContain("@work")
  })
})

describe("a chat the hub runs that waits for you", () => {
  test("its row has the mark of what it waits for in every glyph set, with the title in the same column as the others", () => {
    try {
      for (const mode of ["unicode", "nerd"] as const) for (const [pendingKind, name] of [["approval", "ask"], ["question", "goal"], ["plan", "done"]] as const) {
        setGlyphMode(mode)
        const rows = lines([chat("a"), chat("b", { hub: "work-hub", state: "waiting_approval", pendingKind })])
        const row = rows.find((line) => line.includes("chat b"))!
        expect(row, `${mode} ${pendingKind}`).toContain(`${glyphSet(mode)[name]} chat b`)
        expect(row.indexOf("chat b")).toBe(rows.find((line) => line.includes("chat a"))!.indexOf("chat a"))
      }
    } finally { setGlyphMode("unicode") }
  })
})

describe("where a chat's folder reads in the footer", () => {
  test("a hub chat shows the hub's own folder under the hub's name, a local one its folder", () => {
    expect(chatFolder({ hub: "work-hub", hubDirectory: "/home/dev/projects/shop/web" }, "~/Code/shop/web")).toBe("work-hub:~/projects/shop/web")
    expect(chatFolder({ hub: "work-hub", hubDirectory: "/srv/app" }, "~/Code/app")).toBe("work-hub:/srv/app")
    expect(chatFolder({}, "~/Code/app")).toBe("~/Code/app")
    expect(chatFolder(undefined, undefined)).toBeUndefined()
  })
})
