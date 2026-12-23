import { realpathSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { MAX_FRAME_BYTES, startedQueueIds, visibleEvents,type ChangesReport, type Command, type ItemId, type RestMessage, type RestReadInput, type RestSession, type SessionDetail, type SessionEvent, type SessionId } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import type { SessionActor } from "@mendcode/kernel"
import type { ModelMessage } from "@mendcode/engine-native"
import { sanitizeSession } from "./session-automation"
import { usageProject } from "./usage"
import type { Outcome } from "./session-history"
import { restUsage } from "./session-rest-usage"
import { usageContext, usageTokens } from "@mendcode/protocol/wire"
import { restFileDiffs, restMessageSummary, restRevert, restSessionSummary } from "./session-rest-diff"
import type { SessionPermissionRules } from "./session-permission-rules"
import { DEV_VERSION } from "@mendcode/program"
import { readRestArchives } from "./session-rest-archives"

const CONTEXT_TEXT_LIMIT = 40_000
/** Turns a first tail projection covers; each widening multiplies it by 4. */
const TAIL_TURNS = 12
const TODO_TURNS = 48
/** How full the context was at a turn's last model call, with the window and the point it compacts at when the engine says them; undefined when no call measured it. */
const restContext = (usage: Extract<SessionEvent, { type: "usage.recorded" }>, stated = false) => {
  // A turn's figures are the sum of its records: only a context an engine stated is the last call's, never the sum.
  const tokens = stated ? usage.context : usageContext(usage)
  return tokens === undefined ? undefined : { tokens, ...(usage.contextWindow ? { window: usage.contextWindow } : {}), ...(usage.compactAt ? { compactAt: usage.compactAt } : {}) }
}
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
type Control = Extract<Command, { type: "session.rest.control" }>
type Update = Extract<Command, { type: "session.rest.update" }>
const failure = (code: "invalid_command" | "unknown_session" | "target_mismatch" | "busy", message: string): Outcome<Record<string, unknown>> => ({ ok: false, code, message })
type Cursor = { scope: string; operation: string; anchor: string; order: "asc" | "desc"; previous?: boolean; filters: Pick<RestReadInput, "roots" | "start" | "search" | "archived" | "global" | "scope" | "path"> }
const encode = (value: Cursor) => Buffer.from(JSON.stringify(value)).toString("base64url")
const exact = (directory: string) => { try { return realpathSync(directory) } catch { return path.resolve(directory) } }
/**
 * `usageProject` walks the file system (up to 40 `.git` probes); a directory's answer is reused for 10 s, the newest 2048 directories
 * (a project-wide or global list asks for every session's directory), and folders that share parents walk them once per window.
 */
const projects = new Map<string, { at: number; value: ReturnType<typeof usageProject> }>()
let walks = new Map<string, ReturnType<typeof usageProject> | null>()
let walksAt = 0
function projectOf(directory: string) {
  const now = Date.now()
  const held = projects.get(directory)
  if (held && now - held.at < 10_000) return held.value
  if (now - walksAt >= 10_000) { walks = new Map(); walksAt = now }
  const value = usageProject(directory, walks)
  projects.delete(directory)
  projects.set(directory, { at: now, value })
  if (projects.size > 2_048) projects.delete(projects.keys().next().value!)
  return value
}
/** Project-relative location of a session directory, forward-slashed; "" at the project root. */
const places = new Map<string, { at: number; value: { id: string; root: string; path: string } }>()
/** Directories a list served from an older answer; they are looked at again a few at a time between requests, so no request walks hundreds of folders. */
const stale = new Set<string>()
let refreshing = false
function refreshStale() {
  if (refreshing || stale.size === 0) return
  refreshing = true
  const timer = setTimeout(() => {
    refreshing = false
    for (const directory of [...stale].slice(0, 40)) { stale.delete(directory); projectPlace(directory) }
    refreshStale()
  }, 0)
  timer.unref?.()
}
/** `lazy`: a scan over many sessions accepts the last answer for a directory (up to 10 min old) and refreshes it in the background. */
function projectPlace(directory: string, lazy = false) {
  const now = Date.now()
  const held = places.get(directory)
  if (held && now - held.at < 10_000) return held.value
  if (held && lazy && now - held.at < 600_000) { stale.add(directory); refreshStale(); return held.value }
  const project = projectOf(directory)
  const relative = path.relative(project.directory, exact(directory)).split(path.sep).join("/")
  const value = { id: project.id, root: project.directory, path: relative === ".." || relative.startsWith("../") ? "" : relative }
  places.delete(directory)
  places.set(directory, { at: now, value })
  if (places.size > 2_048) places.delete(places.keys().next().value!)
  return value
}
const normalizePath = (value: string) => value.replaceAll("\\", "/").split("/").filter((segment) => segment && segment !== ".").join("/")
const idle = (state: string) => state === "idle" || state === "error"
const nameOfError = (error: { message: string; code?: string }) => ({ name: error.code === "structured_output" ? "StructuredOutputError" : "UnknownError", data: { message: error.message } })

export function createRestSessions(input: {
  dir: string; store: Store; now(): number
  detail(id: SessionId): SessionDetail | undefined
  model(id: SessionId): RestSession["model"]
  actor(id: SessionId): SessionActor | undefined
  mask(id: SessionId, text: string): string
  /** The session's net change report, or one user message's (`itemId`); undefined when unavailable. */
  changes(id: SessionId, itemId?: string): ChangesReport | undefined
  /** Per-session permission rules the engine evaluates; absent when the embedding keeps none. */
  permissions?: SessionPermissionRules
  /** The daemon's validated startup snapshot; standalone callers read it on creation. */
  archives?: Record<string, number>
}) {
  const { store } = input
  const file = path.join(input.dir, "session-rest.json")
  let archives = input.archives ?? readRestArchives(input.dir)
  const observers = new Set<() => void>()
  const cancellations = new Set<() => void>()
  /** The session's visible events after `afterSeq` (0: all of them). */
  function events(id: SessionId, afterSeq = 0) {
    const result: SessionEvent[] = []
    for (let cursor = afterSeq;;) {
      const page = store.readAfter(id, cursor, 1_000)
      result.push(...page)
      if (page.length < 1_000) break
      cursor = page.at(-1)!.seq
    }
    return visibleEvents(result)
  }
  function safe<T>(id: SessionId, value: T): T {
    const mask = (entry: unknown): unknown => typeof entry === "string" ? input.mask(id, entry) : Array.isArray(entry) ? entry.map(mask) : entry && typeof entry === "object" ? Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, mask(value)])) : entry
    return mask(sanitizeSession(value)) as T
  }
  /** The session's change summary adds up every turn's snapshot: kept per session while its event log has not moved (a few numbers each, newest 64 sessions). */
  const summaries = new Map<SessionId, { seq: string; value: ReturnType<typeof restSessionSummary> }>()
  function changeSummary(id: SessionId, seq: string) {
    const held = summaries.get(id)
    if (held?.seq === seq) return held.value
    const value = restSessionSummary({ store, sessionId: id })
    summaries.delete(id)
    summaries.set(id, { seq, value })
    if (summaries.size > 64) summaries.delete(summaries.keys().next().value!)
    return value
  }
  /** The latest todo write of a session and how many turns it had when looked at (a few objects each, newest 64 sessions). */
  const todoMemo = new Map<SessionId, { turns: number; reverted: number; last: RestMessage["parts"][number] | undefined }>()
  /** `detailed` adds the session's persisted change summary (reads every turn's summary, so single-session reads only). */
  function session(id: SessionId, detailed = false): RestSession | undefined {
    const value = input.detail(id)
    if (!value) return undefined
    const project = projectPlace(value.directory)
    const model = input.model(id)
    const revert = restRevert({ store, sessionId: id })
    const summary = detailed ? changeSummary(id, `${value.lastSeq}:${value.updatedAt}`) : undefined
    const permission = input.permissions?.own(id)
    return safe(id, {
      ...(permission ? { permission: [...permission] } : {}),
      id, slug: id.slice(4).toLowerCase(), projectID: `project_${createHash("sha256").update(project.id).digest("hex").slice(0, 24)}`,
      directory: value.directory, ...(project.path ? { path: project.path } : {}), title: value.title, version: DEV_VERSION, agent: value.agent ?? "build",
      ...(value.parentId ? { parentID: value.parentId } : {}),
      ...(model ? { model } : {}),
      ...(summary ? { summary } : {}),
      ...(revert ? { revert } : {}),
      time: { created: value.createdAt, updated: value.updatedAt, ...(archives[id] !== undefined ? { archived: archives[id] } : {}) },
    })
  }
  /** The transcript as REST messages, secrets not yet masked: callers mask what they return (`safe`), never the whole projection. */
  function project(id: SessionId, afterSeq = 0, trim = true): RestMessage[] {
    const projected: RestMessage[] = []
    const byItem = new Map<string, { message: RestMessage; part: RestMessage["parts"][number] }>()
    const turnMessages = new Map<string, RestMessage[]>()
    const usage = new Map<string, Extract<SessionEvent, { type: "usage.recorded" }>>()
    let current: RestMessage | undefined
    let user: RestMessage | undefined
    const detail = input.detail(id)!
    const model = input.model(id)
    const root = projectOf(detail.directory).directory
    const agent = detail.agent ?? "build"
    const assistantInfo = (itemId: ItemId, at: number, parentID?: ItemId): RestMessage["info"] => ({
      id: itemId, sessionID: id, role: "assistant", time: { created: at }, ...(parentID ? { parentID } : {}), agent, mode: agent, path: { cwd: detail.directory, root },
      ...(model ? { providerID: model.providerID, modelID: model.modelID, ...(model.variant ? { variant: model.variant } : {}) } : {}),
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    // One model call is one step, as in v1: `step-start` opens it and `step-finish` closes it after the step's tool calls with that
    // call's tokens and cost. A turn without a model call (a `!command`, a compaction) has none.
    type Usage = Extract<SessionEvent, { type: "usage.recorded" }>
    let step: { message: RestMessage; tools: boolean; usage?: Usage } | undefined
    let stepCount = 0
    const modelTurns = new Set<string>()
    const usageTurns = new Set<string>()
    const compactionTurns = new Set<string>()
    const lateUsage = new Map<string, Usage>()
    const stepPart = (message: RestMessage, kind: "start" | "finish", extra: Record<string, unknown> = {}): RestMessage["parts"][number] =>
      ({ id: `${message.info.id}:step-${kind}-${++stepCount}`, sessionID: id, messageID: message.info.id, type: `step-${kind}`, ...extra })
    const beginStep = (message: RestMessage, turnId: string) => {
      message.parts.push(stepPart(message, "start"))
      const late = lateUsage.get(turnId)
      lateUsage.delete(turnId)
      step = { message, tools: false, ...(late ? { usage: late } : {}) }
    }
    const closeStep = (reason?: string) => {
      if (!step) return
      const used = step.usage
      step.message.parts.push(stepPart(step.message, "finish", {
        reason: reason ?? (step.tools ? "tool-calls" : "stop"), cost: used?.costMicros !== undefined ? used.costMicros / 1_000_000 : 0,
        tokens: { input: used?.input ?? 0, output: used?.output ?? 0, reasoning: used?.reasoning ?? 0, cache: { read: used?.cacheRead ?? 0, write: used?.cacheWrite ?? 0 } },
        ...(used && restContext(used) ? { context: restContext(used) } : {}),
      }))
      step = undefined
    }
    for (const event of events(id, afterSeq)) {
      if (event.type === "turn.started") { current = undefined; user = undefined; step = undefined; turnMessages.set(event.turnId, []) }
      if (event.type === "item.started") {
        if (event.kind === "compaction") compactionTurns.add(event.turnId)
        if (event.kind === "user_message") {
          closeStep()
          current = { info: { id: event.itemId, sessionID: id, role: "user", time: { created: event.at }, agent: detail.agent ?? "build", ...(model ? { model } : {}) }, parts: [] }
          projected.push(current)
          turnMessages.get(event.turnId)?.push(current)
          user = current
        } else if (!current || current.info.role === "user") {
          current = { info: assistantInfo(event.itemId, event.at, user?.info.id), parts: [] }
          projected.push(current)
          turnMessages.get(event.turnId)?.push(current)
        }
        if ((event.kind === "reasoning" || event.kind === "agent_message" || event.kind === "tool_call") && !compactionTurns.has(event.turnId)) {
          if (event.kind !== "tool_call") modelTurns.add(event.turnId)
          // A model answer after a finished call is the next step; tool calls belong to the step that asked for them.
          // Without usage reports (a provider that sends none) the round ends where tool calls give way to a new answer.
          if (step && event.kind !== "tool_call" && (step.usage || step.tools && !usageTurns.has(event.turnId))) closeStep()
          if (!step && modelTurns.has(event.turnId)) beginStep(current, event.turnId)
          if (step && event.kind === "tool_call") step.tools = true
        }
        const type = event.kind === "reasoning" ? "reasoning" : event.kind === "tool_call" ? "tool" : event.kind === "compaction" ? "compaction" : "text"
        const part: RestMessage["parts"][number] = { id: event.itemId, sessionID: id, messageID: current.info.id, type, ...(type === "compaction" ? { auto: event.meta?.auto === true } : { text: "" }), ...(type === "text" || type === "reasoning" ? { time: { start: event.at } } : {}), ...(type === "tool" ? { tool: event.meta?.tool ?? "tool", callID: event.itemId, state: { status: "running", input: {}, time: { start: event.at } } } : {}) }
        current.parts.push(part)
        byItem.set(event.itemId, { message: current, part })
      } else if (event.type === "item.delta" || event.type === "item.completed") {
        const item = byItem.get(event.itemId)
        if (!item) continue
        const text = event.type === "item.delta" ? String(item.part.text ?? "") + event.text : event.text ?? String(item.part.text ?? "")
        const limit = item.part.type === "tool" ? 6_000 : 40_000
        item.part.text = text.slice(0, limit)
        if (text.length > limit) item.part.truncated = true
        if (event.type === "item.completed") {
          if (item.part.type === "tool") {
            let args: unknown = {}
            try { args = event.toolInput ? JSON.parse(event.toolInput) : {} } catch {}
            const toolInput = args && typeof args === "object" && !Array.isArray(args) ? args : { value: args }
            const previous = item.part.state as { time?: { start?: number } }
            const time = { start: previous?.time?.start ?? event.at, end: event.at }
            item.part.state = event.status === "ok"
              ? { status: "completed", input: toolInput, output: item.part.text, title: String(item.part.tool), metadata: {}, time }
              : { status: "error", input: toolInput, error: String(item.part.text || event.status), metadata: {}, time }
            // The accepted `StructuredOutput` arguments are the message's structured answer (v1 `info.structured`).
            if (event.status === "ok" && event.meta?.structured === true && event.text !== undefined) {
              try { item.message.info.structured = JSON.parse(event.text) } catch { /* over the inline limit: only the tool part shows it */ }
            }
          } else if (item.part.time) item.part.time = { ...(item.part.time as { start: number }), end: event.at }
          if (event.attachments) for (const blob of event.attachments) item.message.parts.push({ id: `${event.itemId}:${blob.sha256.slice(0, 12)}`, sessionID: id, messageID: item.message.info.id, type: "file", mime: blob.mime, filename: blob.name, url: `mendcode:blob:${blob.sha256}`, blob })
        }
      } else if (["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"].includes(event.type) && "turnId" in event && event.turnId) {
        closeStep(event.type === "turn.completed" ? undefined : event.type.slice(5))
        lateUsage.delete(event.turnId)
        for (const message of turnMessages.get(event.turnId) ?? []) if (message.info.role === "assistant") {
          message.info.time.completed = event.at
          message.info.finish = event.type === "turn.completed" ? "stop" : event.type.slice(5)
          if (event.type === "turn.failed") message.info.error = nameOfError(event.error)
        }
      } else if (event.type === "usage.recorded") {
        if (!compactionTurns.has(event.turnId)) {
          modelTurns.add(event.turnId)
          usageTurns.add(event.turnId)
          // A second model call while the first step is still open: the first asked for tools.
          if (step?.usage) closeStep()
          if (!step && current?.info.role === "assistant") beginStep(current, event.turnId)
          if (step) step.usage = event
          else lateUsage.set(event.turnId, event)
        }
        const prior = usage.get(event.turnId)
        // A record without tokens called no model: it does not rename the one that answered.
        const named = prior && usageTokens(event) === 0 ? { provider: prior.provider, model: prior.model } : {}
        usage.set(event.turnId, { ...event, ...named, input: event.input + (prior?.input ?? 0), output: event.output + (prior?.output ?? 0), reasoning: event.reasoning + (prior?.reasoning ?? 0), cacheRead: event.cacheRead + (prior?.cacheRead ?? 0), cacheWrite: event.cacheWrite + (prior?.cacheWrite ?? 0), ...(prior?.costMicros !== undefined || event.costMicros !== undefined ? { costMicros: (prior?.costMicros ?? 0) + (event.costMicros ?? 0) } : {}) })
      }
    }
    for (const [turn, value] of usage) {
      const assistant = turnMessages.get(turn)?.findLast((message) => message.info.role === "assistant")
      if (!assistant) continue
      assistant.info.modelID = value.model
      assistant.info.providerID = value.provider
      if (value.costMicros !== undefined) assistant.info.cost = value.costMicros / 1_000_000
      assistant.info.tokens = { input: value.input, output: value.output, reasoning: value.reasoning, cache: { read: value.cacheRead, write: value.cacheWrite } }
      // `tokens` sums every call of the turn (an engine that records one usage per turn sums its calls); `context` is how full the context was at its last call.
      const context = restContext(value, true)
      if (context) assistant.info.context = context
    }
    for (const message of projected) {
      // The persisted per-message summary survives byte retention (turn snapshots), like v1's `info.summary.diffs`.
      const summary = message.info.role === "user" ? restMessageSummary({ store, sessionId: id, itemId: message.info.id }) : undefined
      if (summary) message.info.summary = summary
      // A list answer carries the longest prefix of parts that fits a frame; the rest is read by the message route (`partsAfter`), which projects untrimmed.
      if (trim) fitParts(message)
    }
    return projected
  }
  /** One pass: sum the parts' sizes and keep the longest prefix that fits a frame (re-measuring the whole message after each pop was quadratic). */
  function fitParts(message: RestMessage) {
    if (message.parts.length > 1) {
      const sizes = message.parts.map((part) => jsonBytes(part) + 1)
      let total = jsonBytes(message.info) + 64
      for (const size of sizes) total += size
      let keep = sizes.length
      while (keep > 1 && total > MAX_FRAME_BYTES - 32_000) total -= sizes[--keep]!
      if (keep < sizes.length) { message.parts.length = keep; message.partsMore = true }
    }
    if (message.partsMore && message.parts.at(-1)) message.partsCursor = message.parts.at(-1)!.id
  }
  const messages = (id: SessionId): RestMessage[] => safe(id, project(id))
  /**
   * The newest turns' messages, widening (x4) until `enough` accepts them or the whole session is projected. `complete` says
   * nothing older was left out. A turn's events never depend on earlier turns, so a tail projection equals the full one's tail.
   */
  function tail(id: SessionId, enough: (all: RestMessage[]) => boolean, first = TAIL_TURNS, cap?: number, trim = true): { all: RestMessage[]; complete: boolean } {
    const turns = store.turns.list(id)
    for (let count = first;; count *= 4) {
      if (count >= turns.length) return { all: project(id, 0, trim), complete: true }
      const all = project(id, turns[turns.length - count]!.seq - 1, trim)
      // `cap`: the widest window worth reading, for answers about the present that older turns would only make stale.
      if (enough(all) || cap !== undefined && count * 4 > cap) return { all, complete: false }
    }
  }
  /** tui/history views drop reasoning and cap tool output; the other views return the message untouched. */
  function preview(message: RestMessage, view: RestReadInput["view"]): RestMessage {
    if (view !== "tui" && view !== "history") return message
    const cap = (part: RestMessage["parts"][number]) => {
      if (part.type !== "tool") return part
      const state = part.state as { output?: string }
      return { ...part, text: String(part.text ?? "").slice(0, 2_000), ...(typeof state.output === "string" ? { state: { ...state, output: state.output.slice(0, 2_000) } } : {}) }
    }
    return { ...message, parts: message.parts.filter((part) => part.type !== "reasoning" && part.type !== "step-start" && part.type !== "step-finish").map(cap) }
  }
  function v2(message: RestMessage) {
    const common = { id: message.info.id, time: message.info.time }
    if (message.info.role === "user") return { ...common, type: "user", text: message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n"), files: message.parts.filter((part) => part.type === "file").map((part) => ({ uri: part.url, mime: part.mime, name: part.filename })), agents: [] }
    const summary = message.parts.find((part) => part.type === "compaction")
    if (summary) return { ...common, type: "compaction", reason: summary.auto === true ? "auto" : "manual", summary: String(summary.text ?? "") }
    const content = message.parts.filter((part) => part.type !== "step-start" && part.type !== "step-finish").map((part) => {
      if (part.type === "reasoning") return { type: "reasoning", id: part.id, text: part.text }
      if (part.type !== "tool") return { type: part.type, text: part.text }
      const state = part.state as { status: string; input: Record<string, unknown>; output?: string; error?: string; time: { start: number; end?: number } }
      const body = state.status === "completed" ? { status: "completed", input: state.input, content: [{ type: "text", text: state.output ?? "" }], structured: {} }
        : state.status === "error" ? { status: "error", input: state.input, content: [], structured: {}, error: { type: "unknown", message: state.error ?? "" } }
        : { status: "running", input: state.input, content: [], structured: {} }
      return { type: "tool", id: part.id, name: part.tool, state: body, time: { created: state.time.start, ran: state.time.start, ...(state.time.end !== undefined ? { completed: state.time.end } : {}) } }
    })
    const { providerID, modelID, variant } = message.info as { providerID?: string; modelID?: string; variant?: string }
    return { ...common, type: "assistant", agent: message.info.agent, ...(providerID && modelID ? { model: { id: modelID, providerID, modelID, variant: variant ?? "default" } } : {}), content, finish: message.info.finish, cost: message.info.cost, tokens: message.info.tokens, ...(message.info.context ? { context: message.info.context } : {}), ...(message.info.error ? { error: { type: "unknown", message: (message.info.error as { data: { message: string } }).data.message } } : {}) }
  }
  /**
   * What the native engine will send next: its saved history (after any compaction and message revision), not a replay of the
   * transcript. Entries are numbered by their position in that history; tool results are folded into their call.
   * Undefined for sessions on an external engine or without a saved native history (the transcript projection answers then).
   */
  function engineContext(id: SessionId): { items: unknown[]; truncated?: boolean } | undefined {
    if (store.engineBindings.list(id).length) return undefined
    const raw = store.engineMessages.load(id, "native") as ModelMessage[]
    if (!raw.length) return undefined
    const time = { created: input.detail(id)?.updatedAt ?? input.now() }
    const results = new Map<string, Extract<ModelMessage, { role: "tool" }>>()
    for (const message of raw) if (message.role === "tool") results.set(message.callId, message)
    const clip = (text: string) => text.length > CONTEXT_TEXT_LIMIT ? text.slice(0, CONTEXT_TEXT_LIMIT) : text
    const entries: unknown[] = []
    raw.forEach((message, index) => {
      const entry = { id: `ctx_${String(index).padStart(6, "0")}`, time }
      if (message.role === "user") {
        if (message.compaction) entries.push({ ...entry, type: "compaction", summary: clip(message.content) })
        else entries.push({ ...entry, type: "user", text: clip(message.content), files: (message.attachments ?? []).map((blob) => ({ uri: `mendcode:blob:${blob.sha256}`, mime: blob.mime, name: blob.name })) })
      } else if (message.role === "assistant") {
        const content: unknown[] = message.content ? [{ type: "text", text: clip(message.content) }] : []
        for (const call of message.toolCalls) {
          const result = results.get(call.callId)
          content.push({ type: "tool", id: call.callId, name: call.name, state: result ? { status: result.isError ? "error" : "completed", input: call.args, output: clip(result.output) } : { status: "pending", input: call.args } })
        }
        entries.push({ ...entry, type: "assistant", content })
      }
    })
    const kept: unknown[] = []
    let bytes = 0
    for (const entry of entries.reverse()) {
      bytes += Buffer.byteLength(JSON.stringify(entry))
      if (bytes > MAX_FRAME_BYTES - 48_000) return { items: safe(id, kept.reverse()), truncated: true }
      kept.push(entry)
    }
    return { items: safe(id, kept.reverse()) }
  }
  /** A page cursor's decoded target; undefined without one. Throws on a cursor that is not this query's. */
  function cursorOf(query: RestReadInput, scope: string) {
    const token = query.cursor ?? query.before ?? query.after
    if (!token) return undefined
    const cursor = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Cursor
    if (cursor.scope !== scope || cursor.operation !== query.operation || !["asc", "desc"].includes(cursor.order) || typeof cursor.anchor !== "string" || !cursor.filters || typeof cursor.filters !== "object") throw new Error("invalid cursor")
    // `cursor` carries its own direction; `before` always means older and `after` newer, whichever order the cursor was cut in.
    const previous = query.cursor ? cursor.previous === true : query.before ? cursor.order === "asc" : cursor.order === "desc"
    return { cursor, previous }
  }
  /** Whether a tail projection (`all`, oldest first) holds the page this query asks for, so older turns need not be read. */
  function tailHolds(all: RestMessage[], query: RestReadInput, scope: string) {
    const target = cursorOf(query, scope)
    const limit = query.limit || (query.v2 ? 50 : 0)
    // Without a limit the page is whatever newest messages fill a frame, so the window must outweigh one.
    if (!target) return limit > 0 ? all.length >= limit : all.reduce((total, message) => total + jsonBytes(message), 0) >= MAX_FRAME_BYTES - 16_000
    const at = all.findIndex((message) => message.info.id === target.cursor.anchor)
    if (at < 0) return false
    const towardOlder = target.cursor.order === "asc" ? target.previous : !target.previous
    if (!towardOlder) return true
    if (limit > 0) return at >= limit
    // Without a limit an older page is whatever fills a frame before the anchor: the window holds it only when what precedes the anchor outweighs one.
    return all.slice(0, at).reduce((total, message) => total + jsonBytes(message), 0) >= MAX_FRAME_BYTES - 16_000
  }
  /** `hiddenOlder`: items older than the first of `items` exist but were not loaded (a tail projection). Values may be built lazily (`make`), only for the selected page. */
  function page(items: Array<{ id: string; value?: unknown; make?: () => unknown }>, query: RestReadInput, scope: string, hiddenOlder = false) {
    let order = query.order ?? (query.v2 ? "desc" : "asc")
    let anchor: string | undefined
    let previous = false
    let filters: Cursor["filters"] = { ...(query.roots !== undefined ? { roots: query.roots } : {}), ...(query.start !== undefined ? { start: query.start } : {}), ...(query.search !== undefined ? { search: query.search } : {}), ...(query.archived !== undefined ? { archived: query.archived } : {}), ...(query.global !== undefined ? { global: query.global } : {}), ...(query.scope !== undefined ? { scope: query.scope } : {}), ...(query.path !== undefined ? { path: query.path } : {}) }
    const target = cursorOf(query, scope)
    if (target) {
      order = target.cursor.order
      anchor = target.cursor.anchor
      previous = target.previous
      filters = target.cursor.filters
    }
    const sorted = order === "asc" ? items : [...items].reverse()
    const at = anchor ? sorted.findIndex((item) => item.id === anchor) : -1
    if (anchor && at < 0) throw new Error("cursor target missing")
    const limit = query.operation === "list" ? query.limit ?? (query.v2 ? 50 : 100) : query.limit || (query.v2 ? 50 : items.length || 1)
    // Without a cursor a message page is the END of the chat: the newest `limit` messages in either order (ascending lists the last ones, oldest first).
    const begin = anchor ? previous ? Math.max(0, at - limit) : at + 1 : query.v2 || query.operation === "list" || order === "desc" ? 0 : Math.max(0, sorted.length - limit)
    const end = anchor && previous ? at : Math.min(sorted.length, begin + limit)
    const chosen = sorted.slice(begin, end)
    const values = chosen.map((item) => item.make ? item.make() : item.value)
    // One pass over the sizes: drop values until the frame fits (re-measuring the whole page after each drop was quadratic).
    // The side that goes is the one far from where the page started: a page that ends at the end of the chat or at a `before` cursor loses its oldest.
    const sizes = values.map((value) => jsonBytes(value) + 1)
    let total = 2
    for (const size of sizes) total += size
    const fromStart = query.operation !== "list" && (previous || !anchor && order === "asc")
    let dropped = 0
    while (dropped < values.length && total > MAX_FRAME_BYTES - 16_000) total -= sizes[fromStart ? dropped++ : values.length - 1 - dropped++]!
    const selected = fromStart ? chosen.slice(dropped) : chosen.slice(0, chosen.length - dropped)
    const kept = fromStart ? values.slice(dropped) : values.slice(0, values.length - dropped)
    const first = begin + (fromStart ? dropped : 0)
    const cursor = (item: { id: string }, prev = false) => encode({ scope, operation: query.operation, anchor: item.id, order, ...(prev ? { previous: true } : {}), filters })
    const older = first > 0 || hiddenOlder && order === "asc"
    const more = first + selected.length < sorted.length || hiddenOlder && order === "desc"
    return { items: kept, cursor: { ...(older && selected[0] ? { previous: cursor(selected[0], true) } : {}), ...(more && selected.at(-1) ? { next: cursor(selected.at(-1)!) } : {}) }, ...(dropped ? { truncated: true } : {}) }
  }
  /** Donor Agent View row: background record, derived state, writer lease and metadata overrides, plus the native session and idle/busy status. */
  function agentEntry(row: SessionDetail) {
    const id = row.sessionId
    const background = store.sessionBackground.get(id)
    const stored = background?.state
    const pending = store.pendingRequestsOf(id).length
    const state = stored === "failed" || stored === "stopped" ? stored : pending > 0 ? "needs_input" : !idle(row.state) ? "working" : stored === "working" ? "completed" : stored ?? "completed"
    const meta = store.agentCommands.getMetadata(id)
    const writer = background?.writer && background.writer.expiresAt > input.now() ? { clientID: background.writer.clientId, acquired: background.writer.acquiredAt, expires: background.writer.expiresAt } : undefined
    const rest = session(id)
    return safe(id, {
      sessionID: id, state, summary: background ? background.summary : rest?.path || row.directory,
      ...(background?.error !== undefined ? { error: background.error } : {}),
      pinned: background?.pinned ?? false,
      ...(background?.process ? { process: { pid: background.process.pid, started: background.process.startedAt } } : {}),
      ...(writer ? { writer } : {}),
      time: background ? { created: background.createdAt, updated: background.updatedAt } : { created: row.createdAt, updated: row.updatedAt },
      ...(rest ? { session: rest } : {}),
      ...(meta ? { metadata: { sessionID: id, ...(meta.title !== undefined ? { title: meta.title } : {}), tags: meta.tags, ...(meta.group !== undefined ? { group: meta.group } : {}), ...(meta.priority !== undefined ? { priority: meta.priority } : {}), ...(meta.notes !== undefined ? { notes: meta.notes } : {}), pinned: meta.pinned ?? false, archived: meta.archived ?? false, time: { created: meta.createdAt ?? row.createdAt, updated: meta.updatedAt ?? row.updatedAt } } } : {}),
      status: { type: idle(row.state) ? "idle" : "busy" },
    })
  }
  function read(directory: string, query: RestReadInput): Outcome<Record<string, unknown>> {
    try {
      const id = query.sessionId
      if (query.operation === "usage") return { ok: true, result: { value: restUsage({ store, messages, now: input.now(), start: query.start ?? 0, limit: query.limit || 1_000, messageLimit: query.messageLimit ?? 500 }) } }
      if (id && !store.hasSession(id)) return failure("unknown_session", "unknown session")
      // A session of the same project (its checkout or a worktree of it) reads from any of its folders; another project's says where the session is.
      const own = id ? store.sessionDirectory(id) : undefined
      if (id && own !== directory && (!own || usageProject(own).id !== usageProject(directory).id)) return failure("target_mismatch", `session outside selected workspace; it is in ${own}`)
      if (["list", "status", "agent-view"].includes(query.operation)) {
        let filters = query
        if (query.cursor) {
          const cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as Cursor
          filters = { ...query, ...cursor.filters }
        }
        // `scope=project` lists the selected workspace's whole project; `path` narrows it to a project-relative directory subtree ("" keeps the project).
        const projectWide = filters.scope === "project" || filters.path !== undefined
        const current = projectWide ? projectPlace(directory) : undefined
        const subtree = filters.path === undefined ? "" : normalizePath(filters.path)
        const inScope = (row: { directory: string }) => {
          if (!current) return true
          const place = projectPlace(row.directory, true)
          return place.id === current.id && (!subtree || place.path === subtree || place.path.startsWith(`${subtree}/`))
        }
        // The listing rows already say directory, update time and id: a session's full detail is built only for what the answer shows.
        const values: ReturnType<typeof store.listSessions> = []
        for (let offset = 0;; offset += 500) {
          const rows = store.listSessions({ ...(filters.global || projectWide ? {} : { directory }), roots: filters.roots ?? false, since: filters.start, search: filters.search, limit: 500, offset })
          values.push(...rows.filter((row) => inScope(row) && (filters.updatedBefore === undefined || row.updatedAt < filters.updatedBefore) && (query.operation === "status" || filters.archived === true || archives[row.sessionId] === undefined)))
          if (rows.length < 500) break
        }
        const details = (list: typeof values) => list.map((row) => input.detail(row.sessionId)!)
        if (query.operation === "status") return { ok: true, result: { value: Object.fromEntries(details(values).map((row) => [row.sessionId, { type: idle(row.state) ? "idle" : "busy", ...(row.since ? { startedAt: row.since } : {}) }])) } }
        if (query.operation === "agent-view") return { ok: true, result: { value: details(values.slice(0, query.limit ?? 100)).map(agentEntry) } }
        const items = [...values].reverse().map((row) => ({ id: row.sessionId, make: () => { const rest = session(row.sessionId); return { ...rest, ...(filters.global ? { project: { id: rest!.projectID, worktree: projectOf(row.directory).directory } } : {}) } } }))
        return { ok: true, result: page(items, { ...query, order: query.order ?? "desc" }, directory) }
      }
      if (query.operation === "get") return { ok: true, result: { value: session(id!, true) } }
      if (query.operation === "children") return { ok: true, result: { value: store.sessionChildren(id!).map((child) => session(child)) } }
      if (query.operation === "context") {
        const exact = engineContext(id!)
        if (exact) return { ok: true, result: { value: exact.items, source: "engine", ...(exact.truncated ? { truncated: true } : {}) } }
      }
      const scope = `${directory}:${id}`
      if (query.operation === "diff") {
        // Net session diff (first before to last after of every file) or one message's persisted diff; a path whose bytes
        // were pruned falls back to the persisted per-turn patches (see history.changes).
        const report = input.changes(id!, query.messageId)
        return { ok: true, result: { value: safe(id!, report ? restFileDiffs(report) : []) } }
      }
      if (query.operation === "todo") {
        const lastTodo = (all: RestMessage[]) => all.flatMap((message) => message.parts).findLast((part) => part.type === "tool" && ["todo", "todowrite"].includes(String(part.tool)))
        // The current list is the latest write; one older than the newest 48 turns is long stale and not worth reading the whole log for.
        // A session asked again reads only the turns since the one last looked at (it may have been open); the write found before stays the latest unless a newer one shows.
        const turns = store.turns.list(id!)
        const reverted = turns.filter((turn) => turn.reverted).length
        const held = todoMemo.get(id!)
        const last = held && held.reverted === reverted && held.turns >= 1 && held.turns <= turns.length
          ? lastTodo(project(id!, turns[held.turns - 1]!.seq - 1)) ?? held.last
          : lastTodo(tail(id!, (all) => !!lastTodo(all), TAIL_TURNS, TODO_TURNS).all)
        todoMemo.delete(id!)
        todoMemo.set(id!, { turns: turns.length, reverted, last })
        if (todoMemo.size > 64) todoMemo.delete(todoMemo.keys().next().value!)
        const state = last?.state as { input?: { items?: Array<{ text: string; status: string; priority?: string }> } } | undefined
        return { ok: true, result: { value: safe(id!, (state?.input?.items ?? []).map((item) => ({ content: item.text, status: item.status === "done" ? "completed" : item.status, priority: item.priority ?? "medium" }))) } }
      }
      let all: RestMessage[]
      let hiddenOlder = false
      if (query.operation === "message") {
        // The message's own turn and every later one: its events are all there, whatever came before.
        const turns = store.turns.list(id!)
        const own = query.messageId ? store.turns.byItem(id!, query.messageId) : undefined
        const from = own ? turns.findIndex((turn) => turn.turnId === own.turnId) : -1
        all = tail(id!, (found) => found.some((message) => message.info.id === query.messageId), from < 0 ? turns.length : turns.length - from, undefined, false).all
      } else if (query.queueId || query.operation === "context" || query.unit === "turn") {
        all = project(id!)
        if (query.queueId) {
          const started = events(id!).find((event) => event.type === "turn.started" && startedQueueIds(event).includes(query.queueId!))
          all = started && "turnId" in started ? all.filter((message) => store.itemStart(id!, message.info.id)?.turnId === started.turnId) : []
        }
      } else {
        // A page of the newest messages reads only the newest turns; deeper cursors widen the window until their anchor is in it.
        const view = tail(id!, (found) => tailHolds(found, query, scope))
        all = view.all
        hiddenOlder = !view.complete
      }
      if (query.operation === "message") {
        const found = all.find((message) => message.info.id === query.messageId)
        if (!found) return failure("unknown_session", "unknown message")
        // The cursor is a part of the whole message (the list drops parts that did not fit a frame, never from this route); the view applies to what follows it.
        const start = query.partsAfter ? found.parts.findIndex((part) => part.id === query.partsAfter) + 1 : 0
        if (query.partsAfter && start === 0) return failure("invalid_command", "invalid parts cursor")
        const message = preview({ ...found, parts: found.parts.slice(start) }, query.view)
        const rest = message.parts.length
        if (query.partsLimit) message.parts = message.parts.slice(0, query.partsLimit)
        message.parts = [...message.parts]
        fitParts(message)
        if (message.parts.length < rest && message.parts.at(-1)) { message.partsMore = true; message.partsCursor = message.parts.at(-1)!.id }
        return { ok: true, result: { value: safe(id!, message) } }
      }
      if (query.operation === "context") {
        const compacted = store.turns.list(id!).findLast((turn) => turn.compacted && !turn.reverted)
        return { ok: true, result: { value: safe(id!, all.filter((message) => !compacted || message.info.time.created >= compacted.at).map(v2)) } }
      }
      let projected = all.map((message) => preview(message, query.view))
      if (query.partsLimit) projected = projected.map((message) => message.parts.length > query.partsLimit! ? { ...message, parts: message.parts.slice(0, query.partsLimit), partsMore: true, partsCursor: message.parts[query.partsLimit! - 1]!.id } : message)
      if (query.unit === "turn") {
        const groups = new Map<string, RestMessage[]>()
        for (const message of projected) {
          const turn = store.itemStart(id!, message.info.id)?.turnId ?? message.info.id
          const group = groups.get(turn) ?? []
          group.push(message)
          groups.set(turn, group)
        }
        const result = page([...groups].map(([id, value]) => ({ id, value: query.v2 ? value.map(v2) : value })), query, scope)
        return { ok: true, result: { ...result, items: safe(id!, result.items.flat()) } }
      }
      const result = page(projected.map((message) => ({ id: message.info.id, value: query.v2 ? v2(message) : message })), query, scope, hiddenOlder)
      return { ok: true, result: { ...result, items: safe(id!, result.items) } }
    } catch { return failure("invalid_command", "invalid REST cursor or projection") }
  }
  function update(command: Update): Outcome<Record<string, unknown>> {
    if (!store.hasSession(command.sessionId)) return failure("unknown_session", "unknown session")
    if (command.patch.title !== undefined && !command.patch.title.trim()) return failure("invalid_command", "empty title")
    const archived = command.patch.time?.archived
    if (archived !== undefined) {
      const next = { ...archives }
      if (archived === null) delete next[command.sessionId]
      else next[command.sessionId] = archived
      writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
      archives = next
    }
    if (command.patch.permission !== undefined) {
      if (!input.permissions) return failure("invalid_command", "session permission rules unavailable")
      try { input.permissions.set(command.sessionId, command.patch.permission) } catch { return failure("invalid_command", "invalid session permission rules") }
    }
    if (command.patch.title !== undefined) store.renameSession(command.sessionId, input.mask(command.sessionId, command.patch.title.trim()))
    return { ok: true, result: { value: session(command.sessionId) } }
  }
  async function control(command: Control, signal?: AbortSignal): Promise<Outcome<Record<string, unknown>>> {
    const actor = input.actor(command.sessionId)
    if (!actor) return failure("unknown_session", "unknown session")
    const snapshot = actor.snapshot()
    if (command.operation === "wait") return new Promise((resolve) => {
      let ended = false
      const finish = (result: Outcome<Record<string, unknown>>) => {
        if (ended) return
        ended = true
        observers.delete(check)
        cancellations.delete(abort)
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        resolve(result)
      }
      const check = () => {
        if (!store.hasSession(command.sessionId)) return finish(failure("unknown_session", "session removed"))
        if (command.queueId) {
          const started = events(command.sessionId).find((event) => event.type === "turn.started" && startedQueueIds(event).includes(command.queueId!))
          const turn = started && "turnId" in started && started.turnId ? store.turns.get(command.sessionId, started.turnId) : undefined
          if (turn && turn.status !== "running") return finish({ ok: true, result: { value: true, turnId: turn.turnId } })
        } else {
          const current = actor.snapshot()
          if (!current.turnId && current.queue.length === 0) return finish({ ok: true, result: { value: true } })
        }
      }
      const abort = () => finish(failure("busy", "wait cancelled"))
      const timer = setTimeout(() => finish(failure("busy", "wait deadline exceeded")), command.timeoutMs ?? 55_000)
      observers.add(check)
      cancellations.add(abort)
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      else check()
    })
    if (command.operation === "interrupt") {
      const next = snapshot.queue[0]
      if (!next) return { ok: true, result: { value: false } }
      const result = await actor.handle({ ...command, type: "queue.promote", queueId: next })
      return result.ok ? { ok: true, result: { value: true } } : result
    }
    if (command.operation === "cancel-turn") {
      const target = store.turns.byItem(command.sessionId, command.targetMessageId!)
      const result = !snapshot.turnId ? target && target.status !== "running" ? "already_terminal" : "not_running" : !target || target.turnId !== snapshot.turnId ? "target_mismatch" : "cancelled"
      if (result !== "cancelled") return { ok: true, result: { value: result } }
    }
    if (!snapshot.turnId) return { ok: true, result: { value: true } }
    const result = await actor.handle({ ...command, type: "turn.cancel", turnId: snapshot.turnId })
    return result.ok ? { ok: true, result: { value: command.operation === "cancel-turn" ? "cancelled" : true } } : result
  }
  return { read, update, control, session, messages, observe() { queueMicrotask(() => { for (const check of observers) check() }) }, close() { for (const cancel of cancellations) cancel() } }
}
