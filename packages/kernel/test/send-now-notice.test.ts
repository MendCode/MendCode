import { afterEach, expect, test } from "bun:test"
import type { QueueId } from "@mendcode/protocol"
import { createSessionActor } from "../src/session-actor"
import { createHarness, createManualEngine, flush } from "./helpers"

const cleanups: Array<() => void> = []
afterEach(() => { for (const dispose of cleanups.splice(0)) dispose() })

function setup(ignoreAbort = false) {
  const h = createHarness(), manual = createManualEngine({ ignoreAbort })
  const sessionId = h.ids("session"), clientId = h.ids("client")
  const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine: manual.engine, sink: h.sink, ids: h.ids, queueMode: () => "after-tools" })
  cleanups.push(() => h.root.dispose())
  const command = (value: Record<string, unknown>) => actor.handle({ id: h.ids("command"), clientId, sessionId, ...value } as Parameters<typeof actor.handle>[0])
  const submit = (text: string) => command({ type: "user.submit", text, attachments: [], delivery: "queue" })
  const queued = (result: Awaited<ReturnType<typeof submit>>) => { if (!result.ok) throw new Error(result.message); return result.result?.queueId as QueueId }
  const notice = async () => (await actor.notify("Background notice", undefined, false, "steer", true))!
  return { h, manual, actor, command, submit, queued, notice }
}

test("promoting a notice after an adopted message starts does not cancel its answer", async () => {
  const s = setup()
  await s.submit("first")
  const old = s.manual.last()
  old.input.onSendNow?.(() => true)
  const message = s.queued(await s.submit("answer me"))
  const notice = await s.notice()
  expect(await s.command({ type: "queue.promote", queueId: message })).toEqual({ ok: true })
  old.finish()
  await flush()
  const turn = s.manual.last()
  expect(turn.input.text).toBe("answer me")
  expect(await s.command({ type: "queue.promote", queueId: notice })).toEqual({ ok: true })
  expect(turn.input.signal.aborted).toBe(false)
  turn.finish()
  await flush()
  expect(s.h.events.filter((e) => e.type === "turn.cancelled" && e.turnId === turn.input.turnId)).toHaveLength(0)
  expect(s.h.events.filter((e) => e.type === "turn.completed" && e.turnId === turn.input.turnId)).toHaveLength(1)
  expect(s.manual.last().input.text).toBe("Background notice")
  s.manual.last().finish()
  await flush()
  expect(s.manual.turns.filter((t) => t.input.text === "Background notice")).toHaveLength(1)
})

for (const accepted of [true, false]) test(`notice promotion preserves the reserved message before ${accepted ? "handoff" : "cancellation"} cleanup`, async () => {
  const s = setup(true)
  await s.submit("first")
  const old = s.manual.last()
  old.input.onSendNow?.(() => accepted)
  const message = s.queued(await s.submit("answer me"))
  const notice = await s.notice()
  await s.command({ type: "queue.promote", queueId: message })
  expect(await s.command({ type: "queue.promote", queueId: notice })).toEqual({ ok: true })
  expect(await s.command({ type: "queue.promote", queueId: notice })).toEqual({ ok: true })
  expect(s.actor.snapshot().queue).toEqual([message, notice])
  expect(old.input.signal.aborted).toBe(!accepted)
  old.finish()
  await flush()
  expect(s.manual.last().input.text).toBe("answer me")
  expect(s.manual.last().input.signal.aborted).toBe(false)
  s.manual.last().finish()
  await flush()
  expect(s.manual.last().input.text).toBe("Background notice")
})

test("notice notification and boundary delivery alone do not interrupt", async () => {
  const s = setup()
  await s.submit("first")
  const input = s.manual.last().input
  let told = 0
  input.onQueued?.(() => { told++ })
  await s.notice()
  expect(told).toBe(1)
  expect(input.signal.aborted).toBe(false)
  expect(await input.takeQueued?.()).toMatchObject({ text: "Background notice" })
  expect(await input.takeQueued?.()).toBeUndefined()
  s.manual.last().finish()
  await flush()
  expect(s.manual.turns).toHaveLength(1)
})

test("a handed peer reply promoted while tools run does not cancel", async () => {
  const s = setup()
  await s.submit("first")
  const input = s.manual.last().input
  const id = await s.actor.peerReply("Peer reply")
  const taken = await input.takeQueued?.({ whileTools: true })
  expect(taken).toMatchObject({ text: "Peer reply" })
  expect(await s.command({ type: "queue.promote", queueId: id })).toEqual({ ok: true })
  expect(input.signal.aborted).toBe(false)
  taken?.read?.(true)
  await flush()
  expect(await s.command({ type: "queue.promote", queueId: id })).toEqual({ ok: false, code: "target_mismatch", message: "[ACTOR]: queued message not found" })
  expect(await s.actor.handle({ type: "queue.promote", id: s.h.ids("command"), clientId: s.h.ids("client"), sessionId: s.h.ids("session"), queueId: id! })).toMatchObject({ ok: false, code: "unknown_session" })
  s.manual.last().finish()
  await flush()
  expect(s.manual.turns).toHaveLength(1)
})

test("a promoted handed message stays ahead of a notice during delayed cancellation", async () => {
  const s = setup(true)
  await s.submit("first")
  const old = s.manual.last()
  const message = s.queued(await s.command({ type: "user.submit", text: "answer me", attachments: [], delivery: "steer" }))
  expect(await old.input.takeQueued?.({ whileTools: true })).toMatchObject({ text: "answer me" })
  await s.command({ type: "queue.promote", queueId: message })
  const notice = await s.notice()
  await s.command({ type: "queue.promote", queueId: notice })
  old.finish()
  await flush()
  expect(s.manual.last().input.text).toBe("answer me")
  s.manual.last().finish()
  await flush()
  expect(s.manual.last().input.text).toBe("Background notice")
})

test("a steered notice stays behind an accepted handoff", async () => {
  const s = setup()
  await s.submit("first")
  const old = s.manual.last()
  old.input.onSendNow?.(() => true)
  const message = s.queued(await s.submit("answer me"))
  await s.command({ type: "queue.promote", queueId: message })
  const notice = await s.actor.notify("Background notice", undefined, false, "steer")
  if (!notice) throw new Error("notice not queued")
  expect(s.actor.snapshot().queue).toEqual([message, notice])
  old.finish()
  await flush()
  expect(s.manual.last().input.text).toBe("answer me")
})

test("an unread peer reply stays behind an accepted handoff", async () => {
  const s = setup()
  await s.submit("first")
  const old = s.manual.last()
  const reply = await s.actor.peerReply("Peer reply")
  if (!reply) throw new Error("reply not queued")
  const taken = await old.input.takeQueued?.({ whileTools: true })
  expect(taken).toMatchObject({ text: "Peer reply" })
  old.input.onSendNow?.(() => true)
  const message = s.queued(await s.submit("answer me"))
  await s.command({ type: "queue.promote", queueId: message })
  taken?.read?.(false)
  await flush()
  expect(s.actor.snapshot().queue).toEqual([message, reply])
  old.finish()
  await flush()
  expect(s.manual.last().input.text).toBe("answer me")
})

test("a second person's message still interrupts", async () => {
  const s = setup()
  await s.submit("first")
  const input = s.manual.last().input
  const message = s.queued(await s.submit("second"))
  await s.command({ type: "queue.promote", queueId: message })
  expect(input.signal.aborted).toBe(true)
  await flush()
  expect(s.manual.last().input.text).toBe("second")
})

test("paused promotion waits, and an idle held notice starts when promoted", async () => {
  const s = setup()
  await s.submit("first")
  const input = s.manual.last().input
  await s.actor.pause(true)
  const notice = await s.notice()
  expect(await s.command({ type: "queue.promote", queueId: notice })).toEqual({ ok: true })
  expect(input.signal.aborted).toBe(false)
  s.manual.last().finish()
  await flush()
  expect(s.manual.turns).toHaveLength(1)
  await s.actor.pause(false)
  await flush()
  expect(s.manual.last().input.text).toBe("Background notice")

  const h = createHarness(), manual = createManualEngine(), sessionId = h.ids("session"), id = h.ids("queue")
  cleanups.push(() => h.root.dispose())
  const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine: manual.engine, sink: h.sink, ids: h.ids, restoredQueue: [{ queueId: id, text: "held notice", attachments: [], notice: true }] })
  expect(actor.snapshot().held).toBe(true)
  expect(await actor.handle({ type: "queue.promote", id: h.ids("command"), clientId: h.ids("client"), sessionId, queueId: id })).toEqual({ ok: true })
  expect(manual.last().input.text).toBe("held notice")
})
