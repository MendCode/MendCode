import { afterEach, describe, expect, test } from "bun:test"
import type { GlobalEvent, SessionEvent, SessionId } from "@mendcode/protocol"
import { createTranscript } from "../src/view/transcript"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterEach(cleanTemps)

const WIDTH = 100

/** A turn whose engine runs `count` sub-agents of its own (`task:` calls, so the full tier's `subagentRun` is asked once per layout of each). */
function agentsTurn(count: number) {
  const laidOut = new Map<string, number>()
  const transcript = createTranscript({ now: () => NOW, subagentRun: ({ description }) => { laidOut.set(description, (laidOut.get(description) ?? 0) + 1); return undefined } })
  const events: SessionEvent[] = []
  const sessionId = ids("session")
  const talk = conversation(sessionId, (event) => { events.push(event); transcript.apply(event) })
  for (let n = 0; n < 6; n++) talk.exchange(`question ${n}`, `answer ${n}\n\n- one\n- two`)
  talk.emit({ type: "turn.started", turnId: "turn_a", queueId: "queue_a" })
  const calls = Array.from({ length: count }, (_, n) => {
    const itemId = `item_call${n}`
    talk.emit({ type: "item.started", turnId: "turn_a", itemId, kind: "tool_call", meta: { tool: `task: agent ${n}`, subagent: true, agent: "general-purpose", background: false } })
    return itemId
  })
  let step = 0
  /** One step of sub-agent `n`: a tool that starts, prints and ends in its thread. */
  const work = (n: number, end = false) => {
    const itemId = `item_step${++step}`
    talk.emit({ type: "item.started", turnId: "turn_a", itemId, kind: "tool_call", meta: { tool: `read /work/file${step}.ts`, agentParent: calls[n]! } })
    talk.emit({ type: "item.delta", itemId, text: `line ${step}\n` })
    talk.emit({ type: "item.completed", itemId, status: "ok", text: `contents ${step}`, ...(end ? { meta: { agentEnd: true, toolCalls: 3 } } : {}) })
  }
  return { transcript, laidOut, work, events, calls, talk }
}

describe("a session with many sub-agents at work", () => {
  test("a sub-agent's step lays out only its own call again, not every other running call", () => {
    const { transcript, laidOut, work } = agentsTurn(12)
    transcript.totalLines(WIDTH)
    laidOut.clear()
    for (let round = 0; round < 5; round++) {
      work(0)
      transcript.totalLines(WIDTH)
    }
    expect(laidOut.get("agent 0")).toBeGreaterThan(0)
    // The newest call is the live tail every total lays out fresh; every call between stays as it was counted.
    for (let n = 1; n < 11; n++) expect(laidOut.get(`agent ${n}`) ?? 0).toBe(0)
  })

  test("the line count after many steps and an end is the one a fresh transcript of the same events gives", () => {
    const { transcript, work, events, talk } = agentsTurn(6)
    transcript.totalLines(WIDTH)
    for (let round = 0; round < 4; round++) for (let n = 0; n < 6; n++) { work(n); transcript.totalLines(WIDTH) }
    work(2, true)
    talk.emit({ type: "item.completed", itemId: "item_call2", status: "ok", text: "agent 2 done" })
    const counted = transcript.totalLines(WIDTH)
    const fresh = createTranscript({ now: () => NOW })
    for (const event of events) fresh.apply(event)
    expect(counted).toBe(fresh.totalLines(WIDTH))
    expect(transcript.viewport(WIDTH, 400, 0).map((line) => line.text)).toEqual(fresh.viewport(WIDTH, 400, 0).map((line) => line.text))
  })

  test("several running calls are laid out once each per pass, not once per question", () => {
    const { transcript, laidOut } = agentsTurn(8)
    laidOut.clear()
    transcript.totalLines(WIDTH)
    transcript.viewport(WIDTH, 400, 0)
    transcript.totalLines(WIDTH)
    for (let n = 0; n < 8; n++) expect(laidOut.get(`agent ${n}`)).toBe(1)
  })
})

describe("the terminal while other sessions run sub-agents", () => {
  const PANEL = { rightSidebar: true, sidebarWidgets: [{ type: "agents" }, { type: "jobs" }] } as never

  function terminal(nodes: (sessionId: SessionId) => unknown[] = () => []) {
    const h = appHarness({ width: 160, height: 48, profile: PANEL, reply: (command) => {
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "session.tree") return { ok: true, result: { nodes: nodes(command.sessionId) } } as never
      return undefined
    } })
    h.app.applySettings({ onboarded: true } as never)
    let gseq = 0
    const global = (event: Record<string, unknown>) => h.app.onGlobal({ gseq: ++gseq, at: NOW, ...event } as GlobalEvent)
    h.app.render()
    return { h, global }
  }

  test("another session's sub-agents changing ask the open session's panel for nothing and draw no frame", async () => {
    const { h, global } = terminal()
    await Bun.sleep(5)
    const busy = ids("session")
    const frames = h.frames.length
    const sent = h.sent.length
    for (let n = 0; n < 20; n++) global({ type: "task.changed", sessionId: ids("session"), parentId: busy })
    await Bun.sleep(5)
    expect(h.frames.length).toBe(frames)
    expect(h.sent.slice(sent).map((command) => command.type)).toEqual([])
  })

  test("a sub-agent of the open session, or of one of its sub-agents, still draws and asks for the tree again", async () => {
    const { h, global } = terminal()
    await Bun.sleep(5)
    const child = ids("session")
    let frames = h.frames.length
    global({ type: "task.changed", sessionId: child, parentId: h.sessionId })
    await Bun.sleep(5)
    expect(h.frames.length).toBeGreaterThan(frames)
    expect(h.sentOf("session.tree").length).toBeGreaterThan(0)
    frames = h.frames.length
    const trees = h.sentOf("session.tree").length
    global({ type: "task.changed", sessionId: ids("session"), parentId: child })
    await Bun.sleep(5)
    expect(h.frames.length).toBeGreaterThan(frames)
    expect(h.sentOf("session.tree").length).toBeGreaterThan(trees)
  })

  test("a sub-agent that started before this terminal opened is known from the loaded tree: one below it draws and asks again", async () => {
    const child = ids("session")
    const { h, global } = terminal((open) => [
      { sessionId: open, title: "root", directory: "/work", createdAt: 1, updatedAt: 2, archived: false, current: true, labels: [] },
      { sessionId: child, parentId: open, kind: "task", title: "child", directory: "/work", createdAt: 1, updatedAt: 2, archived: false, current: false, labels: [] },
    ])
    await Bun.sleep(5)
    const trees = h.sentOf("session.tree").length
    expect(trees).toBeGreaterThan(0)
    global({ type: "task.changed", sessionId: ids("session"), parentId: child })
    await Bun.sleep(5)
    expect(h.sentOf("session.tree").length).toBeGreaterThan(trees)
  })

  test("a busy session moving from tool to tool asks no list of background work; starting or resting does", async () => {
    const { h, global } = terminal()
    await Bun.sleep(5)
    const busy: SessionId = ids("session")
    const push = (state: string, tool?: string) => global({ type: "session.activity", sessionId: busy, directory: "/work", title: "busy", state, updatedAt: NOW, ...(tool ? { tool, since: NOW - 1_000 } : {}) })
    push("tool", "read a.ts")
    await Bun.sleep(5)
    const asked = h.sentOf("background.list").length
    for (let n = 0; n < 10; n++) push("tool", `read file${n}.ts`)
    await Bun.sleep(5)
    expect(h.sentOf("background.list").length).toBe(asked)
    push("idle")
    await Bun.sleep(5)
    expect(h.sentOf("background.list").length).toBe(asked + 1)
  })
})
