import { afterEach, expect, test } from "bun:test"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { createAheadHost } from "../src/compaction-ahead-host"
import { answer, boot, openSession, say, stop, until, type NativeHarness } from "./native-harness"

/**
 * Compaction ahead through the daemon (docs/compaction.md, "Compaction ahead"): the terminals hear the state, and a ready summary is
 * installed as soon as the session is idle, in a compaction turn like the one a compaction while idle starts.
 */
const running: NativeHarness[] = []
afterEach(async () => { for (const h of running.splice(0)) await h.cleanup() })
const SUMMARY = "## Goal\nKeep the pagination fix."

async function start(patch: Record<string, unknown>, steps = [answer("done", { input: 9_200, output: 10 }), stop(SUMMARY)]) {
  const h = await boot({ steps })
  running.push(h)
  expect(await h.client.send({ type: "settings.set", patch: { compactAtTokens: 10_000, ...patch } })).toMatchObject({ ok: true })
  const sessionId = await openSession(h)
  const compactions = () => h.events.filter((event): event is Extract<SessionEvent, { type: "compaction.updated" }> => event.type === "compaction.updated")
  const ahead = () => h.globals.flatMap((event) => event.type === "compaction.ahead" && event.sessionId === sessionId ? [event.state] : [])
  return { h, sessionId, compactions, ahead }
}

test("a ready summary is installed as soon as the session is idle, with no model call of its own", async () => {
  const { h, sessionId, compactions, ahead } = await start({})
  await say(h, sessionId, "Fix pagination")
  await until(() => compactions().some((event) => event.state === "packed"))
  expect(ahead()).toEqual(["writing", "ready", "none"])
  expect(compactions().map((event) => [event.reason, event.idle, event.state])).toEqual([["auto", true, "writing"], ["auto", true, "packed"]])
  // The turn's call and the summary written ahead: nothing else.
  expect(h.requests).toHaveLength(2)
  expect(h.store.engineMessages.load(sessionId, "native")[0]).toMatchObject({ role: "user", content: expect.stringContaining("Keep the pagination fix") })
})

test("`ahead_idle: false` keeps a ready summary for the compaction point", async () => {
  const { h, sessionId, compactions, ahead } = await start({ compaction: { ahead_idle: false } })
  await say(h, sessionId, "Fix pagination")
  await until(() => ahead().includes("ready"))
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(compactions()).toEqual([])
})

test("classic writes nothing ahead", async () => {
  const { h, sessionId, ahead } = await start({ compaction: { mode: "classic" } }, [answer("done", { input: 9_200, output: 10 })])
  await say(h, sessionId, "Fix pagination")
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(ahead()).toEqual([])
  expect(h.requests).toHaveLength(1)
})

test("the host waits for a busy session's turn to end, and tries again when the compaction could not start", async () => {
  const sessionId = "ses_01" as SessionId
  let idle = false
  const started: SessionId[] = []
  let accept = false
  const host = createAheadHost({ now: () => 0, settings: () => ({}), idle: () => idle, compact: async (id) => (started.push(id), accept), announce: () => {} })
  host.changed(sessionId, "ready")
  await Promise.resolve()
  expect(started).toEqual([])
  idle = true
  host.observe({ type: "turn.completed", sessionId } as SessionEvent)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toEqual([sessionId])
  accept = true
  host.observe({ type: "turn.completed", sessionId } as SessionEvent)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toEqual([sessionId, sessionId])
  host.changed(sessionId, "none")
  host.observe({ type: "turn.completed", sessionId } as SessionEvent)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toHaveLength(2)
  expect(host.snapshot()).toEqual([])
})

test("a summary that is ready after the mode went to off or classic starts no compaction", async () => {
  for (const mode of ["off", "classic"] as const) {
    const started: SessionId[] = []
    const host = createAheadHost({ now: () => 0, settings: () => ({ compaction: { mode } }), idle: () => true, compact: async (id) => (started.push(id), true), announce: () => {} })
    host.changed("ses_01" as SessionId, "ready")
    host.observe({ type: "turn.completed", sessionId: "ses_01" } as SessionEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(started).toEqual([])
  }
})
