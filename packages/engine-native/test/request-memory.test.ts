import { expect, test } from "bun:test"
import { mkdtempSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createNativeEngine, createResponsesProvider, memoryHistory, type ModelRequest } from "../src"
import { RetryableProviderError } from "../src/provider"
import { createPrefixPool, prepareRequest } from "../src/request-memory"
import { createProviderRouter } from "../src/provider-router"
import { createApiProvider } from "../src/provider-factory"
import { createIdFactory } from "@mendcode/protocol"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import type { TurnInput } from "@mendcode/kernel"
import { postStream } from "../src/provider-http"
import { idleWatchdog } from "../src/openai-responses"
import { createChatCompletionsProvider } from "../src/openai-compatible"
import { createAnthropicProvider } from "../src/anthropic-messages"

const complete = () => new Response('data: {"type":"response.completed","response":{}}\n\n')
const answer = () => new Response('data: {"type":"response.output_text.delta","delta":"done"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
const example = { id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}) }
const ids = createIdFactory()
const turn = (text: string): TurnInput => ({
  sessionId: ids("session"), turnId: ids("turn"), text, attachments: [], signal: new AbortController().signal,
  permissionMode: () => "ask", setPermissionMode: () => {}, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }),
})
const request = (): ModelRequest => ({ system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal })
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function consume(stream: AsyncIterable<unknown>) {
  for await (const _event of stream) { /* consume */ }
}

test("a fixed request matches bytes captured from the base revision", async () => {
  let body: BodyInit | null | undefined
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async (_url, init) => { body = init.body; return complete() } })
  await consume(provider.stream({ system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal }))
  expect(body).toBe('{"model":"example","instructions":"system","input":[{"role":"user","content":[{"type":"input_text","text":"hello"}]}],"tools":[],"tool_choice":"auto","parallel_tool_calls":true,"stream":true,"store":false}')
})

test("tool conversation preserves the recorded wire bytes and route", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const provider = createResponsesProvider({
    id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}),
    fetch: async (url, init) => { calls.push({ url, init }); return complete() },
  })
  const request: ModelRequest = {
    system: "Instrucción ñ", messages: [{ role: "user", content: 'hola "mundo"' }],
    tools: [{ name: "read", description: "leer", parameters: { type: "object", properties: { path: { type: "string" } } } }],
    cacheKey: "route", signal: new AbortController().signal,
  }
  await consume(provider.stream(request))
  request.messages.push({ role: "assistant", content: "", toolCalls: [{ callId: "one", name: "read", args: { path: "/srv/app" } }] }, { role: "tool", callId: "one", name: "read", output: "sí", isError: false })
  await consume(provider.stream(request))
  expect(calls.map(({ url, init }) => [url, init.method, (init.headers as Record<string, string>).session_id, init.body])).toEqual([
    ["https://example.com/v1/responses", "POST", "route", '{"model":"example","instructions":"Instrucción ñ","input":[{"role":"user","content":[{"type":"input_text","text":"hola \\"mundo\\""}]}],"tools":[{"type":"function","name":"read","description":"leer","parameters":{"type":"object","properties":{"path":{"type":"string"}}},"strict":false}],"tool_choice":"auto","parallel_tool_calls":true,"stream":true,"store":false,"prompt_cache_key":"route"}'],
    ["https://example.com/v1/responses", "POST", "route", '{"model":"example","instructions":"Instrucción ñ","input":[{"role":"user","content":[{"type":"input_text","text":"hola \\"mundo\\""}]},{"type":"function_call","call_id":"one","name":"read","arguments":"{\\"path\\":\\"/srv/app\\"}"},{"type":"function_call_output","call_id":"one","output":"sí"}],"tools":[{"type":"function","name":"read","description":"leer","parameters":{"type":"object","properties":{"path":{"type":"string"}}},"strict":false}],"tool_choice":"auto","parallel_tool_calls":true,"stream":true,"store":false,"prompt_cache_key":"route"}'],
  ])
})

test("a network retry sends identical bytes and routing", async () => {
  const calls: Array<{ body: BodyInit | null | undefined; route: string }> = []
  const provider = createResponsesProvider({
    id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}),
    fetch: async (_url, init) => {
      calls.push({ body: init.body, route: (init.headers as Record<string, string>).session_id! })
      if (calls.length === 1) throw new Error("ECONNRESET")
      return complete()
    },
  })
  const request: ModelRequest = { system: "same", messages: [{ role: "user", content: "hola ñ" }], tools: [], cacheKey: "route", signal: new AbortController().signal }
  await expect(consume(provider.stream(request))).rejects.toThrow()
  await consume(provider.stream(request))
  expect(calls).toHaveLength(2)
  expect(calls[0]).toEqual(calls[1])
})

test("equal detached definitions share immutable nested data", () => {
  const pool = createPrefixPool()
  const tools = [{ name: "read", description: "read", parameters: { type: "object", properties: { path: { type: "string" } } } }]
  const first = pool.intern("system", tools)
  const second = pool.intern("system", structuredClone(tools))
  expect(second).toBe(first)
  expect(second.tools).toBe(first.tools)
  expect(second.tools[0]!.parameters).toBe(first.tools[0]!.parameters)
  expect(Object.isFrozen(first.tools[0]!.parameters.properties)).toBe(true)
  expect(Object.isFrozen(tools[0]!.parameters)).toBe(false)
  expect(pool.intern("other", tools)).not.toBe(first)
  expect(pool.intern("system", [{ ...tools[0]!, description: "other" }])).not.toBe(first)
})

test("prefix pooling bypasses ambiguous values without calling getters, toJSON or proxy traps", () => {
  const pool = createPrefixPool()
  const sparse: unknown[] = Array(1)
  Object.assign(sparse, { hiddenData: "other" })
  const make = (value: unknown) => [{ name: "read", description: "read", parameters: { value } }]
  const first = pool.intern("system", make([null]))
  expect(pool.intern("system", make([null]))).toBe(first)
  let reads = 0
  const proxy = new Proxy([null], { getPrototypeOf() { reads++; return Array.prototype }, get() { reads++; return null } })
  const cycle: unknown[] = []
  cycle.push(cycle)
  for (const value of [sparse, Array(1), proxy, new Proxy([null], {}), cycle, [undefined], { extra: undefined }, { [Symbol()]: 1 },
    Object.defineProperty({}, "hidden", { value: 1 }), { get path() { reads++; return "path" } }, { toJSON() { reads++; return [null] } }, NaN, Infinity, -0]) {
    const tools = make(value)
    const original = pool.intern("system", tools)
    expect(original.tools === tools).toBe(true)
    expect(pool.intern("system", tools) === original).toBe(false)
    expect(original === first).toBe(false)
  }
  expect(reads).toBe(0)
  expect(pool.intern("system", make({ a: 1, b: 2 }))).not.toBe(pool.intern("system", make({ b: 2, a: 1 })))
  expect(pool.intern("system", [])).not.toBe(first)
})

test("hook receives mutable schema and preparation precedes authentication", async () => {
  const order: string[] = [], sent: string[] = []
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => { order.push("auth"); return {} }, fetch: async (_url, init) => { sent.push(String(init.body)); return complete() } })
  const schema = Object.freeze({ type: "object", properties: Object.freeze({ path: Object.freeze({ type: "string" }) }) })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [{ name: "read", description: "read", parameters: schema }], signal: new AbortController().signal, transformBody: async (body) => {
    order.push("hook")
    const tools = body.tools as Array<{ parameters: { properties: { path: { type: string } } } }>
    tools[0]!.parameters.properties.path.type = "number"
    return body
  }, cacheKeyForBody: () => { order.push("route"); return "key" } }
  await consume(provider.stream(request))
  expect(order).toEqual(["hook", "route", "auth"])
  expect(sent[0]).toContain('"type":"number"')
  expect(schema.properties.path.type).toBe("string")
})

for (const adapter of ["chat", "anthropic"] as const) test(`native request hooks can edit pooled schemas for ${adapter} without changing the next call`, async () => {
  const sent: string[] = []
  const fetch = async (_url: string, init: RequestInit) => {
    sent.push(String(init.body))
    return new Response(adapter === "chat" ? 'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' : 'data: {"type":"message_stop"}\n\n')
  }
  const provider = adapter === "chat"
    ? createChatCompletionsProvider({ id: "example", model: "example", baseUrl: example.baseUrl, fetch })
    : createAnthropicProvider({ id: "anthropic", model: "example", baseUrl: example.baseUrl, apiKey: () => "test-key", fetch })
  const edited = turn("edit"), ordinary = turn("ordinary")
  const tool = defineTool({ name: "read", description: "read", permission: "read", args: z.object({ path: z.string() }), execute: async () => ({ output: "ok", title: "read", truncated: false, isError: false }) })
  const engine = createNativeEngine({ provider, tools: [tool], history: memoryHistory(), cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", hooks: {
    has: (name) => name === "request.before",
    requestBody: async ({ sessionId, body }) => {
      if (sessionId === edited.sessionId) {
        type Schema = { properties: { path: { type: string } } }
        const tools = body.tools as Array<{ function?: { parameters: Schema }; input_schema?: Schema }>
        const schema = adapter === "chat" ? tools[0]!.function!.parameters : tools[0]!.input_schema!
        schema.properties.path.type = "number"
      }
      return body
    },
  } })
  expect(await engine.runTurn(edited)).toEqual({ status: "ok" })
  expect(await engine.runTurn(ordinary)).toEqual({ status: "ok" })
  expect(sent).toHaveLength(2)
  expect(sent[0]).toContain('"path":{"type":"number"')
  expect(sent[1]).toContain('"path":{"type":"string"')
})

test("model conversion failure happens before fetch and is not a network error", async () => {
  let calls = 0
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async () => { calls++; return complete() } })
  await expect(consume(provider.stream({ system: "system", messages: [], tools: [], signal: new AbortController().signal, transformBody: async (body) => ({ ...body, model: { toString: 1, valueOf: 2 } }) }))).rejects.toThrow()
  expect(calls).toBe(0)
  const error = await consume(provider.stream({ ...request(), transformBody: async (body) => ({ ...body, model: { toString: 1, valueOf: 2 } }) })).catch((error) => error)
  expect(error).toBeInstanceOf(TypeError)
  expect(error).not.toBeInstanceOf(RetryableProviderError)
  expect(calls).toBe(0)
})

test("independent calls can dispatch while headers are held", async () => {
  const pending: Array<(response: Response) => void> = []
  const provider = createResponsesProvider({
    id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}),
    fetch: () => new Promise<Response>((resolve) => { pending.push(resolve) }),
  })
  const calls = Array.from({ length: 4 }, (_, index) => consume(provider.stream({
    system: "system", messages: [{ role: "user", content: `${index}:${"x".repeat(100_000)}` }], tools: [], signal: new AbortController().signal,
  })))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(pending).toHaveLength(4)
  for (const resolve of pending) resolve(complete())
  await Promise.all(calls)
})

test("synchronous preparation starts directly, even reentrantly, without waiting for a global permit", async () => {
  const signal = new AbortController().signal
  const order: string[] = []
  const done = prepareRequest(signal, () => {
    void prepareRequest(signal, () => order.push("inner"))
    order.push("outer")
  })
  expect(order).toEqual(["inner", "outer"])
  await done
  await expect(prepareRequest(AbortSignal.abort(), () => order.push("cancelled"))).rejects.toThrow()
  expect(order).toHaveLength(2)
})

test("two concurrent native agents share their effective frozen tools", async () => {
  const seen: ModelRequest[] = []
  const resume: Array<() => void> = []
  const provider = {
    id: "example", model: "example",
    async *stream(request: ModelRequest) {
      seen.push(request)
      await new Promise<void>((resolve) => resume.push(resolve))
      yield { type: "finish" as const, reason: "stop" as const }
    },
  }
  const tool = defineTool({ name: "read", description: "read", permission: "read", args: z.object({ path: z.string() }), execute: async () => ({ output: "ok", title: "read", truncated: false, isError: false }) })
  const engine = createNativeEngine({ provider, tools: [tool], history: memoryHistory(), cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize" })
  const ids = createIdFactory()
  const turn = (): TurnInput => ({ sessionId: ids("session"), turnId: ids("turn"), text: "hello", attachments: [], signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode: () => {}, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }) })
  const calls = [engine.runTurn(turn()), engine.runTurn(turn())]
  for (let i = 0; i < 20 && seen.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(seen).toHaveLength(2)
  expect(seen[0]!.tools).toBe(seen[1]!.tools)
  expect(seen[0]!.tools[0]!.parameters).toBe(seen[1]!.tools[0]!.parameters)
  expect(Object.isFrozen(seen[0]!.tools[0]!.parameters)).toBe(true)
  for (const resolve of resume) resolve()
  await Promise.all(calls)
})

test("simultaneous identical model images share expansion and drop it before headers", async () => {
  const ready = Promise.withResolvers<void>(), end = Promise.withResolvers<void>()
  let reads = 0, sent = 0
  const images: WeakRef<object>[] = []
  const p = createResponsesProvider({ ...example, id: "chatgpt", fetch: async () => {
    if (++sent === 2) ready.resolve()
    await end.promise; return answer()
  } })
  const engine = createNativeEngine({ provider: { ...p, stream(req) {
    const m = req.messages[0]!
    if (m.role === "user") images.push(new WeakRef(m.images!))
    return p.stream(req)
  } }, history: memoryHistory(), tools: [], system: () => "sys", cwdFor: () => "/repo", compactionPrompt: "summary", modelImage: async () => {
    reads++; await tick(); return { bytes: Buffer.alloc(100_000), mime: "image/webp" }
  } })
  const calls = [1, 2].map(() => engine.runTurn({ ...turn("image"), attachments: [{ sha256: "a".repeat(64), bytes: 120_000, mime: "image/png" }] }))
  await ready.promise
  try {
    for (let i = 0; i < 4; i++) { await tick(); Bun.gc(true) }
    expect(images.map(r => !r.deref())).toEqual([true, true])
    expect(reads).toBe(1)
  } finally { end.resolve(); await Promise.all(calls) }
})

test("prepared bodies and request carriers can be collected before headers", async () => {
  const refs: WeakRef<object>[] = []
  const pending: Array<(response: Response) => void> = []
  const fakeFetch = (_url: string, init: RequestInit) => {
    expect(typeof init.body).toBe("string")
    refs.push(new WeakRef(init))
    return new Promise<Response>((resolve) => pending.push(resolve))
  }
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: fakeFetch })
  const calls: Promise<unknown>[] = []
  for (let i = 0; i < 3; i++) {
    calls.push(consume(provider.stream({ system: "system", messages: [{ role: "user", content: `${i}${"x".repeat(100_000)}` }], tools: [], signal: new AbortController().signal, transformBody: async (body) => { refs.push(new WeakRef(body), new WeakRef(body.input as object)); return body } })))
  }
  const watchdog = idleWatchdog(new AbortController().signal, 0)
  function startPost() {
    const body = { data: "y".repeat(100_000) }
    refs.push(new WeakRef(body))
    return postStream({ providerId: "example", url: "https://example.com", headers: {}, body, doFetch: fakeFetch, watchdog })
  }
  calls.push(startPost())
  for (let i = 0; i < 20 && pending.length < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(pending).toHaveLength(4)
  for (let i = 0; i < 4; i++) { await new Promise((resolve) => setTimeout(resolve, 0)); Bun.gc(true) }
  expect(refs.map((ref) => ref.deref())).toEqual(refs.map(() => undefined))
  for (const resolve of pending) resolve(complete())
  await Promise.all(calls)
  watchdog.dispose()
})

test("a Chat Completions call lets go of its messages and body while it waits for the answer", async () => {
  const refs: WeakRef<object>[] = []
  let pending: ((response: Response) => void) | undefined
  const provider = createChatCompletionsProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", apiKey: () => "fixture", fetch: () => new Promise<Response>((resolve) => { pending = resolve }) })
  function start() {
    const message = { role: "user" as const, content: "x".repeat(100_000) }
    refs.push(new WeakRef(message))
    return consume(provider.stream({ system: "system", messages: [message], tools: [], signal: new AbortController().signal, transformBody: async (body) => { const copy = { ...body }; refs.push(new WeakRef(copy)); return copy } }))
  }
  const call = start()
  for (let i = 0; i < 20 && !pending; i++) await tick()
  for (let i = 0; i < 4; i++) { await tick(); Bun.gc(true) }
  expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined])
  pending!(new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
  await call
})

test("a stalled hook does not delay another request", async () => {
  let releaseFirst: (() => void) | undefined
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async () => complete() })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal }
  const stalled = consume(provider.stream({ ...request, transformBody: async (body) => { await new Promise<void>((resolve) => { releaseFirst = resolve }); return body } }))
  for (let i = 0; i < 20 && !releaseFirst; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(releaseFirst).toBeDefined()
  await consume(provider.stream(request))
  releaseFirst!()
  await stalled
})

test("cancelling a pending hook ends its request and leaves admission free", async () => {
  const controller = new AbortController()
  let started = false, calls = 0
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async () => { calls++; return complete() } })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: controller.signal }
  const running = consume(provider.stream({ ...request, transformBody: async () => { started = true; return await new Promise<undefined>(() => {}) } }))
  for (let i = 0; i < 20 && !started; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toBe(true)
  controller.abort()
  const result = await Promise.race([running.then(() => "cancelled"), new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 200))])
  expect(result).toBe("cancelled")
  await consume(provider.stream({ ...request, signal: new AbortController().signal }))
  expect(calls).toBe(1)
})

test("a hook can reenter the same provider", async () => {
  let calls = 0
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async () => { calls++; return complete() } })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal }
  await consume(provider.stream({ ...request, transformBody: async (body) => { await consume(provider.stream(request)); return body } }))
  expect(calls).toBe(2)
})

test("native engine rebuilds identical bytes after a network failure", async () => {
  const bodies: string[] = []
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async (_url, init) => {
    bodies.push(String(init.body))
    if (bodies.length === 1) throw new Error("ECONNRESET")
    return new Response('data: {"type":"response.output_text.delta","delta":"done"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
  } })
  const history = memoryHistory()
  const engine = createNativeEngine({ provider, tools: [], history, cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", sleep: async () => {} })
  const ids = createIdFactory()
  const input: TurnInput = { sessionId: ids("session"), turnId: ids("turn"), text: "hello ñ", attachments: [], signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode: () => {}, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }) }
  expect(await engine.runTurn(input)).toEqual({ status: "ok" })
  expect(bodies).toHaveLength(2)
  expect(bodies[0]).toBe(bodies[1])
  expect((await history.load(input.sessionId))?.filter((message) => message.role === "assistant")).toHaveLength(1)
})

test("abort after dispatch does not block native compaction or later calls", async () => {
  const controller = new AbortController()
  let started: (() => void) | undefined
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", nativeCompaction: true, headers: async () => ({}), fetch: async (url, init) => {
    if (url.endsWith("/compact")) return new Response(JSON.stringify({ output: [{ type: "compaction", encrypted_content: "checkpoint" }] }))
    if (init.signal === controller.signal) throw new Error("unexpected signal")
    if (!started) return await new Promise<Response>((_resolve, reject) => {
      started = () => reject(new Error("aborted"))
      init.signal?.addEventListener("abort", started, { once: true })
    })
    return complete()
  } })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: controller.signal }
  const running = consume(provider.stream(request))
  for (let i = 0; i < 20 && !started; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toBeDefined()
  controller.abort()
  await running
  const compact = await provider.compact!({ ...request, signal: new AbortController().signal })
  expect(compact.output).toEqual([{ type: "compaction", encrypted_content: "checkpoint" }])
  await consume(provider.stream({ ...request, signal: new AbortController().signal }))
})

test("admission is available after failures and cancellation", async () => {
  let mode = "success"
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: () => {
    if (mode === "throw") throw new Error("throw")
    if (mode === "reject") return Promise.reject(new Error("reject"))
    return Promise.resolve(complete())
  } })
  const request: ModelRequest = { system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal }
  for (mode of ["success", "throw", "reject"]) {
    if (mode === "success") await consume(provider.stream(request))
    else await expect(consume(provider.stream(request))).rejects.toThrow()
  }
  const controller = new AbortController()
  mode = "success"
  const waiting = consume(provider.stream({ ...request, signal: controller.signal }))
  controller.abort()
  await waiting
  await consume(provider.stream(request))
})

test("prepared Responses bodies are collectible during an open event stream", async () => {
  const refs: WeakRef<object>[] = []
  let close: (() => void) | undefined
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async (_url, init) => {
    refs.push(new WeakRef(init))
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { close = () => { controller.enqueue(new TextEncoder().encode('data: {"type":"response.completed","response":{}}\n\n')); controller.close() } } }))
  } })
  const running = consume(provider.stream({ system: "system", messages: [{ role: "user", content: "hello" }], tools: [], signal: new AbortController().signal, transformBody: async (body) => { refs.push(new WeakRef(body), new WeakRef(body.input as object)); return body } }))
  for (let i = 0; i < 20 && !close; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(close).toBeDefined()
  for (let i = 0; i < 4; i++) { await new Promise((resolve) => setTimeout(resolve, 0)); Bun.gc(true) }
  expect(refs.map((ref) => ref.deref())).toEqual(refs.map(() => undefined))
  close!()
  await running
})

test("without hooks only one request is being built and serialized at a time", async () => {
  let active = 0, peak = 0, calls = 0
  const provider = createResponsesProvider({ ...example, takesImages: () => { active++; peak = Math.max(peak, active); return true }, fetch: async (_url, init) => {
    expect(typeof init.body).toBe("string")
    calls++
    return complete()
  } })
  await Promise.all(Array.from({ length: 20 }, (_, i) => consume(provider.stream({
    system: "system", messages: [{ role: "user", content: `${i}:${"x".repeat(100_000)}` }], tools: [], signal: new AbortController().signal,
    nativeContext: [{ toJSON() { active--; return { type: "compaction" } } }],
  }))))
  expect(calls).toBe(20)
  expect(peak).toBe(1)
  expect(active).toBe(0)
})

test("a steered turn remains available for subsequent compaction", async () => {
  const ids = createIdFactory()
  const history = memoryHistory()
  let resume: (() => void) | undefined
  let queued = false, calls = 0
  const provider = { id: "example", model: "example", async *stream(_request: ModelRequest) {
    calls++
    if (calls === 1) await new Promise<void>((resolve) => { resume = resolve })
    yield { type: "text" as const, delta: calls === 3 ? "summary" : "answer" }
    yield { type: "finish" as const, reason: "stop" as const }
  } }
  const engine = createNativeEngine({ provider, tools: [], history, cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", compaction: () => ({ tail_turns: 0 }) })
  const input: TurnInput = { sessionId: ids("session"), turnId: ids("turn"), text: "start", attachments: [], signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode: () => {}, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }), takeQueued: async () => { if (!queued) return undefined; queued = false; return { text: "steer", attachments: [] } } }
  const running = engine.runTurn(input)
  for (let i = 0; i < 20 && !resume; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  expect(resume).toBeDefined()
  queued = true
  resume!()
  expect(await running).toEqual({ status: "ok" })
  expect((await history.load(input.sessionId))?.some((message) => message.role === "user" && message.content === "steer")).toBe(true)
  expect(await engine.compact(input)).toMatchObject({ compacted: true })
})

test("a complete native turn executes a tool and sends its result", async () => {
  const bodies: string[] = []
  let executions = 0
  const provider = createResponsesProvider({ id: "example", model: "example", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch: async (_url, init) => {
    bodies.push(String(init.body))
    if (bodies.length === 1) return new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"one","name":"echo","arguments":"{\\"text\\":\\"hello\\"}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n')
    return complete()
  } })
  const tool = defineTool({ name: "echo", description: "echo text", permission: "read", args: z.object({ text: z.string() }), execute: async ({ text }) => { executions++; return { output: `echo ${text}`, title: "echo", truncated: false, isError: false } } })
  const engine = createNativeEngine({ provider, tools: [tool], history: memoryHistory(), cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize" })
  const ids = createIdFactory()
  const input: TurnInput = { sessionId: ids("session"), turnId: ids("turn"), text: "hello", attachments: [], signal: new AbortController().signal, permissionMode: () => "ask", setPermissionMode: () => {}, newItemId: () => ids("item"), emit: () => {}, ask: async () => ({ kind: "deny" }) }
  expect(await engine.runTurn(input)).toEqual({ status: "ok" })
  expect(executions).toBe(1)
  expect(bodies).toHaveLength(2)
  expect(JSON.parse(bodies[1]!).input.at(-1)).toMatchObject({ type: "function_call_output", call_id: "one", output: "echo hello" })
})

test("a prefix checks schema order and evicts old keys", () => {
  const pool = createPrefixPool()
  const schema = { properties: { path: {}, limit: {} } }
  const read = { name: "read", description: "read", parameters: schema }
  const first = pool.intern("system", [read])
  expect(pool.intern("system", [read])).toBe(first)
  expect(first.tools[0]!.parameters.properties).toEqual({ path: {}, limit: {} })
  expect(Object.isFrozen(schema)).toBe(false)
  const reversed = { ...read, parameters: { properties: { limit: {}, path: {} } } }
  expect(pool.intern("system", [reversed])).not.toBe(first)
  expect(pool.intern("system", [read, reversed])).not.toBe(pool.intern("system", [reversed, read]))
  for (let i = 0; i < 256; i++) pool.intern(`other ${i}`, [])
  expect(pool.intern("system", [read])).not.toBe(first)
})

test("concurrent native sessions isolate hook edits, tool allowlists, routes and persisted history", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "request-memory-"))
  const history = memoryHistory()
  const edited = turn("edit"), ordinary = turn("ordinary"), restricted = turn("restricted")
  const bodies = new Map<string, string>()
  const unblock = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const provider = createResponsesProvider({ ...example, fetch: async (_url, init) => {
    bodies.set(new Headers(init.headers).get("session_id")!, String(init.body))
    return answer()
  } })
  const tool = defineTool({ name: "read", description: "read", permission: "read", args: z.object({ path: z.string() }), execute: async () => ({ output: "ok", title: "read", truncated: false, isError: false }) })
  const engine = createNativeEngine({ provider, tools: [tool], history, cwdFor: () => cwd, system: () => "system", compactionPrompt: "summarize",
    runLimits: (session) => ({ tools: session === restricted.sessionId ? [] : ["read"] }),
    hooks: {
      has: (name) => name === "request.before" || name === "tool.definition",
      definition: async ({ description, parameters }) => ({ description, parameters }),
      requestBody: async ({ sessionId, body }) => {
        if (sessionId === edited.sessionId) {
          const tools = body.tools as Array<{ name: string; parameters: { properties: { path: { type: string } } } }>
          tools.find((tool) => tool.name === "read")!.parameters.properties.path.type = "number"
          const input = body.input as Array<{ content: Array<{ text: string }> }>
          input[0]!.content[0]!.text = "wire only"
          entered.resolve()
          await unblock.promise
        }
        return body
      },
    },
  })
  const running = engine.runTurn(edited)
  try {
    await entered.promise
    expect(await Promise.all([engine.runTurn(ordinary), engine.runTurn(restricted)])).toEqual([{ status: "ok" }, { status: "ok" }])
    expect(bodies.size).toBe(2)
    expect(bodies.get(ordinary.sessionId)).toContain('"path":{"type":"string"')
    expect(bodies.get(restricted.sessionId)).not.toContain('"name":"read"')
  } finally {
    unblock.resolve()
    await running
    rmdirSync(cwd)
  }
  expect(await running).toEqual({ status: "ok" })
  expect(bodies.get(edited.sessionId)).toContain('"path":{"type":"number"')
  expect(bodies.get(edited.sessionId)).toContain("wire only")
  for (const input of [edited, ordinary, restricted]) {
    expect(JSON.parse(bodies.get(input.sessionId)!).prompt_cache_key).toBe(input.sessionId)
    expect(await history.load(input.sessionId)).toMatchObject([{ role: "user", content: input.text }, { role: "assistant", content: "done" }])
  }
})

test("an adapter can drop the engine projection and resolved images while retaining the trace callback", async () => {
  const refs: WeakRef<object>[] = []
  const history = memoryHistory()
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  let trace: ModelRequest["transformBody"], imageCount: number | undefined
  async function* events() {
    started.resolve()
    await resume.promise
    yield { type: "usage" as const, usage: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }
    yield { type: "text" as const, delta: "done" }
    yield { type: "finish" as const, reason: "stop" as const }
  }
  const provider = { id: "example", model: "example", stream(model: ModelRequest) {
    trace = model.transformBody
    const user = model.messages[0]!
    if (user.role !== "user" || !user.images?.length) throw new Error("expected an expanded image")
    refs.push(new WeakRef(model), new WeakRef(model.messages), new WeakRef(user.images))
    return events()
  } }
  const engine = createNativeEngine({ provider, history, tools: [], cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize",
    readBlob: async () => new Uint8Array(100_000), promptPrefixTrace: () => {},
    hooks: { has: (name) => name === "context", context: async ({ messages }) => { refs.push(new WeakRef(messages)); return messages } },
  })
  const input = turn("image")
  input.attachments = [{ mime: "image/png", bytes: 100_000, sha256: "a".repeat(64) }]
  input.emit = (event) => { if (event.type === "usage") imageCount = event.profile?.imageCount }
  const running = engine.runTurn(input)
  await started.promise
  try {
    expect(trace).toBeDefined()
    for (let i = 0; i < 4; i++) { await tick(); Bun.gc(true) }
    expect(refs.map((ref) => ref.deref() === undefined)).toEqual([true, true, true, true])
    expect(await trace!({ input: [] })).toEqual({ input: [] })
  } finally { resume.resolve() }
  expect(await running).toEqual({ status: "ok" })
  expect(imageCount).toBe(1)
  expect((await history.load(input.sessionId))?.[0]).toEqual({ role: "user", content: "image", attachments: input.attachments })
})

test("deferred search edits reach the wire; failed fallback does not poison this session or the next", async () => {
  const tools = createPrefixPool().intern("system", [
    { name: "tool_search", description: "find", parameters: {} },
    { name: "read", description: "read", parameters: { properties: { path: { type: "string" } } } },
  ]).tools
  const sent: string[] = []
  const provider = createResponsesProvider({ ...example, clientToolSearch: true, fetch: async (_url, init) => {
    sent.push(String(init.body))
    const status = [400, 422, 422][sent.length - 1] ?? 200
    return status === 200 ? answer() : new Response("refused", { status })
  } })
  const search: ModelRequest = { ...request(), tools, conversationId: "first", messages: [
    { role: "assistant", content: "", toolCalls: [{ name: "tool_search", callId: "one", args: { query: "read" } }] },
    { role: "tool", name: "tool_search", callId: "one", output: "found", isError: false, discoveredTools: ["read"] },
  ], transformBody: async (body) => {
    const input = body.input as Array<{ type: string; tools: Array<{ parameters: { properties: { path: { type: string } } } }> }>
    const deferred = input.find((item) => item.type === "tool_search_output")
    if (deferred) deferred.tools[0]!.parameters.properties.path.type = "number"
    return body
  } }
  await expect(consume(provider.stream(search))).rejects.toThrow("422")
  await consume(provider.stream(search))
  await consume(provider.stream(search))
  await consume(provider.stream({ ...search, conversationId: "second" }))
  expect(sent.map((body) => body.includes('"type":"tool_search_output"'))).toEqual([true, false, true, false, false, true])
  expect(sent.map((body) => body.includes('"path":{"type":"number"'))).toEqual([true, false, true, false, false, true])
  expect(sent[1]).toContain('"name":"mendcode_tool_search"')
  expect(sent[1]).toContain('"path":{"type":"string"')
  expect(tools[1]!.parameters.properties).toEqual({ path: { type: "string" } })
})

test("only final bytes survive login, with or without a hook", async () => {
  const auth = Promise.withResolvers<void>()
  const refs: WeakRef<object>[] = []
  const orders = Array.from({ length: 20 }, () => [] as string[])
  const calls = orders.map((order, i) => {
    let route = `before-${i}`
    const provider = createResponsesProvider({ ...example, id: "openai", model: "gpt-6-sol",
      takesImages: () => { order.push("build"); return true }, serviceTier: () => route.startsWith("before") ? "priority" : undefined,
      headers: async () => { order.push("auth"); route = "after"; await auth.promise; return {} },
      fetch: async (_url, init) => {
        order.push("fetch")
        expect(new Headers(init.headers).get("session_id")).toBe(`before-${i}`)
        expect(JSON.parse(String(init.body))).toMatchObject({ service_tier: "priority", prompt_cache_key: `before-${i}` })
        return complete()
      },
    })
    return consume(provider.stream({ ...request(), messages: [{ role: "user", content: `${i}:${"x".repeat(100_000)}` }],
      ...(i % 2 ? { transformBody: async (body: Record<string, unknown>) => body } : {}),
      nativeContext: [{ toJSON() { order.push("serialize"); return { type: "compaction" } } }], cacheKeyForBody: (body) => {
      order.push("route")
      refs.push(new WeakRef(body), new WeakRef(body.input as object))
      return route
    } }))
  })
  try {
    await tick()
    for (const order of orders) expect(order).toEqual(["build", "route", "serialize", "auth"])
    for (let i = 0; i < 4; i++) { await tick(); Bun.gc(true) }
    expect(refs).toHaveLength(40)
    expect(refs.filter((ref) => ref.deref())).toHaveLength(0)
  } finally { auth.resolve() }
  await Promise.all(calls)
  for (const order of orders) expect(order).toEqual(["build", "route", "serialize", "auth", "fetch"])
})

for (const hook of [false, true]) test(`login cannot change the routed tool arguments (hook: ${hook})`, async () => {
  const args = { query: "original" }
  let sent: RequestInit | undefined
  const provider = createResponsesProvider({ ...example, clientToolSearch: true,
    headers: async () => { args.query = "changed"; return {} },
    fetch: async (_url, init) => { sent = init; return complete() },
  })
  await consume(provider.stream({ ...request(), tools: [{ name: "tool_search", description: "find", parameters: {} }],
    messages: [{ role: "assistant", content: "", toolCalls: [{ callId: "one", name: "tool_search", args }] }],
    ...(hook ? { transformBody: async (body: Record<string, unknown>) => body } : {}),
    cacheKeyForBody: (body) => (body.input as Array<{ arguments: typeof args }>)[0]!.arguments.query,
  }))
  expect(args.query).toBe("changed")
  expect(new Headers(sent?.headers).get("session_id")).toBe("original")
  expect(sent?.body).toBe('{"model":"example","instructions":"system","input":[{"type":"tool_search_call","call_id":"one","execution":"client","arguments":{"query":"original"},"status":"completed"}],"tools":[{"type":"tool_search","execution":"client","description":"find","parameters":{}}],"tool_choice":"auto","parallel_tool_calls":true,"stream":true,"store":false,"prompt_cache_key":"original"}')
})

test("a hook sees original non-schema values with their toJSON method", async () => {
  const item = { toJSON: () => ({ type: "compaction", encrypted_content: "checkpoint" }) }
  let sent: string | undefined
  const provider = createResponsesProvider({ ...example, fetch: async (_url, init) => { sent = String(init.body); return complete() } })
  await consume(provider.stream({ ...request(), nativeContext: [item], transformBody: async (body) => {
    expect((body.input as unknown[])[0]).toBe(item)
    return body
  } }))
  expect(sent).toContain('"encrypted_content":"checkpoint"')
})

test("an already aborted request neither builds nor blocks its neighbor", async () => {
  const controller = new AbortController()
  let builds = 0, posts = 0
  const provider = createResponsesProvider({ ...example, takesImages: () => { builds++; return true }, fetch: async () => { posts++; return complete() } })
  controller.abort()
  const cancelled = consume(provider.stream({ ...request(), signal: controller.signal }))
  const neighbor = consume(provider.stream({ ...request(), transformBody: async (body) => body }))
  await cancelled
  await neighbor
  expect(builds).toBe(1)
  expect(posts).toBe(1)
})

test("serialization, build, hook and login failures release admission and retain their error boundaries", async () => {
  let posts = 0, logins = 0
  const provider = createResponsesProvider({ ...example, headers: async () => { logins++; return {} }, fetch: async () => { posts++; return complete() } })
  const fail = new Error("preparation rejected")
  await expect(consume(provider.stream({ ...request(), transformBody: async () => { throw fail } }))).rejects.toBe(fail)
  expect(logins).toBe(0)
  await expect(consume(provider.stream({ ...request(), cacheKeyForBody: () => { throw fail } }))).rejects.toBe(fail)
  expect(logins).toBe(0)
  const badAuth = createResponsesProvider({ ...example, headers: async () => { throw fail } })
  await expect(consume(badAuth.stream(request()))).rejects.toBe(fail)
  const circular: Record<string, unknown> = {}
  circular.self = circular
  await expect(consume(provider.stream({ ...request(), transformBody: async (body) => ({ ...body, circular }) }))).rejects.toBeInstanceOf(RetryableProviderError)
  expect(logins).toBe(0)
  const watchdog = idleWatchdog(new AbortController().signal, 0)
  try {
    await expect(postStream({ providerId: "example", url: example.baseUrl, headers: {}, body: circular, watchdog, doFetch: async () => { posts++; return complete() } })).rejects.toBeInstanceOf(RetryableProviderError)
  } finally { watchdog.dispose() }
  expect(posts).toBe(0)
  await consume(provider.stream(request()))
  expect(posts).toBe(1)
})

test("a network retry executes one tool and saves one ordered result and final answer", async () => {
  const calls: Array<{ body: string; route: string | null }> = []
  let executions = 0
  const provider = createResponsesProvider({ ...example, fetch: async (url, init) => {
    if (init.method === "HEAD") return new Response()
    expect(url).toBe("https://example.com/v1/responses")
    expect(init.method).toBe("POST")
    calls.push({ body: String(init.body), route: new Headers(init.headers).get("session_id") })
    if (calls.length === 1) throw new Error("ECONNRESET")
    if (calls.length === 2) return new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"one","name":"echo","arguments":"{}"}}\n\ndata: {"type":"response.completed","response":{}}\n\n')
    return answer()
  } })
  const history = memoryHistory(), input = turn('say "sí"')
  const tool = defineTool({ name: "echo", description: "echo", permission: "read", args: z.object({}), execute: async () => {
    executions++
    return { output: "sí", title: "echo", truncated: false, isError: false }
  } })
  const engine = createNativeEngine({ provider, history, tools: [tool], cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", sleep: async () => {}, retries: 1,
    hooks: { has: (name) => name === "request.before", requestBody: async ({ body }) => ({ ...body, model: "overridden" }) },
  })
  expect(await engine.runTurn(input)).toEqual({ status: "ok" })
  expect(calls).toHaveLength(3)
  expect(calls[0]).toEqual(calls[1])
  for (const call of calls) {
    expect(call.route).toBe(input.sessionId)
    expect(JSON.parse(call.body)).toMatchObject({ model: "overridden", prompt_cache_key: input.sessionId })
  }
  expect(JSON.parse(calls[2]!.body).tools).toEqual(JSON.parse(calls[0]!.body).tools)
  expect(JSON.parse(calls[2]!.body).input.slice(-2)).toMatchObject([{ type: "function_call", call_id: "one" }, { type: "function_call_output", call_id: "one", output: "sí" }])
  expect(executions).toBe(1)
  expect(await history.load(input.sessionId)).toMatchObject([
    { role: "user", content: input.text }, { role: "assistant", toolCalls: [{ callId: "one", name: "echo" }] },
    { role: "tool", callId: "one", output: "sí" }, { role: "assistant", content: "done" },
  ])
})

test("a partial answer resumes with one continuation and no repeated text in history", async () => {
  const bodies: string[] = []
  const provider = createResponsesProvider({ ...example, fetch: async (_url, init) => {
    bodies.push(String(init.body))
    if (bodies.length === 1) return new Response('data: {"type":"response.output_text.delta","delta":"a partial answer"}\n\n')
    return new Response('data: {"type":"response.output_text.delta","delta":"partial answer continued"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
  } })
  const history = memoryHistory(), input = turn("hello")
  const engine = createNativeEngine({ provider, history, tools: [], cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", continuationPrompt: "continue", sleep: async () => {}, retries: 1 })
  expect(await engine.runTurn(input)).toEqual({ status: "ok" })
  expect(bodies).toHaveLength(2)
  expect(JSON.parse(bodies[1]!).input.slice(-2)).toMatchObject([{ role: "assistant", content: [{ text: "a partial answer" }] }, { role: "user", content: [{ text: "continue" }] }])
  expect(await history.load(input.sessionId)).toMatchObject([{ role: "user", content: "hello" }, { role: "assistant", content: "a partial answer continued" }])
})

test("cache off preserves native input, transformed model and exact bytes without a route", async () => {
  let sent: RequestInit | undefined
  const provider = createResponsesProvider({ ...example, fetch: async (_url, init) => { sent = init; return complete() } })
  await consume(provider.stream({ ...request(), cacheMode: "off", cacheKey: "ignored", cacheKeyForBody: () => "ignored",
    nativeContext: [{ type: "compaction", encrypted_content: "checkpoint" }], transformBody: async (body) => ({ ...body, model: "other", prompt_cache_key: "removed" }),
  }))
  expect(new Headers(sent?.headers).has("session_id")).toBe(false)
  expect(sent?.body).toBe('{"model":"other","instructions":"system","input":[{"type":"compaction","encrypted_content":"checkpoint"},{"role":"user","content":[{"type":"input_text","text":"hello"}]}],"tools":[],"tool_choice":"auto","parallel_tool_calls":true,"stream":true,"store":false}')
})

for (const discovery of [false, true]) for (const via of ["adapter", "router", "api key"]) test(`the Responses adapter drops the request and its history while the answer streams (client search: ${discovery}, through: ${via})`, async () => {
  const end = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  const refs: WeakRef<object>[] = []
  const fetch = async () => new Response(new ReadableStream<Uint8Array>({ async start(controller) {
    controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"part"}\n\n'))
    await end.promise
    controller.enqueue(new TextEncoder().encode(await answer().text())); controller.close()
  } }))
  const adapter = createResponsesProvider({ ...example, clientToolSearch: discovery, fetch })
  const provider = via === "router" ? createProviderRouter({ fallback: adapter, providers: {} })
    : via === "api key" ? createApiProvider({ provider: { id: "openai", type: "openai", baseUrl: example.baseUrl, apiKey: () => "sk-test-fixture-000000000000", keyRequired: true, models: [{ id: "example" }] }, fetch })
    : adapter
  // Built inside a function of its own, so nothing here keeps the request but the adapter.
  const open = () => {
    const message = { role: "user" as const, content: "x".repeat(100_000) }
    const model: ModelRequest = { system: "system", messages: [message], tools: discovery ? [{ name: "tool_search", description: "find", parameters: {} }] : [], signal: new AbortController().signal }
    refs.push(new WeakRef(model), new WeakRef(model.messages), new WeakRef(message))
    return provider.stream(model)[Symbol.asyncIterator]()
  }
  const stream = open()
  const first = stream.next().then(() => started.resolve())
  await started.promise; await first
  // A collection may miss an object the machine's stack still points at; one that is really held never goes.
  for (let i = 0; i < 40 && refs.some((ref) => ref.deref()); i++) { await tick(); Bun.gc(true) }
  expect(refs.map((ref) => ref.deref() === undefined)).toEqual([true, true, true])
  end.resolve()
  while (!(await stream.next()).done) {}
})

test("a converted image is dropped after the request it was prepared for, not when the turn ends", async () => {
  const held = Promise.withResolvers<void>(), second = Promise.withResolvers<void>()
  const refs: WeakRef<object>[] = []
  let calls = 0
  const provider = { id: "anthropic", model: "example", async *stream(model: ModelRequest) {
    const user = model.messages[0]!
    if (user.role !== "user" || !user.images?.length) throw new Error("expected an expanded image")
    if (++calls === 1) {
      refs.push(new WeakRef(user.images[0]!))
      yield { type: "tool_call" as const, call: { callId: "one", name: "missing", args: {} } }
    } else {
      second.resolve()
      await held.promise
      yield { type: "text" as const, delta: "done" }
    }
    yield { type: "finish" as const, reason: "stop" as const }
  } }
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [], cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize",
    readBlob: async () => new Uint8Array(100_000), modelImage: async () => ({ bytes: new Uint8Array(50_000), mime: "image/webp" }) })
  const running = engine.runTurn({ ...turn("image"), attachments: [{ mime: "image/png", bytes: 100_000, sha256: "a".repeat(64) }] })
  await second.promise
  try {
    for (let i = 0; i < 4; i++) { await tick(); Bun.gc(true) }
    expect(refs.map((ref) => ref.deref() === undefined)).toEqual([true])
  } finally { held.resolve() }
  expect(await running).toEqual({ status: "ok" })
})
