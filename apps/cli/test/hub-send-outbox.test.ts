import { afterEach, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import type { SessionEvent } from "@mendcode/protocol"
import { appHarness, cleanTemps, conversation, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

const HELD = { ok: true, result: { held: true } } as CommandReply
const GIVEN_UP = { ok: false, error: { code: "forbidden", message: "[SYNC]: vps could not be reached for 10 minutes, so this message was not sent" } } as CommandReply

/** A chat another machine (`vps`) runs, on a fake daemon whose answer to a prompt the test sets (`next`) or holds back (`pending`). */
function hubChat(/** Events of the chat that are not loaded. */ before = 0) {
  const control: { next: CommandReply; pending?: Promise<CommandReply> } = { next: HELD }
  const h = appHarness({ dataDir: tempDir(), directory: "/repo", reply: (command: CommandInput) => {
    if (command.type === "user.submit") return (control.pending ?? control.next) as CommandReply
    if (command.type === "prompt.record") return { ok: true, result: {} } as CommandReply
    // The list names the machine that runs the chat, as the daemon's does for a hub chat's copy.
    if (command.type === "session.list") return { ok: true, result: { sessions: [{ sessionId: h.sessionId, directory: "/repo", title: "Hub chat", createdAt: 1, updatedAt: 2, hub: "vps" }] } } as CommandReply
    return undefined
  } })
  h.app.applySettings({ onboarded: true })
  h.app.onConnection("connected")
  const chat = conversation(h.sessionId, (event) => h.app.onEvent({ ...event, seq: event.seq + before }))
  chat.exchange("earlier", "an answer")
  return Object.assign(h, { control, chat })
}
type Bench = ReturnType<typeof hubChat>
const screen = (h: Bench) => { h.app.render(); return h.text().join("\n") }
/** The connection drops and comes back: everything waiting is asked about again at once. */
async function reconnect(h: Bench) {
  h.app.onConnection("disconnected")
  h.app.onConnection("connected")
  await Bun.sleep(5)
}
/** How many times `text` is on screen. */
const shown = (h: Bench, text: string) => screen(h).split(text).length - 1
/** The machine that runs the chat passes the message through its queue and starts its turn: the events its copy brings here. */
function hubTurn(h: Bench, text: string) {
  const queueId = "q-hub"
  h.chat.emit({ type: "queue.changed", queue: [{ queueId, preview: text }] })
  expect(screen(h)).not.toContain("queued")
  expect(shown(h, text)).toBe(1)
  h.chat.emit({ type: "turn.started", turnId: "t-hub", queueId })
  h.chat.emit({ type: "queue.changed", queue: [] })
  h.chat.emit({ type: "foreground.state", state: "generating" })
  h.chat.emit({ type: "item.started", turnId: "t-hub", itemId: "i-hub", kind: "user_message" })
  h.chat.emit({ type: "item.completed", itemId: "i-hub", status: "ok", text })
}
const requestIds = (h: Bench) => (h.sentOf("user.submit") as Array<{ clientRequestId?: string }>).map((command) => command.clientRequestId)

describe("a message for a chat another machine runs never vanishes", () => {
  test("an older page with the same words takes nothing of a message that still waits", async () => {
    const h = hubChat(100)
    await h.type("continue\r")
    expect(screen(h)).toContain("out of reach")
    const older: SessionEvent[] = []
    conversation(h.sessionId, (event) => older.push(event)).exchange("continue", "an older answer")
    h.app.transcript.prepend(older)
    expect(h.app.transcript.sending.count).toBe(1)
    expect(screen(h)).toContain("out of reach")
    expect(shown(h, "continue")).toBe(2)
  })

  test("held for the hub, it shows in the chat saying it waits; asked about again with the same request id, it is the chat's own message once it arrives", async () => {
    const h = hubChat()
    await h.type("hello hub\r")
    expect(h.app.editor.text).toBe("")
    expect(shown(h, "hello hub")).toBe(1)
    expect(screen(h)).toContain("out of reach")
    expect(screen(h)).not.toContain("queued")
    // Still waiting: the message stays, once.
    await reconnect(h)
    expect(shown(h, "hello hub")).toBe(1)
    // Sent: the daemon answers with the hub's answer; the message stays as sent, no longer waiting.
    h.control.next = { ok: true, result: { queueId: "q1" } } as CommandReply
    await reconnect(h)
    expect(shown(h, "hello hub")).toBe(1)
    expect(screen(h)).not.toContain("out of reach")
    hubTurn(h, "hello hub")
    expect(shown(h, "hello hub")).toBe(1)
    const ids = requestIds(h)
    expect(ids.length).toBe(3)
    expect(new Set(ids).size).toBe(1)
  })

  test("given up (the hub stayed out of reach), it comes back to the prompt whole, with the reason", async () => {
    const h = hubChat()
    const long = `${"a long message ".repeat(20)}end`
    await h.type(`${long}\r`)
    expect(h.app.editor.text).toBe("")
    h.control.next = GIVEN_UP
    await reconnect(h)
    expect(h.app.editor.text).toBe(long)
    expect(screen(h)).toContain("was not sent")
  })

  test("given up while something else is typed, it is kept in the prompt history instead of being lost", async () => {
    const h = hubChat()
    await h.type("first\r")
    await h.type("draft in progress")
    h.control.next = GIVEN_UP
    await reconnect(h)
    expect(h.app.editor.text).toBe("draft in progress")
    expect(h.sentOf("prompt.record")).toEqual([expect.objectContaining({ text: "first", kind: "draft" })])
  })

  test("sent to an idle chat, it shows at once as a sent message, never as queued, and the chat's own copy takes its place without a gap or a second one", async () => {
    const h = hubChat()
    let answer!: (reply: CommandReply) => void
    h.control.pending = new Promise<CommandReply>((resolve) => { answer = resolve })
    const sending = h.type("right away\r")
    await Bun.sleep(5)
    expect(shown(h, "right away")).toBe(1)
    expect(screen(h)).not.toContain("queued")
    answer({ ok: true, result: { queueId: "q-hub" } } as CommandReply)
    await sending
    // Answered, the hub's events not here yet: still shown, still not queued.
    expect(shown(h, "right away")).toBe(1)
    expect(screen(h)).not.toContain("queued")
    hubTurn(h, "right away")
    expect(shown(h, "right away")).toBe(1)
    // The chat's own copy is the one left: its answer follows it, not the other way round.
    h.chat.emit({ type: "item.started", turnId: "t-hub", itemId: "i-answer", kind: "agent_message" })
    h.chat.emit({ type: "item.completed", itemId: "i-answer", status: "ok", text: "the answer" })
    const rows = screen(h)
    expect(rows.indexOf("right away")).toBeLessThan(rows.indexOf("the answer"))
  })

  test("sent while the chat's turn runs, it is queued as in a chat this machine runs", async () => {
    const h = hubChat()
    h.chat.emit({ type: "turn.started", turnId: "t-busy", queueId: "q-busy" })
    h.chat.emit({ type: "foreground.state", state: "generating" })
    let answer!: (reply: CommandReply) => void
    h.control.pending = new Promise<CommandReply>((resolve) => { answer = resolve })
    const sending = h.type("after this\r")
    await Bun.sleep(5)
    expect(screen(h)).toContain("1 queued")
    expect(shown(h, "after this")).toBe(1)
    answer({ ok: true, result: { queueId: "q2" } } as CommandReply)
    await sending
  })

  test("a message from another terminal does not take the place of one still waiting here", async () => {
    const h = hubChat()
    await h.type("mine waits\r")
    const other = (id: string, text: string) => {
      h.chat.emit({ type: "item.started", turnId: "t-other", itemId: id, kind: "user_message" })
      h.chat.emit({ type: "item.completed", itemId: id, status: "ok", text })
    }
    h.chat.emit({ type: "turn.started", turnId: "t-other", queueId: "q-other" })
    other("i-other", "theirs came first")
    expect([shown(h, "mine waits"), shown(h, "theirs came first")]).toEqual([1, 1])
    // It is still followed: given up, it says so.
    h.control.next = GIVEN_UP
    await reconnect(h)
    expect(screen(h)).toContain("not sent · vps could not be reached")
    // What joins the chat after it is drawn once, before it, and it is still drawn once.
    other("i-later", "another one")
    const rows = screen(h)
    expect([shown(h, "another one"), rows.split("not sent · vps could not be reached").length - 1]).toEqual([1, 1])
    expect(rows.indexOf("another one")).toBeLessThan(rows.indexOf("not sent · vps could not be reached"))
  })

  test("the chat's own copy in other words (a secret masked) still takes the message's place, whether it or the answer comes first", async () => {
    for (const copyFirst of [true, false]) {
      const h = hubChat()
      let answer!: (reply: CommandReply) => void
      h.control.pending = new Promise<CommandReply>((resolve) => { answer = resolve })
      const sending = h.type("use key abc123\r")
      await Bun.sleep(5)
      const copy = () => {
        h.chat.emit({ type: "turn.started", turnId: "t-hub", queueId: "q-hub" })
        h.chat.emit({ type: "item.started", turnId: "t-hub", itemId: "i-hub", kind: "user_message" })
        h.chat.emit({ type: "item.completed", itemId: "i-hub", status: "ok", text: "use key [secret]" })
      }
      if (copyFirst) copy()
      answer({ ok: true, result: { queueId: "q-hub" } } as CommandReply)
      await sending
      if (!copyFirst) copy()
      expect([shown(h, "use key [secret]"), shown(h, "use key abc123")]).toEqual([1, 0])
    }
  })

  test("someone else's message takes none of the ones still queued there, whether it or the answer comes first", async () => {
    for (const theirsFirst of [true, false]) {
      const h = hubChat()
      let answer!: (reply: CommandReply) => void
      h.control.pending = new Promise<CommandReply>((resolve) => { answer = resolve })
      const sending = h.type("use key abc123\r")
      await Bun.sleep(5)
      const turnOf = (queueId: string, text: string) => {
        h.chat.emit({ type: "turn.started", turnId: `t-${queueId}`, queueId })
        h.chat.emit({ type: "item.started", turnId: `t-${queueId}`, itemId: `i-${queueId}`, kind: "user_message" })
        h.chat.emit({ type: "item.completed", itemId: `i-${queueId}`, status: "ok", text })
      }
      if (theirsFirst) turnOf("q-theirs", "theirs")
      answer({ ok: true, result: { queueId: "q-mine" } } as CommandReply)
      await sending
      if (!theirsFirst) turnOf("q-theirs", "theirs")
      expect([shown(h, "theirs"), shown(h, "use key abc123")]).toEqual([1, 1])
      turnOf("q-mine", "use key [secret]")
      expect([shown(h, "theirs"), shown(h, "use key [secret]"), shown(h, "use key abc123")]).toEqual([1, 1, 0])
    }
  })

  test("joined to the turn that runs there, in other words, it takes its message's place by what the queue says", async () => {
    const h = hubChat()
    h.control.next = { ok: true, result: { queueId: "q-mine" } } as CommandReply
    await h.type("use key abc123\r")
    h.chat.emit({ type: "turn.started", turnId: "t-other", queueId: "q-theirs" })
    for (const [itemId, text] of [["i-1", "theirs"], ["i-2", "use key [secret]"]] as const) {
      if (itemId === "i-2") h.chat.emit({ type: "queue.added", queueId: "q-mine", text, attachments: [] })
      h.chat.emit({ type: "item.started", turnId: "t-other", itemId, kind: "user_message" })
      h.chat.emit({ type: "item.completed", itemId, status: "ok", text })
      expect(shown(h, "use key abc123")).toBe(itemId === "i-1" ? 1 : 0)
    }
    expect(shown(h, "use key [secret]")).toBe(1)
  })

  test("refused by the machine that runs the chat, the message says it was not sent and why, and its text is back in the prompt", async () => {
    const h = hubChat()
    h.control.next = { ok: false, error: { code: "forbidden", message: "[SYNC]: vps refused this prompt" } } as CommandReply
    await h.type("will fail\r")
    expect(screen(h)).toContain("not sent · vps refused this prompt")
    expect(screen(h)).not.toContain("queued")
    expect(h.app.editor.text).toBe("will fail")
    // Sent again, the failed one gives way to the new one.
    h.control.next = { ok: true, result: { queueId: "q3" } } as CommandReply
    await h.type("\r")
    expect(screen(h)).not.toContain("not sent")
    expect(shown(h, "will fail")).toBe(1)
  })

  test("held, then given up, the message says it was not sent", async () => {
    const h = hubChat()
    await h.type("given up later\r")
    h.control.next = GIVEN_UP
    await reconnect(h)
    expect(screen(h)).toContain("not sent · vps could not be reached")
  })
})
