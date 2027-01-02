import { afterEach, describe, expect, test } from "bun:test"
import type { SessionSummary } from "@mendcode/protocol"
import { translateKey } from "../src/ui/keyboard-protocol"
import { createSessionListState } from "../src/view/session-list"
import { scopeToggleHit } from "../src/view/sessions-page"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

function make(over: Partial<SessionSummary> = {}): SessionSummary {
  return { sessionId: ids("session"), title: "task", directory: "/project", createdAt: NOW - 5000, updatedAt: NOW - 1000, lastSeq: 1, queued: 0, state: "idle", ...over }
}

function sessionsHarness() {
  const own = make({ title: "own chat" })
  const other = make({ title: "elsewhere chat", directory: "/other" })
  const h = appHarness({ sessionId: own.sessionId, dataDir: tempDir(), directory: "/project", reply: (command) => {
    if (command.type === "session.list") return { ok: true, result: { sessions: command.directory ? [own] : [own, other] } }
  } })
  h.app.applySettings({ onboarded: true })
  conversation(own.sessionId, h.app.onEvent).exchange("hello", "hi")
  return h
}

const toggleRow = (h: ReturnType<typeof sessionsHarness>) => h.text().find((line) => line.includes("all projects") && line.includes("^L")) ?? ""

describe("sessions page scope toggle", () => {
  test("ctrl+l, as raw input or as the kitty key, switches this folder to all projects and back, and the header follows", async () => {
    const h = sessionsHarness()
    await h.type("/sessions\r")
    expect(h.text().join("\n")).not.toContain("elsewhere chat")
    expect(toggleRow(h)).toMatch(/● this folder\s+· all projects/)
    await h.type("\x0c")
    expect(h.text().join("\n")).toContain("elsewhere chat")
    expect(toggleRow(h)).toMatch(/· this folder\s+● all projects/)
    expect(toggleRow(h)).toContain("2 sessions")
    // A terminal with the kitty keyboard protocol on sends ctrl+l as CSI u; the screen turns it into the same byte.
    expect(translateKey("\x1b[108;5u")).toBe("\x0c")
    await h.type(translateKey("\x1b[108;5u"))
    expect(h.text().join("\n")).not.toContain("elsewhere chat")
    expect(toggleRow(h)).toMatch(/● this folder\s+· all projects/)
  })

  test("the other keys the header hints work through the app: tab picks a folder, ^S sorts, ^E names only, ^O shows tucked away", async () => {
    const h = sessionsHarness()
    await h.type("/sessions\r")
    await h.type("\t")
    expect(h.text().join("\n")).toContain("Pick a folder")
    await h.type("\x1b")
    await h.type("\x13")
    expect(toggleRow(h)).toContain("sort ")
    await h.type("\x05")
    expect(toggleRow(h)).toContain("named only")
    await h.type("\x05")
    await h.type("\x0f")
    expect(toggleRow(h)).toContain("tucked away shown")
  })

  test("the toggle hit areas are the two options, nothing else", () => {
    const state = createSessionListState("/project")
    expect(scopeToggleHit({ state, col: 0 })).toBe("project")
    expect(scopeToggleHit({ state, col: 5 })).toBe("project")
    expect(scopeToggleHit({ state, col: 20 })).toBe("all")
    expect(scopeToggleHit({ state, col: 60 })).toBeUndefined()
  })

  test("a mouse click on all projects, and then on this folder, toggles like ctrl+l", async () => {
    const h = sessionsHarness()
    await h.type("/sessions\r")
    const clickOn = async (label: string) => {
      const row = h.text().findIndex((line) => line.includes("all projects") && line.includes("^L"))
      const col = h.text()[row]!.indexOf(label)
      await h.type(`\x1b[<0;${col + 2};${row + 1}M\x1b[<0;${col + 2};${row + 1}m`)
    }
    await clickOn("all projects")
    expect(h.text().join("\n")).toContain("elsewhere chat")
    expect(toggleRow(h)).toMatch(/· this folder\s+● all projects/)
    await clickOn("this folder")
    expect(h.text().join("\n")).not.toContain("elsewhere chat")
    expect(toggleRow(h)).toMatch(/● this folder\s+· all projects/)
  })
})
