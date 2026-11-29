import { afterEach, expect, test } from "bun:test"
import { appHarness, cleanTemps, tempDir } from "./session-ui-harness"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"

afterEach(cleanTemps)

/** A terminal in a folder whose saved workflow `audit` runs as /audit; `gate` holds the workflow requests until it is released. */
function terminal(gate: Promise<void> = Promise.resolve()) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width: 140, height: 30, directory: "/work/app",
    reply: (command) => {
      if (command.type === "commands.list") return { ok: true, result: { commands: [{ name: "audit", description: "audit", argumentHint: "", source: "user", workflow: "script" }] } } as never
      if (command.type.startsWith("workflow.")) return gate.then(() => ({ ok: false, error: { code: "invalid", message: "not in this test" } })) as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  return h
}

test("a saved workflow typed as /name in a fresh terminal starts: its command parser and page are loaded first", async () => {
  const h = terminal()
  await h.type("/audit")
  await h.type("\r")
  await Bun.sleep(50)
  expect(h.sentOf("workflow.preview").length + h.sentOf("workflow.start").length + h.sentOf("workflow.list").length).toBeGreaterThan(0)
})

test("what the user wrote while a saved workflow started is not erased when it has started", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const h = terminal(gate)
  await h.type("/audit")
  const submitting = h.type("\r")
  await Bun.sleep(30)
  await h.type(" and more words")
  release()
  await submitting
  await Bun.sleep(50)
  h.app.render()
  expect(h.text().join("\n")).toContain("and more words")
})
