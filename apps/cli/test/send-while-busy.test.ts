import { afterEach, expect, test } from "bun:test"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

function busyDaemon(answer: { ok: boolean; queueId?: string }) {
  let free!: () => void
  const busy = new Promise<void>((resolve) => { free = resolve })
  const h = appHarness({ width: 100, height: 30, dataDir: tempDir(), reply: (async (command: { type: string }) => {
    if (command.type === "ide.query") { await busy; return undefined }
    if (command.type !== "user.submit") return undefined
    await busy
    return answer.ok ? { ok: true, result: { ...(answer.queueId ? { queueId: answer.queueId } : {}) } } : { ok: false, error: { code: "busy", message: "not now" } }
  }) as never })
  return { h, free }
}
const shown = (h: ReturnType<typeof appHarness>) => { h.app.render(); return h.text().filter((row) => row.includes("what changed today")).length }

test("a message sent while the daemon is busy leaves the prompt and shows in the chat before the daemon answers, and only once after", async () => {
  const { h, free } = busyDaemon({ ok: true })
  await h.type("what changed today")
  const sending = h.app.onKey("\r")
  await Bun.sleep(700)
  expect(h.app.editor.text).toBe("")
  expect(shown(h)).toBe(1)
  free()
  await sending
  const chat = conversation(h.sessionId, (event) => h.app.onEvent(event))
  // The daemon stores the message under the id the terminal sent with it.
  const turnId = ids("turn"), itemId = (h.sentOf("user.submit")[0] as unknown as { messageId: ReturnType<typeof ids<"item">> }).messageId
  chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  chat.emit({ type: "item.started", turnId, itemId, kind: "user_message" })
  chat.emit({ type: "item.completed", itemId, status: "ok", text: "what changed today" })
  expect(shown(h)).toBe(1)
})

test("a message the busy daemon then refuses goes back to the prompt and leaves the chat", async () => {
  const { h, free } = busyDaemon({ ok: false })
  await h.type("what changed today")
  const sending = h.app.onKey("\r")
  await Bun.sleep(700)
  free()
  await sending
  expect(h.app.editor.text).toBe("what changed today")
  expect(shown(h)).toBe(1)
})

test("a message already in the chat when the late answer comes is not left a second time as sent", async () => {
  const queueId = ids("queue"), { h, free } = busyDaemon({ ok: true, queueId })
  await h.type("what changed today")
  const sending = h.app.onKey("\r")
  await Bun.sleep(50)
  const chat = conversation(h.sessionId, (event) => h.app.onEvent(event))
  const turnId = ids("turn"), itemId = ids("item")
  chat.emit({ type: "turn.started", turnId, queueId })
  chat.emit({ type: "item.started", turnId, itemId, kind: "user_message" })
  chat.emit({ type: "item.completed", itemId, status: "ok", text: "what changed today" })
  await Bun.sleep(650)
  free()
  await sending
  expect(shown(h)).toBe(1)
})
