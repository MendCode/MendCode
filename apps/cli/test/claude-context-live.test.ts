import { describe, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import { createTranscript } from "../src/view/transcript"
import { conversation, ids } from "./session-ui-harness"

/** A Claude Code turn as the daemon records it: one usage per turn that sums every call, and the context of its last call. */
const usage = { type: "usage.recorded", provider: "claude", model: "claude-opus-5-5", input: 128, output: 175_306, reasoning: 0, cacheRead: 8_434_194, cacheWrite: 1_271_597, context: 98_571, contextWindow: 1_000_000, compactAt: 250_000 }

function transcriptOf(build: (chat: ReturnType<typeof conversation>) => void) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  build(conversation(sessionId, (event) => events.push(event)))
  const transcript = createTranscript()
  return { events, transcript, sessionId }
}

describe("the context of a Claude Code session", () => {
  test("a window without a usage record takes the session's latest one: the context and the cache show instead of n/a", () => {
    const { events, transcript } = transcriptOf((chat) => {
      const turnId = ids("turn")
      chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
      chat.emit({ ...usage, turnId })
      chat.emit({ type: "turn.completed", turnId })
      const next = ids("turn")
      chat.emit({ type: "turn.started", turnId: next, queueId: ids("queue") })
      chat.emit({ type: "item.started", turnId: next, itemId: ids("item"), kind: "agent_message" })
    })
    const record = events.find((event) => event.type === "usage.recorded")!
    // The opening window starts after the record: only its own events are applied.
    transcript.seedUsage(record as Extract<SessionEvent, { type: "usage.recorded" }>)
    for (const event of events.filter((event) => event.seq > record.seq)) transcript.apply(event)
    expect(transcript.lastUsage).toMatchObject({ provider: "claude", contextTokens: 98_571, contextWindow: 1_000_000, compactAt: 250_000 })
    expect(transcript.sessionUsage).toMatchObject({ cacheRead: 8_434_194, cacheWrite: 1_271_597 })
  })

  test("a record the window holds is not replaced by the seeded one", () => {
    const { events, transcript } = transcriptOf((chat) => {
      const turnId = ids("turn")
      chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
      chat.emit({ ...usage, turnId, context: 120_000 })
    })
    for (const event of events) transcript.apply(event)
    transcript.seedUsage({ ...(events.at(-1) as Extract<SessionEvent, { type: "usage.recorded" }>), context: 5 })
    expect(transcript.lastUsage?.contextTokens).toBe(120_000)
  })

  test("an in-turn compaction leaves the size Claude Code says the history became until the turn's own record arrives", () => {
    const { events, transcript } = transcriptOf((chat) => {
      const earlier = ids("turn")
      chat.emit({ type: "turn.started", turnId: earlier, queueId: ids("queue") })
      chat.emit({ ...usage, turnId: earlier, context: 880_000 })
      chat.emit({ type: "turn.completed", turnId: earlier })
      const turnId = ids("turn")
      const card = ids("item")
      chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
      chat.emit({ type: "item.started", turnId, itemId: card, kind: "compaction", meta: { compactionMethod: "Claude Code" } })
      chat.emit({ type: "compaction.updated", turnId, reason: "auto", state: "writing", followUp: "" })
      chat.emit({ type: "item.completed", itemId: card, status: "ok", text: "Claude Code compacted its context: ~900000 → ~60000 tokens.", meta: { postTokens: 60_000 } })
      chat.emit({ type: "compaction.updated", turnId, reason: "auto", state: "packed", followUp: "" })
    })
    for (const event of events) transcript.apply(event)
    expect(transcript.lastUsage).toMatchObject({ contextTokens: 60_000, contextApprox: true })
  })

  test("a compaction recorded before the size travelled as a field still gives it, from the card's words", () => {
    const { events, transcript } = transcriptOf((chat) => {
      const earlier = ids("turn")
      chat.emit({ type: "turn.started", turnId: earlier, queueId: ids("queue") })
      chat.emit({ ...usage, turnId: earlier, context: 880_000 })
      chat.emit({ type: "turn.completed", turnId: earlier })
      const turnId = ids("turn")
      const card = ids("item")
      chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
      chat.emit({ type: "item.started", turnId, itemId: card, kind: "compaction", meta: { compactionMethod: "Claude Code" } })
      chat.emit({ type: "compaction.updated", turnId, reason: "auto", state: "writing", followUp: "" })
      chat.emit({ type: "item.completed", itemId: card, status: "ok", text: "Claude Code compacted its context: ~205000 → ~70000 tokens." })
      chat.emit({ type: "compaction.updated", turnId, reason: "auto", state: "packed", followUp: "" })
    })
    for (const event of events) transcript.apply(event)
    expect(transcript.lastUsage).toMatchObject({ contextTokens: 70_000, contextApprox: true })
  })

  test("a compaction that reports no size leaves the context unknown, as before", () => {
    const { events, transcript } = transcriptOf((chat) => {
      const earlier = ids("turn")
      chat.emit({ type: "turn.started", turnId: earlier, queueId: ids("queue") })
      chat.emit({ ...usage, turnId: earlier, context: 880_000 })
      chat.emit({ type: "turn.completed", turnId: earlier })
      const turnId = ids("turn")
      const card = ids("item")
      chat.emit({ type: "turn.started", turnId, queueId: ids("queue") })
      chat.emit({ type: "item.started", turnId, itemId: card, kind: "compaction" })
      chat.emit({ type: "compaction.updated", turnId, reason: "manual", state: "writing", followUp: "" })
      chat.emit({ type: "item.completed", itemId: card, status: "ok", text: "summary" })
      chat.emit({ type: "compaction.updated", turnId, reason: "manual", state: "packed", followUp: "" })
    })
    for (const event of events) transcript.apply(event)
    expect(transcript.lastUsage?.contextTokens).toBeUndefined()
  })
})
