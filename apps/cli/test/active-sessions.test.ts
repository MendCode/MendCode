import { describe, expect, test } from "bun:test"

import { glyphSet } from "../src/ui/theme"
import { renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { createTicks } from "../src/ui/app/ticks"
import { projectListsSession } from "../src/view/sidebar-projects"

const NOW = 1_800_000_000_000

describe("the sessions at work that the list can show", () => {
  const session = (sessionId: string, directory: string, over: Record<string, unknown> = {}) => ({ sessionId, title: `Task ${sessionId}`, directory, state: "idle", queued: 0, updatedAt: NOW - 60_000, lastSeq: 9, ...over })
  // Projects are plain folders under /work; a dot folder (a cache, a tool's scratch) is never one the list draws.
  const probe = { isProject: (directory: string) => directory.startsWith("/work/"), eligible: (directory: string) => !directory.split("/").some((part) => part.startsWith(".")) }
  const input = (sessions: unknown[], over: Partial<MultiInput> = {}): MultiInput => ({ sessions: sessions as never, current: "none", directory: "/work/app", focused: false, height: 30, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), glyphs: glyphSet("unicode"), projects: { ...probe, count: 10 }, ...over })
  /** What an extension's drawing of the top row is told. */
  const numbers = (over: Partial<MultiInput>, sessions: unknown[]) => {
    let told: { working: number; waiting: number } | undefined
    renderMultiSidebar(input(sessions, { ...over, top: (model) => { told = { working: model.working, waiting: model.waiting }; return undefined } }))
    return told
  }

  test("counts only the sessions the list can show: working ones in a folder it never draws are left out", () => {
    const listed = [session("a", "/work/app", { state: "generating" }), session("b", "/work/api", { state: "waiting_approval" })]
    const unseen = Array.from({ length: 7 }, (_, at) => session(`gen${at}`, "/srv/box/.cache/tool", { state: "generating", updatedAt: NOW - 20 * 60 * 60_000 }))
    expect(numbers({}, [...listed, ...unseen])).toEqual({ working: 1, waiting: 1 })
    expect(numbers({}, unseen)).toEqual({ working: 0, waiting: 0 })
  })

  test("a hidden project's working session is not counted, the opened folder's always is", () => {
    const list = [session("a", "/work/app", { state: "generating" }), session("b", "/work/api", { state: "generating" })]
    expect(numbers({ projects: { ...probe, count: 10, hidden: new Set(["/work/api"]) } }, list)).toEqual({ working: 1, waiting: 0 })
    expect(numbers({ projects: { ...probe, count: 10, hidden: new Set(["/work/app"]) } }, list)).toEqual({ working: 2, waiting: 0 })
  })

  test("a working session in a folder the list never draws starts no activity tick at rest; one in a listed project does", () => {
    const unseen = session("gen", "/srv/box/.cache/tool", { state: "generating" })
    const state = { page: "chat", transcript: { foreground: "idle", blocks: () => [{}] }, agentSessions: new Map(), turnState: {}, reviewActivity: [], reducedMotion: false, pulse: undefined as ReturnType<typeof setInterval> | undefined, pulseOn: true, sessions: [unseen], tuiProfile: { sidebarProjects: "all" }, settingsNow: {}, sidebarBots: { moving: () => false, listing: () => (listed: { directory: string; updatedAt: number }) => projectListsSession({ session: listed, opened: "/work/app", now: NOW, ...probe }) } }
    const ticks = createTicks({ state, schedule() {}, input: { directory: "/work/app", screen: { size: { width: 160 } } } } as never, { chatWidth: () => 100, sessionTitle: () => "", sidebarShown: () => true, render() {} })
    try {
      ticks.syncPulse()
      expect(state.pulse).toBeUndefined()
      state.sessions = [unseen, session("b", "/work/api", { state: "generating" })]
      ticks.syncPulse()
      expect(state.pulse).toBeDefined()
    } finally { if (state.pulse) clearInterval(state.pulse) }
  })
})
