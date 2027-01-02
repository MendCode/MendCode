import { describe, expect, jest, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import path from "node:path"
import { TurnRetrying } from "@mendcode/protocol"
import { RetryableProviderError } from "../src/provider"
import { connectionError, createAnthropicProvider, createBedrockProvider, createChatCompletionsProvider, createChatgptAuth, createGeminiProvider, createNativeEngine, createProviderRouter, createResponsesProvider, isHostUnreachable, memoryHistory, type ModelProvider } from "../src"
import { createSessionActor } from "../../kernel/src/session-actor"
import { createHarness } from "../../kernel/test/helpers"
import { createTurnState } from "../../../apps/cli/src/view/turn-state"
import { renderWorkingRow } from "../../../apps/cli/src/view/working-row"

const settle = async () => { for (let i = 0; i < 300; i++) await Promise.resolve() }
const failure = (code: string) => Object.assign(new Error("connection failed"), { code })

function integration(provider: ModelProvider) {
  const h = createHarness()
  const sessionId = h.ids("session")
  const sleeps: Array<() => void> = []
  let wake: (() => void) | undefined
  const engine = createNativeEngine({ provider, tools: [], history: memoryHistory(), cwdFor: () => "/srv/app", system: () => "system", compactionPrompt: "summarize", continuationPrompt: "continue", sleep: async (ms) => new Promise<void>((resolve) => sleeps.push(() => { h.clock.advance(ms); resolve() })), watchWake: (onWake) => { wake = onWake; return () => { wake = undefined } }, clocks: { wall: () => h.clock.now(), mono: () => h.clock.now() } })
  const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine, sink: h.sink, ids: h.ids })
  const submit = () => actor.handle({ id: h.ids("command"), clientId: h.ids("client"), type: "user.submit", sessionId, text: "go", attachments: [] })
  const retries = () => h.events.filter((event) => event.type === "turn.retrying")
  const row = (width = 60) => {
    const state = createTurnState()
    for (const event of h.events) state.apply(event)
    return renderWorkingRow({ width, margin: 0, spinner: "*", phase: "Working", now: h.clock.now(), parts: [], ...(state.retry ? { retry: state.retry } : {}) }).map((span) => span.text).join("")
  }
  return { h, submit, sleeps, retries, row, wake: () => wake?.() }
}

const responses = (fetch: (url: string, init: RequestInit) => Promise<Response>) => createResponsesProvider({ id: "chatgpt", model: "test", baseUrl: "https://example.com/v1", headers: async () => ({}), fetch })

describe("offline evidence", () => {
  const partial = (id: string, data: string) => ({
    id, model: "test", baseUrl: "http://127.0.0.1:1234/v1beta", apiKey: () => "fixture",
    fetch: async () => new Response(new ReadableStream<Uint8Array>({ start(stream) {
      stream.enqueue(new TextEncoder().encode(`data: ${data}\n\n`))
      stream.close()
    } })),
  })

  for (const { name, provider } of [
    { name: "Anthropic", provider: createAnthropicProvider(partial("anthropic", '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}')) },
    { name: "Gemini", provider: createGeminiProvider(partial("google", '{"candidates":[{"content":{"parts":[{"text":"hello"}]}}]}')) },
    { name: "OpenAI", provider: createChatCompletionsProvider(partial("openai", '{"choices":[{"index":0,"delta":{"content":"hello"}}]}')) },
  ]) {
    test(`${name} clean EOF after partial text names the provider`, async () => {
      const run = integration(provider)
      await run.submit(); await settle()
      expect(run.retries()).toHaveLength(1)
      const text = run.h.events.findIndex((event) => event.type === "item.delta" && event.text === "hello")
      expect(text).toBeGreaterThanOrEqual(0)
      expect(text).toBeLessThan(run.h.events.findIndex((event) => event.type === "turn.retrying"))
      expect(run.retries()[0]).not.toHaveProperty("offlineSince")
      for (const width of [60, 120]) expect(run.row(width)).toBe(`* ${name} not answering · 0s  [retrying in 1s]`)
    })
  }

  const events = (...items: object[]) => items.map((item) => JSON.stringify(item)).join("\n\ndata: ")
  const search = { type: "web_search_call", id: "search" }
  const image = { type: "image_generation_call", id: "image" }
  const added = (item: typeof search) => ({ type: "response.output_item.added", item })
  const searched = { type: "response.output_item.done", item: { ...search, status: "completed" } }
  const text = { type: "response.output_text.delta", delta: "hello" }
  for (const [name, data] of Object.entries({ search: events(added(search)), image: events(added(image)), overlapping: events(added(search), added(image), searched) })) {
    test(`pending hosted ${name} keeps a generic retry`, async () => {
      const run = integration(responses(partial("chatgpt", data).fetch))
      await run.submit(); await settle()
      expect(run.retries()[0]?.message).toBe("chatgpt stream ended without completion")
    })
  }

  test("a finished hosted search does not mask a later text cut", async () => {
    const run = integration(responses(partial("chatgpt", events(added(search), searched, text)).fetch))
    await run.submit(); await settle()
    expect(run.row()).toContain("OpenAI not answering")
  })

  for (const stopped of [false, true]) {
    test(`Anthropic server tool at EOF: stopped=${stopped}`, async () => {
      const data = events(
        { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "search", name: "web_search" } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } },
        ...(stopped ? [{ type: "content_block_stop", index: 0 }] : []),
        { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hello" } },
      )
      const run = integration(createAnthropicProvider(partial("anthropic", data)))
      await run.submit(); await settle()
      expect(run.retries()[0]?.message).toBe(stopped ? "Anthropic is not answering" : "anthropic stream ended without completion")
    })
  }

  for (const { id, create, tool } of [
    { id: "chatgpt", create: (data: string) => responses(partial("chatgpt", data).fetch), tool: '{"type":"response.output_item.added","item":{"type":"function_call","id":"item","call_id":"call","name":"read"}}' },
    { id: "anthropic", create: (data: string) => createAnthropicProvider(partial("anthropic", data)), tool: '{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call","name":"read"}}' },
    { id: "openai", create: (data: string) => createChatCompletionsProvider(partial("openai", data)), tool: '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call","function":{"name":"read","arguments":"{"}}]}}]}' },
    { id: "google", create: (data: string) => createGeminiProvider(partial("google", data)), tool: '{"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{}}}]}}]}' },
  ]) {
    for (const [reason, data] of Object.entries({ malformed: "{", pendingTool: tool })) {
      test(`${id} ${reason} keeps a generic retry at EOF`, async () => {
        const run = integration(create(data))
        await run.submit(); await settle()
        expect(run.retries()[0]?.message).toBe(`${id} stream ended without completion`)
        expect(run.retries()[0]).not.toHaveProperty("offlineSince")
        expect(run.row()).toContain("Retrying")
      })
    }
  }

  test("wake overrides the adapter's abort label but keeps its retry delay", async () => {
    const run = integration({ id: "chatgpt", model: "test", async *stream(request) {
      await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }))
      throw new RetryableProviderError("connection reset", 4000, "network")
    } })
    await run.submit(); await settle()
    run.wake(); await settle()
    const event = TurnRetrying.parse(run.retries()[0])
    expect(event.offlineSince).toBe(event.at)
    expect(event.nextAt).toBe(event.at + 4000)
    expect(run.row()).toContain("Offline")
  })

  test("opening codes are evidence, ambiguous timeouts and resets are not", () => {
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ConnectionRefused", "FailedToOpenSocket", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"]) {
      expect(isHostUnreachable({ cause: { code } })).toBe(true)
      expect(isHostUnreachable({ code: "FETCH_ERROR", cause: { code } })).toBe(true)
      expect(connectionError("acme", failure(code))).toMatchObject({ hostUnreachable: true })
    }
    for (const code of ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT", "ConnectionClosed", "EPIPE", "UND_ERR_SOCKET"]) expect(isHostUnreachable({ code })).toBe(false)
  })

  test("silent and closed responses pass through provider, engine, actor and row", async () => {
    jest.useFakeTimers()
    try {
      for (const mode of ["silent", "reset", "clean"]) {
        let stream!: ReadableStreamDefaultController<Uint8Array>
        const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller } })
        const run = integration(responses(async () => new Response(body)))
        await run.submit(); await settle()
        stream.enqueue(new TextEncoder().encode(mode === "silent" ? 'data: {"type":"response.created","response":{}}\n\n' : 'data: {"type":"response.output_text.delta","delta":"hello"}\n\n'))
        await settle()
        if (mode === "silent") jest.advanceTimersByTime(120000)
        else if (mode === "clean") stream.close()
        else stream.error(failure("ECONNRESET"))
        await settle()
        expect(run.retries()).toHaveLength(1)
        const event = run.retries()[0]!
        expect(TurnRetrying.safeParse(event).success).toBe(true)
        expect(event).toMatchObject({ attempt: 1, message: "OpenAI is not answering", nextAt: event.at + 500 })
        expect(event).not.toHaveProperty("offlineSince")
        for (const width of [60, 120]) {
          expect(run.row(width)).toBe("* OpenAI not answering · 0s  [retrying in 1s]")
        }
      }
    } finally { jest.useRealTimers() }
  })

  test("a refusal or a connect timeout at one endpoint is not called offline", async () => {
    for (const code of ["ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]) {
      const run = integration(responses(async () => { throw failure(code) }))
      await run.submit(); await settle()
      expect(run.retries()[0]).not.toHaveProperty("offlineSince")
      expect(run.row()).toContain("OpenAI not answering")
    }
  })

  test("a DNS failure reaches the actor as offline", async () => {
    for (const code of ["ENOTFOUND"]) {
      const run = integration(responses(async () => { throw failure(code) }))
      await run.submit(); await settle()
      expect(run.retries()).toHaveLength(1)
      expect(run.retries()[0]).toMatchObject({ attempt: 1, offlineSince: run.retries()[0]!.at })
      expect(TurnRetrying.safeParse(run.retries()[0]).success).toBe(true)
      expect(run.row()).toContain("Offline")
    }
  })

  test("DNS followed by silence changes the label once per failure and preserves backoff", async () => {
    jest.useFakeTimers()
    try {
      let calls = 0
      let stream!: ReadableStreamDefaultController<Uint8Array>
      const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller } })
      const run = integration(responses(async () => { if (++calls === 1) throw failure("ENOTFOUND"); return new Response(body) }))
      await run.submit(); await settle()
      expect(run.row()).toContain("Offline")
      run.sleeps.shift()!(); await settle()
      stream.enqueue(new TextEncoder().encode('data: {"type":"response.created","response":{}}\n\n'))
      await settle(); jest.advanceTimersByTime(120000); await settle()
      expect(run.retries()).toHaveLength(2)
      expect(run.retries().map((e) => [e.attempt, e.nextAt - e.at])).toEqual([[1, 500], [2, 1000]])
      expect(run.retries()[1]).not.toHaveProperty("offlineSince")
      expect(run.row()).toContain("OpenAI not answering")
    } finally { jest.useRealTimers() }
  })

  test("a network-cut stream is unresponsive until the next DNS failure", async () => {
    let calls = 0
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller } })
    const run = integration(responses(async () => { if (++calls === 1) return new Response(body); throw failure("ENOTFOUND") }))
    await run.submit(); await settle()
    stream.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"hello"}\n\n'))
    await settle()
    stream.error(failure("ECONNRESET")); await settle()
    expect(run.retries()).toHaveLength(1)
    expect(run.retries()[0]).not.toHaveProperty("offlineSince")
    expect(run.row()).toContain("OpenAI not answering")
    expect(run.row()).not.toContain("Offline")
    run.sleeps.shift()!(); await settle()
    expect(run.retries()).toHaveLength(2)
    expect(run.retries()[1]).toHaveProperty("offlineSince")
    expect(run.row()).toContain("Offline")
  })

  test("Bedrock and OAuth preserve DNS evidence without exposing the error", async () => {
    const anthropic = createAnthropicProvider({ id: "anthropic", model: "test", baseUrl: "https://example.com", apiKey: () => "fixture", fetch: async () => { throw failure("ENOTFOUND") } })
    const shared = integration(anthropic)
    await shared.submit(); await settle()
    expect(shared.retries()[0]).toHaveProperty("offlineSince")
    const bedrock = createBedrockProvider({ provider: { id: "amazon-bedrock", type: "amazon-bedrock", baseUrl: "https://example.com", apiKey: () => "fixture", keyRequired: true, models: [{ id: "test" }] }, fetch: async () => { throw failure("ENOTFOUND") } })
    const a = integration(bedrock)
    await a.submit(); await settle()
    expect(a.retries()[0]).toHaveProperty("offlineSince")
    const dir = mkdtempSync(path.join(process.cwd(), ".offline-truth-"))
    try {
      const auth = createChatgptAuth({ dir, clientId: "fixture", issuer: "https://example.com", now: () => 100000, fetch: async () => { throw failure("ENOTFOUND") } })
      auth.setCredential({ access: "fixture-access", refresh: "fixture-refresh", accountId: "user", expires: 100000 })
      const b = integration(createResponsesProvider({ id: "chatgpt", model: "test", baseUrl: "https://example.com", headers: () => auth.headers(), fetch: async () => new Response() }))
      await b.submit(); await settle()
      expect(b.retries()[0]).toHaveProperty("offlineSince")
      auth.stop()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test("two sessions on a shared router do not mix their failure evidence", async () => {
    const slow = responses(async () => { throw failure("ECONNRESET") })
    const offline = responses(async () => { throw failure("ENOTFOUND") })
    let calls = 0
    const router = createProviderRouter({ fallback: { ...slow, async *stream(request) { if (++calls === 1) yield* offline.stream(request); else yield* slow.stream(request) } }, providers: {} })
    const a = integration(router), b = integration(router)
    await a.submit(); await settle(); await b.submit(); await settle()
    expect(a.row()).toContain("Offline")
    expect(b.row()).toContain("OpenAI not answering")
    expect(a.retries()).toHaveLength(1)
    expect(b.retries()).toHaveLength(1)
  })
})

test("the interface going down mid-answer is offline, not an unresponsive provider", async () => {
  for (const code of ["ENETDOWN", "ENETUNREACH"]) {
    const run = integration(createResponsesProvider({ id: "openai", model: "fake", baseUrl: "http://fake.local", headers: async () => ({}), fetch: async () => {
      let sent = false
      return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
        if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "hel" })}\n\n`)) }
        else controller.error(failure(code))
      } }))
    } }))
    await run.submit(); await settle()
    expect(run.retries()[0]).toMatchObject({ offlineSince: expect.any(Number) })
    expect(run.row()).toContain("Offline")
  }
})
