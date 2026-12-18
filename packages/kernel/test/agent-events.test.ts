import { describe, expect, test } from "bun:test"
import { createSessionActor } from "../src/session-actor"
import { createHarness, createManualEngine, flush } from "./helpers"

describe("SessionActor background sub-agent items", () => {
  test("after its turn ended, a sub-agent's items are recorded under that turn; other late items and unknown completions are dropped", async () => {
    const h = createHarness()
    const manual = createManualEngine()
    const sessionId = h.ids("session")
    const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine: manual.engine, sink: h.sink, ids: h.ids, cancelGraceMs: 1_000 })
    await actor.handle({ id: h.ids("command"), clientId: h.ids("client"), type: "user.submit", sessionId, text: "go", attachments: [] })
    await flush()
    const turnId = manual.last().input.turnId
    manual.last().finish()
    await flush()
    const parent = h.ids("item")
    const tool = h.ids("item")
    const before = h.events.length
    actor.agentEvent(turnId, { type: "item.started", itemId: tool, kind: "tool_call", meta: { tool: "read: a.ts", agentParent: parent } })
    actor.agentEvent(turnId, { type: "item.started", itemId: h.ids("item"), kind: "agent_message" })
    actor.agentEvent(turnId, { type: "item.completed", itemId: h.ids("item"), status: "ok", text: "stray" })
    actor.agentEvent(turnId, { type: "item.completed", itemId: tool, status: "ok", text: "done", meta: { agentParent: parent } })
    await flush()
    const late = h.events.slice(before)
    expect(late.map((event) => event.type)).toEqual(["item.started", "item.completed"])
    expect(late[0]).toMatchObject({ turnId, itemId: tool, meta: { agentParent: parent } })
    expect(late[1]).toMatchObject({ itemId: tool, text: "done" })
  })

  test("after its turn ended, a sub-agent's read picture and write content are kept on the result, as while the turn ran", async () => {
    const h = createHarness()
    const manual = createManualEngine()
    const sessionId = h.ids("session")
    const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine: manual.engine, sink: h.sink, ids: h.ids, cancelGraceMs: 1_000 })
    await actor.handle({ id: h.ids("command"), clientId: h.ids("client"), type: "user.submit", sessionId, text: "go", attachments: [] })
    await flush()
    const turnId = manual.last().input.turnId
    manual.last().finish()
    await flush()
    const parent = h.ids("item")
    const read = h.ids("item")
    const write = h.ids("item")
    const picture = { sha256: "b".repeat(64), bytes: 2048, mime: "image/png" }
    const before = h.events.length
    actor.agentEvent(turnId, { type: "item.started", itemId: read, kind: "tool_call", meta: { tool: "read: /work/shot.png", agentParent: parent } })
    actor.agentEvent(turnId, { type: "item.completed", itemId: read, status: "ok", text: "[image]", attachments: [picture], meta: { agentParent: parent } })
    actor.agentEvent(turnId, { type: "item.started", itemId: write, kind: "tool_call", meta: { tool: "write: /work/b.txt", agentParent: parent } })
    actor.agentEvent(turnId, { type: "item.completed", itemId: write, status: "ok", text: "File created successfully at: /work/b.txt", toolInput: JSON.stringify({ file_path: "/work/b.txt", content: "one\n" }), meta: { agentParent: parent } })
    await flush()
    const done = h.events.slice(before).filter((event) => event.type === "item.completed")
    expect(done[0]).toMatchObject({ itemId: read, attachments: [picture] })
    expect(done[1]).toMatchObject({ itemId: write, toolInput: JSON.stringify({ file_path: "/work/b.txt", content: "one\n" }) })
  })
})
