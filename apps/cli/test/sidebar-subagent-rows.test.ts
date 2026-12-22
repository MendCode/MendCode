import { afterAll, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply, SessionId, SessionSummary } from "@mendcode/protocol"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { projectSessions, SIDEBAR_WIDTH } from "../src/view/sidebar"
import { mergeActivity, type ActivityEvent } from "../src/view/session-activity"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)
const MINUTE = 60_000
const reply = (result: unknown) => ({ ok: true, result }) as CommandReply
const click = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}M`

/**
 * A parent chat in /work/app that delegated two sub-agents, and a few other chats. The daemon's list holds root sessions only, as
 * `session.list` answers by default; the sub-agents reach the terminal only through `session.activity` pushes.
 */
function delegatingApp({ bots }: { bots: boolean }) {
  const parent = ids("session")
  const children = [ids("session"), ids("session")] as const
  const session = (sessionId: SessionId, directory: string, title: string, age: number): SessionSummary => ({ sessionId, title, directory, createdAt: NOW - age, updatedAt: NOW - age, lastSeq: 9, state: "idle", queued: 0 }) as SessionSummary
  const sessions: SessionSummary[] = [
    session(parent, "/work/app", "Navigation parent", MINUTE),
    session(ids("session"), "/work/app", "Older work", 10 * MINUTE),
    session(ids("session"), "/work/app", "Oldest work", 20 * MINUTE),
    session(ids("session"), "/work/site", "Site chat", 5 * MINUTE),
  ]
  const clock = { at: NOW }
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, sidebarStyle: "classic", sidebarProjectCount: 30 })
  const h = appHarness({
    width: 120, height: 50, mode: "balanced", sessionId: parent, dataDir, directory: "/work/app", now: () => clock.at,
    inspectProject: async () => ({ git: true }),
    reply: (command: CommandInput) => {
      if (command.type === "session.list") return reply({ sessions })
      if (command.type === "bot.list") return reply({ bots: [], external: [], problems: [] })
      if (command.type === "models.list") return reply({ engine: "codex", selectable: false, models: [], defaults: { model: "gpt-6-luna" }, effective: { model: "gpt-6-luna", effort: "medium" }, roles: {} })
      if (command.type === "agents.list") return reply({ current: "build", agents: [], problems: [] })
      return undefined
    },
  })
  h.app.applySettings(bots ? { experimental: { bots: true } } : {})
  conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Delegate the work", "Started two sub-agents.")
  /** One push for a sub-agent, as the daemon sends it while the child waits on the user or shares its checkout. */
  const pushChild = (index: 0 | 1, state: string) => {
    clock.at += 50
    h.app.onGlobal({ type: "session.activity", gseq: 0, at: clock.at, sessionId: children[index], parentId: parent, directory: "/work/app", title: index === 0 ? "Fast start child" : "Landscape child", state, updatedAt: clock.at } as never)
  }
  return { ...h, parent, children, sessions, clock, pushChild }
}
type App = ReturnType<typeof delegatingApp>
const side = (h: App) => h.text().map((row) => row.slice(0, SIDEBAR_WIDTH))
const sidebarText = (h: App) => side(h).join("\n")
/** The session rows the list draws, top to bottom, as their titles. */
const titles = (h: App) => side(h).flatMap((row) => /(Navigation parent|Older work|Oldest work|Site chat|Fast start child|Landscape child|New top chat)/.exec(row)?.[1] ?? [])
async function until(h: App, needle: string) {
  for (let turn = 0; turn < 100; turn++) {
    h.app.render()
    if (sidebarText(h).includes(needle)) return
    await Bun.sleep(5)
  }
  throw new Error(`never drew ${needle}:\n${sidebarText(h)}`)
}

describe("sub-agents never stand at the top level of the left list", () => {
  for (const bots of [false, true]) {
    test(`${bots ? "projects and bots list" : "one-folder list"}: pushes of working, waiting and resting children leave the rows where they were`, async () => {
      const h = delegatingApp({ bots })
      await until(h, bots ? "Site chat" : "Navigation parent")
      const before = titles(h)
      expect(before).toContain("Older work")
      for (const state of ["generating", "waiting_approval", "generating", "idle", "error", "idle"]) {
        h.pushChild(0, state)
        h.pushChild(1, state === "idle" ? "waiting_approval" : state)
        h.app.render()
        await Bun.sleep(1)
        h.app.render()
        // With families they hang from the chat that started them; the one-folder list has none. Either way no other row moves.
        if (!bots) expect(sidebarText(h)).not.toContain("child")
        for (const row of side(h).filter((line) => line.includes("child"))) expect(row).toMatch(/[├└]/)
        expect(titles(h).filter((title) => !title.includes("child"))).toEqual(before)
      }
    })
  }

  test("a pushed child keeps its parent in the list that takes it in, and the list's top sessions leave it out with or without the parent", () => {
    const parent = ids("session")
    const child = ids("session")
    const event = { type: "session.activity", gseq: 0, at: NOW, sessionId: child, parentId: parent, directory: "/r", title: "Child", state: "generating", updatedAt: NOW } as ActivityEvent
    const listed = mergeActivity([], event, { cap: 50, keep: parent })
    expect(listed[0]).toMatchObject({ sessionId: child, parentId: parent })
    expect(mergeActivity(listed, { ...event, state: "idle" }, { cap: 50, keep: parent })[0]).toMatchObject({ parentId: parent, state: "idle" })
    expect(projectSessions(listed, "/r", parent)).toEqual([])
    const withParent = [{ sessionId: parent, title: "Parent", directory: "/r", createdAt: 0, updatedAt: 1, lastSeq: 9, state: "idle", queued: 0 } as SessionSummary, ...listed]
    expect(projectSessions(withParent, "/r").map((session) => session.sessionId)).toEqual([parent])
  })
})

describe("the picked row and a click stay on the session the user saw", () => {
  test("the keyboard's row stays on the same session when a chat is added above it", async () => {
    const h = delegatingApp({ bots: false })
    await until(h, "Navigation parent")
    await h.type("\x1b[D")
    for (let turn = 0; turn < 10 && !/› .*Older work/.test(sidebarText(h)); turn++) await h.type("\x1b[B")
    expect(sidebarText(h)).toMatch(/› .*Older work/)
    h.clock.at += 1_000
    h.app.onGlobal({ type: "session.activity", gseq: 0, at: h.clock.at, sessionId: ids("session"), directory: "/work/app", title: "New top chat", state: "generating", updatedAt: h.clock.at } as never)
    h.app.render()
    expect(sidebarText(h)).toContain("New top chat")
    expect(sidebarText(h)).toMatch(/› .*Older work/)
    await h.type("\r")
    expect(h.app.sessionId).toBe(h.sessions[1]!.sessionId)
  })

  test("with the pointer over the projects list, a new chat moves no row and the click meets the row the user saw", async () => {
    const h = delegatingApp({ bots: true })
    await until(h, "Site chat")
    h.clock.at += 1_000
    h.app.render()
    const row = side(h).findIndex((line) => line.includes("Older work"))
    await h.type(`\x1b[<35;9;${row + 1}M`)
    h.app.onGlobal({ type: "session.activity", gseq: 0, at: h.clock.at, sessionId: ids("session"), directory: "/work/app", title: "New top chat", state: "generating", updatedAt: h.clock.at } as never)
    h.app.render()
    expect(side(h)[row]).toContain("Older work")
    await h.type(click(8, row))
    expect(h.app.sessionId).toBe(h.sessions[1]!.sessionId)
  })

  test("a click on a row that moved a moment ago without the user's doing is dropped", async () => {
    const h = delegatingApp({ bots: false })
    await until(h, "Navigation parent")
    h.clock.at += 1_000
    h.app.render()
    const row = side(h).findIndex((line) => line.includes("Older work"))
    h.app.onGlobal({ type: "session.activity", gseq: 0, at: h.clock.at, sessionId: ids("session"), directory: "/work/app", title: "New top chat", state: "generating", updatedAt: h.clock.at } as never)
    h.app.render()
    expect(side(h)[row]).not.toContain("Older work")
    h.clock.at += 50
    await h.type(click(8, row))
    expect(h.app.sessionId).toBe(h.parent)
  })
})
