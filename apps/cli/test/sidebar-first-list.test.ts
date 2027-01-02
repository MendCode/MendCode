import { afterAll, describe, expect, test } from "bun:test"
import type { CommandReply } from "@mendcode/client"
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)
const file = (dir: string) => join(dir, "tui", "sidebar-copy.json")
const reply = (result: unknown) => ({ ok: true, result }) as CommandReply
const chat = { sessionId: ids("session"), title: "Project note", directory: "/srv/app", createdAt: NOW, updatedAt: NOW, lastHumanAt: NOW, lastSeq: 8, state: "waiting_approval", queued: 2, draft: "private-sentinel" }
const member = { sessionId: ids("session"), title: "Bot note", status: "running", updatedAt: NOW }
const report = { bots: [{ name: "review", identity: { origin: "mendcode" }, description: "private-sentinel", file: "", state: "working", projects: [{ directory: chat.directory, state: "working", sessions: [member] }] }], external: [], problems: [] }
const empty = { bots: [], external: [], problems: [] }

function start(dir: string, profile: Partial<TuiProfile> = {}, remote = false) {
  writeTuiProfile(dir, { ...DEFAULT_TUI_PROFILE, sidebarStyle: "classic", sidebarProjects: "all", ...profile })
  const clock = { at: NOW }
  const bots = Promise.withResolvers<CommandReply>()
  const projects = Promise.withResolvers<CommandReply>()
  const local = Promise.withResolvers<CommandReply>()
  const next = Promise.withResolvers<CommandReply>()
  let asked = false
  const typed = Promise.withResolvers<CommandReply>()
  const h = appHarness({ width: 120, height: 40, mode: "balanced", dataDir: dir, directory: "/srv/acme", now: () => clock.at,
    ...(remote ? { remote: { host: "example.com", readOnly: true } } : {}),
    inspectProject: async () => ({ git: true }), reply: (command) => {
      if (command.type === "bot.list") return bots.promise
      if (command.type === "session.list") {
        if (profile.sidebarProjects === "folder" && "directory" in command && command.directory === "/srv/acme" && "archived" in command) return local.promise
        if ("typed" in command && command.typed) return typed.promise
        if ("families" in command && command.families) {
          if (asked) return next.promise
          asked = true
          return projects.promise
        }
        return reply({ sessions: [] })
      }
      return undefined
    } })
  h.app.applySettings({ experimental: { bots: true } })
  conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show", "Done")
  const text = () => { h.app.render(); return h.text().map((line) => line.slice(0, 37)).join("\n") }
  const asks = () => h.sentOf("session.list").filter((c) => "typed" in c || "families" in c)
  return { ...h, bots, projects, local, next, typed, clock, text, asks }
}

async function first(h: ReturnType<typeof start>) {
  await h.app.onInput("a")
  h.app.render()
  await import("../src/ui/app/sidebar-bots")
  await Bun.sleep(0)
  return h.text()
}

test("the first list asks while typing and shows loading until a real empty answer", async () => {
  const h = start(tempDir())
  await first(h)
  expect(h.asks()).toHaveLength(2)
  expect(h.text()).toContain("loading")
  h.projects.resolve(reply({ sessions: [] }))
  h.typed.resolve(reply({ sessions: [] }))
  h.bots.resolve(reply(empty))
  await Bun.sleep(0)
  expect(h.text()).toContain("No sessions yet")
})

async function saved(dir: string, contains: string) {
  for (let i = 0; i < 100; i++) {
    if (existsSync(file(dir)) && readFileSync(file(dir), "utf8").includes(contains)) return
    await Bun.sleep(2)
  }
  throw new Error("sidebar copy did not settle")
}

function seed() {
  const dir = tempDir()
  const rows = [
    { name: "review" },
    { sessionId: member.sessionId, title: member.title, directory: chat.directory, createdAt: NOW, updatedAt: NOW, host: "review" },
    { sessionId: chat.sessionId, title: chat.title, directory: chat.directory, createdAt: NOW, updatedAt: NOW, lastHumanAt: NOW },
  ]
  mkdirSync(join(dir, "tui"), { recursive: true })
  writeFileSync(file(dir), JSON.stringify({ version: 1, rows }) + "\n", { mode: 0o600 })
  return dir
}

async function freshCopy() {
  const dir = tempDir()
  const h = start(dir)
  await first(h)
  expect(h.asks()).toHaveLength(2)
  h.bots.resolve(reply(report))
  h.typed.resolve(reply({ sessions: [] }))
  h.projects.resolve(reply({ sessions: [chat, { ...chat, sessionId: ids("session"), title: "Tucked", archivedAt: NOW }] }))
  await saved(dir, chat.title)
  return dir
}

test("both groups draw idle before either answer; the first good section replaces only its own rows", async () => {
  const dir = await freshCopy()
  const raw = readFileSync(file(dir), "utf8")
  expect(raw).not.toMatch(/private-sentinel|running|working|waiting|queued|Tucked/)
  expect(statSync(file(dir)).mode & 0o777).toBe(0o600)
  const h = start(dir)
  const frame = await first(h)
  expect(frame).toContain(chat.title)
  expect(frame).toContain(member.title)
  expect(frame).toContain("review")
  expect(frame).not.toMatch(/working|waiting/)
  for (const delay of [370, 800]) {
    h.clock.at = NOW + delay
    expect(h.text()).toContain(chat.title)
    expect(h.sentOf("bot.list")).toHaveLength(1)
    expect(h.asks()).toHaveLength(2)
  }
  await h.app.onInput("\x1b[<35;5;5M")
  h.typed.resolve(reply({ sessions: [] }))
  h.projects.resolve(reply({ sessions: [{ ...chat, title: "Renamed" }] }))
  await Bun.sleep(0)
  expect(h.text()).toContain("Renamed")
  expect(h.text()).not.toContain(chat.title)
  expect(h.text()).toContain(member.title)
  h.bots.resolve(reply(empty))
  await Bun.sleep(0)
  expect(h.text()).not.toContain(member.title)
  await saved(dir, "Renamed")
})

test("a removed chat stays gone through a stale reply and a fresh empty list clears the copy", async () => {
  const dir = seed()
  const h = start(dir)
  await first(h)
  h.bots.resolve(reply(empty))
  await Bun.sleep(0)
  expect(h.text()).not.toContain(member.title)
  expect(h.text()).toContain(chat.title)
  h.app.onGlobal({ type: "session.removed", gseq: 1, at: NOW, sessionId: chat.sessionId } as never)
  expect(h.text()).not.toContain(chat.title)
  h.typed.resolve(reply({ sessions: [] }))
  h.projects.resolve(reply({ sessions: [chat] }))
  await saved(dir, '"rows":[]')
  expect(h.text()).not.toContain(chat.title)
  expect(await first(start(dir))).toContain("loading")
})

test("`n` on a saved bot chat asks the bot, even before the bot list has answered", async () => {
  const h = start(seed())
  await first(h)
  await h.app.onInput("\x7f")
  await h.app.onInput("\x1b[D")
  for (let i = 0; i < 12 && !/› .*Bot note/.test(h.text()); i++) await h.app.onInput("\x1b[B")
  expect(h.text()).toMatch(/› .*Bot note/)
  void h.app.onInput("n")
  await Bun.sleep(0)
  expect(h.sentOf("session.create")).toHaveLength(0)
  h.bots.resolve(reply(report))
  const screen = () => { h.app.render(); return h.frames.length ? h.text() : "" }
  for (let i = 0; i < 40 && !screen().includes("Chat with"); i++) await Bun.sleep(5)
  expect(screen()).toContain("Chat with")
  expect(h.sentOf("session.create")).toHaveLength(0)
})

test("a chat deleted elsewhere leaves the saved list too", async () => {
  const dir = await freshCopy()
  const open = start(dir)
  await first(open)
  open.bots.resolve(reply(report))
  open.typed.resolve(reply({ sessions: [] }))
  open.projects.resolve(reply({ sessions: [chat] }))
  await Bun.sleep(10)
  open.app.onGlobal({ type: "session.removed", gseq: 1, at: NOW, sessionId: chat.sessionId } as never)
  for (let i = 0; i < 100 && readFileSync(file(dir), "utf8").includes(chat.title); i++) await Bun.sleep(2)
  expect(readFileSync(file(dir), "utf8")).not.toContain(chat.title)
})

test("a bot chat deleted with the sidebar hidden leaves the saved list too", async () => {
  const dir = await freshCopy()
  const open = start(dir)
  await first(open)
  open.bots.resolve(reply(report))
  open.typed.resolve(reply({ sessions: [] }))
  open.projects.resolve(reply({ sessions: [chat] }))
  await Bun.sleep(10)
  open.size.width = 60
  open.app.render()
  open.app.onGlobal({ type: "session.removed", gseq: 1, at: NOW, sessionId: member.sessionId } as never)
  for (let i = 0; i < 100 && readFileSync(file(dir), "utf8").includes(member.title); i++) await Bun.sleep(2)
  const left = readFileSync(file(dir), "utf8")
  expect(left).not.toContain(member.title)
  expect(left).toContain(chat.title)
})

test("failed pagination keeps the copy; retries, unlike first requests, wait for quiet", async () => {
  const dir = seed()
  const h = start(dir)
  expect(await first(h)).toContain(chat.title)
  h.bots.resolve(reply(empty))
  h.projects.resolve(reply({ sessions: [] }))
  h.typed.reject(new Error("offline"))
  await Bun.sleep(0)
  expect(h.text()).toContain(chat.title)
  h.clock.at += 5000
  await h.app.onInput("a")
  h.clock.at += 399
  h.text()
  expect(h.asks()).toHaveLength(2)
  h.clock.at++
  h.text()
  expect(h.asks()).toHaveLength(4)
  expect(readFileSync(file(dir), "utf8")).toContain(member.title)
})

test("remote, hidden and other data directories never show local rows", async () => {
  const dir = seed()
  expect(await first(start(dir, {}, true))).not.toContain(chat.title)
  expect(await first(start(dir, { sidebarHiddenProjects: [chat.directory] }))).not.toContain(chat.title)
  expect(await first(start(tempDir()))).not.toContain(chat.title)
  const hidden = start(dir, { sidebar: "hidden" })
  await first(hidden)
  expect(hidden.asks()).toHaveLength(0)
})

test("a push moves a copied chat to Later or the archive even if the reply still lists it", async () => {
  const dir = seed()
  for (const away of [{ later: { until: NOW + 60000 } }, { archivedAt: NOW }]) {
    const h = start(dir)
    expect(await first(h)).toContain(chat.title)
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: NOW, sessionId: chat.sessionId, directory: chat.directory, title: chat.title, state: "idle", updatedAt: NOW, ...away } as never)
    expect(h.text()).not.toContain(chat.title)
    h.typed.resolve(reply({ sessions: [] }))
    h.projects.resolve(reply({ sessions: [chat] }))
    await Bun.sleep(0)
    expect(h.text()).not.toContain(chat.title)
  }
})

test("a rejected main query and an unfinished or stale bot list leave the last good bytes alone", async () => {
  const dir = seed()
  const inode = statSync(file(dir)).ino
  for (const answer of [undefined, { ...empty, refreshing: true }, { ...empty, problems: [{ file: "connector:acme", message: "offline" }] }]) {
    const h = start(dir)
    expect(await first(h)).toContain(member.title)
    if (answer) h.bots.resolve(reply(answer))
    else h.bots.reject(new Error("offline"))
    h.projects.reject(new Error("offline"))
    h.typed.resolve(reply({ sessions: [] }))
    await Bun.sleep(0)
    expect(h.text()).toContain(member.title)
    expect(h.text()).toContain(chat.title)
    expect(statSync(file(dir)).ino).toBe(inode)
  }
})

test("a bot retry leaves the original projects answer in charge", async () => {
  const h = start(seed())
  expect(await first(h)).toContain(chat.title)
  h.typed.resolve(reply({ sessions: [] }))
  h.bots.reject(new Error("offline"))
  await Bun.sleep(0)
  h.clock.at += 7000
  expect(h.text()).toContain(chat.title)
  expect(h.sentOf("bot.list")).toHaveLength(2)
  expect(h.asks()).toHaveLength(2)
  h.projects.resolve(reply({ sessions: [{ ...chat, title: "Latest" }] }))
  await Bun.sleep(0)
  expect(h.text()).toContain("Latest")
  expect(h.text()).not.toContain(chat.title)
})

test("folder mode keeps its saved chats through an unrelated removal and a global reply until the local list answers", async () => {
  const dir = tempDir()
  const profile = { sidebarProjects: "folder" } as const
  const h = start(dir, profile)
  h.local.resolve(reply({ sessions: [{ ...chat, directory: "/srv/acme" }] }))
  expect(await first(h)).toContain(chat.title)
  expect(h.sentOf("bot.list")).toHaveLength(1)
  h.bots.resolve(reply(empty))
  await saved(dir, chat.title)
  const reopened = start(dir, profile)
  expect(await first(reopened)).toContain(chat.title)
  const before = readFileSync(file(dir), "utf8")
  reopened.app.onGlobal({ type: "session.removed", gseq: 1, at: NOW, sessionId: ids("session") } as never)
  expect(reopened.text()).toContain(chat.title)
  reopened.bots.resolve(reply(empty))
  await Bun.sleep(0)
  await reopened.app.onInput("\x7f")
  await reopened.app.onInput("/pin off\r")
  expect(reopened.sentOf("session.list").filter((ask) => "archived" in ask && !("directory" in ask))).toHaveLength(1)
  expect(reopened.text()).toContain(chat.title)
  expect(readFileSync(file(dir), "utf8")).toBe(before)
  reopened.local.resolve(reply({ sessions: [] }))
  await Bun.sleep(0)
  expect(reopened.text()).not.toContain(chat.title)
  await saved(dir, '"rows":[]')
})

test("folder mode takes the local list even when a global reply follows before the next frame", async () => {
  const dir = tempDir()
  const profile = { sidebarProjects: "folder" } as const
  const h = start(dir, profile)
  h.local.resolve(reply({ sessions: [{ ...chat, directory: "/srv/acme" }] }))
  expect(await first(h)).toContain(chat.title)
  h.bots.resolve(reply(empty))
  await saved(dir, chat.title)
  const reopened = start(dir, profile)
  expect(await first(reopened)).toContain(chat.title)
  reopened.local.resolve(reply({ sessions: [] }))
  await reopened.app.onInput("\x7f")
  await reopened.app.onInput("/pin off\r")
  expect(reopened.text()).not.toContain(chat.title)
})

test("a reconnect that finishes first owns the display and the copy", async () => {
  const dir = seed()
  const h = start(dir)
  expect(await first(h)).toContain(chat.title)
  h.bots.resolve(reply(empty))
  h.typed.resolve(reply({ sessions: [] }))
  h.clock.at += 400
  h.app.onConnection("reconnecting")
  h.app.onConnection("connected")
  h.text()
  h.next.resolve(reply({ sessions: [{ ...chat, title: "Latest" }] }))
  await saved(dir, "Latest")
  h.projects.resolve(reply({ sessions: [chat] }))
  await Bun.sleep(0)
  expect(h.text()).toContain("Latest")
  expect(h.text()).not.toContain(chat.title)
  expect(readFileSync(file(dir), "utf8")).toContain("Latest")
})

test("Recent, folder and active-only cold lists have a loading line", async () => {
  for (const profile of [{}, { sidebarProjects: "folder" }, { sidebarActiveOnly: true }] as const) {
    const dir = tempDir()
    const h = start(dir, profile)
    if (!("sidebarProjects" in profile || "sidebarActiveOnly" in profile)) writeFileSync(join(dir, "tui", "sidebar-tab.json"), '{"tab":"recent"}')
    expect(await first(h)).toContain("loading")
  }
})

test("a copy saved from Recent or with folded groups keeps every bot, and says it is loading until the real list answers", async () => {
  const bots = Array.from({ length: 41 }, (_, at) => ({ name: `bot${at}`, identity: { origin: "mendcode", ...(at % 2 ? { team: "Crew" } : {}) }, description: "", file: "", state: "idle", projects: [] }))
  const external = Array.from({ length: 72 }, (_, at) => ({ origin: "hermes", id: `h${at}`, name: `Far${at}`, state: "idle" }))
  const full = { bots, external, problems: [] }
  for (const view of ["recent", "folded"] as const) {
    const dir = tempDir()
    const h = start(dir)
    if (view === "recent") writeFileSync(join(dir, "tui", "sidebar-tab.json"), '{"tab":"recent"}')
    await first(h)
    h.bots.resolve(reply(full))
    h.typed.resolve(reply({ sessions: [] }))
    h.projects.resolve(reply({ sessions: [chat] }))
    await saved(dir, chat.title)
    const rows = JSON.parse(readFileSync(file(dir), "utf8")).rows as Array<{ name?: string }>
    expect([view, rows.filter((row) => row.name).length]).toEqual([view, 113])
    writeFileSync(join(dir, "tui", "sidebar-tab.json"), '{"tab":"all"}')
    const reopened = start(dir)
    const bar = (await first(reopened)).split("\n").map((line) => line.slice(0, 37)).join("\n")
    expect(bar).toMatch(/Bots +loading 113/)
    reopened.bots.resolve(reply(full))
    await Bun.sleep(0)
    expect(reopened.text()).toMatch(/Bots +113/)
  }
})

test("the Sessions heading says loading while its chats are still the saved ones", async () => {
  const h = start(seed(), { sidebarSections: "bots,sessions" })
  await first(h)
  h.bots.resolve(reply(empty))
  await Bun.sleep(0)
  expect(h.text()).toMatch(/Sessions +loading/)
})

test("the Sessions heading says stale once its list could not be read", async () => {
  const h = start(seed(), { sidebarSections: "bots,sessions" })
  await first(h)
  h.bots.resolve(reply(empty))
  h.typed.resolve(reply({ sessions: [] }))
  h.projects.resolve({ ok: false, error: { code: "busy", message: "no" } } as CommandReply)
  await Bun.sleep(0)
  expect(h.text()).toMatch(/Sessions +stale/)
})

test("a home chat shown in Recent stays in the saved copy", async () => {
  const dir = tempDir()
  const h = start(dir)
  writeFileSync(join(dir, "tui", "sidebar-tab.json"), '{"tab":"recent"}')
  await first(h)
  const home = { ...chat, sessionId: ids("session"), title: "Home note", directory: homedir() }
  h.bots.resolve(reply(empty))
  h.typed.resolve(reply({ sessions: [home] }))
  h.projects.resolve(reply({ sessions: [home, chat] }))
  await saved(dir, chat.title)
  expect(readFileSync(file(dir), "utf8")).toContain(home.title)
})

test("a chat seen by unfolding an idle team stays in the saved copy", async () => {
  const dir = tempDir()
  const h = start(dir, { sidebarStyle: "quiet" })
  await first(h)
  const idle = { ...report.bots[0]!, state: "idle", identity: { origin: "mendcode", team: "Crew" }, projects: [{ directory: chat.directory, state: "idle", sessions: [{ ...member, status: "idle", updatedAt: NOW - 30 * 86_400_000 }] }] }
  h.bots.resolve(reply({ ...empty, bots: [idle] }))
  await Bun.sleep(0)
  const click = async (label: string) => {
    h.clock.at += 1_000
    const row = h.text().split("\n").findIndex((line) => line.slice(0, 37).includes(label))
    expect(row).toBeGreaterThan(-1)
    await h.app.onInput(`\x1b[<0;5;${row + 1}M`)
    await Bun.sleep(0)
  }
  await click("Crew")
  if (!h.text().includes(member.title)) await click("review")
  expect(h.text()).toContain(member.title)
  h.typed.resolve(reply({ sessions: [] }))
  h.projects.resolve(reply({ sessions: [chat] }))
  await saved(dir, chat.title)
  expect(readFileSync(file(dir), "utf8")).toContain(member.title)
})

describe("sidebar copy", () => {
  test("one UTF-8 budget, private atomic saves, failed write recovery and unsafe or malformed misses", checkCopy)
})

async function checkCopy() {
  expect(await first(start(seed()))).toContain(chat.title)
  const { sidebarBytes, sidebarWriter, readSidebarCopy, COPY_ROWS, COPY_BYTES } = await import("../src/ui/app/sidebar-copy")
  const dir = tempDir()
  const row = { name: "acme" }
  const base = sidebarBytes([row])
  const space = COPY_BYTES - Buffer.byteLength(base)
  const name = row.name + "é".repeat(Math.floor(space / 2)) + "x".repeat(space % 2)
  expect(Buffer.byteLength(sidebarBytes([{ name }]))).toBe(COPY_BYTES)
  expect(JSON.parse(sidebarBytes([{ name: name + "x" }, row])).rows).toEqual([row])
  const full = sidebarBytes(Array.from({ length: COPY_ROWS + 1 }, (_, i) => ({ name: `bot${i}` })))
  expect(JSON.parse(full).rows).toHaveLength(COPY_ROWS)
  const write = sidebarWriter(dir)
  writeFileSync(join(dir, "tui"), "blocked")
  await write(base)
  unlinkSync(join(dir, "tui"))
  await write(base)
  const ino = statSync(file(dir)).ino
  await write(base)
  expect(statSync(file(dir)).ino).toBe(ino)
  await Promise.all([write(full), write(base), write(full)])
  expect(readSidebarCopy(dir)?.bots.bots).toHaveLength(COPY_ROWS)
  chmodSync(file(dir), 0o644)
  expect(readSidebarCopy(dir)).toBeUndefined()
  chmodSync(file(dir), 0o600)
  const other = tempDir()
  mkdirSync(join(other, "tui"), { recursive: true })
  symlinkSync(file(dir), file(other))
  expect(readSidebarCopy(other)).toBeUndefined()
  for (const bad of ["{", base.replace(":1", ":2"), base + " ".repeat(COPY_BYTES), sidebarBytes([row, row]), full.replace("[", '[{"name":"extra"},'), base.replace('"acme"', "42")]) {
    writeFileSync(file(dir), bad)
    expect(readSidebarCopy(dir)).toBeUndefined()
  }
  expect(await first(start(dir))).toContain("loading")
}

test("a folder list that fails is asked again with a pause, and not once it is in", async () => {
  const h = start(seed(), { sidebarProjects: "folder" })
  await first(h)
  const asks = () => h.sentOf("session.list").filter((c) => "archived" in c && "directory" in c && c.directory === "/srv/acme").length
  h.local.resolve({ ok: false, error: { code: "internal", message: "busy" } } as unknown as CommandReply)
  h.bots.resolve(reply(empty))
  await Bun.sleep(5)
  h.text()
  const before = asks()
  h.text()
  expect(asks()).toBe(before)
  h.clock.at = NOW + 20_000
  h.text()
  await Bun.sleep(5)
  expect(asks()).toBe(before + 1)
  h.text()
  expect(asks()).toBe(before + 1)
})

test("opening a chat the kept copy knows asks the service for its folder, not the copy", async () => {
  const h = start(seed(), { sidebarProjects: "folder" })
  await first(h)
  const click = async (label: string) => {
    h.clock.at += 1_000
    const row = h.text().split("\n").findIndex((line) => line.slice(0, 37).includes(label))
    if (row < 0) throw new Error(h.text())
    await h.app.onInput(`\x1b[<0;5;${row + 1}M`)
    await Bun.sleep(5)
  }
  if (!h.text().includes(member.title)) await click("review")
  const before = h.sentOf("session.get").length
  await click(member.title)
  expect(h.sentOf("session.get").length).toBeGreaterThan(before)
  expect(h.sentOf("git.branch").map((c) => "directory" in c && c.directory)).not.toContain(chat.directory)
})
