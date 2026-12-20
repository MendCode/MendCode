import { expect, test } from "bun:test"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { createApiProvider, createChatCompletionsProvider, createNativeEngine, memoryHistory, type ModelRequest } from "../src"
import { PROVIDER_PRESETS } from "../src/provider-presets"
import { collectAll } from "./fake-server"
import { turn } from "./harness"

const model = "deepseek-v4-flash"
const baseUrl = "https://example.com/v1"
const tool = defineTool({ name: "read", description: "Leer", permission: "read", args: z.object({}), execute: async () => ({ output: "resultado", title: "Leer", isError: false, truncated: false }) })
const request = (): ModelRequest => ({ system: "", messages: [], tools: [{ name: "read", description: "Leer", parameters: {} }], signal: new AbortController().signal })

function response(reason: string, call = false, complete = true) {
  const chunk = (delta: object, finish_reason?: string) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`
  const start = chunk({ reasoning_content: reason }) + chunk({ reasoning_content: " ñ\n" })
  const end = call ? chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "read", arguments: "{}" } }] }, "tool_calls") : chunk({ content: "listo" }, "stop")
  return new Response(start + (complete ? end + 'data: {"usage":{"prompt_tokens":8,"prompt_cache_hit_tokens":3}}\n\ndata: [DONE]\n\n' : ""), { headers: { "content-type": "text/event-stream" } })
}

test("la API de Flash usa el catálogo y continúa una herramienta con el razonamiento predeterminado", async () => {
  const preset = PROVIDER_PRESETS.deepseek!
  const bodies: any[] = []
  const provider = createApiProvider({ provider: { ...preset, id: "deepseek", baseUrl, apiKey: () => "synthetic", keyRequired: true }, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return response(`state${bodies.length}`, bodies.length === 1)
  } })
  for (const id of ["deepseek-flash", model, "deepseek-v4-pro"]) expect(provider.compactionLimits?.(id)?.contextWindow).toBe(1_000_000)
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [tool], cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 0 })
  const { input } = turn({ text: "Lee" })
  await engine.runTurn(input)
  await engine.runTurn(turn({ text: "Sigue", sessionId: input.sessionId }).input)
  expect(bodies[0].model).toBe("deepseek-flash")
  expect(bodies[1].messages).toContainEqual({ role: "tool", tool_call_id: "a", content: "resultado" })
  expect(bodies[2].messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content)).toEqual(["state1 ñ\n", "state2 ñ\n"])
})

test("DeepSeek conserva todas las respuestas solo en la sesión activa", async () => {
  expect(PROVIDER_PRESETS.deepseek!.models.map((entry) => entry.id)).toEqual(["deepseek-flash", "deepseek-chat", "deepseek-reasoner", model, "deepseek-v4-pro"])
  const bodies: any[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return response(`opaco${bodies.length}`, bodies.length === 1)
  } })
  const history = memoryHistory()
  const create = () => createNativeEngine({ provider, history, tools: [tool], cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 0 })
  const engine = create()
  const { input, events } = turn({ text: "Lee" })
  const sessionId = input.sessionId
  await engine.runTurn(input)
  const next = () => turn({ text: "Sigue", sessionId }).input
  await engine.runTurn(next())
  expect(bodies[1].messages).toContainEqual({ role: "tool", tool_call_id: "a", content: "resultado" })
  expect(bodies[2].messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content)).toEqual(["opaco1 ñ\n", "opaco2 ñ\n"])
  const stored = await history.load(sessionId)
  expect(JSON.stringify([stored, events])).not.toContain("opaco")
  const copy = turn({ text: "Otra" }).input
  await history.save(copy.sessionId, stored!)
  for (const result of [await engine.runTurn(copy), await create().runTurn(next())]) expect(JSON.stringify(result)).toContain("The earlier reasoning is missing")
  engine.forget?.(sessionId)
  expect(JSON.stringify(await engine.runTurn(next()))).toContain("start a new session")
  expect(bodies).toHaveLength(3)
})

test("DeepSeek reintenta antes de ejecutar una herramienta si se corta el flujo tras tool_calls", async () => {
  const bodies: any[] = []
  const executions: number[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    if (bodies.length === 1) {
      const partial = (await response("descartado", true).text()).split('data: {"usage"')[0]
      return new Response(partial + 'data: {"error":{"code":503,"message":"interrumpido"}}\n\n', { headers: { "content-type": "text/event-stream" } })
    }
    return response("completo", bodies.length === 2)
  } })
  const tracked = defineTool({ name: "read", description: "Leer", permission: "read", args: z.object({}), execute: async () => {
    executions.push(bodies.length)
    return { output: "resultado", title: "Leer", isError: false, truncated: false }
  } })
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [tracked], cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 1, sleep: async () => {} })
  await engine.runTurn(turn({ text: "Lee" }).input)
  expect(executions).toEqual([2])
  expect(bodies[2].messages.find((m: any) => m.role === "assistant").reasoning_content).toBe("completo ñ\n")
})

test("DeepSeek reconoce más de 8 MiB de razonamiento como progreso sin mostrarlo", async () => {
  const fragment = new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "x".repeat(65536) } }] })}\n\n`)
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, fetch: async () => new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < 129; i++) controller.enqueue(fragment)
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"listo"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
      controller.close()
    },
  }), { headers: { "content-type": "text/event-stream" } }) })
  const events = await collectAll(provider.stream(request()))
  expect(events.map((event) => event.type)).toEqual(["text", "reasoning_state", "finish"])
  expect(events[0]).toEqual({ type: "text", delta: "listo" })
})

test("DeepSeek separa intentos, modelos, caché y el modo sin razonamiento", async () => {
  const bodies: any[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, reasoningStyle: "deepseek", fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return bodies.length === 1 ? response("descartado", false, false) : response("opaco")
  } })
  await expect(collectAll(provider.stream(request()))).rejects.toThrow("without completion")
  const events = await collectAll(provider.stream({ ...request(), effort: "max" }))
  expect(bodies[1].thinking.type).toBe("enabled")
  expect(events.find((event) => event.type === "usage")).toMatchObject({ usage: { input: 5, cacheRead: 3 } })
  const reasoning = { provider: "deepseek", model, blocks: ["opaco ñ\n"] }
  expect(events).toContainEqual({ type: "reasoning_state", state: reasoning })
  const prior: ModelRequest = { ...request(), messages: [{ role: "assistant", content: "listo", toolCalls: [], reasoning }] }
  await expect(collectAll(provider.stream({ ...prior, model: "deepseek-v4-pro" }))).rejects.toThrow("The earlier reasoning is missing")
  await collectAll(provider.stream({ ...prior, effort: "none" }))
  expect(bodies[2].thinking.type).toBe("disabled")
  expect(bodies[2].messages[0]).not.toHaveProperty("reasoning_content")
  let hookBody: unknown
  await collectAll(provider.stream({ ...prior, transformBody: async (body) => (hookBody = body) }))
  expect(JSON.stringify(hookBody)).not.toContain("opaco")
  expect(bodies[3].messages[0].reasoning_content).toBe("opaco ñ\n")
  const aborted = await collectAll(provider.stream({ ...request(), signal: AbortSignal.abort() }))
  expect(aborted.some((event) => event.type === "reasoning_state")).toBe(false)
})

for (const status of [401, 403]) test(`DeepSeek oculta la clave al rechazar el acceso (${status})`, async () => {
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, apiKey: () => "valor-sintetico", fetch: async () => new Response("valor-sintetico razonamiento-opaco", { status }) })
  const reasoning = { provider: "deepseek", model, blocks: ["razonamiento-opaco"] }
  const error = await collectAll(provider.stream({ ...request(), messages: [{ role: "assistant", content: "listo", toolCalls: [], reasoning }] })).catch(String)
  expect(String(error)).toContain("[AUTH]")
  expect(String(error)).not.toContain("valor-sintetico")
  expect(String(error)).not.toContain("razonamiento-opaco")
})
