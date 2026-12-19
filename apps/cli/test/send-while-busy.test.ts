import { afterEach, expect, test } from "bun:test"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

function busyDaemon(answer: { ok: boolean }) {
  let free!: () => void
  const busy = new Promise<void>((resolve) => { free = resolve })
  const h = appHarness({ width: 100, height: 30, dataDir: tempDir(), reply: (async (command: { type: string }) => {
    if (command.type === "ide.query") { await busy; return undefined }
    if (command.type !== "user.submit") return undefined
    await busy
    return answer.ok ? { ok: true, result: {} } : { ok: false, error: { code: "busy", message: "not now" } }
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
  const turnId = ids("turn"), itemId = ids("item")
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
