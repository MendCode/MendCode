import { afterAll, expect, test } from "bun:test"
import type { EventsWindow, PermissionMode, RequestId, SessionEvent, SessionId, SessionSummary, TurnId } from "@mendcode/protocol"
import type { CommandInput, CommandReply, WindowReply } from "@mendcode/client"
import { FIRST_FRAME_HOLD_MS } from "../src/ui/app"
import { appHarness, cleanTemps, conversation, ids, NOW, plain } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"
/** A daemon slower than the hold of the first frame: what is drawn meanwhile is what these tests are about. */
const SLOW = FIRST_FRAME_HOLD_MS + 200

function chatLog(title: string, permission: PermissionMode = "ask") {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  const talk = conversation(sessionId, (event) => events.push(event))
  talk.exchange(`${title} question 1`, `${title} answer 1`)
  return { sessionId, title, permission, model: `model-${title}`, state: "idle" as SessionSummary["state"], events, talk }
}
type Chat = ReturnType<typeof chatLog>

const bounds = (events: SessionEvent[], log: SessionEvent[], seq = 0, more = false): EventsWindow => ({ events, firstSeq: events[0]?.seq ?? seq, lastSeq: events.at(-1)?.seq ?? seq, sessionLastSeq: log.at(-1)!.seq, more })

/** A turn that waits for an approval, as the engine emits it. */
function askApproval(chat: Chat) {
  const turnId: TurnId = ids("turn")
  const requestId: RequestId = ids("request")
  chat.talk.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.talk.emit({ type: "server.request", turnId, requestId, kind: "approval", title: `Run ${chat.title}`, detail: "touch x" })
  chat.talk.emit({ type: "foreground.state", state: "waiting_approval" })
  chat.state = "waiting_approval"
  return () => {
    chat.talk.emit({ type: "server.request.resolved", requestId, resolution: "abandoned" })
    chat.talk.emit({ type: "turn.cancelled", turnId, by: "user" })
    chat.talk.emit({ type: "foreground.state", state: "idle" })
    chat.state = "idle"
  }
}

/**
 * A terminal over chats of one folder. Each request about a chat is answered `lags` ms later, with what the daemon held when it was
 * asked, as a busy daemon does. `unlisted` chats are missing from the folder's list, so their folder comes from their detail;
 * `limit` is how many events an opening window holds.
 */
async function terminal(chats: Chat[], { unlisted = [], limit = 200 }: { unlisted?: Chat[]; limit?: number } = {}) {
  const lags = new Map<string, number>()
  const lag = async (id: string | undefined) => { const ms = lags.get(id ?? "") ?? 0; if (ms) await Bun.sleep(ms) }
  /** Commands that are never answered. */
  const mute = new Set<string>()
  const summary = (chat: Chat): SessionSummary => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW, lastSeq: chat.events.at(-1)!.seq, state: chat.state, queued: 0, permission: chat.permission })
  const answer = (command: CommandInput): CommandReply | undefined => {
    const chat = chats.find((entry) => entry.sessionId === (command as { sessionId?: string }).sessionId)
    if (command.type === "session.list") return { ok: true, result: { sessions: chats.filter((entry) => !unlisted.includes(entry)).map(summary) } }
    if (command.type === "session.get") return { ok: true, result: { session: summary(chat!), entries: [] } }
    if (command.type === "task.list") return { ok: true, result: { tasks: [] } }
    if (command.type === "models.list") return { ok: true, result: { effective: { model: chat!.model }, models: [], roles: {} } }
    if (command.type === "agents.list") return { ok: true, result: { agents: [], current: "build" } }
    return undefined
  }
  const read = (id: SessionId) => chats.find((chat) => chat.sessionId === id)!.events
  const times: number[] = []
  const h = appHarness({
    width: 140, height: 34, mode: "balanced", directory, tuiControl: true, sessionId: chats[0]!.sessionId,
    reply: async (command) => {
      if (mute.has(command.type)) return new Promise<CommandReply>(() => {})
      const reply = answer(command)
      await lag((command as { sessionId?: string }).sessionId)
      return reply ?? { ok: true }
    },
    events: {
      loadWindow: async (id) => { const window = bounds(read(id).slice(-limit), read(id), 0, read(id).length > limit); await lag(id); return { ok: true, window } as WindowReply },
      loadBefore: async (id, seq) => { const older = read(id).filter((event) => event.seq < seq); const window = bounds(older.slice(-limit), read(id), 0, older.length > limit); await lag(id); return { ok: true, window } as WindowReply },
      loadAfter: async (id, seq) => { const window = bounds(read(id).filter((event) => event.seq > seq), read(id), seq); await lag(id); return { ok: true, window } as WindowReply },
    },
  })
  const push = h.frames.push.bind(h.frames)
  h.frames.push = (...rows) => { times.push(performance.now()); return push(...rows) }
  const base = h.frames.length
  h.app.applySettings({ onboarded: true, reducedMotion: true })
  await h.app.start()
  await Bun.sleep(20)
  const choose = (chat: Chat) => h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: chat.sessionId } } }, gseq: 0, at: NOW } as never)
  /** Every frame drawn from `from` on, with how long after `at` it was. */
  const since = (from: number, at: number) => h.frames.slice(from).map((frame, n) => ({ ms: Math.round(times[from - base + n]! - at), text: frame.map(plain).join("\n") }))
  /** Switches and returns every frame drawn until `wait` ms later. */
  const switchTo = async (chat: Chat, wait: number) => {
    const [from, at] = [h.frames.length, performance.now()]
    void choose(chat)
    await Bun.sleep(wait)
    return since(from, at)
  }
  /** Clicks the chat's row in the sidebar: unlike `choose`, whose requests go one after the other, it does not wait for a switch under way. */
  const click = (chat: Chat) => {
    const rows = h.text()
    const row = rows.findIndex((text) => text.includes(`· ${chat.title}`))
    if (row < 0) throw new Error(`no sidebar row for ${chat.title}:\n${rows.join("\n")}`)
    const at = `${rows[row]!.indexOf(chat.title) + 1};${row + 1}`
    void h.app.onInput(`\x1b[<0;${at}M`)
    void h.app.onInput(`\x1b[<0;${at}m`)
  }
  return { ...h, lags, mute, choose, click, since, switchTo, screen: () => h.text().join("\n") }
}

test("going back to a chat that moved on while away never draws it as it was left: not its answered approval, its old last message nor the other chat's model", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const settle = askApproval(a)
  const h = await terminal([a, b])
  expect(h.screen()).toContain("Allow Run alpha?")
  await h.switchTo(b, 40)
  expect(h.screen()).toContain("beta answer 1")
  settle()
  a.talk.exchange("alpha question 2", "alpha answer 2")
  h.lags.set(a.sessionId, SLOW)
  const frames = await h.switchTo(a, SLOW + 150)
  const first = frames.findIndex((frame) => frame.text.includes("alpha answer 2"))
  expect(first).toBeGreaterThanOrEqual(0)
  // Until the truth is in, the chat left stays whole on screen; then the chosen one is drawn whole.
  for (const { text } of frames.slice(0, first)) expect(text).toContain("beta answer 1")
  for (const { text } of frames) expect(text).not.toContain("Allow Run alpha?")
  for (const { text } of frames.slice(first)) {
    expect(text).toContain("model-alpha")
    expect(text).not.toContain("model-beta")
  }
  expect(frames[first]!.ms).toBeLessThan(SLOW + 100)
})

test("a chat opened with an approval pending draws it in its first frame, with its own model and no blank frame before", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  askApproval(b)
  const h = await terminal([a, b])
  h.lags.set(b.sessionId, SLOW)
  const frames = await h.switchTo(b, SLOW + 150)
  const first = frames.findIndex((frame) => frame.text.includes("beta answer 1"))
  expect(first).toBeGreaterThanOrEqual(0)
  for (const { text } of frames.slice(0, first)) expect(text).toContain("alpha answer 1")
  for (const { text } of frames.slice(first)) {
    expect(text).toContain("Allow Run beta?")
    expect(text).toContain("model-beta")
  }
})

test("an approval that came while the chat was away is in its first frame, and a key pressed before that answers nothing", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  askApproval(a)
  const h = await terminal([a, b])
  await h.switchTo(b, 40)
  h.lags.set(a.sessionId, SLOW)
  void h.choose(a)
  await Bun.sleep(60)
  expect(h.screen()).not.toContain("Allow Run alpha?")
  // The approval is not on screen yet: Enter must not approve what the user has not seen.
  await h.app.onKey("\r")
  expect(h.sentOf("request.resolve")).toEqual([])
  await Bun.sleep(SLOW + 60)
  expect(h.screen()).toContain("Allow Run alpha?")
})

test("typing while the chat left is still on screen shows the one it goes to; nothing is sent to a chat not seen", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const h = await terminal([a, b])
  h.lags.set(b.sessionId, SLOW)
  void h.choose(b)
  await Bun.sleep(60)
  expect(h.screen()).toContain("alpha answer 1")
  // Enter alone only shows the chat switched to.
  await h.app.onKey("\r")
  expect(h.screen()).not.toContain("alpha answer 1")
  await h.app.onKey("h")
  await h.app.onKey("i")
  expect(h.sentOf("user.submit")).toEqual([])
  await h.app.onKey("\r")
  expect(h.sentOf("user.submit")).toMatchObject([{ sessionId: b.sessionId, text: "hi" }])
})

test("an approval already read but not drawn yet, its chat still waiting for the model, is shown by a key and not answered by it", async () => {
  for (const key of ["\r", "y", "1"]) {
    const [a, b] = [chatLog("alpha"), chatLog("beta")]
    askApproval(b)
    const h = await terminal([a, b])
    h.mute.add("models.list")
    void h.choose(b)
    await Bun.sleep(60)
    expect(h.screen()).not.toContain("Allow Run beta?")
    await h.app.onKey(key)
    await Bun.sleep(20)
    expect(h.sentOf("request.resolve")).toEqual([])
    expect(h.screen()).toContain("Allow Run beta?")
  }
})

test("A → B → C in a hurry ends on C: B's late answers draw nothing and move nothing", async () => {
  for (const hidden of [false, true]) {
    const [a, b, c] = [chatLog("alpha"), chatLog("beta"), chatLog("gamma")]
    // Not in the folder's list, B's folder comes from its detail: the switch to it waits for that answer before it moves.
    const h = await terminal([a, b, c], { unlisted: hidden ? [b] : [] })
    h.lags.set(b.sessionId, 300)
    h.lags.set(c.sessionId, 80)
    const [from, at] = [h.frames.length, performance.now()]
    void h.choose(b)
    await Bun.sleep(30)
    h.click(c)
    await Bun.sleep(500)
    expect(h.app.sessionId).toBe(c.sessionId)
    expect(h.screen()).toContain("gamma answer 1")
    for (const { text } of h.since(from, at)) expect(text).not.toContain("beta answer")
    expect(h.subscriptions.map((entry) => entry.sessionId)).not.toContain(b.sessionId)
  }
})

test("choosing the open chat again while another is still on its way stays in it, still subscribed", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const h = await terminal([a, b], { unlisted: [b] })
  h.lags.set(b.sessionId, 120)
  void h.choose(b)
  await Bun.sleep(20)
  h.click(a)
  await Bun.sleep(250)
  expect(h.app.sessionId).toBe(a.sessionId)
  expect(h.screen()).toContain("alpha answer 1")
  expect(h.sentOf("client.unsubscribe")).toEqual([])
})

test("a model that does not come back holds the chat no longer than the cap, and the other chat's is not shown as its own", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const h = await terminal([a, b])
  expect(h.screen()).toContain("model-alpha")
  h.mute.add("models.list")
  const frames = await h.switchTo(b, FIRST_FRAME_HOLD_MS + 80)
  expect(frames.at(-1)!.text).toContain("beta answer 1")
  expect(frames.at(-1)!.text).not.toContain("model-alpha")
})

test("a chat whose mode and state were set before its opening window opens with them, not as an idle one that asks", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta", "plan")]
  b.talk.emit({ type: "session.permission", mode: "plan" })
  b.talk.emit({ type: "turn.started", turnId: ids("turn"), queueId: ids("queue") })
  b.talk.emit({ type: "foreground.state", state: "generating" })
  b.state = "generating"
  for (let n = 0; n < 60; n++) {
    const itemId = ids("item")
    b.talk.emit({ type: "item.started", turnId: b.events.findLast((event) => event.type === "turn.started")!.turnId, itemId, kind: "agent_message" })
    b.talk.emit({ type: "item.completed", itemId, status: "ok", text: `beta step ${n + 1}` })
  }
  const h = await terminal([a, b], { limit: 100 })
  await h.switchTo(b, 60)
  expect(h.screen()).toContain("beta step 60")
  expect(h.app.transcript.permissionMode).toBe("plan")
  expect(h.app.transcript.foreground).toBe("generating")
})

test("choosing an opening chat again does not lose the mode the daemon holds for it", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  b.permission = "plan"
  const h = await terminal([a, b])
  h.lags.set(b.sessionId, 120)
  void h.choose(b)
  await Bun.sleep(20)
  h.click(b)
  await Bun.sleep(300)
  expect(h.app.transcript.permissionMode).toBe("plan")
})

test("a click on the list while an approval read but not drawn waits still opens the chat clicked", async () => {
  const [a, b, c] = [chatLog("alpha"), chatLog("beta"), chatLog("gamma")]
  askApproval(b)
  const h = await terminal([a, b, c])
  h.mute.add("models.list")
  void h.choose(b)
  await Bun.sleep(60)
  expect(h.screen()).not.toContain("Allow Run beta?")
  h.mute.delete("models.list")
  h.click(c)
  await Bun.sleep(300)
  expect(h.app.sessionId).toBe(c.sessionId)
  expect(h.sentOf("request.resolve")).toEqual([])
})

test("a paste begun before an approval is on screen never answers it, wherever the reads cut it", async () => {
  const paste = "\x1b[200~1\x1b[201~"
  const reads = [...Array.from({ length: paste.length - 1 }, (_, i) => [paste.slice(0, i + 1), paste.slice(i + 1)]), ["\x1b", "[200~", "1\x1b[201~"]]
  for (const chunks of reads) {
    const [a, b] = [chatLog("alpha"), chatLog("beta")]
    askApproval(b)
    const h = await terminal([a, b])
    h.mute.add("models.list")
    void h.choose(b)
    await Bun.sleep(60)
    expect(h.screen()).not.toContain("Allow Run beta?")
    for (const chunk of chunks) await h.app.onInput(chunk)
    await Bun.sleep(20)
    expect({ chunks, sent: h.sentOf("request.resolve") }).toEqual({ chunks, sent: [] })
  }
}, 30_000)

test("going back to a kept chat shows the mode the daemon holds for it", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  a.permission = "full"
  const h = await terminal([a, b])
  await h.switchTo(b, 80)
  await h.switchTo(a, 200)
  expect(h.screen()).toContain("alpha answer 1")
  expect(h.screen().toLowerCase()).toContain("full access")
})

test("an agent list that does not come back does not keep the chat's model off the screen", async () => {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const h = await terminal([a, b])
  h.mute.add("agents.list")
  const frames = await h.switchTo(b, FIRST_FRAME_HOLD_MS + 80)
  expect(frames.at(-1)!.text).toContain("model-beta")
})
