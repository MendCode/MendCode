import { afterEach, expect, test } from "bun:test"
import { b51Harness } from "./b51-harness"
import { cleanTemps, ids } from "./session-ui-harness"

afterEach(cleanTemps)

test("send twice chooses the message ahead of the notice and does not promote the notice during its turn", async () => {
  const h = b51Harness()
  const notice = ids("queue"), message = ids("queue")
  const queuedNotice = { queueId: notice, preview: "Background notice", attachments: 0, kind: "notice" as const }
  h.chat.emit({ type: "queue.changed", queue: [queuedNotice, { queueId: message, preview: "Please answer", attachments: 0 }] })
  await h.app.onKey("\x13")
  h.chat.emit({ type: "queue.changed", queue: [queuedNotice] })
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote").map((entry) => entry.queueId)).toEqual([message])
})

test("the chip and key select a handed message ahead of a visible notice", async () => {
  const h = b51Harness()
  const notice = ids("queue"), message = ids("queue")
  h.chat.emit({ type: "queue.changed", queue: [
    { queueId: notice, preview: "Background notice", attachments: 0, kind: "notice" },
    { queueId: message, preview: "Handed message", attachments: 0, delivery: "steer", handed: true },
  ] })
  const rows = h.text(), row = rows.findIndex((line) => line.includes("↗ Send"))
  expect(row).toBeGreaterThan(-1)
  await h.app.onKey(`\x1b[<0;${rows[row]!.indexOf("Send") + 1};${row + 1}M`)
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote").map((entry) => entry.queueId)).toEqual([message, message])
})

test("an idle notice remains eligible and interrupt recovery prefers a message", async () => {
  const h = b51Harness()
  const notice = ids("queue"), message = ids("queue")
  const queuedNotice = { queueId: notice, preview: "Background notice", attachments: 0, kind: "notice" as const }
  h.chat.emit({ type: "queue.changed", queue: [queuedNotice, { queueId: message, preview: "Please answer", attachments: 0 }] })
  await h.app.onKey("\x1b")
  await h.app.onKey("\x1b")
  expect(h.sentOf("turn.cancel")).toHaveLength(1)
  expect(h.sentOf("queue.promote").map((entry) => entry.queueId)).toEqual([message])
  h.chat.emit({ type: "turn.completed", turnId: h.turnId })
  h.chat.emit({ type: "queue.changed", queue: [queuedNotice] })
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote").map((entry) => entry.queueId)).toEqual([message, notice])
})

test("interrupt recovery can release a notice when it is all that remains", async () => {
  const h = b51Harness()
  const notice = ids("queue")
  h.chat.emit({ type: "queue.changed", queue: [{ queueId: notice, preview: "Background notice", attachments: 0, kind: "notice" }] })
  await h.app.onKey("\x1b")
  await h.app.onKey("\x1b")
  expect(h.sentOf("turn.cancel")).toHaveLength(1)
  expect(h.sentOf("queue.promote").map((entry) => entry.queueId)).toEqual([notice])
})
