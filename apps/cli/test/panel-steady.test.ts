import { afterAll, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)

/** A card of an extension that starts again is empty for some seconds; the galaxy's own cards must not come in under it meanwhile. */
test("a card that loses rows for a moment does not bring Focus in; one that stays short does", async () => {
  const dataDir = tempDir(), directory = tempDir(), sessionId = ids("session")
  const shared = globalThis as unknown as { __steadyRows: number }
  shared.__steadyRows = 8
  mkdirSync(path.join(dataDir, "extensions"), { recursive: true })
  writeFileSync(path.join(dataDir, "extensions", "steady.ts"), `export default { name: "steady", tui(api) { api.widget("sidebar", "steady", { title: "Steady", render: () => Array.from({ length: globalThis.__steadyRows }, (_, row) => [{ text: "row " + row }]) }) } }`)
  const widgets = [{ type: "orbit", options: {} }, { type: "extension:steady", title: "Steady", options: {} }]
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, rightSidebar: true, sidebarWidgets: widgets as never })
  let shown: unknown[] = widgets
  let at = NOW
  const h = appHarness({ width: 200, height: 45, directory, dataDir, sessionId, mode: "full", now: () => at, reply: (command) => command.type === "sidebar.get" ? { ok: true, result: { widgets: shown, scope: "user" } } : { ok: true } } as never)
  h.app.applySettings({ onboarded: true, tier: "full", reducedMotion: true })
  const chat = conversation(sessionId, (event) => h.app.onEvent(event))
  const turnId = ids("turn"), itemId = ids("item")
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.emit({ type: "item.started", turnId, itemId, kind: "tool_call", meta: { tool: "read: src/panel.ts" } })
  chat.emit({ type: "item.completed", itemId, status: "ok", meta: { path: `${directory}/src/panel.ts` } })
  chat.emit({ type: "turn.completed", turnId })
  await h.app.extensionsReady
  const seen = () => { h.app.render(); const rows = h.text(); return { focus: rows.some((row) => / Focus /.test(row)), top: rows.findIndex((row) => row.includes("Steady")) } }
  for (let tries = 0; tries < 100 && seen().top < 0; tries++) await Bun.sleep(20)
  const full = seen()
  expect(full.top).toBeGreaterThan(0)
  expect(full.focus).toBe(false)
  // Nothing of the layout is serialized again while the cards stay the same.
  const stringify = JSON.stringify
  let serialized = 0
  JSON.stringify = ((value: unknown, ...rest: []) => {
    if (Array.isArray(value) && value.some((entry) => entry?.type === "extension:steady")) serialized++
    return stringify(value, ...rest)
  }) as typeof JSON.stringify
  try { seen(); seen() } finally { JSON.stringify = stringify }
  expect(serialized).toBe(0)
  shared.__steadyRows = 2
  at += 5_000
  expect(seen()).toEqual(full)
  shared.__steadyRows = 8
  at += 5_000
  expect(seen()).toEqual(full)
  // The minute starts when the rows first drop, however long the card had stood unchanged.
  at += 61_000
  shared.__steadyRows = 2
  expect(seen()).toEqual(full)
  at += 61_000
  expect(seen().focus).toBe(true)
  // A row limit the user sets is a layout change, not a card that went empty for a moment.
  shared.__steadyRows = 8
  at += 5_000
  expect(seen().focus).toBe(false)
  shown = [widgets[0], { ...widgets[1], options: { maxRows: 2 } }]
  h.app.onGlobal({ type: "sidebar.changed", widgets: shown, gseq: 1, at } as never)
  await Bun.sleep(20)
  expect(seen().focus).toBe(true)
})

test("a card that shrinks for a moment moves none below it, also right after a smaller shrink", async () => {
  const dataDir = tempDir(), directory = tempDir(), sessionId = ids("session")
  const shared = globalThis as unknown as { __steadyRows: number }
  shared.__steadyRows = 8
  mkdirSync(path.join(dataDir, "extensions"), { recursive: true })
  writeFileSync(path.join(dataDir, "extensions", "pair.ts"), `export default { name: "pair", tui(api) {
    api.widget("sidebar", "first", { title: "First", render: () => Array.from({ length: globalThis.__steadyRows }, (_, row) => [{ text: "row " + row }]) })
    api.widget("sidebar", "second", { title: "Below", render: () => [[{ text: "x" }]] })
  } }`)
  const widgets = [{ type: "orbit", options: {} }, { type: "extension:first", title: "First", options: {} }, { type: "extension:second", title: "Below", options: {} }]
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, rightSidebar: true, sidebarWidgets: widgets as never })
  let at = NOW
  const h = appHarness({ width: 200, height: 45, directory, dataDir, sessionId, mode: "full", now: () => at, reply: (command) => command.type === "sidebar.get" ? { ok: true, result: { widgets, scope: "user" } } : { ok: true } } as never)
  h.app.applySettings({ onboarded: true, tier: "full", reducedMotion: true })
  await h.app.extensionsReady
  const below = () => { h.app.render(); return h.text().findIndex((row) => row.includes("Below")) }
  for (let tries = 0; tries < 100 && below() < 0; tries++) await Bun.sleep(20)
  const full = below()
  expect(full).toBeGreaterThan(0)
  shared.__steadyRows = 7
  expect(below()).toBe(full)
  at += 59_000
  shared.__steadyRows = 2
  expect(below()).toBe(full)
  at += 2_000
  expect(below()).toBe(full)
  at += 61_000
  // Short for over a minute: the rows are given up (and the galaxy may use them).
  expect(below()).not.toBe(full)
})
