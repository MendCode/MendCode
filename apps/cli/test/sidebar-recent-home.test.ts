import { expect, spyOn, test } from "bun:test"
import type { BotInfo, SessionId } from "@mendcode/protocol"
import { multiStops, renderMultiSidebar, type MultiInput, type MultiSession } from "../src/view/sidebar-multi"
import { writeSidebarTab } from "../src/ui/app/sidebar-tab"
import * as folders from "../src/view/sidebar-projects"
import { appHarness, plain, tempDir } from "./session-ui-harness"

const now = 1_800_000_000_000
const home = "/home/user"
const directory = "/srv/app"
const tmpRoots = ["/tmp"]
const chat = (id: string, over: Partial<MultiSession> = {}): MultiSession => ({ sessionId: id as SessionId, title: id, directory: home, updatedAt: now, state: "idle", queued: 0, lastSeq: 9, ...over })
const recent = (sessions: MultiSession[], personal = home, asked: string[] = []): MultiInput => {
  const paths = { home: personal, tmpRoots }
  const probe = folders.createProjectProbe({ ...paths, inspect: async (path) => { asked.push(path); return { git: false } }, onChange: () => {} })
  return { sessions: [chat("open", { directory }), ...sessions], current: "open", directory, focused: false, height: 60, now, sections: ["bots", "projects"], scope: "all", icons: false, open: new Map(), activeOnly: false, tabStyle: "lines", recent: true,
    projects: { ...probe, count: 0, from: "you", hidden: new Set(["/srv/hidden"]), recentHome: (directory) => folders.recentHomeDirectory({ directory, ...paths }) } }
}
const ids = (input: MultiInput) => {
  const stops = multiStops(input)
  expect(renderMultiSidebar(input).hits.map((hit) => hit.id)).toEqual(stops)
  expect(new Set(stops).size).toBe(stops.length)
  return stops
}
const label = (input: MultiInput, id: string) => {
  const { rows, hits } = renderMultiSidebar(input)
  return plain(rows[hits.find((hit) => hit.id === id)!.row]!)
}

test("Today stays in Recent after switching folders and rebuilding the list without visits", () => {
  const daily = chat("daily", { title: "Generated", today: true, lastHumanAt: now - 1_000 })
  const sessions = [daily, chat("Notes", { lastHumanAt: now })]
  const input = recent(sessions)
  expect(ids({ ...input, directory: home, current: "daily" })).toContain("daily")
  expect(ids(input)).toContain("daily")
  for (const style of ["quiet", "classic"] as const) {
    const rebuilt = { ...recent(sessions), style }
    expect(ids(rebuilt)).toContain("daily")
    expect(label(rebuilt, "daily")).toContain("Today")
    expect(label(rebuilt, "daily")).not.toContain("Generated")
    expect(label(rebuilt, "Notes")).toContain("Notes")
  }
  expect(daily.title).toBe("Generated")
})

test("an earlier day's daily chat keeps its dated title in Recent", () => {
  const sessions = [
    chat("daily", { title: "Today · now", today: true, createdAt: now - 1_000, lastHumanAt: now - 1_000 }),
    chat("before", { title: "Brief of May 3", today: true, createdAt: now - 26 * 60 * 60_000, lastHumanAt: now - 2_000 }),
  ]
  for (const style of ["quiet", "classic"] as const) {
    const input = { ...recent(sessions), style }
    expect(label(input, "daily")).toContain("Today")
    expect(label(input, "before")).toContain("Brief of May 3")
    expect(label(input, "before")).not.toContain("Today")
  }
})

test("home matches exactly and a background update alone never counts as writing", () => {
  const sessions = [chat("written", { directory: `${home}/`, lastHumanAt: now }), chat("idle"), chat("empty", { today: true, lastSeq: 0 }), chat("old", { lastHumanAt: now - folders.FRESH_MS }), chat("automatic", { createdAt: now })]
  expect(ids(recent(sessions)).filter((id) => sessions.some((s) => s.sessionId === id))).toEqual(["written"])
  for (const directory of [`${home}2`, `${home}/app`, "/home/other", ""]) expect(folders.recentHomeDirectory({ directory, home, tmpRoots })).toBe(false)
  expect(folders.recentHomeDirectory({ directory: "", home: "", tmpRoots })).toBe(false)
})

test("only Recent adds home, without waiting for project inspection", () => {
  const asked: string[] = []
  const input = recent([chat("written", { lastHumanAt: now }), chat("other", { directory: "/srv/other", lastHumanAt: now - 1 })], home, asked)
  expect(folders.eligibleDirectory({ directory: home, home, tmpRoots })).toBe(false)
  const { recentHome, ...projects } = input.projects!
  expect(recentHome?.(home)).toBe(true)
  expect(ids({ ...input, projects })).not.toContain("written")
  const first = ids(input)
  expect(first).toContain("written")
  expect(asked).toContain("/srv/other")
  expect(asked).not.toContain(home)
  const all = { ...input, recent: false }
  expect(ids(all)).toEqual(ids({ ...all, projects }))
  expect(ids(all)).not.toContain(`group:${home}`)
  expect(ids({ ...input, activeOnly: true })).not.toContain("written")
  expect(ids({ ...input, scope: "folder" })).not.toContain("written")
  expect(ids(input)).toEqual(first)
})

test("hidden and temporary folders stay out unless opened, even when configured as home", () => {
  for (const path of ["/tmp/app", "/srv/.hidden/app", "/srv/hidden"]) {
    const session = chat("excluded", { directory: path, lastHumanAt: now })
    for (const personal of [home, path]) for (const tab of [true, false]) {
      const input = { ...recent([session], personal), recent: tab }
      expect(ids(input)).not.toContain("excluded")
      expect(ids({ ...input, current: "excluded", directory: path })).toContain("excluded")
    }
  }
})

test("Recent allows five seconds of clock skew for messages only", () => {
  for (const directory of ["/srv/app", home]) {
    const times = [now - folders.FRESH_MS + 1, now, now + 2_000, now + 5_000, now - folders.FRESH_MS, now + 5_001, now + 60_000, now + 3_600_000, 0, NaN, Infinity]
    const sessions = times.map((lastHumanAt, i) => chat(`time${i}`, { directory, lastHumanAt }))
    expect(ids(recent(sessions)).filter((id) => id.startsWith("time")).sort()).toEqual(["time0", "time1", "time2", "time3"])
    expect(sessions[2]!.lastHumanAt).toBe(now + 2_000)
  }
  const input = recent([chat("visited", { lastHumanAt: now + 60_000 }), chat("future")])
  const stops = ids({ ...input, visits: new Map([["visited", { at: now - 1, updatedAt: now }], ["future", { at: now + 1, updatedAt: now }]]) })
  expect(stops).toContain("visited")
  expect(stops).not.toContain("future")
})

test("home chats stay under their bot or parent and work and unread replies still show", () => {
  const bot: BotInfo = { name: "scout", state: "idle", identity: { origin: "mendcode" }, file: "bot.md", description: "", projects: [] }
  const root = chat("root", { lastHumanAt: now })
  const input: MultiInput = { ...recent([chat("botchat", { agent: bot.name, lastHumanAt: now }), root, chat("child", { launchedBy: root.sessionId, lastHumanAt: now }), chat("work", { state: "generating" }), chat("reply")]), unread: ["reply"], bots: { bots: [bot], external: [], problems: [] } }
  const stops = ids(input)
  for (const id of ["open", "botchat", "root", "child", "work", "reply"]) expect(stops).toContain(id)
  expect(stops.indexOf("botchat")).toBe(stops.indexOf("bot:scout") + 1)
  expect(stops.indexOf("child")).toBe(stops.indexOf("root") + 1)
  expect(ids({ ...input, sections: ["projects"] })).toContain("botchat")
})

test("a saved Recent filters nothing while an extension's row stands where the tabs were", () => {
  const input = recent([chat("old", { directory, updatedAt: 1_000, lastHumanAt: 1_000 })])
  expect(ids(input)).not.toContain("old")
  expect(ids({ ...input, top: () => ({ line: [{ text: "mine", fg: "text" }] }) })).toContain("old")
  expect(ids({ ...input, top: () => undefined })).not.toContain("old")
  // Only the real row decides: one that asks for the words or not is judged by what it is really told.
  expect(ids({ ...input, top: (model) => model.label ? { line: [{ text: "mine", fg: "text" }] } : undefined })).toContain("old")
  expect(ids({ ...input, top: (model) => model.label ? undefined : { line: [{ text: "mine", fg: "text" }] } })).not.toContain("old")
})

test("a busy home chat that Recent draws keeps the activity tick, and no tick runs once it rests", async () => {
  const dataDir = tempDir()
  writeSidebarTab(dataDir, true)
  const here = chat("here", { directory: "/work/project", lastHumanAt: Date.now() })
  const away = chat("athome", { directory: "/home/someone", lastHumanAt: Date.now() })
  let state: "generating" | "idle" = "generating"
  const timers = spyOn(globalThis, "setInterval"), cleared = spyOn(globalThis, "clearInterval")
  const alive = () => timers.mock.results.filter((made) => !cleared.mock.calls.some(([id]) => id === made.value)).length
  const open = async () => {
    const h = appHarness({ width: 140, height: 40, directory: "/work/project", sessionId: here.sessionId, dataDir, env: { HOME: "/home/someone" }, now: Date.now, profile: { sidebar: "shown", sidebarProjects: "all" },
      reply: (command) => command.type === "session.list" ? ({ ok: true, result: { sessions: [here, { ...away, state }] } }) as never : undefined })
    h.app.applySettings({ onboarded: true })
    for (let turn = 0; turn < 20; turn++) { await Bun.sleep(5); h.app.render() }
    return h
  }
  try {
    expect((await open()).text().join("\n")).toContain("athome")
    // The Recent row shows it at work, so its symbol keeps turning.
    expect(alive()).toBe(1)
    state = "idle"
    const before = alive()
    await open()
    expect(alive()).toBe(before)
  } finally { for (const made of timers.mock.results) clearInterval(made.value as ReturnType<typeof setInterval>); timers.mockRestore(); cleared.mockRestore() }
})
