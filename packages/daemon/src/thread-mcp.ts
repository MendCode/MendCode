import { randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { z } from "zod"
import type { Clock, TurnInput } from "@mendcode/kernel"
import { PROGRAM_NAME } from "@mendcode/program"
import type { TaskInput } from "@mendcode/protocol"
import type { BridgeEngine } from "./thread-mcp-policy"
export { threadMcpEnabled } from "./thread-mcp-policy"
import type { ThreadPort, ThreadResult } from "@mendcode/tools"
import type { createOrchestrationReceipts } from "./orchestration-receipts"

const target = { sessionId: z.string().min(4).max(64) }
const paging = { limit: z.number().int().min(1).max(10).optional(), before: z.string().max(100).optional() }
const reading = { ...paging, offset: z.number().int().min(0).optional() }
/** The list takes up to 100 (a larger number is not an error: 100 come back); read and search pages stay at 10. */
const listing = { limit: z.number().min(1).optional(), query: z.string().min(1).optional(), state: z.enum(["busy", "idle"]).optional() }
const retry = { clientRequestId: z.string().min(1).max(128).optional() }
/** The engines delegate_task takes; another catalog engine (OpenCode, Cursor) runs whole sessions only. */
const DELEGATE_ENGINE = /^(native|claude|codex|pi|acp:[a-zA-Z0-9_.-]+)$/
/** Model ids named per engine in the bridge's instructions; the rest are counted, and `mendcode models` lists them. */
const MODELS_PER_ENGINE = 10
const schemas = {
  thread_list: z.strictObject(listing),
  thread_create: z.strictObject({ title: z.string().min(1).max(80), ...retry }),
  thread_message: z.strictObject({ ...target, text: z.string().min(1).max(8_000), ...retry }),
  thread_wait: z.strictObject({ ...target, timeoutSeconds: z.number().int().min(1).max(120).optional() }),
  thread_read: z.strictObject({ ...target, ...reading }),
  thread_search: z.strictObject({ ...target, ...paging, query: z.string().min(1).max(8_000) }),
  thread_interrupt: z.strictObject({ ...target, ...retry }),
  delegate_task: z.strictObject({
    description: z.string().min(1).max(80), prompt: z.string().min(1).max(20_000),
    engine: z.string().regex(DELEGATE_ENGINE).optional(),
    model: z.string().min(1).max(200).optional().describe("This child's model, exact id"),
    variant: z.string().min(1).max(80).optional().describe("This child's reasoning effort: low, medium, high, xhigh"),
    effort: z.string().min(1).max(80).optional().describe("Same as variant"),
    agent: z.string().min(1).max(64).optional(), background: z.boolean().optional(),
    task_id: z.string().min(1).max(80).optional(),
    bare: z.boolean().optional(),
    ...retry,
  }),
  task_progress: z.strictObject({ task_id: z.string().min(1).max(80).optional() }),
  orchestrator_capabilities: z.strictObject({}),
}
type Name = keyof typeof schemas
const descriptions: Record<Name, string> = {
  thread_list: "List other local threads in this project, newest first: id (use it as printed), state when busy, age, title. 10 by default, limit up to 100; query (title) and state narrow it.",
  thread_create: "Create an idle sub-agent under this chat, with inherited permissions; thread_message starts it. It is not a chat of the user's: for a new chat, session or thread they ask for, use the threads tool, action=start.",
  thread_message: "Send a self-contained message to another project thread. Normal approvals and peer rate limits apply.",
  thread_wait: "Wait until a project thread is idle and read its latest answer. Timeout does not cancel it.",
  thread_read: "Read a bounded, redacted page of another project thread (messages cut short). limit=1 reads the newest message whole (up to 24000 characters; offset reads on). Reasoning is excluded.",
  thread_search: "Search a bounded page of another project thread. Follow the before cursor for older history.",
  thread_interrupt: "Interrupt the running turn of another project thread.",
  delegate_task: "Start a sub-agent (not a new chat) on any configured engine, with its own model and effort (xhigh etc.) in this call, with fresh context and inherited permission ceiling. Default: async; background=false waits for completion. task_id continues a child you started, with its history; add model to go on with another model (after a usage limit, or a cheaper one). bare=true (task_bare, only if the user asks): no instructions, memories or skills.",
  task_progress: "Use only when the user asks how far along a running sub-agent is (yours, or one started with delegate_task): a short summary from a cheap model of what it has done, what it is doing now and what seems left, with a labelled estimate or \"cannot estimate\". task_id is optional when one sub-agent runs; a finished or unknown one is answered plainly. Do not call it to poll.",
  orchestrator_capabilities: "Describe this process's project-scoped thread tools and limits.",
}
const tools = Object.entries(schemas).map(([name, schema]) => ({ name, description: descriptions[name as Name], inputSchema: z.toJSONSchema(schema), annotations: { readOnlyHint: ["thread_list", "thread_read", "thread_search", "thread_wait", "task_progress", "orchestrator_capabilities"].includes(name) } }))

/**
 * What the other harness's model is told about delegation (MCP `instructions`, which Claude Code puts in its system prompt; Codex
 * gets them in its developer instructions): delegate_task runs MendCode's models, by engine, besides the harness's own. Without
 * them a Claude Code model asked for a GPT sub-agent saw only its Agent tool's Claude models and said the model did not exist.
 */
export function threadInstructions(input: { engine: BridgeEngine; models: ReadonlyArray<{ id: string; engine: string }> }): string {
  const groups = new Map<string, string[]>()
  for (const model of input.models) if (model.engine !== input.engine && DELEGATE_ENGINE.test(model.engine)) groups.set(model.engine, [...(groups.get(model.engine) ?? []), model.id])
  const listed = [...groups].map(([engine, ids]) => `${engine}: ${ids.slice(0, MODELS_PER_ENGINE).join(", ")}${ids.length > MODELS_PER_ENGINE ? ` (+${ids.length - MODELS_PER_ENGINE} more)` : ""}`)
  const call = input.engine === "codex" ? "tools.mcp__mendcode_threads__delegate_task (a nested tool of exec)" : "mcp__mendcode_threads__delegate_task"
  return [
    `Sub-agents on MendCode's models, not only this harness's own (your own sub-agent tool runs only those): ${call}, with model an exact id below and engine its group (none for native). A model the user names is one of these ids; never say it does not exist without looking here.${input.engine === "claude" ? ` If it is deferred, load it with ToolSearch "select:mcp__mendcode_threads__delegate_task".` : ""}`,
    `When the user asks how far along a running sub-agent is, call ${input.engine === "codex" ? "tools.mcp__mendcode_threads__task_progress" : "mcp__mendcode_threads__task_progress"}: it summarizes the sub-agent's recorded work; never answer that progress cannot be known.`,
    ...(listed.length ? [`Models: ${listed.join("; ")}. \`${PROGRAM_NAME} models\` lists all.`] : []),
  ].join("\n")
}

type Lease = {
  token: string
  turn: TurnInput
  touched: number
  calls: number
  /** Calls running or waiting their turn; one runs at a time. */
  pending: number
  queue: Promise<void>
  retries: Map<string, { digest: string; result: ThreadResult }>
  controller: AbortController
  /** `threadInstructions` for this lease's engine and the catalog when it opened. */
  instructions: string
  allowed(): boolean
  run(name: Name, args: Record<string, unknown>, signal: AbortSignal): Promise<ThreadResult>
  release(): void
}
const IDLE_MS = 10 * 60_000
/** How long an ended turn's token still answers for its session's next turn. A live turn's lease lasts as long as the turn. */
const MAX_MS = 60 * 60_000
const MAX_BODY = 64 * 1024
const json = (body: unknown, status = 200) => Response.json(body, { status })
const content = (text: string, isError = false) => ({ content: [{ type: "text", text }], isError })

/** Stateless Streamable HTTP MCP. Loaded on first opted-in turn; never mounted on the daemon's remote API. */
export function createThreadMcp(options: {
  clock: Clock
  /** Tests inject a listener without opening a socket. */
  listen?(handler: (request: Request) => Promise<Response>): { url: string; stop(): void }
}) {
  const leases = new Set<Lease>()
  let listener: { url: string; stop(): void } | undefined
  /** The port the last listener had: a new one takes it again, so a Claude Code process kept alive keeps reaching its server. */
  let lastPort: number | undefined
  /**
   * Tokens of turns that ended, with their session and the end of their lifetime. A Claude Code process kept alive for its background
   * agents was started with an earlier turn's token; the next turn of the same session joins that process, so its token answers for
   * that session's live lease, and never for another session's or past an hour after that session's latest turn started or ended.
   */
  const retired = new Map<string, { sessionId: string; until: number; /** False for a turn that was cancelled: its token is revoked, only still scrubbed from output. */ reusable: boolean }>()
  const RETIRED_MAX = 64
  /** Tokens a process that still runs was started with: their hour does not run while it does. Each still answers only for a live turn of its session. */
  const held = new Map<string, number>()
  const live = (token: string, until: number, now: number) => until > now || held.has(token)
  function retire(lease: Lease, reusable: boolean) {
    const now = options.clock.now()
    for (const [token, entry] of retired) if (!live(token, entry.until, now)) retired.delete(token)
    retired.set(lease.token, { sessionId: lease.turn.sessionId, until: now + MAX_MS, reusable })
    for (const token of retired.keys()) if (retired.size > RETIRED_MAX && !held.has(token)) retired.delete(token)
  }
  /** The live lease of the session an ended turn's `bytes` token belonged to, when that token's hour has not run out. */
  function successor(bytes: Buffer): Lease | undefined {
    const found = [...retired].find(([token]) => bytes.length === token.length && timingSafeEqual(bytes, Buffer.from(token)))
    const entry = found?.[1]
    if (!entry?.reusable || !live(found![0], entry.until, options.clock.now())) return undefined
    return [...leases].reverse().find((lease) => lease.turn.sessionId === entry.sessionId && valid(lease))
  }
  /** `text` without the lease's token or any earlier token of its session: a kept process still holds the earlier one and may echo it. */
  function redact(lease: Lease, text: string): string {
    let out = text.replaceAll(lease.token, "[redacted]")
    for (const [token, entry] of retired) if (entry.sessionId === lease.turn.sessionId) out = out.replaceAll(token, "[redacted]")
    return out
  }
  const valid =(lease: Lease) => leases.has(lease) && !lease.controller.signal.aborted && !lease.turn.signal.aborted && lease.allowed() && options.clock.now() - lease.touched < IDLE_MS

  async function handle(request: Request): Promise<Response> {
    // No browser origins, redirects, remote hosts or alternate routes: protects the localhost bearer boundary.
    if (!listener || request.url !== listener.url || request.headers.has("origin")) return new Response(null, { status: 403 })
    const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? ""
    const bytes = Buffer.from(bearer)
    const lease = [...leases].find((entry) => bytes.length === entry.token.length && timingSafeEqual(bytes, Buffer.from(entry.token))) ?? successor(bytes)
    if (!lease || !valid(lease)) return new Response(null, { status: 401 })
    if (request.method === "GET") return new Response(null, { status: 405 })
    if (request.method !== "POST") return new Response(null, { status: 405 })
    if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 })
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response(null, { status: 413 })
    let body = ""
    const reader = request.body?.getReader()
    if (reader) {
      let bytes = 0
      const decoder = new TextDecoder()
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > MAX_BODY) { await reader.cancel(); return new Response(null, { status: 413 }) }
        body += decoder.decode(chunk.value, { stream: true })
      }
      body += decoder.decode()
    }
    let message: { jsonrpc?: string; id?: string | number; method?: string; params?: any }
    try { message = JSON.parse(body) } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }) }
    if (!message || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (message.id !== undefined && typeof message.id !== "string" && typeof message.id !== "number")) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } })
    if (!valid(lease)) return new Response(null, { status: 401 })
    lease.touched = options.clock.now()
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id: message.id, result })
    const error = (code: number, text: string) => json({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })
    if (message.id === undefined) return new Response(null, { status: 202 })
    if (message.method === "initialize") return reply({ protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(message.params?.protocolVersion) ? message.params.protocolVersion : "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mendcode-threads", version: "1" }, instructions: lease.instructions })
    if (message.method === "ping") return reply({})
    if (message.method === "tools/list") return reply({ tools })
    if (message.method !== "tools/call") return error(-32601, "Unknown method")
    const name = message.params?.name as Name
    if (typeof name !== "string" || !Object.hasOwn(schemas, name)) return error(-32602, "Unknown tool")
    const parsed = schemas[name].safeParse(JSON.parse(redact(lease, JSON.stringify(message.params?.arguments ?? {}))))
    if (!parsed.success) return error(-32602, "Invalid tool arguments")
    const retryId = "clientRequestId" in parsed.data ? parsed.data.clientRequestId : undefined
    const retryKey = typeof retryId === "string" ? `${name}:${retryId}` : undefined
    const digest = JSON.stringify(parsed.data)
    const previous = retryKey ? lease.retries.get(retryKey) : undefined
    if (previous && previous.digest !== digest) return error(-32602, "Conflicting clientRequestId")
    if (++lease.calls > 200) return reply(content("Bridge call limit reached: 200 calls in this turn", true))
    // One call runs at a time. Claude Code sends parallel tool calls together, so a call that comes while another runs waits its turn.
    const before = lease.queue
    let done!: () => void
    lease.queue = new Promise<void>((resolve) => { done = resolve })
    lease.pending++
    try {
      await before
      if (!valid(lease)) return reply(content("Bridge released or disabled", true))
      const result = await lease.run(name, parsed.data, lease.controller.signal)
      if (!valid(lease)) return reply(content("Bridge released or disabled", true))
      const text = result.ok ? result.output : result.message
      const output = content(redact(lease, text), !result.ok)
      if (retryKey) lease.retries.set(retryKey, { digest, result: result.ok ? { ok: true, output: redact(lease, text) } : { ok: false, message: redact(lease, text) } })
      return reply(output)
    } catch (error) {
      // The cause goes back to the engine that called (a limit, an unknown task, a model that does not exist): "failed" alone left it guessing.
      const cause = redact(lease, error instanceof Error ? error.message : String(error)).slice(0, 2_000)
      return reply(content(cause ? `Thread operation failed: ${cause}` : "Thread operation failed", true))
    }
    finally {
      lease.pending--
      done()
    }
  }

  return {
    handle,
    open(input: {
      engine: BridgeEngine
      turn: TurnInput
      allowed(): boolean
      threads: ThreadPort
      create(title: string): Promise<ThreadResult>
      delegate(args: TaskInput, signal: AbortSignal): Promise<ThreadResult>
      /** A short summary of how far along a running sub-agent is (cheap model, on demand); absent: `task_progress` says it is unavailable. */
      progress?(taskId: string | undefined, signal: AbortSignal): Promise<string>
      /** Normal host tool policy, including explicit deny; rechecked after approval. */
      authorize(name: string, args: Record<string, unknown>, read: boolean): Promise<boolean>
      receipts?: { project: string; run: ReturnType<typeof createOrchestrationReceipts>["run"] }
      /** The catalog's models with the engine that runs each (`native`, `codex`, `acp:<name>`), named in the instructions. */
      models?: ReadonlyArray<{ id: string; engine: string }>
    }) {
      if (!input.allowed() || input.turn.signal.aborted) throw new Error("Bridge disabled or turn cancelled")
      listener ??= options.listen?.(handle) ?? (() => {
        const serve = (port: number) => Bun.serve({ hostname: "127.0.0.1", port, maxRequestBodySize: MAX_BODY, idleTimeout: 0, fetch: handle })
        let server: ReturnType<typeof serve>
        // The last port again when it is free, so a kept process's config still points here; any free port otherwise.
        try { server = serve(lastPort ?? 0) } catch { server = serve(0) }
        lastPort = server.port
        return { url: `http://127.0.0.1:${server.port}/mcp`, stop: () => void server.stop(true) }
      })()
      // A kept process cannot be given a new token, so its old one lasts the hour after this session's latest turn started or ended.
      const openedAt = options.clock.now()
      for (const entry of retired.values()) if (entry.sessionId === input.turn.sessionId && entry.reusable && entry.until > openedAt) entry.until = openedAt + MAX_MS
      const controller = new AbortController()
      let configFile: string | undefined
      const lease: Lease = {
        token: randomBytes(32).toString("hex"), turn: input.turn, touched: options.clock.now(), calls: 0, pending: 0, queue: Promise.resolve(), retries: new Map(), controller,
        instructions: threadInstructions({ engine: input.engine, models: input.models ?? [] }),
        allowed: input.allowed,
        async run(name, args, signal) {
          if (name === "orchestrator_capabilities") return { ok: true, output: "Local project only. create, message, wait, read, search, interrupt, delegate_task, task_progress (how far along a running sub-agent is, only when the user asks). Full tier; normal approvals; child permission ceiling; the token lasts for the turn and lapses after 10 idle minutes until the process starts again. 200 calls per turn; calls sent together run one after another. delegate_task children: 4 running at once per agent and 16 in the conversation by default (the user changes both in /settings, Subagents); a limit error says the current number. No engine-internal child projection." }
          const read = name === "thread_list" || name === "task_progress" || (["thread_read", "thread_search", "thread_wait"].includes(name) && input.threads.granted(String(args.sessionId)))
          if (!await input.authorize(name, args, read) || !valid(lease)) return { ok: false, message: "Thread operation denied" }
          const execute = async (): Promise<ThreadResult> => {
            switch (name) {
              case "thread_list": return input.threads.list(args.limit as number | undefined, { query: args.query as string | undefined, state: args.state as "busy" | "idle" | undefined })
              case "thread_create": return input.create(String(args.title))
              case "thread_message": return input.threads.message(args as { sessionId: string; text: string })
              case "thread_read": return input.threads.read(args as { sessionId: string; limit?: number; before?: string; offset?: number })
              case "thread_search": return input.threads.search(args as { sessionId: string; query: string; limit?: number; before?: string })
              case "thread_wait": return input.threads.wait({ ...args as { sessionId: string; timeoutSeconds?: number }, signal })
              case "thread_interrupt": return input.threads.interrupt(args as { sessionId: string })
              case "task_progress": return input.progress ? { ok: true, output: redact(lease, await input.progress(args.task_id as string | undefined, signal)) } : { ok: false, message: "Sub-agent progress is not available here" }
              case "delegate_task": {
                const { effort, ...rest } = args as TaskInput & { effort?: string }
                if (effort && rest.variant && effort !== rest.variant) return { ok: false, message: `effort ${effort} and variant ${rest.variant} differ; pass one` }
                return input.delegate({ ...rest, ...(effort ? { variant: effort } : {}), background: args.background !== false }, signal)
              }
            }
          }
          if (input.receipts && typeof args.clientRequestId === "string") return input.receipts.run({ project: input.receipts.project, owner: input.turn.sessionId, operation: name, requestId: args.clientRequestId, args, execute: async () => {
            const result = await execute()
            return result.ok ? { ok: true, output: redact(lease, result.output) } : { ok: false, message: redact(lease, result.message) }
          } })
          const previous = typeof args.clientRequestId === "string" ? lease.retries.get(`${name}:${args.clientRequestId}`) : undefined
          if (previous) return previous.result
          return execute()
        },
        release() {
          if (!leases.delete(lease)) return
          // A cancelled turn revokes its token; only a turn that ended on its own leaves it for the next turn of the session.
          retire(lease, !input.turn.signal.aborted)
          controller.abort()
          input.turn.signal.removeEventListener("abort", lease.release)
          if (configFile) rmSync(path.dirname(configFile), { recursive: true, force: true })
          if (!leases.size) { listener?.stop(); listener = undefined }
        },
      }
      leases.add(lease)
      // No fixed cap: the lease ends with its turn (the daemon releases it when the turn ends; cancelling it revokes the token here).
      input.turn.signal.addEventListener("abort", lease.release, { once: true })
      const url = listener.url
      /**
       * Claude Code's `--mcp-config` file, read on every start of its process (a relaunch after a stall, a model change). It is written
       * again when it is gone (macOS cleaning the temporary folder, a write lost to a full disk), so a start never points at a missing
       * file; a released lease never writes its token again.
       */
      const claudeConfig = () => {
        if (!leases.has(lease) || (configFile && existsSync(configFile))) return configFile!
        if (configFile) rmSync(path.dirname(configFile), { recursive: true, force: true })
        configFile = path.join(mkdtempSync(path.join(tmpdir(), "mendcode-thread-mcp-")), "mcp.json")
        try { writeFileSync(configFile, JSON.stringify({ mcpServers: { mendcode_threads: { type: "http", url, headers: { Authorization: `Bearer ${lease.token}` } } } }), { mode: 0o600 }) }
        catch (error) { throw new Error(`[THREAD-MCP]: cannot write Claude Code's MCP config: ${error instanceof Error ? error.message : String(error)}`) }
        return configFile
      }
      /** The process flags, read at each start of the process: a start is this turn using its bridge, so it counts as use. */
      const args = () => {
        if (leases.has(lease) && !lease.turn.signal.aborted && lease.allowed()) lease.touched = options.clock.now()
        if (input.engine === "claude") return ["--mcp-config", claudeConfig()]
        if (input.engine === "codex") return ["-c", `mcp_servers.mendcode_threads.url=${JSON.stringify(url)}`, "-c", `mcp_servers.mendcode_threads.http_headers={Authorization=${JSON.stringify(`Bearer ${lease.token}`)}}`]
        return []
      }
      try {
        const servers = [{ type: "http" as const, name: "mendcode_threads", url, headers: [{ name: "Authorization", value: `Bearer ${lease.token}` }] }]
        if (input.engine === "claude") claudeConfig()
        const scrub = (text: string) => redact(lease, text)
        const stream = () => {
          let held = ""
          return {
            push(text: string) {
              const safe = scrub(held + text)
              const cut = Math.max(0, safe.length - lease.token.length + 1)
              held = safe.slice(cut)
              return safe.slice(0, cut)
            },
            flush() { const safe = scrub(held); held = ""; return safe },
          }
        }
        /** A process started with this token runs: the returned call says it ended. */
        const keep = () => {
          held.set(lease.token, (held.get(lease.token) ?? 0) + 1)
          let dropped = false
          return () => {
            if (dropped) return
            dropped = true
            const left = held.get(lease.token)! - 1
            if (left) held.set(lease.token, left)
            else held.delete(lease.token)
          }
        }
        return { get args() { return args() }, keep, servers, instructions: lease.instructions, scrub, stream, waiting: () => leases.has(lease) && lease.pending > 0, release: lease.release }
      } catch (error) { lease.release(); throw error }
    },
    stop() { for (const lease of [...leases]) lease.release() },
  }
}
