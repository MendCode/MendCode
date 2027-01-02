import { describe, expect, test } from "bun:test"
import { CHATGPT_PLAN_ROUTE, createApiProvider, createResponsesProvider, type ModelEvent, type ModelRequest, type ResolvedProvider } from "../src"

function sse(events: unknown[]) {
  const bytes = new TextEncoder().encode(events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join(""))
  return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
}
const done = () => new Response(sse([{ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed", response: {} }]), { status: 200 })
const request = (parameters?: ModelRequest["parameters"]): ModelRequest => ({ system: "be brief", messages: [{ role: "user", content: "hi" }], tools: [], ...(parameters ? { parameters } : {}), signal: new AbortController().signal })
async function drain(stream: AsyncIterable<ModelEvent>) { for await (const _ of stream) void _ }

function responses(tier: () => "priority" | undefined) {
  const bodies: Array<Record<string, unknown>> = []
  const provider = createResponsesProvider({
    id: "openai", model: "gpt-test", baseUrl: "https://api.example/v1/", headers: async () => ({ authorization: "Bearer t" }), serviceTier: tier,
    fetch: async (_url, init) => { bodies.push(JSON.parse(String(init.body))); return done() },
  })
  return { provider, bodies }
}

describe("fast service tier (/fast)", () => {
  test("plan: reuse the single 400 retry, retain the transformed body, share refusals with auxiliary providers", async () => {
    const bodies: Record<string, unknown>[] = [], warnings: string[] = []
    const make = () => createResponsesProvider({ ...CHATGPT_PLAN_ROUTE, id: "chatgpt", model: "gpt-a", headers: async () => ({}), fastSettings: () => ({ fastGpt: true }),
      allowsPriority: model => !warnings.includes(model), tierRejected: model => warnings.push(model),
      fetch: async (_, init) => {
        const body = JSON.parse(String(init.body)); bodies.push(body)
        return body.model === "gpt-a" && body.service_tier ? Response.json({ error: { param: "service_tier" } }, { status: 400 }) : done()
      } })
    await drain(make().stream(request()))
    await drain(make().stream(request()))
    await drain(make().stream({ ...request(), model: "gpt-b" }))
    expect(bodies.map(b => b.service_tier)).toEqual(["priority", undefined, undefined, "priority"])
    const retried: Record<string, unknown> = { ...bodies[1], service_tier: "priority" }
    expect(retried).toEqual(bodies[0]!)
    expect(warnings).toEqual(["gpt-a"])
  })

  test("plan: no extra retry for unrelated or generic 400s", async () => {
    const generic = { status: 400, error: { message: "Bad Request", type: null, param: null, code: null } }
    for (const errors of [[{ error: { param: "input" } }], [generic, { error: { param: "service_tier" } }], [{ error: { param: "service_tier" } }, generic]]) {
      let calls = 0
      const provider = createResponsesProvider({ ...CHATGPT_PLAN_ROUTE, id: "chatgpt", model: "gpt-a", headers: async () => ({}), tierRejected() {},
        fetch: async () => Response.json(errors[calls++] ?? {}, { status: 400 }) })
      await expect(drain(provider.stream({ ...request(), fast: true }))).rejects.toThrow("400")
      expect(calls).toBe(errors.length)
    }
  })
  test("plan: a 400 without an error that only echoes the request keeps priority", async () => {
    let calls = 0
    const warnings: string[] = []
    const provider = createResponsesProvider({ ...CHATGPT_PLAN_ROUTE, id: "chatgpt", model: "gpt-a", headers: async () => ({}), tierRejected: model => warnings.push(model),
      fetch: async () => { calls++; return Response.json({ message: "Invalid input", request: { service_tier: "priority" } }, { status: 400 }) } })
    await expect(drain(provider.stream({ ...request(), fast: true }))).rejects.toThrow("400")
    expect([calls, warnings]).toEqual([1, []])
  })
  test("plan: a refused explicit tier is retried without it and does not turn fast off", async () => {
    const tiers: unknown[] = [], warnings: string[] = []
    const provider = createResponsesProvider({ ...CHATGPT_PLAN_ROUTE, id: "chatgpt", model: "gpt-a", headers: async () => ({}), tierRejected: model => warnings.push(model),
      fetch: async (_, init) => {
        const tier = JSON.parse(String(init.body)).service_tier; tiers.push(tier)
        return tier === "flex" ? Response.json({ error: { param: "service_tier" } }, { status: 400 }) : done()
      } })
    await drain(provider.stream(request({ service_tier: "flex" })))
    await drain(provider.stream({ ...request(), fast: true }))
    expect(tiers).toEqual(["flex", undefined, "priority"])
    expect(warnings).toEqual([])
  })

  test("global GPT wins over a variant and local off; a receipt is not a promise", async () => {
    let fastGpt = true
    const tiers: unknown[] = []
    const provider = createResponsesProvider({ id: "chatgpt", model: "gpt-test", baseUrl: "https://api.example/v1", headers: async () => ({}), fastSettings: () => ({ fastGpt }),
      fetch: async (_, init) => {
        expect(JSON.parse(String(init.body)).service_tier).toBe(fastGpt ? "priority" : "flex")
        return new Response(sse([{ type: "response.completed", response: { usage: { input_tokens: 1 }, ...(fastGpt ? { service_tier: "default" } : {}) } }]))
      } })
    const invoke = async () => { for await (const e of provider.stream({ ...request({ service_tier: "flex" }), fast: false })) if (e.type === "usage") tiers.push(e.usage.tiers) }
    await invoke()
    fastGpt = false
    await invoke()
    expect(tiers).toEqual([["priority", "default"], ["flex", null]])
  })
  test("priority adds service_tier to the Responses body, read on every request", async () => {
    let tier: "priority" | undefined
    const { provider, bodies } = responses(() => tier)
    await drain(provider.stream(request()))
    tier = "priority"
    await drain(provider.stream(request()))
    tier = undefined
    await drain(provider.stream(request()))
    expect(bodies.map((body) => body.service_tier)).toEqual([undefined, "priority", undefined])
  })

  test("the session's own fast wins over the setting both ways", async () => {
    const off = responses(() => "priority")
    await drain(off.provider.stream({ ...request(), fast: false }))
    const on = responses(() => undefined)
    await drain(on.provider.stream({ ...request(), fast: true }))
    expect([off.bodies[0]!.service_tier, on.bodies[0]!.service_tier]).toEqual([undefined, "priority"])
  })

  test("an explicit service_tier parameter wins over the toggle", async () => {
    const { provider, bodies } = responses(() => "priority")
    await drain(provider.stream(request({ service_tier: "flex" })))
    expect(bodies[0]!.service_tier).toBe("flex")
  })

  test("the API-key OpenAI provider forwards the toggle", async () => {
    const bodies: Array<Record<string, unknown>> = []
    let tier: "priority" | undefined = "priority"
    const resolved: ResolvedProvider = { id: "openai", type: "openai", baseUrl: "https://api.example/v1", apiKey: () => "sk-test-fixture-000000000000", keyRequired: true, models: [{ id: "gpt-test" }], serviceTier: () => tier }
    const provider = createApiProvider({ provider: resolved, fetch: async (_url, init) => { bodies.push(JSON.parse(String(init.body))); return done() } })
    await drain(provider.stream({ ...request(), model: "gpt-test" }))
    tier = undefined
    await drain(provider.stream({ ...request(), model: "gpt-test" }))
    expect(bodies.map((body) => body.service_tier)).toEqual(["priority", undefined])
  })
})
