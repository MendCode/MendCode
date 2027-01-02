import { afterEach, expect, spyOn, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, UsageLaunched, type SessionId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { createSyncState } from "@mendcode/store/sync-state"
import { createUsageLaunched } from "../../store/src/usage-launched"
import { usageLaunched } from "../src/usage-launched"
import { createUsageQuery } from "../src/usage"
import { usageBreakdown } from "../src/usage-breakdown"

const ids = createIdFactory()
const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })
const DAY = "2026-10-20"
const local = (text: string) => new Date(text).getTime()

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "usage-launched-"))
  const clock = { at: local(`${DAY}T12:00:00`) }
  const store = openStore({ dir, now: () => clock.at })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close())
  const session = (input: { at?: string; origin?: "tui" | "cli" | "agent" | "auto"; parentId?: SessionId; directory?: string; claude?: boolean } = {}) => {
    if (input.at) clock.at = local(input.at)
    const id = ids("session")
    store.createSession({ id, directory: input.directory ?? "/project", title: "s", ...(input.origin ? { origin: input.origin } : {}), ...(input.parentId ? { parentId: input.parentId } : {}) })
    if (input.claude) store.engineBindings.set(id, "claude", `external-${id}`)
    return id
  }
  const call = (sessionId: SessionId, tokens: number) => store.sessionSink.append({ type: "usage.recorded", sessionId, turnId: ids("turn"), provider: "anthropic", model: "m", input: tokens, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
  /** A turn in which each named agent call ends once per time it is listed. */
  const agentTurn = (sessionId: SessionId, calls: string[]) => {
    const turnId = ids("turn"), queueId = ids("queue")
    store.sessionSink.append({ type: "queue.added", sessionId, queueId, text: "go", attachments: [] })
    store.sessionSink.append({ type: "turn.started", sessionId, turnId, queueId })
    for (const agentParent of calls) {
      const itemId = ids("item")
      store.sessionSink.append({ type: "item.started", sessionId, turnId, itemId, kind: "agent_message", meta: { agentParent } })
      store.sessionSink.append({ type: "item.completed", sessionId, itemId, status: "ok", text: "done", meta: { agentParent, agentEnd: true, toolCalls: 1, tokens: 50_000, durationMs: 10 } })
    }
    store.sessionSink.append({ type: "turn.completed", sessionId, turnId })
  }
  const query = async (input: { from?: string; to?: string; directories?: string[] } = {}) => {
    const range = { from: input.from ?? DAY, to: input.to ?? DAY }
    const { harnesses } = createUsageQuery(store, "/project", usageBreakdown)(range, DAY)
    return UsageLaunched.parse(await usageLaunched({ store, ...range, directories: input.directories, harnesses }))
  }
  return { dir, store, clock, session, call, agentTurn, query }
}

test("chats are told apart by who opened them; the terminal and a command are both the person, a missing origin is unknown", async () => {
  const f = fixture()
  for (const origin of ["tui", "tui", "cli", "agent", "auto"] as const) f.session({ origin })
  // A session made before origins were recorded has none.
  const old = f.session()
  const db = new Database(path.join(f.dir, "mendd.db"))
  try { db.query("UPDATE sessions SET origin = NULL WHERE id = ?").run(old) } finally { db.close() }
  expect((await f.query()).chats).toEqual({ person: 3, agents: 1, automatic: 1, unknown: 1 })
})

test("a child session is a sub-agent, never a chat, and its tokens are the ones already in the harness rows", async () => {
  const f = fixture()
  const parent = f.session({ origin: "tui" })
  const child = f.session({ origin: "auto", parentId: parent })
  f.call(parent, 100)
  f.call(child, 40)
  const launched = await f.query()
  expect(launched.chats).toEqual({ person: 1, agents: 0, automatic: 0, unknown: 0 })
  expect(launched.subagents).toEqual({ mendcode: { count: 1, tokens: 40 } })
})

test("the range is whole local days: midnight belongs to the day it starts", async () => {
  const f = fixture()
  for (const at of ["2026-10-19T23:59:59.999", `${DAY}T00:00:00.000`, `${DAY}T23:59:59.999`, "2026-10-21T00:00:00.000"]) f.session({ at, origin: "tui" })
  expect((await f.query()).chats.person).toBe(2)
  expect((await f.query({ from: "2026-10-19", to: "2026-10-21" })).chats.person).toBe(4)
  // `mendcode stats` asks from the first possible day.
  expect((await f.query({ from: "0000-01-01", to: "2026-10-21" })).chats.person).toBe(4)
})

test("a scope counts only its folders, and leaves out the deleted sessions it cannot place", async () => {
  const f = fixture()
  f.session({ origin: "tui" })
  const other = f.session({ origin: "tui", directory: "/other", claude: true })
  f.session({ origin: "auto", directory: "/other", parentId: other })
  f.agentTurn(other, ["a"])
  const mine = await f.query({ directories: ["/project"] })
  expect(mine).toEqual({ chats: { person: 1, agents: 0, automatic: 0, unknown: 0 }, subagents: { mendcode: { count: 0, tokens: 0 } } })
  const theirs = await f.query({ directories: ["/other"] })
  expect(theirs.subagents).toMatchObject({ mendcode: { count: 1 }, claude: { count: 1 } })
})

test("the copy of another machine's chat was not opened here", async () => {
  const f = fixture()
  const own = f.session({ origin: "tui" }), copy = f.session(), child = f.session({ parentId: copy })
  f.store.openSyncState(createSyncState, () => undefined)
  const db = new Database(path.join(f.dir, "mendd.db"))
  try { for (const id of [copy, child]) db.query("INSERT INTO sync_sessions(session_id, role) VALUES (?, 'mirror')").run(id) } finally { db.close() }
  const launched = await f.query()
  expect(launched.chats).toEqual({ person: 1, agents: 0, automatic: 0, unknown: 0 })
  expect(launched.subagents.mendcode.count).toBe(0)
  expect(own).not.toBe(copy)
})

test("a deleted session with usage in the range is counted apart, and no longer as a chat", async () => {
  const f = fixture()
  const gone = f.session({ origin: "tui" })
  f.call(gone, 10)
  f.store.deleteSession(gone)
  const launched = await f.query()
  expect(launched.deleted).toBe(1)
  expect(launched.chats.person).toBe(0)
  expect((await f.query({ from: "2026-10-21", to: "2026-10-21" })).deleted).toBe(0)
})

test("Claude Code's agents count once each, however often they were started again, before and after their turns are sealed", async () => {
  const f = fixture()
  const chat = f.session({ origin: "tui", claude: true })
  f.agentTurn(chat, ["first", "second", "first"])
  f.clock.at = local("2026-10-21T09:00:00")
  f.agentTurn(chat, ["third"])
  const expected = { count: 2, partial: true }
  expect((await f.query()).subagents.claude).toEqual(expected)
  expect(f.store.sealSettledTurns().blocks).toBeGreaterThan(0)
  expect((await f.query()).subagents.claude).toEqual(expected)
  expect((await f.query({ to: "2026-10-21" })).subagents.claude?.count).toBe(3)
  expect((await f.query({ from: "2026-10-22", to: "2026-10-22" })).subagents.claude).toBeUndefined()
})

test("a large unsealed session is scanned in batches that let the daemon breathe", async () => {
  const f = fixture()
  const id = f.session({ claude: true })
  f.agentTurn(id, Array.from({ length: 1_000 }, (_, i) => `agent-${i}`))
  const db = new Database(path.join(f.dir, "mendd.db"))
  let now = 0
  const clock = spyOn(performance, "now").mockImplementation(() => now += 10)
  try {
    let pauses = 0
    const count = await createUsageLaunched(db).claudeAgents({ from: local(`${DAY}T00:00:00`), to: local(`${DAY}T23:59:00`) }, async () => { pauses++ })
    expect(count).toBe(1_000)
    expect(pauses).toBeGreaterThan(3)
  } finally { clock.mockRestore(); db.close() }
})

test("a fork that unseals a chat during the scan loses none of its agents", async () => {
  const f = fixture()
  const chat = f.session({ claude: true })
  f.agentTurn(chat, ["sealed-1", "sealed-2"])
  f.clock.at += 1_000
  expect(f.store.sealSettledTurns().blocks).toBeGreaterThan(0)
  f.agentTurn(chat, Array.from({ length: 300 }, (_, i) => `live-${i}`))
  const fork = f.session()
  const db = new Database(path.join(f.dir, "mendd.db"))
  let now = 0
  const clock = spyOn(performance, "now").mockImplementation(() => now += 10)
  try {
    let unsealed = false
    const count = await createUsageLaunched(db).claudeAgents({ from: local(`${DAY}T00:00:00`), to: local(`${DAY}T23:59:00`) }, async () => {
      if (!unsealed) { unsealed = true; f.store.forkConversation(chat, fork, { throughTurnId: f.store.turns.list(chat)[0]!.turnId, cuts: {} }) }
    })
    expect(count).toBe(302)
  } finally { clock.mockRestore(); db.close() }
})

test("a day whose midnight the clocks skip does not move the end of the range", async () => {
  const zone = process.env.TZ
  process.env.TZ = "America/Santiago"
  try {
    const f = fixture()
    f.session({ origin: "tui", at: "2024-09-09T00:30:00" })
    expect((await f.query({ from: "2024-09-08", to: "2024-09-08" })).chats.person).toBe(0)
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone }
})
