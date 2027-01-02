import { expect, test } from "bun:test"
import { ids, NOW } from "./session-ui-harness"
import { createQuickReplies } from "../src/ui/app/quick-replies"
import { ui4Harness } from "./ui-4-harness"

test("the answer stands under the waiting message, then under the same message in the chat", async () => {
  const h = ui4Harness(90, 30, [])
  await Bun.sleep(5)
  const turnId = ids("turn"), queueId = ids("queue"), itemId = ids("item")
  h.chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
  h.chat.emit({ type: "foreground.state", state: "generating", turnId })
  h.chat.emit({ type: "queue.changed", queue: [{ queueId, preview: "how is it going?", attachments: 0, kind: "message" }] })
  h.app.onGlobal({ type: "quick.reply", gseq: 0, at: NOW, sessionId: h.sessionId, queueId, message: "how is it going?", sentAt: 1, text: "Going well: 212 passed." } as never)
  h.app.render()
  const row = (rows: string[], text: string) => rows.findIndex((line) => line.includes(text))
  let rows = h.text()
  expect(rows[row(rows, "how is it going?") + 1]).toContain("↳ Going well: 212 passed.")
  h.chat.emit({ type: "item.started", turnId, itemId, kind: "user_message" })
  h.chat.emit({ type: "item.completed", itemId, status: "ok", text: "how is it going?" })
  h.chat.emit({ type: "queue.changed", queue: [] })
  h.app.render()
  rows = h.text()
  expect(rows.filter((line) => line.includes("Going well")).length).toBe(1)
  expect(row(rows, "↳ Going well")).toBe(row(rows, "how is it going?") + 2)
})

test("an answer belongs to one message: not to an earlier or a later one with the same words", () => {
  const replies = createQuickReplies()
  replies.add({ sessionId: "s", queueId: "q", message: "ok", sentAt: 100, text: "Noted." })
  expect(replies.under("other", { itemId: "elsewhere", text: "ok", at: 120 })).toBeUndefined()
  expect(replies.under("s", { itemId: "before", text: "ok", at: 50 })).toBeUndefined()
  expect(replies.under("s", { itemId: "mine", text: "ok", at: 120 })).toBe("Noted.")
  expect(replies.under("s", { itemId: "after", text: "ok", at: 200 })).toBeUndefined()
  expect(replies.under("s", { itemId: "mine", text: "ok", at: 120 })).toBe("Noted.")
})
