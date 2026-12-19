import { afterEach, expect, test } from "bun:test"
import { appHarness, cleanTemps, conversation, NOW, tempDir } from "./session-ui-harness"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { AGENT_DONE_MS } from "../src/view/agents-strip"

afterEach(cleanTemps)

/** A parent whose daemon lists `tasks()` as its children, on a clock the test moves. */
function parent(tasks: () => Array<Record<string, unknown>>, clock: () => number) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width: 100, height: 30, now: clock,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: tasks().map((task) => ({ parentId: command.sessionId, rootId: command.sessionId, depth: 1, generation: 1, agent: "general", background: true, createdAt: NOW - 60_000, updatedAt: NOW, result: "", ...task })) } } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  return { h, talk: conversation(h.sessionId, h.app.onEvent) }
}

test("a finished child leaves the Agents list a few seconds after it ends, with a frame drawn for it while nothing else redraws", async () => {
  let clock = NOW
  const { h, talk } = parent(() => [{ taskId: "ses_child", description: "Write a story", state: "completed", result: "Done." }], () => clock)
  talk.exchange("hi", "hello")
  h.app.render()
  await h.type("")
  h.app.render()
  expect(h.text().join("\n")).toMatch(/Agents {2}1 finished/)
  const drawn = h.frames.length
  clock = NOW + AGENT_DONE_MS + 1
  // No key, no event: the strip's own one-shot frame takes the row away and the list hides.
  await Bun.sleep(AGENT_DONE_MS + 200)
  expect(h.frames.length).toBeGreaterThan(drawn)
  expect(h.text().join("\n")).not.toContain("Agents")
  expect(h.text().join("\n")).not.toContain("Write a story")
})

test("with one child working and one finished long ago, the list shows only the working one", async () => {
  const { h, talk } = parent(() => [
    { taskId: "ses_old", description: "Old finished job", state: "completed", updatedAt: NOW - 10 * AGENT_DONE_MS },
    { taskId: "ses_now", description: "Still at work", state: "running" },
  ], () => NOW)
  talk.exchange("hi", "hello")
  h.app.render()
  await h.type("")
  h.app.render()
  const screen = h.text().join("\n")
  expect(screen).toMatch(/Agents {2}1 running/)
  expect(screen).toContain("Still at work")
  expect(screen).not.toContain("Old finished job")
})
