import { afterEach, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"
import { parseDiff, renderDiffRows } from "../src/view/tool-card"
import type { PresentationMode } from "../src/view/transcript"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"

afterEach(cleanTemps)

/**
 * What the Claude Code engine records for a sub-agent's file changes and picture read (packages/engine-claude/test/edit-diff.test.ts
 * pins that shape): an edit's result is its diff, a write's call input rides on its result, a read picture is a blob attachment.
 */
const EDIT_PATCH = ["@@ -4,7 +4,7 @@", " line 4", " line 5", " line 6", "-status: todo", "+status: DONE", " line 8", " line 9", " line 10"].join("\n")
const MULTI_PATCH = "@@ -1,3 +1,3 @@\n-alpha\n-beta\n-gamma\n+ALPHA\n+beta\n+GAMMA"
const PICTURE = { sha256: "c".repeat(64), bytes: 191_578, mime: "image/png" }

function events(sessionId: string) {
  const log: SessionEvent[] = []
  const talk = conversation(sessionId as never, (event) => void log.push(event))
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_agent", kind: "tool_call", meta: { tool: "agent Tidy the notes", subagent: true, agent: "general-purpose", background: true } })
  const step = (itemId: string, tool: string, done: Record<string, unknown>) => {
    talk.emit({ type: "item.started", turnId: "turn_1", itemId, kind: "tool_call", meta: { tool, agentParent: "item_agent", agentModel: "claude-opus-5-5" } })
    talk.emit({ type: "item.completed", itemId, status: "ok", meta: { agentParent: "item_agent" }, ...done })
  }
  step("item_edit", "edit: /work/notes.txt", { text: EDIT_PATCH })
  step("item_multi", "edit: /work/list.txt", { text: MULTI_PATCH })
  step("item_write", "write: /work/b.txt", { text: "File created successfully at: /work/b.txt", toolInput: JSON.stringify({ file_path: "/work/b.txt", content: "one\ntwo\n" }) })
  step("item_read", "read: /work/shot.png", { text: "[image]", attachments: [PICTURE] })
  talk.emit({ type: "turn.completed", turnId: "turn_1" })
  return log
}

type View = { mode: PresentationMode; profile?: Partial<TuiProfile> }

function harness(view: View, loaded?: SessionEvent[]) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, ...view.profile })
  const sessionId = ids("session")
  const page = (list: SessionEvent[], last: number) => ({ ok: true as const, window: { events: list, firstSeq: list[0]?.seq ?? 0, lastSeq: list.at(-1)?.seq ?? 0, sessionLastSeq: last, more: false } })
  const stored = loaded?.map((event) => ({ ...event, sessionId })) as SessionEvent[] | undefined
  const h = appHarness({
    dataDir, sessionId, width: 110, height: 60, mode: view.mode,
    ...(stored ? { events: { loadWindow: async () => page(stored, stored.at(-1)!.seq), loadBefore: async () => page([], stored.at(-1)!.seq) } } : {}),
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children" || command.type === "task.list" || command.type === "background.list") return { ok: true, result: { sessions: [], tasks: [] } } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  return h
}

/** The sub-agent's thread, opened as the user opens it (ctrl+x ↓). */
async function thread(h: ReturnType<typeof harness>) {
  h.app.render()
  await h.type("\x18\x1b[B")
  h.app.render()
  return h.text().join("\n")
}

async function live(view: View) {
  const h = harness(view)
  for (const event of events(h.sessionId)) h.app.onEvent(event)
  return { h, screen: await thread(h) }
}

async function replay(view: View) {
  // Stored events come back from the database as JSON.
  const stored = JSON.parse(JSON.stringify(events("session_stored"))) as SessionEvent[]
  const h = harness(view, stored)
  await h.app.start()
  return { h, screen: await thread(h) }
}

const views: Array<{ name: string; view: View }> = [
  ...(["balanced", "full"] as const).flatMap((mode) => (["calm", "standard", "dense"] as const).map((toolDensity) => ({ name: `${mode} · ${toolDensity}`, view: { mode, profile: { toolDensity } } }))),
  { name: "balanced · tool output collapsed", view: { mode: "balanced", profile: { toolOutput: "collapsed" } } },
]

/** The rows of the thread's file cards and their diff lines, for comparing two screens. */
const cards = (screen: string) => screen.split("\n").filter((line) => /Edit |Write |Read |\d [+-] /.test(line)).map((line) => line.trimEnd())

for (const { name, view } of views) {
  test(`${name}: a Claude Code sub-agent's Edit, MultiEdit and Write draw their diffs in its thread, never Claude Code's "updated" line`, async () => {
    const { screen } = await live(view)
    expect(screen).toMatch(/Edit \/work\/notes\.txt\s+\+1 −1/)
    expect(screen).toMatch(/7 - status: todo/)
    expect(screen).toMatch(/7 \+ status: DONE/)
    expect(screen).toMatch(/Edit \/work\/list\.txt\s+\+3 −3/)
    expect(screen).toMatch(/1 \+ ALPHA/)
    expect(screen).toMatch(/Write \/work\/b\.txt\s+created\s+\+2/)
    expect(screen).not.toContain("has been updated")
    expect(screen).not.toMatch(/Edit \/work\/notes\.txt\s+1 line/)
  })

  test(`${name}: reopening the session draws the same thread from its stored events`, async () => {
    const shown = await live(view)
    const again = await replay(view)
    expect(cards(again.screen)).toEqual(cards(shown.screen))
    expect(cards(again.screen).length).toBeGreaterThan(6)
  })
}

test("a Claude Code sub-agent's read picture is a Read card with its image, live and reopened, not the text [image]", async () => {
  for (const run of [live, replay]) {
    const { h, screen } = await run({ mode: "balanced" })
    expect(screen).toMatch(/Read \/work\/shot\.png\s+image/)
    expect(screen).not.toContain("[image]")
    expect(h.app.transcript.attachmentsOf("item_read" as never)).toEqual([expect.objectContaining({ sha256: PICTURE.sha256, mime: "image/png", bytes: PICTURE.bytes })])
  }
})

test("an edit whose place in the file is not known draws its change without line numbers", () => {
  const parsed = parseDiff("@@ -? +? @@\n-const a = 1\n+const a = 2")!
  expect(parsed).toMatchObject({ added: 1, removed: 1 })
  expect(parsed.rows).toEqual([{ kind: "remove", text: "const a = 1" }, { kind: "add", text: "const a = 2" }])
  const drawn = renderDiffRows(parsed.rows, 60).map((line) => line.map((span) => span.text).join("").trimEnd())
  expect(drawn).toEqual(["     - const a = 1", "     + const a = 2"])
})

test("minimal still folds a sub-agent's edits to their rows", async () => {
  const { screen } = await live({ mode: "minimal" })
  expect(screen).not.toContain("status: DONE")
})

test("a page strip in a sub-agent's thread is judged by the thread's own edit", async () => {
  const rows = Array.from({ length: 900 }, (_, n) => `+row ${n}`)
  const long = events("session_long").map((event) => (event.type === "item.completed" && event.itemId === "item_edit" ? { ...event, text: ["@@ -0,0 +1,900 @@", ...rows].join("\n") } : event))
  const h = harness({ mode: "full" })
  for (const event of long) h.app.onEvent({ ...event, sessionId: h.sessionId } as SessionEvent)
  await thread(h)
  expect(h.app.transcript.growsByPage("item_edit" as never)).toBe(true)
})
