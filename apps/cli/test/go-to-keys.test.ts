import { afterEach, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply, SessionSummary } from "@mendcode/protocol"
import { helpKeyRows } from "../src/view/help-page"
import { goToKey, resetKeyLabels } from "../src/ui/key-labels"
import { CMD_K, translateKey } from "../src/ui/keyboard-protocol"
import { planConfigEdit, type ConfigEnvironment } from "../src/ui/terminal-config"
import { configLines, goToFix, type TerminalKind } from "../src/view/terminal-setup-page"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterEach(() => { resetKeyLabels(); cleanTemps() })
const CTRL_K = "\x0b"
const reply = (result: unknown) => ({ ok: true, result }) as unknown as CommandReply

async function app(tier?: "minimalist") {
  const [current, other, created] = [ids("session"), ids("session"), ids("session")]
  const make = (sessionId: string, title: string, age: number) => ({ sessionId, title, directory: "/work/app", createdAt: NOW - age, updatedAt: NOW - age, lastSeq: 1, state: "idle", queued: 0 }) as SessionSummary
  const h = appHarness({
    width: 120, height: 36, mode: "balanced", sessionId: current, directory: "/work/app",
    reply: (command: CommandInput) => command.type === "session.list" ? reply({ sessions: [make(current, "Open one", 1000), make(other, "Landing page", 2000)] })
      : command.type === "session.create" ? reply({ sessionId: created }) : undefined,
  })
  if (tier) h.app.applySettings({ tier })
  conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Hello", "Done.")
  const screen = () => { h.app.render(); return h.text().join("\n") }
  const settle = async (shown = "Go to") => { for (let turn = 0; turn < 40 && !screen().includes(shown); turn++) await Bun.sleep(3) }
  return { ...h, screen, settle, other, created }
}

describe("the key that opens Go to", () => {
  for (const [name, key] of [["ctrl+k", CTRL_K], ["cmd+k", CMD_K]] as const) test(`${name} on an empty prompt opens it, Enter goes to the chat before this one`, async () => {
    const h = await app()
    await h.app.onKey(key)
    await h.settle("Landing page")
    expect(h.screen()).toContain("Landing page")
    const asked = h.sentOf("session.list").length
    for (const letter of "landing") await h.app.onKey(letter)
    expect(h.sentOf("session.list")).toHaveLength(asked)
    await h.app.onKey("\r")
    expect(h.app.sessionId).toBe(h.other)
  })

  test("the key and Enter, again and again, go on through the chats instead of bouncing between two", async () => {
    const chats = [ids("session"), ids("session"), ids("session")]
    const h = appHarness({
      width: 120, height: 36, mode: "balanced", sessionId: chats[0]!, directory: "/work/app",
      reply: (command: CommandInput) => command.type === "session.list" ? reply({ sessions: chats.map((sessionId, at) => ({ sessionId, title: `Chat ${at}`, directory: "/work/app", createdAt: NOW - 9000, updatedAt: NOW - at * 1000, lastHumanAt: NOW - 8000 - at, lastSeq: 1, state: "idle", queued: 0 })) }) : undefined,
    })
    const visited: string[] = []
    for (let step = 0; step < 3; step++) {
      await h.app.onKey(CMD_K)
      for (let turn = 0; turn < 40 && !(h.app.render(), h.text().join("\n")).includes("Chat 2"); turn++) await Bun.sleep(3)
      await h.app.onKey("\r")
      visited.push(h.app.sessionId)
    }
    expect(visited).toEqual([chats[1]!, chats[2]!, chats[0]!])
  })

  test("with text in the prompt ctrl+k keeps cutting to the end of the line; cmd+k opens over it, again goes one row down, and Esc gives the text back", async () => {
    const h = await app()
    await h.type("keep me")
    await h.app.onKey("\x01")
    await h.app.onKey(CTRL_K)
    expect(h.screen()).not.toContain("keep me")
    expect(h.screen()).not.toContain("Go to")
    await h.type("draft")
    await h.app.onKey(CMD_K)
    await h.settle()
    expect(h.screen()).toContain("Go to")
    const picked = () => h.screen().split("\n").find((row) => /[❯›>▸] .{0,4}(Landing page|Open one)/.test(row))
    expect(picked()).toContain("Landing page")
    await h.app.onKey(CMD_K)
    expect(picked()).toContain("Open one")
    await h.app.onKey("\x1b")
    expect(h.screen()).not.toContain("Go to")
    expect(h.screen()).toContain("draft")
  })

  test("/new opens the same window on its projects; in the minimalist tier it stays the blank chat at once", async () => {
    const h = await app()
    await h.type("/new\r")
    await h.settle()
    expect(h.screen()).toContain("Projects")
    expect(h.sentOf("session.create")).toHaveLength(0)
    await h.app.onKey("\r")
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/work/app", reuseEmpty: true })
    const simple = await app("minimalist")
    await simple.type("/new\r")
    await Bun.sleep(10)
    expect(simple.sentOf("session.create")).toHaveLength(1)
    expect(simple.screen()).not.toContain("Go to")
  })
})

test("a terminal's report of cmd+k is one key in any layout, with Caps Lock or not; with another modifier it is not", () => {
  for (const seq of ["\x1b[107;9u", "\x1b[107;73u", "\x1b[1083::107;9u"]) expect(translateKey(seq)).toBe(CMD_K)
  expect(translateKey("\x1b[107;11u")).toBe("\x1b[107;11u")
  // Every ⌘ letter is read the same way: with the shifted character named, Caps Lock on or another layout.
  for (const seq of ["\x1b[115;10u", "\x1b[115:83;10u", "\x1b[115;74u", "\x1b[1099::115;10u"]) expect(translateKey(seq)).toBe("\x1b[115;10u")
  expect(translateKey("\x1b[122;9u")).toBe("\x1b[122;9u")
})

test("the help names cmd+k only once this terminal has sent it", async () => {
  const named = () => helpKeyRows().some(([keys]) => keys === "⌘K")
  expect([named(), goToKey()]).toEqual([false, "ctrl+k"])
  const h = await app()
  await h.app.onKey(CMD_K)
  expect([named(), goToKey()]).toEqual([true, "⌘K"])
})

describe("/terminal-setup hands cmd+k over", () => {
  const context = (file: string, text: string | undefined): ConfigEnvironment => ({ home: "/h", env: {}, platform: "darwin", files: { read: (asked) => asked === file ? text : undefined, append() { throw new Error("never written here") } } })
  const plan = (kind: TerminalKind, file: string, text?: string) => planConfigEdit({ kind, topic: "goto", lines: configLines(kind, "goto"), context: context(file, text) })
  const cases = [
    ["ghostty", "/h/.config/ghostty/config", "keybind = super+k=clear_screen"],
    ["kitty", "/h/.config/kitty/kitty.conf", "map cmd+k clear_terminal scrollback active"],
    ["alacritty", "/h/.config/alacritty/alacritty.toml", `[[keyboard.bindings]]\nkey = "K"\nmods = "Command"\naction = "ClearHistory"`],
  ] as const
  for (const [kind, file, other] of cases) test(`${kind}: added when free, found when there, and another use of the key is never replaced`, () => {
    expect(plan(kind, file)).toMatchObject({ kind: "write", file })
    // The Shift+Enter line is another key: it neither counts as this one nor blocks it.
    expect(plan(kind, file, `${configLines(kind, "enter").join("\n")}\n`)).toMatchObject({ kind: "write" })
    expect(plan(kind, file, `${configLines(kind, "goto").join("\n")}\n`)).toMatchObject({ kind: "present" })
    expect(plan(kind, file, `${other}\n`)).toMatchObject({ kind: "refuse" })
  })

  test("a terminal that cannot send it points at ctrl+k", () => {
    for (const kind of ["apple", "jetbrains"] as const) expect(goToFix(kind).steps.join(" ")).toContain("ctrl+k")
  })
})
