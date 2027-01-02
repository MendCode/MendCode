import { afterAll, expect, test } from "bun:test"
import * as fs from "node:fs"
import { join } from "node:path"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { appHarness, cleanTemps, conversation, ids, NOW, plain, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)

const sidebarTabPath = (dir: string) => join(dir, "tui", "sidebar-tab.json")

function folder() {
  const dir = tempDir()
  writeTuiProfile(dir, { ...DEFAULT_TUI_PROFILE, sidebarTabStyle: "open" })
  return dir
}

async function start(dataDir: string, tab: "All" | "Recent") {
  const sessionId = ids("session")
  const directory = "/srv/app"
  const base = { directory, createdAt: NOW, updatedAt: NOW, lastSeq: 9, state: "idle", queued: 0 }
  const sessions = [
    { ...base, sessionId, title: "Open chat" },
    { ...base, sessionId: ids("session"), title: "Idle chat" },
    { ...base, sessionId: ids("session"), directory: "/srv/api", title: "Working chat", state: "generating" },
  ]
  let clock = NOW
  const h = appHarness({ width: 120, height: 30, mode: "balanced", sessionId, dataDir, directory, now: () => clock,
    inspectProject: async () => ({ git: true }), reply: (command) => {
      if (command.type === "session.list") return { ok: true, result: { sessions } }
      if (command.type === "bot.list") return { ok: true, result: { bots: [], external: [], problems: [] } }
      return undefined
    } })
  h.app.applySettings({ experimental: { bots: true } })
  conversation(sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
  const side = () => h.text().map(row => row.slice(0, SIDEBAR_WIDTH)).join("\n")
  for (let turn = 0; turn < 80; turn++) {
    h.app.render()
    if (side().includes("Working chat")) break
    await Bun.sleep(5)
  }
  const first = h.frames.flat().find(row => /All.*Recent.*Search/.test(plain(row).slice(0, SIDEBAR_WIDTH)))
  expect(first?.find(span => span.fg === "primary")?.text).toContain(tab)
  expect(side()).toContain("Working chat")
  expect(side().includes("Idle chat")).toBe(tab === "All")
  const click = async (label: string) => {
    clock += 1000
    const rows = side().split("\n")
    const y = rows.findIndex(row => row.includes(label))
    const x = rows[y]!.indexOf(label)
    await h.type(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`)
  }
  return { ...h, side, click, tab: async () => { clock += 1000; await h.type("\t") } }
}

function snapshot(file: string) {
  const { ino, mtimeMs, ctimeMs } = fs.statSync(file)
  return { ino, mtimeMs, ctimeMs, text: fs.readFileSync(file, "utf8") }
}

test("the first list in another session opens on the last tab", async () => {
  const dir = folder()
  const profile = join(dir, "tui", "profile.json")
  const before = snapshot(profile)
  const h = await start(dir, "All")
  await h.tab()
  expect(h.side()).not.toContain("Idle chat")
  const next = await start(dir, "Recent")
  await next.tab()
  expect(next.side()).toContain("esc back")
  await next.type("\x1b")
  await next.click("All")
  h.app.render()
  expect(snapshot(sidebarTabPath(dir)).text).toBe('{"tab":"all"}\n')
  const last = await start(dir, "All")
  await last.type("\x1b[D")
  await last.tab()
  expect(snapshot(sidebarTabPath(dir)).text).toBe('{"tab":"recent"}\n')
  expect(snapshot(profile)).toEqual(before)
  await start(folder(), "All")
})

for (const tab of ["All", "Recent"] as const) test(`Search leaves ${tab} saved until Tab chooses All`, async () => {
  const dir = folder()
  const file = sidebarTabPath(dir)
  fs.writeFileSync(file, JSON.stringify({ tab: tab.toLowerCase(), extra: true }))
  const before = snapshot(file)
  const h = await start(dir, tab)
  await h.type("\x1b[D")
  await h.type("/")
  await h.type("idle")
  expect(h.side()).toContain("/ idle")
  const next = await start(dir, tab)
  expect(next.side()).not.toContain("/ idle")
  await h.type("\x1b")
  expect(snapshot(file)).toEqual(before)
  await h.type("/")
  await h.tab()
  expect(snapshot(file).text).toBe('{"tab":"all"}\n')
  await start(dir, "All")
})

test("the Active filter does not choose a tab", async () => {
  const { readSidebarTab, writeSidebarTab } = await import("../src/ui/app/sidebar-tab")
  const dir = folder()
  writeSidebarTab(dir, true)
  const h = await start(dir, "Recent")
  await h.type("\x1b[D")
  await h.type("w")
  expect(readSidebarTab(dir)).toBe(true)
})

test("missing and invalid preferences default to All without repair", async () => {
  const { readSidebarTab, writeSidebarTab } = await import("../src/ui/app/sidebar-tab")
  const dir = tempDir()
  const file = sidebarTabPath(dir)
  expect(readSidebarTab(dir)).toBe(false)
  expect(fs.existsSync(join(dir, "tui"))).toBe(false)
  expect(writeSidebarTab(dir, true)).toEqual({ ok: true })
  fs.writeFileSync(`${file}.other.tmp`, "{")
  expect(readSidebarTab(dir)).toBe(true)
  expect(fs.existsSync(join(dir, "tui", "profile.json"))).toBe(false)
  for (const text of ["", "{", "null", "[]", "{}", '{"tab":true}', '{"tab":"search"}', '{"tab":"other"}', '{"tab":"all"}']) {
    fs.writeFileSync(file, text)
    expect(readSidebarTab(dir)).toBe(false)
    expect(snapshot(file).text).toBe(text)
  }
  for (const absent of [undefined, ""]) {
    expect(readSidebarTab(absent)).toBe(false)
    expect(writeSidebarTab(absent, true)).toEqual({ ok: true })
    expect(fs.existsSync(sidebarTabPath(""))).toBe(false)
  }
})

test("a failed save keeps the selection and the next click retries it", async () => {
  const { readSidebarTab, writeSidebarTab } = await import("../src/ui/app/sidebar-tab")
  const dir = tempDir()
  const tui = join(dir, "tui")
  fs.writeFileSync(tui, "blocked")
  const result = writeSidebarTab(dir, true)
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error).toContain(`[TUI]: could not save ${sidebarTabPath(dir)}:`)
  const h = await start(dir, "All")
  await h.tab()
  expect(h.side()).not.toContain("Idle chat")
  fs.unlinkSync(tui)
  await h.click("Recent")
  expect(readSidebarTab(dir)).toBe(true)
})

test("a failed rename leaves the destination and removes the temporary file", async () => {
  const { writeSidebarTab } = await import("../src/ui/app/sidebar-tab")
  const dir = tempDir()
  const file = sidebarTabPath(dir)
  fs.mkdirSync(file, { recursive: true })
  expect(writeSidebarTab(dir, true).ok).toBe(false)
  expect(fs.statSync(file).isDirectory()).toBe(true)
  expect(fs.readdirSync(join(dir, "tui"))).toEqual(["sidebar-tab.json"])
})
