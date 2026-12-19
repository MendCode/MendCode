import { describe, expect, test } from "bun:test"
import type { EventsWindow, SessionEvent, SessionId } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { appHarness, conversation, ids } from "./session-ui-harness"

/** Moving through a long chat: Home to its start, End to its latest, pages read in place, the same in a sub-agent's thread. */

const PAGE = 200
const home = "\x1b[H"
const end = "\x1b[F"
const wheelUp = "\x1b[<64;10;5M"
const labels = /\s*(?:↑ earlier|loading earlier…|start of session|↓ (?:latest|\d+ new)(?: · End)?).*$/

function log(count: number, sessionId = ids("session")) {
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let n = 1; n <= count; n++) chat.exchange(`question ${n}`, `answer ${n}`)
  return { sessionId, events }
}

function window(events: SessionEvent[], more: boolean, bounds: Partial<EventsWindow> = {}): WindowReply {
  return { ok: true, window: { events, firstSeq: events[0]?.seq ?? 0, lastSeq: events.at(-1)?.seq ?? 0, sessionLastSeq: events.at(-1)?.seq ?? 0, more, ...bounds } }
}

/** A long session over a daemon that answers each earlier page at once, or holds them while `holding` is set until `release`. */
function longChat(options: { exchanges?: number; profile?: Record<string, unknown> } = {}) {
  const source = log(options.exchanges ?? 300)
  const cursors: number[] = []
  const held: Array<() => void> = []
  let holding = false
  const pageBefore = (seq: number) => {
    const older = source.events.filter((event) => event.seq < seq)
    return window(older.slice(-PAGE), older.length > PAGE)
  }
  const h = appHarness({
    sessionId: source.sessionId,
    height: 24,
    mode: "minimal",
    ...(options.profile ? { profile: options.profile } : {}),
    events: {
      loadWindow: async () => window(source.events.slice(-PAGE), true),
      loadBefore: (_id: SessionId, seq: number) => {
        cursors.push(seq)
        if (!holding) return Promise.resolve(pageBefore(seq))
        return new Promise<WindowReply>((resolve) => held.push(() => resolve(pageBefore(seq))))
      },
    },
  })
  const screen = () => h.text().join("\n")
  const content = () => h.text().map((row) => row.replace(labels, "").trimEnd())
  /** Lets the app finish what the last key started (each page read is a few promise turns). */
  const settle = async () => { for (let turn = 0; turn < 50; turn++) await Bun.sleep(1) }
  return {
    ...h, source, cursors, screen, content, settle,
    hold() { holding = true },
    /** Answers the page that is waiting; the next one waits too while holding. */
    async releaseOne() { held.shift()?.(); await settle() },
    async releaseAll() { holding = false; for (const answer of held.splice(0)) answer(); await settle() },
  }
}

describe("going to the start and back to the latest", () => {
  test("one Home reads every earlier page and lands on the chat's first message, with the start of the session said at the top", async () => {
    const h = longChat()
    await h.app.start()
    await h.settle()
    expect(h.screen()).not.toContain("question 1\n")
    await h.app.onKey(home)
    await h.settle()
    // 300 exchanges of six events over a window of 200: eight more pages, each asked once.
    expect(h.cursors).toHaveLength(Math.ceil((h.source.events.length - PAGE) / PAGE))
    expect(new Set(h.cursors).size).toBe(h.cursors.length)
    expect(h.text().some((row) => /question 1\s*$/.test(row.replace(labels, "")))).toBe(true)
    expect(h.screen()).toContain("start of session")
    expect(h.screen()).toContain("↓ latest")
  })

  test("while Home reads, the rows on screen stay where they were and the top says loading earlier…; then it lands on the first message", async () => {
    const h = longChat()
    await h.app.start()
    await h.settle()
    h.hold()
    await h.app.onKey(home)
    await h.settle()
    const shown = h.content()
    expect(h.screen()).toContain("loading earlier…")
    await h.releaseOne()
    // The page joined above: the reader still sees the same rows, and the next page is already asked for.
    expect(h.content()).toEqual(shown)
    expect(h.screen()).toContain("loading earlier…")
    expect(h.cursors).toHaveLength(2)
    await h.releaseAll()
    for (let page = 0; page < 20 && !h.screen().includes("start of session"); page++) await h.releaseAll()
    expect(h.text().some((row) => /question 1\s*$/.test(row.replace(labels, "")))).toBe(true)
    expect(h.screen()).not.toContain("loading earlier…")
  })

  test("End on the way stops the walk: no further page is asked and the chat is back at its latest", async () => {
    const h = longChat()
    await h.app.start()
    await h.settle()
    h.hold()
    await h.app.onKey(home)
    await h.settle()
    expect(h.cursors).toHaveLength(1)
    await h.app.onKey(end)
    await h.releaseAll()
    expect(h.cursors).toHaveLength(1)
    expect(h.screen()).toContain("answer 300")
    expect(h.screen()).not.toMatch(/↓ latest|loading earlier…/)
  })

  test("scrolling up past what is loaded reads the page in place: the rows on screen are the same before and after it lands", async () => {
    const h = longChat()
    await h.app.start()
    await h.settle()
    h.hold()
    for (let notch = 0; notch < 400 && h.cursors.length === 0; notch++) await h.app.onKey(wheelUp)
    expect(h.cursors).toHaveLength(1)
    const shown = h.content()
    await h.releaseOne()
    expect(h.content()).toEqual(shown)
    // No command was needed, and the next scroll up goes on into the page that came.
    await h.app.onKey(wheelUp)
    expect(h.content()).not.toEqual(shown)
  })

  test("in vim normal mode on an empty prompt, gg goes to the start and G to the latest", async () => {
    const h = longChat({ profile: { vimMode: true } })
    await h.app.start()
    await h.settle()
    // The first Esc loads vim mode; the second leaves insert mode.
    await h.app.onKey("\x1b")
    await h.settle()
    await h.app.onKey("\x1b")
    await h.app.onKey("g")
    await h.app.onKey("g")
    await h.settle()
    expect(h.text().some((row) => /question 1\s*$/.test(row.replace(labels, "")))).toBe(true)
    expect(h.app.editor.text).toBe("")
    await h.app.onKey("G")
    await h.settle()
    expect(h.screen()).toContain("answer 300")
    expect(h.screen()).not.toContain("↓ latest")
  })
})

describe("a sub-agent's thread moves the same way", () => {
  test("Home reaches the brief, the jump pill shows while away, End comes back to its newest note", async () => {
    const sessionId = ids("session")
    const events: SessionEvent[] = []
    const talk = conversation(sessionId, (event) => void events.push(event))
    talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
    talk.emit({ type: "item.started", turnId: "turn_1", itemId: "call_a", kind: "tool_call", meta: { tool: "agent Read the notes", subagent: true, agent: "general-purpose", background: false } })
    talk.emit({ type: "item.started", turnId: "turn_1", itemId: "brief_a", kind: "user_message", meta: { agentParent: "call_a" } })
    talk.emit({ type: "item.completed", itemId: "brief_a", status: "ok", text: "The brief of the sub-agent" })
    for (let n = 1; n <= 80; n++) {
      talk.emit({ type: "item.started", turnId: "turn_1", itemId: `note_${n}`, kind: "agent_message", meta: { agentParent: "call_a" } })
      talk.emit({ type: "item.completed", turnId: "turn_1", itemId: `note_${n}`, status: "ok", text: `note ${n} of the sub-agent` })
    }
    const h = appHarness({
      sessionId, width: 110, height: 30, profile: {},
      events: { loadWindow: async () => window(events, false), loadBefore: async () => window([], false) },
      reply: (command) => {
        if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
        if (command.type === "session.children" || command.type === "task.list") return { ok: true, result: { sessions: [], tasks: [] } } as never
        return undefined
      },
    })
    h.app.applySettings({ onboarded: true })
    await h.app.start()
    await Bun.sleep(5)
    await h.type("\x18\x1b[B")
    await Bun.sleep(5)
    expect(h.text().join("\n")).toContain("╭─ sub-agent ")
    expect(h.text().join("\n")).toContain("note 80 of the sub-agent")
    await h.app.onKey("\x1b[5~")
    expect(h.text().join("\n")).toContain("↓ latest")
    await h.app.onKey(home)
    await Bun.sleep(5)
    expect(h.text().join("\n")).toContain("The brief of the sub-agent")
    await h.app.onKey(end)
    expect(h.text().join("\n")).toContain("note 80 of the sub-agent")
    expect(h.text().join("\n")).not.toContain("↓ latest")
  })

  test("opening a sub-agent's thread while Home waits for an earlier page leaves that thread where it opened", async () => {
    const sessionId = ids("session")
    const events: SessionEvent[] = []
    const talk = conversation(sessionId, (event) => void events.push(event))
    // Enough of the main chat that starting needs no earlier page.
    for (let n = 1; n <= 40; n++) talk.exchange(`question ${n}`, `answer ${n}`)
    talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
    talk.emit({ type: "item.started", turnId: "turn_1", itemId: "call_a", kind: "tool_call", meta: { tool: "agent Read the notes", subagent: true, agent: "general-purpose", background: false } })
    for (let n = 1; n <= 80; n++) {
      talk.emit({ type: "item.started", turnId: "turn_1", itemId: `note_${n}`, kind: "agent_message", meta: { agentParent: "call_a" } })
      talk.emit({ type: "item.completed", turnId: "turn_1", itemId: `note_${n}`, status: "ok", text: `note ${n} of the sub-agent` })
    }
    const held: Array<() => void> = []
    const h = appHarness({
      sessionId, width: 110, height: 30, profile: {},
      events: { loadWindow: async () => window(events, true), loadBefore: () => new Promise<WindowReply>((resolve) => held.push(() => resolve(window([], false)))) },
      reply: (command) => {
        if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
        if (command.type === "session.children" || command.type === "task.list") return { ok: true, result: { sessions: [], tasks: [] } } as never
        return undefined
      },
    })
    h.app.applySettings({ onboarded: true })
    await h.app.start()
    await Bun.sleep(5)
    const pressed = h.app.onKey(home)
    await Bun.sleep(5)
    expect(held.length).toBeGreaterThan(0)
    const opened = h.type("\x18\x1b[B")
    await Bun.sleep(20)
    expect(h.text().join("\n")).toContain("╭─ sub-agent ")
    expect(h.text().join("\n")).toContain("note 80 of the sub-agent")
    for (let turn = 0; turn < 10; turn++) {
      for (const answer of held.splice(0)) answer()
      await Bun.sleep(2)
    }
    await Promise.all([pressed, opened])
    expect(h.text().join("\n")).toContain("note 80 of the sub-agent")
  })
})
