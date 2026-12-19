import { expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { ImageGenerationSettings } from "@mendcode/protocol"
import { createImageGenTool, runTool, type FetchLike } from "../src"
import { codexImagesBase, createImageApi } from "../src/tools/image_api"
import { makeContext, useTempDir } from "./helpers"

const temp = useTempDir()
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
/** The ChatGPT login answers a Responses stream; every other adapter answers an images JSON. */
const sse = (events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
const finalEvents = () => [{ type: "response.output_item.done", item: { type: "image_generation_call", status: "completed", result: PNG.toString("base64") } }, { type: "response.completed" }]
const image = (url: string | URL | Request = "") => String(url).endsWith("/responses") ? sse(finalEvents()) : new Response(JSON.stringify({ data: [{ b64_json: PNG.toString("base64"), media_type: "image/png" }] }))
const cfg = (patch: Partial<ImageGenerationSettings> = {}): ImageGenerationSettings => ({ enabled: true, adapter: "codex-oauth", model: "openai/gpt-image-2", ...patch })
function setup(settings = cfg(), fetch: FetchLike = async (url) => image(url)) {
  const dir = temp(), cwd = temp()
  const calls: Array<{ url: string; init: RequestInit }> = []
  const tool = createImageGenTool({ env: {}, settings: () => settings, managedDir: path.join(dir, "generated_images"), subscriptionHeaders: async () => ({ authorization: "Bearer test-token", "chatgpt-account-id": "test-account" }), credentials: () => ({ baseUrl: "http://localhost:8080/v1", headers: { authorization: "Bearer fake" } }), fetch: async (url, init) => { calls.push({ url, init }); return fetch(url, init) } })!
  return { tool, cwd, calls, run: (args: unknown, context = makeContext({ cwd })) => runTool(tool, args, context) }
}

test("new subscription generation is off by default, explicit disable also hides API-key generation", () => {
  expect(createImageGenTool({ env: {}, subscriptionHeaders: async () => ({ authorization: "Bearer fake" }) })).toBeUndefined()
  expect(createImageGenTool({ env: { OPENAI_API_KEY: "test-key" }, settings: () => ({ enabled: false }) })).toBeUndefined()
  expect(createImageGenTool({ env: {}, settings: () => ({ model: "openai/gpt-image-2" }) })).toBeUndefined()
})

test("subscription adapter uses image endpoint and auth, honors options without altering the active model", async () => {
  const h = setup(cfg({ options: { quality: "high", size: "1536x1024", moderation: "low" } }))
  const result = await h.run({ prompt: "Green icon" })
  expect(result.isError).toBe(false)
  expect(h.calls[0]?.url).toBe("https://chatgpt.com/backend-api/codex/responses")
  expect(h.calls[0]?.init.redirect).toBe("error")
  expect(new Headers(h.calls[0]?.init.headers).get("chatgpt-account-id")).toBe("test-account")
  expect(new Headers(h.calls[0]?.init.headers).get("originator")).toBe("codex_cli_rs")
  expect(new Headers(h.calls[0]?.init.headers).get("origin")).toBe("https://chatgpt.com")
  const body = JSON.parse(String(h.calls[0]?.init.body))
  expect(body).toMatchObject({ stream: true, store: false, input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Green icon" }] }], tools: [{ type: "image_generation", model: "gpt-image-2", size: "1536x1024", quality: "high", moderation: "low", output_format: "png", partial_images: 0 }] })
  expect("tool_choice" in body).toBe(false)
  expect(readFileSync(String(result.meta?.path))).toEqual(PNG)
  expect(result.meta?.path).toContain("generated_images")
  expect(result.meta?.captionStatus).toBe("disabled")
  expect(result.output).not.toContain("test-token")
})

test("explicit path is checked before an authenticated or paid call", async () => {
  const h = setup()
  expect((await h.run({ prompt: "Icon", path: "../outside.png" })).isError).toBe(true)
  expect(h.calls).toHaveLength(0)
  const result = await h.run({ prompt: "Icon", path: "assets/icon.png" })
  expect(result.isError).toBe(false)
  expect(existsSync(path.join(h.cwd, "assets/icon.png"))).toBe(true)
})

test("new-image sentinel sends no references; edit sends local and recent images only when requested", async () => {
  const h = setup()
  writeFileSync(path.join(h.cwd, "ref.png"), PNG)
  expect((await h.run({ prompt: "New", num_last_images_to_include: 0 })).isError).toBe(false)
  expect(JSON.parse(String(h.calls[0]?.init.body)).input[0].content).toHaveLength(1)
  const edited = await h.run({ prompt: "Change the color", referenced_image_paths: [path.join(h.cwd, "ref.png")] })
  expect(h.calls[1]?.url).toEndWith("/codex/responses")
  expect(JSON.parse(String(h.calls[1]?.init.body)).input[0].content[1]).toMatchObject({ type: "input_image", image_url: expect.stringMatching(/^data:image\/png;base64,/) })
  const recent = await h.run({ prompt: "Change it", num_last_images_to_include: 1 }, { ...makeContext({ cwd: h.cwd }), recentImages: async () => [{ mime: "image/png", bytes: PNG }] })
  expect(recent.isError).toBe(false)
})

test("missing, relative, conflicting and excessive references fail before a provider call", async () => {
  const h = setup()
  for (const args of [
    { prompt: "Edit", num_last_images_to_include: 1 },
    { prompt: "Edit", referenced_image_paths: ["/outside/ref.png"] },
    { prompt: "Edit", referenced_image_paths: ["ref.png"] },
    { prompt: "Edit", referenced_image_paths: ["/outside/ref.png"], num_last_images_to_include: 1 },
    { prompt: "Edit", num_last_images_to_include: 6 },
  ]) expect((await h.run(args)).isError).toBe(true)
  expect(h.calls).toHaveLength(0)
})

test("caption is opt-in, bounded and persisted; optional and required failures preserve saved files", async () => {
  const cwd = temp()
  let settings = cfg({ caption: { enabled: true, model: "chatgpt/vision", max_chars: 8 } })
  let fail = false
  const seen: string[] = []
  const tool = createImageGenTool({ env: {}, settings: () => settings, fetch: async (url) => image(url), subscriptionHeaders: async () => ({ authorization: "Bearer test-token" }), caption: async ({ model }) => { seen.push(model); if (fail) throw new Error("secret-provider-body"); return "Green square icon" } })!
  const result = await runTool(tool, { prompt: "Icon" }, makeContext({ cwd }))
  expect(result.output).toContain("Visual caption: Green sq")
  expect(result.meta).toMatchObject({ captionStatus: "completed", captionModel: "chatgpt/vision", caption: "Green sq" })
  fail = true
  const optional = await runTool(tool, { prompt: "Optional" }, makeContext({ cwd }))
  expect(optional.isError).toBe(false)
  expect(optional.output).toContain("caption unavailable")
  expect(optional.output).not.toContain("secret-provider-body")
  settings = cfg({ caption: { enabled: true, model: "chatgpt/vision", required: true } })
  const required = await runTool(tool, { prompt: "Required" }, makeContext({ cwd }))
  expect(required.isError).toBe(true)
  expect(existsSync(String(required.meta?.path))).toBe(true)
  expect(required.output).toContain("required caption generation failed")
  settings = cfg({ caption: { enabled: false, model: "chatgpt/vision" } })
  await runTool(tool, { prompt: "No caption" }, makeContext({ cwd }))
  expect(seen).toHaveLength(3)
})

test("legacy API-key providers retain their endpoint, precedence and workspace output", async () => {
  for (const env of [{ OPENAI_API_KEY: "test-key" }, { OPENAI_API_KEY: "test-key", OPENROUTER_API_KEY: "router-key" }]) {
    const cwd = temp(), urls: string[] = []
    const tool = createImageGenTool({ env, fetch: async (url) => { urls.push(url); return env.OPENROUTER_API_KEY ? new Response(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${PNG.toString("base64")}` } }] } }] })) : image() } })!
    const result = await runTool(tool, { prompt: "Logo" }, makeContext({ cwd }))
    expect(result.isError).toBe(false)
    expect(result.meta?.provider).toBe(env.OPENROUTER_API_KEY ? "openrouter" : "openai")
    expect(urls[0]).toContain(env.OPENROUTER_API_KEY ? "chat/completions" : "images/generations")
    expect(existsSync(path.join(cwd, "generated/logo-1.png"))).toBe(true)
  }
})

test("configured OpenRouter and compatible API adapters select the independent image model", async () => {
  for (const [adapter, model, base, endpoint] of [["openrouter", "openrouter/vendor/image", "https://openrouter.ai/api/v1", "/api/v1/images"], ["openai-compatible", "local:image", "http://127.0.0.1:8080/v1", "/v1/images/generations"]] as const) {
    const calls: string[] = []
    const tool = createImageGenTool({ env: {}, settings: () => cfg({ adapter, model }), credentials: () => ({ baseUrl: base, headers: { authorization: "Bearer fake-key" } }), fetch: async (url) => { calls.push(url); return image() } })!
    expect((await runTool(tool, { prompt: "Icon" }, makeContext({ cwd: temp() }))).isError).toBe(false)
    expect(calls[0]).toEndWith(endpoint)
  }
})

test("compatible edits use multipart references; unsafe subscription endpoints never get a token", async () => {
  let authCalls = 0
  const api = createImageApi({ settings: cfg({ base_url: "https://example.test/images" }), subscriptionHeaders: async () => { authCalls++; return {} }, fetch: async (url) => image(url) })
  expect((await api({ prompt: "Icon", count: 1, size: "1024x1024", references: [], signal: new AbortController().signal })).ok).toBe(false)
  expect(authCalls).toBe(0)
  expect(codexImagesBase("http://127.0.0.1:8080/codex/responses")).toBe("http://127.0.0.1:8080/codex/images")
  let form: FormData | undefined
  const local = createImageApi({ settings: cfg({ adapter: "openai-compatible", model: "local:image" }), credentials: () => ({ baseUrl: "http://localhost:8080/v1", headers: { authorization: "Bearer fake" } }), fetch: async (_, init) => { form = init.body as FormData; return image() } })
  expect((await local({ prompt: "Edit", size: "1024x1024", count: 1, references: [{ mime: "image/png", bytes: PNG }], signal: new AbortController().signal })).ok).toBe(true)
  expect(form?.getAll("image[]")).toHaveLength(1)
  expect(form?.get("model")).toBe("image")
})

test("downloaded outputs are bounded and fetched without credentials; malformed bytes are refused", async () => {
  const headers: Headers[] = []
  const h = setup(cfg({ adapter: "openai-compatible", model: "local:image" }), async (url, init) => { headers.push(new Headers(init.headers)); return url.endsWith("/generations") ? new Response(JSON.stringify({ data: [{ url: "https://images.example.test/image.png" }] })) : new Response(PNG) })
  expect((await h.run({ prompt: "Icon" })).isError).toBe(false)
  expect(headers[1]?.get("authorization")).toBeNull()
  const invalid = setup(cfg({ adapter: "openai-compatible", model: "local:image" }), async () => new Response(JSON.stringify({ data: [{ b64_json: "<invalid>" }] })))
  expect((await invalid.run({ prompt: "Icon" })).isError).toBe(true)
  const oversized = setup(cfg({ adapter: "openai-compatible", model: "local:image" }), async (url) => url.endsWith("/generations") ? new Response(JSON.stringify({ data: [{ url: "http://localhost:8080/image" }] })) : new Response(PNG, { headers: { "content-length": String(51 * 1024 * 1024) } }))
  expect((await oversized.run({ prompt: "Icon" })).output).toContain("50 MB")
})

test("long echoed tokens are redacted before error truncation; cancellation starts no request", async () => {
  const token = "subscription-token-" + "x".repeat(400)
  const tool = createImageGenTool({ env: {}, settings: () => cfg(), subscriptionHeaders: async () => ({ authorization: `Bearer ${token}` }), fetch: async () => new Response(`invalid ${token}`, { status: 401 }) })!
  const result = await runTool(tool, { prompt: "Icon" }, makeContext({ cwd: temp() }))
  expect(result.output).not.toContain("subscription-token")
  expect(result.output).toContain("HTTP 401")
  const h = setup(), abort = new AbortController()
  abort.abort()
  expect((await h.run({ prompt: "Icon" }, makeContext({ cwd: h.cwd, signal: abort.signal }))).output).toBe("cancelled")
  expect(h.calls).toHaveLength(0)
})

test("the API-key default model falls back to 2.5 once when 2.6 is refused, and says so", async () => {
  const models: string[] = []
  const fetch: FetchLike = async (_url, init) => {
    const model = JSON.parse(String(init?.body)).model
    models.push(model)
    return model === "gpt-image-2.6-sunburst" ? new Response("unknown model", { status: 400 }) : image()
  }
  const h = setup({ enabled: true, adapter: "openai-compatible" }, fetch)
  const result = await h.run({ prompt: "Green icon" })
  expect(result.isError).toBe(false)
  expect(models).toEqual(["gpt-image-2.6-sunburst", "gpt-image-2.5-sunburst"])
  expect(result.output).toContain("model: gpt-image-2.5-sunburst (gpt-image-2.6-sunburst was not available for this account)")
})

test("an explicitly configured model is never swapped for the fallback", async () => {
  const models: string[] = []
  const h = setup(cfg({ model: "openai/gpt-image-2.6-flare" }), async (_url, init) => { models.push(JSON.parse(String(init?.body)).tools[0].model); return new Response("nope", { status: 400 }) })
  expect((await h.run({ prompt: "Green icon" })).isError).toBe(true)
  expect(models).toEqual(["gpt-image-2.6-flare"])
})

test("transparent_background asks for a transparent PNG; options still win", async () => {
  const h = setup(cfg({ model: undefined, options: { quality: "high" } }))
  await h.run({ prompt: "Sticker of a fox", transparent_background: true })
  expect(JSON.parse(String(h.calls[0]?.init.body)).tools[0]).toMatchObject({ background: "transparent", output_format: "png", quality: "high", model: "gpt-image-2.6-flare" })
})

test("the prompt argument carries the short prompting guide", () => {
  const tool = createImageGenTool({ env: { OPENAI_API_KEY: "k" } })!
  expect((tool.args as unknown as { shape: { prompt: { description?: string } } }).shape.prompt.description).toContain("exact text in quotes")
})

test("a credential source that refuses says why in its own words", async () => {
  const api = createImageApi({ settings: cfg(), subscriptionHeaders: async () => { throw new Error("pet images need an OpenAI API key") }, fetch: async (url) => image(url) })
  const result = await api({ prompt: "Icon", count: 1, size: "1024x1024", references: [], signal: new AbortController().signal })
  expect(result).toMatchObject({ ok: false, message: "pet images need an OpenAI API key" })
})

const codexApi = (fetch: FetchLike, settings: Partial<ImageGenerationSettings> = {}) => createImageApi({ settings: cfg({ model: "chatgpt/gpt-image-2.5-flare", ...settings }), subscriptionHeaders: async () => ({ authorization: "Bearer test-token" }), fetch })
const run = (api: ReturnType<typeof createImageApi>) => api({ prompt: "Logo", size: "1024x1024", count: 1, references: [], signal: new AbortController().signal })

test("the ChatGPT login reads the final image of the Responses stream, ignoring previews and unknown events", async () => {
  const preview = Buffer.from("preview").toString("base64")
  const sent: Array<{ url: string; body: Record<string, unknown> }> = []
  const result = await run(codexApi(async (url, init) => {
    sent.push({ url, body: JSON.parse(String(init.body)) })
    return sse([{ type: "response.created" }, { type: "response.image_generation_call.partial_image", partial_image_b64: preview }, { type: "response.something_new", extra: 1 }, ...finalEvents()])
  }))
  expect(result.ok).toBe(true)
  if (result.ok) expect(Buffer.from(result.images[0]!.bytes)).toEqual(PNG)
  expect(sent[0]?.url).toBe("https://chatgpt.com/backend-api/codex/responses")
  expect("tool_choice" in sent[0]!.body).toBe(false)
  expect(sent[0]?.body.stream).toBe(true)
})

test("an image over 50 MB is refused, as with every other image service", async () => {
  const big = Buffer.alloc(50 * 1024 * 1024 + 3)
  PNG.copy(big)
  expect(await run(codexApi(async () => sse([{ type: "response.output_item.done", item: { type: "image_generation_call", status: "completed", result: big.toString("base64") } }])))).toMatchObject({ ok: false, message: expect.stringContaining("50 MB") })
})

test("a stream with only a preview is an error after one retry, never a saved image", async () => {
  let calls = 0
  const result = await run(codexApi(async () => (calls++, sse([{ type: "response.image_generation_call.partial_image", partial_image_b64: PNG.toString("base64") }, { type: "response.completed" }]))))
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("only a preview") })
  expect(calls).toBe(2)
})

test("a stream that fails says why, and a 401 on the route is not blamed on the model", async () => {
  expect(await run(codexApi(async () => sse([{ type: "response.failed", response: { error: { message: "content policy" } } }])))).toMatchObject({ ok: false, message: expect.stringContaining("content policy") })
  // An image that came before the failure is not a finished one.
  expect(await run(codexApi(async () => sse([...finalEvents(), { type: "response.failed", response: { error: { message: "content policy" } } }])))).toMatchObject({ ok: false, message: expect.stringContaining("content policy") })
  const denied = await run(codexApi(async () => new Response('{"error":"no_matching_rule"}', { status: 401 })))
  expect(denied).toMatchObject({ ok: false, message: expect.stringContaining("HTTP 401") })
})

test("a plan refused for a model is retried once with the model every plan accepts, and the working model is remembered", async () => {
  const models: string[] = []
  const fetch: FetchLike = async (_url, init) => {
    const model = JSON.parse(String(init.body)).tools[0].model
    models.push(model)
    return model === "gpt-image-2.9-refused" ? new Response('{"error":{"code":"no_matching_rule"}}', { status: 401 }) : sse(finalEvents())
  }
  const first = await run(codexApi(fetch, { model: "chatgpt/gpt-image-2.9-refused" }))
  expect(first).toMatchObject({ ok: true, model: "gpt-image-2.5-flare", fellBackFrom: "gpt-image-2.9-refused" })
  await run(codexApi(fetch, { model: "chatgpt/gpt-image-2.9-refused" }))
  expect(models).toEqual(["gpt-image-2.9-refused", "gpt-image-2.5-flare", "gpt-image-2.5-flare"])
  const bad: FetchLike = async () => new Response('{"error":{"code":"no_matching_rule"}}', { status: 401 })
  expect(await run(codexApi(bad, { model: "chatgpt/gpt-image-2.8-other" }))).toMatchObject({ ok: false, message: "this ChatGPT plan can't use gpt-image-2.8-other; use gpt-image-2.5-flare" })
})

test("a retry that fails for another reason than the plan reports that reason, not the plan", async () => {
  const fetch: FetchLike = async (_url, init) => JSON.parse(String(init.body)).tools[0].model === "gpt-image-2.7-other"
    ? new Response('{"error":{"code":"no_matching_rule"}}', { status: 401 })
    : sse([{ type: "response.failed", response: { error: { message: "content policy" } } }])
  const result = await run(codexApi(fetch, { model: "chatgpt/gpt-image-2.7-other" }))
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("content policy") })
})
