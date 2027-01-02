import { expect, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createProviderPause, type PauseClock } from "../src/provider-pause"
import { createResponsesProvider, retryAfter } from "../src/openai-responses"
import { RetryableProviderError, type ModelRequest } from "../src/provider"
import { createNativeEngine, memoryHistory } from "../src"
import { createIdFactory } from "@mendcode/protocol"
import type { EngineEvent } from "@mendcode/kernel"

const signal = new AbortController().signal
const request: ModelRequest = { system: "", messages: [], tools: [], signal }
const collect = async (stream: AsyncIterable<unknown>) => { for await (const _ of stream) {} }
const complete = () => new Response('data: {"type":"response.output_text.delta","delta":"done"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
const limited = () => new Response('{"code":"rate_limit_exceeded"}', { status: 429, headers: { "retry-after": "20" } })
const base = { id: "chatgpt", model: "m", baseUrl: "https://invalid.example", headers: async () => ({ "chatgpt-account-id": "a" }) }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
function fakeClock() {
  let now = 0, serial = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: PauseClock = {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++serial, { at: now + ms, fn })
      return serial as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout(id) { timers.delete(id as unknown as number) },
  }
  return { clock, timers, advance(ms: number) {
    now += ms
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn() }
  } }
}

test("cancelling a pause removes its timer and rolling the wall clock back cannot extend it", async () => {
  const t = fakeClock(), pacer = createProviderPause(t.clock), controller = new AbortController()
  const wall = spyOn(Date, "now").mockReturnValue(200_000)
  try {
    pacer.limited("a", 1000)
    const pending = pacer.wait("a", controller.signal)!
    expect(t.timers.size).toBe(1)
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(t.timers.size).toBe(0)
    wall.mockReturnValue(1); t.advance(1000)
    expect(pacer.wait("a", signal)).toBeUndefined()
  } finally { wall.mockRestore() }
})

test("shared Retry-After through two adapters: milliseconds, seconds, date, past date and absent", async () => {
  const wall = spyOn(Date, "now").mockReturnValue(1_000_000)
  try {
    for (const [name, value, delay] of [["retry-after-ms", "1300", 1300], ["retry-after", "3", 3000], ["retry-after", new Date(1_005_000).toUTCString(), 5000], ["retry-after", new Date(999_000).toUTCString(), 2000], ["", "", 2000]] as const) {
      const t = fakeClock(), pace = { pacer: createProviderPause(t.clock) }
      let calls = 0
      const make = () => createResponsesProvider({ ...base, pace, fetch: async () => ++calls === 1 ? new Response("slow", { status: 429, headers: name ? { [name]: value } : {} }) : complete() })
      await expect(collect(make().stream({ ...request, retryAttempt: 2 }))).rejects.toMatchObject({ providerPause: true })
      const next = collect(make().stream(request))
      await tick(); t.advance(delay - 1); await tick(); expect(calls).toBe(1)
      t.advance(251); await next; expect(calls).toBe(2)
    }
  } finally { wall.mockRestore() }
})

test("quota, 408, 500 and an unpaced quota probe never pause the active account", async () => {
  const main = readFileSync(new URL("../../daemon/src/main.ts", import.meta.url), "utf8")
  expect(main).toContain("routedProvider({ onResponseHeaders: onHeaders, pace: false })")
  expect(main.match(/input\.pace === false/g)).toHaveLength(2)
  for (const [status, body, probe] of [[429, "insufficient_quota", false], [408, "timeout", false], [500, "internal", false], [429, "slow", true]] as const) {
    const t = fakeClock(), pace = { pacer: createProviderPause(t.clock) }
    const first = createResponsesProvider({ ...base, ...(probe ? {} : { pace }), fetch: async () => new Response(body, { status }) })
    const error = await collect(first.stream(request)).catch(e => e)
    expect(error).toBeInstanceOf(Error)
    expect(error instanceof RetryableProviderError).toBe(body !== "insufficient_quota")
    const next = createResponsesProvider({ ...base, pace, fetch: async () => complete() })
    const sent = collect(next.stream(request)); await tick()
    expect(t.timers.size).toBe(0); await sent
  }
})

test("an open SSE response continues while other requests complete", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>, calls = 0
  const p = createResponsesProvider({ ...base, pace: { pacer: createProviderPause() }, fetch: async () => ++calls > 1 ? complete() : new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c } })) })
  const first = Array.fromAsync(p.stream(request))
  await tick(); await Promise.all([collect(p.stream(request)), collect(p.stream(request))])
  controller.enqueue(new TextEncoder().encode(await complete().text())); controller.close()
  expect(await first).toContainEqual({ type: "text", delta: "done" })
})

test("200 requests, compact and search fallback send directly without a 429", async () => {
  const t = fakeClock(), pacer = createProviderPause(t.clock)
  const bodies: string[] = []
  const provider = createResponsesProvider({ ...base, clientToolSearch: true, nativeCompaction: true, pace: { pacer }, fetch: async (url, init) => {
    bodies.push(String(init.body))
    if (url.endsWith("/compact")) return Response.json({ output: [{ type: "compaction", encrypted_content: "checkpoint" }] })
    if (bodies.length === 202) return new Response("unsupported", { status: 400 })
    return complete()
  } })
  const calls = Array.from({ length: 200 }, () => collect(provider.stream(request)))
  await tick()
  expect(bodies.length).toBe(200)
  await Promise.all(calls)
  await provider.compact!(request)
  await collect(provider.stream({ ...request, tools: [{ name: "tool_search", description: "find", parameters: { type: "object" } }] }))
  expect(JSON.parse(bodies[201]!).tools[0].type).toBe("tool_search")
  expect(JSON.parse(bodies[202]!).tools[0].name).toBe("mendcode_tool_search")
  expect(t.timers.size).toBe(0)
})

test("only affected callers scatter after the longest refusal; no learned rate or priority remains", async () => {
  const t = fakeClock(), pacer = createProviderPause(t.clock)
  pacer.limited("a", 1000)
  const logs: string[] = [], notices: number[] = []
  const waiting = Array.from({ length: 100 }, () => pacer.wait("a", signal, (_, delay) => {
    notices.push(delay); throw new Error("private detail")
  }, (line) => logs.push(line)))
  expect(pacer.wait("b", signal)).toBeUndefined()
  expect(new Set([...t.timers.values()].map(x => x.at)).size).toBeGreaterThan(1)
  expect(logs).toEqual(["[PROVIDER]: pause notice failed"])
  t.advance(500)
  pacer.limited("a", 2000)
  pacer.limited("a", 10)
  t.advance(800)
  expect(notices).toHaveLength(200)
  expect(t.timers.size).toBe(100)
  t.advance(1199)
  expect(t.timers.size).toBe(100)
  t.advance(251)
  await Promise.all(waiting)
  expect(t.timers.size).toBe(0)
  expect(pacer.wait("a", signal)).toBeUndefined()
})

test.each(["compact", "stream"])("%s 429 blocks only its account, not a probe; cancellation and broken observers are safe", async (route) => {
  const t = fakeClock(), pacer = createProviderPause(t.clock)
  let calls = 0
  const make = (account: string, probe = false) => createResponsesProvider({ ...base, nativeCompaction: true, headers: async () => ({ "chatgpt-account-id": account }),
    ...(probe ? {} : { pace: { pacer, log() { throw new Error("log") } } }),
    onResponseHeaders() { if (!probe) throw new Error("observer") }, fetch: async () => ++calls === 1 ? limited() : complete() })
  const first = make("a"), other = make("a")
  if (route === "compact") await expect(first.compact!(request)).rejects.toMatchObject({ status: 429 })
  else await expect(collect(first.stream(request))).rejects.toMatchObject({ providerPause: true })
  const controller = new AbortController()
  const cancelled = collect(other.stream({ ...request, signal: controller.signal, onProviderWait: () => controller.abort() }))
  const reason = await cancelled.catch((error: unknown) => error)
  expect(controller.signal.aborted).toBe(true)
  expect(reason).toBe(controller.signal.reason)
  const waiting = collect(other.stream(request))
  await collect(make("b").stream(request))
  await collect(make("a", true).stream(request))
  t.advance(19_999); await tick()
  expect(calls).toBe(3)
  t.advance(251); await waiting
  expect(calls).toBe(4)
  expect(t.timers.size).toBe(0)
})

test("the engine retries once after Retry-After even with a broken notice", async () => {
  const t = fakeClock(), pacer = createProviderPause(t.clock), ids = createIdFactory()
  let calls = 0
  const provider = createResponsesProvider({ ...base, pace: { pacer }, fetch: async () => ++calls === 1 ? limited() : complete() })
  const events: EngineEvent[] = []
  const engine = createNativeEngine({ provider, tools: [], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", sleep: async (ms) => t.advance(ms), clocks: { wall: t.clock.now, mono: t.clock.now }, watchWake: () => () => {} })
  expect(await engine.runTurn({ permissionMode: () => "ask", setPermissionMode: () => {}, sessionId: ids("session"), turnId: ids("turn"), text: "go", attachments: [], signal, newItemId: () => ids("item"), emit(event) { events.push(event); if (event.type === "retrying") throw new Error("private") }, ask: async () => ({ kind: "deny" }) })).toEqual({ status: "ok" })
  expect(calls).toBe(2)
  expect(t.clock.now()).toBeWithin(20_000, 20_251)
  expect(events.filter(e => e.type === "retrying")).toHaveLength(1)
  expect(events).toContainEqual(expect.objectContaining({ type: "item.delta", text: "done" }))
})

test("quota is terminal for HTTP and streamed failures; transient failures still retry", async () => {
  for (const response of [new Response(`${"x".repeat(501)} insufficient_quota`, { status: 429 }), new Response('data: {"type":"response.failed","response":{"error":{"code":"usage_limit_reached","message":"limit"}}}\n\n')]) {
    const provider = createResponsesProvider({ ...base, fetch: async () => response })
    const error = await collect(provider.stream(request)).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(RetryableProviderError)
    expect(String(error)).toMatch(/quota|usage limit/i)
  }
  const provider = createResponsesProvider({ ...base, pace: { pacer: createProviderPause() }, fetch: async () => new Response("slow", { status: 429 }) })
  await expect(collect(provider.stream(request))).rejects.toMatchObject({ providerPause: true })
})

test("a cancel ends a call whose login never answers, streaming or compacting", async () => {
  let calls = 0
  const provider = createResponsesProvider({ ...base, nativeCompaction: true, headers: () => new Promise(() => {}), pace: {}, fetch: async () => { calls++; return complete() } })
  const controller = new AbortController(), input = { ...request, signal: controller.signal }
  const ended = Promise.all([collect(provider.stream(input)), provider.compact!(input).catch(() => "stopped")])
  await tick(); controller.abort()
  expect(await ended).toEqual([undefined, "stopped"])
  expect(calls).toBe(0)
})

test("retry headers in ms, seconds and HTTP dates; invalid falls back", () => {
  expect(retryAfter(new Response(null, { status: 429, headers: { "retry-after": "900" } }))).toBe(900_000)
  expect(retryAfter(new Response(null, { status: 503, headers: { "retry-after": "900" } }))).toBe(600_000)
  expect(retryAfter(new Response(null, { headers: { "retry-after-ms": "1200", "retry-after": "20" } }))).toBe(1200)
  expect(retryAfter(new Response(null, { headers: { "retry-after": "20" } }))).toBe(20000)
  expect(retryAfter(new Response(null, { headers: { "retry-after": new Date(Date.now() + 60000).toUTCString() } }))).toBeGreaterThan(58000)
  expect(retryAfter(new Response(null, { headers: { "retry-after": "invalid" } }))).toBeUndefined()
})

test("a request held by its body hook while another one is limited waits at the send boundary", async () => {
  const t = fakeClock(), pace = { pacer: createProviderPause(t.clock) }
  let release!: () => void, calls = 0
  const held = new Promise<void>((resolve) => { release = resolve })
  const provider = createResponsesProvider({ ...base, pace, fetch: async () => ++calls === 1 ? limited() : complete() })
  const slow = collect(provider.stream({ ...request, transformBody: async (body) => { await held; return body } }))
  await tick()
  await expect(collect(provider.stream(request))).rejects.toMatchObject({ providerPause: true })
  release(); await tick(); expect(calls).toBe(1)
  t.advance(20_251); await slow
  expect(calls).toBe(2)
})

test.each(["stream", "compact"])("a queued %s reads the login when it leaves the pause", async (route) => {
  const t = fakeClock(), pacer = createProviderPause(t.clock)
  let login = "first", calls = 0
  const sent: (string | null)[] = []
  const provider = createResponsesProvider({ ...base, nativeCompaction: true, pace: { pacer }, headers: async () => ({ "chatgpt-account-id": "a", authorization: `Bearer ${login}` }), fetch: async (url, init) => {
    sent.push(new Headers(init.headers).get("authorization"))
    if (++calls === 1) return limited()
    return url.endsWith("/compact") ? Response.json({ output: [{ type: "compaction", encrypted_content: "checkpoint" }] }) : complete()
  } })
  await expect(collect(provider.stream(request))).rejects.toMatchObject({ providerPause: true })
  const queued = route === "compact" ? provider.compact!(request) : collect(provider.stream(request))
  await tick(); login = "second"; t.advance(20_251); await queued
  expect(sent).toEqual(["Bearer first", "Bearer second"])
})

test.each(["stream", "compact"])("a queued %s never carries one account's checkpoint to another", async (route) => {
  const t = fakeClock(), pacer = createProviderPause(t.clock)
  let account = "first", calls = 0
  const sent: (string | null)[] = []
  const provider = createResponsesProvider({ ...base, nativeCompaction: true, pace: { pacer, account: () => "one pause for both" }, headers: async () => ({ "chatgpt-account-id": account }), fetch: async (url, init) => {
    sent.push(new Headers(init.headers).get("chatgpt-account-id"))
    if (++calls === 1) return limited()
    return url.endsWith("/compact") ? Response.json({ output: [{ type: "compaction", encrypted_content: "checkpoint" }] }) : complete()
  } })
  const bound = { ...request, nativeContext: [{ type: "compaction", encrypted_content: "of the first account" }], nativeBinding: (await provider.nativeBinding!(undefined))! }
  await expect(collect(provider.stream(request))).rejects.toMatchObject({ providerPause: true })
  // The pause is this account's: the request waits behind it while the login changes.
  const queued = route === "compact" ? provider.compact!(bound) : collect(provider.stream(bound))
  const ended = queued.then(() => "sent", (error: Error) => error.message)
  await tick(); account = "second"; t.advance(20_251)
  expect(await ended).toContain("account changed")
  expect(sent).toEqual(["first"])
})

test("a pause reports the time it sleeps, scatter included", async () => {
  const random = spyOn(Math, "random").mockReturnValue(0.999)
  try {
    const t = fakeClock(), pacer = createProviderPause(t.clock)
    pacer.limited("a", 1000)
    const told: number[] = []
    const waiting = pacer.wait("a", signal, (_, ms) => told.push(ms))
    expect(told).toEqual([[...t.timers.values()][0]!.at])
    t.advance(told[0]!)
    await waiting
  } finally { random.mockRestore() }
})
