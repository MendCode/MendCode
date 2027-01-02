import { modelParameters } from "./model-parameters"
import { fastFor } from "@mendcode/protocol/wire"
import { cacheHash } from "./cache-policy"
import { chunkBuffers } from "./chunk-buffers"
import { fingerprint, NativeCompactionError } from "./compaction-checkpoint"
import { OPENAI_SHORT_PAUSE, redactSecrets, type ReasoningEffort } from "@mendcode/protocol"
import { orderedParts, withoutUnsupportedImages } from "./history"
import { classifyConnectionError } from "./connection-error"
import { backoffMs, isHostUnreachable, isNetworkError, isQuotaBody, probeUrl } from "./network-wait"
import { createNoticeGuard, providerPause, type createProviderPause } from "./provider-pause"
import { RetryableProviderError, type RequestDocument, type RequestImage, type HostedTool, type HostedToolEvent, type ModelEvent, type ModelMessage, type ModelProvider, type ModelRequest, type ToolSpec } from "./provider"
import { TOOL_SEARCH_NAME, TOOL_SEARCH_WIRE_NAME } from "./tool-discovery"
import { splitSystem } from "./system-split"
import { prepareRequest } from "./request-memory"

const tierName = (value: unknown) => typeof value === "string" && /^[a-z0-9_-]{1,32}$/.test(value) ? value : null

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** An extension or a login can wait indefinitely or call the provider again. Neither owns a permit. */
async function interruptible<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  try { return await Promise.race([run(), cancelled.promise]) }
  finally { signal.removeEventListener("abort", abort) }
}

const functionTool = (tool: ToolSpec) => ({ type: "function", name: tool.name === TOOL_SEARCH_NAME ? TOOL_SEARCH_WIRE_NAME : tool.name, description: tool.description, parameters: tool.parameters, strict: false })

/**
 * Client-executed tool search (docs/tool-discovery.md, "Deferred loading on the ChatGPT backend"): which search result loads which found
 * tool. A found tool is defined once, in the `tool_search_output` of the first successful search that names it. Later searches must not
 * move that definition: every earlier input item stays byte for byte. Repeated finds get an already-loaded notice in `toResponsesInput`.
 * `listed` is what stays in `tools`: everything up to `tool_search`, plus the found tools no
 * search result in this history carries (activated by `code` or by a direct call), which are appended as before.
 */
export function searchLoads(tools: readonly ToolSpec[], messages: readonly ModelMessage[]) {
  const at = tools.findIndex((tool) => tool.name === TOOL_SEARCH_NAME)
  const pending = new Map(at === -1 ? [] : tools.slice(at + 1).map((tool) => [tool.name, tool] as const))
  const loads = new Map<string, ToolSpec[]>()
  const searches = messages.filter((message): message is Extract<ModelMessage, { role: "tool" }> => message.role === "tool" && message.name === TOOL_SEARCH_NAME)
  for (const message of searches) loads.set(message.callId, [])
  for (const message of searches) {
    if (message.isError) continue
    const found: ToolSpec[] = []
    for (const name of message.discoveredTools ?? []) {
      const spec = pending.get(name)
      if (spec && pending.delete(name)) found.push(spec)
    }
    loads.set(message.callId, found)
  }
  return { loads, listed: at === -1 ? [...tools] : [...tools.slice(0, at + 1), ...pending.values()] }
}

/**
 * Neutral history → Responses API `input` items. Tool calls and results are paired by call_id. With `loads` (client-executed tool
 * search) a `tool_search` call and its result are the API's own `tool_search_call` / `tool_search_output` items instead of a function call.
 */
export function toResponsesInput(messages: ModelMessage[], loads?: ReadonlyMap<string, readonly ToolSpec[]>) {
  const items: Record<string, unknown>[] = []
  const loaded = new Set<string>()
  for (const message of messages) {
    if (message.role === "user") {
      const image = (entry: RequestImage) => ({ type: "input_image", image_url: `data:${entry.mime};base64,${entry.base64}` })
      const file = (entry: RequestDocument) => ({ type: "input_file", filename: entry.name, file_data: `data:${entry.mime};base64,${entry.base64}` })
      // Inline attachment tokens: the media sits where its token stands in the sentence.
      const ordered = orderedParts(message)
      items.push({
        role: "user",
        content: ordered
          ? ordered.map((part) => (part.type === "text" ? { type: "input_text", text: part.text } : part.type === "image" ? image(part.image) : file(part.document)))
          : [{ type: "input_text", text: message.content }, ...(message.images ?? []).map(image), ...(message.documents ?? []).map(file)],
      })
    } else if (message.role === "assistant") {
      if (message.content) items.push({ role: "assistant", content: [{ type: "output_text", text: message.content }] })
      for (const call of message.toolCalls) {
        if (call.name === TOOL_SEARCH_NAME && (!call.args || typeof call.args !== "object" || Array.isArray(call.args)))
          throw new Error("Invalid stored tool_search arguments. History was preserved; fork before this call to recover without replaying it.")
        if (loads && call.name === TOOL_SEARCH_NAME) items.push({ type: "tool_search_call", call_id: call.callId, execution: "client", arguments: call.args, status: "completed" })
        else items.push({ type: "function_call", call_id: call.callId, name: call.name === TOOL_SEARCH_NAME ? TOOL_SEARCH_WIRE_NAME : call.name, arguments: JSON.stringify(call.args ?? {}) })
      }
    } else if (loads && message.name === TOOL_SEARCH_NAME) {
      const found = loads.get(message.callId) ?? []
      const repeated = message.isError ? [] : [...new Set(message.discoveredTools ?? [])].filter((name) => loaded.has(name))
      items.push({ type: "tool_search_output", call_id: message.callId, status: "completed", execution: "client", tools: found.map((tool) => ({ ...functionTool(tool), defer_loading: true })) })
      // The API result carries definitions only. A separate tail item distinguishes a repeated find from "no such tool", without
      // unsupported fields on tool_search_output or rewriting earlier results. Only definitions already present in this input count.
      if (repeated.length) items.push({ role: "developer", content: [{ type: "input_text", text: `Tools already loaded: ${repeated.join(", ")}. Use their earlier definitions; they remain available.` }] })
      for (const tool of found) loaded.add(tool.name)
    } else items.push({ type: "function_call_output", call_id: message.callId, output: message.output })
  }
  return items
}

function toResponsesTools(tools: ToolSpec[], hosted: HostedTool[] = [], clientSearch = false) {
  if (tools.some((tool) => tool.name === TOOL_SEARCH_NAME) && tools.some((tool) => tool.name === TOOL_SEARCH_WIRE_NAME))
    throw new Error("Tool discovery wire-name conflict; rename the custom mendcode_tool_search tool before retrying.")
  return [
    ...tools.map((tool) => clientSearch && tool.name === TOOL_SEARCH_NAME ? { type: "tool_search", execution: "client", description: tool.description, parameters: tool.parameters } : functionTool(tool)),
    ...hosted.map((type) => ({ type })),
  ]
}

/** The backend refused a request that used client-executed tool search; the same call is sent again with the search as a plain function. */
class SearchShapeRejected extends Error {}
class EmptyBadRequest extends Error {}
/** A 400 about the tier itself. The parameter the error names decides; a request merely echoed back says nothing. */
function refusesTier(raw: string) {
  const names = (text: unknown) => typeof text === "string" && /\bservice_tier\b/i.test(text)
  try {
    const body = JSON.parse(raw)
    const error = body?.error as string | { param?: unknown; message?: unknown } | undefined
    if (typeof error === "string") return names(error)
    if (error?.param) return error.param === "service_tier"
    // Without an error object only the body's own words count, never the echoed request.
    return error ? names(error.message) : names(body?.message) || names(body?.detail)
  } catch { /* Not JSON: only the text is there. */ }
  return names(raw)
}

class TierRejected extends Error {}

function badRequestKind(raw: string) {
  try {
    const body = JSON.parse(raw), error = body?.error
    if (!error) return
    if (body.status === 400 && Object.keys(body).length === 2 && Object.keys(error).length === 4 &&
        error.message === "Bad Request" && error.type === null && error.code === null && error.param === null) return "empty"
    return "structured"
  } catch { return }
}
/** Sessions remembered as refused; the oldest is forgotten past this many. */
const MAX_REJECTED_SEARCH_SESSIONS = 256

/** What a `web_search_call` did: its queries, the page it opened, or what it looked for on a page. */
function webSearchDetail(item: Record<string, unknown>) {
  const action = item.action as { type?: string; query?: string; queries?: string[]; url?: string; pattern?: string } | undefined
  if (!action) return undefined
  if (action.type === "search") return (action.queries?.length ? action.queries : action.query ? [action.query] : []).join(" · ") || undefined
  if (action.type === "open_page") return action.url
  if (action.type === "find_in_page") return [action.pattern, action.url].filter(Boolean).join(" in ") || undefined
  return undefined
}

const IMAGE_MIME: Record<string, "image/png" | "image/jpeg" | "image/webp"> = { png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", webp: "image/webp" }

/** An `image_generation_call` item: the revised prompt as detail and, once done, the base64 result. */
function imageGenerationEvent(item: Record<string, unknown>, id: string, done: boolean): HostedToolEvent {
  if (!done) return { type: "hosted_tool", id, tool: "image_generation", status: "started" }
  const detail = typeof item.revised_prompt === "string" && item.revised_prompt ? { detail: item.revised_prompt } : {}
  const mime = IMAGE_MIME[String(item.output_format ?? "png").toLowerCase()] ?? "image/png"
  if (item.status !== "completed" || typeof item.result !== "string" || item.result === "") return { type: "hosted_tool", id, tool: "image_generation", status: "failed", ...detail }
  return { type: "hosted_tool", id, tool: "image_generation", status: "completed", ...detail, image: { mime, base64: item.result } }
}

function hostedToolEvent(item: Record<string, unknown> | undefined, done: boolean): HostedToolEvent | undefined {
  if (typeof item?.id === "string" && item.type === "image_generation_call") return imageGenerationEvent(item, item.id, done)
  if (item?.type !== "web_search_call" || typeof item.id !== "string") return undefined
  if (!done) return { type: "hosted_tool", id: item.id, tool: "web_search", status: "started" }
  const detail = webSearchDetail(item)
  return { type: "hosted_tool", id: item.id, tool: "web_search", status: item.status === "failed" ? "failed" : "completed", ...(detail ? { detail } : {}) }
}

function parseArgs(raw: unknown) {
  if (typeof raw !== "string") return raw ?? {}
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return { _raw: raw }
  }
}

/** Streams quiet longer than this are abandoned as stalled (the backend sends progress events well within it). */
export const DEFAULT_STREAM_IDLE_MS = 120_000

/**
 * A signal that follows `parent` and also aborts when `touch()` has not been called for `idleMs`, so a
 * request that never answers, or a stream that goes silent, ends instead of holding the turn forever.
 */
export function idleWatchdog(parent: AbortSignal, idleMs: number, firstMs = idleMs, firstEventMs = idleMs) {
  const controller = new AbortController()
  /** What the request is waiting for: its response headers, the first bytes of the body, or more of a body that already started. */
  let phase: StallPhase = "request"
  let stalledIn: StallPhase | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const onParentAbort = () => controller.abort()
  const arm = (ms: number) => {
    clearTimeout(timer)
    if (ms <= 0) return
    timer = setTimeout(() => ((stalledIn = phase), controller.abort()), ms)
  }
  /** A deadline of its own applies only when it is shorter than the idle limit; otherwise the idle limit covers that wait. */
  const shorter = (ms: number) => (ms > 0 && (idleMs <= 0 || ms < idleMs) ? ms : idleMs)
  // The first touch is the response headers, every later one is bytes of the body.
  const touch = () => {
    const waited = phase
    phase = waited === "request" ? "headers" : "stream"
    arm(waited === "request" ? shorter(firstEventMs) : idleMs)
  }
  parent.addEventListener("abort", onParentAbort, { once: true })
  if (parent.aborted) controller.abort()
  // Until the first touch the shorter `firstMs` applies: a host that accepts the request answers at once.
  arm(shorter(firstMs))
  return {
    signal: controller.signal,
    // A POST may still be uploading well past the response stream's idle timeout.
    upload: (ms: number) => arm(ms),
    touch,
    stalled: () => stalledIn !== undefined,
    /** The wait that ran out, when one did. */
    stalledIn: () => stalledIn,
    /** False while nothing came back at all, not even the response headers. */
    answered: () => phase !== "request",
    dispose: () => (clearTimeout(timer), parent.removeEventListener("abort", onParentAbort)),
  }
}

/** `request`: no response headers yet. `headers`: headers arrived, not one byte of the body. `stream`: the body started and went quiet. */
export type StallPhase = "request" | "headers" | "stream"

/**
 * A stream that keeps sending bytes but yields nothing (a model looping inside a tool call's arguments) never trips
 * the idle watchdog; these end it as a retryable failure instead of holding the turn in "generating".
 */
export const MAX_TOOL_ARGUMENT_CHARS = 1_000_000
/** Bytes of events the caller never sees (argument deltas excluded: they are bounded by their own guard). */
export const MAX_SILENT_STREAM_BYTES = 8 * 1024 * 1024
/** The last RUNAWAY_WINDOW argument chars repeating a unit of at most RUNAWAY_MAX_PERIOD chars ("\n\n\n…", "{}{}…") is a loop. */
const RUNAWAY_WINDOW = 4_096
const RUNAWAY_MAX_PERIOD = 32
const RUNAWAY_CHECK_EVERY = 1_024

function isPeriodic(text: string) {
  for (let period = 1; period <= RUNAWAY_MAX_PERIOD; period++) if (text.slice(period) === text.slice(0, -period)) return true
  return false
}

/** Tracks one response's function-call arguments and returns why they ran away, if they did. */
export function argumentGuard() {
  const calls = new Map<string, { tail: string; total: number; checkedAt: number }>()
  return (itemId: string, delta: string): string | undefined => {
    const call = calls.get(itemId) ?? { tail: "", total: 0, checkedAt: 0 }
    calls.set(itemId, call)
    call.total += delta.length
    call.tail = (call.tail + delta).slice(-RUNAWAY_WINDOW)
    if (call.total > MAX_TOOL_ARGUMENT_CHARS) return `tool call arguments passed ${MAX_TOOL_ARGUMENT_CHARS} chars`
    if (call.tail.length < RUNAWAY_WINDOW || call.total - call.checkedAt < RUNAWAY_CHECK_EVERY) return undefined
    call.checkedAt = call.total
    return isPeriodic(call.tail) ? "tool call arguments keep repeating" : undefined
  }
}

/**
 * The most one SSE event may hold before it ends: a whole tool call (1 MB of arguments) or a generated image (base64) fits many
 * times over. A server that streams bytes without ever ending the event would otherwise grow the buffer for as long as it sends.
 */
export const MAX_SSE_EVENT_BYTES = 64 * 1024 * 1024

/** Splits an SSE byte stream into `data:` payloads (one per event). `onChunk` runs for every chunk read, before parsing. */
export async function* sseData(body: ReadableStream<Uint8Array>, signal: AbortSignal, onChunk: (bytes: number) => void = () => {}, maxEventBytes = MAX_SSE_EVENT_BYTES) {
  const decoder = new TextDecoder()
  // Read line by line: an event ends at an empty line (CRLF or LF). The text of an unfinished line is kept as chunks and joined once:
  // appending to one buffer and searching it again at every read copied a long event (a tool call's whole arguments) once per chunk,
  // 150 ms and 130 MB of peak RSS for a 2 MB event in 16 KB reads.
  let partial: string[] = []
  let data: string[] = []
  /** Bytes read for the event being read (its unfinished line and its `data:` lines so far). */
  let pending = 0
  const reader = body.getReader()
  const buffers = chunkBuffers()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener("abort", cancel, { once: true })
  try {
    while (true) {
      const { value, done } = await reader.read().catch((error: unknown) => {
        if (signal.aborted) return { value: undefined, done: true as const }
        // A connection that drops mid-answer is a network failure, not a broken response.
        const failure = new RetryableProviderError(`[PROVIDER]: stream interrupted: ${error instanceof Error ? error.message : String(error)}`, undefined, isNetworkError(error) ? "network" : "transient")
        if (isHostUnreachable(error)) failure.hostUnreachable = true
        throw failure
      })
      if (done) break
      onChunk(value.byteLength)
      let text = decoder.decode(value, { stream: true })
      buffers.read(value)
      let newline = text.indexOf("\n")
      while (newline >= 0) {
        const raw = partial.length ? partial.join("") + text.slice(0, newline) : text.slice(0, newline)
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
        partial = []
        text = text.slice(newline + 1)
        if (line === "") {
          const event = data.join("\n")
          data = []
          pending = 0
          if (event) yield event
        } else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
        newline = text.indexOf("\n")
      }
      if (text) partial.push(text)
      pending += value.byteLength
      if (pending > maxEventBytes) throw new RetryableProviderError(`[PROVIDER]: one stream event passed ${maxEventBytes} bytes without ending, stream abandoned`)
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    // Leaving early (completion, a failure, a runaway guard) must also stop the body, or the socket keeps filling.
    cancel()
    buffers.done()
  }
}

/** Honor a rate limit in full. Keep the ten-minute cap for other transient errors. */
export function retryAfter(response: Response) {
  const cap = response.status === 429 ? Number.MAX_SAFE_INTEGER : 600_000
  const ms = Number(response.headers.get("retry-after-ms"))
  if (Number.isFinite(ms) && ms > 0) return Math.min(ms, cap)
  const header = response.headers.get("retry-after")
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return seconds > 0 ? Math.min(seconds * 1_000, cap) : undefined
  const date = Date.parse(header)
  return Number.isFinite(date) && date > Date.now() ? Math.min(date - Date.now(), cap) : undefined
}

/**
 * OpenAI Responses API adapter (streaming). Auth is injected by `headers()` so the same adapter
 * serves an API key or a subscription token source; the adapter never reads credentials itself.
 */
export function createResponsesProvider(options: {
  id: string
  model: string
  baseUrl: string
  headers(): Promise<Record<string, string>>
  effort?: ReasoningEffort
  fetch?: Fetch
  /** Every response's headers (also on errors), e.g. to read pushed quota. */
  onResponseHeaders?(headers: Headers): void
  /** Abandon a request or stream after this long without a byte (retryable). */
  idleTimeoutMs?: number
  /**
   * Abandon a request whose response headers have not arrived after this long (retryable). Unset: the idle timeout covers it. Only for
   * a host known to answer at once: the ChatGPT backend sent headers and `response.created` in 1.2 s on a request whose first text
   * took 21.7 s (measured 2026-10-09), while a local server may hold the headers until its model is loaded.
   */
  headerTimeoutMs?: number
  /**
   * Abandon a request whose response headers arrived but whose body has not sent one byte after this long (retryable). Any byte counts,
   * a keep-alive included, so it never measures "no text yet": a model that reasons for minutes has long since sent `response.created`.
   * Unset: the idle timeout covers it. Same condition as `headerTimeoutMs`: only for a host known to start its stream at once.
   */
  firstEventTimeoutMs?: number
  /** Abandon a stream that sends this many bytes without a single event for the caller (retryable). */
  maxSilentStreamBytes?: number
  /** Send the conversation id as a `session_id` header (the ChatGPT backend and Sign in with ChatGPT route their cache by it; API-key hosts do not need it). Default true. */
  routingHeader?: boolean
  /** Read per request: `priority` adds `service_tier: "priority"` (the `/fast` toggle); an explicit `service_tier` parameter still wins. */
  serviceTier?(): "priority" | undefined
  fastSettings?(): import("@mendcode/protocol").Settings
  allowsPriority?(model: string): boolean
  tierRejected?(model: string): void
  /** Hosted tools the host supports; the others a request asks for are left out. All by default. */
  hostedTools?: readonly HostedTool[]
  /** Set for API-key hosts: a 401/403 becomes a clear `[AUTH]` error that names the key instead of a bare status, and an empty tool list sends no tool policy. */
  authHint?: string
  /** Whether a model takes image input; images are replaced by a note when it does not. Every model by default. */
  takesImages?(model: string): boolean
  /** xAI may report uncached input separately when cached_tokens exceeds input_tokens. */
  usageInputIncludesCache?: "auto"
  /** Keep encrypted Responses reasoning for stateless tool-loop replay. */
  reasoningState?: boolean
  /**
   * Send `tool_search` as the API's client-executed tool search, so a found tool is defined in `input` and `tools` never changes
   * (docs/tool-discovery.md). Default: only the ChatGPT backend, where a live canary accepted it (gpt-6.1-sol, 2026-10-12). A host
   * that answers 400 or 422 gets the same call again with the plain function, once, and the session stays on the function.
   */
  clientToolSearch?: boolean
  /** Whether `/responses/compact` may be used. Default: the OpenAI API and the ChatGPT backend. */
  nativeCompaction?: boolean
  /** Body fields the host refuses, removed from every request after the model's parameters and any plugin transform. */
  unsupportedFields?: readonly string[]
  /**
   * Send the stable part of the system prompt as a `developer` message at the head of `input`, and only the memory block chosen per prompt
   * as top-level `instructions`. GPT-6.2 and later append top-level instructions after `input`, outside the cached prefix, so the whole
   * system prompt was read uncached on every call; as the first message it is cached with the conversation, as the official Codex client
   * sends it. The memory block stays in `instructions` so a new memory does not end the cached conversation (docs/prompt-cache.md).
   */
  systemAsDeveloper?: boolean
  pace?: { pacer?: ReturnType<typeof createProviderPause>; account?(): string | undefined; log?(message: string): void }
}): ModelProvider {
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init))
  let refusedPriority: Set<string> | undefined
  const responsesUrl = `${options.baseUrl.replace(/\/$/, "")}/responses`
  const connectionError = (error: unknown) => classifyConnectionError(error, `[PROVIDER]: ${options.id} ${error instanceof Error ? error.message : String(error)}`)
  const guard = createNoticeGuard()
  const notifyHeaders = (headers: Headers) => guard("headers", () => options.onResponseHeaders?.(headers), options.pace?.log ?? ((message) => console.warn(message)))
  const idleMs = options.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_MS
  // 1.6 MB/s shared by 19 uploads is ~82 KiB/s each. Allow 64 KiB/s for large bodies.
  function uploadMs(json: string, base: number) {
    const bytes = Buffer.byteLength(json)
    const header = base > 0 ? Math.min(base, idleMs || base) : idleMs
    return bytes < 512 * 1024 || !header ? header : header + Math.min(600_000, Math.ceil(bytes / 65536 * 1000))
  }
  const maxSilentBytes = options.maxSilentStreamBytes ?? MAX_SILENT_STREAM_BYTES
  const nativeOrigin = options.baseUrl.replace(/\/+$/, "")
  const supportsNative = options.nativeCompaction ?? (nativeOrigin === "https://api.openai.com/v1" || nativeOrigin === "https://chatgpt.com/backend-api/codex")
  const clientToolSearch = options.clientToolSearch ?? nativeOrigin === "https://chatgpt.com/backend-api/codex"
  const rejectedSearch = new Set<string>()
  /** Conversations whose request ran out of the header deadline, and how many times: each one doubles the deadline of that conversation's later requests. */
  const slowHeaders = new Map<string, number>()
  const pacer = options.pace?.pacer ?? providerPause
  /** Public account identity and credential category only: no key/token enters the binding. */
  const bindingOf = (model: string, headers: Headers) => fingerprint({ provider: options.id, origin: nativeOrigin, model, account: headers.get("chatgpt-account-id") ?? "api", protocol: "responses-v1" })
  /** A native checkpoint belongs to one account: a login switched since it was read (a pause can be long) never receives it. */
  function checkAccount(request: Pick<ModelRequest, "nativeContext" | "nativeBinding">, model: string, auth: Record<string, string>) {
    if (request.nativeContext?.length && request.nativeBinding && bindingOf(model, new Headers(auth)) !== request.nativeBinding) throw new NativeCompactionError("stale", "The account changed while the request waited; nothing was sent. Send it again")
  }
  /** The login of a request about to leave, read again after every pause: a token expires and an account changes while it waits. */
  async function admit(request: ModelRequest, read: () => Promise<Record<string, string>>, waiting?: (on: boolean) => void) {
    for (;;) {
      const auth = await read()
      const account = options.pace && (new Headers(auth).get("chatgpt-account-id") || options.pace.account?.())
      const key = account ? fingerprint({ account }) : undefined
      const pause = key ? pacer.wait(key, request.signal, request.onProviderWait, options.pace?.log) : undefined
      if (!pause) return { auth, key }
      waiting?.(true)
      await pause
      waiting?.(false)
    }
  }
  return {
    id: options.id,
    model: options.model,
    async cacheBinding(model) {
      const headers = new Headers(await options.headers())
      const account = headers.get("chatgpt-account-id"), authorization = headers.get("authorization")
      return { provider: options.id, model: model ?? options.model, endpoint: options.baseUrl, auth: account ? "oauth" : authorization && options.authHint ? "api" : "unknown", transport: "responses", ...(account || authorization ? { account: cacheHash(account ?? authorization) } : {}) }
    },
    async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
      // A per-call model brings its own effort (none = the model's default); otherwise the adapter's.
      const effort = request.model ? request.effort : options.effort
      const model = request.model ?? options.model
      const hostedTools = options.hostedTools ? request.hostedTools?.filter((tool) => options.hostedTools!.includes(tool)) : request.hostedTools
      const discovery = request.tools.some((tool) => tool.name === TOOL_SEARCH_NAME)
      const searchSession = `${request.conversationId ?? ""}\n${model}`
      // Kept apart from the request, which lets go of its history before the login is read.
      const checkpoint = { ...(request.nativeContext?.length ? { nativeContext: [{}] } : {}), ...(request.nativeBinding ? { nativeBinding: request.nativeBinding } : {}) }
      const build = (client: boolean) => {
        const messages = withoutUnsupportedImages(request.messages, options.takesImages?.(model) ?? true)
        // Detach frozen schemas before search splits the listed tools from the deferred ones.
        const specs = request.transformBody ? request.tools.map((tool) => Object.isFrozen(tool.parameters) ? { ...tool, parameters: structuredClone(tool.parameters) } : tool) : request.tools
        const search = client ? searchLoads(specs, messages) : undefined
        const tools = toResponsesTools(search?.listed ?? specs, hostedTools, client)
        const system = options.systemAsDeveloper && request.system ? splitSystem(request.system) : undefined
        const built: Record<string, unknown> = {
          model,
          ...(system ? system.chosen ? { instructions: system.chosen } : {} : { instructions: request.system }),
          input: [...(system?.stable ? [{ role: "developer", content: [{ type: "input_text", text: system.stable }] }] : []), ...(request.nativeContext ?? []), ...toResponsesInput(messages, search?.loads)],
          tools,
          // A request without tools (a connection test, a side question) must not name a tool policy on an API-key host, which rejects it.
          // Parallel calls on: the engine runs every call of a step in order, and a model that may batch independent reads and
          // searches into one step needs a third of the round trips (each one re-sends the whole prompt).
          ...(tools.length || !options.authHint ? { tool_choice: request.noTools ? "none" : "auto", parallel_tool_calls: true } : {}),
          ...(request.maxOutputTokens ? { max_output_tokens: Math.max(16, request.maxOutputTokens) } : {}),
          stream: true,
          store: false,
          ...(request.cacheMode !== "off" && request.cacheKey ? { prompt_cache_key: request.cacheKey } : {}),
          ...(effort ? { reasoning: { effort, summary: "auto" } } : {}),
        }
        const body = modelParameters(built, request)
        const settings = options.fastSettings?.() ?? { fastGpt: false, serviceTier: options.serviceTier?.() === "priority" ? "fast" : undefined }
        if (fastFor(settings, { id: model, provider: options.id }, request.fast, body.service_tier) && (settings.fastGpt || body.service_tier === undefined)) body.service_tier = "priority"
        return body
      }
      const finishBody = (body: Record<string, unknown>) => {
        for (const field of options.unsupportedFields ?? []) delete body[field]
        const sentModel = String(body.model)
        if ((body.service_tier === "priority" || body.service_tier === "fast") && (!fastFor({}, { id: sentModel, provider: options.id }, true) || refusedPriority?.has(sentModel) || options.allowsPriority?.(sentModel) === false)) delete body.service_tier
        const key = request.cacheKeyForBody?.(body)
        if (request.cacheKeyForBody) { if (key) body.prompt_cache_key = key; else delete body.prompt_cache_key }
        if (request.cacheMode === "off") delete body.prompt_cache_key
        try { return { key, sentModel, tier: tierName(body.service_tier), json: JSON.stringify(body) } }
        catch (error) { throw connectionError(error) }
      }
      // The header deadline fits a request the host answers at once. One it cannot answer that fast (a body of several megabytes of images, a
      // loaded connection) would run out of the same deadline on every retry and never end, so each time it does the conversation gets twice as long, up to the idle limit.
      const baseMs = options.headerTimeoutMs !== undefined ? options.headerTimeoutMs * 2 ** Math.min(slowHeaders.get(searchSession) ?? 0, 8) : idleMs
      let firstMs = baseMs
      const firstEventMs = options.firstEventTimeoutMs ?? idleMs
      let watchdog: ReturnType<typeof idleWatchdog> | undefined
      const stalled = () => watchdog?.stalled() && !request.signal.aborted
      const ownDeadline = (ms: number) => ms > 0 && (idleMs <= 0 || ms < idleMs)
      const seconds = (ms: number) => `${Math.round(ms / 1_000)}s`
      const stalledError = () => {
        const phase = watchdog?.stalledIn()
        // A deadline of its own names itself and is retried at once: the wait already happened, and the next request is usually answered in a second or two.
        const deadline = phase === "request" && ownDeadline(baseMs)
          ? `did not answer the request in ${seconds(firstMs)}`
          : phase === "headers" && ownDeadline(firstEventMs)
            ? `sent no event in ${seconds(firstEventMs)} after answering`
            : undefined
        if (phase === "request" && ownDeadline(baseMs)) {
          if (!slowHeaders.has(searchSession) && slowHeaders.size >= MAX_REJECTED_SEARCH_SESSIONS) slowHeaders.delete(slowHeaders.keys().next().value!)
          slowHeaders.set(searchSession, (slowHeaders.get(searchSession) ?? 0) + 1)
        }
        return new RetryableProviderError(`[PROVIDER]: ${options.id} ${deadline ?? `no data for ${seconds(idleMs)}`}, stream stalled`, undefined, "network", deadline !== undefined)
      }
      const progress = { silentBytes: 0 }
      // Unpaced calls freeze the route before login. Paced calls wait before building anything.
      const prepare = async (client: boolean, signal: AbortSignal) => {
        const configured = build(client)
        const body = await interruptible(signal, () => request.transformBody!(configured)) ?? configured
        signal.throwIfAborted()
        return finishBody(body)
      }
      const login = async (signal: AbortSignal) => request.headers?.authorization ? request.headers : { ...await interruptible(signal, () => options.headers()), ...request.headers }
      let fresh: Bun.FetchSession | undefined
      const retry = request.badRequestRetry ?? { used: false }
      let replay: ReturnType<typeof finishBody> | undefined
      let admitted: Awaited<ReturnType<typeof admit>> | undefined
      /** For when nothing will be built from the request again: its history and tools must not live as long as the answer streams. */
      const letGo = () => {
        request.releaseAttachments?.()
        const { nativeContext: _context, releaseAttachments: _release, ...kept } = request
        request = { ...kept, system: "", messages: [], tools: [] }
      }
      const dispatch = async (client: boolean, signal: AbortSignal) => {
        signal.throwIfAborted()
        const wire = replay ?? (request.transformBody ? await prepare(client, signal) : finishBody(build(client)))
        const { key, sentModel, json } = wire
        if (!client) letGo()
        replay = !retry.used && (options.id === "openai" || options.id === "chatgpt") ? wire : undefined
        const routeKey = key ?? request.cacheKey
        const routing = request.cacheMode !== "off" && routeKey && options.routingHeader !== false ? { session_id: routeKey } : {}
        let auth = admitted?.auth ?? await login(signal)
        if (signal.aborted) return undefined
        // The body hook can outlast another request's 429, so the pause is asked again where the request leaves.
        const late = admitted?.key ? pacer.wait(admitted.key, request.signal, request.onProviderWait, options.pace?.log) : undefined
        if (late) {
          watchdog?.dispose()
          acquiring = true; await late; acquiring = false
          admitted = await admit(request, () => login(request.signal), (on) => { acquiring = on })
          auth = admitted.auth
          watchdog = idleWatchdog(request.signal, idleMs, baseMs, firstEventMs)
          signal = watchdog.signal
        }
        checkAccount(checkpoint, model, auth)
        firstMs = uploadMs(json, baseMs)
        watchdog?.upload(firstMs)
        try {
          const pending = (request.fetch ?? doFetch)(responsesUrl, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "text/event-stream", ...routing, ...auth },
            ...(fresh ? { session: fresh, keepalive: false } : {}),
            body: json, signal,
          })
          return { pending: pending.then(response => {
            if (response.status !== 400) replay = undefined
            if (client && response.status !== 400 && response.status !== 422) letGo()
            return response
          }), model: sentModel, tier: wire.tier }
        } catch (error) {
          if (signal.aborted) return undefined
          throw connectionError(error)
        }
      }
      let acquiring = false
      const attempt = async function* (client: boolean): AsyncIterable<ModelEvent> {
        admitted = options.pace ? await admit(request, () => login(request.signal), (on) => { acquiring = on }) : undefined
        if (request.signal.aborted) return
        firstMs = baseMs
        watchdog = idleWatchdog(request.signal, idleMs, firstMs, firstEventMs)
        const dispatched = await dispatch(client, watchdog.signal)
        if (dispatched === undefined) return
        for await (const event of streamEvents(dispatched.pending, dispatched.model, dispatched.tier, watchdog!, progress, discovery, client, admitted?.key, request.retryAttempt ?? 0)) {
          progress.silentBytes = 0
          yield event
        }
      }
      // A bare 400 before any SSE data is not evidence against the tool schema.
      // Replay the exact serialized bytes; never run a stateful transform a second time.
      const send = async function* (client: boolean): AsyncIterable<ModelEvent> {
        try { yield* attempt(client) } catch (error) {
          if (!replay || retry.used || request.signal.aborted) throw error
          if (error instanceof TierRejected) {
            // Only a refused priority turns fast off; another tier is dropped from this call alone.
            if (replay.tier === "priority") {
              ;(refusedPriority ??= new Set()).add(replay.sentModel)
              options.tierRejected?.(replay.sentModel)
            }
            const body = JSON.parse(replay.json)
            delete body.service_tier
            replay = { ...replay, json: JSON.stringify(body), tier: null }
          } else if (!(error instanceof EmptyBadRequest)) throw error
          retry.used = true
          watchdog?.dispose()
          watchdog = undefined
          fresh = new Bun.FetchSession()
          yield* attempt(client)
        }
      }
      try {
        try {
          yield* send(clientToolSearch && discovery && !rejectedSearch.has(searchSession))
        } catch (error) {
          if (!(error instanceof SearchShapeRejected)) throw error
          replay = undefined
          // Refused before any event: the same call again with the plain function, once. The session is only remembered when that one is
          // answered, so a request refused for another reason (it fails again here, with its own error) does not switch the shape.
          watchdog?.dispose()
          watchdog = undefined
          let answered = false
          for await (const event of send(false)) {
            if (!answered) {
              answered = true
              if (rejectedSearch.size >= MAX_REJECTED_SEARCH_SESSIONS) rejectedSearch.delete(rejectedSearch.values().next().value!)
              rejectedSearch.add(searchSession)
            }
            yield event
          }
        }
      } catch (error) {
        if (request.signal.aborted && acquiring === false) return
        throw stalled() ? stalledError() : error
      } finally {
        watchdog?.dispose()
        fresh?.close()
      }
      if (stalled()) throw stalledError()
    },
    probe: () => probeUrl({ url: responsesUrl, fetch: doFetch }),
    async nativeBinding(model) {
      if (!supportsNative) return undefined
      const headers = await options.headers()
      return bindingOf(model ?? options.model, new Headers(headers))
    },
    async compact(request) {
      if (!supportsNative) throw new NativeCompactionError("unsupported", "No native adapter for this origin")
      const { auth, key } = await admit(request, () => interruptible(request.signal, () => options.headers())).catch((error: unknown) => {
        if (request.signal.aborted) throw new NativeCompactionError("cancelled", "Native compaction transport failed")
        throw error
      })
      checkAccount(request, request.model ?? options.model, auth)
      let response: Response
      try {
        const { pending } = await prepareRequest(request.signal, () => {
          const body = JSON.stringify({ model: request.model ?? options.model, instructions: request.system, input: [...(request.nativeContext ?? []), ...toResponsesInput(withoutUnsupportedImages(request.messages, options.takesImages?.(request.model ?? options.model) ?? true))], store: false })
          return { pending: doFetch(`${responsesUrl}/compact`, {
            method: "POST", redirect: "error",
            headers: { "content-type": "application/json", accept: "application/json", ...auth },
            // Not a stream: its headers come with the checkpoint, so only the caller's deadline applies.
            body, signal: request.signal,
          }) }
        })
        response = await pending
      } catch {
        throw new NativeCompactionError(request.signal.aborted ? "cancelled" : "http", "Native compaction transport failed")
      }
      notifyHeaders(response.headers)
      if (!response.ok) {
        if (key && response.status === 429) {
          // The header wait is over, so the body needs its own cancel: a 429 that never ends would hold the compaction.
          const text = await new Response(response.body?.pipeThrough(new TransformStream(), { signal: request.signal })).text().catch(() => "")
          if (request.signal.aborted) throw new NativeCompactionError("cancelled", "Native compaction cancelled")
          if (!isQuotaBody(text)) pacer.limited(key, retryAfter(response) ?? backoffMs(request.retryAttempt ?? 0))
        } else await response.body?.cancel()
        throw new NativeCompactionError("http", `Native compaction failed (${response.status})`, response.status)
      }
      if (!response.body) throw new NativeCompactionError("malformed", "Native compaction returned no body")
      const reader = response.body.getReader()
      const cancel = () => void reader.cancel().catch(() => {})
      request.signal.addEventListener("abort", cancel, { once: true })
      const decoder = new TextDecoder()
      let text = "", bytes = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > 8 * 1024 * 1024) throw new NativeCompactionError("oversized", "Native response exceeds 8 MiB")
          text += decoder.decode(chunk.value, { stream: true })
        }
        text += decoder.decode()
        if (request.signal.aborted) throw new NativeCompactionError("cancelled", "Native compaction cancelled")
        let result: { output?: unknown; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } }; id?: unknown }
        try { result = JSON.parse(text) } catch { throw new NativeCompactionError("malformed", "Native compaction returned invalid JSON") }
        if (!result || !Array.isArray(result.output) || !result.output.length || result.output.some((item) => !item || typeof item !== "object" || Array.isArray(item)) || !result.output.some((item) => item.type === "compaction" && typeof item.encrypted_content === "string" && item.encrypted_content.length > 0)) throw new NativeCompactionError("malformed", "Native compaction returned no canonical checkpoint")
        if (Buffer.byteLength(JSON.stringify(result.output)) > 4 * 1024 * 1024) throw new NativeCompactionError("oversized", "Native checkpoint exceeds 4 MiB")
        const requestId = response.headers.get("x-request-id") ?? (typeof result.id === "string" ? result.id : undefined)
        const tokens = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
        // Mapped as a streamed call's usage is: the cached part of the input is cache read, reasoning is the part of output it names.
        const usage = result.usage
        const cached = usage ? Math.min(tokens(usage.input_tokens_details?.cached_tokens), tokens(usage.input_tokens)) : 0
        return { output: result.output as Record<string, unknown>[], ...(requestId ? { requestId } : {}), ...(usage ? { usage: { input: tokens(usage.input_tokens) - cached, output: tokens(usage.output_tokens), reasoning: Math.min(tokens(usage.output_tokens_details?.reasoning_tokens), tokens(usage.output_tokens)), cacheRead: cached, cacheWrite: 0 } } : {}) }
      } finally {
        request.signal.removeEventListener("abort", cancel)
        cancel()
      }
    },
  }

  /** One request and its SSE stream, cancelled by the watchdog's signal (the caller tells a stall from a user cancel). */
  async function* streamEvents(pending: Promise<Response>, model: string, sent: string | null, watchdog: ReturnType<typeof idleWatchdog>, progress: { silentBytes: number }, discovery: boolean, clientSearch: boolean, key?: string, attempt = 0): AsyncIterable<ModelEvent> {
    const { signal } = watchdog
    let response: Response
    try {
      response = await pending
    } catch (error) {
      if (signal.aborted) return
      throw classifyConnectionError(error, `[PROVIDER]: ${options.id} ${error instanceof Error ? error.message : String(error)}`)
    }
    watchdog.touch()
    notifyHeaders(response.headers)
    if (!response.ok || !response.body) {
      // A provider may echo part of a credential in its error body; it is redacted before it reaches logs or the UI.
      const raw = await response.text().catch(() => "")
      const detail = redactSecrets(raw.slice(0, 500)).text
      if (options.authHint && (response.status === 401 || response.status === 403)) throw new Error(`[AUTH]: ${options.id} ${response.status} ${options.authHint} ${detail}`.trim())
      const message = `[PROVIDER]: ${options.id} ${response.status} ${detail}`.trim()
      const badRequest = response.status === 400 ? badRequestKind(raw) : undefined
      if (sent && (sent === "priority" || options.tierRejected) && response.status === 400 && refusesTier(raw)) throw new TierRejected(message)
      if (badRequest === "empty" && (options.id === "chatgpt" || options.id === "openai")) throw new EmptyBadRequest(message)
      if (clientSearch && (response.status === 422 || (response.status === 400 && (!badRequest || /tool_search/i.test(raw))))) throw new SearchShapeRejected(message)
      const quota = response.status === 429 && isQuotaBody(raw)
      if (quota) throw new Error(`${message} (usage limit reached)`)
      if (key && response.status === 429) {
        const delay = (options.pace?.pacer ?? providerPause).limited(key, retryAfter(response) ?? backoffMs(attempt))
        throw new RetryableProviderError(OPENAI_SHORT_PAUSE, delay, "transient", false, true)
      }
      if (response.status === 408 || response.status === 429 || response.status >= 500) throw new RetryableProviderError(message, retryAfter(response))
      throw new Error(message)
    }
    let sawToolCall = false
    const reasoning: Record<string, unknown>[] = []
    const runaway = (why: string) => new RetryableProviderError(`[PROVIDER]: ${options.id} ${why}, stream abandoned`)
    const argumentsRanAway = argumentGuard()
    let clean = true
    const pendingHosted = new Set<string>()
    /** The function calls being written, by output item id: their arguments stream under the item's id, the call is named by its call id. */
    const writing = new Map<string, { callId: string; name: string }>()
    const onChunk = (bytes: number) => {
      watchdog.touch()
      progress.silentBytes += bytes
    }
    for await (const data of sseData(response.body, signal, onChunk)) {
      if (data === "[DONE]") break
      if (progress.silentBytes > maxSilentBytes) throw runaway(`${Math.round(progress.silentBytes / 1024)} KB without output`)
      let event: { type?: string; delta?: string; item_id?: string; item?: Record<string, unknown>; response?: Record<string, unknown>; message?: string; code?: string; error?: { message?: string } }
      try {
        event = JSON.parse(data)
      } catch {
        clean = false
        continue
      }
      switch (event.type) {
        case "response.function_call_arguments.delta": {
          clean = false
          const why = event.delta ? argumentsRanAway(event.item_id ?? "", event.delta) : undefined
          if (why) throw runaway(why)
          progress.silentBytes = 0
          const call = writing.get(event.item_id ?? "")
          if (call && event.delta) yield { type: "tool_input", callId: call.callId, name: call.name, delta: event.delta }
          break
        }
        case "response.output_text.delta":
          if (event.delta) yield { type: "text", delta: event.delta }
          break
        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta":
          if (event.delta) yield { type: "reasoning", delta: event.delta }
          break
        case "response.output_item.added": {
          if (event.item?.type === "function_call" || event.item?.type === "tool_search_call") clean = false
          if (event.item?.type === "function_call" && typeof event.item.id === "string" && typeof event.item.call_id === "string" && typeof event.item.name === "string") writing.set(event.item.id, { callId: event.item.call_id, name: event.item.name })
          const hosted = hostedToolEvent(event.item, false)
          if (hosted) {
            pendingHosted.add(hosted.id)
            yield hosted
          }
          break
        }
        case "response.output_item.done": {
          if (options.reasoningState && event.item?.type === "reasoning" && typeof event.item.encrypted_content === "string") reasoning.push(event.item)
          const hosted = hostedToolEvent(event.item, true)
          if (hosted) {
            pendingHosted.delete(hosted.id)
            yield hosted
          }
          if (event.item?.type === "function_call") {
            sawToolCall = true
            const name = String(event.item.name)
            yield { type: "tool_call", call: { callId: String(event.item.call_id), name: name === TOOL_SEARCH_WIRE_NAME && discovery ? TOOL_SEARCH_NAME : name, args: parseArgs(event.item.arguments) } }
          } else if (clientSearch && event.item?.type === "tool_search_call" && event.item.execution === "client") {
            // The model's search, for the host to run: `arguments` is an object here, not a JSON string.
            sawToolCall = true
            yield { type: "tool_call", call: { callId: String(event.item.call_id), name: TOOL_SEARCH_NAME, args: parseArgs(event.item.arguments) } }
          }
          break
        }
        case "response.completed":
        case "response.incomplete": {
          const usage = event.response?.usage as
            | { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } }
            | undefined
          const applied = tierName(event.response?.service_tier)
          if (usage) {
            const cached = usage.input_tokens_details?.cached_tokens ?? 0
            yield {
              type: "usage",
              usage: { ...(sent || applied ? { tiers: [sent, applied] as [string | null, string | null] } : {}), input: options.usageInputIncludesCache === "auto" && cached > (usage.input_tokens ?? 0) ? usage.input_tokens ?? 0 : Math.max(0, (usage.input_tokens ?? 0) - cached), output: usage.output_tokens ?? 0, reasoning: usage.output_tokens_details?.reasoning_tokens ?? 0, cacheRead: cached, cacheWrite: 0 },
            }
          }
          if (options.reasoningState) {
            const output = event.response?.output
            const blocks = Array.isArray(output) ? output.filter((item) => item?.type === "reasoning" && typeof item.encrypted_content === "string") : reasoning
            if (blocks.length) yield { type: "reasoning_state", state: { provider: options.id, model, blocks } }
          }
          yield { type: "finish", reason: event.type === "response.incomplete" ? "length" : sawToolCall ? "tool_calls" : "stop" }
          return
        }
        case "response.failed":
        case "error": {
          const message = event.error?.message ?? (event.response?.error as { message?: string } | undefined)?.message ?? event.message ?? "stream failed"
          const detail = redactSecrets(String(message).slice(0, 500)).text
          if (isQuotaBody(JSON.stringify(event.response?.error ?? event.error ?? [event.code, message]))) throw new Error(`[PROVIDER]: ${options.id} usage limit reached: ${detail}`)
          throw new RetryableProviderError(`[PROVIDER]: ${options.id} ${detail}`)
        }
      }
    }
    if (signal.aborted) return
    throw RetryableProviderError.incomplete(options.id, clean && sawToolCall === false && pendingHosted.size === 0)
  }
}
