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
  const sent = () => bodies.at(-1).messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content)
  await engine.runTurn(copy)
  expect(sent()).toEqual(["", "", ""])
  await create().runTurn(next())
  expect(sent()).toEqual(["", "", ""])
  engine.forget?.(sessionId)
  await engine.runTurn(next())
  expect(sent()).toEqual(["", "", "", ""])
  expect(bodies).toHaveLength(6)
})

test("una copia de la conversación lleva también el razonamiento de sus respuestas", async () => {
  const bodies: any[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    if (bodies.length !== 2) return response(`estado${bodies.length}`)
    const chunk = (delta: object, finish_reason?: string) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`
    const call = { index: 0, id: "t", function: { name: "task", arguments: JSON.stringify({ description: "busca", prompt: "Busca", fork: true }) } }
    return new Response(`${chunk({ reasoning_content: "estado2" })}${chunk({ tool_calls: [call] }, "tool_calls")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
  } })
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [tool], subagents: true, cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 0, permissionPolicy: () => ({ features: { task_fork: true } }) })
  const first = turn({ text: "Hola" }).input
  await engine.runTurn(first)
  await engine.runTurn(turn({ text: "Lanza una copia", sessionId: first.sessionId }).input)
  expect(bodies).toHaveLength(4)
  const reasoning = (body: any) => body.messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content.match(/estado\d/)[0])
  expect(reasoning(bodies[2])).toEqual(["estado1"])
  expect(reasoning(bodies[3])).toEqual(["estado1", "estado2"])
})

test("un sub-agente dentro del turno no borra el razonamiento de quien lo lanzó", async () => {
  const bodies: any[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model, baseUrl, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    if (bodies.length > 1) return response(`estado${bodies.length}`)
    const chunk = (delta: object, finish_reason?: string) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`
    const call = { index: 0, id: "t", function: { name: "task", arguments: JSON.stringify({ description: "busca", prompt: "Busca" }) } }
    return new Response(`${chunk({ reasoning_content: "estado1" })}${chunk({ tool_calls: [call] }, "tool_calls")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
  } })
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [tool], subagents: true, cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 0 })
  await engine.runTurn(turn({ text: "Lanza uno" }).input)
  expect(bodies).toHaveLength(3)
  expect(bodies[1].messages.some((m: any) => m.role === "assistant")).toBe(false)
  expect(bodies[2].messages.filter((m: any) => m.role === "assistant").map((m: any) => m.reasoning_content)).toEqual(["estado1"])
})

test("un saludo que DeepSeek responde sin razonar no corta el siguiente mensaje", async () => {
  const bodies: any[] = []
  const provider = createChatCompletionsProvider({ id: "deepseek", model: "deepseek-flash", baseUrl, fetch: async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return new Response('data: {"choices":[{"delta":{"content":"Hello!"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } })
  } })
  const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [tool], cwdFor: () => "/srv/app", system: () => "", compactionPrompt: "Resume", retries: 0 })
  const { input } = turn({ text: "hello" })
  await engine.runTurn(input)
  const result = await engine.runTurn(turn({ text: "can you go to my sessions?", sessionId: input.sessionId }).input)
  expect(JSON.stringify(result)).not.toContain("[PROVIDER]")
  expect(bodies[1].messages.find((m: any) => m.role === "assistant")).toEqual({ role: "assistant", content: "Hello!", reasoning_content: "" })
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
  await collectAll(provider.stream({ ...prior, effort: "none" }))
  expect(bodies[2].thinking.type).toBe("disabled")
  expect(bodies[2].messages[0]).not.toHaveProperty("reasoning_content")
  let hookBody: unknown
  await collectAll(provider.stream({ ...prior, transformBody: async (body) => (hookBody = body) }))
  expect(JSON.stringify(hookBody)).not.toContain("opaco")
  expect(bodies[3].messages[0].reasoning_content).toBe("opaco ñ\n")
  await collectAll(provider.stream({ ...prior, model: "deepseek-v4-pro" }))
  expect(bodies[4].messages[0].reasoning_content).toBe("")
  await collectAll(provider.stream({ ...prior, transformBody: async (body) => ({ ...body, messages: [{ role: "system", content: "extra" }, ...(body.messages as object[])] }) }))
  expect(bodies[5].messages.map((m: any) => m.reasoning_content)).toEqual([undefined, ""])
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
