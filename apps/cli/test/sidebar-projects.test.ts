import { describe, expect, test } from "bun:test"
import { glyphSet } from "../src/ui/theme"
import { createProjectProbe, eligibleDirectory, rankProjects, typedFamilies, type ProjectInspection } from "../src/view/sidebar-projects"
import { groupDirectory, isGroupId, multiStops, renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { plain } from "./session-ui-harness"

const HOME = "/Users/me"
const TMP = ["/tmp", "/private/tmp", "/var/folders/ab/T"]
const NOW = new Date(2026, 10, 15, 15, 0).getTime()
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

describe("which folders can be projects", () => {
  const ok = (directory: string) => eligibleDirectory({ directory, home: HOME, tmpRoots: TMP })
  test("a folder in the work tree counts; the home folder, hidden folders and temp folders never do", () => {
    expect(ok(`${HOME}/Code/app`)).toBe(true)
    expect(ok(`${HOME}/Code/app/`)).toBe(true)
    expect(ok(HOME)).toBe(false)
    expect(ok(`${HOME}/`)).toBe(false)
    expect(ok(`${HOME}/.ssh`)).toBe(false)
    expect(ok(`${HOME}/Code/repos/.claude/skills`)).toBe(false)
    expect(ok("/tmp/kit-fix-v-1")).toBe(false)
    expect(ok("/private/tmp/ui4-login--2")).toBe(false)
    expect(ok("/var/folders/ab/T/kit-lite2-v-3")).toBe(false)
    expect(ok("/tmpfiles/app")).toBe(true)
  })
})

describe("the git probe: asked once per folder, off the render path", () => {
  const harness = (git: ReadonlySet<string>, worktrees: Record<string, string> = {}) => {
    const calls: string[] = []
    let changes = 0
    const inspect = async (directory: string): Promise<ProjectInspection> => {
      calls.push(directory)
      return { git: git.has(directory), ...(worktrees[directory] ? { main: worktrees[directory] } : {}) }
    }
    const probe = createProjectProbe({ home: HOME, tmpRoots: TMP, inspect, onChange: () => void changes++ })
    return { probe, calls, changes: () => changes }
  }
  const settle = () => Bun.sleep(5)

  test("a git work tree root is a project once the answer is in; before it, no", async () => {
    const h = harness(new Set(["/work/app"]))
    expect(h.probe.isProject("/work/app")).toBe(false)
    await settle()
    expect(h.probe.isProject("/work/app")).toBe(true)
    expect(h.changes()).toBe(1)
  })

  test("a folder without git, the home, hidden and temp folders are not; none of the last three is even asked", async () => {
    const h = harness(new Set(["/work/app", HOME, "/tmp/x", `${HOME}/.ssh`]))
    for (const directory of ["/work/plain", HOME, "/tmp/x", `${HOME}/.ssh`, "/var/folders/ab/T/y"]) h.probe.isProject(directory)
    await settle()
    for (const directory of ["/work/plain", HOME, "/tmp/x", `${HOME}/.ssh`, "/var/folders/ab/T/y"]) expect(h.probe.isProject(directory)).toBe(false)
    expect(h.calls).toEqual(["/work/plain"])
  })

  test("many frames ask the disk once per folder", async () => {
    const h = harness(new Set(["/work/app"]))
    for (let frame = 0; frame < 50; frame++) for (const directory of ["/work/app", "/work/plain"]) { h.probe.isProject(directory); h.probe.canonical(directory) }
    await settle()
    for (let frame = 0; frame < 50; frame++) for (const directory of ["/work/app", "/work/plain"]) { h.probe.isProject(directory); h.probe.canonical(directory) }
    expect(h.calls.sort()).toEqual(["/work/app", "/work/plain"])
  })

  test("a linked worktree is named by its main repo, when that repo may be a project", async () => {
    const h = harness(new Set(["/lanes/fix-a", "/lanes/fix-b", "/tmp/clone"]), { "/lanes/fix-a": "/work/app", "/lanes/fix-b": "/work/app", "/tmp/clone": "/tmp/main" })
    for (const directory of ["/lanes/fix-a", "/lanes/fix-b"]) h.probe.isProject(directory)
    await settle()
    expect(h.probe.canonical("/lanes/fix-a")).toBe("/work/app")
    expect(h.probe.canonical("/lanes/fix-b")).toBe("/work/app")
    expect(h.probe.canonical("/work/app")).toBe("/work/app")
    expect(h.probe.isProject("/lanes/fix-a")).toBe(true)
  })

  test("a failing inspection leaves the folder out and does not ask again", async () => {
    const calls: string[] = []
    const probe = createProjectProbe({ home: HOME, tmpRoots: TMP, inspect: async (directory) => { calls.push(directory); throw new Error("EACCES") }, onChange: () => undefined })
    probe.isProject("/work/locked")
    await settle()
    expect(probe.isProject("/work/locked")).toBe(false)
    expect(calls).toEqual(["/work/locked"])
  })
})

describe("ranking and the cap", () => {
  const s = (directory: string, ago: number, id = `${directory}:${ago}`) => ({ sessionId: id, directory, updatedAt: NOW - ago })
  const rank = (sessions: ReturnType<typeof s>[], over: Partial<Parameters<typeof rankProjects>[0]> = {}) => rankProjects({ sessions: sessions as never, opened: "/work/open", now: NOW, count: 3, busy: () => false, isProject: () => true, ...over })

  test("projects rank by their latest activity; the opened one takes its place by that rank, not first", () => {
    const out = rank([s("/p/old", 5 * DAY), s("/p/new", MINUTE), s("/work/open", 9 * DAY), s("/p/mid", DAY)], { count: 10 })
    expect(out.shown).toEqual(["/p/new", "/p/mid", "/p/old", "/work/open"])
    expect(out.rest).toEqual([])
  })

  test("the whole ranking stays in activity order when the opened project is older than the ones past the cap", () => {
    const out = rank([s("/p/a", MINUTE), s("/p/b", 2 * MINUTE), s("/p/c", 3 * MINUTE), s("/work/open", 9 * DAY)], { count: 2 })
    expect(out.shown).toEqual(["/p/a", "/work/open"])
    expect(out.rest).toEqual(["/p/b", "/p/c"])
    expect(out.all).toEqual(["/p/a", "/p/b", "/p/c", "/work/open"])
  })

  test("projects with a working or waiting session show past the cap, at their rank", () => {
    const out = rank([s("/p/a", MINUTE), s("/p/b", 2 * MINUTE), s("/p/busy1", 30 * DAY, "busy1"), s("/p/busy2", 40 * DAY, "busy2")], { count: 2, busy: (session) => String(session.sessionId).startsWith("busy") })
    expect(out.shown).toEqual(["/p/busy1", "/p/busy2", "/work/open"])
    expect(out.rest).toEqual(["/p/a", "/p/b"])
  })

  test("the cap counts the opened project; the rest keep their rank", () => {
    const out = rank([s("/p/a", MINUTE), s("/p/b", 2 * MINUTE), s("/p/c", 3 * MINUTE), s("/p/d", 4 * MINUTE)], { count: 3 })
    expect(out.shown).toEqual(["/p/a", "/p/b", "/work/open"])
    expect(out.rest).toEqual(["/p/c", "/p/d"])
  })

  test("equal latest activity is broken by sessions in the last 14 days", () => {
    const out = rank([s("/p/few", MINUTE, "f1"), s("/p/many", MINUTE, "m1"), s("/p/many", DAY, "m2"), s("/p/many", 3 * DAY, "m3"), s("/p/many", 20 * DAY, "m4")], { count: 2 })
    expect(out.shown).toEqual(["/p/many", "/work/open"])
    expect(out.rest).toEqual(["/p/few"])
  })

  test("a folder used today counts without being a git root, shows past the cap, and ranks by its latest activity", () => {
    // The owner's sequence: a new folder (no git) was opened and used; the opened folder then moved to a session elsewhere.
    const sessions = [s("/work/app", 5 * MINUTE), s("/new/x", 30 * MINUTE), s("/p/a", MINUTE), s("/p/b", 2 * MINUTE), s("/p/old", 3 * DAY)]
    const gitOnly = (directory: string) => directory.startsWith("/p/")
    const eligible = (directory: string) => !directory.startsWith("/tmp")
    const before = rank(sessions, { opened: "/work/app", count: 2, isProject: gitOnly })
    expect(before.shown).toEqual(["/p/a", "/work/app"])
    const after = rank(sessions, { opened: "/work/app", count: 2, isProject: gitOnly, eligible })
    // Like a busy project it shows past the cap (and counts toward it).
    expect(after.shown).toEqual(["/work/app", "/new/x"])
    expect(after.rest).toEqual(["/p/a", "/p/b", "/p/old"])
    // A day later it is an ordinary non-project again; temp folders never count.
    expect(rank([s("/new/x", 2 * DAY), s("/tmp/y", MINUTE)], { opened: "/work/app", count: 5, isProject: gitOnly, eligible }).shown).toEqual(["/work/app"])
  })

  test("ranking is by the latest activity first; the number of sessions in 14 days only breaks a tie", () => {
    const out = rank([s("/p/busy", 3 * MINUTE, "x1"), s("/p/busy", DAY, "x2"), s("/p/busy", 2 * DAY, "x3"), s("/p/new", MINUTE, "n1")], { count: 3 })
    expect(out.shown).toEqual(["/p/new", "/p/busy", "/work/open"])
  })

  test("folders that are not projects are left out, the opened one never", () => {
    const out = rank([s("/tmp/x", MINUTE), s("/p/a", 2 * MINUTE)], { count: 5, isProject: (directory) => directory === "/p/a" })
    expect(out.shown).toEqual(["/p/a", "/work/open"])
    expect(out.rest).toEqual([])
  })
})

describe("the list the sidebar draws", () => {
  const sessions = [
    { sessionId: "o1", title: "Opened one", directory: "/work/open", state: "idle", queued: 0, updatedAt: NOW - MINUTE },
    { sessionId: "o2", title: "Opened two", directory: "/work/open", state: "idle", queued: 0, updatedAt: NOW - 2 * MINUTE },
    { sessionId: "o3", title: "Opened three", directory: "/work/open", state: "idle", queued: 0, updatedAt: NOW - 3 * MINUTE },
    { sessionId: "o4", title: "Opened four", directory: "/work/open", state: "idle", queued: 0, updatedAt: NOW - 4 * MINUTE },
    ...["a", "b", "c", "d", "e"].flatMap((name, index) => [1, 2, 3, 4, 5].map((n) => ({ sessionId: `${name}${n}`, title: `${name} chat ${n}`, directory: `/p/${name}`, state: "idle", queued: 0, updatedAt: NOW - (index + 1) * 10 * MINUTE - n * 1000 }))),
  ]
  const base: MultiInput = { sessions: sessions as never, current: "o1", directory: "/work/open", focused: false, height: 60, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), glyphs: glyphSet("unicode"), previewCount: 5, projects: { isProject: () => true, count: 3 } }
  const text = (over: Partial<MultiInput> = {}) => renderMultiSidebar({ ...base, ...over }).rows.map(plain)

  test("every shown group starts open and previews the setting, the opened project like the others", () => {
    const rows = text().join("\n")
    expect(rows).toContain("▾ open")
    expect(rows).toContain("▾ a")
    expect(rows).toContain("▾ b")
    expect(rows).toContain("Opened four")
    expect(rows).toContain("a chat 5")
    expect(rows).not.toMatch(/\+ \d more\s+│/)
    const three = text({ previewCount: 3 }).join("\n")
    expect(three).toContain("Opened three")
    expect(three).not.toContain("Opened four")
    expect(three).toContain("a chat 3")
    expect(three).not.toContain("a chat 4")
    expect(three).toMatch(/\+ 1 more\s+│/)
    expect(three).toMatch(/\+ 2 more\s+│/)
  })

  test("the rest sit behind one row that expands the ranked list, and show fewer folds it", () => {
    const closed = text()
    expect(closed.join("\n")).not.toContain("▾ c")
    expect(closed.some((row) => /\+ 3 more projects\s+│$/.test(row))).toBe(true)
    const opened = text({ projectsExpanded: true })
    expect(opened.join("\n")).toContain("▾ e")
    expect(opened.some((row) => /show fewer\s+│$/.test(row))).toBe(true)
    expect(opened.join("\n")).not.toContain("more projects")
  })

  test("the expanded list keeps its groups in activity order, an old opened project last", () => {
    const old = [{ sessionId: "o1", title: "Old opened", directory: "/work/open", state: "idle", queued: 0, updatedAt: NOW - 9 * DAY }, ...["a", "b", "c"].map((name, index) => ({ sessionId: `${name}1`, title: `${name} chat`, directory: `/p/${name}`, state: "idle", queued: 0, updatedAt: NOW - (index + 1) * MINUTE }))]
    const groups = (over: Partial<MultiInput>) => text({ sessions: old as never, projects: { isProject: () => true, count: 2 }, ...over }).map((row) => /[▾▸] (\w+)/.exec(row)?.[1]).filter(Boolean)
    expect(groups({})).toEqual(["a", "open"])
    expect(groups({ projectsExpanded: true })).toEqual(["a", "b", "c", "open"])
  })

  test("with the automatic count a folder used today stays listed past the height cut, like a busy one", () => {
    const crowd = Array.from({ length: 8 }, (_, n) => ({ sessionId: `g${n}`, title: `git chat ${n}`, directory: `/p/g${n}`, state: "idle", queued: 0, updatedAt: NOW - (n + 1) * MINUTE }))
    const plain1 = { sessionId: "pl", title: "Plain notes", directory: "/work/plain", state: "idle", queued: 0, updatedAt: NOW - 60 * MINUTE }
    const input = { ...base, sessions: [sessions[0]!, ...crowd, plain1] as never, height: 12, projects: { isProject: (directory: string) => directory !== "/work/plain", eligible: () => true, count: 0 } }
    const groups = multiStops(input).filter(isGroupId).map(groupDirectory)
    expect(groups).toContain("/work/plain")
    expect(groups).not.toContain("/p/g7")
  })

  test("with a number of recent days, a project a person wrote in within them never leaves the automatic list, git root or not", () => {
    const typed = (name: string, ago: number, directory = `/p/${name}`) => ({ sessionId: name, title: `${name} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - ago, lastHumanAt: NOW - ago })
    const crowd = [...Array.from({ length: 9 }, (_, n) => typed(`near${n}`, (n + 2) * 60 * MINUTE)), ...Array.from({ length: 9 }, (_, n) => typed(`days${n}`, 5 * DAY + n * MINUTE)), typed("plain", 4 * DAY, "/work/plain"), typed("old", 9 * DAY), typed("bare", 9 * DAY, "/work/bare"), typed("two", 2 * DAY)]
    const input = { ...base, recentDays: 7, sessions: [sessions[0]!, ...crowd] as never, height: 12, projects: { isProject: (directory: string) => directory.startsWith("/p/"), eligible: () => true, count: 0 } }
    for (const style of ["classic", "quiet"] as const) {
      const groups = multiStops({ ...input, style }).filter(isGroupId).map(groupDirectory)
      for (const { directory } of crowd.slice(0, 19)) expect(groups).toContain(directory)
      expect(groups).not.toContain("/work/bare")
    }
    expect(multiStops({ ...input, style: "classic" }).filter(isGroupId).map(groupDirectory)).not.toContain("/p/old")
    // Three days open by themselves, the rest of the week by name; by hand a project still hides.
    const quiet = renderMultiSidebar({ ...input, height: 120, style: "quiet" }).rows.map(plain).join("\n")
    expect(quiet).toContain("near8 chat")
    expect(quiet).toContain("two chat")
    expect(quiet).not.toContain("days0 chat")
    expect(multiStops({ ...input, projects: { ...input.projects, hidden: new Set(["/p/near0"]) } }).filter(isGroupId).map(groupDirectory)).not.toContain("/p/near0")
  })

  test("with no limit of days no project a person wrote in leaves the list, nor one of a hub whose copy has no date", () => {
    const row = (n: number, extra: Record<string, unknown>) => ({ sessionId: `s${n}`, title: `chat ${n}`, directory: `/p/n${String(n).padStart(2, "0")}`, state: "idle", queued: 0, createdAt: NOW - n * 9 * DAY, updatedAt: NOW - n * 9 * DAY, ...extra })
    const mine = Array.from({ length: 14 }, (_, n) => row(n, { origin: "tui", lastHumanAt: NOW - n * 9 * DAY }))
    const list = [sessions[0]!, ...mine, row(20, { hub: "vps" }), ...Array.from({ length: 30 }, (_, n) => row(30 + n, { origin: "agent" }))]
    for (const style of ["classic", "quiet"] as const) {
      const groups = multiStops({ ...base, style, sessions: list as never, height: 12, projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 0, from: "you" } }).filter(isGroupId).map(groupDirectory)
      for (const { directory } of mine) expect(groups).toContain(directory)
      expect(groups).toContain("/p/n20")
      expect(groups).not.toContain("/p/n40")
    }
  })

  test("what a person wrote in a chat another one opened keeps the project of both", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    const crowd = Array.from({ length: 9 }, (_, n) => row(`c${n}`, `/p/c${n}`, 3, { lastHumanAt: NOW - 3 * DAY }))
    const family = (directory: string) => [row("mother", directory, 10, { origin: "auto" }), row("child", directory, 2, { launchedBy: "mother", origin: "agent", lastHumanAt: NOW - 2 * DAY })]
    for (const directory of ["/p/family", "/work/family"]) for (const style of ["classic", "quiet"] as const) for (const from of ["all", "you"] as const) {
      const input = { ...base, style, sessions: [sessions[0]!, ...crowd, ...family(directory)] as never, height: 12, projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 0, from } }
      expect(multiStops(input).filter(isGroupId).map(groupDirectory)).toContain(directory)
    }
  })

  test("what a person wrote in a chat another project's chat opened keeps its own project too, when that one has a row", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    const crowd = Array.from({ length: 9 }, (_, n) => row(`c${n}`, `/p/c${n}`, 3, { lastHumanAt: NOW - 3 * DAY }))
    const list = (wrote: number) => [sessions[0]!, ...crowd, row("mother", "/p/a", 10), row("child", "/p/b", wrote, { launchedBy: "mother", origin: "agent", lastHumanAt: NOW - wrote * DAY }), row("alone", "/p/b", 12, { origin: "auto" })]
    const groups = (wrote: number, over: Record<string, unknown>, count = 0) => multiStops({ ...base, recentDays: 7, ...over, sessions: list(wrote) as never, height: 12, projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count, from: "you" } }).filter(isGroupId).map(groupDirectory)
    for (const style of ["classic", "quiet"] as const) {
      expect(groups(2, { style })).toEqual(expect.arrayContaining(["/p/a", "/p/b"]))
      expect(groups(9, { style })).not.toContain("/p/b")
      expect(groups(2, { style }, 3).sort()).toEqual(["/p/a", "/p/b", "/work/open"])
    }
  })

  test("an old chat outside a repository holds the family of a chat it opened and a person wrote in, whichever folder that one is in", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    const draw = (directory: string, hidden?: ReadonlySet<string>) => {
      const list = [sessions[0]!, row("mother", "/work/family", 10), row("middle", directory, 9, { launchedBy: "mother" }), row("child", directory, 2, { launchedBy: "middle", lastHumanAt: NOW - 2 * DAY })]
      return multiStops({ ...base, sessions: list as never, projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 0, ...(hidden ? { hidden } : {}) } })
    }
    for (const directory of ["/p/other", "/work/family"]) {
      const stops = draw(directory)
      expect(stops.filter(isGroupId).map(groupDirectory)).toEqual(["/work/open", "/work/family"])
      expect(stops).toContain("mother")
    }
    // A folder hidden by hand stays hidden: the chat it opened stands in its own project.
    expect(draw("/p/other", new Set(["/work/family"])).filter(isGroupId).map(groupDirectory)).toEqual(["/work/open", "/p/other"])
  })

  test("what a person wrote in one chat of a family counts for every chat above it, never for a sibling nor past one put away", () => {
    const list = [{ sessionId: "mother" }, { sessionId: "typed", launchedBy: "mother" }, { sessionId: "working", launchedBy: "mother" }, { sessionId: "deep", parentId: "typed" }, { sessionId: "loop", launchedBy: "loop" }]
    const found = (typed: string, away = "") => [...typedFamilies({ sessions: list, typed: (session) => session.sessionId === typed, away: (session) => session.sessionId === away })]
    expect(found("typed")).toEqual(["typed", "mother"])
    expect(found("deep")).toEqual(["deep", "typed", "mother"])
    expect(found("deep", "typed")).toEqual(["deep"])
    expect(found("loop")).toEqual(["loop"])
  })

  test("the open chat shows with a fixed number of projects, also under a chat of another folder that opened it", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    const list = [row("mother", "/work/family", 10), row("child", "/p/other", 2, { launchedBy: "mother", lastHumanAt: NOW - 2 * DAY }), row("busy", "/p/newer", 1, { lastHumanAt: NOW - DAY })]
    for (const style of ["classic", "quiet"] as const) for (const mother of ["/work/family", "/p/family"]) {
      const input = { ...base, style, sessions: list.map((session) => session.sessionId === "mother" ? { ...session, directory: mother } : session) as never, current: "child", directory: "/p/other", projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 1 } }
      expect(multiStops(input)).toContain("child")
      expect(text(input).join("\n")).toContain("child chat")
    }
  })

  test("with a fixed number of projects, a chat written in lately ranks the folder of the chat that opened it", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    const list = [row("mine", "/p/open", 0), row("mother", "/work/family", 10), row("child", "/p/other", 1 / 24, { launchedBy: "mother", lastHumanAt: NOW - DAY / 24 }), row("yesterday", "/p/newer", 1, { lastHumanAt: NOW - DAY })]
    const stops = multiStops({ ...base, sessions: list as never, current: "mine", directory: "/p/open", projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 2 } })
    expect(stops.filter(isGroupId).map(groupDirectory).sort()).toEqual(["/p/open", "/work/family"])
  })

  test("a message that waits in the queue moves no project, whether its chat stands alone or under another folder's", () => {
    const row = (id: string, directory: string, minutes: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "generating", queued: 0, updatedAt: NOW - minutes * MINUTE, lastHumanAt: NOW - minutes * MINUTE, ...extra })
    for (const child of [undefined, "/p/other"]) {
      const chatRanks = new Map<string, number>()
      const order = (extra: Record<string, unknown> = {}) => {
        const writes = child ? [row("mother", "/p/first", 70), row("writes", child, 60, { launchedBy: "mother", ...extra })] : [row("writes", "/p/first", 60, extra)]
        return multiStops({ ...base, chatRanks, sessions: [row("mine", "/p/open", 90), row("second", "/p/second", 5), ...writes] as never, current: "mine", directory: "/p/open", projects: { isProject: () => true, count: 0 } }).filter(isGroupId).map(groupDirectory)
      }
      expect(order()).toEqual(["/p/second", "/p/first", "/p/open"])
      expect(order({ queued: 1, lastHumanAt: NOW })).toEqual(["/p/second", "/p/first", "/p/open"])
      // Its turn began: now it moves.
      expect(order({ since: NOW + 1, lastHumanAt: NOW })).toEqual(["/p/first", "/p/second", "/p/open"])
    }
  })

  test("with a fixed number of projects, an opened folder without a row of its own leaves its place to the next project", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, lastHumanAt: NOW - days * DAY, ...extra })
    const list = [row("mother", "/p/family", 3), row("child", "/p/other", 2, { launchedBy: "mother" }), row("third", "/p/third", 4), row("fourth", "/p/fourth", 5)]
    const shown = (count: number) => multiStops({ ...base, sessions: list as never, current: "child", directory: "/p/other", projects: { isProject: () => true, count } }).filter(isGroupId).map(groupDirectory)
    expect(shown(1)).toEqual(["/p/family"])
    expect(shown(2)).toEqual(["/p/family", "/p/third"])
    expect(shown(3)).toEqual(["/p/family", "/p/third", "/p/fourth"])
  })

  test("quiet: a folded project a person wrote in lately stays and counts among the six before the rest wait", () => {
    const row = (name: string, days: number) => ({ sessionId: name, title: name, directory: `/p/${name}`, state: "idle", queued: 0, updatedAt: NOW - days * DAY, lastHumanAt: NOW - days * DAY })
    const drawn = (recent: number) => multiStops({ ...base, style: "quiet", height: 80, recentDays: 7, current: "mine", directory: "/p/mine", sessions: [row("mine", 0), ...Array.from({ length: recent }, (_, n) => row(`new${n}`, 5)), ...Array.from({ length: 6 }, (_, n) => row(`old${n}`, 20 + n))] as never, projects: { isProject: () => true, count: 0 } }).filter(isGroupId).map((id) => groupDirectory(id).slice(3)).filter((name) => name !== "mine")
    expect(drawn(6)).toEqual(["new0", "new1", "new2", "new3", "new4", "new5"])
    expect(drawn(8)).toHaveLength(8)
    expect(drawn(4)).toEqual(["new0", "new1", "new2", "new3", "old0", "old1"])
  })

  test("the icons column shows the open chat, also when a chat of another folder opened it", () => {
    const row = (id: string, directory: string, days: number, extra: Record<string, unknown> = {}) => ({ sessionId: id, title: `${id} chat`, directory, state: "idle", queued: 0, updatedAt: NOW - days * DAY, ...extra })
    for (const mother of ["/work/family", "/p/family", "/p/other"]) {
      const list = [row("mother", mother, 10), row("child", "/p/other", 2, { launchedBy: "mother", lastHumanAt: NOW - 2 * DAY })]
      const stops = multiStops({ ...base, icons: true, sessions: list as never, current: "child", directory: "/p/other", projects: { isProject: (path: string) => path.startsWith("/p/"), eligible: () => true, count: 0 } })
      // Opened from its own folder it is told on that chat's icon.
      expect(stops).toContain(mother === "/p/other" ? "mother" : "child")
    }
  })

  test("opening an older chat never adds a row to a preview set above a page", () => {
    const many = Array.from({ length: 15 }, (_, n) => ({ sessionId: `m${n}`, title: `Mine ${n}.`, directory: "/p/m", state: "idle", queued: 0, updatedAt: NOW - (n + 1) * MINUTE, lastHumanAt: NOW - (n < 12 ? n + 1 : 2 * 24 * 60 + n) * MINUTE }))
    const shown = (current: string) => text({ sessions: [sessions[0]!, ...many] as never, previewCount: 12, current }).filter((row) => row.includes("Mine"))
    expect(shown("o1")).toHaveLength(12)
    expect(shown("m13")).toHaveLength(12)
    expect(shown("m13").at(-1)).toContain("Mine 13.")
  })

  test("the chats a person wrote in today show past the preview, up to a page", () => {
    const many = Array.from({ length: 12 }, (_, n) => ({ sessionId: `m${n}`, title: `Mine ${n}.`, directory: "/p/m", state: "idle", queued: 0, updatedAt: NOW - (n + 1) * MINUTE, lastHumanAt: NOW - (n < 5 ? n + 1 : 2 * 24 * 60 + n) * MINUTE }))
    const shown = (list: unknown) => text({ sessions: [sessions[0]!, ...list as never[]] as never, previewCount: 3 }).filter((row) => row.includes("Mine")).length
    expect(shown(many)).toBe(5)
    const today = many.map((session, n) => ({ ...session, lastHumanAt: NOW - (n + 1) * MINUTE }))
    expect(shown(today)).toBe(8)
    // Pinned chats of other days stand first and take none of the eight places.
    const pinned = Array.from({ length: 3 }, (_, n) => ({ sessionId: `pin${n}`, title: `Pinned ${n}.`, directory: "/p/m", state: "idle", queued: 0, updatedAt: NOW - 5 * DAY, lastHumanAt: NOW - 5 * DAY, lifecycle: { pinnedAt: NOW - DAY } }))
    expect(shown([...pinned, ...today.slice(0, 6)])).toBe(6)
    // The open chat takes a place among them, also from the ninth on.
    const opened = text({ sessions: [sessions[0]!, ...today] as never, previewCount: 3, current: "m9" }).filter((row) => row.includes("Mine"))
    expect(opened).toHaveLength(8)
    expect(opened.at(-1)).toContain("Mine 9.")
  })

  test("a group the user folded stays folded; a folded group keeps its count", () => {
    const rows = text({ open: new Map([["/p/a", false]]) })
    expect(rows.join("\n")).toContain("▸ a")
    expect(rows.join("\n")).not.toContain("a chat 1")
  })

  test("the preview setting caps the other projects below three too", () => {
    const rows = text({ previewCount: 1 }).join("\n")
    expect(rows).toContain("a chat 1")
    expect(rows).not.toContain("a chat 2")
  })

  test("worktrees named by their main repo list their sessions under it", () => {
    const aliased = { ...base, sessions: [...sessions, { sessionId: "w1", title: "Lane work", directory: "/lanes/fix", state: "idle", queued: 0, updatedAt: NOW }] as never, projects: { isProject: () => true, canonical: (directory: string) => directory === "/lanes/fix" ? "/p/a" : directory, count: 10 } }
    const rows = renderMultiSidebar(aliased).rows.map(plain).join("\n")
    expect(rows).toContain("Lane work")
    expect(rows).not.toContain("fix")
  })

  test("folder mode and a list without a project filter are as they were", () => {
    const rows = text({ scope: "folder", projects: undefined }).join("\n")
    expect(rows).toContain("▾ open")
    expect(rows).not.toContain("▾ a")
    expect(rows).not.toContain("more projects")
  })
})

describe("whose projects the all-projects list shows", () => {
  const s = (directory: string, ago: number, extra: Record<string, unknown> = {}) => ({ sessionId: `${directory}:${ago}:${Object.keys(extra).join("")}`, directory, updatedAt: NOW - ago, ...extra })
  const rank = (sessions: ReturnType<typeof s>[], over: Partial<Parameters<typeof rankProjects>[0]> = {}) => rankProjects({ sessions: sessions as never, opened: "/work/open", now: NOW, count: 10, busy: () => false, isProject: () => true, ...over })

  test("you: a project where a person typed shows; tool-only projects wait behind the more row", () => {
    const sessions = [s("/p/typed", MINUTE, { origin: "cli", lastHumanAt: NOW - MINUTE }), s("/p/tools", 2 * MINUTE, { origin: "agent" }), s("/p/cli", 3 * MINUTE, { origin: "cli" })]
    const out = rank(sessions, { from: "you" })
    expect(out.shown).toEqual(["/p/typed", "/work/open"])
    expect(out.rest).toEqual(["/p/tools", "/p/cli"])
  })

  test("all: every project shows as before", () => {
    const sessions = [s("/p/typed", MINUTE, { origin: "tui", lastHumanAt: NOW }), s("/p/tools", 2 * MINUTE, { origin: "auto" })]
    expect(rank(sessions, { from: "all" })).toMatchObject({ shown: ["/p/typed", "/p/tools", "/work/open"], rest: [] })
  })

  test("you: a session with no recorded origin counts as a person's, so older data is not hidden", () => {
    expect(rank([s("/p/old", DAY)], { from: "you" }).shown).toEqual(["/p/old", "/work/open"])
  })

  test("you: a project with a session working or waiting now shows, and so does the opened folder, whoever made them", () => {
    const sessions = [s("/p/running", DAY, { origin: "auto" }), s("/work/open", DAY, { origin: "auto" }), s("/p/quiet", MINUTE, { origin: "auto" })]
    const out = rank(sessions, { from: "you", busy: (session) => String(session.directory) === "/p/running" })
    expect(out.shown).toEqual(["/p/running", "/work/open"])
    expect(out.rest).toEqual(["/p/quiet"])
  })

  test("you: a folder used today for tools only is not forced onto the list", () => {
    const out = rank([s("/new/x", MINUTE, { origin: "agent" })], { from: "you", isProject: () => false, eligible: () => true })
    expect(out.shown).toEqual(["/work/open"])
    expect(out.rest).toEqual(["/new/x"])
  })

  test("a hidden project never shows, not even behind the more row; the opened folder ignores it", () => {
    const sessions = [s("/p/gone", MINUTE, { lastHumanAt: NOW }), s("/p/kept", 2 * MINUTE, { lastHumanAt: NOW }), s("/work/open", 3 * MINUTE, { lastHumanAt: NOW })]
    const out = rank(sessions, { from: "all", hidden: new Set(["/p/gone", "/work/open"]) })
    expect(out.shown).toEqual(["/p/kept", "/work/open"])
    expect(out.rest).toEqual([])
  })
})

test("a folder just found is known as its main repository's worktree once the disk has answered", async () => {
  const probe = createProjectProbe({ home: HOME, tmpRoots: TMP, inspect: async () => { await Bun.sleep(5); return { git: true, main: "/work/app" } }, onChange: () => {} })
  expect(probe.canonical("/work/app-fix")).toBe("/work/app-fix")
  expect(await probe.resolved("/work/app-fix")).toBe("/work/app")
})
