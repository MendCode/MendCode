import { defineTool, type Tool } from "@mendcode/tools"
import { z } from "zod"
import type { ModelMessage, ToolSpec } from "./provider"

export const TOOL_SEARCH_NAME = "tool_search"
export const TOOL_SEARCH_WIRE_NAME = "mendcode_tool_search"
export const MAX_DISCOVERED_TOOLS = 64
export const MAX_SEARCH_BYTES = 24 * 1024

/**
 * The code graph's lookups a coding turn reaches for instead of `grep` and `read`: where a symbol is, who calls it, what a file declares.
 * They are in the catalogue only with the feature `codegraph`, and are then always listed: a model that cannot see them greps and reads
 * whole files, which costs far more than their three short schemas. The map, the impact note and `code_search` stay behind `tool_search`.
 */
export const GRAPH_CORE = ["graph_find", "graph_callers", "graph_file_api"] as const

/** v1 primary capabilities, using the native engine's names. MCP, custom and extension tools are secondary. */
const PRIMARY_TOOLS = new Set([
  "shell", "read", "glob", "grep", "ls", "edit", "write", "apply_patch", "task", "task_status",
  "shell_output", "shell_kill", "shell_session", "shell_monitor", "sleep", "notebook_edit", "webfetch", "websearch", "browser", "todo", "skill", "loop", "workflow_start",
  "workflow_status", "review", "sessions", "tell", "memory", "remember", "memory_graph", "image_gen",
  "question", "plan_submit", "plan_review", "plan_exit", "lsp", "diagnostics", "secrets",
  "get_goal", "create_goal", "update_goal", "code", "tool_start", "tool_status", "tool_wait", "tool_cancel",
  "question_async", "session_search", "session_read", "snip", "worktree", "customize_ui", ...GRAPH_CORE, TOOL_SEARCH_NAME,
  // A bot's own learning tools: offered to a bot's turn only (the engine drops them anywhere else).
  "bot_note", "bot_skill", "bot_schedule",
  // The Today chat's own tool: offered to a Today chat only.
  "today",
  // The tool of a chat with a Blueprint draft open, and of no other.
  "blueprint",
])

export const isPrimaryTool = (name: string) => PRIMARY_TOOLS.has(name)

/**
 * The lean coding core (feature `lean_tools`, docs/tool-discovery.md): what a coding turn uses, and nothing it pays for on every
 * call without using. Everything else, heavy or rare (workflows, loops, worktrees, memory, sessions, notebooks, LSP, MCP...), is one
 * `tool_search` away and joins the request at its end once discovered. `ls` is not in it: `read` lists a directory too.
 */
const LEAN_CORE = new Set([
  "shell", "read", "glob", "grep", "edit", "write", "apply_patch", "shell_output", "shell_kill", "task", "task_status", "skill", "webfetch", "question",
  "plan_submit", "plan_review", "plan_exit", "code", "snip", "customize_ui", ...GRAPH_CORE, TOOL_SEARCH_NAME,
  "bot_note", "bot_skill", "bot_schedule", "today", "blueprint",
])

/** File search by name and by content (feature `find_tools`, every tier): without them minimalist's first request fell under the provider's cacheable minimum. */
export const FIND_TOOLS: ReadonlySet<string> = new Set(["glob", "grep"])
/** The user's own screen settings (feature `ui_tool`): listed, a model asked to hide a bar used it 20 times of 20; deferred, 14 of 20. */
export const UI_TOOL = "customize_ui"
/**
 * The tool list up to and including `tool_search`: what every request of a session has in common, since found tools are appended after it.
 * Works on spec lists and on provider bodies (`name`, `function.name`, the Responses wire name and its client-executed `tool_search` entry);
 * a list without `tool_search` is returned whole.
 */
export function withoutDiscovered<T>(tools: readonly T[]): readonly T[] {
  const isSearch = (tool: unknown) => {
    const entry = tool as { type?: unknown; name?: unknown; function?: { name?: unknown } } | null
    const name = entry?.name ?? entry?.function?.name
    return name === TOOL_SEARCH_NAME || name === TOOL_SEARCH_WIRE_NAME || name === undefined && entry?.type === TOOL_SEARCH_NAME
  }
  const at = tools.findIndex(isSearch)
  return at === -1 ? tools : tools.slice(0, at + 1)
}

/** Checklists and goals: worth a place in every request of a long session, not of a one-turn coding task (feature `plan_tools`). */
export const PLAN_TOOLS: ReadonlySet<string> = new Set(["todo", "get_goal", "create_goal", "update_goal"])

/**
 * Tools of the lean core that a turn needs only in a situation: reading or stopping a background command, a sub-agent's status, a web
 * page, a question to the user, the plan-mode tools. With the feature `aux_tools` off (every tier unless the user turns it on) they are
 * not listed in every request: `impliedTools` lists each one as soon as its situation arises, and `tool_search` finds any of them before that.
 */
export const AUX_TOOLS: ReadonlySet<string> = new Set(["shell_output", "shell_kill", "task_status", "webfetch", "question", "plan_submit", "plan_review", "plan_exit"])

/**
 * The auxiliary tools a listed tool can call for, listed with it from a chat's first call. The tool list opens every provider's cached
 * prefix, so listing one only once its situation arose (a background command started, a sub-agent launched, a project search ran) made
 * that call read the whole conversation uncached (test/tool-list-fixed.test.ts).
 */
export const COMPANION_TOOLS: Readonly<Record<string, readonly string[]>> = { shell: ["shell_output", "shell_kill"], task: ["task_status"], session_search: ["session_open"] }

/** The user's visible plan (feature `visible_plan`): listed in every request of balanced and full whatever `plan_tools` says. */
export const VISIBLE_PLAN_TOOL = "todo"

/**
 * How the catalogue is cut: which tools are always listed. Derived from the lean, plan, auxiliary, find, screen-settings and
 * visible-plan features by the engine.
 */
export type CatalogMode = { lean: boolean; planTools: boolean; aux: boolean; find: boolean; ui: boolean; visiblePlan: boolean }
export const LEGACY_CATALOG: CatalogMode = { lean: false, planTools: true, aux: true, find: true, ui: true, visiblePlan: true }

/**
 * The auxiliary tools the conversation already calls for, so nothing that worked with them listed needs a search first: the plan
 * tools while the session is in plan mode, the two that read and stop a background command once one was started, and a sub-agent's
 * status once one was launched, and `session_open` once a project search ran. `background` says the session still owns background commands (the registry outlives a compaction, which drops
 * the call that started them), so their two tools stay listed.
 */
export function impliedTools(messages: readonly ModelMessage[], plan: boolean, background = false): string[] {
  const implied = new Set<string>(plan ? ["plan_submit", "plan_review", "plan_exit"] : [])
  if (background) { implied.add("shell_output"); implied.add("shell_kill") }
  for (const message of messages) {
    if (message.role !== "assistant") continue
    for (const call of message.toolCalls) {
      if (call.name === "shell" && (call.args as { background?: unknown } | null)?.background === true) { implied.add("shell_output"); implied.add("shell_kill") }
      if (call.name === "task") implied.add("task_status")
      // A session found in the project is one step from "take me there".
      if (call.name === "session_search" && (call.args as { scope?: unknown } | null)?.scope === "project") implied.add("session_open")
    }
  }
  return [...implied]
}

/** Whether `name` is always listed under `mode`; every other tool is deferred behind `tool_search` while discovery is on. */
export function isPrimaryIn(name: string, mode: CatalogMode): boolean {
  if (name === VISIBLE_PLAN_TOOL && mode.visiblePlan) return true
  if (PLAN_TOOLS.has(name)) return mode.planTools && (mode.lean || PRIMARY_TOOLS.has(name))
  if (mode.lean && (!mode.aux && AUX_TOOLS.has(name) || !mode.find && FIND_TOOLS.has(name) || !mode.ui && name === UI_TOOL)) return false
  return mode.lean ? LEAN_CORE.has(name) : PRIMARY_TOOLS.has(name)
}

/** Callers of the harness itself (the orientation and impact notes) leave no trace that could list a schema. */
const HARNESS_CALL = /^graph_(orientation|impact)_/

/** Only tool history activates schemas; user text, failed searches, harness notes and compacted history cannot. Insertion order is discovery order. */
export function activeToolNames(messages: readonly ModelMessage[], primary: (name: string) => boolean = isPrimaryTool) {
  const active = new Set<string>()
  const add = (name: string) => {
    if (!primary(name) && active.size < MAX_DISCOVERED_TOOLS) active.add(name)
  }
  for (const message of messages) {
    if (message.role !== "tool") continue
    if (HARNESS_CALL.test(message.callId)) continue
    if (message.name !== TOOL_SEARCH_NAME) add(message.name)
    if (!message.isError && (message.name === TOOL_SEARCH_NAME || message.name === "code") && Array.isArray(message.discoveredTools)) {
      for (const name of message.discoveredTools) if (typeof name === "string") add(name)
    }
  }
  return active
}

export function searchTools(catalog: readonly ToolSpec[], query: string, limit = 5, active: ReadonlySet<string> = new Set(), primary: (name: string) => boolean = isPrimaryTool) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.slice(0, 16) ?? []
  const matches = catalog
    .filter((tool) => tool.name !== "invalid" && tool.name !== TOOL_SEARCH_NAME)
    .map((tool) => {
      const name = tool.name.toLowerCase(), description = tool.description.toLowerCase()
      const score = words.reduce((sum, word) => sum + (name === word ? 20 : name.includes(word) ? 8 : description.includes(word) ? 1 : 0), 0)
      return { tool, score }
    })
    .filter(({ score }) => words.length === 0 || score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, Math.min(8, Math.max(1, limit)))
  const result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>; omitted: number } = { tools: [], omitted: 0 }
  let slots = Math.max(0, MAX_DISCOVERED_TOOLS - active.size)
  for (const { tool } of matches) {
    const needsSlot = !primary(tool.name) && !active.has(tool.name)
    if (needsSlot && slots === 0) { result.omitted++; continue }
    const entry = { name: tool.name, description: tool.description.slice(0, 3000), inputSchema: tool.parameters }
    // Include envelope overhead and multibyte characters, not just the schema's character count.
    const candidate = { tools: [...result.tools, entry], omitted: matches.length - result.tools.length - 1 }
    if (Buffer.byteLength(JSON.stringify(candidate)) > MAX_SEARCH_BYTES) { result.omitted++; continue }
    result.tools.push(entry)
    if (needsSlot) slots--
  }
  return result
}

/** The tools a session's model can call: listed in every request, or deferred behind `tool_search`. */
export type ToolCatalog = { listed: readonly string[]; deferred: readonly string[]; /** This turn's limits (a peer's, a scripted run's) took sub-agents (`task`) away: the line says so, so a request for one costs no search. */ noTask?: true }

/** Appended after the fixed text of the capability line, so a catalogue with `task` produces the same line as before. */
export const NO_TASK_NOTE = " This turn has no sub-agents (`task`): if asked to launch one, say so instead of searching for it."

/**
 * MendCode's own capabilities a model tends to deny having when their schemas are deferred (an image, the screen, the web, memory...).
 * A group is named only when the session's catalogue has one of its tools, so the line cannot promise a tool this session lacks.
 */
const CAPABILITY_GROUPS: ReadonlyArray<{ tools: readonly string[] | RegExp; name?: string; note?: string }> = [
  { tools: ["image_gen"], note: "pictures show in MendCode" },
  { tools: /^computer_/, name: "computer_*", note: "computer use" },
  { tools: ["remember", "memory"] },
  { tools: ["websearch", "webfetch"] },
  { tools: ["browser"] }, { tools: ["screenshot"] }, { tools: ["loop"] },
  { tools: /^workflow_/, name: "workflow_*" },
  { tools: ["lsp"] }, { tools: ["secrets"] }, { tools: ["threads"] }, { tools: ["pr_watch"] }, { tools: ["todo"] },
  // Deferred, a model asked to change the default model told the user to do it by hand.
  { tools: ["mendcode_settings"], note: "default model, tier, permissions, context window" },
  // Deferred behind the always-listed customize_ui, "rename the title" read as a screen setting.
  { tools: ["session_meta"], note: "session title, pin, archive" },
]

/** The group's present tools in one of the two lists, as the model reads them: `remember/memory`, `computer_* (computer use)`. */
function capabilityLabels(names: ReadonlySet<string>): string[] {
  return CAPABILITY_GROUPS.flatMap(({ tools, name, note }) => {
    const present = Array.isArray(tools) ? tools.filter((tool) => names.has(tool)) : [...names].filter((tool) => (tools as RegExp).test(tool))
    if (!present.length) return []
    const label = name ?? present.join("/")
    return [note ? `${label} (${note})` : label]
  })
}

/**
 * One line naming the capabilities of this catalogue, deferred ones included: it is built from the catalogue alone, in a fixed order,
 * so it is the same on every call of a session until its tool set changes (finding a tool does not move one from deferred to listed).
 */
export function capabilityIndex(catalog: ToolCatalog): string {
  // A listed `todo` has its own prompt line.
  const listed = capabilityLabels(new Set(catalog.listed.filter((name) => name !== VISIBLE_PLAN_TOOL))), deferred = capabilityLabels(new Set(catalog.deferred))
  if (!listed.length && !deferred.length) return ""
  const sentences = [
    ...(listed.length ? [`MendCode tools listed here: ${listed.join(", ")}.`] : []),
    ...(deferred.length ? [`${listed.length ? "Also" : "MendCode tools"} reached through \`${TOOL_SEARCH_NAME}\` (load, then call): ${deferred.join(", ")}.`] : []),
  ]
  return `${sentences.join(" ")} Do not claim you lack them.${catalog.noTask ? NO_TASK_NOTE : ""}`
}

/** The host supplies the permission-filtered catalog again at execution time; lookup never invokes a tool. */
export function createToolSearch(catalog: () => readonly ToolSpec[], active: ReadonlySet<string>, primary: (name: string) => boolean = isPrimaryTool, hint?: (query: string) => string | undefined): Tool {
  const discovered = new Set(active)
  return defineTool({
    name: TOOL_SEARCH_NAME,
    description: "Find more tools (glob, grep, ls, webfetch, websearch, memory, image generation, computer use, MCP, extensions...) by task, name or keyword; matches become directly callable. Search before assuming one is missing. Finding a tool never grants permission to run it.",
    permission: "read",
    args: z.strictObject({ query: z.string().max(500), limit: z.number().int().min(1).max(8).optional() }),
    async execute({ query, limit }, { signal }) {
      signal.throwIfAborted()
      const result = searchTools(catalog(), query, limit, discovered, primary)
      for (const tool of result.tools) if (!primary(tool.name)) discovered.add(tool.name)
      // A tool missing for want of a login or key says so, instead of an empty list the model reads as "not offered here".
      const missing = hint?.(query)
      return { output: JSON.stringify(missing ? { ...result, hint: missing } : result), title: "Tool discovery", truncated: false, isError: false, discoveredTools: result.tools.map((tool) => tool.name) }
    },
  })
}
