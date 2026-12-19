import { afterAll, expect, test } from "bun:test"
import type { SessionEvent, SessionSummary } from "@mendcode/protocol"
import type { CommandReply, WindowReply } from "@mendcode/client"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"

function chatLog(title: string, hub?: string) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const chat = conversation(sessionId, (event) => events.push(event))
  for (let n = 1; n <= 6; n++) chat.exchange(`${title} question ${n}`, `${title} answer ${n}`)
  return { sessionId, title, events, hub }
}
type ChatLog = ReturnType<typeof chatLog>

/**
 * A terminal on the first of `chats`; a chat with `hub` runs there. `background.list` answers as this machine's daemon does: named
 * with a hub chat, the hub's work for that chat; without, this machine's own.
 */
function terminal(chats: ChatLog[], lists: { hub: (sessionId: string) => object[]; local: object[] }) {
  const asked: Array<string | undefined> = []
  const sessions = (): SessionSummary[] => chats.map((chat, at) => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW - at * 60_000, lastSeq: chat.events.at(-1)?.seq ?? 0, state: "idle", queued: 0, ...(chat.hub ? { hub: chat.hub } : {}) }))
  const h = appHarness({
    width: 120, height: 34, mode: "balanced", directory, tuiControl: true, sessionId: chats[0]!.sessionId,
    reply: (command) => {
      if (command.type === "session.list") return { ok: true, result: { sessions: sessions() } }
      if (command.type === "session.get") return { ok: true, result: { session: sessions().find((entry) => entry.sessionId === command.sessionId), entries: [] } }
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as CommandReply
      if (command.type === "background.list") {
        const named = (command as { sessionId?: string }).sessionId
        asked.push(named)
        return Bun.sleep(30).then(() => ({ ok: true, result: { tasks: named ? lists.hub(named) : lists.local } }) as CommandReply)
      }
      return undefined
    },
    events: {
      loadWindow: async (id) => {
        const log = chats.find((chat) => chat.sessionId === id)!
        const last = log.events.at(-1)!.seq
        return { ok: true, window: { events: log.events, firstSeq: log.events[0]!.seq, lastSeq: last, sessionLastSeq: last, more: false } } as WindowReply
      },
    },
  })
  const frameText = (frame: (typeof h.frames)[number]) => frame.map((line) => line.map((span) => span.text).join("")).join("\n")
  const switchTo = async (target: ChatLog, waitMs: number) => {
    const before = h.frames.length
    await h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: target.sessionId } } }, gseq: 0, at: NOW })
    await Bun.sleep(waitMs)
    return h.frames.slice(before).map(frameText)
  }
  return { ...h, switchTo, asked }
}

const agent = (sessionId: string, command: string) => ({ id: `engine:${ids("item")}`, sessionId, command, startedAt: Date.now() - 60_000, status: "running", kind: "agent" })
const shell = (sessionId: string, command: string) => ({ id: `engine:${ids("item")}`, sessionId, command, startedAt: Date.now() - 60_000, status: "running", kind: "command" })

test("a switch to a hub chat draws its background agents in the chat's first frame, from the hub's list", async () => {
  const [local, remote] = [chatLog("alpha"), chatLog("beta", "vps")]
  const h = terminal([local, remote], { hub: (sessionId) => [agent(sessionId, "Speed up the first paint"), shell(sessionId, "bun test --watch")], local: [] })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(80)
  expect(h.asked).toEqual([undefined])
  const frames = await h.switchTo(remote, 200)
  expect(h.asked).toEqual([undefined, remote.sessionId])
  const chat = frames.filter((frame) => frame.includes("beta answer 6"))
  expect(chat.length).toBeGreaterThan(0)
  expect(chat[0]).toContain("Speed up the first paint")
  expect(chat[0]).toMatch(/Agents\s+1 running/)
})

test("leaving a hub chat for a chat of this machine asks for this machine's list again, and a switch between this machine's chats asks nothing", async () => {
  const [remote, local, other] = [chatLog("beta", "vps"), chatLog("alpha"), chatLog("gamma")]
  const h = terminal([remote, local, other], { hub: (sessionId) => [agent(sessionId, "Speed up the first paint")], local: [agent(local.sessionId, "Review the parser")] })
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(120)
  // Opened on the hub chat: once the list says it is one, its work is asked of the hub.
  expect(h.asked.at(-1)).toBe(remote.sessionId)
  const frames = await h.switchTo(local, 200)
  expect(h.asked.at(-1)).toBeUndefined()
  const chat = frames.filter((frame) => frame.includes("alpha answer 6"))
  expect(chat.at(-1)).toContain("Review the parser")
  expect(chat.at(-1)).not.toContain("Speed up the first paint")
  const count = h.asked.length
  await h.switchTo(other, 120)
  expect(h.asked.length).toBe(count)
})
