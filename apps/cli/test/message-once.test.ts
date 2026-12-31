import { afterEach, expect, test } from "bun:test"
import type { CommandReply } from "@mendcode/client"
import { createIdFactory, type ItemId } from "@mendcode/protocol"
import { createTranscript } from "../src/view/transcript"
import { appHarness, cleanTemps, conversation, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)
const ids = createIdFactory()
const text = "same words"

function chat() {
  const t = createTranscript()
  const log = conversation(ids("session"), t.apply)
  let turnId = ids("turn")
  const turn = (queueId = ids("queue")) => log.emit({ type: "turn.started", turnId: turnId = ids("turn"), queueId })
  const start = (itemId: ItemId) => log.emit({ type: "item.started", itemId, turnId, kind: "user_message" })
  const finish = (itemId: ItemId, shown = text) => log.emit({ type: "item.completed", itemId, status: "ok", text: shown })
  const add = (key: ItemId) => t.sending.add({ key, text, at: 0 })
  const rows = () => t.blocks().map((block) => block.sending?.key ?? block.itemId)
  return { t, turn, start, finish, add, rows }
}

test("the local timer sees the submitted item before the reply; a fast reply cancels it", async () => {
  let answer!: (reply: CommandReply) => void
  const pending = new Promise<CommandReply>((resolve) => { answer = resolve })
  const h = appHarness({ dataDir: tempDir(), directory: "/srv/app", reply: (command) => command.type === "user.submit" ? pending : undefined })
  h.app.applySettings({ onboarded: true })
  h.app.onConnection("connected")
  const log = conversation(h.sessionId, (event) => h.app.onEvent(event))
  const sending = h.type(`${text}\r`)
  await Bun.sleep(10)
  const submit = h.sentOf("user.submit")[0]
  if (submit?.type !== "user.submit" || !submit.messageId) throw new Error("missing submitted item id")
  const itemId = submit.messageId
  const turnId = ids("turn")
  const queueId = ids("queue")
  log.emit({ type: "turn.started", turnId, queueId })
  log.emit({ type: "item.started", turnId, itemId, kind: "user_message" })
  log.emit({ type: "item.completed", itemId, status: "ok", text })
  await Bun.sleep(160)
  expect(h.app.transcript.sending.count).toBe(0)
  expect(h.app.transcript.blocks().filter((block) => block.text === text)).toHaveLength(1)
  answer({ ok: true, result: { queueId } } as CommandReply)
  await sending
  await h.type("next\r")
  await Bun.sleep(160)
  expect(h.sentOf("user.submit")).toHaveLength(2)
  expect(h.app.transcript.sending.count).toBe(0)
})

test("the real item already started or completed when the timer fires", () => {
  for (const completed of [true, false]) {
    const { t, turn, start, finish, add, rows } = chat()
    const id = ids("item")
    const queue = ids("queue")
    turn(queue)
    start(id)
    if (completed) finish(id, "changed")
    add(id)
    expect(rows()).toEqual([id])
    expect(t.sending.count).toBe(0)
    if (!completed) finish(id, "changed")
    t.sending.sent(id, queue)
    expect(t.blocks().map((block) => block.text)).toEqual(["changed"])
  }
})

test("equal sends arrive in reverse order, including a changed message joining a turn", () => {
  const { t, turn, start, finish, add, rows } = chat()
  const first = ids("item"), second = ids("item"), next = ids("item")
  add(first)
  add(second)
  expect(rows()).toEqual([first, second])
  turn()
  start(second)
  finish(second)
  expect(rows()).toEqual([second, first])
  expect(t.sending.count).toBe(1)
  t.sending.sent(second, ids("queue"))
  t.sending.sent(first, ids("queue"))
  start(first)
  finish(first, "changed")
  expect(t.sending.count).toBe(0)
  add(next)
  start(next)
  finish(next)
  expect(rows()).toEqual([second, first, next])
  expect(t.sending.count).toBe(0)
})

test("overlapping starts replace only the send whose item completed", () => {
  const { t, turn, start, finish, add, rows } = chat()
  const first = ids("item"), second = ids("item")
  add(first)
  add(second)
  turn()
  start(first)
  start(second)
  finish(first)
  expect(t.blocks().flatMap((block) => block.sending ? [block.sending.key] : [])).toEqual([second])
  finish(second)
  expect(rows()).toEqual([first, second])
  expect(t.sending.count).toBe(0)
})

test("a hub can reply with the queue before assigning a different item id", () => {
  const { t, turn, start, finish, add, rows } = chat()
  const mine = ids("item"), assigned = ids("item"), queue = ids("queue")
  add(mine)
  t.sending.sent(mine, queue)
  turn(queue)
  start(assigned)
  finish(assigned, "changed")
  expect(rows()).toEqual([assigned])
  expect(t.sending.count).toBe(0)
})

test("another terminal's equal message never consumes this send, even before its reply", () => {
  for (const otherFirst of [true, false]) {
    const { t, turn, start, finish, add, rows } = chat()
    const mine = ids("item"), other = ids("item"), queue = ids("queue")
    if (!otherFirst) add(mine)
    turn()
    start(other)
    finish(other, otherFirst ? text : "same  words")
    if (otherFirst) add(mine)
    expect(rows()).toEqual([other, mine])
    t.sending.sent(mine, queue)
    expect(t.sending.count).toBe(1)
    turn(queue)
    start(mine)
    finish(mine)
    expect(rows()).toEqual([other, mine])
    expect(t.sending.count).toBe(0)
  }
})

test("retry and replay are idempotent within one transcript", () => {
  const { t, add, rows } = chat()
  const id = ids("item")
  add(id)
  add(id)
  expect(t.sending.count).toBe(1)
  const log = conversation(ids("session"), (event) => { t.apply(event); t.apply(event) })
  log.emit({ type: "item.started", turnId: ids("turn"), itemId: id, kind: "user_message" })
  log.emit({ type: "item.completed", itemId: id, status: "ok", text })
  add(id)
  expect(rows()).toEqual([id])
  expect(t.sending.count).toBe(0)
  const other = chat()
  other.add(id)
  expect(other.t.sending.count).toBe(1)
})

test("a refusal keeps the message and reason; a handled send leaves no row", () => {
  const { t, add, start, finish } = chat()
  const mine = ids("item"), other = ids("item")
  add(mine)
  t.sending.waiting(mine, "offline")
  start(other)
  finish(other)
  expect(t.blocks().at(-1)?.sending?.state).toBe("waiting")
  t.sending.failed(mine, "not sent · refused")
  expect(t.blocks().at(-1)).toMatchObject({ text, sending: { state: "failed", note: "not sent · refused" } })
  const next = ids("item")
  add(next)
  t.sending.drop(next)
  expect(t.sending.count).toBe(0)
})

test("a message draws no empty row between its start and its text", () => {
  const { t, turn, start, finish } = chat()
  const id = ids("item")
  turn()
  const before = t.totalLines(60)
  start(id)
  expect(t.totalLines(60)).toBe(before)
  finish(id)
  expect(t.viewport(60, 20, 0).map((row) => row.text).join("\n")).toContain(text)
})
