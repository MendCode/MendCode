import { afterEach, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { appHarness, cleanTemps, conversation, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

const HELD = { ok: true, result: { held: true } } as CommandReply
const GIVEN_UP = { ok: false, error: { code: "forbidden", message: "[SYNC]: vps could not be reached for 10 minutes, so this message was not sent" } } as CommandReply

/** A chat another machine (`vps`) runs, on a fake daemon whose answer to a prompt the test sets (`next`) or holds back (`pending`). */
function hubChat() {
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
  conversation(h.sessionId, h.app.onEvent).exchange("earlier", "an answer")
  return Object.assign(h, { control })
}
type Bench = ReturnType<typeof hubChat>
const screen = (h: Bench) => { h.app.render(); return h.text().join("\n") }
/** The connection drops and comes back: everything waiting is asked about again at once. */
async function reconnect(h: Bench) {
  h.app.onConnection("disconnected")
  h.app.onConnection("connected")
  await Bun.sleep(5)
}
const requestIds = (h: Bench) => (h.sentOf("user.submit") as Array<{ clientRequestId?: string }>).map((command) => command.clientRequestId)

describe("a message for a chat another machine runs never vanishes", () => {
  test("held for the hub, it stays a waiting row; asked about again with the same request id, it goes once it was sent", async () => {
    const h = hubChat()
    await h.type("hello hub\r")
    expect(h.app.editor.text).toBe("")
    expect(screen(h)).toContain("hello hub")
    // Still waiting: the row stays.
    await reconnect(h)
    expect(screen(h)).toContain("hello hub")
    // Sent: the daemon answers with the hub's answer and the row goes.
    h.control.next = { ok: true, result: { queueId: "q1" } } as CommandReply
    await reconnect(h)
    expect(screen(h)).not.toContain("hello hub")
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

  test("the row shows at once, before the machine that runs the chat answers", async () => {
    const h = hubChat()
    let answer!: (reply: CommandReply) => void
    h.control.pending = new Promise<CommandReply>((resolve) => { answer = resolve })
    const sending = h.type("right away\r")
    await Bun.sleep(5)
    expect(screen(h)).toContain("right away")
    answer({ ok: true, result: { queueId: "q1" } } as CommandReply)
    await sending
  })
})
