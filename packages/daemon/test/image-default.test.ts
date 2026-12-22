import { expect, test } from "bun:test"
import type { ModelProvider } from "@mendcode/engine-native"
import { createToolSearch } from "../../engine-native/src/tool-discovery"
import type { Settings } from "@mendcode/protocol"
import { imageSetupProblem, resolveImageAdapter, runTool } from "@mendcode/tools"
import { createImageApi } from "../../tools/src/tools/image_api"
import { createDaemonImageGenTool, hostedImageNeeded, imageGenImplicit, imageGenSearchHint } from "../src/image-generation"

const provider: ModelProvider = { id: "fake", model: "main", async *stream() {} }

/** What the daemon does for a native session: the tool exists only when the implicit rule says so. */
function offered(input: { settings: Settings; credential: boolean; host?: boolean; env?: Record<string, string | undefined> }) {
  const env = input.env ?? {}
  return createDaemonImageGenTool({
    dir: "/nonexistent-mendcode-test",
    env,
    provider,
    settings: () => input.settings,
    implicit: () => imageGenImplicit({ settings: input.settings, host: input.host === true, credential: input.credential, env }),
  })
}
const hint = (settings: Settings, credential: boolean, query = "generate 10 logos") => imageGenSearchHint({ query, settings, tierAllows: imageGenImplicit({ settings, host: false, credential: true, env: {} }), credential, env: {} })

test("unset image_generation with a ChatGPT login offers image_gen in a balanced and a full native session", () => {
  expect(offered({ settings: { tier: "balanced" }, credential: true })?.name).toBe("image_gen")
  expect(offered({ settings: { tier: "full" }, credential: true })?.name).toBe("image_gen")
  expect(offered({ settings: {}, credential: true })?.name).toBe("image_gen")
})

test("unset image_generation with no credential does not offer image_gen and says what is missing", () => {
  const settings: Settings = { tier: "balanced" }
  expect(offered({ settings, credential: false })).toBeUndefined()
  expect(hint(settings, false)).toMatch(/log in to ChatGPT.*OpenAI key/)
  expect(hint(settings, false, "read a file")).toBeUndefined()
})

test("an explicit image_generation.enabled false never offers image_gen and gives no hint", () => {
  const settings: Settings = { tier: "balanced", image_generation: { enabled: false } }
  expect(offered({ settings, credential: true })).toBeUndefined()
  expect(offered({ settings, credential: true, host: true })).toBeUndefined()
  expect(hint(settings, false)).toBeUndefined()
})

test("every tier offers image_gen, and turning the feature off leaves a hint that says how to turn it on", () => {
  const minimal: Settings = { tier: "minimalist", features: { image_default: false } }
  expect(offered({ settings: { tier: "minimalist" }, credential: true })?.name).toBe("image_gen")
  expect(offered({ settings: minimal, credential: true })).toBeUndefined()
  expect(hint(minimal, true)).toMatch(/image_generation\.enabled true/)
  expect(offered({ settings: { ...minimal, features: { image_default: true } }, credential: true })?.name).toBe("image_gen")
  expect(offered({ settings: { ...minimal, image_generation: { enabled: true } }, credential: false })?.name).toBe("image_gen")
})

test("MENDCODE_IMAGE_GEN=0 removes the implicit tool and its hint; a Claude Code session ignores the tier", () => {
  expect(imageGenImplicit({ settings: { tier: "balanced" }, host: false, credential: true, env: { MENDCODE_IMAGE_GEN: "0" } })).toBe(false)
  expect(imageGenSearchHint({ query: "image", settings: { tier: "balanced" }, tierAllows: true, credential: false, env: { MENDCODE_IMAGE_GEN: "0" } })).toBeUndefined()
  expect(imageGenImplicit({ settings: { tier: "minimalist", features: { image_default: false } }, host: true, credential: true, env: {} })).toBe(true)
})

test("tool_search carries the hint next to the empty list for an image query", async () => {
  const search = createToolSearch(() => [], new Set(), () => true, (query) => hint({ tier: "balanced" }, false, query))
  const result = await runTool(search, { query: "image" }, { cwd: "/", signal: new AbortController().signal })
  const body = JSON.parse(result.output) as { tools: unknown[]; hint?: string }
  expect(body.tools).toEqual([])
  expect(body.hint).toContain("ChatGPT")
  const other = JSON.parse((await runTool(search, { query: "grep" }, { cwd: "/", signal: new AbortController().signal })).output) as { hint?: string }
  expect(other.hint).toBeUndefined()
})

const PNG_BYTES = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

test("an unset or auto adapter resolves chatgpt/* to codex-oauth and openai/* to the saved key or else the login", () => {
  for (const adapter of [undefined, "auto"]) {
    expect(resolveImageAdapter({ model: "chatgpt/gpt-image-2", ...(adapter ? { adapter } : {}), hasOpenAiKey: false })).toMatchObject({ adapter: "codex-oauth", provider: "openai", model: "gpt-image-2" })
    expect(resolveImageAdapter({ model: "openai/gpt-image-2", ...(adapter ? { adapter } : {}), hasOpenAiKey: true })).toMatchObject({ adapter: "openai-compatible", provider: "openai" })
    expect(resolveImageAdapter({ model: "openai:gpt-image-2", ...(adapter ? { adapter } : {}), hasOpenAiKey: false })).toMatchObject({ adapter: "codex-oauth" })
    expect(resolveImageAdapter({ model: "openrouter/google/gemini", ...(adapter ? { adapter } : {}), hasOpenAiKey: false })).toMatchObject({ adapter: "openrouter" })
  }
  expect(resolveImageAdapter({ model: "mystery/x", hasOpenAiKey: true })).toMatchObject({ error: expect.stringContaining("image_generation.adapter") })
})

test("a chatgpt/* model with no adapter sends the request through the ChatGPT login", async () => {
  const urls: string[] = []
  const api = createImageApi({ settings: { enabled: true, model: "chatgpt/gpt-image-2" }, subscriptionHeaders: async () => ({ authorization: "Bearer fake" }), fetch: async (url) => (urls.push(String(url)), new Response(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "image_generation_call", status: "completed", result: PNG_BYTES.toString("base64") } })}\n\n`)) })
  const result = await api({ prompt: "logo", count: 1, size: "1024x1024", references: [], signal: new AbortController().signal })
  expect(result.ok).toBe(true)
  expect(urls[0]).toBe("https://chatgpt.com/backend-api/codex/responses")
})

test("an enabled image_gen that every call would fail is not offered, and says what is missing", () => {
  const settings: Settings = { tier: "balanced", image_generation: { enabled: true, model: "chatgpt/gpt-image-2" } }
  const make = (subscription: boolean) => createDaemonImageGenTool({ dir: "/nonexistent-mendcode-test", env: {}, provider, settings: () => settings, subscription: () => subscription })
  expect(make(false)).toBeUndefined()
  expect(make(true)?.name).toBe("image_gen")
  expect(imageSetupProblem({ settings: settings.image_generation!, subscription: false })).toContain("/connect chatgpt")
  expect(imageSetupProblem({ settings: { enabled: true, model: "openai/gpt-image-2", adapter: "openai-compatible" }, subscription: true })).toContain("saved openai key")
  expect(imageSetupProblem({ settings: settings.image_generation!, subscription: true })).toBeUndefined()
  const hint = imageGenSearchHint({ query: "image", settings, tierAllows: true, credential: false, problem: imageSetupProblem({ settings: settings.image_generation!, subscription: false })!, env: {} })
  expect(hint).toContain("ChatGPT login")
})

test("the hosted image tool stays while image_gen cannot run, and goes when it can or images are off", () => {
  const needed = (image_generation: Settings["image_generation"], credential = true, env = {}) =>
    hostedImageNeeded({ settings: { image_generation }, credential, env, problem: (cfg) => imageSetupProblem({ settings: cfg, subscription: true }) })
  const keyless = { model: "openai/gpt-image-2", adapter: "openai-compatible" } as const
  expect(needed({ enabled: true, ...keyless })).toBe(true)
  expect(needed(keyless)).toBe(true)
  expect(needed({ enabled: true, model: "chatgpt/gpt-image-2" })).toBe(false)
  expect(needed(undefined)).toBe(false)
  expect(needed(undefined, false)).toBe(true)
  expect(needed({ enabled: false, ...keyless })).toBe(false)
  expect(needed({ enabled: true, ...keyless }, true, { MENDCODE_IMAGE_GEN: "0" })).toBe(false)
})
