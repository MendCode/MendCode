import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { realClock, type Clock } from "@mendcode/kernel"
import type { GlobalEvent, ItemId, SessionId, SessionSummary } from "@mendcode/protocol"
import { LOST_AGENT_MS, startDaemon } from "../src"

type Activity = Extract<GlobalEvent, { type: "session.activity" }>

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(check: () => boolean, ms = 5_000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timeout waiting for condition")
    await new Promise((r) => setTimeout(r, 10))
  }
}

/**
 * The faux engine, plus the shapes another engine reports: `/agent-bg` launches a Claude Code style background agent (its call completes
 * with `background`, its end comes in a later turn as `/agent-end`), `/agent-fg` runs a foreground one until `release()`, and `/compact`
 * holds a compaction item open until `release()`.
 */
async function boot(existing?: string, clock?: Clock) {
  const dir = existing ?? mkdtempSync(path.join(tmpdir(), "mendd-sidebar-live-"))
  if (!existing) cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  let release: () => void = () => {}
  let launched = "" as ItemId
  let launchedIn = ""
  let engineDied: () => void = () => {}
  let background: (sessionId: SessionId, tasks: Array<{ id: string; description: string; kind: string }>) => void = () => {}
  const daemon = await startDaemon({
    dir,
    socketPath: path.join(dir, "mendd.sock"),
    ...(clock ? { clock } : {}),
    engine: ({ clock, engineAgentEvent, engineBackground }) => {
      background = engineBackground
      const faux = createFauxEngine({ clock, deltaMs: 1 })
      return {
        ...faux,
        async runTurn(input) {
          const text = input.text.trim()
          const held = () => new Promise<void>((resolve) => { release = resolve })
          if (text === "/agent-bg") {
            // Its process dying later ends it under this turn, as Claude Code's engine reports it (`stopBackground` with a reason).
            const parent = input.newItemId()
            engineDied = () => {
              const itemId = input.newItemId()
              engineAgentEvent(input.sessionId, input.turnId, { type: "item.started", itemId, kind: "agent_message", meta: { agentParent: parent } })
              engineAgentEvent(input.sessionId, input.turnId, { type: "item.completed", itemId, status: "interrupted", text: "", meta: { agentParent: parent, agentEnd: true, stoppedBy: "engine", endReason: "engine exited" } })
            }
            launched = parent
            launchedIn = input.sessionId
            input.emit({ type: "item.started", itemId: launched, kind: "tool_call", meta: { tool: "agent explore", subagent: true, background: true } })
            input.emit({ type: "item.completed", itemId: launched, status: "ok", text: "running in the background", meta: { subagent: true, background: true, tool: "agent explore" } })
            return { status: "ok" }
          }
          if (text === "/agent-end") {
            const itemId = input.newItemId()
            input.emit({ type: "item.started", itemId, kind: "agent_message", meta: { agentParent: launched } })
            input.emit({ type: "item.completed", itemId, status: "ok", text: "found it", meta: { agentParent: launched, agentEnd: true } })
            return { status: "ok" }
          }
          if (text === "/agent-fg" || text === "/compact") {
            const itemId = input.newItemId()
            input.emit({ type: "item.started", itemId, kind: text === "/compact" ? "compaction" : "tool_call", meta: text === "/compact" ? {} : { tool: "agent review", subagent: true } })
            await held()
            input.emit({ type: "item.completed", itemId, status: "ok", text: "done" })
            return { status: "ok" }
          }
          return faux.runTurn(input)
        },
      }
    },
  })
  cleanups.push(() => daemon.stop())
  const activity: Activity[] = []
  const client = createClient({ socketPath: daemon.socketPath, name: "sidebar-live", onGlobal: (e) => void (e.type === "session.activity" && activity.push(e)) })
  await client.connect()
  cleanups.push(() => client.close())
  const create = async (title: string, parentId?: SessionId) => {
    const created = await client.send({ type: "session.create", directory: "/repo", title, ...(parentId ? { parentId } : {}) })
    const sessionId = (created.ok ? created.result?.sessionId : undefined) as SessionId
    await client.subscribe(sessionId, 0)
    return sessionId
  }
  const submit = (sessionId: SessionId, text: string) => client.send({ type: "user.submit", sessionId, text, attachments: [] })
  const last = (sessionId: SessionId) => activity.filter((a) => a.sessionId === sessionId).at(-1)
  const listed = async (sessionId: SessionId) => {
    const reply = await client.send({ type: "session.list", limit: 50 })
    return ((reply.ok ? (reply.result?.sessions as SessionSummary[]) : []) ?? []).find((session) => session.sessionId === sessionId)
  }
  const turns = (sessionId: SessionId) => daemon.store.readAfter(sessionId, 0).filter((e) => e.type === "turn.completed").length
  const marks = () => daemon.store.meta.list("engine-agent:")
  const ends = (sessionId: SessionId) => daemon.store.readAfter(sessionId, 0).filter((e) => e.type === "item.completed" && e.meta?.agentEnd === true)
  return { dir, daemon, client, create, submit, last, listed, turns, marks, ends, launched: () => ({ itemId: launched, sessionId: launchedIn }), engineDied: () => engineDied(), background: (sessionId: SessionId, tasks: Parameters<typeof background>[1]) => background(sessionId, tasks), release: () => release() }
}

describe("what the left list hears of sub-agents and compaction", () => {
  test("a resting session counts its child sessions while their turns run, in the push and in the list", async () => {
    const h = await boot()
    const parent = await h.create("parent")
    const one = await h.create("one", parent)
    const two = await h.create("two", parent)
    await h.submit(one, "/tool 400")
    await h.submit(two, "/tool 400")
    await until(() => h.last(parent)?.agents === 2)
    expect(h.last(parent)).toMatchObject({ state: "idle", agents: 2 })
    expect(await h.listed(parent)).toMatchObject({ agents: 2 })
    await until(() => h.turns(one) === 1 && h.turns(two) === 1)
    await until(() => h.last(parent)?.agents === undefined)
    expect((await h.listed(parent))?.agents).toBeUndefined()
  })

  test("an engine's own agent call counts while it runs, and a background one until its end is reported", async () => {
    const h = await boot()
    const id = await h.create("claude")
    await h.submit(id, "/agent-fg")
    await until(() => h.last(id)?.agents === 1)
    h.release()
    await until(() => h.turns(id) === 1)
    await until(() => h.last(id)?.agents === undefined)

    await h.submit(id, "/agent-bg")
    await until(() => h.turns(id) === 2)
    // The turn ended, the agent still runs: the session rests with one at work.
    await until(() => h.last(id)?.state === "idle" && h.last(id)?.agents === 1)
    expect(await h.listed(id)).toMatchObject({ agents: 1 })
    await h.submit(id, "/agent-end")
    await until(() => h.turns(id) === 3)
    await until(() => h.last(id)?.state === "idle" && h.last(id)?.agents === undefined)
  })

  test("a background agent whose engine process died stops counting: the session rests with no agent at work and nothing marked", async () => {
    const h = await boot()
    const id = await h.create("claude")
    await h.submit(id, "/agent-bg")
    await until(() => h.turns(id) === 1)
    await until(() => h.last(id)?.state === "idle" && h.last(id)?.agents === 1)
    expect(h.marks()).toHaveLength(1)
    h.engineDied()
    await until(() => h.last(id)?.agents === undefined)
    expect((await h.listed(id))?.agents).toBeUndefined()
    expect(h.marks()).toEqual([])
    expect(h.ends(id)).toEqual([expect.objectContaining({ status: "interrupted", meta: expect.objectContaining({ agentParent: h.launched().itemId, endReason: "engine exited" }) })])
  })

  test("a background agent whose end never came stops counting once its engine runs nothing in the background, and not before", async () => {
    const checks: Array<() => void> = []
    let arming = false
    const clock: Clock = { now: realClock.now, setTimer: (ms, run) => (arming && ms === LOST_AGENT_MS ? (checks.push(run), { cancel: () => {} }) : realClock.setTimer(ms, run)) }
    const h = await boot(undefined, clock)
    const id = await h.create("claude")
    // Other services wait as long: only the timers armed by the engine's own report are held.
    const report = (tasks: Parameters<typeof h.background>[1]) => {
      arming = true
      h.background(id, tasks)
      arming = false
    }
    const task = { id: "a1", description: "explore", kind: "local_agent" }
    await h.submit(id, "/agent-bg")
    await until(() => h.turns(id) === 1 && h.last(id)?.agents === 1)
    report([task])
    report([])
    // Something runs again when the wait is over: the agent may be it, so it stays.
    report([task])
    checks.splice(0).forEach((run) => run())
    expect(h.ends(id)).toEqual([])
    expect(h.marks()).toHaveLength(1)
    report([])
    expect(checks).toHaveLength(1)
    checks.splice(0).forEach((run) => run())
    await until(() => h.last(id)?.agents === undefined)
    expect(h.marks()).toEqual([])
    expect(h.ends(id)).toEqual([expect.objectContaining({ status: "interrupted", meta: expect.objectContaining({ agentParent: h.launched().itemId, endReason: "end not reported" }) })])
    // Nothing is left to end, so nothing more is armed.
    report([])
    expect(checks).toEqual([])
  })

  test("a background agent a daemon never heard end (it was killed) ends interrupted at the next start, once", async () => {
    const first = await boot()
    const id = await first.create("claude")
    await first.submit(id, "/agent-bg")
    await until(() => first.turns(id) === 1)
    await until(() => first.last(id)?.agents === 1)
    // The daemon goes away without the engine reporting the agent's end.
    await first.client.close()
    await first.daemon.stop()
    const next = await boot(first.dir)
    expect(next.ends(id)).toEqual([expect.objectContaining({ status: "interrupted", meta: expect.objectContaining({ agentParent: first.launched().itemId, agentEnd: true, stoppedBy: "engine", endReason: "engine exited" }) })])
    expect(next.marks()).toEqual([])
    expect((await next.listed(id))?.agents).toBeUndefined()
    await next.daemon.stop()
    const third = await boot(first.dir)
    expect(third.ends(id)).toHaveLength(1)
  })

  test("a compaction item marks the session compacting until it completes", async () => {
    const h = await boot()
    const id = await h.create("long")
    await h.submit(id, "/compact")
    await until(() => h.last(id)?.compacting === true)
    expect(await h.listed(id)).toMatchObject({ compacting: true })
    h.release()
    await until(() => h.turns(id) === 1)
    await until(() => h.last(id)?.compacting === undefined && h.last(id)?.state === "idle")
  })
})
