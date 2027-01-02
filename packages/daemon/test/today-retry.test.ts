import { afterEach, expect, test } from "bun:test"
import type { SessionId } from "@mendcode/protocol"
import { boot, callTool, hang, jumpClock, probe, say, stop, until, type NativeHarness, type Step } from "./native-harness"
import { answerIn, createToday, emptyTodayPrefs, TODAY_KICKOFF } from "../src/today"

const NOW = new Date(2026, 5, 10, 12).getTime()
const all: NativeHarness[] = []
afterEach(async () => {
  for (const h of all.splice(0).reverse()) await h.cleanup()
})

async function setup(steps: Step[], extraTools = [probe]) {
  let now = NOW
  const h = await boot({ clock: { ...jumpClock(NOW), now: () => now }, steps, extraTools })
  all.push(h)
  async function open() {
    const reply = await h.client.send({ type: "today.open", directory: h.project })
    if (!reply.ok) throw new Error(JSON.stringify(reply))
    return reply.result as { sessionId: SessionId; fresh: boolean; kickoff?: string }
  }
  const first = await open()
  const { sessionId } = first
  const granted = { sessionId, fresh: true, kickoff: TODAY_KICKOFF }
  const held = { sessionId, fresh: false }
  expect(first).toEqual(granted)
  await h.client.subscribe(sessionId, 0)
  await h.client.send({ type: "session.permission.set", sessionId, mode: "full" })
  const turns = () => h.store.turns.list(sessionId)
  async function cancel(text: string) {
    const count = turns().length
    const requests = h.requests.length
    await h.client.send({ type: "user.submit", sessionId, text, attachments: [] })
    await until(() => h.requests.length > requests)
    expect(turns()[count]?.status).toBe("running")
    expect(await open()).toEqual(held)
    expect((await h.client.send({ type: "session.undo", sessionId, cancelRunning: true })).ok).toBe(true)
    await until(() => !!turns()[count]?.reverted)
    expect(turns()).toHaveLength(count + 1)
    expect(turns()[count]).toMatchObject({ status: "cancelled", reverted: true })
  }
  return { h, first, open, granted, held, cancel, advance: (ms: number) => { now += ms } }
}

test("each cancelled brief gives two simultaneous opens just one retry", async () => {
  const { first, open, granted, held, cancel } = await setup([hang, hang])
  let attempt = first
  for (let i = 0; i < 2; i++) {
    await cancel(attempt.kickoff!)
    const replies = await Promise.all([open(), open()])
    expect(replies).toContainEqual(granted)
    expect(replies).toContainEqual(held)
    expect(await open()).toEqual(held)
    attempt = replies.find((reply) => reply.fresh)!
  }
})

test("an unsubmitted kickoff expires at 30 seconds, even after a retry", async () => {
  const { open, granted, held, advance, cancel } = await setup([hang])
  async function expire() {
    expect(await open()).toEqual(held)
    advance(29_999)
    expect(await open()).toEqual(held)
    advance(1)
    const next = await open()
    expect(next).toEqual(granted)
    return next
  }
  await cancel((await expire()).kickoff!)
  expect(await open()).toEqual(granted)
  await expire()
})

test("a brief cancelled without an answer and without an undo is asked again", async () => {
  const { h, first, open, granted, held } = await setup([hang])
  const turns = () => h.store.turns.list(first.sessionId)
  await h.client.send({ type: "user.submit", sessionId: first.sessionId, text: first.kickoff!, attachments: [] })
  await until(() => h.requests.length > 0)
  expect((await h.client.send({ type: "turn.cancel", sessionId: first.sessionId, turnId: turns()[0]!.turnId as never })).ok).toBe(true)
  await until(() => turns()[0]?.status === "cancelled")
  expect(turns()[0]?.reverted).toBe(false)
  expect(await open()).toEqual(granted)
  expect(await open()).toEqual(held)
})

test("a brief answered late in a long turn is not asked again when that turn is cancelled", async () => {
  let call = 0
  const work: Step = () => callTool("probe", {}, `call-${call++}`)
  const answered: Step = [{ type: "text", delta: "Today's brief" }, ...callTool("probe", {}, "call-last")]
  const { h, first, open, held } = await setup([...Array<Step>(130).fill(work), answered, hang])
  const turns = () => h.store.turns.list(first.sessionId)
  await h.client.send({ type: "user.submit", sessionId: first.sessionId, text: first.kickoff!, attachments: [] })
  await until(() => h.requests.length > 131)
  const start = turns()[0]!.seq - 1
  expect(h.store.readAfter(first.sessionId, start, 500).some((event) => event.type === "item.started" && event.kind === "agent_message")).toBe(false)
  await h.client.send({ type: "turn.cancel", sessionId: first.sessionId, turnId: turns()[0]!.turnId as never })
  await until(() => turns()[0]?.status === "cancelled")
  expect(await open()).toEqual(held)
})

test("a brief cancelled after an empty message is asked again", async () => {
  const empty: Step = [{ type: "text", delta: "  " }, ...callTool("probe", {}, "call-empty")]
  const { h, first, open, granted } = await setup([empty, hang])
  const turns = () => h.store.turns.list(first.sessionId)
  await h.client.send({ type: "user.submit", sessionId: first.sessionId, text: first.kickoff!, attachments: [] })
  await until(() => h.requests.length > 1)
  await h.client.send({ type: "turn.cancel", sessionId: first.sessionId, turnId: turns()[0]!.turnId as never })
  await until(() => turns()[0]?.status === "cancelled")
  expect(await open()).toEqual(granted)
})

test("only text of the turn's own agent counts as an answer", () => {
  const seen = (...events: object[]) => (events as Parameters<ReturnType<typeof answerIn>>[0][]).some(answerIn("t"))
  const started = (meta?: object) => ({ type: "item.started", turnId: "t", itemId: "i", kind: "agent_message", ...(meta ? { meta } : {}) })
  expect(seen(started())).toBe(false)
  expect(seen(started(), { type: "item.completed", itemId: "i", text: "" })).toBe(false)
  expect(seen(started({ agentParent: "p" }), { type: "item.completed", itemId: "i", text: "done" })).toBe(false)
  expect(seen(started(), { type: "item.delta", itemId: "i", text: "Brief" })).toBe(true)
  expect(seen(started(), { type: "item.completed", itemId: "i", text: "Brief" })).toBe(true)
})

test("a completed retry blocks another brief even after a later cancellation", async () => {
  const { h, first, open, granted, held, cancel, advance } = await setup([hang, stop("Today's brief"), hang])
  await cancel(first.kickoff!)
  const retry = await open()
  expect(retry).toEqual(granted)
  await say(h, retry.sessionId, retry.kickoff!)
  expect(await open()).toEqual(held)
  advance(30_000)
  expect(await open()).toEqual(held)
  await cancel("More details")
  expect(await open()).toEqual(held)
})

test("a failed lookup leaves a reopened all-reverted chat and its replacement eligible", async () => {
  const { h } = await setup([])
  let prefs = emptyTodayPrefs()
  const service = () => createToday({
    dir: h.dir, now: () => NOW,
    prefs: { get: () => prefs, set: (next) => { prefs = next } },
    sessions: () => [], waiting: () => [], pending: () => ({ memories: [], drafts: 0 }), decide: () => "done",
    ending: () => undefined, loops: () => 0, canonical: (directory) => directory,
  })
  let fail = false
  const input = {
    alive: () => true, create: () => "ses_1",
    turns: () => {
      if (fail) throw new Error("lookup failed")
      return { hasLive: false, total: 2 }
    },
  }
  await service().open(input)
  const today = service()
  fail = true
  const results = await Promise.allSettled([today.open(input), today.open(input)])
  for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: new Error("lookup failed") })
  fail = false
  expect(await today.open(input)).toEqual({ sessionId: "ses_1", fresh: true, kickoff: TODAY_KICKOFF })
  expect(await today.open(input)).toEqual({ sessionId: "ses_1", fresh: false })
  const replacement = await today.open({ alive: () => false, create: () => "ses_2", turns: () => 0 })
  expect(replacement).toEqual({ sessionId: "ses_2", fresh: true, kickoff: TODAY_KICKOFF })
})
