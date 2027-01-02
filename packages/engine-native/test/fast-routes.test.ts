import { expect, test } from "bun:test"
import { createApiProvider, createResponsesProvider, type ModelRequest } from "../src"

function route(id: "openai" | "chatgpt", reject?: string) {
  const bodies: string[] = []
  const fetch = async (_url: unknown, init: RequestInit) => {
    bodies.push(String(init.body))
    if (reject && bodies.length === 1) return Response.json({ error: { param: reject } }, { status: 400 })
    return new Response('data: {"type":"response.completed","response":{}}\n\n')
  }
  const common = { id, baseUrl: "https://proxy.invalid/v1", fastSettings: () => ({ fastGpt: true }) }
  const provider = id === "openai"
    ? createApiProvider({ provider: { ...common, type: "openai", apiKey: () => "fixture", keyRequired: true, models: [{ id: "gpt-test" }] }, fetch })
    : createResponsesProvider({ ...common, model: "gpt-test", systemAsDeveloper: true, headers: async () => ({}), fetch })
  let transforms = 0
  async function call(model: string, parameters?: ModelRequest["parameters"]) {
    const request: ModelRequest = { model, system: "test", messages: [{ role: "user", content: "hi" }], tools: [], signal: new AbortController().signal, cacheKey: "stable", ...(parameters ? { parameters } : {}), transformBody: async body => ({ ...body, serial: ++transforms }) }
    for await (const event of provider.stream(request)) void event
  }
  return { call, bodies, tiers: () => bodies.map(body => JSON.parse(body).service_tier) }
}

test("OpenAI proxy never sends priority to Claude or an unknown family", async () => {
  const r = route("openai")
  await r.call("claude-opus")
  await r.call("unknown", { service_tier: "priority" })
  await r.call("codex-mini")
  expect(r.tiers()).toEqual([undefined, undefined, "priority"])
})

for (const id of ["openai", "chatgpt"] as const) {
  test(`${id}: retry only the rejected tier and remember by model`, async () => {
    const r = route(id, "service_tier")
    await r.call("gpt-test")
    expect(r.bodies[1]).toBe(r.bodies[0]!.replace(',"service_tier":"priority"', ''))
    await r.call("gpt-test")
    await r.call("gpt-other")
    expect(r.tiers()).toEqual(["priority", undefined, undefined, "priority"])
  })
  test(`${id}: unrelated 400 propagates`, async () => {
    const r = route(id, "input")
    await expect(r.call("gpt-test")).rejects.toThrow("400")
    expect(r.bodies).toHaveLength(1)
  })
}

test("an explicit fast tier follows the same family rule as priority", async () => {
  const r = route("openai")
  await r.call("claude-opus", { service_tier: "fast" })
  await r.call("codex-mini", { service_tier: "fast" })
  expect(r.tiers()).toEqual([undefined, "priority"])
})

test("a 400 that only echoes service_tier while naming another parameter keeps priority on", async () => {
  const bodies: string[] = []
  const provider = createApiProvider({ provider: { id: "openai", type: "openai", baseUrl: "https://proxy.invalid/v1", apiKey: () => "fixture", keyRequired: true, models: [{ id: "gpt-test" }], fastSettings: () => ({ fastGpt: true }) }, fetch: async (_url: unknown, init: RequestInit) => {
    bodies.push(String(init.body))
    return Response.json({ error: { param: "input", message: "Invalid input" }, request: { service_tier: "priority" } }, { status: 400 })
  } })
  const stream = provider.stream({ model: "gpt-test", system: "test", messages: [{ role: "user", content: "hi" }], tools: [], signal: new AbortController().signal, cacheKey: "stable" })
  await expect((async () => { for await (const event of stream) void event })()).rejects.toThrow("400")
  expect(bodies).toHaveLength(1)
})

test("a 400 whose error is plain text and only the echo names service_tier keeps priority on", async () => {
  const bodies: string[] = []
  const provider = createApiProvider({ provider: { id: "openai", type: "openai", baseUrl: "https://proxy.invalid/v1", apiKey: () => "fixture", keyRequired: true, models: [{ id: "gpt-test" }], fastSettings: () => ({ fastGpt: true }) }, fetch: async (_url: unknown, init: RequestInit) => {
    bodies.push(String(init.body))
    return Response.json({ error: "Invalid input", request: { service_tier: "priority" } }, { status: 400 })
  } })
  const stream = provider.stream({ model: "gpt-test", system: "test", messages: [{ role: "user", content: "hi" }], tools: [], signal: new AbortController().signal, cacheKey: "stable" })
  await expect((async () => { for await (const event of stream) void event })()).rejects.toThrow("400")
  expect(bodies).toHaveLength(1)
})
