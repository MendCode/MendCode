import { EARLY_TOOL_CHARS, INPUT_PROGRESS_CHARS, partialToolArgs, todoListCard, toolInputProgress as inputProgress, type BlobRef, type ItemId, type PermissionMode, type ReasoningEffort } from "@mendcode/protocol"
import { CLAUDE_PLAN_TOOLS, createClaudePlan, todoWriteItems, type ClaudePlan } from "./plan"
import type { EngineEvent, GlobalEventDraft } from "@mendcode/kernel"
import { claudeEditCall, claudeInputPatch, readEditedFile, type ClaudeEditCall } from "./edit-diff"
import { claudeEffort } from "./effort"

/**
 * The Claude Code CLI's stream-json protocol, as the official Agent SDK speaks it (captured live from 2.1.285):
 * JSONL on stdin/stdout, `control_request`/`control_response` for initialize, tool permission, interrupt, mode and
 * model changes, and `stream_event` wrapping the Messages API stream. Everything here is pure.
 */

export const MAX_TEXT = 60 * 1024
const WEEK_MINUTES = 7 * 24 * 60

export type QuotaDraft = Extract<GlobalEventDraft, { type: "quota.snapshot" }>
export type ClaudeMessage = Record<string, any>

/** One model's token figures; `reasoning` is part of `output`, never added to it. */
export type ClaudeSpend = { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }
/** A Claude Code process's spend by model, as its `result.modelUsage` keys them. */
export type ClaudeModelSpend = Record<string, ClaudeSpend>
/**
 * What of a process's running total is already counted, by model. A new process starts at `{}` (nothing spent); a resumed one has no
 * mark (`spend` undefined) until its first `result`, because Claude Code's running total then starts from what the session spent before.
 */
export type ClaudeSpendMark = { spend?: ClaudeModelSpend | undefined; /** The model of the process's last turn that named one: a `/compact` turn that calls nothing goes by it. */ main?: string | undefined }

const SPEND_FIELDS = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const
const spendCount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)
const emptySpend = (): ClaudeSpend => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
const spendTotal = (spend: ClaudeSpend) => spend.input + spend.output + spend.cacheRead + spend.cacheWrite

/** A model id without Claude Code's context suffix (`claude-opus-4-7[1m]`), so a call's model and a `modelUsage` key compare. */
export const claudeBaseModel = (model: string) => model.replace(/\[[^\]]*\]$/, "")

/** The key in `keys` that names `model` (exactly, or by base id), or `model` itself. */
function modelKey(model: string, keys: Iterable<string>) {
  const base = claudeBaseModel(model)
  let found: string | undefined
  for (const key of keys) {
    if (key === model) return key
    if (found === undefined && claudeBaseModel(key) === base) found = key
  }
  return found ?? model
}

/**
 * The process's running total by model, from a `result`'s `modelUsage`: every call it made, the main thread's, every sub-agent's
 * (foreground and background) and its compactions'. Undefined when the result has none.
 */
export function processSpend(result: ClaudeMessage): ClaudeModelSpend | undefined {
  const models = result.modelUsage
  if (!models || typeof models !== "object") return undefined
  const spend: ClaudeModelSpend = {}
  for (const [model, entry] of Object.entries(models as Record<string, Record<string, unknown> | undefined>)) {
    spend[model] = {
      input: spendCount(entry?.inputTokens),
      output: spendCount(entry?.outputTokens),
      reasoning: spendCount(entry?.thinkingTokens),
      cacheRead: spendCount(entry?.cacheReadInputTokens),
      cacheWrite: spendCount(entry?.cacheCreationInputTokens),
    }
  }
  return spend
}

/** What `now` holds past `before`, by model (a stream may have named it without its context suffix); a field never goes below zero. */
export function spendSince(now: ClaudeModelSpend, before: ClaudeModelSpend): ClaudeModelSpend {
  const gap: ClaudeModelSpend = {}
  for (const [model, spend] of Object.entries(now)) {
    const key = modelKey(model, Object.keys(before))
    const was = key === model || !now[key] ? before[key] : undefined
    const delta = emptySpend()
    for (const field of SPEND_FIELDS) delta[field] = Math.max(0, spend[field] - (was?.[field] ?? 0))
    gap[model] = delta
  }
  return gap
}

/** Adds counted figures to a known mark, under the keys the mark already uses for those models. */
function addToMark(mark: ClaudeSpendMark, counted: ClaudeModelSpend) {
  if (!mark.spend) return
  for (const [model, spend] of Object.entries(counted)) {
    const key = modelKey(model, Object.keys(mark.spend))
    const total = (mark.spend[key] ??= emptySpend())
    for (const field of SPEND_FIELDS) total[field] += spend[field]
  }
}

/**
 * A `result` no turn counts (drained after esc, a run queued before the turn's own, one between turns): a known mark stays where it is,
 * so that run's spend counts once, with the process's next counted `result`. An unknown mark (a resumed process) is set from it.
 */
export function markProcessSpend(mark: ClaudeSpendMark, result: ClaudeMessage) {
  if (mark.spend) return
  const spend = processSpend(result)
  if (spend) mark.spend = spend
}

/** Claude Code's own permission modes; `bypassPermissions` also needs `--allow-dangerously-skip-permissions`. */
export type ClaudePermissionMode = "default" | "acceptEdits" | "bypassPermissions" | "plan"

const PERMISSION: Record<PermissionMode, ClaudePermissionMode> = { ask: "default", edits: "acceptEdits", full: "bypassPermissions", plan: "plan", smart: "default" }

export function claudePermissionMode(mode: PermissionMode): ClaudePermissionMode {
  return PERMISSION[mode]
}

export { claudeEffort }

export function clip(text: string) {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…[truncated]` : text
}

/**
 * Arguments for one long-lived Claude Code process that serves one MendCode session. Claude Code omits the text of the
 * model's thinking unless asked, so `--thinking-display summarized` is what makes `thinking_delta` carry words; `thinkingDisplay: false`
 * leaves the flag out for a `claude` that does not know it.
 */
export function claudeArgs(input: { model?: string | undefined; effort?: ReasoningEffort | undefined; fast?: boolean | undefined; advisor?: string | undefined; permission: PermissionMode; resume?: string | undefined; thinkingDisplay?: boolean | undefined; appendSystem?: string | undefined }): string[] {
  const permission = claudePermissionMode(input.permission)
  const effort = claudeEffort(input.effort)
  return [
    "--output-format",
    "stream-json",
    "--verbose",
    "--input-format",
    "stream-json",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
    "--permission-mode",
    permission,
    // Only makes `bypassPermissions` reachable, so switching to full mid-session needs no restart; the mode decides.
    "--allow-dangerously-skip-permissions",
    ...(input.model ? ["--model", input.model] : []),
    // Claude Code's own advisor tool; Claude Code refuses an advisor less capable than the main model and says so.
    ...(input.advisor ? ["--advisor", input.advisor] : []),
    ...(effort ? ["--effort", effort] : []),
    // Fast mode is a setting Claude Code reads at start; passed this way it holds for this process only and is never saved.
    ...(input.fast ? ["--settings", JSON.stringify({ fastMode: true })] : []),
    ...(input.thinkingDisplay === false ? [] : ["--thinking-display", "summarized"]),
    // Added after Claude Code's own system prompt, which stays whole.
    ...(input.appendSystem ? ["--append-system-prompt", input.appendSystem] : []),
    ...(input.resume ? [`--resume=${input.resume}`] : []),
  ]
}

/**
 * What a MendCode session's run limits change in its Claude Code process. Claude Code 2.1.314 reads both variables at start
 * (checked in its binary; neither is in `claude --help`): `CLAUDE_CODE_DISABLE_CLAUDE_MDS` loads no CLAUDE.md of any level (managed,
 * user, project, `.claude/rules`, nested) and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` turns auto memory off. A session with both limits is
 * a PR review child (the daemon's only such session), which runs in a throwaway worktree of the PR's head: `--setting-sources user`
 * (in `claude --help`) also keeps that checkout's `.claude/settings*.json` (hooks, permission rules) from configuring its reviewer,
 * while the user's own settings and login stay as they are. Nothing is added without a limit.
 */
export function claudeRunLimits(limits: { noContextFiles?: boolean | undefined; noMemory?: boolean | undefined; untrustedCheckout?: boolean | undefined; noHooks?: boolean | undefined; responseLanguage?: string | undefined } | undefined): { args: string[]; env?: Record<string, string> } {
  const env = {
    ...(limits?.noContextFiles ? { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } : {}),
    ...(limits?.noMemory ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : {}),
  }
  // A PR's checkout is untrusted code: its project settings (hooks run commands) are never loaded, only the user's own.
  const userSettingsOnly = limits?.untrustedCheckout || (limits?.noContextFiles && limits.noMemory)
  // `language` is a Claude Code setting ("Preferred language for Claude responses", put in its system prompt as "Always respond in …").
  // `--settings` is the flag layer: 2.1.314 always loads it, whatever `--setting-sources` says, and above the user's settings
  // (sources low to high: user, project, local, flag, policy; both read in its binary), so the user's own `language` does not reach
  // a PR review child, which writes in the repository's review language instead. Nothing is saved to any settings file.
  // A bare sub-agent also runs none of the user's hooks (the flag layer's `disableAllHooks`, as the `isolated` context level sets it):
  // a hook that adds context (a prompt router, a design gate) would steer the answer the child was started without.
  const flags = { ...(limits?.responseLanguage ? { language: limits.responseLanguage } : {}), ...(limits?.noHooks ? { disableAllHooks: true } : {}) }
  const settings = Object.keys(flags).length ? ["--settings", JSON.stringify(flags)] : []
  return { args: [...(userSettingsOnly ? ["--setting-sources", "user"] : []), ...settings], ...(Object.keys(env).length ? { env } : {}) }
}

/**
 * What the `claudeContext` level changes in a Claude Code process (each in Claude Code 2.1.319's `claude --help` or binary). `lean`:
 * `--strict-mcp-config` keeps only the servers MendCode hands it with `--mcp-config` (its own tools), `CLAUDE_CODE_DISABLE_AUTO_MEMORY` its
 * auto memory (MendCode's memory block still comes). Never `--disable-slash-commands`: it also turns off the `/compact` MendCode sends to
 * compact a Claude session (2.1.319 answers "/compact isn't available in this environment"). `isolated`, as
 * OpenCode runs it (anomalyco/opencode `claude-agent/claude/query-options.ts`): also `CLAUDE_CODE_DISABLE_CLAUDE_MDS`, and in the flag layer
 * `disableAllHooks` and the `default` output style. Settings files still load in every level, so permission rules and login stay.
 */
export type ClaudeContext = "full" | "lean" | "isolated"
export function claudeContextArgs(level: ClaudeContext): { args: string[]; env?: Record<string, string> } {
  if (level === "full") return { args: [] }
  const lean = { args: ["--strict-mcp-config"], env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } }
  if (level === "lean") return lean
  return { args: [...lean.args, "--settings", JSON.stringify({ disableAllHooks: true, outputStyle: "default" })], env: { ...lean.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }
}

/**
 * Every `--settings <json object>` of `args` as one, the later keys winning: a process may get settings from several places (fast
 * mode, a run limit's language), and neither may depend on how Claude Code reads a repeated option. A value that is not a JSON
 * object (a settings file's path) is left where it is.
 */
export function mergeSettingsArgs(args: readonly string[]): string[] {
  const merged: Record<string, unknown> = {}
  const out: string[] = []
  let at = -1
  for (let index = 0; index < args.length; index++) {
    const value = args[index + 1]
    if (args[index] !== "--settings" || value === undefined) { out.push(args[index]!); continue }
    let parsed: unknown
    try { parsed = JSON.parse(value) } catch { parsed = undefined }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { out.push(args[index]!, value); index++; continue }
    Object.assign(merged, parsed)
    if (at < 0) { at = out.length; out.push("--settings", "") }
    index++
  }
  if (at >= 0) out[at + 1] = JSON.stringify(merged)
  return out
}

export function controlRequest(requestId: string, request: Record<string, unknown>) {
  return JSON.stringify({ type: "control_request", request_id: requestId, request })
}

export function controlResponse(requestId: string, response: Record<string, unknown>) {
  return JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } })
}

/**
 * Claude Code runs a user message whose last block is text starting with `/` as its own slash command (`/reload-plugins`, `/plugin`)
 * and the model never sees it. A message of the user's is text: the last character moves to a block of its own, so the words reach
 * the model whole (a message only reads as a command when its last block starts with the slash).
 */
export function plainTextContent(parts: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const last = parts.at(-1)
  if (last?.type !== "text" || typeof last.text !== "string") return parts
  const text = last.text.trimEnd()
  if (!text.trimStart().startsWith("/")) return parts
  // The last character is a whole code point: an emoji is two UTF-16 units, and a block must never end between them.
  const characters = Array.from(text)
  if (characters.length < 2) return parts
  const tail = characters.at(-1)!
  return [...parts.slice(0, -1), { ...last, text: text.slice(0, text.length - tail.length) }, { ...last, text: tail }]
}

export function userMessage(content: Array<Record<string, unknown>>, uuid?: string, command = false) {
  return JSON.stringify({ type: "user", message: { role: "user", content: command ? content : plainTextContent(content) }, parent_tool_use_id: null, session_id: "", ...(uuid ? { uuid } : {}) })
}

const WINDOW_LABEL: Record<string, { label: string; minutes: number }> = { five_hour: { label: "5h", minutes: 300 }, seven_day: { label: "7d", minutes: WEEK_MINUTES } }

/**
 * A `rate_limit_event` as a quota snapshot. `unifiedWindows` carries every window as a 0–1 utilization with an
 * epoch-seconds reset; without it only the named window (`rateLimitType`) is known.
 */
export function claudeQuota(info: any, fetchedAt: number): QuotaDraft | undefined {
  if (!info || typeof info !== "object") return undefined
  const raw: Record<string, { utilization?: number; resetsAt?: number }> =
    info.unifiedWindows && typeof info.unifiedWindows === "object" ? info.unifiedWindows : typeof info.rateLimitType === "string" ? { [info.rateLimitType]: { utilization: info.utilization, resetsAt: info.resetsAt } } : {}
  const windows = Object.entries(raw)
    .filter(([, window]) => window && typeof window.utilization === "number")
    .slice(0, 8)
    .map(([id, window]) => {
      const known = WINDOW_LABEL[id]
      return {
        id: id.slice(0, 64),
        label: (known?.label ?? id.replace(/_/g, " ")).slice(0, 32),
        usedPercent: Math.min(100, Math.max(0, Math.round(window.utilization! * 1000) / 10)),
        ...(typeof window.resetsAt === "number" ? { resetsAt: window.resetsAt * 1000 } : {}),
        ...(known ? { windowMinutes: known.minutes } : id.startsWith("seven_day") ? { windowMinutes: WEEK_MINUTES } : {}),
      }
    })
  if (windows.length === 0) return undefined
  const status = info.status === "rejected" ? "rejected" : info.status === "allowed_warning" ? "warning" : "allowed"
  return { type: "quota.snapshot", provider: "claude", windows, status, fetchedAt, source: "claude code rate_limit_event" }
}

function shortPath(value: unknown) {
  return typeof value === "string" ? value : ""
}

/** A one-line title for a Claude Code tool call, from its complete input. */
export function claudeToolTitle(name: string, input: Record<string, any> | undefined): string {
  const args = input ?? {}
  // MendCode's own tool names and `name: detail` shape, so the terminal draws each card as it draws its own (an edit's diff, a
  // command's output, a read's lines) instead of as an unknown tool.
  const titled = (tool: string, detail: unknown) => {
    const text = String(detail ?? "").split("\n")[0]!.trim()
    return text ? `${tool}: ${text}` : tool
  }
  switch (name) {
    case "Bash":
      return titled("shell", args.command)
    case "Read":
      return titled("read", shortPath(args.file_path))
    case "Write":
      return titled("write", shortPath(args.file_path))
    case "Edit":
    case "MultiEdit":
      return titled("edit", shortPath(args.file_path))
    case "NotebookEdit":
      return titled("notebook_edit", shortPath(args.notebook_path))
    case "Glob":
      return titled("glob", args.pattern)
    case "Grep":
      return titled("grep", args.pattern)
    case "WebFetch":
      return titled("webfetch", args.url)
    case "WebSearch":
      return titled("web_search", args.query)
    case "Skill":
      return titled("skill", args.skill)
    case "Task":
    case "Agent":
      return `agent ${String(args.description ?? args.subagent_type ?? "")}`.trim()
    // The list's card, as MendCode's own `todo` names it (`todo 2/5`): the progress row and the dock read it from there.
    case "TodoWrite":
      return todoListCard(todoWriteItems(args)).title
    default:
      return name
  }
}

/** Which MendCode permission class a Claude Code tool belongs to, for the approval card. */
export function claudeToolPermission(name: string): "read" | "write" | "execute" {
  if (name === "Write" || name === "Edit" || name === "NotebookEdit" || name === "MultiEdit") return "write"
  if (name === "Read" || name === "Glob" || name === "Grep" || name === "WebSearch" || name === "WebFetch" || name === "TodoWrite") return "read"
  return "execute"
}

/** A tool result's pictures at most: Claude Code's Read of an image sends one. */
const MAX_RESULT_IMAGES = 2
const MAX_RESULT_IMAGE_BYTES = 5 * 1024 * 1024

/** The base64 images of a tool result (a Read of a PNG), as bytes for the blob store. */
export function toolResultImages(content: unknown): Array<{ bytes: Uint8Array; mime: string }> {
  if (!Array.isArray(content)) return []
  const images: Array<{ bytes: Uint8Array; mime: string }> = []
  for (const part of content as any[]) {
    if (images.length >= MAX_RESULT_IMAGES) break
    const source = part?.type === "image" ? part.source : undefined
    if (source?.type !== "base64" || typeof source.data !== "string" || typeof source.media_type !== "string" || !source.media_type.startsWith("image/")) continue
    if (source.data.length * 0.75 > MAX_RESULT_IMAGE_BYTES) continue
    images.push({ bytes: Buffer.from(source.data, "base64"), mime: source.media_type })
  }
  return images
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  // ToolSearch answers with tool references only: say what it loaded instead of showing an empty result.
  const loaded = content.filter((part: any) => part?.type === "tool_reference" && typeof part.tool_name === "string").map((part: any) => part.tool_name as string)
  const text = content.map((part: any) => (part?.type === "text" && typeof part.text === "string" ? part.text : part?.type === "image" ? "[image]" : "")).filter(Boolean)
  return [...text, ...(loaded.length ? [`Loaded ${loaded.join(", ")}`] : [])].join("\n")
}

type OpenBlock = { kind: "text" | "reasoning" | "tool"; itemId?: ItemId; text: string; toolUseId?: string; name?: string; json: string; /** Wordless thinking deltas seen (`SILENT_THINKING_EVERY`). */ silent?: number; /** Input characters when the card last heard how much is written. */ told?: number }

/** One empty delta per this many wordless thinking deltas: enough for a client to see the model is alive, few enough to store. */
const SILENT_THINKING_EVERY = 20
/** Agent calls wait for their whole input: their card needs the agent's name and whether it runs in the background. */
const WHOLE_INPUT_TOOLS = new Set(["Agent", "Task"])

/**
 * The model an Agent call asks for (its `model` input), as an id the screen names (`haiku` is `claude-haiku`, shown "Haiku"), so the
 * row says it from the start instead of waiting for the sub-agent's first message. `inherit` or no model says nothing.
 */
export function requestedAgentModel(value: unknown): { model: string } | Record<string, never> {
  if (typeof value !== "string") return {}
  const model = value.trim().toLowerCase()
  if (!model || model === "inherit") return {}
  return { model: /^(haiku|sonnet|opus)$/.test(model) ? `claude-${model}` : model.slice(0, 120) }
}
/** The `model` of an input still being written, once its closing quote has come (a half-written name is no name). */
const writtenModel = (json: string) => /"model"\s*:\s*"([^"\\]{1,120})"/.exec(json)?.[1]

/**
 * The unified diff of a Claude Code Edit or MultiEdit (`tool_use_result.structuredPatch`: hunks with their start lines and ` `/`-`/`+`
 * lines), the text MendCode's own edit tool returns, so the card draws it the same way. A Write's result (it has a `type`) and a
 * result with no hunks give nothing.
 */
export function claudeEditPatch(result: unknown): string | undefined {
  if (!result || typeof result !== "object" || "type" in result) return undefined
  const hunks = (result as { structuredPatch?: unknown }).structuredPatch
  if (!Array.isArray(hunks) || !hunks.length) return undefined
  const rows: string[] = []
  for (const hunk of hunks) {
    if (!hunk || typeof hunk !== "object" || !Array.isArray(hunk.lines)) return undefined
    const { oldStart, oldLines, newStart, newLines } = hunk as Record<string, unknown>
    if (![oldStart, oldLines, newStart, newLines].every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0)) return undefined
    rows.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...hunk.lines.map((line: unknown) => String(line)))
  }
  return rows.join("\n")
}

/**
 * Turns the messages of one turn into engine events. Text and thinking stream as items (a thinking item opens with its
 * block, a text item with its first text); a tool call appears once
 * its input is complete (so its title is right) and completes with its `tool_result`.
 *
 * A sub-agent (Claude Code's Agent tool) is a thread of its own: its call is a tool item marked `subagent` (with the agent's type
 * and whether it runs in the background), and what it does are items marked `agentParent` with that call's item id, in the order
 * Claude Code reports them: the prompt it was given (a user message), each tool it calls, and its report when it ends (an agent
 * message marked `agentEnd`, with its tool count, tokens and duration). Clients show the thread under the call and leave it out
 * of the main conversation. A sub-agent that ends after its turn did (a background one) is not reported.
 */
/** Claude Code's notice that a sub-agent started or ended. */
function isTaskNotice(message: ClaudeMessage): boolean {
  return message.type === "system" && (message.subtype === "task_started" || message.subtype === "task_notification")
}

export function createTurnMapper(rawInput: { newItemId(): ItemId; emit(event: EngineEvent): void; model: string; /** Keeps an image a tool result carried; its ref goes on the call's card. */ storeImage?(bytes: Uint8Array, mime: string): BlobRef | undefined; /** Tools the daemon runs and draws itself: no item here. */ ownTools?: string | undefined; /** Every tool call of the main agent, with its arguments. */ onTool?(name: string, args: Record<string, any> | undefined, toolUseId?: string): void; /** The session's task list, kept across its turns (TaskCreate and TaskUpdate change one task each). */ plan?: ClaudePlan; /** Where the Claude Code process compacts (its `CLAUDE_CODE_AUTO_COMPACT_WINDOW`); stated with every usage so the meter measures against it. */ compactAt?: number | undefined; /** What of the process's running total is already counted, kept across turns: sub-agents and compactions show only in that total. */ processMark?: ClaudeSpendMark; /** Facts about one tool call learned outside the stream (a hook: `graphHint`), added to its result's `meta`; asked once per result. */ resultMeta?(toolUseId: string): Record<string, number> | undefined; /** False for a `/compact` turn: its last call read the whole history it replaced, so it says nothing about the context that remains. */ measuresContext?(): boolean; /** An edited file's text after its edit, to place an edit's diff when its result has none (`readEditedFile`). */ editedFile?(path: string): string | undefined }) {
  /** True until the turn draws its first item: a turn that ends so says why, instead of an empty "took 2s". */
  let silent = true
  const input = { ...rawInput, emit: (event: EngineEvent) => { if (event.type === "item.started") silent = false; rawInput.emit(event) } }
  const own = (name: unknown) => !!input.ownTools && String(name).startsWith(input.ownTools)
  /** A tool result's pictures kept in the blob store, for its card; none without a store or when one cannot be kept. */
  const resultPictures = (part: any): BlobRef[] => {
    if (!input.storeImage || part?.is_error) return []
    return toolResultImages(part?.content).flatMap(({ bytes, mime }) => {
      try { return [input.storeImage!(bytes, mime)].filter((ref): ref is BlobRef => ref !== undefined) } catch { return [] }
    })
  }
  const plan = input.plan ?? createClaudePlan()
  /** The main agent's calls of a plan tool (TodoWrite, TaskCreate, TaskUpdate) by tool-use id: their result becomes the list's card. */
  const planCalls = new Map<string, { name: string; args: Record<string, any> | undefined }>()
  /** A Write's input by call id: its card shows what the call put in the file, as the native `write` card does. */
  const writeInputs = new Map<string, string>()
  /** An Edit or MultiEdit call by call id (the main agent's and its sub-agents'): its diff when its result carries none. */
  const editCalls = new Map<string, ClaudeEditCall>()
  const editedFile = input.editedFile ?? readEditedFile
  /** The diff of a successful edit call from its input; undefined for any other call. */
  const inputPatch = (toolUseId: string) => {
    const call = editCalls.get(toolUseId)
    editCalls.delete(toolUseId)
    return call ? claudeInputPatch(call, editedFile(call.path)) : undefined
  }
  /** A Write's input as the card keeps it (`toolInput`): the path and the start of the content. */
  const writeInput = (args: Record<string, any> | undefined) => (typeof args?.content === "string" ? JSON.stringify({ file_path: args.file_path, content: args.content }).slice(0, 4000) : undefined)
  /** A sub-agent's TodoWrite checklist by tool-use id: its own list, shown in its thread and never pinned. */
  const agentTodos = new Map<string, string>()
  const blocks = new Map<number, OpenBlock>()
  const tools = new Map<string, ItemId>()
  /** Agent calls of this turn by their tool-use id, kept past their result: a background agent goes on after it. */
  const agents = new Map<string, ItemId>()
  /** Agent calls drawn before their input was whole: the agent, model and background flag the input ended with, sent again when the call completes. */
  const lateAgentMeta = new Map<ItemId, { subagent: true; agent: string; model?: string; background: boolean; tool: string }>()
  /** Background agents of this turn still running, by tool-use id: they report after the turn ends. */
  const backgroundAgents = new Set<string>()
  /** Agents that reported their end, by tool-use id: a message sent to one starts it again, and it runs in the background until it ends again. */
  const endedAgents = new Set<string>()
  /** This turn's agents by the id `SendMessage` names them with (Claude Code's `agentId`, also the task id of its notices). */
  const agentIds = new Map<string, ItemId>()
  /** `SendMessage` calls already shown in their agent's thread: a message record can come more than once. */
  const sentShown = new Set<string>()
  /** The last message sent to each agent's thread: Claude Code's notice that the message started it again repeats it as its prompt. */
  const sentText = new Map<ItemId, string>()
  /**
   * Each agent's call (its key in `agents`) by Claude Code's agent id (`task_id` on notices, `agent_id` on its records). A run started
   * again by `SendMessage` is announced under the message's call while its records still name the first call, so the id joins them.
   */
  const agentCalls = new Map<string, string>()
  /** Agent calls whose agent was stopped by an interrupt, by item: Claude Code's own notice of that end comes too late or not at all. */
  const stopped = new Set<ItemId>()
  /** Tools a sub-agent called, by tool-use id. */
  const agentTools = new Map<string, ItemId>()
  /** The last text each sub-agent wrote, by its call's item: the report it ends with repeats it, and is then not drawn twice. */
  const agentLastText = new Map<ItemId, string>()
  let model = input.model
  /** The latest main-thread model call: a turn's usage sums every call and sub-agent, so only this one says how full the context is. */
  let lastCall: { id: string; prompt: number; output: number } | undefined

  /**
   * Every model call of the turn, the main thread's and its sub-agents', by message id: what a turn spent when it ends without
   * Claude Code's `result` (cancelled, the process gone, the stream idle). A 9.8-hour turn that was cancelled recorded no usage at all.
   */
  const spent = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; model: string | undefined }>()
  /** Whether the `result` message reported the turn's usage (then the per-call sums are not sent). */
  let reported = false
  /** The calls' output tokens summed so far (kept in step with `spent`), and the sum last sent live. */
  let liveOutput = 0
  let liveSent = 0
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)

  /** Whether a call of the turn wrote its prompt to the one-hour cache (`cache_creation.ephemeral_1h_input_tokens`), as Claude Code does on a subscription. */
  let hourCache = false
  const notesHourCache = (usage: any) => {
    if (count(usage?.cache_creation?.ephemeral_1h_input_tokens) > 0) hourCache = true
  }
  const cacheTtl = () => (hourCache ? { cacheTtl: "1h" as const } : {})

  /** A call's figures arrive more than once (start, delta, whole message): each field keeps its largest value, never a sum. */
  function noteSpend(id: unknown, usage: any, callModel?: unknown) {
    if (typeof id !== "string" || !id || !usage || typeof usage !== "object") return
    notesHourCache(usage)
    const was = spent.get(id)
    const output = Math.max(was?.output ?? 0, count(usage.output_tokens))
    liveOutput += output - (was?.output ?? 0)
    spent.set(id, {
      input: Math.max(was?.input ?? 0, count(usage.input_tokens)),
      output,
      cacheRead: Math.max(was?.cacheRead ?? 0, count(usage.cache_read_input_tokens)),
      cacheWrite: Math.max(was?.cacheWrite ?? 0, count(usage.cache_creation_input_tokens)),
      model: typeof callModel === "string" ? callModel : was?.model,
    })
  }

  /**
   * Claude Code's `result` is the only usage it sends, at the turn's end. Until then the turn's output tokens are what its calls reported,
   * shown live when a call's `message_delta` gives its cumulative figure (the other copies of it can lag the call, so they publish nothing).
   */
  function publishLive() {
    // A call that ends with the same sum still publishes it once: the figure then covers that call's streamed words (no estimate on top).
    if (reported || (liveOutput <= liveSent && !callOpen)) return
    callOpen = false
    callThinking = 0
    liveSent = liveOutput
    input.emit({ type: "usage.live", output: liveOutput })
  }

  /** Whether a main-thread call started and its `message_delta` has not come yet, and its hidden reasoning so far by Claude Code's estimate. */
  let callOpen = false
  let callThinking = 0

  /**
   * Thinking the API streams without its words (Claude Code's `system`/`thinking_tokens` frames, whose `estimated_tokens_delta` adds to the
   * block's running estimate): the call's sum is sent as an estimate, so a long silent think shows a growing `~` figure. Not billed figures.
   */
  function onThinkingTokens(message: ClaudeMessage) {
    const added = count(message.estimated_tokens_delta)
    if (reported || !added) return
    callThinking += added
    input.emit({ type: "usage.thinking", tokens: callThinking })
  }

  /** One call's usage arrives up to three times (`message_start`, `message_delta`, the whole `assistant` message), each repeating the same call: the figures are set, never added. */
  function noteCall(id: unknown, usage: any, callModel?: unknown, started = false) {
    // `message_start` carries a placeholder output (1) before the model has written anything: it is no figure to show or sum.
    noteSpend(id, started && usage && typeof usage === "object" ? { ...usage, output_tokens: 0 } : usage, callModel)
    if (!usage || typeof usage !== "object") return
    const prompt = count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens)
    const output = count(usage.output_tokens)
    const callId = typeof id === "string" ? id : ""
    lastCall = lastCall && callId && lastCall.id === callId ? { id: callId, prompt: Math.max(lastCall.prompt, prompt), output: Math.max(lastCall.output, output) } : { id: callId, prompt, output }
  }

  /** A whole message from Claude Code itself, outside the model's stream. */
  function say(text: string) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    input.emit({ type: "item.completed", itemId, status: "ok", text: clip(text) })
  }

  function start(kind: "text" | "reasoning") {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: kind === "text" ? "agent_message" : "reasoning" })
    return itemId
  }

  function onStreamEvent(event: any) {
    const index = typeof event?.index === "number" ? event.index : -1
    if (event?.type === "message_start") {
      blocks.clear()
      if (typeof event.message?.model === "string") model = event.message.model
      noteCall(event.message?.id, event.message?.usage, event.message?.model, true)
      callOpen = true
      callThinking = 0
      return
    }
    if (event?.type === "message_delta") {
      if (lastCall) {
        noteCall(lastCall.id, { output_tokens: event.usage?.output_tokens })
        publishLive()
      }
      return
    }
    if (event?.type === "content_block_start") {
      const block = event.content_block ?? {}
      if (block.type === "text") blocks.set(index, { kind: "text", text: "", json: "" })
      // Claude Code may stream a thinking block without its text (`thinking_delta` with "" and `estimated_tokens`): the item
      // starts with the block, as pi and Codex do, so clients know the model is thinking; one that ends empty draws no card.
      else if (block.type === "thinking") blocks.set(index, { kind: "reasoning", itemId: start("reasoning"), text: "", json: "" })
      else if (block.type === "tool_use" || block.type === "server_tool_use") blocks.set(index, { kind: "tool", text: "", json: "", toolUseId: String(block.id ?? ""), name: String(block.name ?? "tool") })
      return
    }
    const open = blocks.get(index)
    if (!open) return
    if (event.type === "content_block_delta") {
      const delta = event.delta ?? {}
      const text = open.kind === "text" && delta.type === "text_delta" ? delta.text : open.kind === "reasoning" && delta.type === "thinking_delta" ? delta.thinking : undefined
      if (typeof text === "string" && text) {
        open.itemId ??= start(open.kind as "text" | "reasoning")
        open.text += text
        input.emit({ type: "item.delta", itemId: open.itemId, text: text.slice(0, MAX_TEXT) })
      } else if (open.kind === "reasoning" && open.itemId && delta.type === "thinking_delta" && (open.silent = (open.silent ?? 0) + 1) % SILENT_THINKING_EVERY === 0) {
        // Thinking that carries no words (`estimated_tokens` only) is still the model at work: an empty delta now and then says so.
        input.emit({ type: "item.delta", itemId: open.itemId, text: "" })
      } else if (open.kind === "tool" && delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        open.json += delta.partial_json
        // Nothing else is sent while the model writes a long input (an agent's prompt is often the longest), and a client would call that
        // silence a stall. An agent call starts with what its input says so far; the rest of its card comes when the call completes.
        if (!open.itemId && open.json.length >= EARLY_TOOL_CHARS && !own(open.name)) {
          open.itemId = input.newItemId()
          if (open.toolUseId) tools.set(open.toolUseId, open.itemId)
          const partial = partialToolArgs(open.json)
          const agentCall = WHOLE_INPUT_TOOLS.has(open.name ?? "")
          input.emit({ type: "item.started", itemId: open.itemId, kind: "tool_call", meta: { tool: claudeToolTitle(open.name ?? "tool", partial).slice(0, 200), ...(agentCall ? { subagent: true, ...(partial.subagent_type ? { agent: partial.subagent_type.slice(0, 60) } : {}), ...requestedAgentModel(writtenModel(open.json)), background: /"run_in_background"\s*:\s*true/.test(open.json) } : {}) } })
        }
        // The card says how much the model has written, so a long write reads as writing and not as a tool that hangs.
        if (open.itemId && (open.told === undefined || open.json.length - open.told >= INPUT_PROGRESS_CHARS)) {
          open.told = open.json.length
          input.emit({ type: "item.delta", itemId: open.itemId, text: "", input: inputProgress(open.json) })
        }
      }
      return
    }
    if (event.type === "content_block_stop") {
      blocks.delete(index)
      if (open.kind === "tool" && own(open.name)) return
      if (open.kind === "tool") {
        let args: Record<string, any> | undefined
        try {
          args = open.json ? JSON.parse(open.json) : {}
        } catch {
          args = undefined
        }
        input.onTool?.(open.name ?? "tool", args, open.toolUseId)
        const written = open.name === "Write" ? writeInput(args) : undefined
        if (open.toolUseId && written) writeInputs.set(open.toolUseId, written)
        const edit = claudeEditCall(open.name, args)
        if (open.toolUseId && edit) editCalls.set(open.toolUseId, edit)
        if (open.toolUseId && CLAUDE_PLAN_TOOLS.has(open.name ?? "")) planCalls.set(open.toolUseId, { name: open.name!, args })
        if (open.itemId) input.emit({ type: "item.delta", itemId: open.itemId, text: "", input: { ...inputProgress(open.json), done: true } })
        const itemId = open.itemId ?? input.newItemId()
        if (open.toolUseId) tools.set(open.toolUseId, itemId)
        const agent = open.name === "Agent" || open.name === "Task"
        if (agent && open.toolUseId) agents.set(open.toolUseId, itemId)
        if (agent && open.toolUseId && args?.run_in_background === true) backgroundAgents.add(open.toolUseId)
        // An agent call started early may have had only part of its input (a long prompt before the description): its whole title comes
        // with its end. Every agent call keeps it, as Claude Code may still run the agent in the background when the model did not ask.
        if (agent) lateAgentMeta.set(itemId, { subagent: true, agent: String(args?.subagent_type ?? "general-purpose").slice(0, 60), ...requestedAgentModel(args?.model), background: args?.run_in_background === true, tool: claudeToolTitle(open.name ?? "tool", args).slice(0, 200) })
        if (!open.itemId) input.emit({ type: "item.started", itemId, kind: "tool_call", meta: { tool: claudeToolTitle(open.name ?? "tool", args).slice(0, 200), ...(agent ? { subagent: true, agent: String(args?.subagent_type ?? "general-purpose").slice(0, 60), ...requestedAgentModel(args?.model), background: args?.run_in_background === true } : {}) } })
        return
      }
      if (open.itemId) input.emit({ type: "item.completed", itemId: open.itemId, status: "ok", text: clip(open.text) })
    }
  }

  function onToolResults(content: unknown, toolUseResult?: unknown) {
    if (!Array.isArray(content)) return
    // An edit's result says only that the file was updated; the diff it made comes beside it, for the one result of its message.
    const single = content.filter((part) => part?.type === "tool_result").length === 1
    const patch = single ? claudeEditPatch(toolUseResult) : undefined
    // Claude Code runs an agent in the background on its own when the model did not ask (subagents forced into the background):
    // the call's result says so (`async_launched`), and the agent then reports after the call like one the model sent there.
    const launched = single && (toolUseResult as { status?: unknown } | undefined)?.status === "async_launched"
    for (const part of content) {
      if (part?.type !== "tool_result") continue
      const itemId = tools.get(String(part.tool_use_id))
      if (!itemId) continue
      tools.delete(String(part.tool_use_id))
      const agentLate = lateAgentMeta.get(itemId)
      lateAgentMeta.delete(itemId)
      if (launched && !part.is_error && agents.has(String(part.tool_use_id))) backgroundAgents.add(String(part.tool_use_id))
      const launchedAs = agents.has(String(part.tool_use_id)) ? /agentId: ([\w-]+)/.exec(toolResultText(part.content))?.[1] : undefined
      if (launchedAs) agentIds.set(launchedAs, itemId)
      const late = agentLate && backgroundAgents.has(String(part.tool_use_id)) ? { ...agentLate, background: true } : agentLate
      // A background agent's result is Claude Code's note to its model (ids and how to message it), not something to show.
      // An edit shows its diff: Claude Code's own (real line numbers) when its result carries one, else one made from the call.
      const ownPatch = !part.is_error && patch
      const edited = ownPatch || part.is_error ? (editCalls.delete(String(part.tool_use_id)), ownPatch || undefined) : inputPatch(String(part.tool_use_id))
      const text = !part.is_error && backgroundAgents.has(String(part.tool_use_id)) ? "running in the background" : edited ?? toolResultText(part.content)
      // A plan tool's result says only that the list changed: the card is the whole list, named `todo d/n` like the native tool's.
      const call = planCalls.get(String(part.tool_use_id))
      planCalls.delete(String(part.tool_use_id))
      const card = call && !part.is_error ? plan.apply(call.name, call.args, text) : undefined
      if (card) {
        input.emit({ type: "item.completed", itemId, status: "ok", text: clip(card.text), meta: { tool: card.title, retitled: true } })
        continue
      }
      const written = writeInputs.get(String(part.tool_use_id))
      writeInputs.delete(String(part.tool_use_id))
      const pictures = resultPictures(part)
      const hinted = input.resultMeta?.(String(part.tool_use_id))
      input.emit({ type: "item.completed", itemId, status: part.is_error ? "error" : "ok", text: clip(text), ...(written ? { toolInput: written } : {}), ...(pictures.length ? { attachments: pictures } : {}), ...(late || hinted ? { meta: { ...late, ...hinted } } : {}) })
    }
  }

  /**
   * What a sub-agent sends: its thinking, its text, the tools it calls and their results, each as an item of its thread, so the
   * thread opened in the chat moves as the agent works. Claude Code sends a sub-agent's messages whole, not streamed. Its model
   * rides on each item (`agentModel`) for the thread's header.
   */
  function onAgentMessage(message: ClaudeMessage, parent: ItemId) {
    if (message.type === "assistant") noteSpend(message.message?.id, message.message?.usage, message.message?.model)
    const content = message.message?.content
    if (!Array.isArray(content)) return
    const agentModel = typeof message.message?.model === "string" ? { agentModel: message.message.model.slice(0, 120) } : {}
    const said = (kind: "agent_message" | "reasoning", text: string) => {
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind, meta: { agentParent: parent, ...agentModel } })
      input.emit({ type: "item.completed", itemId, status: "ok", text: clip(text), meta: { agentParent: parent } })
    }
    for (const part of content) {
      if (message.type === "assistant" && part?.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) said("reasoning", part.thinking)
      else if (message.type === "assistant" && part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        said("agent_message", part.text)
        agentLastText.set(parent, part.text.trim())
      } else if (message.type === "assistant" && part?.type === "tool_use" && typeof part.id === "string" && !agentTools.has(part.id) && !own(part.name)) {
        const itemId = input.newItemId()
        agentTools.set(part.id, itemId)
        if (part.name === "TodoWrite") agentTodos.set(part.id, todoListCard(todoWriteItems(part.input && typeof part.input === "object" ? part.input : undefined)).text)
        const args = part.input && typeof part.input === "object" ? (part.input as Record<string, any>) : undefined
        const written = part.name === "Write" ? writeInput(args) : undefined
        if (written) writeInputs.set(part.id, written)
        const edit = claudeEditCall(String(part.name), args)
        if (edit) editCalls.set(part.id, edit)
        input.emit({ type: "item.started", itemId, kind: "tool_call", meta: { tool: claudeToolTitle(String(part.name ?? "tool"), part.input && typeof part.input === "object" ? part.input : undefined).slice(0, 200), agentParent: parent, ...agentModel } })
      } else if (message.type === "user" && part?.type === "tool_result") {
        const itemId = agentTools.get(String(part.tool_use_id))
        if (!itemId) continue
        agentTools.delete(String(part.tool_use_id))
        const todos = agentTodos.get(String(part.tool_use_id))
        agentTodos.delete(String(part.tool_use_id))
        // Claude Code sends a sub-agent's results without `tool_use_result`: an edit's diff comes from its call, a write's content from its input.
        const id = String(part.tool_use_id)
        const edited = part.is_error ? void editCalls.delete(id) : inputPatch(id)
        const written = writeInputs.get(id)
        writeInputs.delete(id)
        const pictures = resultPictures(part)
        input.emit({ type: "item.completed", itemId, status: part.is_error ? "error" : "ok", text: clip(todos !== undefined && !part.is_error ? todos : edited ?? toolResultText(part.content)), ...(written && !part.is_error ? { toolInput: written } : {}), ...(pictures.length ? { attachments: pictures } : {}), meta: { agentParent: parent, ...input.resultMeta?.(id) } })
      }
    }
  }

  /** The key in `agents` of the agent a sub-agent record or start/end notice belongs to, whichever run of the agent it comes from. */
  function agentCall(message: ClaudeMessage): string | undefined {
    const named = message.parent_tool_use_id ? String(message.parent_tool_use_id) : isTaskNotice(message) ? String(message.tool_use_id) : undefined
    if (named && agents.has(named)) return named
    const agentId = message.parent_tool_use_id ? message.agent_id : isTaskNotice(message) ? message.task_id : undefined
    return typeof agentId === "string" ? agentCalls.get(agentId) : undefined
  }

  /** Claude Code's notices about a sub-agent: it started (with the prompt it was given) and it ended (with its report and totals). */
  function onTaskNotice(message: ClaudeMessage, call: string | undefined) {
    const parent = call ? agents.get(call) : undefined
    if (!call || !parent) return
    if (typeof message.task_id === "string") agentIds.set(message.task_id, parent)
    // A run started by a message already shown in the thread (`sentToAgent`) does not show it twice.
    const shown = message.subtype === "task_started" && typeof message.prompt === "string" && sentText.get(parent) === message.prompt
    if (shown) sentText.delete(parent)
    if (message.subtype === "task_started" && typeof message.prompt === "string" && !shown) {
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "user_message", meta: { agentParent: parent } })
      input.emit({ type: "item.completed", itemId, status: "ok", text: clip(message.prompt), meta: { agentParent: parent } })
    } else if (message.subtype === "task_notification") {
      // An agent whose stop was already reported (`stopBackground`) is not ended twice.
      if (stopped.has(parent)) return
      backgroundAgents.delete(call)
      endedAgents.add(call)
      const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0)
      const status = message.status === "completed" ? "ok" : message.status === "killed" || message.status === "stopped" ? "cancelled" : "error"
      const itemId = input.newItemId()
      const meta = { agentParent: parent, agentEnd: true, toolCalls: count(message.usage?.tool_uses), tokens: count(message.usage?.total_tokens), durationMs: count(message.usage?.duration_ms) }
      const summary = typeof message.summary === "string" ? message.summary : ""
      // The report is usually the agent's last text, already in its thread: the end then carries the totals only.
      const repeated = summary.trim() !== "" && summary.trim() === agentLastText.get(parent)
      agentLastText.delete(parent)
      input.emit({ type: "item.started", itemId, kind: "agent_message", meta: { agentParent: parent } })
      input.emit({ type: "item.completed", itemId, status, text: repeated ? "" : clip(summary), meta })
    }
  }

  /**
   * Ends the background agents still running: an interrupt from the SDK stops them all, and Claude Code then refuses to resume
   * them, so each ends here, `cancelled` and marked `stoppedBy: "user"`, for clients to keep it in sight with a way to start it again.
   * With `engine` the process they ran in is gone (it exited, was killed, or its bridge closed): each ends `interrupted`, marked
   * `stoppedBy: "engine"` with the reason, so no agent is left counted as running after nothing runs it.
   */
  function stopBackground(engine?: { reason: string }) {
    for (const toolUseId of backgroundAgents) {
      const parent = agents.get(toolUseId)
      if (!parent || stopped.has(parent)) continue
      stopped.add(parent)
      agentLastText.delete(parent)
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "agent_message", meta: { agentParent: parent } })
      input.emit({ type: "item.completed", itemId, status: engine ? "interrupted" : "cancelled", text: "", meta: { agentParent: parent, agentEnd: true, ...(engine ? { stoppedBy: "engine", endReason: engine.reason.slice(0, 120) } : { stoppedBy: "user" }) } })
    }
    backgroundAgents.clear()
  }

  /** The calls this turn's stream showed (main thread and sub-agents), summed by model under the names `keys` uses. */
  function spentByModel(keys: Iterable<string>): ClaudeModelSpend {
    const known = [...keys]
    const byModel: ClaudeModelSpend = {}
    for (const call of spent.values()) {
      const key = modelKey(call.model ?? model ?? "claude", known)
      const total = (byModel[key] ??= emptySpend())
      total.input += call.input
      total.output += call.output
      total.cacheRead += call.cacheRead
      total.cacheWrite += call.cacheWrite
    }
    return byModel
  }

  /**
   * The key the main thread's model goes by: its own id when listed, else the model that spent most (Claude Code named it differently).
   * A turn that called nothing (`/compact` with a summary made ahead) has neither, and the list holds every model the session ever
   * used, so its first one may be an old one: the process's last main model names it, else the alias it runs on.
   */
  function mainModelKey(counted: ClaudeModelSpend, keys: string[], called: boolean) {
    const listed = keys.length ? keys : Object.keys(counted)
    const named = model ? modelKey(model, listed) : undefined
    if (named && (listed.includes(named) || !listed.length)) return named
    if (named && !called && keys.length > 1) return input.processMark?.main ?? named
    return listed.reduce<string | undefined>((best, key) => (best === undefined || spendTotal(counted[key] ?? emptySpend()) > spendTotal(counted[best] ?? emptySpend()) ? key : best), undefined) ?? named ?? "claude"
  }

  /**
   * The turn's usage, one event per model it called (the subscription has no per-token charge, so no cost). Claude Code's `result.usage`
   * covers only the main thread's calls; its `modelUsage` is the process's running total by model, sub-agents (foreground and background)
   * and compactions included, so a turn is that total's growth since what was last counted (`processMark`). A resumed process's total
   * starts from what the session spent before, so its first `result` counts the calls the stream showed instead (a compaction's calls are
   * not in the stream: that one turn stays short of them) and sets the mark. The main model's event comes last and alone carries
   * `context`: the last main-thread call's prompt plus its answer, clamped to the window Claude Code reports and marked when it had to be.
   */
  function usage(result: ClaudeMessage): EngineEvent[] {
    const raw = result.usage
    if (!raw || typeof raw !== "object") return []
    notesHourCache(raw)
    const now = processSpend(result)
    const before = input.processMark?.spend
    const keys = Object.keys(now ?? {})
    const counted: ClaudeModelSpend = now && before ? spendSince(now, before) : spentByModel(keys)
    if (input.processMark && now) input.processMark.spend = now
    const called = [raw.input_tokens, raw.output_tokens, raw.cache_read_input_tokens, raw.cache_creation_input_tokens].some((count) => spendCount(count) > 0) || Object.values(counted).some((spend) => spendTotal(spend) > 0)
    const mainKey = mainModelKey(counted, keys, called)
    // The main thread's own figures are a floor: a `modelUsage` without counts (older Claude Code) still records the turn.
    const main = (counted[mainKey] ??= emptySpend())
    if (input.processMark && keys.includes(mainKey)) input.processMark.main = mainKey
    main.input = Math.max(main.input, spendCount(raw.input_tokens))
    main.output = Math.max(main.output, spendCount(raw.output_tokens))
    main.reasoning = Math.max(main.reasoning, spendCount(raw.output_tokens_details?.thinking_tokens))
    main.cacheRead = Math.max(main.cacheRead, spendCount(raw.cache_read_input_tokens))
    main.cacheWrite = Math.max(main.cacheWrite, spendCount(raw.cache_creation_input_tokens))
    const reported = result.modelUsage?.[mainKey]?.contextWindow
    const contextWindow = typeof reported === "number" && Number.isFinite(reported) && reported > 0 ? Math.floor(reported) : undefined
    const measured = lastCall && input.measuresContext?.() !== false ? lastCall.prompt + lastCall.output : undefined
    const clamped = measured !== undefined && contextWindow !== undefined && measured > contextWindow
    const event = (name: string, spend: ClaudeSpend): EngineEvent => ({ type: "usage", provider: "claude", model: name, input: spend.input, output: spend.output, reasoning: Math.min(spend.reasoning, spend.output), cacheRead: spend.cacheRead, cacheWrite: spend.cacheWrite, ...cacheTtl() })
    const others = Object.entries(counted).filter(([name, spend]) => name !== mainKey && spendTotal(spend) > 0).map(([name, spend]) => event(name, spend))
    return [...others, {
      ...event(mainKey, main),
      ...(measured !== undefined ? { context: clamped ? contextWindow! : Math.round(measured) } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(input.compactAt ? { compactAt: input.compactAt } : {}),
      ...(clamped ? { contextApprox: true as const } : {}),
    } as EngineEvent]
  }

  /**
   * What the turn's calls reported, summed by model, for a turn that ends without `result`; `partial` marks it as counted from the calls.
   * A known process mark moves past it, so the process's next `result` does not count those calls again.
   */
  function spentUsage(): EngineEvent[] {
    if (reported || !spent.size) return []
    const byModel = spentByModel(Object.keys(input.processMark?.spend ?? {}))
    if (input.processMark) addToMark(input.processMark, byModel)
    const mainKey = modelKey(model ?? "claude", Object.keys(byModel))
    const ordered = Object.entries(byModel).sort(([a], [b]) => Number(a === mainKey) - Number(b === mainKey))
    return ordered.map(([name, spend]) => ({ type: "usage", provider: "claude", model: name, input: spend.input, output: spend.output, reasoning: 0, cacheRead: spend.cacheRead, cacheWrite: spend.cacheWrite, ...cacheTtl(), partial: true }) as EngineEvent)
  }

  /** Closes what the turn left open: tool calls without a result end interrupted (or error), streamed text ends ok. */
  function finish(status: "ok" | "interrupted" | "error") {
    for (const open of blocks.values()) if (open.itemId) input.emit({ type: "item.completed", itemId: open.itemId, status: status === "ok" ? "ok" : "interrupted", text: clip(open.text) })
    blocks.clear()
    for (const itemId of tools.values()) input.emit({ type: "item.completed", itemId, status: status === "error" ? "error" : "interrupted" })
    tools.clear()
    for (const itemId of agentTools.values()) input.emit({ type: "item.completed", itemId, status: status === "error" ? "error" : "interrupted" })
    agentTools.clear()
    const partial = spentUsage()
    if (partial.length) reported = true
    for (const event of partial) input.emit(event)
  }

  return {
    /** True while an agent this turn started in the background still runs. */
    hasBackgroundAgents: () => backgroundAgents.size > 0,
    stopBackground,
    /**
     * A message the main agent sent to one of this turn's agents (`SendMessage`, its `toolUseId`): it shows in that agent's thread,
     * which reads it at its next step. False when the agent is not one of this turn's.
     */
    /**
     * An agent this process runs that no turn of it started: one launched before the process was replaced (a daemon restart) and
     * started again by a message. It gets a background call in this turn, so its work fills a thread instead of being dropped.
     */
    /** A tool call this turn already showed: its own Agent call, not a sub-agent to adopt. */
    knowsToolUse: (toolUseId: string) => tools.has(toolUseId) || agents.has(toolUseId),
    /** True for one of this turn's own Agent calls. */
    isAgentCall: (toolUseId: string) => agents.has(toolUseId),
    adoptAgent(agent: { toolUseId: string; taskId?: string; description: string; agent?: string }) {
      if (agents.has(agent.toolUseId)) return
      const itemId = input.newItemId()
      agents.set(agent.toolUseId, itemId)
      if (agent.taskId) agentCalls.set(agent.taskId, agent.toolUseId)
      backgroundAgents.add(agent.toolUseId)
      input.emit({ type: "item.started", itemId, kind: "tool_call", meta: { tool: `agent ${agent.description}`.slice(0, 200), subagent: true, agent: agent.agent ?? "agent", background: true } })
      input.emit({ type: "item.completed", itemId, status: "ok", text: "running in the background", meta: { subagent: true, background: true } })
    },
    sentToAgent(sent: { toolUseId: string; to: string; text: string }): boolean {
      const parent = agentIds.get(sent.to)
      if (!parent) return false
      if (sentShown.has(sent.toolUseId)) return true
      sentShown.add(sent.toolUseId)
      sentText.set(parent, sent.text)
      const itemId = input.newItemId()
      input.emit({ type: "item.started", itemId, kind: "user_message", meta: { agentParent: parent } })
      input.emit({ type: "item.completed", itemId, status: "ok", text: clip(sent.text), meta: { agentParent: parent, sentToAgent: true } })
      return true
    },
    /** True for a record of one of this turn's agents: something it did, or Claude Code's notice that it started or ended. */
    owns(message: ClaudeMessage): boolean {
      return (message.parent_tool_use_id || isTaskNotice(message)) && agentCall(message) !== undefined
    },
    /** Feeds one message; returns the `result` message when the turn ended. */
    accept(message: ClaudeMessage): ClaudeMessage | undefined {
      const call = message.parent_tool_use_id || isTaskNotice(message) ? agentCall(message) : undefined
      const agentId = isTaskNotice(message) ? message.task_id : message.parent_tool_use_id ? message.agent_id : undefined
      if (call && typeof agentId === "string" && agentId) agentCalls.set(agentId, call)
      const resumed = message.parent_tool_use_id || (message.type === "system" && message.subtype === "task_started") ? call : undefined
      if (resumed && endedAgents.delete(resumed)) backgroundAgents.add(resumed)
      if (isTaskNotice(message)) return void onTaskNotice(message, call)
      if (message.parent_tool_use_id) {
        const parent = call ? agents.get(call) : undefined
        if (parent) onAgentMessage(message, parent)
        return undefined
      }
      if (message.type === "stream_event") onStreamEvent(message.event)
      else if (message.type === "system" && message.subtype === "thinking_tokens") onThinkingTokens(message)
      // The call before a compaction read what the summary replaced: until the next call, the context is what Claude Code says it kept.
      else if (message.type === "system" && message.subtype === "compact_boundary") {
        const kept = count(message.compact_metadata?.post_tokens)
        lastCall = kept > 0 ? { id: "", prompt: kept, output: 0 } : undefined
      } else if (message.type === "assistant") {
        // A synthetic message (an API error, Claude Code's answer to its own command) is no model call: it says nothing of the context.
        if (message.message?.model !== "<synthetic>") noteCall(message.message?.id, message.message?.usage, message.message?.model)
        // Claude Code answers its own commands (`/reload-plugins`) with a whole synthetic message and no stream.
        else if (Array.isArray(message.message.content)) {
          for (const part of message.message.content) if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) say(part.text)
        }
      } else if (message.type === "user") onToolResults(message.message?.content, message.tool_use_result)
      else if (message.type === "result") {
        const events = usage(message)
        if (events.length) reported = true
        for (const event of events) input.emit(event)
        // A dedicated /compact turn produces a compaction card, not a chat answer.
        if (silent && input.measuresContext?.() !== false && resultOutcome(message).status === "ok" && message.terminal_reason !== "aborted_streaming" && message.terminal_reason !== "aborted_tools") {
          const reason = (typeof message.result === "string" ? message.result.trim() : "") || (typeof message.terminal_reason === "string" ? message.terminal_reason : "")
          say(`Claude Code ended the turn without an answer${reason ? `: ${reason}` : "."}`)
        }
        return message
      }
      return undefined
    },
    finish,
  }
}

/** The turn's outcome from its `result` message: an interrupt is not an error. */
export function resultOutcome(result: ClaudeMessage): { status: "ok" } | { status: "error"; code: string; message: string } {
  if (result.terminal_reason === "aborted_streaming" || result.terminal_reason === "aborted_tools") return { status: "ok" }
  if (result.subtype === "success" && !result.is_error) return { status: "ok" }
  const errors = Array.isArray(result.errors) ? result.errors.filter((error: unknown) => typeof error === "string" && error).join("\n") : ""
  const message = errors || (typeof result.result === "string" && result.result) || String(result.subtype ?? "error")
  return { status: "error", code: "claude_turn_failed", message: `[CLAUDE]: ${message.slice(0, 2000)}` }
}

/**
 * Whether a failed turn's message is a failure worth resuming: `network` (no route to the API: DNS, reset, timeout), `transient` (the
 * provider answered 5xx, 408/429 without a quota marker, or "overloaded"). Auth, invalid request, quota and everything else fail at once.
 */
export function transientFailure(message: string): "network" | "transient" | undefined {
  if (/not logged in|unauthori[sz]ed|\b40[13]\b|invalid[_ ]request|usage limit|quota|credit balance|prompt is too long|rate_limit_error.*(weekly|monthly)/i.test(message)) return undefined
  if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|ENETDOWN|can'?t reach the api server|unable to connect|socket (hang up|connection was closed)|network connection was lost|fetch failed|connection error/i.test(message)) return "network"
  if (/overloaded|\bAPI Error: (5\d\d|408|429)\b|\b(500|502|503|504|529)\b|internal server error|bad gateway|service unavailable|gateway time-?out|request timed out/i.test(message)) return "transient"
  return undefined
}

/**
 * Claude Code's "Not logged in · Please run /login" names its own slash command, which MendCode's prompt does not have. The turn
 * says instead the official login of the Claude Code MendCode runs, the user's own.
 */
export function signInHint<T extends ReturnType<typeof resultOutcome>>(outcome: T): T {
  if (outcome.status !== "error" || !/not logged in/i.test(outcome.message)) return outcome
  return { ...outcome, message: `${outcome.message} · sign Claude Code in from a terminal: claude auth login` }
}

/**
 * A tool call that changes which MCP servers Claude Code has: `claude mcp add|remove…` in a command, or a write to an MCP
 * configuration file. Claude Code reads its servers when its process starts, so the process is started again after such a turn.
 */
export function changesMcpServers(name: string, args: Record<string, any> | undefined) {
  if (!args) return false
  if (name === "Bash") return /\bclaude\s+mcp\s+(add|add-json|add-from-claude-desktop|remove|reset-project-choices)\b/.test(String(args.command ?? ""))
  if (name === "Write" || name === "Edit" || name === "MultiEdit") return /(^|\/)(\.mcp\.json|\.claude\.json)$/.test(String(args.file_path ?? ""))
  return false
}

/**
 * Said after Claude Code's own prompt while MendCode names the reply language: a turn Claude Code starts on its own (a background
 * task ended) and the turns after a compaction carry mostly English (notices, tool output, the summary), and the per-message line
 * alone did not always hold the replies to the user's language there.
 */
export const REPLY_LANGUAGE_NOTE = "Language: always reply in the language of the user's own messages, including turns started by a notice (a background task ended) and after a compaction. Notices, tool output and summaries in another language do not change it. A `Reply in …` line added to a message names it; reasoning summaries follow it too."

/** Said after Claude Code's own prompt, so the model does not tell the user to open a new session after adding a server. */
export const MCP_RELOAD_NOTE = "MCP servers: after you add, change or remove one (`claude mcp add`, `.mcp.json`), this app restarts Claude Code when the turn ends and keeps the conversation. The server's tools are there on the user's next message; say so instead of asking for a new session."
