import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { CommandInput, CommandReply } from "@mendcode/client"
import type { SessionSummary } from "@mendcode/protocol"
import { botsHidden, botsShown, customizeShowsBots } from "../src/ui/app/bots-gate"
import { probeBots } from "../src/ui/app/bots-probe"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { CLICK_GUARD_MS } from "../src/view/sidebar-window"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)
const reply = (result: unknown) => ({ ok: true, result }) as CommandReply
const MINUTE = 60_000
const BOT_FILE = "---\ndescription: A calm reviewer\nmode: primary\nbot:\n  shape: circle\n  color: success\n---\nYou review."

/** The app in /work/app with a bot `calm` that owns one chat, and a plain chat of the folder. */
function botApp({ agentFile = false, settings = {}, profile = {}, hermesHome, running = false, others = [] }: { agentFile?: boolean; settings?: Record<string, unknown>; profile?: Partial<TuiProfile>; hermesHome?: string; running?: boolean; others?: SessionSummary[] } = {}) {
  const current = ids("session")
  const chat = ids("session")
  const sessions: SessionSummary[] = [
    { sessionId: current, title: "Plain chat", directory: "/work/app", createdAt: NOW, updatedAt: NOW - MINUTE, lastSeq: 0, state: running ? "generating" : "idle", queued: 0 },
    { sessionId: chat, title: "Review the diff", directory: "/work/app", createdAt: NOW - 4 * 60 * MINUTE, updatedAt: NOW - 3 * 60 * MINUTE, lastSeq: 0, state: "idle", queued: 0, agent: "calm" },
    ...others,
  ]
  const report = { bots: [{ name: "calm", description: "A calm reviewer", identity: { shape: "circle", color: "success", origin: "mendcode" }, file: "/d/agents/calm.md", state: "idle", projects: [{ directory: "/work/app", state: "idle", sessions: [{ sessionId: chat, title: "Review the diff", status: "idle", updatedAt: NOW - 3 * 60 * MINUTE }] }] }], external: [], problems: [] }
  const dataDir = tempDir()
  const clock = { at: NOW }
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  if (agentFile) {
    mkdirSync(join(dataDir, "agents"), { recursive: true })
    writeFileSync(join(dataDir, "agents", "calm.md"), BOT_FILE)
  }
  const h = appHarness({ width: 120, height: 24, mode: "balanced", inspectProject: async () => ({ git: true }), now: () => clock.at, sessionId: current, dataDir, directory: "/work/app", ...(hermesHome ? { hermesHome } : {}), reply: (command: CommandInput) => {
    if (command.type === "session.list") return reply({ sessions: (command as { directory?: string }).directory ? sessions.filter((session) => session.directory === (command as { directory?: string }).directory) : sessions })
    if (command.type === "bot.list") return reply(report)
    if (command.type === "agents.list") return reply({ current: "build", agents: [], problems: [] })
    return undefined
  } } as never)
  h.app.applySettings(settings as never)
  conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
  return { ...h, clock, ids: { current, chat } }
}
type App = ReturnType<typeof botApp>
const sidebarText = (h: App) => h.text().map((row) => row.slice(0, SIDEBAR_WIDTH)).join("\n")
async function until(h: App, ready: () => boolean) {
  for (let turn = 0; turn < 100; turn++) {
    h.app.render()
    if (ready()) return
    await Bun.sleep(5)
  }
  throw new Error(`never ready:\n${h.text().join("\n")}`)
}

describe("bots are no longer experimental", () => {
  test("with no bot anywhere nothing about bots is asked or drawn", async () => {
    const h = botApp({ hermesHome: join(tempDir(), "no-hermes") })
    await h.app.start()
    await Bun.sleep(40)
    h.app.render()
    expect(h.sentOf("bot.list")).toHaveLength(0)
    expect(sidebarText(h)).not.toContain("Bots")
    expect(sidebarText(h)).not.toContain("New chat")
  })

  test("an agent file with a bot: block shows the Bots section with no setting at all", async () => {
    const h = botApp({ agentFile: true, hermesHome: join(tempDir(), "no-hermes") })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("Bots"))
    expect(h.sentOf("bot.list").length).toBeGreaterThan(0)
    expect(sidebarText(h)).toContain("calm")
  })

  test("a Hermes folder shows them too", async () => {
    const hermes = tempDir()
    const h = botApp({ hermesHome: hermes })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("Bots"))
  })

  test("experimental.bots: false hides them even when one exists, and so does a sidebar sections list without bots", async () => {
    const off = botApp({ agentFile: true, settings: { experimental: { bots: false } } })
    await off.app.start()
    await Bun.sleep(40)
    off.app.render()
    expect(off.sentOf("bot.list")).toHaveLength(0)
    expect(sidebarText(off)).not.toContain("Bots")
    const hidden = botApp({ agentFile: true, profile: { sidebarSections: "projects,sessions" } })
    await hidden.app.start()
    await Bun.sleep(40)
    hidden.app.render()
    expect(hidden.sentOf("bot.list")).toHaveLength(0)
    expect(sidebarText(hidden)).not.toContain("Bots")
  })

  test("the gate: hidden by the old false or by sections, shown once known or by the old true", () => {
    const base = { settingsNow: {}, tuiProfile: { sidebarLayout: "bots-first" as const, sidebarSections: "" } }
    expect(botsShown(base)).toBe(false)
    expect(botsShown({ ...base, botsKnown: true })).toBe(true)
    expect(botsShown({ ...base, settingsNow: { experimental: { bots: true } } })).toBe(true)
    expect(botsHidden({ ...base, settingsNow: { experimental: { bots: false } }, botsKnown: true })).toBe(true)
    expect(botsShown({ ...base, tuiProfile: { sidebarLayout: "bots-first", sidebarSections: "projects" }, botsKnown: true })).toBe(false)
    expect(botsShown({ ...base, tuiProfile: { sidebarLayout: "scratch", sidebarSections: "" }, botsKnown: true })).toBe(true)
  })

  test("/customize lists the bot rows for a bot found with no setting, a sections list or an extension's sections, and its keys reach them", async () => {
    const base = { settingsNow: {}, tuiProfile: { sidebarLayout: "bots-first" as const, sidebarSections: "" } }
    expect(customizeShowsBots(base, false)).toBe(false)
    expect(customizeShowsBots({ ...base, botsKnown: true }, false)).toBe(true)
    expect(customizeShowsBots({ ...base, tuiProfile: { sidebarLayout: "bots-first", sidebarSections: "projects" } }, false)).toBe(true)
    expect(customizeShowsBots(base, true)).toBe(true)
    const h = botApp({ agentFile: true, hermesHome: join(tempDir(), "no-hermes") })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("Bots"))
    await h.type("/customize\r")
    await h.type("/")
    await h.type("Sidebar sections")
    await h.type("\r")
    h.app.render()
    expect(h.text().find((row) => row.includes("Sidebar sections"))).toMatch(/›|▸|>/)
  })

  test("the probe finds a bot file, a Hermes folder, and nothing otherwise", async () => {
    const data = tempDir()
    expect(await probeBots({ dataDir: data })).toBe(false)
    mkdirSync(join(data, "agents"), { recursive: true })
    writeFileSync(join(data, "agents", "plain.md"), "---\ndescription: Not a bot\n---\nPlain.")
    expect(await probeBots({ dataDir: data })).toBe(false)
    writeFileSync(join(data, "agents", "calm.md"), BOT_FILE)
    expect(await probeBots({ dataDir: data })).toBe(true)
    expect(await probeBots({ dataDir: tempDir(), hermesHome: tempDir() })).toBe(true)
    expect(await probeBots({ dataDir: tempDir(), hermesHome: join(tempDir(), "missing") })).toBe(false)
  })

  test("/bot works with no setting and no bot yet", async () => {
    const h = botApp({ hermesHome: join(tempDir(), "no-hermes") })
    await h.type("/bot list\r")
    expect(h.sentOf("bot.list").length).toBeGreaterThan(0)
  })
})

describe("the Sessions page lists bot chats under their bot", () => {
  test("all projects groups a bot's chats as Bots, this folder keeps them in the folder, and the bot's name finds them", async () => {
    const elsewhere = ids("session")
    const h = botApp({ agentFile: true, others: [{ sessionId: elsewhere, title: "Other project chat", directory: "/other/api", createdAt: NOW, updatedAt: NOW - 3 * MINUTE, lastSeq: 0, state: "idle", queued: 0 }] })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("Bots"))
    await h.type("/sessions\r")
    const page = () => h.text().map((row) => row.slice(SIDEBAR_WIDTH)).join("\n")
    expect(page()).toContain("Active · /work/app")
    expect(page()).not.toContain("Bots · calm")
    await h.type("\x0c")
    expect(page()).toContain("Bots · calm (1)")
    expect(page()).toContain("Active · /work/app (1)")
    expect(page()).toContain("Other project chat")
    await h.type("calm")
    expect(page()).toContain("Review the diff")
    expect(page()).not.toContain("Plain chat")
  })
})

describe("the sidebar's New chat button and working chip", () => {
  test("New chat is a filled button; the plain row stays one setting away", async () => {
    const h = botApp({ agentFile: true })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("New chat"))
    expect(sidebarText(h)).toContain(" + New chat ")
    const row = botApp({ agentFile: true, profile: { sidebarNewChat: "row" } })
    await row.app.start()
    await until(row, () => sidebarText(row).includes("New chat…"))
  })

  test("a chip counts the sessions working now, only when some work; a click or w shows just those, and the same again gives the list back", async () => {
    const quiet = botApp({ agentFile: true })
    await quiet.app.start()
    await until(quiet, () => sidebarText(quiet).includes("New chat"))
    expect(sidebarText(quiet).split("\n").find((row) => row.includes("New chat"))).not.toMatch(/\d\s*│$/)
    const busy = botApp({ agentFile: true, running: true })
    await busy.app.start()
    await until(busy, () => /New chat.* 1\s*│/.test(sidebarText(busy)))
    const row = busy.text().findIndex((line) => line.includes("New chat"))
    const col = busy.text()[row]!.indexOf("1", busy.text()[row]!.indexOf("New chat"))
    // The list has stood still longer than the click guard, as it has by the time a hand reaches it.
    busy.clock.at += CLICK_GUARD_MS + 50
    busy.app.render()
    await busy.type(`\x1b[<0;${col + 1};${row + 1}M`)
    await until(busy, () => sidebarText(busy).includes("Plain chat"))
    expect(sidebarText(busy)).not.toContain("Review the diff")
    // The same chip flips it back: the view is a switch, not a search to leave with Esc.
    busy.clock.at += CLICK_GUARD_MS + 50
    busy.app.render()
    const again = busy.text().findIndex((line) => line.includes("New chat"))
    await busy.type(`\x1b[<0;${col + 1};${again + 1}M`)
    await until(busy, () => sidebarText(busy).includes("Review the diff") || sidebarText(busy).includes("Bots"))
    // The keyboard: the list takes focus with the arrow toward it, then w.
    await busy.type("\x1b[D")
    await busy.type("w")
    await until(busy, () => !sidebarText(busy).includes("Review the diff"))
    await busy.type("w")
    await until(busy, () => sidebarText(busy).includes("Review the diff") || sidebarText(busy).includes("Bots"))
  })

  test("sidebarWorking off leaves the button alone", async () => {
    const h = botApp({ agentFile: true, running: true, profile: { sidebarWorking: false } })
    await h.app.start()
    await until(h, () => sidebarText(h).includes("New chat"))
    expect(sidebarText(h).split("\n").find((row) => row.includes("New chat"))).not.toMatch(/\d\s*│$/)
  })
})
