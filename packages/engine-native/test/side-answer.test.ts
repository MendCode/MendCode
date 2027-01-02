import { describe, expect, test } from "bun:test"
import { z } from "zod"
import type { SideQuestion } from "@mendcode/kernel"
import { defineTool } from "@mendcode/tools"
import { createNativeEngine, createResponsesProvider, memoryHistory, type ModelEvent, type ModelProvider, type ModelRequest } from "../src"
import { callTool, echoTool, ids, stop, turn } from "./harness"

const usage = (input: number, cacheRead: number): ModelEvent => ({ type: "usage", usage: { input, output: 10, reasoning: 0, cacheRead, cacheWrite: 0 } })

/** A turn held in its first tool while a question is asked about it. */
async function paused(options: { before?: ModelEvent; first?: ModelEvent; aside: ModelEvent[]; again?: ModelEvent[]; hosted?: true; fails?: true }) {
  let release!: () => void
  let running!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const started = new Promise<void>((resolve) => { running = resolve })
  let runs = 0
  const wait = defineTool({ name: "wait", description: "wait", permission: "read", args: z.object({}), execute: async () => { runs++; running(); await gate; return { output: "waited", truncated: false, title: "wait", isError: false } } })
  const main = [...(options.before ? [[options.before, ...callTool("echo", { text: "a" })]] : []), [...(options.first ? [options.first] : []), ...callTool("wait", {})], stop("finished")]
  const requests: ModelRequest[] = []
  const asides: ModelRequest[] = []
  const provider: ModelProvider = {
    id: "scripted", model: "script-1",
    ...(options.hosted ? { cacheBinding: async () => ({ provider: "openai", model: "script-1", endpoint: "https://api.openai.com/v1", auth: "api" as const, transport: "responses" as const, account: "a" }) } : {}),
    async *stream(request) {
      const last = request.messages.at(-1) as { role: string; content?: unknown }
      const aside = last.role === "user" && String(last.content).startsWith("how is it going?")
      ;(aside ? asides : requests).push({ ...request, messages: structuredClone(request.messages) })
      if (aside && options.fails && asides.length > 1) throw new Error("offline")
      yield* aside ? (asides.length > 1 && options.again) || options.aside : main.shift()!
    },
  }
  const history = memoryHistory()
  const engine = createNativeEngine({ provider, tools: [wait, echoTool], history, cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "Summarize", compactAtTokens: 500_000, ...(options.hosted ? { hostedTools: () => ["web_search" as const], cacheConfig: () => ({ mode: "smart" }) as never } : {}) })
  const sessionId = ids("session")
  const run = turn({ text: "do the work", sessionId, mode: () => "full" })
  const done = engine.runTurn(run.input)
  await started
  const ask = (patch: Partial<SideQuestion> = {}) => engine.sideAnswer!({ sessionId, question: "how is it going?", attachments: [], cache: "unknown", signal: new AbortController().signal, ...patch })
  const finish = async () => { release(); await done; return { stored: JSON.stringify(await history.load(sessionId)), events: run.events, runs } }
  return { ask, finish, requests, asides }
}

describe("a question about the running turn", () => {
  test("repeats the turn's own request with the question after it, and leaves the conversation as it was", async () => {
    const h = await paused({ first: usage(100, 90_000), aside: [usage(200, 90_000), ...stop("Still waiting for the step.")] })
    expect(await h.ask()).toMatchObject({ text: "Still waiting for the step.", usage: { model: "script-1", cacheRead: 90_000 } })
    const [main, aside] = [h.requests[0]!, h.asides[0]!]
    expect(aside.system).toBe(main.system)
    expect(aside.tools).toEqual(main.tools)
    expect(aside.messages.slice(0, -1)).toEqual(main.messages)
    const { stored, events } = await h.finish()
    expect(stored).not.toContain("how is it going?")
    expect(stored).not.toContain("Still waiting")
    expect(JSON.stringify(events)).not.toContain("Still waiting")
    expect(JSON.stringify(h.requests[1]!.messages)).not.toContain("how is it going?")
  })

  test("a large conversation is not sent again without a cache to read: none was used, or it went cold", async () => {
    const none = await paused({ first: usage(90_000, 0), aside: stop("x") })
    expect(await none.ask()).toBeUndefined()
    await none.finish()
    const cold = await paused({ first: usage(100, 90_000), aside: stop("x") })
    expect(await cold.ask({ cache: "cold" })).toBeUndefined()
    expect([...none.asides, ...cold.asides]).toEqual([])
    await cold.finish()
  })

  test("a provider known to keep prompts is trusted after its first large call, until one that had something to read reads nothing", async () => {
    const h = await paused({ first: usage(90_000, 0), aside: stop("Going.") })
    expect(await h.ask({ cache: "warm" })).toMatchObject({ text: "Going." })
    await h.finish()
    const missed = await paused({ before: usage(80_000, 0), first: usage(90_000, 0), aside: stop("x") })
    expect(await missed.ask({ cache: "warm" })).toBeUndefined()
    await missed.finish()
  })

  test("a small one is answered without a cache", async () => {
    const h = await paused({ first: usage(3_000, 0), aside: stop("Going.") })
    expect(await h.ask({ cache: "cold" })).toMatchObject({ text: "Going." })
    await h.finish()
  })

  test("an answer that calls a tool is asked once more for words, and the tool never runs", async () => {
    const h = await paused({ first: usage(100, 90_000), aside: callTool("wait", {}) })
    expect((await h.ask())?.text).toBe("")
    expect(h.asides).toHaveLength(2)
    expect((await h.finish()).runs).toBe(1)
    const words = await paused({ first: usage(100, 90_000), aside: [usage(200, 90_000), ...callTool("wait", {})], again: [usage(210, 90_000), ...stop("Waiting.")] })
    expect(await words.ask()).toMatchObject({ text: "Waiting.", usage: { input: 410, output: 20, cacheRead: 180_000 } })
    expect((await words.finish()).runs).toBe(1)
  })

  test("a tool the provider runs itself is named, to read the cache, and forbidden", async () => {
    const h = await paused({ first: usage(100, 90_000), aside: stop("Going."), hosted: true })
    expect(await h.ask()).toMatchObject({ text: "Going." })
    // The cache is found under the same key: forbidding the tools changes nothing of the prefix.
    const key = h.asides[0]!.cacheKeyForBody!
    expect(key({ model: "m", tool_choice: "none", tools: [] })).toBe(key({ model: "m", tool_choice: "auto", tools: [] })!)
    expect(key({ model: "other", tool_choice: "auto", tools: [] })).not.toBe(key({ model: "m", tool_choice: "auto", tools: [] }))
    expect([h.asides[0]!.hostedTools, h.asides[0]!.noTools, h.requests[0]!.noTools]).toEqual([["web_search"], true, undefined])
    await h.finish()
    let body: Record<string, unknown> = {}
    const provider = createResponsesProvider({ id: "openai", baseUrl: "https://api.example/v1", model: "m", authHint: "k", headers: async () => ({}), fetch: (async (_url: unknown, init?: { body?: unknown }) => { body = JSON.parse(String(init?.body)); return new Response("", { status: 400 }) }) as never })
    try { for await (const _ of provider.stream({ ...h.asides[0]!, signal: new AbortController().signal })); } catch {}
    expect(body).toMatchObject({ tool_choice: "none", tools: expect.arrayContaining([expect.objectContaining({ type: "web_search" })]) })
  })

  test("what the first call cost is told although the second fails", async () => {
    const h = await paused({ first: usage(100, 90_000), aside: [usage(200, 90_000), ...callTool("wait", {})], fails: true })
    expect(await h.ask()).toMatchObject({ text: "", usage: { input: 200, cacheRead: 90_000 } })
    await h.finish()
  })

  test("once the turn is over there is nothing to answer for", async () => {
    const h = await paused({ first: usage(100, 90_000), aside: stop("x") })
    await h.finish()
    expect(await h.ask()).toBeUndefined()
  })
})
