import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createIdFactory, type Blueprint } from "@mendcode/protocol"
import { createApp } from "../src/ui/app"
import { glyphs, type Line } from "../src/ui/theme"
import { blueprintPanel } from "../src/view/blueprint-panel"
import { lineWidth } from "../src/view/deck"

const ids = createIdFactory()
const plain = (line: Line) => line.map((span) => span.text).join("")
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

const NOW = 1_800_000_000_000
const draft: Blueprint = {
  path: ".mendcode/specs/offline", title: "Notes that work offline", idea: "Write and read without internet.", status: "draft", updatedAt: NOW - 7_200_000,
  decided: ["Only notes at first"], open: ["A compare screen, or just a copy?", "How many days stay on the device?"], dropped: [{ what: "The last change wins", why: "You could lose text" }],
}
const ready: Blueprint = { ...draft, open: [] }

function harness({ width = 140, height = 34 }: { width?: number; height?: number } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mend-blueprints-app-"))
  dirs.push(dataDir)
  const frames: Line[][] = []
  const sent: Array<Record<string, unknown>> = []
  const daemon: { list: Record<string, unknown>; refuse?: string; hold?: Promise<void> } = { list: { enabled: true, blueprints: [draft, { ...ready, path: ".mendcode/specs/other", title: "Faster search" }] } }
  const sessionId = ids("session")
  const app = createApp({
    sessionId, directory: "/work/app", dataDir, exit() {}, schedule: (fn) => fn(), glyphs: glyphs({}), now: () => NOW, random: () => 0, mode: "balanced",
    screen: { size: { width, height }, draw: (rows: Line[]) => void frames.push(rows) } as unknown as Parameters<typeof createApp>[0]["screen"],
    send: (async (command: Record<string, unknown>) => {
      sent.push(command)
      if (command.type === "session.create") return { ok: true, result: { sessionId: ids("session") } }
      if (command.type === "blueprint.act" && daemon.hold) await daemon.hold
      if (command.type === "blueprint.act" && daemon.refuse) return { ok: false, error: { code: "busy", message: `[BLUEPRINT]: ${daemon.refuse}` } }
      return command.type === "blueprint.list" ? { ok: true, result: daemon.list } : { ok: true }
    }) as never,
  })
  app.applySettings({ onboarded: true, tier: "balanced" } as never)
  let seq = 0
  const event = async (value: Record<string, unknown>) => { app.onEvent({ sessionId, seq: ++seq, at: NOW, ...value } as never); await Bun.sleep(30) }
  const rows = () => frames.at(-1)!.map(plain)
  const click = async (label: string) => {
    const row = rows().findIndex((line) => line.includes(label))
    expect([label, row >= 0]).toEqual([label, true])
    const line = rows()[row]!
    const col = Bun.stringWidth(line.slice(0, line.lastIndexOf(label))) + 1
    await app.onKey(`\x1b[<0;${col};${row + 1}M`)
    await Bun.sleep(30)
  }
  const acts = () => sent.filter((command) => command.type === "blueprint.act").map(({ action, path }) => (path ? [action, path] : [action]))
  return { app, sent, daemon, event, rows, text: () => rows().join("\n"), click, acts, run: async (line: string) => { await app.onInput(line); await app.onKey("\r"); await Bun.sleep(40) }, key: async (key: string) => { await app.onKey(key); await Bun.sleep(30) } }
}

describe("a Blueprint draft beside the chat", () => {
  test("documents too long for one reply do not read as empty", async () => {
    const h = harness()
    h.daemon.list = { enabled: true, draft: {}, more: true }
    await h.event({ type: "session.permission", mode: "plan" })
    expect(h.text()).toContain("Too long to show here")
    expect(h.text()).not.toContain("It fills in as you talk")
    h.daemon.list = { enabled: true, blueprints: [ready], more: true }
    await h.run("/blueprints")
    expect(h.rows().find((row) => row.includes("Blueprints"))).toContain("more not listed")
    await h.key("\x1b")
    h.daemon.list = { enabled: true, blueprints: [], more: true }
    await h.run("/blueprints")
    expect(h.text()).toContain("Too long to show here")
    expect(h.text()).not.toContain("No Blueprints yet")
  })

  test("it opens by itself when the chat starts thinking, follows the document and leaves the prompt alone", async () => {
    const h = harness()
    h.daemon.list = { enabled: true, draft: {} }
    await h.event({ type: "session.permission", mode: "plan" })
    expect(h.text()).toContain("It fills in as you talk.")
    h.daemon.list = { enabled: true, draft: { blueprint: draft } }
    const itemId = ids("item"), turnId = ids("turn")
    await h.event({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "mendcode blueprint" } })
    await h.event({ type: "item.completed", itemId, status: "ok" })
    for (const text of ["Notes that work offline", "Decided", "✓ Only notes at first", "Left to decide", "○ A compare screen", "Dropped", "✕ The last change wins", "Draft, 2 left to decide"]) expect(h.text()).toContain(text)
    expect(h.text()).not.toContain("Build ")
    // The panel says what goes on: nothing under the prompt names a mode.
    expect(h.rows().slice(-4).map((row) => row.trim().replace(/ {2,}/g, " ")).join("\n")).not.toMatch(/\bplan\b/i)
    // What is typed goes to the prompt, letters the panel uses too.
    await h.key("b")
    expect(h.acts()).toEqual([])
    h.daemon.list = { enabled: true }
    await h.event({ type: "session.permission", mode: "ask" })
    expect(h.text()).not.toContain("Notes that work offline")
  })

  test("with nothing left to decide the buttons ask the daemon, by click or by key, and a refusal shows in the panel", async () => {
    const h = harness()
    h.daemon.list = { enabled: true, draft: { blueprint: ready } }
    await h.event({ type: "session.permission", mode: "plan" })
    h.daemon.refuse = "wait for the answer to end, or stop it"
    await h.click("Make a plan")
    expect(h.text()).toContain("wait for the answer to end")
    await h.key("\x1b}")
    await h.key("b")
    expect(h.acts()).toEqual([["plan", draft.path], ["build", draft.path]])
    delete h.daemon.refuse
    await h.click("✕")
  })

  test("an answer that arrives after going to another chat leaves that chat's panel alone, refused or not", async () => {
    for (const refuse of [undefined, "wait for the answer to end"]) {
      const h = harness()
      h.daemon.list = { enabled: true, draft: { blueprint: ready }, blueprints: [ready] }
      await h.event({ type: "session.permission", mode: "plan" })
      let release = () => {}
      h.daemon.hold = new Promise((resolve) => { release = resolve })
      if (refuse) h.daemon.refuse = refuse
      await h.click("Make a plan")
      h.daemon.list = { enabled: true, blueprints: [ready] }
      // `/new` asks where first; Enter stays in this project.
      await h.run("/new")
      for (let turn = 0; turn < 40 && !h.text().includes("RECENT"); turn++) { await Bun.sleep(5); h.app.render() }
      await h.key("\r")
      for (let turn = 0; turn < 40 && !h.sent.some((command) => command.type === "session.create"); turn++) await Bun.sleep(5)
      await Bun.sleep(40)
      expect(h.text()).not.toContain("Make a plan")
      await h.run("/blueprints")
      await h.key("\r")
      expect(h.text()).toContain("Keep thinking")
      release()
      await Bun.sleep(40)
      expect(h.text()).toContain("Keep thinking")
      expect(new Set(h.sent.filter((command) => command.type === "blueprint.act").map((command) => command.sessionId)).size).toBe(1)
    }
  })

  test("turning Blueprints off takes the open draft off the screen", async () => {
    const h = harness()
    h.daemon.list = { enabled: true, draft: { blueprint: draft } }
    await h.event({ type: "session.permission", mode: "plan" })
    expect(h.text()).toContain("Draft, 2 left to decide")
    h.daemon.list = { enabled: false }
    await h.event({ type: "settings.changed", settings: { onboarded: true, tier: "minimalist" } })
    expect(h.text()).not.toContain("Draft, 2 left to decide")
  })

  test("the mark at the top closes it", async () => {
    const h = harness()
    h.daemon.list = { enabled: true, draft: { blueprint: { ...ready, dropped: [] } } }
    await h.event({ type: "session.permission", mode: "plan" })
    await h.click("✕")
    expect(h.acts()).toEqual([["close"]])
    expect(h.text()).not.toContain("Make a plan")
  })

  test("a chat in plan mode with no draft, or an older daemon, shows nothing new", async () => {
    const h = harness()
    h.daemon.list = { enabled: true }
    await h.event({ type: "session.permission", mode: "plan" })
    expect(h.text()).not.toContain("Blueprint")
    const plainChat = harness()
    await plainChat.event({ type: "session.permission", mode: "ask" })
    expect(plainChat.sent.some((command) => command.type === "blueprint.list")).toBe(false)
  })

  test("a narrow terminal shows its head and status above the prompt, and the whole of it with the keyboard", async () => {
    const h = harness({ width: 80, height: 40 })
    h.daemon.list = { enabled: true, draft: { blueprint: draft } }
    await h.event({ type: "session.permission", mode: "plan" })
    expect(h.text()).toContain("Draft, 2 left to decide")
    expect(h.text()).not.toContain("Only notes at first")
    await h.key("\x1b}")
    expect(h.text()).toContain("Only notes at first")
    for (const row of h.rows()) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(80)
  })
})

describe("/blueprints", () => {
  test("lists the project's, opens one and goes on with it", async () => {
    const h = harness()
    await h.run("/blueprints")
    expect(h.text()).toContain("2 left to decide  2h")
    expect(h.text()).toContain("Ready  2h")
    await h.key("\r")
    expect(h.text()).toContain("Keep thinking")
    expect(h.text()).not.toContain("Make a plan")
    await h.key("\x1b")
    await h.key("\x1b[B")
    await h.key("\r")
    expect(h.text()).toContain("Make a plan")
    await h.click("Keep thinking")
    expect(h.acts()).toEqual([["resume", ".mendcode/specs/other"]])
  })
  test("new starts one here; an unknown word says how; esc puts the panel away", async () => {
    const h = harness()
    await h.run("/blueprints new")
    expect(h.acts()).toEqual([["start"]])
    await h.run("/blueprints what")
    expect(h.text()).toContain("usage: /blueprints")
    await h.run("/blueprints")
    await h.key("\x1b")
    expect(h.text()).not.toContain("Faster search")
  })
})

test("a button cut off a very short panel cannot be clicked", () => {
  for (const height of [2, 3]) {
    const panel = blueprintPanel({ view: "draft", blueprint: ready, list: [], selected: 0, scroll: 0, width: 24, height, focused: false, now: NOW, error: "the chat is busy right now: wait for the answer and try again" })
    const shown = panel.rows.map(plain)
    for (const hit of panel.hits) if (hit.action.kind === "build" || hit.action.kind === "plan") expect(shown[hit.row]).toContain("Build")
  }
})

test("the panel is exactly its size, whatever the text or the height", () => {
  const long: Blueprint = { ...ready, title: "word ".repeat(60), idea: "x".repeat(900), decided: Array.from({ length: 40 }, (_, index) => `choice ${index}\u001b[31m`) }
  for (const view of ["draft", "read", "list"] as const) for (const height of [1, 3, 7, 12, 30]) for (const width of [32, 56, 80]) for (const ascii of [false, true]) {
    const panel = blueprintPanel({ view, blueprint: long, list: [long, draft], selected: 1, scroll: 999, width, height, focused: true, now: NOW, ascii })
    expect(panel.rows).toHaveLength(height)
    for (const row of panel.rows) expect([view, height, lineWidth(row)]).toEqual([view, height, width])
    expect(panel.rows.map(plain).join("")).not.toContain("\u001b")
    if (ascii) expect(panel.rows.map(plain).join("")).toMatch(/^[\x20-\x7e…]*$/)
  }
})
