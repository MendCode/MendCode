import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { defineTool, read, type Tool } from "@mendcode/tools"
import { z } from "zod"
import { createNativeEngine, memoryHistory } from "../src"
import type { ModelEvent } from "../src"
import { batchEnd, MAX_PARALLEL_CALLS, orderedAsk } from "../src/parallel-calls"
import { scriptedProvider, stop, turn, writeTool } from "./harness"

const cleanup: string[] = []
afterEach(() => { for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const project = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-parallel-")))
  cleanup.push(dir)
  return dir
}

const calls = (...items: Array<[name: string, args: unknown]>): ModelEvent[] => [
  ...items.map(([name, args], index) => ({ type: "tool_call" as const, call: { callId: `call_${index}`, name, args } })),
  { type: "finish", reason: "tool_calls" },
]

/** A read-only tool that takes `ms` and records when each call starts and ends. */
function slowRead(log: string[], state: { running: number; peak: number }): Tool {
  return defineTool({
    name: "slow",
    description: "slow read",
    permission: "read",
    concurrent: true,
    args: z.object({ id: z.string(), ms: z.number().default(30), fail: z.boolean().optional() }),
    execute: async ({ id, ms, fail }, context) => {
      log.push(`start ${id}`)
      state.peak = Math.max(state.peak, ++state.running)
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); context.signal.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true }) })
      state.running--
      log.push(`end ${id}`)
      return { output: fail ? `broken ${id}` : `ok ${id}`, truncated: false, title: id, isError: fail === true }
    },
  })
}

const run = (tools: Tool[], script: Array<ModelEvent[]>, options: { answers?: Parameters<typeof turn>[0]["answers"]; signal?: AbortSignal } = {}) => {
  const root = project()
  const { provider, requests } = scriptedProvider(script)
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools, cwdFor: () => root, system: () => "sys", compactionPrompt: "s" })
  const t = turn({ text: "go", ...(options.answers ? { answers: options.answers } : {}), ...(options.signal ? { signal: options.signal } : {}) })
  return { root, requests, t, done: engine.runTurn(t.input) }
}
const toolOutputs = (request: { messages: Array<{ role: string; output?: string; callId?: string }> }) => request.messages.filter((m) => m.role === "tool").map((m) => `${m.callId}=${m.output}`)

describe("read-only calls of one step run in parallel", () => {
  test("six reads overlap, and their results return in the model's order", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const items: Array<[string, unknown]> = [["slow", { id: "a", ms: 60 }], ["slow", { id: "b", ms: 10 }], ["slow", { id: "c", ms: 40 }], ["slow", { id: "d", ms: 5 }], ["slow", { id: "e", ms: 30 }], ["slow", { id: "f", ms: 20 }]]
    const r = run([slowRead(log, state)], [calls(...items), stop("done")])
    expect(await r.done).toEqual({ status: "ok" })
    expect(state.peak).toBe(6)
    expect(toolOutputs(r.requests[1]!)).toEqual(["call_0=ok a", "call_1=ok b", "call_2=ok c", "call_3=ok d", "call_4=ok e", "call_5=ok f"])
    // Cards open in the model's order even though they finish out of order.
    const started = r.t.events.filter((e) => e.type === "item.started" && e.kind === "tool_call").length
    expect(started).toBe(6)
  })

  test("a run longer than the cap never has more than the cap in flight", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const items: Array<[string, unknown]> = Array.from({ length: 14 }, (_, i) => ["slow", { id: String(i), ms: 15 }])
    const r = run([slowRead(log, state)], [calls(...items), stop("done")])
    await r.done
    expect(state.peak).toBe(MAX_PARALLEL_CALLS)
    expect(toolOutputs(r.requests[1]!)).toHaveLength(14)
  })

  test("a write is a barrier: reads before it finish first, reads after it start after it", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const writes: string[] = []
    const w = defineTool({ ...writeTool(writes), args: z.object({ path: z.string() }), execute: async ({ path: p }) => (log.push(`write ${p}`), { output: `wrote ${p}`, truncated: false, title: "w", isError: false }) })
    const r = run([slowRead(log, state), w], [calls(["slow", { id: "a", ms: 30 }], ["slow", { id: "b", ms: 10 }], ["write", { path: "x" }], ["slow", { id: "c", ms: 10 }], ["slow", { id: "d", ms: 10 }]), stop("done")], { answers: [{ kind: "approve", scope: "once" }] })
    await r.done
    const at = (entry: string) => log.indexOf(entry)
    expect(at("write x")).toBeGreaterThan(at("end a"))
    expect(at("write x")).toBeGreaterThan(at("end b"))
    expect(at("start c")).toBeGreaterThan(at("write x"))
    expect(at("start d")).toBeGreaterThan(at("write x"))
    expect(at("start b")).toBeLessThan(at("end a"))
    expect(at("start d")).toBeLessThan(at("end c"))
    expect(toolOutputs(r.requests[1]!)).toEqual(["call_0=ok a", "call_1=ok b", "call_2=wrote x", "call_3=ok c", "call_4=ok d"])
  })

  test("a tool that does not declare concurrent runs one at a time", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const { concurrent: _concurrent, ...rest } = slowRead(log, state)
    const serial: Tool = rest
    const r = run([serial], [calls(["slow", { id: "a", ms: 10 }], ["slow", { id: "b", ms: 10 }], ["slow", { id: "c", ms: 10 }]), stop("done")])
    await r.done
    expect(state.peak).toBe(1)
    expect(log).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"])
  })

  test("an error in one parallel call is that call's result only", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const r = run([slowRead(log, state)], [calls(["slow", { id: "a", ms: 20 }], ["slow", { id: "b", ms: 5, fail: true }], ["slow", { id: "c", ms: 10 }]), stop("done")])
    expect(await r.done).toEqual({ status: "ok" })
    expect(toolOutputs(r.requests[1]!)).toEqual(["call_0=ok a", "call_1=broken b", "call_2=ok c"])
    expect(r.t.events.filter((e) => e.type === "item.completed" && e.status === "error")).toHaveLength(1)
  })

  test("cancelling mid-batch stops every call in flight and ends the turn", async () => {
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const controller = new AbortController()
    const r = run([slowRead(log, state)], [calls(["slow", { id: "a", ms: 5000 }], ["slow", { id: "b", ms: 5000 }], ["slow", { id: "c", ms: 5000 }]), stop("never")], { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(state.running).toBe(3)
    const startedAt = Date.now()
    controller.abort()
    await r.done
    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(state.running).toBe(0)
    expect(r.requests).toHaveLength(1)
  })

  test("approval inside a mixed batch is asked once, after the calls before it finished, and a denial leaves the others intact", async () => {
    const outside = project()
    writeFileSync(path.join(outside, "secret.txt"), "outside\n")
    const log: string[] = []
    const state = { running: 0, peak: 0 }
    const r = run([slowRead(log, state), read], [calls(["slow", { id: "a", ms: 40 }], ["read", { path: path.join(outside, "secret.txt") }], ["slow", { id: "c", ms: 10 }]), stop("done")], { answers: [{ kind: "approve", scope: "once" }] })
    await r.done
    expect(r.t.asked).toHaveLength(1)
    expect(toolOutputs(r.requests[1]!)[0]).toBe("call_0=ok a")
    expect(toolOutputs(r.requests[1]!)[1]).toContain("outside")
    expect(toolOutputs(r.requests[1]!)[2]).toBe("call_2=ok c")
    expect(log.indexOf("end a")).toBeLessThan(log.length)
  })

  test("two calls that both ask are asked one at a time, in call order", async () => {
    const outside = project()
    writeFileSync(path.join(outside, "one.txt"), "first\n")
    writeFileSync(path.join(outside, "two.txt"), "second\n")
    const r = run([read], [calls(["read", { path: path.join(outside, "one.txt") }], ["read", { path: path.join(outside, "two.txt") }]), stop("done")], { answers: [{ kind: "approve", scope: "once" }, { kind: "approve", scope: "once" }] })
    await r.done
    expect(r.t.asked).toHaveLength(2)
    expect(JSON.stringify(r.t.asked[0])).toContain("one.txt")
    expect(JSON.stringify(r.t.asked[1])).toContain("two.txt")
  })
})

describe("batch helpers", () => {
  test("batchEnd stops at the first call that is not concurrent and at the cap", () => {
    const list = ["r", "r", "w", "r", "r"]
    expect(batchEnd(list, 0, (c) => c === "r")).toBe(2)
    expect(batchEnd(list, 2, (c) => c === "r")).toBe(2)
    expect(batchEnd(list, 3, (c) => c === "r")).toBe(5)
    expect(batchEnd(Array(20).fill("r"), 0, () => true)).toBe(MAX_PARALLEL_CALLS)
  })

  test("orderedAsk waits for the earlier calls, even when they failed", async () => {
    const order: string[] = []
    const earlier = [new Promise<void>((resolve) => setTimeout(() => (order.push("earlier"), resolve()), 20)), Promise.reject(new Error("boom"))]
    earlier[1]!.catch(() => undefined)
    const ask = orderedAsk(async () => (order.push("ask"), "answer"), earlier)
    expect(await ask()).toBe("answer")
    expect(order).toEqual(["earlier", "ask"])
  })
})
