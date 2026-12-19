import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { defineTool, read, webfetch, type Tool } from "@mendcode/tools"
import { z } from "zod"
import { createNativeEngine, memoryHistory, type ModelEvent } from "../src"
import { orderedAsk, runsConcurrently } from "../src/parallel-calls"
import { scriptedProvider, stop, turn } from "./harness"

const cleanup: string[] = []
afterEach(() => { for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const project = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-parallel-end-")))
  cleanup.push(dir)
  return dir
}
const calls = (...items: Array<[name: string, args: unknown]>): ModelEvent[] => [...items.map(([name, args], index) => ({ type: "tool_call" as const, call: { callId: `call_${index}`, name, args } })), { type: "finish", reason: "tool_calls" }]
function slow(state: { running: number; ran: number }): Tool {
  return defineTool({
    name: "slow", description: "slow read", permission: "read", concurrent: true, args: z.object({ id: z.string(), ms: z.number().default(5) }),
    execute: async ({ id, ms }, context) => {
      state.running++
      state.ran++
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); context.signal.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true }) })
      state.running--
      return { output: `ok ${id}`, truncated: false, title: id, isError: false }
    },
  })
}
const start = (tools: Tool[], script: ModelEvent[][], answers?: Parameters<typeof turn>[0]["answers"]) => {
  const { provider, requests } = scriptedProvider(script)
  const root = project()
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools, cwdFor: () => root, system: () => "sys", compactionPrompt: "s" })
  const t = turn({ text: "go", ...(answers ? { answers } : {}) })
  return { requests, t, done: engine.runTurn(t.input) }
}

test("the same read asked twice in one step runs twice: the repeated-call guard counts each call once", async () => {
  const state = { running: 0, ran: 0 }
  const r = start([slow(state)], [calls(["slow", { id: "a" }], ["slow", { id: "a" }]), stop("done")])
  await r.done
  expect(state.ran).toBe(2)
  expect(r.requests[1]!.messages.filter((message) => message.role === "tool").map((message) => (message as { output?: string }).output)).toEqual(["ok a", "ok a"])
})

test("a denied call ends the turn: the calls beside it stop, none asks anything more, and none outlives the turn", async () => {
  const outside = project()
  for (const name of ["one.txt", "two.txt"]) writeFileSync(path.join(outside, name), "x\n")
  const state = { running: 0, ran: 0 }
  const r = start([slow(state), read], [calls(["read", { path: path.join(outside, "one.txt") }], ["read", { path: path.join(outside, "two.txt") }], ["slow", { id: "c", ms: 8_000 }]), stop("never")], [{ kind: "deny" }, { kind: "approve", scope: "once" }])
  const from = performance.now()
  await r.done
  expect(performance.now() - from).toBeLessThan(4_000)
  expect(r.t.asked).toHaveLength(1)
  expect(state.running).toBe(0)
  expect(r.requests).toHaveLength(1)
})

test("a call that throws ends the turn only after the calls beside it stopped", async () => {
  const state = { running: 0, ran: 0 }
  const broken = defineTool({ name: "broken", description: "throws", permission: "read", concurrent: true, args: z.object({}), execute: async () => { await Bun.sleep(20); throw new Error("the tool broke") } })
  const r = start([slow(state), broken], [calls(["broken", {}], ["slow", { id: "b", ms: 8_000 }]), stop("never")])
  const from = performance.now()
  await r.done.catch(() => undefined)
  expect(performance.now() - from).toBeLessThan(4_000)
  expect(state.ran).toBe(1)
  expect(state.running).toBe(0)
  expect(r.requests).toHaveLength(1)
})

test("once the batch ended, a call still waiting for its turn to ask is abandoned without asking", async () => {
  const ended = new AbortController()
  let asked = 0
  const ask = orderedAsk(async () => (asked++, { kind: "approve" }), [new Promise((resolve) => setTimeout(resolve, 10))], ended.signal)
  const answer = ask()
  ended.abort()
  expect(await answer).toEqual({ kind: "abandoned" })
  expect(asked).toBe(0)
})

test("a tool whose permission depends on its arguments runs in parallel only for the calls that read", () => {
  expect(runsConcurrently(webfetch as Tool, { url: "https://example.com/" })).toBe(true)
  expect(runsConcurrently(webfetch as Tool, { url: "https://example.com/a.pdf", mode: "pdf" })).toBe(false)
  expect(runsConcurrently(webfetch as Tool, { url: 4 })).toBe(false)
})
