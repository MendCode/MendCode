import type { ImageGenerationSettings } from "@mendcode/protocol"
import { isRecord, redact, requestJson, type FetchLike } from "./api_http"
import { detectMediaMime } from "../media"
import { arch, platform, release } from "node:os"

export type ImageApiCredentials = { baseUrl: string; headers: Record<string, string> }
export type ImageApiInput = { prompt: string; count: number; size: string; transparent?: boolean; references: Array<{ mime: string; bytes: Uint8Array }>; signal: AbortSignal }
export type ImageApi = (input: ImageApiInput) => Promise<{ ok: true; images: Array<{ bytes: Uint8Array; type: "png" | "jpeg" | "gif" | "webp" }>; model: string; fellBackFrom?: string } | { ok: false; message: string }>

/** The ChatGPT login's default: GPT Image 2.6 "flare", the fast variant a ChatGPT plan accepts. */
export const DEFAULT_CODEX_IMAGE_MODEL = "gpt-image-2.6-flare"
/** Used once when a ChatGPT plan refuses the requested model (401 no_matching_rule): the model every plan was seen to accept. */
export const CODEX_PLAN_FALLBACK_MODEL = "gpt-image-2.5-flare"
/** GPT Image 2.6 "sunburst" is the detailed, edit-capable variant; it is the default of an OpenAI API key. */
export const DEFAULT_API_IMAGE_MODEL = "gpt-image-2.6-sunburst"
/** Used once, only when the API default is refused as an unknown model or request (an account or backend that does not have 2.6 yet). */
export const FALLBACK_IMAGE_MODEL = "gpt-image-2.5-sunburst"
const REFUSED_MODEL = /returned HTTP (400|404|422)\b/
const PLAN_REFUSED = /returned HTTP 401\b[\s\S]*(no_matching_rule|rejected_by_access_enforcement)/
/** Refused model to the model that worked, for the life of the process: a plan does not change between two images. */
const rememberedModel = new Map<string, string>()

export function imageModelRef(value: string) {
  const colon = value.indexOf(":")
  const slash = value.indexOf("/")
  const split = colon >= 0 ? colon : slash
  return split < 1 ? undefined : { provider: value.slice(0, split), model: value.slice(split + 1) }
}

/**
 * The adapter and provider an image model resolves to. `auto` or unset: `chatgpt/*` is the ChatGPT login (`codex-oauth`), `openrouter/*` is
 * OpenRouter, `openai/*` is the saved OpenAI key (`openai-compatible`) or else the ChatGPT login. `chatgpt` is the same provider as `openai`
 * for the credential lookup. Anything else needs an explicit adapter.
 */
export function resolveImageAdapter(input: { model: string; adapter?: string; hasOpenAiKey: boolean }): { adapter: string; provider: string; model: string } | { error: string } {
  const ref = imageModelRef(input.model)
  if (!ref?.model) return { error: "image_generation.model requires provider:model or provider/model" }
  const provider = ref.provider === "chatgpt" ? "openai" : ref.provider
  const adapter = input.adapter && input.adapter !== "auto" ? input.adapter
    : ref.provider === "chatgpt" ? "codex-oauth"
    : provider === "openrouter" ? "openrouter"
    : provider === "openai" ? (input.hasOpenAiKey ? "openai-compatible" : "codex-oauth")
    : undefined
  if (!adapter) return { error: `No automatic image adapter for ${ref.provider}; set image_generation.adapter to codex-oauth, openrouter or openai-compatible, or use a chatgpt/, openai/ or openrouter/ model` }
  return { adapter, provider, model: ref.model }
}

/**
 * What stops an enabled image_gen from working, or undefined when a call can proceed: the adapter does not resolve, the ChatGPT login is
 * missing for `codex-oauth`, or the saved key is missing for the other adapters. Names exactly what to supply.
 */
export function imageSetupProblem(input: { settings: ImageGenerationSettings; credentials?(provider: string): ImageApiCredentials | undefined; subscription: boolean }): string | undefined {
  const resolved = resolveImageAdapter({ model: input.settings.model ?? `openai/${DEFAULT_CODEX_IMAGE_MODEL}`, ...(input.settings.adapter ? { adapter: input.settings.adapter } : {}), hasOpenAiKey: input.credentials?.("openai") !== undefined })
  if ("error" in resolved) return resolved.error
  if (resolved.adapter === "codex-oauth") return input.subscription ? undefined : "image_generation needs a ChatGPT login for the codex-oauth adapter: sign in with /connect chatgpt"
  return input.credentials?.(resolved.provider) ? undefined : `image_generation needs a saved ${resolved.provider} key for the ${resolved.adapter} adapter: add it with /connect ${resolved.provider}`
}

/** The chat model that hosts the call: it only decides to run the `image_generation` tool; the image model does the drawing. */
export const CODEX_HOST_MODEL = "gpt-6-luna"
export const CODEX_IMAGE_INSTRUCTIONS = "You are an assistant that must fulfill image generation and image editing requests by using the image_generation tool when provided."
const MAX_CODEX_STREAM_BYTES = 140 * 1024 * 1024
/** One image is at most this big, whatever made it. */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024

/** The Responses request of one image. No `tool_choice`: the backend answers 400 to every form of it, so the instructions nudge the host model. */
export function codexResponsesBody(input: { prompt: string; size: string; model: string; options: Record<string, unknown>; transparent?: boolean; references: Array<{ mime: string; bytes: Uint8Array }> }) {
  const content: Array<Record<string, string>> = [{ type: "input_text", text: input.prompt }, ...input.references.map((image) => ({ type: "input_image", image_url: `data:${image.mime};base64,${Buffer.from(image.bytes).toString("base64")}` }))]
  const option = (name: string) => typeof input.options[name] === "string" ? input.options[name] as string : undefined
  // As with the other adapters, the size the user set in the settings wins over the asked one.
  const more = Object.fromEntries(["moderation", "input_fidelity"].flatMap((name) => option(name) ? [[name, option(name)]] : []))
  return {
    model: CODEX_HOST_MODEL,
    store: false,
    instructions: CODEX_IMAGE_INSTRUCTIONS,
    input: [{ type: "message", role: "user", content }],
    tools: [{ type: "image_generation", model: input.model, size: option("size") ?? input.size, quality: option("quality") ?? "medium", output_format: "png", background: input.transparent ? "transparent" : option("background") ?? "opaque", partial_images: 0, ...more }],
    stream: true,
  }
}

/** The final `image_generation_call.result` and the latest progressive preview in an event; a preview is never a result. */
function imageCandidates(node: unknown, found: { result?: string; partial?: string } = {}) {
  if (Array.isArray(node)) for (const child of node) imageCandidates(child, found)
  else if (isRecord(node)) {
    if (node.type === "image_generation_call" && typeof node.result === "string" && node.result) found.result = node.result
    if (typeof node.partial_image_b64 === "string" && node.partial_image_b64) found.partial = node.partial_image_b64
    for (const child of Object.values(node)) imageCandidates(child, found)
  }
  return found
}

type CodexStream = { final?: string; partial?: string; error?: string }

/** Reads the SSE stream of a Responses call without a parser library; new event kinds the backend adds are ignored. */
async function readCodexStream(response: Response, secrets: string[]): Promise<CodexStream> {
  const out: CodexStream = {}
  const reader = response.body?.getReader()
  if (!reader) return out
  const decoder = new TextDecoder()
  let pending = ""
  let eventName: string | undefined
  let data: string[] = []
  let total = 0
  const flush = () => {
    const raw = data.join("\n").trim()
    const name = eventName
    eventName = undefined
    data = []
    if (!raw || raw === "[DONE]") return
    let payload: unknown
    try { payload = JSON.parse(raw) } catch { return }
    if (!isRecord(payload)) return
    const type = typeof payload.type === "string" ? payload.type : name
    if (type === "error" || type === "response.failed") {
      const detail = isRecord(payload.response) && isRecord(payload.response.error) ? payload.response.error.message : payload.message
      out.error = redact({ text: typeof detail === "string" ? detail : "the stream reported a failure", secrets }).slice(0, 300)
    }
    const found = imageCandidates(payload)
    if (found.result) out.final = found.result
    if (found.partial) out.partial = found.partial
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_CODEX_STREAM_BYTES) { await reader.cancel().catch(() => undefined); out.error = "the image stream is larger than 140 MB"; break }
    pending += decoder.decode(value, { stream: true })
    let at: number
    while ((at = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, at).replace(/\r$/, "")
      pending = pending.slice(at + 1)
      if (line === "") flush()
      else if (line.startsWith("event:")) eventName = line.slice(6).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
    }
  }
  if (pending.startsWith("data:")) data.push(pending.slice(5).trimStart())
  flush()
  return out
}

/** One image per Responses call; `count` images are that many calls. A stream with only a preview or nothing is retried once, then an error. */
async function codexResponsesImages(input: { fetch: FetchLike; base: string; headers: Record<string, string>; secrets: string[]; request: ImageApiInput; model: string; options: Record<string, unknown>; timeoutMs: number }): Promise<Awaited<ReturnType<ImageApi>>> {
  const url = `${input.base.replace(/\/images$/, "")}/responses`
  const { request } = input
  const body = JSON.stringify(codexResponsesBody({ prompt: request.prompt, size: request.size, model: input.model, options: input.options, ...(request.transparent ? { transparent: true } : {}), references: request.references }))
  const headers = { ...input.headers, "content-type": "application/json", accept: "text/event-stream" }
  const one = async (): Promise<{ ok: true; b64: string } | { ok: false; message: string }> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(input.timeoutMs)])
      try {
        const response = await input.fetch(url, { method: "POST", redirect: "error", headers, body, signal })
        if (!response.ok) {
          const detail = redact({ text: (await response.text()).replace(/\s+/g, " ").trim(), secrets: input.secrets }).slice(0, 200)
          return { ok: false, message: `Codex Responses returned HTTP ${response.status}${detail ? `: ${detail}` : ""}` }
        }
        const stream = await readCodexStream(response, input.secrets)
        if (stream.error) return { ok: false, message: `Codex Responses failed: ${stream.error}` }
        if (stream.final) return { ok: true, b64: stream.final }
        if (attempt === 1) return { ok: false, message: stream.partial ? "Codex Responses returned only a preview of the image, never the final one" : "Codex Responses returned no image; the model did not call image_generation" }
      } catch { return { ok: false, message: request.signal.aborted ? "cancelled" : "Codex Responses request failed or timed out" } }
    }
    return { ok: false, message: "Codex Responses returned no image" }
  }
  const results = await Promise.all(Array.from({ length: request.count }, one))
  const images: Array<{ bytes: Uint8Array; type: "png" | "jpeg" | "gif" | "webp" }> = []
  for (const result of results) {
    if (!result.ok) return result
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(result.b64) || result.b64.length % 4) return { ok: false, message: "Image API returned invalid inline image data" }
    const bytes = new Uint8Array(Buffer.from(result.b64, "base64"))
    if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, message: "Image API output exceeds 50 MB" }
    const mime = detectMediaMime(bytes)
    const type = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpeg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : undefined
    if (!type) return { ok: false, message: "Image API output is not a supported raster image" }
    images.push({ bytes, type })
  }
  return { ok: true, images, model: input.model }
}

/** Subscription credentials can only go to the official backend or an explicit local adapter. */
export function codexImagesBase(base?: string) {
  const url = new URL(base ?? "https://chatgpt.com/backend-api/codex/images")
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash || !(local && ["http:", "https:"].includes(url.protocol) || url.origin === "https://chatgpt.com" && url.pathname.startsWith("/backend-api/codex/"))) throw new Error("Codex image endpoint must be the ChatGPT backend or loopback")
  return url.toString().replace(/\/+$/, "").replace(/\/responses$/, "/images")
}

export function createImageApi(input: {
  settings: ImageGenerationSettings
  fetch: FetchLike
  subscriptionHeaders?(): Promise<Record<string, string>>
  credentials?(provider: string): ImageApiCredentials | undefined
}): ImageApi {
  /** What the last request went to, for the retry after a refused model. */
  let last: { adapter: string; model: string } | undefined
  const send = async (request: ImageApiInput, override?: { model: string; adapter?: string }): Promise<Awaited<ReturnType<ImageApi>>> => {
    const cfg = input.settings
    const explicit = override ? `openai/${override.model}` : cfg.model
    const chosenAdapter = override?.adapter ?? cfg.adapter
    const resolved = resolveImageAdapter({ model: explicit ?? `openai/${DEFAULT_API_IMAGE_MODEL}`, ...(chosenAdapter ? { adapter: chosenAdapter } : {}), hasOpenAiKey: input.credentials?.("openai") !== undefined })
    if ("error" in resolved) return { ok: false, message: resolved.error }
    const { adapter } = resolved
    // The ChatGPT login has its own default (the one every plan may use) and remembers the model a plan was refused and the one that worked.
    const model = adapter === "codex-oauth" ? (explicit ? resolved.model : DEFAULT_CODEX_IMAGE_MODEL) : resolved.model
    const ref = { provider: resolved.provider, model: adapter === "codex-oauth" ? rememberedModel.get(model) ?? model : model }
    last = { adapter, model: ref.model }
    if (adapter === "codex-oauth" && ref.provider !== "openai") return { ok: false, message: "codex-oauth requires the openai image provider" }
    if (adapter === "openrouter" && ref.provider !== "openrouter") return { ok: false, message: "openrouter adapter requires the openrouter image provider" }
    if (request.signal.aborted) return { ok: false, message: "cancelled" }
    let headers: Record<string, string>
    let base: string
    try {
      if (adapter === "codex-oauth") {
        base = codexImagesBase(cfg.base_url)
        if (!input.subscriptionHeaders) return { ok: false, message: "Codex subscription adapter is unavailable" }
        headers = { ...await input.subscriptionHeaders(), originator: "codex_cli_rs", "user-agent": `codex_cli_rs/0.0.0 (MendCode; ${platform()} ${release()}; ${arch()})`, origin: "https://chatgpt.com" }
      } else {
        const credentials = input.credentials?.(ref.provider)
        if (!credentials) return { ok: false, message: `No image API credentials for ${ref.provider}` }
        headers = credentials.headers
        base = (cfg.base_url ?? credentials.baseUrl).replace(/\/+$/, "")
      }
    } catch (error) {
      // The credential source says what is missing and how to fix it for its own caller (a pet image needs an API key, not a /connect sign-in).
      const why = error instanceof Error ? error.message.replace(/\s+/g, " ").trim().slice(0, 300) : ""
      return { ok: false, message: why || "ChatGPT sign-in unavailable or expired; sign in with /connect chatgpt" }
    }
    const secrets = [...Object.values(headers), ...Object.values(headers).map((value) => value.replace(/^Bearer\s+/i, ""))]
    // The ChatGPT backend has no images route: an image is made by the `image_generation` tool of a Responses call (`/codex/responses`).
    if (adapter === "codex-oauth") return codexResponsesImages({ fetch: input.fetch, base, headers, secrets, request, model: ref.model, options: cfg.options ?? {}, timeoutMs: cfg.timeout_ms ?? 300_000 })
    const operation = request.references.length ? "edits" : "generations"
    const urls = request.references.map((image) => `data:${image.mime};base64,${Buffer.from(image.bytes).toString("base64")}`)
    let url: string
    let body: BodyInit
    const options = { size: request.size, ...(request.transparent && adapter !== "openrouter" ? { background: "transparent", output_format: "png" } : {}), ...cfg.options }
    if (adapter === "openrouter") {
      url = base.endsWith("/images") ? base : `${base.endsWith("/api/v1") ? base : `${base}/api/v1`}/images`
      body = JSON.stringify({ ...options, model: ref.model, prompt: request.prompt, n: request.count, ...(urls.length ? { input_references: urls.map((url) => ({ type: "image_url", image_url: { url } })) } : {}) })
    } else {
      const root = base.endsWith("/images") ? base : `${base}/images`
      url = `${root}/${operation}`
      if (operation === "edits" && adapter === "openai-compatible") {
        const form = new FormData()
        for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== null && typeof value !== "object") form.set(key, String(value))
        form.set("model", ref.model)
        form.set("prompt", request.prompt)
        form.set("n", String(request.count))
        request.references.forEach((image, index) => form.append("image[]", new Blob([new Uint8Array(image.bytes)], { type: image.mime }), `reference-${index + 1}.${image.mime.slice(6).replace("jpeg", "jpg")}`))
        body = form
      } else body = JSON.stringify({ ...options, model: ref.model, prompt: request.prompt, n: request.count, ...(urls.length ? { images: urls.map((image_url) => ({ image_url })) } : {}) })
    }
    const call = await requestJson({ fetch: input.fetch, url, init: { method: "POST", redirect: "error", headers: { ...headers, ...(typeof body === "string" ? { "content-type": "application/json" } : {}) }, body }, provider: adapter, secrets, signal: request.signal, timeoutMs: cfg.timeout_ms ?? 180_000, maxBytes: 140 * 1024 * 1024 })
    if (!call.ok) return call
    const data = isRecord(call.json) && Array.isArray(call.json.data) ? call.json.data : []
    const images: Array<{ bytes: Uint8Array; type: "png" | "jpeg" | "gif" | "webp" }> = []
    for (const item of data.slice(0, request.count)) {
      if (!isRecord(item)) return { ok: false, message: "Image API returned invalid image data" }
      let bytes: Uint8Array
      if (typeof item.b64_json === "string") {
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json) || item.b64_json.length % 4) return { ok: false, message: "Image API returned invalid inline image data" }
        bytes = new Uint8Array(Buffer.from(item.b64_json, "base64"))
      } else {
        try {
          const imageUrl = new URL(String(item.url))
          if (imageUrl.username || imageUrl.password || !(imageUrl.protocol === "https:" || imageUrl.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(imageUrl.hostname))) return { ok: false, message: "Image API returned an unsafe image URL" }
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(cfg.timeout_ms ?? 180_000)])
          const response = await input.fetch(imageUrl.toString(), { signal, redirect: "error" })
          if (!response.ok || !response.body) return { ok: false, message: `Image download failed with HTTP ${response.status}` }
          if (Number(response.headers.get("content-length")) > 50 * 1024 * 1024) return { ok: false, message: "Image download exceeds 50 MB" }
          const reader = response.body.getReader()
          const chunks: Uint8Array[] = []
          let total = 0
          try {
            for (;;) {
              const next = await reader.read()
              if (next.done) break
              total += next.value.length
              if (total > 50 * 1024 * 1024) { await reader.cancel(); return { ok: false, message: "Image download exceeds 50 MB" } }
              chunks.push(next.value)
            }
          } finally { reader.releaseLock() }
          bytes = new Uint8Array(Buffer.concat(chunks, total))
        } catch { return { ok: false, message: request.signal.aborted ? "cancelled" : "Image download failed" } }
      }
      if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, message: "Image API output exceeds 50 MB" }
      const mime = detectMediaMime(bytes)
      const type = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpeg" : mime === "image/gif" ? "gif" : mime === "image/webp" ? "webp" : undefined
      if (!type || item.media_type && item.media_type !== mime) return { ok: false, message: "Image API output is not a supported raster image" }
      images.push({ bytes, type })
    }
    return images.length ? { ok: true, images, model: ref.model } : { ok: false, message: "Image API returned no image" }
  }
  return async (request) => {
    const outcome = await send(request)
    if (outcome.ok || request.signal.aborted) return outcome
    // A plan the ChatGPT login does not allow the model for: 401 no_matching_rule. Retry once with the model every plan has, and remember it.
    if (last?.adapter === "codex-oauth" && PLAN_REFUSED.test(outcome.message)) {
      const refused = last.model
      // The fallback itself refused: the model is not the cause, so the backend's own answer goes to the caller as it is.
      if (refused === CODEX_PLAN_FALLBACK_MODEL) return outcome
      const retry = await send(request, { model: CODEX_PLAN_FALLBACK_MODEL, adapter: "codex-oauth" })
      if (retry.ok) {
        rememberedModel.set(refused, CODEX_PLAN_FALLBACK_MODEL)
        return { ...retry, fellBackFrom: refused }
      }
      // The fallback failed for its own reason (timeout, cancel, server error): that reason is what the caller needs, not a claim about the plan.
      if (!PLAN_REFUSED.test(retry.message)) return retry
      return { ok: false, message: `this ChatGPT plan can't use ${refused}; use ${CODEX_PLAN_FALLBACK_MODEL}` }
    }
    const configured = input.settings.model ? imageModelRef(input.settings.model) : undefined
    const usesDefault = !configured || configured.provider === "openai" && configured.model === DEFAULT_API_IMAGE_MODEL
    if (!usesDefault || last?.adapter === "codex-oauth" || !REFUSED_MODEL.test(outcome.message)) return outcome
    const retry = await send(request, { model: FALLBACK_IMAGE_MODEL })
    return retry.ok ? { ...retry, fellBackFrom: DEFAULT_API_IMAGE_MODEL } : outcome
  }
}
