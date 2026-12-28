import { afterEach, expect, test } from "bun:test"
import { mkdirSync, unlinkSync } from "node:fs"
import type { BotInfo, SessionId } from "@mendcode/protocol"
import { externalActivityId, multiStops, placeId, renderMultiSidebar, type MultiInput, type MultiSession } from "../src/view/sidebar-multi"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { DEFAULT_TUI_PROFILE, readTuiProfile, tuiProfilePath, writeTuiProfile } from "../src/view/tui-profile"
import { appHarness, scratch } from "./extensions-harness"
import { plain } from "./session-ui-harness"

const now = 1_800_000_000_000
const directory = "/srv/app"
const chat = (id: string, over: Partial<MultiSession> = {}): MultiSession => ({ sessionId: id as SessionId, title: id, directory, updatedAt: now - 90 * 86_400_000, state: "idle", queued: 0, lastSeq: 9, ...over })
const base: MultiInput = { sessions: [], current: "open", directory, focused: false, height: 40, now, sections: ["projects", "bots"], scope: "all", icons: false, open: new Map(), activeOnly: true, previewCount: 1, recentDays: 1 }
const buttons = ["new:", "button:active"]
const text = (input: MultiInput) => renderMultiSidebar(input).rows.map(plain).join("\n")

test("old work, all kinds of requests and the current chat survive the preview; recent idle chats do not", () => {
  const sessions = [chat("open"), chat("idle", { updatedAt: now }), chat("work", { state: "generating" }), chat("approval", { state: "waiting_approval" }), chat("question", { state: "waiting_approval", pendingKind: "question" }), chat("plan", { state: "waiting_approval", pendingKind: "plan" })]
  const input = { ...base, sessions }
  const stops = multiStops(input)
  expect(stops.sort()).toEqual([...buttons, `group:${directory}`, "open", "work", "approval", "question", "plan"].sort())
  expect(text(input)).toContain("Active 4")
  expect(multiStops({ ...input, sections: ["sessions"] })).not.toContain("idle")
  expect(multiStops({ ...input, activeOnly: false, expanded: new Set([directory]) })).toContain("idle")
  expect(multiStops({ ...base, sessions: [chat("idle")] })).toEqual(buttons)
})

test("la barra tranquila muestra el estado sin punto suelto y pliega bots inactivos", () => {
  const bot: BotInfo = { name: "mendoverlord", state: "idle", identity: { origin: "mendcode" }, file: `${directory}/bot.md`, description: "", projects: [] }
  const input: MultiInput = { ...base, style: "quiet", activeOnly: false, sessions: [chat("old", { agent: bot.name })], bots: { bots: [bot], external: [], problems: [] } }
  expect(multiStops(input)).not.toContain("old")
  expect(multiStops({ ...input, unread: ["old"] })).toContain("old")
  expect(text({ ...input, bots: { bots: [{ ...bot, state: "working" }], external: [], problems: [] } })).toMatch(/mendoverlord +working/)
})

test("Active cuenta desde la respuesta aunque la última visita fuera anterior", () => {
  const session = chat("done", { lastHumanAt: now - 900_000, updatedAt: now - 120_000 })
  const input = { ...base, sessions: [session] }
  expect(multiStops(input)).toContain("done")
  const expires = session.updatedAt + 3_600_000
  expect(multiStops({ ...input, now: expires - 1_000 })).toContain("done")
  expect(multiStops({ ...input, now: expires })).not.toContain("done")
  expect(multiStops({ ...input, now: expires, unread: ["done"] })).toContain("done")
})

test("Recent after a restart, with no visits yet, keeps the chats a person wrote in within a day", () => {
  const bot: BotInfo = { name: "scout", state: "idle", identity: { origin: "mendcode" }, file: "bot.md", description: "", projects: [] }
  const input: MultiInput = { ...base, activeOnly: false, tabStyle: "lines", recent: true, bots: { bots: [bot], external: [], problems: [] },
    sessions: [chat("open"), chat("wrote", { lastHumanAt: now - 86_399_999 }), chat("botchat", { agent: "scout", lastHumanAt: now - 7_200_000 }), chat("yesterday", { lastHumanAt: now - 86_400_000, updatedAt: now }), chat("agents", { updatedAt: now })] }
  const ids = multiStops(input)
  for (const id of ["open", "wrote", "botchat"]) expect(ids).toContain(id)
  for (const id of ["yesterday", "agents"]) expect(ids).not.toContain(id)
  // Another machine's clock can run ahead: its time says nothing here, and a visit still counts.
  const ahead = { ...input, sessions: [chat("ahead", { lastHumanAt: now + 60_000 })] }
  expect(multiStops(ahead)).not.toContain("ahead")
  expect(multiStops({ ...ahead, visits: new Map([["ahead", { at: now - 1_000, updatedAt: now }]]) })).toContain("ahead")
  expect(renderMultiSidebar(input).hits.map(hit => hit.id)).toEqual(ids)
})

test("Recent expires read chats at one day, not on a background update, and keeps work and unread replies", () => {
  const input: MultiInput = { ...base, activeOnly: false, tabStyle: "lines", recent: true, unread: ["unread"],
    sessions: [chat("open"), chat("work", { state: "generating" }), chat("unread"), chat("seen"), chat("expired", { lastHumanAt: now - 90_000_000, updatedAt: now })],
    visits: new Map([["seen", { at: now - 86_399_999, updatedAt: now }], ["expired", { at: now - 86_400_000, updatedAt: now }]]) }
  const ids = multiStops(input)
  expect(ids.slice(3).sort()).toEqual([`group:${directory}`, "open", "seen", "unread", "work"])
  expect(renderMultiSidebar(input).hits.map(hit => hit.id)).toEqual(ids)
  expect(multiStops({ ...input, now: now + 1 })).not.toContain("seen")
})

test("Recent separates the bot's chat from ordinary work in the same folder", () => {
  const bot: BotInfo = { name: "scout", state: "idle", identity: { origin: "mendcode", shape: "diamond" }, file: "bot.md", description: "", projects: [] }
  const input: MultiInput = { ...base, activeOnly: false, tabStyle: "lines", recent: true, sections: ["bots", "projects"], bots: { bots: [bot], external: [], problems: [] }, sessions: [chat("open"), chat("busy", { agent: "scout", state: "generating" }), chat("stale", { agent: "scout" })] }
  expect(text(input)).toMatch(/Bots[\s\S]*◆\s+scout[\s\S]*busy[\s\S]*Projects[\s\S]*app[\s\S]*open/)
  expect(text(input)).not.toContain("stale")
  expect(multiStops(input)).toEqual(renderMultiSidebar(input).hits.map(hit => hit.id))
})

test("Active keeps visited chats for one hour and unread replies without expiry", () => {
  const input = { ...base, sessions: [chat("read")], visits: new Map([["read", { at: now - 3_599_999, updatedAt: now }]]) }
  expect(multiStops(input)).toContain("read")
  expect(multiStops({ ...input, now: now + 1 })).not.toContain("read")
  expect(multiStops({ ...input, now: now + 1, unread: ["read"] })).toContain("read")
})

test("Active conserva las respuestas sin leer sin contarlas como trabajo", () => {
  const bot: BotInfo = { name: "helper", state: "idle", identity: { origin: "mendcode" }, file: `${directory}/helper.md`, description: "", projects: [] }
  const sessions = [chat("work", { state: "generating" }), chat("reply"), chat("botreply", { agent: bot.name }), chat("read")]
  const input: MultiInput = { ...base, sessions, unread: ["reply", "botreply"], bots: { bots: [bot], external: [], problems: [] } }
  expect(multiStops(input).sort()).toEqual([...buttons, `group:${directory}`, "work", "reply", "bot:helper", "botreply"].sort())
  expect(text(input)).toContain("Active 1")
  expect(multiStops({ ...input, unread: [] })).toEqual([...buttons, `group:${directory}`, "work"])
})

test("only the active branch keeps a family visible; a folded parent still indicates its child's work", () => {
  const root = chat("root")
  const child = chat("child", { launchedBy: root.sessionId })
  const task = chat("task", { parentId: child.sessionId, state: "generating" })
  const input = { ...base, sessions: [root, child, task, chat("sibling", { launchedBy: root.sessionId })] }
  expect(multiStops(input)).toEqual([...buttons, `group:${directory}`, "root", "child"])
  expect(multiStops(input)).not.toContain("task")
  const folded = { ...input, open: new Map([["family:root", false]]) }
  expect(multiStops(folded)).toEqual([...buttons, `group:${directory}`, "root"])
  expect(text(folded)).toContain("1 active")
  expect(multiStops({ ...input, sessions: [root, child, { ...task, state: "idle" }] })).toEqual(buttons)
})

test("idle teams and finished activity disappear, not live app rows or a bot's current chat", () => {
  const bot = (name: string, state: BotInfo["state"]): BotInfo => ({ name, state, identity: { origin: "mendcode" }, file: `${directory}/${name}.md`, description: "", projects: [] })
  const external = { origin: "acme", id: "live", name: "Live", state: "idle" as const, activity: [{ id: "run", title: "Running task" }], recent: [{ id: "done", title: "Finished task", activeAt: now }] }
  const input: MultiInput = { ...base, sessions: [chat("open", { agent: "current" })], bots: {
    bots: [...Array.from({ length: 100 }, (_, n) => bot(`idle-${n}`, "idle")), bot("current", "idle"), bot("busy", "working"), bot("ask", "waiting")],
    external: [external, { origin: "acme", id: "other", name: "Other", state: "idle", doing: { title: "Live action" } }, { origin: "empty", id: "old", name: "Old", state: "idle", recent: external.recent }], problems: [],
  } }
  expect(multiStops(input)).toEqual([...buttons, "bot:current", "open", "bot:busy", "bot:ask", "xgroup:acme", externalActivityId(external, "run")])
  expect(text(input)).toContain("Live action")
  expect(text(input)).toContain("2 active")
  expect(text(input)).not.toContain("Finished task")
  expect(multiStops({ ...input, activeOnly: false })).toContain("bot:idle-99")
})

test("Tuck and Later keep idle rows; undo returns the current chat to its project", () => {
  const current = chat("open")
  for (const place of ["tucked", "later"] as const) {
    const away = place === "tucked" ? { ...current, archivedAt: now } : { ...current, later: { until: now + 60000 } }
    const id = placeId(place)
    const input = { ...base, sessions: [away], open: new Map([[id, true]]), places: { [place]: { count: 2, rows: [away, chat("idle")] } } }
    expect(multiStops(input)).toEqual([...buttons, id, "open", "idle"])
    expect(multiStops({ ...input, places: {}, sessions: [current] })).toEqual([...buttons, `group:${directory}`, "open"])
  }
})

const cleanup: Array<() => void> = []
afterEach(() => { for (const remove of cleanup.splice(0)) remove() })
async function screen(previous?: ReturnType<typeof scratch>) {
  const layout = previous ?? scratch()
  if (!previous) {
    cleanup.push(layout.cleanup)
    writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, sidebarProjects: "all", sidebarButtons: "newChat,active|dot|Active" })
  }
  const sessionId = "ses_aaaaaaaaaaaaaaaaaaaaaaaaaa" as SessionId
  const sessions = [chat(sessionId, { title: "Current" }), chat("ses_bbbbbbbbbbbbbbbbbbbbbbbbbb", { title: "Idle notes" })].map((s, i) => ({ ...s, directory: layout.project, createdAt: now - 5000, updatedAt: now - i * 1000 }))
  const h = await appHarness({ width: 140, height: 40, sessionId, directory: layout.project, dataDir: layout.dataDir, now: () => now,
    reply: (command) => command.type === "session.list" ? { ok: true, result: { sessions } } : undefined,
  })
  await h.start({ onboarded: true, tier: "full", reducedMotion: true })
  h.message("hello", "hi")
  const side = () => h.rows().map((row) => row.slice(0, SIDEBAR_WIDTH)).join("\n")
  await Bun.sleep(30)
  h.app.render()
  const click = async (word: string, offset = 0) => {
    const row = h.rows().findIndex((line) => line.includes("New chat"))
    const col = h.rows()[row]!.indexOf(word) + offset
    await h.type(`\x1b[<0;${col + 1};${row + 1}M`)
  }
  return { ...h, layout, side, click, saved: () => readTuiProfile(layout.dataDir).sidebarActiveOnly }
}

test("a gap does nothing; clicking Active preserves the draft and the saved selection survives reload", async () => {
  const h = await screen()
  expect(h.side()).toContain("Idle notes")
  await h.type("draft text")
  await h.click("New chat", 11)
  expect(h.saved()).toBe(false)
  await h.click("Active")
  expect(h.saved()).toBe(true)
  expect(h.text()).toContain("draft text")
  expect(h.side()).not.toContain("Idle notes")
  const again = await screen(h.layout)
  expect(again.side()).toContain("Current")
  expect(again.side()).not.toContain("Idle notes")
})

test("arrows and Enter toggle held rows immediately; search and Esc leave Active intact; w flips once per press", async () => {
  const h = await screen()
  await h.type("\x1b[D")
  await h.type("\x1b[A")
  await h.type("\x1b[A")
  await h.type("\r")
  expect(h.saved()).toBe(true)
  expect(h.side()).not.toContain("Idle notes")
  await h.type("/")
  for (const key of "notes") await h.type(key)
  expect(h.side()).toContain("Idle notes")
  await h.type("\x1b")
  expect(h.side()).not.toContain("Idle notes")
  await h.type("w")
  expect(h.side()).toContain("Idle notes")
  await h.type("w")
  expect(h.side()).not.toContain("Idle notes")
  expect(h.saved()).toBe(true)
})

test("w on a chat that leaves the list moves the keyboard to the open one, and Enter does not press New chat", async () => {
  const h = await screen()
  await h.type("\x1b[D")
  await h.type("\x1b[B")
  await h.type("w")
  expect(h.side()).not.toContain("Idle notes")
  await h.type("\r")
  expect(h.text()).not.toContain("Go to")
  expect(h.side()).toContain("Current")
})

test("a failed profile write reports the error rather than claiming the selection was saved", async () => {
  const h = await screen()
  const file = tuiProfilePath(h.layout.dataDir)
  unlinkSync(file)
  mkdirSync(file)
  await h.type("\x1b[D")
  await h.type("w")
  expect(h.text()).toContain("could not save")
  expect(h.saved()).toBe(false)
})
