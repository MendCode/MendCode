import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { startDaemon } from "@mendcode/daemon"
import type { SessionId } from "@mendcode/protocol"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { appHarness, cleanTemps, tempDir } from "./session-ui-harness"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  cleanTemps()
})

async function until(check: () => boolean, ms = 5_000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timeout waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** One real daemon; terminal A is a bare client, terminal B is the real app model wired to its own client (commands out, global pushes in). */
async function boot({ profile = {}, bots = false, seeded = 0, disk = false }: { profile?: Partial<TuiProfile>; bots?: boolean; /** Other projects that already have a chat when B starts. */ seeded?: number; /** The real clock and the real question to the disk (a folder is a project when it holds `.git`) instead of a fixed day and "every folder is a git repo". */ disk?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-two-clients-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const repo = path.join(dir, "repo")
  // A folder of another project must not sit under a temp root, or the sidebar never counts it as a project.
  const projects = path.join(import.meta.dir, "..", "..", "..", "dist", "two-clients")
  mkdirSync(projects, { recursive: true })
  const other = mkdtempSync(path.join(projects, "other-"))
  cleanups.push(() => rmSync(other, { recursive: true, force: true }))
  mkdirSync(repo)
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  cleanups.push(() => daemon.stop())
  const globals: Array<(event: never) => void> = []
  const clientB = createClient({ socketPath: daemon.socketPath, name: "two-clients-b", onGlobal: (event) => { for (const listen of globals) listen(event as never) } })
  await clientB.connect()
  cleanups.push(() => clientB.close())
  const a = createClient({ socketPath: daemon.socketPath, name: "two-clients-a" })
  await a.connect()
  cleanups.push(() => a.close())
  for (let n = 0; n < seeded; n++) {
    const folder = mkdtempSync(path.join(projects, `seed${n}-`))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    if (disk) mkdirSync(path.join(folder, ".git"))
    await a.send({ type: "session.create", directory: folder, title: `Seeded ${n}` })
  }
  const opened = await clientB.send({ type: "session.create", directory: repo, title: "Opened in B" })
  const sessionId = (opened.ok ? opened.result?.sessionId : undefined) as SessionId
  let lists = 0
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  const h = appHarness({ width: 180, height: 40, sessionId, dataDir, directory: repo, ...(disk ? { now: () => Date.now() } : { inspectProject: async () => ({ git: true }) }), reply: (command) => {
    if (command.type === "session.list") lists += 1
    return clientB.send(command)
  } })
  globals.push((event) => h.app.onGlobal(event))
  h.app.applySettings(bots ? { experimental: { bots: true } } : {})
  // The lists the app asks for when it first draws (its own and the other projects') have been answered before the test counts requests.
  h.app.render()
  for (let quiet = 0, seen = -1; quiet < 5; await Bun.sleep(40)) { quiet = lists === seen ? quiet + 1 : 0; seen = lists }
  // The last frame the app drew by itself: a row that only a forced render would show is a frame the app never asked for.
  const sidebar = () => { return h.text().map((row) => row.slice(0, SIDEBAR_WIDTH)).join("\n") }
  return { h, a, repo, other, projects, sidebar, lists: () => lists }
}

const SHAPES: Array<[string, Parameters<typeof boot>[0]]> = [
  ["the classic list", {}],
  ["the list of every project", { profile: { sidebarProjectCount: 30, sidebarProjectsFrom: "all" } }],
  ["the list with bots on", { bots: true }],
]

describe("two terminals on one daemon: the second one's left list follows the first", () => {
  for (const [shape, options] of SHAPES) {
    test(`${shape}: a chat made in A joins B's sidebar on the push, with no list request`, async () => {
      const t = await boot(options)
      expect(t.sidebar()).toContain("Opened in B")
      const asked = t.lists()
      await t.a.send({ type: "session.create", directory: t.repo, title: "Made in A" })
      await until(() => t.sidebar().includes("Made in A"))
      expect(t.lists()).toBe(asked)
    })

    test(`${shape}: a new blank chat of A joins B's sidebar with its first message, with no list request`, async () => {
      const t = await boot(options)
      const asked = t.lists()
      const created = await t.a.send({ type: "session.create", directory: t.repo, title: "", reuseEmpty: true })
      const id = (created.ok ? created.result?.sessionId : undefined) as SessionId
      await Bun.sleep(100)
      expect(t.sidebar()).not.toContain("first words")
      await t.a.send({ type: "user.submit", sessionId: id, text: "first words of the new chat", attachments: [] })
      await until(() => t.sidebar().includes("first words"))
      expect(t.lists()).toBe(asked)
    })
  }
})

describe("two terminals in different folders", () => {
  for (const [shape, options] of [["every project listed", { profile: { sidebarProjects: "all" as const } }], ["bots on (projects auto)", { bots: true }]] as Array<[string, Parameters<typeof boot>[0]]>) {
    test(`${shape}: a chat made in A's folder joins B's sidebar with no list request`, async () => {
      const t = await boot(options)
      const asked = t.lists()
      await t.a.send({ type: "session.create", directory: t.other, title: "Made elsewhere" })
      await until(() => t.sidebar().includes("Made elsewhere"))
      expect(t.lists()).toBe(asked)
    })
  }
})

describe("a project with its first chat appears in the other terminal's list", () => {
  const LAYOUTS: Array<[string, Parameters<typeof boot>[0]]> = [
    ["every project, room for all", { profile: { sidebarProjects: "all", sidebarProjectCount: 30 }, seeded: 3 }],
    ["every project, automatic count", { profile: { sidebarProjects: "all" }, seeded: 3 }],
    ["every project, a cap of two", { profile: { sidebarProjects: "all", sidebarProjectCount: 2 }, seeded: 3 }],
    ["every project, none before", { profile: { sidebarProjects: "all" } }],
    ["bots on", { bots: true, seeded: 3 }],
    ["bots on, a cap of two", { bots: true, profile: { sidebarProjectCount: 2 }, seeded: 3 }],
    ["the real disk and clock, every project, a cap of two", { disk: true, profile: { sidebarProjects: "all", sidebarProjectCount: 2 }, seeded: 3 }],
    ["the real disk and clock, bots on", { disk: true, bots: true, seeded: 3 }],
  ]
  for (const [layout, options] of LAYOUTS) for (const kind of ["git", "plain"] as const) {
    if (kind === "plain" && !options.disk) continue
    test(`${layout}, a ${kind} folder: its first chat, typed in, shows its group on the push, with no list request`, async () => {
      const t = await boot(options)
      const folder = mkdtempSync(path.join(t.projects, "fresh-"))
      if (kind === "git") mkdirSync(path.join(folder, ".git"))
      cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
      const asked = t.lists()
      const created = await t.a.send({ type: "session.create", directory: folder, title: "", reuseEmpty: true })
      const id = (created.ok ? created.result?.sessionId : undefined) as SessionId
      await t.a.send({ type: "user.submit", sessionId: id, text: "first words of the new project", attachments: [] })
      await until(() => t.sidebar().includes(path.basename(folder)) || t.sidebar().includes("first words"))
      expect(t.sidebar()).toContain(path.basename(folder))
      expect(t.lists()).toBe(asked)
    })
  }
})

describe("PROBE hold", () => {
  test("focused list then blur", async () => {
    const t = await boot({ disk: true, bots: true, seeded: 2 })
    await t.h.type("\x1b[D")
    console.log("FOCUS header:", t.sidebar().split("\n")[0])
    const folder = mkdtempSync(path.join(t.projects, "fresh-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    mkdirSync(path.join(folder, ".git"))
    await t.a.send({ type: "session.create", directory: folder, title: "Brand new project chat" })
    await Bun.sleep(300)
    console.log("HELD has?", t.sidebar().includes("Brand new"))
    await t.h.type("\x1b")
    console.log("after esc has?", t.sidebar().includes("Brand new"), t.sidebar().split("\n")[0])
    await Bun.sleep(3000)
    console.log("after 3s has?", t.sidebar().includes("Brand new"))
  })
})
