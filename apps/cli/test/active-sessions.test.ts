import { describe, expect, test } from "bun:test"

import { glyphSet } from "../src/ui/theme"
import { ACTIVE_RECENT_MS, isActiveSession, renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { createTicks } from "../src/ui/app/ticks"
import { projectListsSession } from "../src/view/sidebar-projects"
import { plain } from "./session-ui-harness"

const NOW = 1_800_000_000_000
const idle = (updatedAt: number) => ({ state: "idle", queued: 0, updatedAt, lastSeq: 9 })

describe("the Active view", () => {
  test("keeps a session that stopped working a moment ago, drawn idle", () => {
    expect(isActiveSession(idle(NOW - 60_000), NOW)).toBe(true)
  })

  test("keeps it until the recent window runs out, then lets it go", () => {
    expect(isActiveSession(idle(NOW - ACTIVE_RECENT_MS + 1), NOW)).toBe(true)
    expect(isActiveSession(idle(NOW - ACTIVE_RECENT_MS), NOW)).toBe(false)
  })

  test("a working session is listed however old its last change", () => {
    expect(isActiveSession({ ...idle(NOW - 10 * ACTIVE_RECENT_MS), state: "generating" }, NOW)).toBe(true)
  })

  test("an archived session never is", () => {
    expect(isActiveSession({ ...idle(NOW), archivedAt: NOW }, NOW)).toBe(false)
  })
})

describe("the Active button", () => {
  const session = (sessionId: string, directory: string, over: Record<string, unknown> = {}) => ({ sessionId, title: `Task ${sessionId}`, directory, state: "idle", queued: 0, updatedAt: NOW - 60_000, lastSeq: 9, ...over })
  // Projects are plain folders under /work; a dot folder (a cache, a tool's scratch) is never one the list draws.
  const probe = { isProject: (directory: string) => directory.startsWith("/work/"), eligible: (directory: string) => !directory.split("/").some((part) => part.startsWith(".")) }
  const input = (sessions: unknown[], over: Partial<MultiInput> = {}): MultiInput => ({ sessions: sessions as never, current: "none", directory: "/work/app", focused: false, height: 30, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), glyphs: glyphSet("unicode"), projects: { ...probe, count: 10 }, ...over })
  const topRow = (over: Partial<MultiInput>, sessions: unknown[]) => renderMultiSidebar(input(sessions, over)).rows.map(plain).find((row) => row.includes("New chat"))!

  test("counts only the sessions the list can show: working ones in a folder it never draws are left out", () => {
    const listed = [session("a", "/work/app", { state: "generating" }), session("b", "/work/api", { state: "waiting_approval" })]
    const unseen = Array.from({ length: 7 }, (_, at) => session(`gen${at}`, "/srv/box/.cache/tool", { state: "generating", updatedAt: NOW - 20 * 60 * 60_000 }))
    expect(topRow({}, [...listed, ...unseen])).toMatch(/● 2\b/)
    expect(topRow({}, unseen)).not.toMatch(/\d/)
  })

  test("a hidden project's working session is not counted, the opened folder's always is", () => {
    const list = [session("a", "/work/app", { state: "generating" }), session("b", "/work/api", { state: "generating" })]
    expect(topRow({ projects: { ...probe, count: 10, hidden: new Set(["/work/api"]) } }, list)).toMatch(/● 1\b/)
    expect(topRow({ projects: { ...probe, count: 10, hidden: new Set(["/work/app"]) } }, list)).toMatch(/● 2\b/)
  })

  test("its icon stays still while sessions work: no spinner frame, a dot", () => {
    const row = topRow({ spinner: "⠴" }, [session("a", "/work/app", { state: "generating" })])
    expect(row).not.toContain("⠴")
    expect(row).toMatch(/● 1\b/)
  })

  test("with sessions only waiting for you the icon asks, with the same count", () => {
    expect(topRow({ spinner: "⠴" }, [session("a", "/work/app", { state: "waiting_approval" })])).toMatch(/\? 1\b/)
  })

  test("a working session in a folder the list never draws starts no activity tick at rest; one in a listed project does", () => {
    const unseen = session("gen", "/srv/box/.cache/tool", { state: "generating" })
    const state = { page: "chat", transcript: { foreground: "idle", blocks: () => [{}] }, agentSessions: new Map(), turnState: {}, reviewActivity: [], reducedMotion: false, pulse: undefined as ReturnType<typeof setInterval> | undefined, pulseOn: true, sessions: [unseen], tuiProfile: { sidebarProjects: "all" }, settingsNow: {}, sidebarBots: { moving: () => false, lists: (listed: { directory: string; updatedAt: number }) => projectListsSession({ session: listed, opened: "/work/app", now: NOW, ...probe }) } }
    const ticks = createTicks({ state, schedule() {}, input: { directory: "/work/app", screen: { size: { width: 160 } } } } as never, { chatWidth: () => 100, sessionTitle: () => "", sidebarShown: () => true, render() {} })
    try {
      ticks.syncPulse()
      expect(state.pulse).toBeUndefined()
      state.sessions = [unseen, session("b", "/work/api", { state: "generating" })]
      ticks.syncPulse()
      expect(state.pulse).toBeDefined()
    } finally { if (state.pulse) clearInterval(state.pulse) }
  })

  test("the Active view's empty line shows when only unseen folders have active sessions", () => {
    const unseen = [session("gen", "/srv/box/.cache/tool", { state: "generating" })]
    expect(renderMultiSidebar(input(unseen, { activeOnly: true })).rows.map(plain).join("\n")).toContain("Nothing is working or waiting")
  })
})
