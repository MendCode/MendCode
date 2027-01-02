import { describe, expect, spyOn, test } from "bun:test"
import { createProviderPause, PACE, type PauseClock } from "../src/provider-pause"
import { createResponsesProvider, retryAfter } from "../src/openai-responses"
import { RetryableProviderError, type ModelRequest } from "../src/provider"
import { createNativeEngine, memoryHistory } from "../src"
import { createIdFactory } from "@mendcode/protocol"
import type { EngineEvent, TurnInput } from "@mendcode/kernel"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { readFileSync } from "node:fs"

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
const requestFor = (signal = new AbortController().signal): ModelRequest => ({ system: "", messages: [{ role: "user", content: "hello" }], tools: [], signal })
const collectEvents = async (stream: AsyncIterable<unknown>) => { const events: unknown[] = []; for await (const event of stream) events.push(event); return events }
const complete = () => new Response('data: {"type":"response.completed","response":{}}\n\n')

function fakeClock() {
  let now = 1_000_000
  let serial = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: PauseClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++serial
      timers.set(id, { at: now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout: (id) => { timers.delete(id as unknown as number) },
  }
  return {
    clock,
    pending: () => timers.size,
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > end) break
        now = next[1].at
        timers.delete(next[0])
        next[1].fn()
      }
      now = end
    },
  }
}

describe("provider pause queue", () => {
  test("a wall clock rollback does not extend a relative pause", async () => {
    const pacer = createProviderPause(), signal = new AbortController().signal
    const wall = spyOn(Date, "now").mockReturnValue(1_000_000)
    try {
      const ticket = await pacer.acquire("a", "normal", signal)
      pacer.limited(ticket, 20_000)
      wall.mockReturnValue(500_000)
      expect(pacer.limited(ticket, 1)).toBeLessThanOrEqual(20_000)
    } finally { wall.mockRestore() }
  })

  test("cancelling from a pause notice leaves no idle timer", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), controller = new AbortController()
    pacer.limited(await pacer.acquire("a", "normal", controller.signal), 20_000)
    const waiting = pacer.acquire("a", "normal", controller.signal, () => controller.abort())
    await expect(waiting).rejects.toBe(controller.signal.reason)
    expect(t.pending()).toBe(0)
  })

  test("broken pause and near notices and logging cannot strand admissions or followers", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    pacer.limited(await pacer.acquire("a", "normal", signal), 60_000)
    const attempts: string[] = []
    const broken = () => pacer.acquire("a", "normal", signal, () => { throw new Error("display") }, (line) => {
      attempts.push(line)
      throw new Error("log")
    })
    const waits = [broken(), broken(), pacer.acquire("a", "normal", signal)]
    t.advance(180_000)
    const starts = (await Promise.all(waits)).map((ticket) => ticket.start.at)
    expect(starts).toEqual([1_060_000, 1_120_000, 1_180_000])
    expect(attempts).toEqual(["pause", "pause", "near", "near"].map((kind) => `[PROVIDER]: ${kind} notice failed`))
    expect(t.pending()).toBe(0)
  })

  test("a pause extension can cancel another waiter and enqueue a replacement at the same pace", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    pacer.limited(ticket, 10_000)
    const other = new AbortController(), notices: number[] = []
    const waits = [pacer.acquire("a", "normal", signal, (kind, delay) => {
      if (kind !== "pause" || delay !== 20_000) return
      other.abort()
      waits.push(pacer.acquire("a", "normal", signal))
    })]
    const cancelled = pacer.acquire("a", "normal", other.signal, (_, delay) => notices.push(delay))
    waits.push(pacer.acquire("a", "normal", signal))
    pacer.limited(ticket, 20_000)
    await expect(cancelled).rejects.toBe(other.signal.reason)
    expect(notices).toEqual([10_000])
    expect(t.pending()).toBe(1)
    t.advance(140_000)
    expect((await Promise.all(waits)).map((entry) => entry.start.at)).toEqual([1_020_000, 1_080_000, 1_140_000])
    expect(t.pending()).toBe(0)
  })

  test("failed pause displays log once without private detail or retrying the display", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const logs: string[] = []
    let calls = 0
    const ticket = await pacer.acquire("acme", "normal", signal)
    pacer.limited(ticket, 20_000)
    const waits = [1, 2].map(() => pacer.acquire("acme", "normal", signal, () => {
      calls++; throw new Error("private detail")
    }, (line) => logs.push(line)))
    pacer.limited(ticket, 1)
    expect(calls).toBe(2)
    expect(logs).toEqual(["[PROVIDER]: pause notice failed"])
    t.advance(80_000)
    const [first, second] = await Promise.all(waits)
    expect(second!.start.at - first!.start.at).toBe(60_000)
    expect(t.pending()).toBe(0)
  })

  test("failed near displays log once across crossings and never reject admission", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const logs: string[] = []
    let calls = 0
    pacer.limited(await pacer.acquire("acme", "normal", signal), 60_000)
    const waits = [1, 2].map(() => pacer.acquire("acme", "normal", signal, (kind) => {
      if (kind === "near") { calls++; throw new Error("private detail") }
    }, (line) => logs.push(line)))
    t.advance(120_000)
    await Promise.all(waits)
    expect(calls).toBe(2)
    expect(logs).toEqual(["[PROVIDER]: near notice failed"])
    expect(t.pending()).toBe(0)
  })

  test("extends a pause and releases a hundred waiters one by one", async () => {
    const t = fakeClock()
    const pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    for (let i = 0; i < 39; i++) await pacer.acquire("a", "normal", signal)
    pacer.limited(ticket, 20_000)
    let started = 0
    const waiting = Array.from({ length: 100 }, () => pacer.acquire("a", "normal", signal).then(() => started++))
    t.advance(10_000)
    pacer.limited(ticket, 1_000)
    pacer.limited(ticket, 15_000)
    t.advance(14_999)
    await Promise.resolve()
    expect(started).toBe(0)
    t.advance(1)
    await Promise.resolve()
    expect(started).toBe(1)
    t.advance(300_000)
    await Promise.all(waiting)
    expect(started).toBe(100)
    expect(t.pending()).toBe(0)
  })

  test("forty start freely and a 200-request burst drains deterministically with learning", async () => {
    async function run() {
      const t = fakeClock()
      const pacer = createProviderPause(t.clock)
      const signal = new AbortController().signal
      const times: number[] = []
      const notices: string[] = []
      const all = Array.from({ length: 200 }, () => pacer.acquire("a", "normal", signal, (kind) => notices.push(kind)).then((ticket) => {
        times.push(t.clock.now()); pacer.succeeded(ticket)
      }))
      await Promise.resolve()
      expect(times).toHaveLength(40)
      expect(new Set(times).size).toBe(1)
      expect(notices).toEqual([])
      for (let i = 0; i < 2_000; i++) { t.advance(100); await Promise.resolve() }
      await Promise.all(all)
      expect(times).toHaveLength(200)
      expect(times[41]! - times[40]!).toBeGreaterThan(times[190]! - times[189]!)
      expect(t.pending()).toBe(0)
      return times
    }
    expect(await run()).toEqual(await run())
  })

  test("prioritizes people without starving agents", async () => {
    const t = fakeClock()
    const pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    for (let i = 0; i < 40; i++) await pacer.acquire("a", "normal", signal)
    const order: string[] = []
    const queue = ["agent1", "agent2", "person1", "person2", "person3", "person4"].map((name) =>
      pacer.acquire("a", name.startsWith("person") ? "person" : "normal", signal).then(() => order.push(name)))
    for (let i = 0; i < 6; i++) { t.advance(1_000); await Promise.resolve() }
    await Promise.all(queue)
    expect(order).toEqual(["person1", "person2", "person3", "agent1", "person4", "agent2"])
  })

  test("a limit reduces rate, ignores stale success, warns on crossing and expires", async () => {
    const t = fakeClock()
    const pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    const old = await Promise.all(Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal)))
    pacer.limited(old[0]!, 61_000)
    for (const ticket of old) pacer.succeeded(ticket)
    const times: number[] = []
    const warnings: string[] = []
    const pending = Array.from({ length: 100 }, () => pacer.acquire("a", "normal", signal, (kind) => { if (kind === "near") warnings.push(kind) }).then((ticket) => { times.push(t.clock.now()); pacer.succeeded(ticket) }))
    for (let i = 0; i < 260; i++) { t.advance(1_000); await Promise.resolve() }
    await Promise.all(pending)
    expect(times[2]! - times[1]!).toBeGreaterThan(1_000)
    expect(times[30]! - times[29]!).toBeLessThan(times[1]! - times[0]!)
    expect(warnings).toEqual(["near"])
    t.advance(900_000)
    const free = Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal))
    await Promise.all(free)
    expect(t.pending()).toBe(0)
  })

  test("the learned ceiling remains below the refused count until expiry", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const tickets = await Promise.all(Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal)))
    expect(PACE.ceiling).toBe(180)
    pacer.limited(tickets[0]!, 1)
    t.advance(1)
    const starts: number[] = []
    const pending = Array.from({ length: 100 }, () => pacer.acquire("a", "normal", signal).then((ticket) => { starts.push(ticket.start.at); pacer.succeeded(ticket) }))
    for (let i = 0; i < 2500; i++) { t.advance(100); await Promise.resolve() }
    await Promise.all(pending)
    for (let i = 31; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(Math.ceil(60_000 / 39))
    t.advance(900_000)
    for (let i = 0; i < 40; i++) pacer.succeeded(await pacer.acquire("a", "normal", signal))
    const queued = pacer.acquire("a", "normal", signal)
    t.advance(1_000)
    const ticket = await queued
    expect(ticket.start.at - (t.clock.now() - 1_000)).toBeLessThan(1_000)
  })

  test("regression: empty-window refusal recovery expires", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    t.advance(60_000); pacer.limited(ticket, 1)
    t.advance(PACE.expiryMs)
    let started = 0
    const waits = Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal).then(() => started++))
    await flush()
    expect(started).toBe(40)
    await Promise.all(waits)
    expect(t.pending()).toBe(0)
  })

  test("regression: throwing pause and near notices never strand followers", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const originals = await Promise.all(Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal)))
    pacer.limited(originals[0]!, 61_000)
    let completed = 0
    const first = pacer.acquire("a", "normal", signal).then(() => completed++)
    const throwing = pacer.acquire("a", "normal", signal, () => { throw new Error("notice") }).then(() => completed++, () => { throw new Error("admission rejected") })
    const follower = pacer.acquire("a", "normal", signal).then(() => completed++)
    expect(t.pending()).toBe(1)
    t.advance(100_000); await Promise.all([first, throwing, follower])
    expect(completed).toBe(3)
    expect(t.pending()).toBe(0)
    t.advance(60_000)
    let nearCalls = 0
    const starts = Array.from({ length: 100 }, () => pacer.acquire("a", "normal", signal, (kind) => { if (kind === "near") { nearCalls++; throw new Error("near") } }).then((ticket) => { pacer.succeeded(ticket); return ticket }))
    for (let i = 0; i < 2500; i++) { t.advance(100); await Promise.resolve() }
    expect((await Promise.all(starts)).length).toBe(100)
    expect(nearCalls).toBe(1)
    expect(t.pending()).toBe(0)
  })

  test("a later refusal with a larger window cannot lift an unexpired learned ceiling", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const initial = await Promise.all(Array.from({ length: 10 }, () => pacer.acquire("a", "normal", signal)))
    pacer.limited(initial[0]!, 1)
    t.advance(1)
    const next = await pacer.acquire("a", "normal", signal)
    pacer.limited(next, 1)
    t.advance(1)
    const after = await pacer.acquire("a", "normal", signal)
    for (let i = 0; i < 90; i++) pacer.succeeded({ ...after, credited: false })
    const queued = pacer.acquire("a", "normal", signal)
    t.advance(7_000)
    expect((await queued).start.at - after.start.at).toBeGreaterThanOrEqual(Math.ceil(60_000 / 9))
  })

  test("the rolling window excludes starts exactly sixty seconds old", async () => {
    for (const elapsed of [59_999, 60_000]) {
      const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
      await Promise.all(Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal)))
      t.advance(elapsed)
      const first = await pacer.acquire("a", "normal", signal)
      pacer.limited(first, 1)
      t.advance(1)
      const second = await pacer.acquire("a", "normal", signal)
      const waiting = pacer.acquire("a", "normal", signal)
      t.advance(60_000)
      const third = await waiting
      expect(third.start.at - second.start.at).toBe(elapsed === 59_999 ? Math.ceil(60_000 / 28) : 60_000)
    }
  })

  test("near warning fires at crossing, not repeatedly, then rearms below threshold", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), signal = new AbortController().signal
    const originals = await Promise.all(Array.from({ length: 40 }, () => pacer.acquire("a", "normal", signal)))
    pacer.limited(originals[0]!, 61_000)
    const warnings: string[] = []
    const run = async () => {
      let done = false
      const waiting = pacer.acquire("a", "normal", signal, (kind) => { if (kind === "near") warnings.push(kind) })
      void waiting.then(() => { done = true })
      await Promise.resolve()
      while (!done) { t.advance(100); await Promise.resolve() }
      pacer.succeeded(await waiting)
    }
    t.advance(61_000)
    for (let i = 0; i < 20; i++) await run()
    expect(warnings).toEqual([])
    for (let i = 0; i < 80; i++) await run()
    expect(warnings).toEqual(["near"])
    t.advance(60_000)
    for (let i = 0; i < 100; i++) await run()
    expect(warnings).toEqual(["near", "near"])
  })

  test("an expired learning episode does not cancel an active extended pause", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    pacer.limited(ticket, 1_000_000)
    t.advance(900_000)
    let started = false
    const waiting = pacer.acquire("a", "normal", signal).then(() => { started = true })
    t.advance(99_999); await Promise.resolve()
    expect(started).toBe(false)
    t.advance(1); await waiting
    const free = Array.from({ length: 39 }, () => pacer.acquire("a", "normal", signal))
    await Promise.all(free)
    expect(t.pending()).toBe(0)
  })

  test("cancels queued requests and leaves other accounts independent", async () => {
    const t = fakeClock()
    const pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    pacer.limited(ticket, 20_000)
    const controllers = Array.from({ length: 3 }, () => new AbortController())
    const waiting = controllers.map((c) => pacer.acquire("a", "normal", c.signal).catch(() => "cancelled"))
    controllers[0]!.abort(); controllers[1]!.abort(); controllers[2]!.abort()
    expect(await Promise.all(waiting)).toEqual(["cancelled", "cancelled", "cancelled"])
    expect(t.pending()).toBe(0)
    expect((await pacer.acquire("b", "normal", signal)).key).toBe("b")
    const cancelled = new AbortController(); cancelled.abort()
    await expect(pacer.acquire("a", "normal", cancelled.signal)).rejects.toBeDefined()
  })
})

describe("Responses admission", () => {
  test("regression: quota probe explicitly opts out on both routes and cannot teach or wait", async () => {
    const source = readFileSync(new URL("../../daemon/src/main.ts", import.meta.url), "utf8")
    expect(source.includes("routedProvider({ onResponseHeaders: onHeaders, pace: false })")).toBe(true)
    expect(source.match(/input\.pace === false/g)?.length).toBe(2)
    for (const route of ["codex", "plan"]) {
      const t = fakeClock(), pacer = createProviderPause(t.clock)
      let calls = 0
      const options = { id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => route === "codex" ? { "chatgpt-account-id": "a" } : {}, fetch: async () => { calls++; return new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } }) } }
      const paced = createResponsesProvider({ ...options, pace: { pacer, ...(route === "plan" ? { account: () => "a" } : {}) } })
      const probe = createResponsesProvider(options)
      await expect(collectEvents(probe.stream(requestFor()))).rejects.toBeInstanceOf(RetryableProviderError)
      await expect(collectEvents(paced.stream(requestFor()))).rejects.toBeInstanceOf(RetryableProviderError)
      await expect(collectEvents(probe.stream(requestFor()))).rejects.toBeInstanceOf(RetryableProviderError)
      const signal = new AbortController()
      const waiting = collectEvents(paced.stream(requestFor(signal.signal))).catch(() => "cancelled")
      await flush(); expect(calls).toBe(3)
      signal.abort(); expect(await waiting).toBe("cancelled")
      expect(t.pending()).toBe(0)
    }
  })

  test("regression: unpaced quota detection remains limited to the displayed detail", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const body = `${"x".repeat(501)} quota`
    const make = (pace: boolean) => createResponsesProvider({ id: "p", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), ...(pace ? { pace: { pacer } } : {}), fetch: async () => new Response(body, { status: 429 }) })
    const plain = await collectEvents(make(false).stream(requestFor())).catch((e: unknown) => e)
    const paced = await collectEvents(make(true).stream(requestFor())).catch((e: unknown) => e)
    expect(plain).toBeInstanceOf(RetryableProviderError)
    expect(paced).toBeInstanceOf(Error)
    expect(paced).not.toBeInstanceOf(RetryableProviderError)
  })
  test("pace without an account keeps a 429 retryable when quota appears after 500 characters", async () => {
    const provider = createResponsesProvider({
      id: "p", model: "m", baseUrl: "https://invalid.example", headers: async () => ({}),
      pace: { pacer: createProviderPause(fakeClock().clock) },
      fetch: async () => new Response(`${"x".repeat(501)} quota`, { status: 429 }),
    })
    await expect(collectEvents(provider.stream(requestFor()))).rejects.toBeInstanceOf(RetryableProviderError)
  })
  test("a real engine tool continuation queues behind a newly sent person", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), ids = createIdFactory()
    const calls: string[] = []
    let requestedTool = false
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { input: Array<{ role?: string; type?: string; content?: Array<{ text?: string }> }> }
      const continuation = body.input.some((item) => item.type === "function_call_output")
      const text = body.input.find((item) => item.role === "user")?.content?.[0]?.text ?? ""
      calls.push(continuation ? "continuation" : text)
      if (text === "initial" && !requestedTool) {
        requestedTool = true
        return new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"c1","name":"read","arguments":"{}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n')
      }
      return complete()
    } })
    for (let i = 0; i < 39; i++) await collectEvents(provider.stream(requestFor()))
    const tool = defineTool({ name: "read", description: "read", permission: "read", args: z.object({}), execute: async () => ({ output: "ok", title: "read", isError: false, truncated: false }) })
    const engine = createNativeEngine({ provider, tools: [tool], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", permissionPolicy: () => ({ permission: "allow" }) })
    const turn = (text: string): TurnInput => ({ permissionMode: () => "full", setPermissionMode: () => {}, sessionId: ids("session"), turnId: ids("turn"), text, attachments: [], signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }) })
    const first = engine.runTurn(turn("initial"))
    await flush(); expect(calls.at(-1)).toBe("initial")
    await flush(); expect(t.pending()).toBe(1)
    const person = engine.runTurn(turn("person"))
    await flush(); t.advance(1_000); await flush()
    expect(calls.at(-1)).toBe("person")
    t.advance(1_000); await Promise.all([first, person])
    expect(calls.slice(39)).toEqual(["initial", "person", "continuation"])
  })
  test("engine classifies a child with user text behind a direct person, and the adapter preserves fairness", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), ids = createIdFactory()
    const calls: string[] = [], child = ids("session")
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { input: Array<{ role?: string; content?: Array<{ text?: string }> }> }
      calls.push(body.input.find((item) => item.role === "user")?.content?.[0]?.text ?? "")
      return complete()
    } })
    for (let i = 0; i < 40; i++) await collectEvents(provider.stream(requestFor()))
    const engine = createNativeEngine({ provider, tools: [], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", tasks: { isChild: (session) => session === child, run: async () => { throw new Error("unexpected") }, status: async () => "" } })
    const turn = (sessionId: ReturnType<typeof ids<"session">>, text: string): TurnInput => ({ permissionMode: () => "ask", setPermissionMode: () => {}, sessionId, turnId: ids("turn"), text, attachments: [], signal: new AbortController().signal, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }) })
    const subagent = engine.runTurn(turn(child, "child"))
    await flush()
    const continuation = requestFor(); continuation.messages = [{ role: "tool", name: "read", callId: "tool1", output: "result", isError: false }]
    const normal = collectEvents(provider.stream(continuation))
    const people = ["person1", "person2", "person3", "person4"].map((text) => engine.runTurn(turn(ids("session"), text)))
    await flush()
    for (let i = 0; i < 6; i++) { t.advance(1_000); await flush() }
    await Promise.all([subagent, normal, ...people])
    expect(calls.slice(40)).toEqual(["person1", "person2", "person3", "child", "person4", ""])
    expect(t.pending()).toBe(0)
  })
  test("all Retry-After forms affect the complete adapter and shared wait", async () => {
    const future = new Date(Date.now() + 60_000).toUTCString()
    const past = new Date(Date.now() - 60_000).toUTCString()
    const cases: Array<[Record<string, string>, number | [number, number]]> = [
      [{ "retry-after": "20" }, 20_000], [{ "retry-after-ms": "1200" }, 1_200],
      [{ "retry-after": future }, [58_000, 60_000]], [{}, 2_000],
      [{ "retry-after": "invalid" }, 2_000], [{ "retry-after": past }, 2_000],
      [{ "retry-after": "100000" }, 600_000],
    ]
    for (const [headers, expected] of cases) {
      const t = fakeClock(), pacer = createProviderPause(t.clock)
      let calls = 0
      const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => ++calls === 1 ? new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers }) : complete() })
      const request = { ...requestFor(), retryAttempt: 2 }
      const error = await collectEvents(provider.stream(request)).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(RetryableProviderError)
      const delay = (error as RetryableProviderError).retryAfterMs!
      if (Array.isArray(expected)) { expect(delay).toBeGreaterThanOrEqual(expected[0]); expect(delay).toBeLessThanOrEqual(expected[1]) }
      else expect(delay).toBe(expected)
      const waiting = collectEvents(provider.stream(request))
      await flush(); expect(calls).toBe(1)
      t.advance(delay - 1); await flush(); expect(calls).toBe(1)
      t.advance(1); await waiting
      expect(calls).toBe(2)
      expect(t.pending()).toBe(0)
    }
  })

  test("native compaction shares the stream queue and reports its own refusal", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), calls: string[] = []
    let compactRefuses = false
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", nativeCompaction: true, headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async (url) => {
      calls.push(url.endsWith("/compact") ? "compact" : "stream")
      if (url.endsWith("/compact")) return compactRefuses ? new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } }) : Response.json({ output: [{ type: "compaction", encrypted_content: "checkpoint" }] })
      return complete()
    } })
    for (let i = 0; i < 40; i++) await collectEvents(provider.stream(requestFor()))
    const compact = provider.compact!(requestFor())
    await flush(); expect(calls).toHaveLength(40)
    t.advance(1_000); expect((await compact).output).toHaveLength(1)
    expect(calls.at(-1)).toBe("compact")
    compactRefuses = true
    const refused = provider.compact!(requestFor()).catch((error: unknown) => error)
    await flush(); t.advance(1_000); expect(await refused).toMatchObject({ status: 429 })
    const stream = collectEvents(provider.stream(requestFor()))
    await flush(); expect(calls).toHaveLength(42)
    t.advance(19_999); await flush(); expect(calls).toHaveLength(42)
    t.advance(1); await stream
    expect(calls.at(-1)).toBe("stream")
    expect(t.pending()).toBe(0)
  })
  test("admission precedes body preparation and a failed build refunds the start", async () => {
    const t = fakeClock(), base = createProviderPause(t.clock)
    let builds = 0, refunds = 0
    const pacer = { ...base, cancelled(ticket: Parameters<typeof base.cancelled>[0]) { refunds++; base.cancelled(ticket) } }
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => complete() })
    await Promise.all(Array.from({ length: 40 }, () => collectEvents(provider.stream(requestFor()))))
    const queued = collectEvents(provider.stream({ ...requestFor(), cacheKeyForBody() { builds++; throw new Error("build failed") } }))
    await flush()
    expect(t.pending()).toBe(1)
    expect(builds).toBe(0)
    t.advance(1_000)
    await expect(queued).rejects.toThrow("build failed")
    expect(builds).toBe(1)
    expect(refunds).toBe(1)
    expect(t.pending()).toBe(0)
  })

  test("an open response continues while queued requests start on schedule", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const encoder = new TextEncoder()
    let body!: ReadableStreamDefaultController<Uint8Array>
    const open = new ReadableStream<Uint8Array>({ start(controller) { body = controller } })
    let calls = 0
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => ++calls === 1 ? new Response(open) : complete() })
    const first = collectEvents(provider.stream(requestFor()))
    await flush()
    expect(calls).toBe(1)
    body.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"first"}\n\n'))
    const burst = Array.from({ length: 40 }, () => collectEvents(provider.stream(requestFor())))
    await flush()
    expect(calls).toBe(40)
    expect(t.pending()).toBe(1)
    t.advance(1_000); await Promise.all(burst)
    expect(calls).toBe(41)
    body.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"second"}\n\n'))
    body.enqueue(encoder.encode('data: {"type":"response.completed","response":{}}\n\n'))
    body.close()
    const events = await first
    expect(events).toContainEqual({ type: "text", delta: "first" })
    expect(events).toContainEqual({ type: "text", delta: "second" })
    expect(calls).toBe(41)
    expect(t.pending()).toBe(0)
  })

  test("search fallback obtains a separate admission and keeps its original body path", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const bodies: Array<{ tools: Array<{ type: string; name?: string }> }> = []
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", clientToolSearch: true, headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)))
      return bodies.length === 40 ? new Response("unsupported", { status: 400 }) : complete()
    } })
    for (let i = 0; i < 39; i++) await collectEvents(provider.stream(requestFor()))
    const req = requestFor(); req.tools = [{ name: "tool_search", description: "find", parameters: { type: "object" } }]
    const result = collectEvents(provider.stream(req))
    await flush()
    expect(bodies).toHaveLength(40)
    expect(bodies[39]!.tools[0]!.type).toBe("tool_search")
    expect(t.pending()).toBe(1)
    t.advance(1_000); await result
    expect(bodies).toHaveLength(41)
    expect(bodies[40]!.tools[0]).toMatchObject({ type: "function", name: "mendcode_tool_search" })
  })

  test.each(["compact", "stream"])("a broken headers observer preserves the shared pause from %s", async (route) => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), logs: string[] = []
    let calls = 0
    const provider = createResponsesProvider({
      id: "chatgpt", model: "m", baseUrl: "https://invalid.example", nativeCompaction: true,
      headers: async () => ({ "chatgpt-account-id": "a" }),
      pace: { pacer, log(message) { logs.push(message); throw new Error("log") } },
      onResponseHeaders() { throw new Error("private") },
      fetch: async () => ++calls === 1 ? new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } }) : complete(),
    })
    if (route === "compact") {
      if (provider.compact === undefined) throw new Error("missing compact")
      expect(await provider.compact(requestFor()).catch((error: unknown) => error)).toMatchObject({ status: 429 })
    } else {
      const error = await collectEvents(provider.stream(requestFor())).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(RetryableProviderError)
      expect(error).toMatchObject({ providerPause: true, retryAfterMs: 20_000 })
    }
    expect(logs).toEqual(["[PROVIDER]: headers notice failed"])
    const next = collectEvents(provider.stream(requestFor()))
    await flush(); t.advance(19_999); await flush(); expect(calls).toBe(1)
    t.advance(1); await next
    expect(calls).toBe(2)
  })

  test.each([false, true])("the engine retries a short refusal once after the shared wait (broken notice: %s)", async (broken) => {
    const t = fakeClock(), pacer = createProviderPause(t.clock), ids = createIdFactory()
    let calls = 0
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => ++calls === 1 ? new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } }) : new Response('data: {"type":"response.output_text.delta","delta":"done"}\n\ndata: {"type":"response.completed","response":{}}\n\n') })
    const waits: number[] = [], events: EngineEvent[] = []
    const engine = createNativeEngine({ provider, tools: [], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", sleep: async (ms) => { waits.push(ms); t.advance(ms) }, clocks: { wall: t.clock.now, mono: t.clock.now }, watchWake: () => () => {} })
    const input: TurnInput = { permissionMode: () => "ask", setPermissionMode: () => {}, sessionId: ids("session"), turnId: ids("turn"), text: "go", attachments: [], signal: new AbortController().signal, newItemId: () => ids("item"), emit: (event) => { events.push(event) }, ask: async () => ({ kind: "deny" }) }
    if (broken) input.emit = (event) => {
      events.push(event)
      if (event.type === "retrying") throw new Error("private")
    }
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(calls).toBe(2)
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(20_000)
    expect(events.filter((e) => e.type === "retrying")).toMatchObject([{ attempt: 1, delayMs: 20_000 }])
    expect(events.filter((e) => e.type === "item.delta")).toContainEqual(expect.objectContaining({ text: "done" }))
    expect(t.pending()).toBe(0)
  })

  test("cancelling queued, paused, and just-admitted calls never blocks followers or counts a phantom request", async () => {
    const t = fakeClock(), base = createProviderPause(t.clock)
    const controller = new AbortController()
    let cancelAtAdmission = false, calls = 0
    const pacer = { ...base, acquire: async (...args: Parameters<typeof base.acquire>) => {
      const ticket = await base.acquire(...args)
      if (cancelAtAdmission && args[2] === controller.signal) controller.abort()
      return ticket
    } }
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => { calls++; return complete() } })
    const tasks = Array.from({ length: 39 }, () => collectEvents(provider.stream(requestFor())))
    await Promise.all(tasks)
    cancelAtAdmission = true
    await collectEvents(provider.stream(requestFor(controller.signal)))
    expect(calls).toBe(39)
    await collectEvents(provider.stream(requestFor()))
    expect(calls).toBe(40)
    const queuedCancel = new AbortController()
    const queued = collectEvents(provider.stream(requestFor(queuedCancel.signal))).catch(() => "cancelled")
    const follower = collectEvents(provider.stream(requestFor()))
    await flush(); expect(t.pending()).toBe(1)
    queuedCancel.abort(); expect(await queued).toBe("cancelled")
    t.advance(1_000); await follower
    expect(calls).toBe(41)
    const ticket = await base.acquire("other", "normal", new AbortController().signal)
    base.limited(ticket, 20_000)
    const pausing = new AbortController()
    const cancelled = base.acquire("other", "normal", pausing.signal).catch(() => "cancelled")
    const behind = base.acquire("other", "normal", new AbortController().signal)
    pausing.abort(); expect(await cancelled).toBe("cancelled")
    t.advance(20_000); await behind
    expect(t.pending()).toBe(0)
  })

  test("a cancelled Responses call during a shared pause leaves a follower and independent providers running", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const calls: string[] = []
    let refused = false
    const make = (id: string, account: string, pace = true) => createResponsesProvider({ id, model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": account }), ...(pace ? { pace: { pacer } } : {}), fetch: async () => {
      calls.push(`${id}:${account}`)
      if (!refused) { refused = true; return new Response('{"code":"route_rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } }) }
      return complete()
    } })
    const a = make("chatgpt", "a"), b = make("chatgpt", "b"), other = make("other-provider", "a", false)
    await expect(collectEvents(a.stream(requestFor()))).rejects.toBeInstanceOf(RetryableProviderError)
    const abort = new AbortController()
    const cancelled = collectEvents(a.stream(requestFor(abort.signal))).catch(() => "cancelled")
    const follower = collectEvents(a.stream(requestFor()))
    await flush()
    await collectEvents(b.stream(requestFor()))
    await collectEvents(other.stream(requestFor()))
    expect(calls).toEqual(["chatgpt:a", "chatgpt:b", "other-provider:a"])
    abort.abort()
    expect(await cancelled).toBe("cancelled")
    t.advance(19_999); await flush()
    expect(calls).toHaveLength(3)
    t.advance(1); await follower
    expect(calls).toEqual(["chatgpt:a", "chatgpt:b", "other-provider:a", "chatgpt:a"])
    expect(t.pending()).toBe(0)
  })
  test("shares the 429 pause across adapters and accounts stay independent", async () => {
    const t = fakeClock()
    const pacer = createProviderPause(t.clock)
    let calls = 0
    const make = (account: string, paced = true) => createResponsesProvider({
      id: paced ? "chatgpt" : "another-provider", model: "one", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": account }),
      ...(paced ? { pace: { pacer } } : {}), headerTimeoutMs: 10,
      fetch: async () => {
        calls++
        if (calls === 1) return new Response('{"error":{"code":"route_rate_limit_exceeded"}}', { status: 429, headers: { "retry-after": "20" } })
        return new Response('data: {"type":"response.completed","response":{}}\n\n')
      },
    })
    const request = (): ModelRequest => ({ system: "", messages: [], tools: [], signal: new AbortController().signal })
    const collect = async (stream: AsyncIterable<unknown>) => { for await (const _ of stream) {} }
    const first = make("a"), second = make("a"), other = make("b"), unpaced = make("a", false)
    try { await collect(first.stream(request())); throw new Error("expected 429") } catch (error) {
      expect(error).toBeInstanceOf(RetryableProviderError)
      expect((error as RetryableProviderError).retryAfterMs).toBe(20_000)
      expect((error as RetryableProviderError).providerPause).toBe(true)
      expect((error as Error).message).not.toContain("{")
    }
    const waiting = collect(second.stream({ ...request(), model: "another" }))
    await collect(other.stream(request()))
    await collect(unpaced.stream(request()))
    expect(calls).toBe(3)
    t.advance(19_999); await Promise.resolve()
    expect(calls).toBe(3)
    t.advance(1)
    await waiting
    expect(calls).toBe(4)
    expect(t.pending()).toBe(0)
  })

  test("only exact short-limit codes teach the pacer, never quota or unrelated failures", async () => {
    for (const [status, body, marked] of [
      [429, '{"code":"rate_limit_exceeded"}', true],
      [429, '{"code":"rate_limit_exceeded","type":"usage_limit_reached"}', false],
      [429, '{"code":"other"}', false], [429, 'invalid', false], [500, '{"code":"rate_limit_exceeded"}', false], [408, '{"code":"rate_limit_exceeded"}', false],
    ] as const) {
      const t = fakeClock(), pacer = createProviderPause(t.clock)
      const provider = createResponsesProvider({ id: "p", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }), pace: { pacer }, fetch: async () => new Response(body, { status }) })
      const request: ModelRequest = { system: "", messages: [], tools: [], signal: new AbortController().signal, retryAttempt: 2 }
      let caught: unknown
      try { for await (const _ of provider.stream(request)) {} } catch (error) { caught = error }
      expect(caught).toBeInstanceOf(Error)
      expect(caught instanceof RetryableProviderError && caught.providerPause).toBe(marked)
      if (marked) expect((caught as RetryableProviderError).retryAfterMs).toBe(2_000)
    }
  })

  test("waiting callbacks report a pause once and again only on extension", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    const signal = new AbortController().signal
    const ticket = await pacer.acquire("a", "normal", signal)
    pacer.limited(ticket, 20_000)
    const notices: Array<[string, number]> = []
    const waiting = pacer.acquire("a", "normal", signal, (kind, delay) => notices.push([kind, delay]))
    pacer.limited(ticket, 10_000)
    t.advance(1_000)
    pacer.limited(ticket, 30_000)
    expect(notices).toEqual([["pause", 20_000], ["pause", 30_000]])
    t.advance(30_000)
    await waiting
    expect(t.pending()).toBe(0)
  })

  test("a cancel ends a call whose login never answers, streaming or compacting", async () => {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    let calls = 0
    const provider = createResponsesProvider({ id: "chatgpt", model: "m", baseUrl: "https://chatgpt.com/backend-api/codex", headers: () => new Promise(() => {}), pace: { pacer }, fetch: async () => { calls++; return complete() } })
    const streaming = new AbortController(), compacting = new AbortController()
    const ended = Promise.all([
      collectEvents(provider.stream(requestFor(streaming.signal))),
      provider.compact!({ ...requestFor(compacting.signal), nativeContext: [] } as unknown as Parameters<NonNullable<typeof provider.compact>>[0]).then(() => "sent", () => "stopped"),
    ])
    await flush()
    streaming.abort(new Error("stop"))
    compacting.abort(new Error("stop"))
    expect(await Promise.race([ended, Bun.sleep(1_000).then(() => "hung")])).toEqual([[], "stopped"])
    expect(calls).toBe(0)
    expect(t.pending()).toBe(0)
  })

  test("parses retry headers with the existing validation and cap", () => {
    expect(retryAfter(new Response(null, { headers: { "retry-after-ms": "1200", "retry-after": "20" } }))).toBe(1_200)
    expect(retryAfter(new Response(null, { headers: { "retry-after": "20" } }))).toBe(20_000)
    expect(retryAfter(new Response(null, { headers: { "retry-after": new Date(Date.now() + 60_000).toUTCString() } }))).toBeGreaterThan(58_000)
    expect(retryAfter(new Response(null, { headers: { "retry-after": "invalid" } }))).toBeUndefined()
    expect(retryAfter(new Response(null, { headers: { "retry-after": "10000" } }))).toBe(600_000)
  })
})
