import { afterAll, expect, test } from "bun:test"
import type { EventsWindow, SessionEvent, SessionId, SessionSummary, TaskRecord } from "@mendcode/protocol"
import type { WindowReply } from "@mendcode/client"
import { KEPT_SESSIONS } from "../src/ui/app/session-cache"
import { appHarness, cleanTemps, conversation, ids, NOW, plain } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"
const settle = () => Bun.sleep(2)

/** One chat's log: `exchanges` finished turns, the last answer naming the chat. */
function chatLog(title: string, exchanges: number) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let n = 1; n <= exchanges; n++) chat.exchange(`${title} question ${n}`, `${title} answer ${n}`)
  return { sessionId, title, events }
}
type ChatLog = ReturnType<typeof chatLog>

function window(events: SessionEvent[], more: boolean, sessionLastSeq: number, bounds: Partial<EventsWindow> = {}): WindowReply {
  return { ok: true, window: { events, firstSeq: events[0]?.seq ?? 0, lastSeq: events.at(-1)?.seq ?? 0, sessionLastSeq, more, ...bounds } }
}

/**
 * A terminal on a parent chat with `children` sub-agents (child sessions of one folder, which the folder's list does not hold), switched
 * with the TUI control's session select as the strip's rows are. Every frame is kept, so a frame drawn mid-switch is seen.
 */
function family(children: number) {
  const parent = chatLog("parent", 6)
  const kids = Array.from({ length: children }, (_, n) => chatLog(`child${n + 1}`, 6))
  const byId = new Map<string, ChatLog>([parent, ...kids].map((chat) => [chat.sessionId, chat]))
  const tasks: TaskRecord[] = kids.map((kid, n) => ({ taskId: kid.sessionId, parentId: parent.sessionId, rootId: parent.sessionId, depth: 1, generation: 1, description: `Agent ${n + 1} task`, agent: "general", background: false, state: "completed", result: "", createdAt: NOW - 60_000, updatedAt: NOW - 1_000 }) as TaskRecord)
  const summary = (chat: ChatLog): SessionSummary => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW, lastSeq: chat.events.at(-1)?.seq ?? 0, state: "idle", queued: 0, ...(chat === parent ? {} : { parentId: parent.sessionId }) }) as SessionSummary
  const windows: string[] = []
  const h = appHarness({
    width: 120, height: 30, mode: "balanced", directory, tuiControl: true, sessionId: parent.sessionId,
    reply: (command) => {
      if (command.type === "session.list") return { ok: true, result: { sessions: [summary(parent)] } }
      if (command.type === "session.get") return { ok: true, result: { session: summary(byId.get(command.sessionId)!), entries: [] } }
      if (command.type === "task.list") return { ok: true, result: { tasks: command.sessionId === parent.sessionId ? tasks : [] } }
      return undefined
    },
    events: {
      loadWindow: async (id) => {
        windows.push(id)
        const log = byId.get(id)!
        return window(log.events.slice(-200), log.events.length > 200, log.events.at(-1)?.seq ?? 0)
      },
      loadBefore: async (id, seq) => {
        const log = byId.get(id)!
        const older = log.events.filter((event) => event.seq < seq)
        return window(older.slice(-200), older.length > 200, log.events.at(-1)?.seq ?? 0)
      },
      loadAfter: async (id, seq, limit) => {
        const log = byId.get(id)!
        const newer = log.events.filter((event) => event.seq > seq).slice(0, limit)
        return window(newer, false, log.events.at(-1)?.seq ?? 0, newer.length ? {} : { firstSeq: seq, lastSeq: seq })
      },
    },
  })
  /** Switches to `sessionId`; the frames drawn from the switch on, as text. */
  const switchTo = async (sessionId: SessionId) => {
    const from = h.frames.length
    await h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: sessionId } } }, gseq: 0, at: NOW })
    await settle()
    h.app.render()
    return h.frames.slice(from).map((frame) => frame.map(plain).join("\n"))
  }
  return { h, parent, kids, switchTo, windowsOf: (id: string) => windows.filter((entry) => entry === id).length }
}

test("a sub-agent opened for the first time draws whole in its first frame: its name, its parent and its last answer, never a placeholder or a blank chat", async () => {
  const { h, parent, kids, switchTo } = family(3)
  await h.app.start()
  await settle()
  h.app.render()
  expect(h.text().join("\n")).toContain("parent answer 6")
  let left = parent.title
  for (const kid of kids) {
    const frames = await switchTo(kid.sessionId)
    const at = Number(kid.title.slice("child".length))
    // Until its window lands the chat left stays on screen whole; from the sub-agent's first frame on, all of it is there.
    const first = frames.findIndex((frame) => frame.includes(`${kid.title} answer`))
    expect(first).toBeGreaterThanOrEqual(0)
    for (const frame of frames.slice(0, first)) expect(frame).toContain(`${left} answer 6`)
    for (const frame of frames.slice(first)) {
      expect(frame).toContain(`${kid.title} answer 6`)
      expect(frame).toContain(`Agent ${at} task`)
      expect(frame).toContain("of parent")
      expect(frame).not.toContain("◆ sub-agent")
    }
    left = kid.title
  }
})

test("a family switch reads neither the folder's list nor the strip's list a second time", async () => {
  const { h, kids, switchTo } = family(2)
  await h.app.start()
  await settle()
  const lists = h.sentOf("session.list").length
  const tasks = h.sentOf("task.list").length
  await switchTo(kids[0]!.sessionId)
  await switchTo(kids[1]!.sessionId)
  expect(h.sentOf("session.list").length).toBe(lists)
  expect(h.sentOf("task.list").length - tasks).toBe(2)
  // One detail per switch: the folder check, the title and the resume questions share it.
  expect(h.sentOf("session.get").filter((command) => command.sessionId === kids[1]!.sessionId)).toHaveLength(1)
})

test("a kept sub-agent comes back in its first frame, with no window read and no frame of an empty chat", async () => {
  const { h, parent, kids, switchTo, windowsOf } = family(2)
  await h.app.start()
  await settle()
  await switchTo(kids[0]!.sessionId)
  await switchTo(kids[1]!.sessionId)
  const back = await switchTo(kids[0]!.sessionId)
  expect(windowsOf(kids[0]!.sessionId)).toBe(1)
  expect(back.length).toBeGreaterThan(0)
  for (const frame of back) expect(frame.includes("child1 answer 6") || frame.includes("child2 answer 6")).toBe(true)
  expect(back.at(-1)).toContain("child1 answer 6")
  const up = await switchTo(parent.sessionId)
  expect(windowsOf(parent.sessionId)).toBe(1)
  for (const frame of up) expect(frame.includes("parent answer 6") || frame.includes("child1 answer 6")).toBe(true)
})

test("the kept sub-agents stay bounded: past the last four left, the oldest opens from its window again", async () => {
  const { h, parent, kids, switchTo, windowsOf } = family(KEPT_SESSIONS + 1)
  await h.app.start()
  await settle()
  for (const kid of kids) await switchTo(kid.sessionId)
  // Left in order: the parent, then child1 to child4; the parent is the one past the four kept.
  const frames = await switchTo(parent.sessionId)
  expect(windowsOf(parent.sessionId)).toBe(2)
  // Read again, it still never draws an empty chat: the sub-agent left stays until the parent's window is in.
  for (const frame of frames) expect(frame.includes("parent answer 6") || frame.includes(`${kids.at(-1)!.title} answer 6`)).toBe(true)
  // The sub-agent left last is still kept.
  await switchTo(kids.at(-2)!.sessionId)
  expect(windowsOf(kids.at(-2)!.sessionId)).toBe(1)
})
