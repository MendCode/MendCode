import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type SessionEvent } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { readPlan } from "../src/goal-plan"
import { createGoals } from "../src/goals"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

test("a sub-agent's brief, todo list and answer in the parent's session never enter the goal plan; the user's do", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-goal-agents-"))
  const store = openStore({ dir })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => store.close())
  const ids = createIdFactory()
  const sessionId = ids("session")
  store.createSession({ id: sessionId, directory: dir, title: "goal" })
  const goals = createGoals({
    store, ids, dir, emit: () => {}, steer: async () => false, log: () => {},
    clock: { now: () => Date.now(), setTimer: () => ({ cancel() {} }) },
    prompts: { render: () => "" } as never,
  })
  cleanups.push(() => goals.dispose())
  expect(goals.port(sessionId).create({ objective: "Ship it" }).ok).toBe(true)
  const turnId = ids("turn")
  let seq = 0
  const send = async (patch: Record<string, unknown>) => { goals.observe({ sessionId, seq: ++seq, at: Date.now(), turnId, ...patch } as SessionEvent); await Bun.sleep(2) }
  const item = async (kind: string, text: string, meta: Record<string, unknown>) => {
    const itemId = ids("item")
    await send({ type: "item.started", itemId, kind, meta })
    await send({ type: "item.completed", itemId, status: "ok", text })
  }
  await send({ type: "turn.started", queueId: ids("queue") })
  await item("user_message", "Keep the old API too", {})
  await item("tool_call", "[~] Build the page", { tool: "todo" })
  await item("user_message", "Inspect only; do not edit", { agentParent: "call_1" })
  await item("tool_call", "[~] Read the notes", { tool: "todo", agentParent: "call_1" })
  await item("agent_message", "Nothing left to do here", { agentParent: "call_1" })
  await Bun.sleep(20)
  const plan = readPlan(store.goals.current(sessionId)!.plan)
  expect(plan.asks).toEqual(["Keep the old API too"])
  expect(plan.steps.map((step) => step.text)).toEqual(["Build the page"])
})
