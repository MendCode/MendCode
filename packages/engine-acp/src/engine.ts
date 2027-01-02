import type { BlobRef, PermissionMode, SessionId } from "@mendcode/protocol"
import { createPlanTurnNotes, layoutAttachments } from "@mendcode/protocol/wire"
import { environmentKey, processMcpTurn, realClock, type Clock, type EngineEnvironment, type EnginePort, type EngineRequest, type EngineResolution, type TimerHandle, type TurnInput, type TurnOutcome } from "@mendcode/kernel"
import type { AcpAgentConfig, AcpModelOption } from "./agents"
import { AcpRpcError, createRpcPeer, type RpcPeer } from "./rpc"
import { spawnAcp, type AcpTransport } from "./transport"
import { acpKindPermission, acpUsage, createUpdateMapper, MAX_TEXT, toolContentText } from "./updates"

/** The ACP revision this client speaks. */
export const ACP_PROTOCOL_VERSION = 1
/** An agent process is stopped after this long without a turn; the next turn resumes or starts a session. */
export const DEFAULT_PROCESS_IDLE_MS = 10 * 60_000
/** A session no client shows any more keeps its agent process this long (several hundred MB each): enough to switch back. */
export const RELEASED_PROCESS_IDLE_MS = 60_000
/** A process started while the user writes waits this long for the message, counted again at each saved draft. */
export const PREPARED_PROCESS_IDLE_MS = 2 * 60_000
/** An agent that did not start while the user wrote is not tried again before this, except by a message. */
const PREPARE_RETRY_MS = 60_000
/** How long a cancelled prompt may take to answer before the turn is ended anyway. */
const CANCEL_GRACE_MS = 5_000
const INITIALIZE_TIMEOUT_MS = 60_000
/** An agent that declares this `_meta` capability at `initialize` takes MendCode's guidance as system text in `session/prompt` `_meta`, not as a text the user wrote. */
export const SYSTEM_CONTEXT_META = "mendcode.dev/systemContext"
const SESSION_TIMEOUT_MS = 30_000
const AUTH_REQUIRED = -32000

type Json = Record<string, any>
type PermissionOption = { optionId: string; name: string; kind: string }

type ActiveTurn = {
  input: TurnInput
  mapper: ReturnType<typeof createUpdateMapper>
  waitingUser: boolean
  interrupted: boolean
  watchdog?: TimerHandle
  /** Ends the turn when a cancelled prompt never answers. */
  grace?: TimerHandle
  touch(): void
  finish(outcome: TurnOutcome): void
}

/** The largest file sent to an agent as an embedded resource; bigger ones stay a note. */
const EMBEDDED_MAX_BYTES = 2 * 1024 * 1024
const TEXT_MIME = /^(?:text\/|application\/(?:json|xml|x-yaml|yaml|toml|javascript|typescript|x-sh)\b)/
type Connection = {
  sessionId: SessionId
  agent: string
  /** `environmentKey` of the credentials the process started with. */
  envKey: string
  /** Started for a chat that only thinks an idea through: an agent reads its tools once, when its session opens. */
  strict?: boolean
  transport: AcpTransport
  rpc: RpcPeer
  /** Resolves with the agent's session id once `session/new` or `session/load` answered. */
  ready: Promise<string>
  acpSessionId?: string
  /** The agent session was created by `session/new` and has had no prompt yet: the next one carries `appendSystem`. */
  unprompted?: boolean
  /** Started while the user wrote, and no message came yet. */
  prepared?: boolean
  capabilities: { loadSession: boolean; image: boolean; audio: boolean; embedded: boolean; http: boolean; systemContext: boolean }
  /** The command the agent's `authMethods` name for signing in, when it names one. */
  signIn?: string
  /** The agent's `model` config option, when it offers one, and the value in force. */
  modelOption?: { configId?: string; current?: string }
  /** The agent's session modes (ACP `modes`) and the one in force. */
  modes?: { ids: string[]; current?: string }
  /** The agent's effort option (ACP category `thought_level`) for the model in force, when that model has one: its values and the one in force. */
  effortOption?: { configId: string; values: string[]; current?: string }
  turn?: ActiveTurn
  idle?: TimerHandle
  closed: boolean
}

export type AcpEngineOptions = {
  agents: { get(name: string): AcpAgentConfig | undefined }
  /** The agent (by configured name) a session's model names; undefined when the session's model is not an ACP agent. */
  agentFor(sessionId: SessionId, override?: import("@mendcode/protocol").ModelChoice): string | undefined
  /** The agent's own model value a session's `acp:<name>/<model>` id names; undefined leaves the agent's model as it is. */
  modelFor?(sessionId: SessionId, override?: import("@mendcode/protocol").ModelChoice): string | undefined
  /** Called with the models an agent offers in its `model` config option, each time it lists them. */
  onModels?(agent: string, models: AcpModelOption[]): void
  /** The reasoning effort a session's turn asks for (its model choice's); undefined asks for the agent's default level. */
  effortFor?(sessionId: SessionId, override?: import("@mendcode/protocol").ModelChoice): string | undefined
  /** Called with the levels the agent's effort option offers for one of its models (`[]` when that model has none), each time it lists them. */
  onEfforts?(agent: string, model: string, efforts: string[]): void
  cwdFor(sessionId: SessionId): string
  /** The session's `/env` credentials, in the agent process's environment (ACP has no system prompt to name them in). */
  environment?(sessionId: SessionId): EngineEnvironment | undefined
  /**
   * Text for a project directory the agent should know: what MendCode draws that the agent's terminal does not. ACP has no
   * system prompt, so it is a text block before the first prompt of an agent session; the agent's own prompt stays as it is.
   */
  appendSystem?(cwd: string, sessionId: SessionId): string | undefined
  clock?: Clock
  /** Silence after which a turn is cut. Unset (the default) never cuts one, as the engine's own CLI does not: it times out and
   *  retries its own calls, and a long think can be quiet for minutes. */
  idleMs?: number
  processIdleMs?: number
  /** How long a released session's process stays (RELEASED_PROCESS_IDLE_MS); never longer than `processIdleMs`. */
  releasedIdleMs?: number
  /** Persistent (session, agent) → agent session id, so a restart resumes the conversation when the agent can `session/load`. */
  bindings?: { get(sessionId: SessionId, agent: string): string | undefined; set(sessionId: SessionId, agent: string, acpSessionId: string): void }
  readBlob?(ref: BlobRef): Promise<Uint8Array>
  transportFactory?(input: { agent: string; config: AcpAgentConfig; cwd: string; env: Record<string, string> }): AcpTransport
  trace?: (direction: "in" | "out", line: string) => void
  /** Daemon-owned configuration for an isolated bridge process only. */
  mcpServers?: NonNullable<TurnInput["externalMcp"]>["servers"]
  /** MendCode's own tools (code graph, memory, settings…) for a session, given to an agent that takes HTTP MCP; one that does not runs without them. */
  hostServers?: (sessionId: SessionId) => NonNullable<NonNullable<TurnInput["externalMcp"]>["servers"]>
  waitingForMcp?: (() => boolean) | undefined
}

const fail = (code: string, message: string): TurnOutcome => ({ status: "error", code, message: `[ACP]: ${message}` })

const commandName = (command: string) => command.slice(command.lastIndexOf("/") + 1)

/**
 * The sign-in command an agent's `authMethods` name: a terminal method (`_meta["terminal-auth"]` as Kimi CLI sends it, or
 * `type: "terminal"` with arguments for the agent's own command, as Hermes does), else a command quoted in a description
 * (OpenCode's "Run `opencode auth login`"). MendCode never runs it: signing in may open a browser or ask for a key.
 */
export function signInCommand(methods: unknown, config: { command: string; args?: string[] | undefined }): string | undefined {
  if (!Array.isArray(methods)) return undefined
  const words = (list: unknown) => (Array.isArray(list) ? list.filter((word): word is string => typeof word === "string") : [])
  for (const method of methods as Json[]) {
    const terminal = method?._meta?.["terminal-auth"]
    if (typeof terminal?.command === "string") return [commandName(terminal.command), ...words(terminal.args)].join(" ")
    if (method?.type === "terminal") return [commandName(config.command), ...(config.args ?? []), ...words(method.args)].join(" ")
  }
  for (const method of methods as Json[]) {
    const quoted = typeof method?.description === "string" ? /`([^`]{2,80})`/.exec(method.description)?.[1] : undefined
    if (quoted) return quoted
  }
  return undefined
}

/**
 * OpenCode allows edits, shell and fetches by default and lists no session mode that asks, so in MendCode's ask mode it ran
 * commands nobody approved. Started by MendCode it asks for them (`OPENCODE_PERMISSION`), and MendCode answers by its own mode:
 * full approves at once. A value the user set, in the daemon's environment or the agent's `env`, wins.
 */
export function agentAsksEnv(config: { command: string }): Record<string, string> {
  if (commandName(config.command) !== "opencode" || process.env.OPENCODE_PERMISSION !== undefined) return {}
  return { OPENCODE_PERMISSION: JSON.stringify({ edit: "ask", bash: "ask", webfetch: "ask" }) }
}

const signInMessage =(agent: string, command: string | undefined) => `agent "${agent}" needs you to sign in; ${command ? `run \`${command}\` in a terminal` : "run its own login command"}, then send the message again`

function permissionDetail(params: Json): string {
  const tool: Json = params.toolCall ?? {}
  const parts = [toolContentText(tool.content), tool.rawInput === undefined ? "" : JSON.stringify(tool.rawInput, null, 2)].filter((part) => part !== "")
  return parts.join("\n\n").slice(0, MAX_TEXT)
}

/**
 * Engine for an external agent that speaks the Agent Client Protocol (JSON-RPC 2.0 over the agent's stdio). The agent
 * runs its own loop, tools and model with its own login; MendCode shows the turn, answers `session/request_permission`
 * through the normal approval flow and cancels with `session/cancel`. No file-system or terminal capability is
 * offered, so the agent works in its own sandbox. One process per session stays up between turns.
 */
/** Session mode ids an agent commonly lists for each MendCode permission mode, first match wins. */
// Codex's adapter (codex-acp) lists `read-only`, `agent` and `agent-full-access`; in `read-only` it asks before every edit and command
// and runs what MendCode approves, so it serves every mode that asks, edits too (MendCode approves the writes itself).
const ASKING_MODES = ["default", "read-only"]
const MODE_IDS: Partial<Record<PermissionMode, string[]>> = {
  full: ["dont_ask", "bypassPermissions", "bypass_permissions", "yolo", "agent-full-access"],
  edits: ["accept_edits", "acceptEdits", ...ASKING_MODES],
  ask: ASKING_MODES,
  // Plan and smart need the agent to ask: MendCode answers (or rejects) only the requests the agent sends.
  plan: ASKING_MODES,
  smart: ASKING_MODES,
}

/** How freely an agent mode acts: 2 skips every approval, 1 accepts edits (or is a mode MendCode does not know, such as Codex's `agent`), 0 asks. */
function modeFreedom(id: string | undefined): number {
  if (id === undefined || MODE_IDS.full?.includes(id)) return 2
  return ASKING_MODES.includes(id) ? 0 : 1
}

/** The agent mode id for a MendCode permission mode; undefined when the agent lists none (its mode stays as it is). */
function modeFor(mode: PermissionMode, listed: string[]): string | undefined {
  return MODE_IDS[mode]?.find((id) => listed.includes(id))
}

/** An ACP agent is never told MendCode's mode, so every turn in plan carries a short note; module-wide like the process-per-turn engines of the others. */
const planNotes = createPlanTurnNotes("reply")

export function createAcpEngine(options: AcpEngineOptions): EnginePort & { stop(): void } {
  const clock = options.clock ?? realClock
  const idleMs = options.idleMs
  const processIdleMs = options.processIdleMs ?? DEFAULT_PROCESS_IDLE_MS
  const connections = new Map<SessionId, Connection>()
  const isolatedEngines = new Set<ReturnType<typeof createAcpEngine>>()
  /** When each agent last failed to start ahead of a message. */
  const prepareFailed = new Map<string, number>()

  function close(connection: Connection) {
    if (connection.closed) return
    connection.closed = true
    connection.idle?.cancel()
    if (connections.get(connection.sessionId) === connection) connections.delete(connection.sessionId)
    connection.rpc.close()
  }

  /** The option to select for an answer, preferring the first kind listed; undefined when the agent offered none of them. */
  function pick(options: PermissionOption[], kinds: string[]): string | undefined {
    for (const kind of kinds) {
      const found = options.find((option) => option.kind === kind)
      if (found) return found.optionId
    }
    return undefined
  }

  async function answerPermission(connection: Connection, params: Json, signal: AbortSignal): Promise<unknown> {
    const choices: PermissionOption[] = Array.isArray(params.options) ? params.options.filter((option: any) => option && typeof option.optionId === "string").map((option: any) => ({ optionId: option.optionId, name: String(option.name ?? ""), kind: String(option.kind ?? "") })) : []
    const selected = (optionId: string | undefined) => (optionId === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId } })
    const turn = connection.turn
    if (!turn) return selected(pick(choices, ["reject_once", "reject_always"]))
    const tool: Json = params.toolCall ?? {}
    const permission = acpKindPermission(tool.kind)
    const mode: PermissionMode = turn.input.permissionMode()
    if (mode === "full" || (mode === "edits" && permission === "write")) return selected(pick(choices, ["allow_once", "allow_always"]))
    if (mode === "plan" && permission !== "read") return selected(pick(choices, ["reject_once", "reject_always"]))
    const itemId = turn.mapper.itemOf(tool.toolCallId)
    const request: EngineRequest = {
      kind: "approval",
      title: String(tool.title ?? tool.kind ?? "Agent action").slice(0, 200),
      // An agent that offers no one-time allow remembers any approval: the card says so before the user answers.
      detail: `${permissionDetail(params)}${!pick(choices, ["allow_once"]) && pick(choices, ["allow_always"]) ? "\n\nThis agent can only allow this always: approving lets it repeat this action without asking again." : ""}`,
      tool: String(tool.title ?? tool.kind ?? "tool").slice(0, 200),
      permission,
      ...(itemId ? { itemId } : {}),
      // The agent gave up on this request (`$/cancel_request`, or it went away): the approval card leaves with it.
      signal,
    }
    turn.waitingUser = true
    turn.watchdog?.cancel()
    let answer: EngineResolution
    try {
      answer = await turn.input.ask(request)
    } finally {
      turn.waitingUser = false
      turn.touch()
    }
    if (answer.kind === "approve") return selected(answer.scope === "session" ? pick(choices, ["allow_always", "allow_once"]) : pick(choices, ["allow_once", "allow_always"]))
    if (answer.kind === "deny") return selected(pick(choices, ["reject_once", "reject_always"]))
    return selected(undefined)
  }

  function onRequest(connection: Connection, method: string, params: Json, signal: AbortSignal): Promise<unknown> {
    if (method === "session/request_permission") return answerPermission(connection, params, signal)
    // No fs or terminal capability was advertised, so a well-behaved agent never asks.
    return Promise.reject(new AcpRpcError(`method not supported: ${method}`, -32601))
  }

  /**
   * Reads the `model` select and the effort select (category `thought_level`) from an agent's `configOptions`
   * (session/new, session/load, set_config_option or an update). The effort select follows the model in force: OpenCode
   * lists its variants (`low`, `high`, `max`, `default`…) for a model that has them and leaves the select out otherwise.
   */
  function noteConfig(connection: Connection, configOptions: unknown) {
    if (!Array.isArray(configOptions)) return
    const select = (wanted: (entry: Json) => boolean): Json | undefined => configOptions.find((entry: Json) => entry?.type === "select" && typeof entry.id === "string" && wanted(entry))
    // Options may be grouped: `{ group, name, options: [...] }`.
    const flat = (list: unknown): Json[] => (Array.isArray(list) ? list.flatMap((entry: Json) => (Array.isArray(entry?.options) ? flat(entry.options) : [entry])) : [])
    const option = select((entry) => entry.category === "model" || entry.id === "model")
    if (option) {
      const models: AcpModelOption[] = flat(option.options).filter((entry) => typeof entry?.value === "string" && entry.value).map((entry) => ({ value: entry.value, name: typeof entry.name === "string" && entry.name ? entry.name : entry.value }))
      connection.modelOption = { configId: option.id, ...(typeof option.currentValue === "string" ? { current: option.currentValue } : {}) }
      if (models.length) options.onModels?.(connection.agent, models)
    }
    const effort = select((entry) => entry.category === "thought_level" || entry.id === "effort" || entry.id === "thought_level")
    const values = effort ? flat(effort.options).flatMap((entry) => (typeof entry?.value === "string" && entry.value ? [entry.value as string] : [])) : []
    if (effort && values.length) connection.effortOption = { configId: effort.id, values, ...(typeof effort.currentValue === "string" ? { current: effort.currentValue } : {}) }
    else delete connection.effortOption
    const model = connection.modelOption?.current
    if (model) options.onEfforts?.(connection.agent, model, values.filter((value) => value !== "default"))
  }

  /** Reads the agent's `models` state (availableModels/currentModelId) when it has no `model` config option; switched with `session/set_model`. */
  function noteModels(connection: Connection, state: unknown) {
    const body = state as Json | undefined
    if (connection.modelOption?.configId || !body || !Array.isArray(body.availableModels)) return
    const models: AcpModelOption[] = body.availableModels.filter((entry: Json) => typeof entry?.modelId === "string" && entry.modelId).map((entry: Json) => ({ value: entry.modelId, name: typeof entry.name === "string" && entry.name ? entry.name : entry.modelId }))
    if (!models.length) return
    connection.modelOption = { ...(typeof body.currentModelId === "string" ? { current: body.currentModelId } : {}) }
    options.onModels?.(connection.agent, models)
  }

  /** Reads the agent's session modes (`modes`: availableModes/currentModeId). */
  function noteModes(connection: Connection, state: unknown) {
    const body = state as Json | undefined
    if (!body || !Array.isArray(body.availableModes)) return
    const ids = body.availableModes.flatMap((entry: Json) => (typeof entry?.id === "string" && entry.id ? [entry.id as string] : []))
    if (ids.length) connection.modes = { ids, ...(typeof body.currentModeId === "string" ? { current: body.currentModeId } : {}) }
  }

  function onNotification(connection: Connection, method: string, params: Json) {
    if (method !== "session/update") return
    if (params.sessionId === connection.acpSessionId && params.update?.sessionUpdate === "config_option_update") noteConfig(connection, params.update.configOptions)
    if (params.sessionId === connection.acpSessionId && params.update?.sessionUpdate === "current_mode_update" && connection.modes && typeof params.update.currentModeId === "string") connection.modes.current = params.update.currentModeId
    const turn = connection.turn
    if (!turn || params.sessionId !== connection.acpSessionId) return
    turn.touch()
    turn.mapper.accept(params.update)
  }

  function onClosed(connection: Connection) {
    if (connection.closed) return
    const tail = connection.transport.stderrTail()
    connection.turn?.mapper.finish("error")
    connection.turn?.finish(fail("acp_exited", `agent "${connection.agent}" exited during the turn${tail ? `: ${tail.slice(-1_000)}` : ""}`))
    close(connection)
  }

  async function establishSession(connection: Connection, cwd: string): Promise<string> {
    const { sessionId, agent } = connection
    const mcpServers = [...(options.mcpServers ?? []), ...(connection.capabilities.http ? options.hostServers?.(sessionId) ?? [] : [])]
    const known = options.bindings?.get(sessionId, agent)
    if (known && connection.capabilities.loadSession) {
      try {
        connection.acpSessionId = known
        // The agent replays the history as session/update notifications; with no turn running they are dropped.
        const loaded = (await connection.rpc.request("session/load", { sessionId: known, cwd, mcpServers }, { timeoutMs: SESSION_TIMEOUT_MS })) as Json | undefined
        noteConfig(connection, loaded?.configOptions)
        noteModels(connection, loaded?.models)
        noteModes(connection, loaded?.modes)
        return known
      } catch (error) {
        if (error instanceof AcpRpcError && error.code === AUTH_REQUIRED) throw error
        delete connection.acpSessionId
      }
    }
    const created = (await connection.rpc.request("session/new", { cwd, mcpServers }, { timeoutMs: SESSION_TIMEOUT_MS })) as Json
    if (typeof created?.sessionId !== "string") throw new AcpRpcError("session/new returned no sessionId")
    connection.acpSessionId = created.sessionId
    connection.unprompted = true
    noteConfig(connection, created.configOptions)
    noteModels(connection, created.models)
    noteModes(connection, created.modes)
    return created.sessionId
  }

  function open(sessionId: SessionId, agent: string, config: AcpAgentConfig): Connection {
    const cwd = options.cwdFor(sessionId)
    const environment = options.environment?.(sessionId)
    const transport = options.transportFactory?.({ agent, config, cwd, env: environment?.values ?? {} }) ?? spawnAcp({ command: config.command, args: config.args ?? [], env: { ...agentAsksEnv(config), ...config.env, ...environment?.values }, cwd })
    const connection: Connection = { sessionId, agent, envKey: environmentKey(environment), transport, rpc: undefined as unknown as RpcPeer, ready: Promise.resolve(""), capabilities: { loadSession: false, image: false, audio: false, embedded: false, http: false, systemContext: false }, closed: false }
    connection.rpc = createRpcPeer({
      transport,
      trace: options.trace,
      handlers: {
        onRequest: (method, params, signal) => onRequest(connection, method, params, signal),
        onNotification: (method, params) => onNotification(connection, method, params),
        onClosed: () => onClosed(connection),
      },
    })
    connections.set(sessionId, connection)
    connection.ready = (async () => {
      const init = (await connection.rpc.request(
        "initialize",
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "mendcode", title: "MendCode", version: "2" },
        },
        { timeoutMs: INITIALIZE_TIMEOUT_MS },
      )) as Json
      const capabilities: Json = init?.agentCapabilities ?? {}
      if (options.mcpServers?.length && capabilities.mcpCapabilities?.http !== true) throw new AcpRpcError("agent does not advertise HTTP MCP support; disable its thread bridge opt-in or use an HTTP-capable agent")
      connection.capabilities = { loadSession: capabilities.loadSession === true, image: capabilities.promptCapabilities?.image === true, audio: capabilities.promptCapabilities?.audio === true, embedded: capabilities.promptCapabilities?.embeddedContext === true, http: capabilities.mcpCapabilities?.http === true, systemContext: capabilities._meta?.[SYSTEM_CONTEXT_META] === true }
      const signIn = signInCommand(init?.authMethods, config)
      if (signIn) connection.signIn = signIn
      return establishSession(connection, cwd)
    })()
    // A failed start is reported by runTurn; without this a connection nobody awaits would be an unhandled rejection.
    connection.ready.catch(() => undefined)
    return connection
  }

  async function connectionFor(input: TurnInput, agent: string, config: AcpAgentConfig): Promise<Connection> {
    let connection = connections.get(input.sessionId)
    // A session that switched to another agent restarts on the new one, and on new `/env` credentials.
    if (connection && (connection.agent !== agent || connection.envKey !== environmentKey(options.environment?.(input.sessionId)))) {
      close(connection)
      connection = undefined
    }
    // A Blueprint draft opened or ended: its tool is listed (or gone) only in a session opened again, which an agent that cannot load one would lose.
    if (connection && connection.capabilities.loadSession && (connection.strict === true) !== (input.strictReadOnly === true)) {
      close(connection)
      connection = undefined
    }
    if (!connection) {
      connection = open(input.sessionId, agent, config)
      if (input.strictReadOnly === true) connection.strict = true
    }
    connection.prepared = false
    connection.idle?.cancel()
    // A bridge must not leave a bearer-bearing process waiting for initialization after cancellation.
    const cancelStart = () => close(connection!)
    if (options.mcpServers?.length) {
      input.signal.addEventListener("abort", cancelStart, { once: true })
      if (input.signal.aborted) cancelStart()
    }
    try {
      await connection.ready
    } catch (error) {
      const tail = connection.transport.stderrTail()
      close(connection)
      if (error instanceof AcpRpcError && error.code === AUTH_REQUIRED) throw new AcpRpcError(signInMessage(agent, connection.signIn), AUTH_REQUIRED)
      // An agent that died while starting explains itself on stderr.
      if (tail && !(error instanceof AcpRpcError && error.code !== undefined)) throw new Error(`${error instanceof Error ? error.message : String(error)}: ${tail.slice(-500)}`)
      throw error
    } finally { input.signal.removeEventListener("abort", cancelStart) }
    return connection
  }

  async function content(input: TurnInput, connection: Connection): Promise<Array<Record<string, unknown>>> {
    const block = async (ref: TurnInput["attachments"][number]): Promise<Record<string, unknown>> => {
      // What the agent declared it takes (`promptCapabilities`) is sent as it asks: an image or audio block, or a file as an embedded resource (text as text, anything else as a blob). Otherwise a note says it was not sent.
      const { image, audio, embedded } = connection.capabilities
      const kind = ref.mime.startsWith("image/") ? (image ? "image" : undefined) : ref.mime.startsWith("audio/") ? (audio ? "audio" : undefined) : embedded && ref.bytes <= EMBEDDED_MAX_BYTES ? "resource" : undefined
      if (kind && options.readBlob) {
        const bytes = await options.readBlob(ref).catch(() => undefined)
        if (bytes && kind !== "resource") return { type: kind, mimeType: ref.mime, data: Buffer.from(bytes).toString("base64") }
        if (bytes) {
          const uri = `attachment:///${encodeURIComponent(ref.name ?? ref.sha256.slice(0, 12))}`
          return { type: "resource", resource: TEXT_MIME.test(ref.mime) ? { uri, mimeType: ref.mime, text: Buffer.from(bytes).toString("utf8") } : { uri, mimeType: ref.mime, blob: Buffer.from(bytes).toString("base64") } }
        }
      }
      return { type: "text", text: `[attachment ${ref.name ?? ref.sha256.slice(0, 12)} · ${ref.mime} · not sent]` }
    }
    // Inline attachment tokens: the prompt blocks follow the sentence, each attachment right after its token.
    const layout = layoutAttachments(input.text, input.attachments)
    if (layout) return Promise.all(layout.map((part) => ("text" in part ? { type: "text", text: part.text } : block(input.attachments[part.ref]!))))
    const parts: Array<Record<string, unknown>> = []
    for (const ref of input.attachments) parts.push(await block(ref))
    parts.push({ type: "text", text: input.text })
    return parts
  }

  function startMessage(error: unknown, agent: string): TurnOutcome {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof AcpRpcError && error.code === AUTH_REQUIRED) return fail("acp_auth", message)
    if (/ENOENT|not found|No such file/i.test(message)) return fail("acp_missing", `could not start agent "${agent}": command not found (check acp-agents.json)`)
    return fail("acp_start", `agent "${agent}" did not start: ${message}`)
  }

  return {
    async runTurn(input) {
      if (input.externalMcp) {
        const previous = connections.get(input.sessionId)
        if (previous) close(previous)
        const mcp = input.externalMcp
        const { trace: _trace, ...processOptions } = options
        const isolated = createAcpEngine({ ...processOptions, mcpServers: mcp.servers ?? [], waitingForMcp: mcp.waiting, cwdFor: () => mcp.cwd })
        isolatedEngines.add(isolated)
        const turn = processMcpTurn(input)
        try {
          const outcome = await isolated.runTurn(turn)
          return outcome.status === "error" ? { ...outcome, message: mcp.scrub(outcome.message) } : outcome
        } finally { turn.flushProcessMcp(); isolated.stop(); isolatedEngines.delete(isolated) }
      }
      const agent = options.agentFor(input.sessionId, input.selection?.model)
      if (input.signal.aborted) return { status: "ok" }
      if (!agent) return fail("acp_no_agent", "this session's model is not a configured ACP agent")
      const config = options.agents.get(agent)
      if (!config) return fail("acp_no_agent", `agent "${agent}" is not in acp-agents.json`)
      let connection: Connection
      try {
        connection = await connectionFor(input, agent, config)
      } catch (error) {
        if (input.signal.aborted) return { status: "ok" }
        return startMessage(error, agent)
      }
      if (input.signal.aborted) return { status: "ok" }
      const acpSessionId = connection.acpSessionId as string
      const wanted = options.modelFor?.(input.sessionId, input.selection?.model)
      if (wanted !== undefined && wanted !== connection.modelOption?.current) {
        if (!connection.modelOption) return fail("acp_model", `agent "${agent}" offers no model choice; pick acp:${agent} to use its default`)
        try {
          if (connection.modelOption.configId) {
            const changed = (await connection.rpc.request("session/set_config_option", { sessionId: acpSessionId, configId: connection.modelOption.configId, value: wanted }, { timeoutMs: SESSION_TIMEOUT_MS })) as Json | undefined
            noteConfig(connection, changed?.configOptions)
          } else await connection.rpc.request("session/set_model", { sessionId: acpSessionId, modelId: wanted }, { timeoutMs: SESSION_TIMEOUT_MS })
          connection.modelOption.current = wanted
        } catch (error) {
          return fail("acp_model", `agent "${agent}" did not switch to model "${wanted}": ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      // After the model: the effort select lists that model's levels. No effort asked = the agent's own default level.
      const effortOption = connection.effortOption
      if (effortOption) {
        const asked = options.effortFor?.(input.sessionId, input.selection?.model)
        const level = asked && effortOption.values.includes(asked) ? asked : effortOption.values.includes("default") ? "default" : undefined
        if (level !== undefined && level !== effortOption.current) {
          try {
            const changed = (await connection.rpc.request("session/set_config_option", { sessionId: acpSessionId, configId: effortOption.configId, value: level }, { timeoutMs: SESSION_TIMEOUT_MS })) as Json | undefined
            noteConfig(connection, changed?.configOptions)
            if (connection.effortOption?.configId === effortOption.configId) connection.effortOption.current = level
          } catch (error) {
            return fail("acp_effort", `agent "${agent}" did not switch to effort "${level}": ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      // The agent's own mode follows MendCode's permission mode when it lists a matching one, so it stops asking what MendCode would answer itself.
      const modeId = connection.modes ? modeFor(input.permissionMode(), connection.modes.ids) : undefined
      if (connection.modes && modeId !== undefined && modeId !== connection.modes.current) {
        try {
          await connection.rpc.request("session/set_mode", { sessionId: acpSessionId, modeId }, { timeoutMs: SESSION_TIMEOUT_MS })
          connection.modes.current = modeId
        } catch (error) {
          // Widening the mode only saves round trips. Narrowing it must hold: an agent left in a freer mode never asks, so MendCode could not answer.
          if (modeFreedom(modeId) < modeFreedom(connection.modes.current)) return fail("acp_mode", `agent "${agent}" did not switch to its "${modeId}" mode, so it would run without asking: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const body = await content(input, connection)
      const planNote = planNotes.next(input.sessionId, input.permissionMode() === "plan", input.readOnlyRun === true)
      if (planNote) body.push({ type: "text", text: planNote })
      // A cancel while the agent started or the attachments were read: its abort event is gone, so nothing may be sent now.
      if (input.signal.aborted) {
        if (!connection.closed) connection.idle = clock.setTimer(processIdleMs, () => close(connection))
        return { status: "ok" }
      }
      // A loaded session already holds it in its history.
      const context = connection.unprompted ? options.appendSystem?.(options.cwdFor(input.sessionId), input.sessionId) : undefined
      // Kept from its first message on: a session started ahead and never written to is not resumed, or its first message would miss the context.
      if (connection.unprompted) options.bindings?.set(input.sessionId, agent, acpSessionId)
      connection.unprompted = false
      // An agent that takes system text gets it apart, so its chat neither shows it nor titles the conversation with it.
      const asSystem = context !== undefined && connection.capabilities.systemContext
      const prompt = context && !asSystem ? [{ type: "text", text: context }, ...body] : body
      return new Promise<TurnOutcome>((resolve) => {
        let settled = false
        const cancel = () => {
          if (!connection.closed) connection.rpc.notify("session/cancel", { sessionId: acpSessionId })
        }
        const turn: ActiveTurn = {
          input,
          mapper: createUpdateMapper({ newItemId: input.newItemId, emit: input.emit }),
          waitingUser: false,
          interrupted: false,
          touch() {
            turn.watchdog?.cancel()
            if (settled || turn.waitingUser || idleMs === undefined) return
            turn.watchdog = clock.setTimer(idleMs, () => {
              if (options.waitingForMcp?.()) { turn.touch(); return }
              cancel()
              turn.mapper.finish("interrupted")
              turn.finish(fail("stream_idle", `no activity from "${agent}" for ${Math.round(idleMs / 1000)} s; turn cancelled`))
            })
          },
          finish(outcome) {
            if (settled) return
            settled = true
            turn.watchdog?.cancel()
            turn.grace?.cancel()
            if (connection.turn === turn) delete connection.turn
            if (!connection.closed) connection.idle = clock.setTimer(processIdleMs, () => close(connection))
            resolve(outcome)
          },
        }
        connection.turn = turn
        turn.touch()
        input.signal.addEventListener(
          "abort",
          () => {
            turn.interrupted = true
            cancel()
            // The agent should answer the prompt with stopReason "cancelled"; if it does not, the turn ends anyway and so does the process:
            // a prompt it still runs would send its late updates into the next turn. The next turn starts a process that loads the session.
            turn.grace = clock.setTimer(CANCEL_GRACE_MS, () => {
              turn.mapper.finish("interrupted")
              turn.finish({ status: "ok" })
              close(connection)
            })
          },
          { once: true },
        )
        connection.rpc.request("session/prompt", { sessionId: acpSessionId, prompt, ...(asSystem ? { _meta: { [SYSTEM_CONTEXT_META]: context } } : {}) }).then(
          (result) => {
            const reason = (result as Json | undefined)?.stopReason
            // What the turn used, when the agent says it (cancelled and refused turns were paid for too).
            const usage = acpUsage(result, connection.modelOption?.current ? `${agent}/${connection.modelOption.current}` : agent, turn.mapper.context())
            if (usage) input.emit(usage)
            if (reason === "cancelled" || turn.interrupted) {
              turn.mapper.finish("interrupted")
              return turn.finish({ status: "ok" })
            }
            if (reason === "refusal") {
              turn.mapper.finish("ok")
              return turn.finish(fail("acp_refusal", `agent "${agent}" refused to continue`))
            }
            if (reason === "max_tokens" || reason === "max_turn_requests") {
              turn.mapper.finish("ok")
              return turn.finish(fail("acp_limit", `agent "${agent}" stopped: ${reason === "max_tokens" ? "token limit reached" : "turn request limit reached"}`))
            }
            turn.mapper.finish("ok")
            turn.finish({ status: "ok" })
          },
          (error: unknown) => {
            turn.mapper.finish("error")
            if (turn.interrupted) return turn.finish({ status: "ok" })
            // An agent may accept the session and ask for sign-in only at the prompt (Kimi CLI does).
            if (error instanceof AcpRpcError && error.code === AUTH_REQUIRED) return turn.finish(fail("acp_auth", signInMessage(agent, connection.signIn)))
            turn.finish(fail("acp_turn_failed", error instanceof Error ? error.message : String(error)))
          },
        )
      })
    },
    needsCompaction: () => false,
    // The agent manages its own context.
    compact: async () => ({ status: "ok" }),
    prepare(sessionId) {
      const running = connections.get(sessionId)
      if (running?.turn) return
      const agent = options.agentFor(sessionId)
      const config = agent === undefined ? undefined : options.agents.get(agent)
      if (agent === undefined || !config) return
      // A process kept from an earlier turn has its own, longer wait.
      if (running && (running.agent !== agent || !running.prepared)) return
      if (!running && clock.now() - (prepareFailed.get(agent) ?? Number.NEGATIVE_INFINITY) < PREPARE_RETRY_MS) return
      let connection = running
      if (!connection) {
        try { connection = open(sessionId, agent, config) } catch { prepareFailed.set(agent, clock.now()); return }
        connection.prepared = true
        const started = connection
        // The message that follows starts it again and reports why.
        started.ready.catch(() => { if (!started.closed) prepareFailed.set(agent, clock.now()); close(started) })
      }
      const waiting = connection
      waiting.idle?.cancel()
      waiting.idle = clock.setTimer(Math.min(PREPARED_PROCESS_IDLE_MS, processIdleMs), () => { if (!waiting.turn) close(waiting) })
    },
    release(sessionId) {
      const connection = connections.get(sessionId)
      if (!connection || connection.closed || connection.turn) return
      connection.idle?.cancel()
      connection.idle = clock.setTimer(Math.min(options.releasedIdleMs ?? RELEASED_PROCESS_IDLE_MS, processIdleMs), () => close(connection))
    },
    stop() {
      for (const isolated of isolatedEngines) isolated.stop()
      for (const connection of [...connections.values()]) close(connection)
    },
  }
}
