import { afterEach, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"

afterEach(cleanTemps)

function chat(sessionId = ids("session"), events?: object) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({ dataDir, sessionId, width: 100, height: 40, reply: (command) => command.type === "session.get" ? { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never : undefined, ...(events ? { events } : {}) } as never)
  h.app.applySettings({ onboarded: true })
  return h
}
type Chat = ReturnType<typeof chat>
type Talk = ReturnType<typeof conversation>

function log(write: (talk: Talk) => void) {
  const events: SessionEvent[] = []
  const sessionId = ids("session")
  write(conversation(sessionId, (event) => void events.push(event)))
  return { sessionId, events }
}

const launch = (talk: Talk, id: string, title: string, background = true) => {
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: id, kind: "tool_call", meta: { tool: `agent ${title}`, subagent: true, agent: "general-purpose", background: false } })
  if (background) talk.emit({ type: "item.completed", itemId: id, status: "ok", text: "running in the background", meta: { tool: `agent ${title}`, subagent: true, agent: "general-purpose", background: true } })
}
const says = (talk: Talk, parent: string, id: string, text: string) => {
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: id, kind: "agent_message", meta: { agentParent: parent, agentModel: "claude-opus-5-6" } })
  talk.emit({ type: "item.completed", itemId: id, status: "ok", text, meta: { agentParent: parent } })
}
const ends = (talk: Talk, parent: string, id: string, over: { status?: string; text?: string; meta?: object } = {}) => {
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: id, kind: "agent_message", meta: { agentParent: parent } })
  talk.emit({ type: "item.completed", itemId: id, status: over.status ?? "ok", text: over.text ?? "", meta: { agentParent: parent, agentEnd: true, durationMs: 72_000, ...over.meta } })
}
const shell = (talk: Talk, id: string, command: string) => {
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: id, kind: "tool_call", meta: { tool: `shell: ${command}` } })
  talk.emit({ type: "item.completed", itemId: id, status: "ok", text: "x", toolInput: JSON.stringify({ command }) })
}
const rows = (h: Chat, title: string) => { h.app.render(); return h.text().filter((line) => line.includes(`Task ${title}`)).map((line) => line.trimEnd()) }
const at = (h: Chat, needle: string) => h.text().findIndex((line) => line.includes(needle))

/** Two calls of the main agent with the sub-agent's end between them. */
const between = (talk: Talk) => {
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  launch(talk, "item_bg", "Audit the repo")
  says(talk, "item_bg", "item_said", "Found two unused exports.")
  shell(talk, "item_before", "echo before")
  ends(talk, "item_bg", "item_end")
  shell(talk, "item_after", "echo after")
}

test("a background sub-agent of the engine leaves a finished row where it ended, between the calls of the main agent", () => {
  const h = chat()
  for (const event of log(between).events) h.app.onEvent({ ...event, sessionId: h.sessionId } as SessionEvent)
  const [row, ...more] = rows(h, "Audit the repo")
  expect(more).toEqual([])
  expect(row).toMatch(/✓ Task Audit the repo {2}\S.* {2}Found two unused exports\. +1m 12s$/)
  expect(at(h, "echo before")).toBeLessThan(at(h, "Task Audit the repo"))
  expect(at(h, "Task Audit the repo")).toBeLessThan(at(h, "echo after"))
})

test("a failed, a stopped and a lost sub-agent say so; one the turn waits for leaves no row", () => {
  const h = chat()
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  for (const [id, title] of [["a", "Build it"], ["b", "Draft it"], ["c", "Check it"]] as const) { launch(talk, id, title); says(talk, id, `${id}_said`, "half way") }
  launch(talk, "d", "Wait for it", false)
  ends(talk, "a", "a_end", { status: "error", text: "compiler not found" })
  ends(talk, "b", "b_end", { status: "cancelled", meta: { stoppedBy: "user", durationMs: 0 } })
  ends(talk, "c", "c_end", { status: "interrupted", meta: { stoppedBy: "engine", endReason: "engine exited", durationMs: 0 } })
  ends(talk, "d", "d_end")
  expect(rows(h, "Build it")[0]).toMatch(/✗ Task Build it {2}failed .*compiler not found +1m 12s$/)
  expect(rows(h, "Draft it")[0]).toMatch(/× Task Draft it {2}stopped/)
  expect(rows(h, "Draft it")[0]).not.toContain("half way")
  expect(rows(h, "Check it")[0]).toMatch(/! Task Check it {2}stalled .*engine exited/)
  expect(rows(h, "Wait for it")).toEqual([])
})

test("a sub-agent sent a message after it ended leaves a second row when it ends again", () => {
  const h = chat()
  const talk = conversation(h.sessionId, h.app.onEvent)
  between(talk)
  says(talk, "item_bg", "item_said_2", "Removed both.")
  ends(talk, "item_bg", "item_end_2", { meta: { durationMs: 13_000 } })
  const [first, second, ...more] = rows(h, "Audit the repo")
  expect(more).toEqual([])
  expect(first).toMatch(/Found two unused exports\. +1m 12s$/)
  expect(second).toMatch(/run 2 .*Removed both\. +13s$/)
})

test("a sub-agent that runs again and ends without a word does not repeat its earlier answer", () => {
  const h = chat()
  const talk = conversation(h.sessionId, h.app.onEvent)
  between(talk)
  ends(talk, "item_bg", "item_end_2", { meta: { durationMs: 13_000 } })
  const [first, second] = rows(h, "Audit the repo")
  expect(first).toContain("Found two unused exports.")
  expect(second).toContain("run 2")
  expect(second).not.toContain("Found two")
})

test("undoing the turn a sub-agent ended in hides its row, and redoing brings it back", () => {
  const h = chat()
  const talk = conversation(h.sessionId, h.app.onEvent)
  between(talk)
  talk.emit({ type: "turn.completed", turnId: "turn_1" })
  const { turnId: later } = talk.exchange("and now?", "Waiting for it.")
  says(talk, "item_bg", "item_said_2", "Removed both.")
  ends(talk, "item_bg", "item_end_2")
  expect(rows(h, "Audit the repo")).toHaveLength(2)
  talk.undo(later)
  expect(rows(h, "Audit the repo")).toHaveLength(1)
  talk.redo(later)
  expect(rows(h, "Audit the repo")).toHaveLength(2)
})

test("history read a page at a time shows the same rows as the live chat, wherever the page is cut", () => {
  const { events } = log((talk) => {
    between(talk)
    says(talk, "item_bg", "item_said_2", "Removed both.")
    ends(talk, "item_bg", "item_end_2", { meta: { durationMs: 13_000 } })
    talk.emit({ type: "turn.completed", turnId: "turn_1" })
  })
  // As the daemon sends it: the end names its call.
  const sent = events.map((event) => event.type === "item.completed" && event.meta?.agentEnd ? { ...event, meta: { ...event.meta, agentTitle: "agent Audit the repo" } } : event)
  const live = chat()
  for (const event of sent) live.app.transcript.apply(event)
  const whole = rows(live, "Audit the repo")
  expect(whole).toHaveLength(2)
  for (let cut = 1; cut < sent.length; cut++) {
    const paged = chat()
    paged.app.transcript.prepend(sent.slice(cut))
    paged.app.render()
    // A page that begins with an end still shows that row: its start is older.
    const first = sent[cut]!
    if (first.type === "item.completed" && first.meta?.agentEnd) expect(rows(paged, "Audit the repo").length).toBeGreaterThan(0)
    paged.app.transcript.prepend(sent.slice(0, cut))
    expect({ cut, rows: rows(paged, "Audit the repo") }).toEqual({ cut, rows: whole })
    expect(at(paged, "echo before")).toBeLessThan(at(paged, "Task Audit the repo"))
    expect(at(paged, "Task Audit the repo")).toBeLessThan(at(paged, "echo after"))
  }
})

test("a row whose call is on a page not loaded is named by the daemon, and a click loads that page and opens the sub-agent", async () => {
  const { sessionId, events } = log((talk) => {
    talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
    launch(talk, "item_far", "Far away")
    talk.emit({ type: "turn.completed", turnId: "turn_1" })
    for (let n = 1; n <= 200; n++) talk.exchange(`question ${n}`, `answer ${n}`)
    says(talk, "item_far", "item_said", "All good.")
    ends(talk, "item_far", "item_end", { meta: { agentTitle: "agent Far away" } })
  })
  const page = (part: SessionEvent[], more: boolean) => ({ ok: true as const, window: { events: part, firstSeq: part[0]!.seq, lastSeq: part.at(-1)!.seq, sessionLastSeq: events.at(-1)!.seq, more } })
  const h = chat(sessionId, {
    loadWindow: async () => page(events.slice(-200), true),
    loadBefore: async (_id: string, before: number) => { const older = events.filter((event) => event.seq < before); return page(older.slice(-200), older.length > 200) },
  })
  await h.app.start()
  expect(rows(h, "Far away")[0]).toMatch(/✓ Task Far away .*All good\. +1m 12s$/)
  const row = at(h, "Task Far away")
  await h.type(`\x1b[<0;12;${row + 1}M\x1b[<0;12;${row + 1}m`)
  await Bun.sleep(200)
  h.app.render()
  expect(h.text().join("\n")).toContain("╭─ sub-agent ")
})
