import { afterAll, expect, test } from "bun:test"
import type { SessionEvent, SessionId, SessionSummary } from "@mendcode/protocol"
import type { CommandReply, WindowReply } from "@mendcode/client"
import { FIRST_FRAME_HOLD_MS } from "../src/ui/app"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"

function chatLog(title: string, exchanges: number) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let n = 1; n <= exchanges; n++) chat.exchange(`${title} question ${n}`, `${title} answer ${n}`)
  return { sessionId, title, events }
}
type ChatLog = ReturnType<typeof chatLog>

const running = (parentId: SessionId, description: string) => {
  const now = Date.now()
  return { taskId: ids("session"), parentId, rootId: parentId, depth: 1, generation: 1, description, agent: "general", background: true, state: "running", result: "", createdAt: now - 60_000, updatedAt: now }
}

/**
 * A terminal on the first of `chats`, switched with the TUI control's session select (what a click in the sidebar does). `taskList`
 * answers each chat's `task.list`; the history comes after `windowMs`, as a chat on a hub reads it here while its list comes from the hub.
 */
function terminal(chats: ChatLog[], options: { taskList: (sessionId: string) => Promise<CommandReply>; windowMs?: number; start?: ChatLog; parents?: Map<string, SessionId> }) {
  const sessions = (): SessionSummary[] => chats.map((chat, at) => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW - at * 60_000, lastSeq: chat.events.at(-1)?.seq ?? 0, state: "idle", queued: 0, ...(options.parents?.get(chat.sessionId) ? { parentId: options.parents.get(chat.sessionId)! } : {}) }))
  const h = appHarness({
    width: 120, height: 34, mode: "balanced", directory, tuiControl: true, sessionId: (options.start ?? chats[0]!).sessionId,
    reply: (command) => {
      if (command.type === "session.list") return { ok: true, result: { sessions: sessions() } }
      if (command.type === "session.get") return { ok: true, result: { session: sessions().find((entry) => entry.sessionId === command.sessionId), entries: [] } }
      if (command.type === "task.list") return options.taskList(command.sessionId ?? "")
      return undefined
    },
    events: {
      loadWindow: async (id) => {
        if (options.windowMs) await Bun.sleep(options.windowMs)
        const log = chats.find((chat) => chat.sessionId === id)!
        const last = log.events.at(-1)!.seq
        return { ok: true, window: { events: log.events, firstSeq: log.events[0]!.seq, lastSeq: last, sessionLastSeq: last, more: false } } as WindowReply
      },
    },
  })
  const frameText = (frame: (typeof h.frames)[number]) => frame.map((line) => line.map((span) => span.text).join("")).join("\n")
  /** Switches to `target` and returns every frame drawn until `waitMs` later. */
  const switchTo = async (target: ChatLog, waitMs: number) => {
    const before = h.frames.length
    await h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: target.sessionId } } }, gseq: 0, at: NOW })
    await Bun.sleep(waitMs)
    return h.frames.slice(before).map(frameText)
  }
  return { ...h, switchTo }
}

const answered = (tasks: object[]) => ({ ok: true, result: { tasks } }) as CommandReply
const later = <T>(ms: number, value: T) => Bun.sleep(ms).then(() => value)

test("a switch to a chat whose sub-agents' list comes after its history draws the Agents strip in the chat's first frame", async () => {
  const [a, b] = [chatLog("alpha", 12), chatLog("beta", 12)]
  const watch = running(b.sessionId, "Watch the build")
  const h = terminal([a, b], { windowMs: 5, taskList: (sessionId) => later(sessionId === b.sessionId ? 80 : 0, answered(sessionId === b.sessionId ? [watch] : [])) })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(20)
  const frames = await h.switchTo(b, 160)
  const chat = frames.filter((frame) => frame.includes("beta answer 12"))
  expect(chat.length).toBeGreaterThan(0)
  for (const frame of chat) expect(frame).toMatch(/Agents\s+1 running/)
  expect(chat[0]).toContain("Watch the build")
  // No empty chat is drawn while the two are on their way: the left chat stays until the new one is whole.
  expect(frames.findIndex((frame) => frame.includes("beta answer 12"))).toBe(0)
})

test("a switch made while the left chat's list is still on its way asks for the next chat's at once", async () => {
  const [a, b] = [chatLog("alpha", 12), chatLog("beta", 12)]
  const watch = running(b.sessionId, "Watch the build")
  // The left chat's lists never come back after the start (a slow hub, a busy chat asked again and again).
  let started = false
  const asked: string[] = []
  const h = terminal([a, b], { taskList: (sessionId) => {
    asked.push(sessionId)
    if (sessionId === a.sessionId) return started ? new Promise<CommandReply>(() => {}) : Promise.resolve(answered([]))
    return later(40, answered([watch]))
  } })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(20)
  started = true
  // A sub-agent of the open chat changed: its list is asked again and is still out when the user switches.
  await h.app.onGlobal({ type: "task.changed", sessionId: ids("session"), parentId: a.sessionId, gseq: 0, at: NOW })
  await Bun.sleep(5)
  expect(asked.filter((id) => id === a.sessionId).length).toBe(2)
  const frames = await h.switchTo(b, 120)
  expect(asked).toContain(b.sessionId)
  const chat = frames.filter((frame) => frame.includes("beta answer 12"))
  expect(chat.length).toBeGreaterThan(0)
  for (const frame of chat) expect(frame).toMatch(/Agents\s+1 running/)
})

test("back in a chat whose first list is still on its way, that older answer does not replace the newer one", async () => {
  const [a, b] = [chatLog("alpha", 12), chatLog("beta", 12)]
  const watch = running(a.sessionId, "Watch the build")
  let late: ((reply: CommandReply) => void) | undefined
  let hold = false
  const h = terminal([a, b], { taskList: (sessionId) => {
    if (sessionId !== a.sessionId) return Promise.resolve(answered([]))
    if (hold) { hold = false; return new Promise<CommandReply>((resolve) => { late = resolve }) }
    return Promise.resolve(answered([]))
  } })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(20)
  hold = true
  await h.app.onGlobal({ type: "task.changed", sessionId: ids("session"), parentId: a.sessionId, gseq: 0, at: NOW })
  await Bun.sleep(5)
  await h.switchTo(b, 60)
  await h.switchTo(a, 60)
  late!(answered([watch]))
  await Bun.sleep(10)
  h.app.render()
  expect(h.text().join("\n")).not.toContain("1 running")
})

test("a list that does not come back holds the chat no longer than the cap", async () => {
  const [a, b] = [chatLog("alpha", 12), chatLog("beta", 12)]
  const h = terminal([a, b], { taskList: (sessionId) => sessionId === b.sessionId ? new Promise<CommandReply>(() => {}) : Promise.resolve(answered([])) })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(20)
  const frames = await h.switchTo(b, FIRST_FRAME_HOLD_MS + 80)
  expect(frames.some((frame) => frame.includes("beta answer 12"))).toBe(true)
})

test("leaving a sub-agent's own chat asks for the next chat's sub-agents, not for the parent it left", async () => {
  const [a, child, b] = [chatLog("alpha", 6), chatLog("helper", 6), chatLog("beta", 12)]
  const watch = running(b.sessionId, "Watch the build")
  const asked: string[] = []
  const h = terminal([a, child, b], { start: child, parents: new Map([[child.sessionId as string, a.sessionId]]), taskList: (sessionId) => {
    asked.push(sessionId)
    return later(10, answered(sessionId === b.sessionId ? [watch] : []))
  } })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(40)
  asked.length = 0
  const frames = await h.switchTo(b, 80)
  expect(asked).toEqual([b.sessionId])
  const chat = frames.filter((frame) => frame.includes("beta answer 12"))
  expect(chat.length).toBeGreaterThan(0)
  for (const frame of chat) expect(frame).toMatch(/Agents\s+1 running/)
})
