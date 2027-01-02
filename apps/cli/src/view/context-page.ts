import { IMAGE_TOKENS } from "@mendcode/protocol/wire"
import type { ContextReport, ContextSection } from "@mendcode/protocol"
import { glyphModeOf, type ColorName, type Glyphs, type Line, type Span } from "../ui/theme"
import { beside, clip, columns, deck, deckChrome, fit, lineWidth, spread } from "./deck"
import { kvList, section, type PageTab } from "./page"
import { meter } from "./panel-card"
import { truncateEnd } from "./session-list"
import { textWidth, wrap } from "./wrap"

export type ContextPageAction = { type: "none" } | { type: "close" } | { type: "refresh" }

/** `tab` is 0 for Overview, 1 for Largest and 2 for Files. Without a state the page shows the first two stacked, without tabs. */
export type ContextPageState = { tab?: number; scroll?: number }

const PAGE_TABS: PageTab[] = [{ key: "1", label: "Overview" }, { key: "2", label: "Largest" }, { key: "3", label: "Files" }]
const TAB_COUNT = PAGE_TABS.length
/** Esc/q closes, r refreshes; everything else is ignored. */
export function contextPageKey(key: string): ContextPageAction {
  if (key === "\x1b" || key === "q") return { type: "close" }
  if (key === "r") return { type: "refresh" }
  return { type: "none" }
}

export function createContextPageState(): ContextPageState {
  return {}
}

/** Like `contextPageKey`, with the tab state: tab and shift-tab cycle, 1 and 2 jump. Same state object when nothing changed. */
export function contextPageStateKey(state: ContextPageState, key: string): { state: ContextPageState; action: ContextPageAction } {
  const tab = state.tab === 1 || state.tab === 2 ? state.tab : 0
  const go = (next: number) => ({ state: next === tab ? state : { ...state, tab: next, scroll: 0 }, action: { type: "none" } as ContextPageAction })
  if (key === "\t") return go((tab + 1) % TAB_COUNT)
  if (key === "\x1b[Z") return go((tab + TAB_COUNT - 1) % TAB_COUNT)
  if (key === "1" || key === "2" || key === "3") return go(Number(key) - 1)
  if (key === "\x1b[6~" || key === "\x1b[5~") return { state: { ...state, scroll: Math.max(0, (state.scroll ?? 0) + (key === "\x1b[6~" ? 10 : -10)) }, action: { type: "none" } }
  return { state, action: contextPageKey(key) }
}

// Many themes draw `code` and `warning` alike: they go to the parts that differ most in size.
const CATEGORIES: Array<{ id: string; label: string; color: ColorName }> = [
  { id: "system", label: "System prompt", color: "heading" },
  { id: "tools", label: "Built-in tools", color: "link" },
  { id: "mcp", label: "MCP servers", color: "info" },
  { id: "agents", label: "Agents", color: "code" },
  { id: "memory", label: "Memory files", color: "warning" },
  { id: "skills", label: "Skills", color: "accent" },
  { id: "messages", label: "Messages", color: "success" },
  { id: "harness", label: "Prompt, tools and files", color: "heading" },
]
const WIDE_WIDTH = 110
const HINTS = ["r refresh · tab/1-3 tabs · PgDn more · esc back", "r refresh · tab tabs · esc back"]
const label = (text: string): Span => ({ text, fg: "muted" })
const tokens = (n: number) => Math.round(n).toLocaleString("en-US")
const percent = (part: number, whole: number) => {
  const share = (part / Math.max(1, whole)) * 100
  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`
}
const plural = (n: number, one: string) => `${tokens(n)} ${one}${n === 1 ? "" : "s"}`

/** Older reports have no categories: their sections are grouped into them. */
function slices(report: ContextReport): ContextSection[] {
  if (report.categories) return report.categories
  const grouped = new Map<string, ContextSection>()
  for (const entry of report.sections) {
    const id = entry.id.startsWith("history") ? "messages" : entry.id === "tools" ? "tools" : entry.id === "system:skills" ? "skills" : entry.id === "system:memory" ? "memory" : entry.id === "system:agent" ? "agents" : "system"
    const target = grouped.get(id) ?? { id, label: id, chars: 0, tokens: 0 }
    target.chars += entry.chars
    target.tokens += entry.tokens
    if (entry.count !== undefined) target.count = (target.count ?? 0) + entry.count
    grouped.set(id, target)
  }
  return [...grouped.values()]
}

/** Tokens in use: the provider's count of the last call when there is one; the estimate is only the fallback. */
export const contextUsed = (report: ContextReport) => report.measuredTokens ?? report.estimatedTokens

/** A harness (Claude Code) that has not answered yet: what it sends beyond the messages is unknown, so no total is shown. */
const harnessUnmeasured = (report: ContextReport) => report.harness !== undefined && report.measuredTokens === undefined && slices(report).every((entry) => entry.id === "messages")

/** What the estimates are multiplied by: chars / 4 can come to more than the provider counted, and no part is larger than the whole. */
function estimateScale(report: ContextReport): number {
  const attributed = slices(report).reduce((sum, entry) => sum + entry.tokens, 0)
  const used = contextUsed(report)
  return attributed > used ? used / attributed : 1
}

/** The report with every list's sizes on the same scale as the parts, so a message never weighs more than all the messages. */
function toScale(report: ContextReport): ContextReport {
  const scale = estimateScale(report)
  if (scale === 1) return report
  const sized = <T extends { tokens: number }>(entries: readonly T[]) => entries.map((entry) => ({ ...entry, tokens: Math.round(entry.tokens * scale) }))
  return {
    ...report, largest: sized(report.largest),
    ...(report.files ? { files: sized(report.files) } : {}), ...(report.rent ? { rent: sized(report.rent) } : {}),
    ...(report.repeatedReads ? { repeatedReads: sized(report.repeatedReads) } : {}), ...(report.mcpTools ? { mcpTools: sized(report.mcpTools) } : {}),
    ...(report.memoryFiles ? { memoryFiles: sized(report.memoryFiles) } : {}), ...(report.skills ? { skills: sized(report.skills) } : {}),
    ...(report.agents ? { agents: sized(report.agents) } : {}), ...(report.extensions ? { extensions: sized(report.extensions) } : {}),
  }
}

export type ContextPart = { id: string; label: string; color: ColorName; tokens: number; count?: number }

/**
 * What fills the context, biggest first, adding up to exactly what is used. The parts are estimates (chars / 4): when they come to more
 * than the provider counted they are scaled down to it, and what they leave unexplained is a part of its own. Empty parts are left out.
 */
export function contextParts(report: ContextReport): { used: number; limit: number; free: number; parts: ContextPart[] } {
  const used = contextUsed(report)
  const found = slices(report).filter((entry) => entry.tokens > 0)
  const scale = estimateScale(report)
  const parts = found.map((entry): ContextPart => {
    const known = CATEGORIES.find((category) => category.id === entry.id)
    return { id: entry.id, label: entry.id === "harness" || !known ? entry.label : known.label, color: known?.color ?? "secondary", tokens: Math.floor(entry.tokens * scale), ...(entry.count ? { count: entry.count } : {}) }
  }).sort((a, b) => b.tokens - a.tokens)
  const rest = used - parts.reduce((sum, entry) => sum + entry.tokens, 0)
  if (scale < 1 && parts[0]) parts[0].tokens += rest
  else if (rest > 0) parts.push({ id: "other", label: "Reasoning and formatting", color: "secondary", tokens: rest })
  return { used, limit: report.compactAtTokens, free: Math.max(0, report.compactAtTokens - used), parts: parts.filter((entry) => entry.tokens > 0) }
}

/** One bar exactly `width` cells wide from empty to the compaction point: a run per part, then what is free. Every part has at least a cell. */
export function contextBar(report: ContextReport, width: number, ascii = false): Line {
  const { parts, used, limit } = contextParts(report)
  const filled = used > 0 ? Math.min(width, Math.max(1, Math.round((Math.min(used, limit) / limit) * width))) : 0
  const shown = parts.slice(0, filled)
  const total = Math.max(1, shown.reduce((sum, entry) => sum + entry.tokens, 0))
  const spare = filled - shown.length
  const cells = shown.map((entry) => 1 + Math.floor((entry.tokens / total) * spare))
  if (cells.length) cells[0]! += filled - cells.reduce((sum, count) => sum + count, 0)
  return [...shown.map((entry, index): Span => ({ text: (ascii ? "#" : "█").repeat(cells[index]!), fg: entry.color })), { text: (ascii ? "-" : "░").repeat(width - filled), fg: "border" }]
}

const COUNTED: Record<string, string> = { messages: "message", mcp: "server", tools: "tool", agents: "agent", memory: "file", skills: "skill" }

function countOf(report: ContextReport, part: ContextPart): string {
  if (!part.count) return ""
  // The native engine counts an MCP server's tools; Claude Code names the servers.
  return plural(part.count, part.id === "mcp" && !report.harness ? "tool" : COUNTED[part.id] ?? "entry")
}

function overview(report: ContextReport, width: number, ascii: boolean): Line[] {
  const { parts, used, limit, free } = contextParts(report)
  const window = report.contextWindow !== undefined && report.contextWindow !== limit
    ? `The model's window is ${tokens(report.contextWindow)}${report.contextWindowOverride ? ", set with /context-window" : ""}.` : ""
  const prose = (text: string) => wrap(text, width).map((row): Line => [label(row)])
  if (harnessUnmeasured(report)) return [
    [{ text: `Compacts at ${tokens(limit)} tokens`, fg: "text", bold: true }],
    [{ text: (ascii ? "-" : "░").repeat(width), fg: "border" }],
    ...prose(`The count appears after ${report.harness}'s first answer. ${window}`.trim()),
  ]
  const pressure = used / limit
  const tone: ColorName = pressure >= 0.9 ? "error" : pressure >= 0.7 ? "warning" : "success"
  const measured = report.measuredTokens !== undefined
  const head: Line = [{ text: `${measured ? "" : "≈"}${tokens(used)}`, fg: tone, bold: true }, label(` of ${tokens(limit)} tokens`)]
  const room = used > limit ? `${tokens(used - limit)} past the point where it compacts.` : `${tokens(free)} left before it compacts.`
  const nameWidth = Math.min(Math.max(...parts.map((part) => textWidth(part.label)), 4), Math.max(8, width - 26))
  const countWidth = width >= 64 ? Math.max(0, ...parts.map((part) => textWidth(countOf(report, part)))) : 0
  const numberWidth = Math.max(...parts.map((part) => tokens(part.tokens).length + 1), tokens(free).length)
  const barWidth = Math.min(24, width - nameWidth - (countWidth ? countWidth + 2 : 0) - numberWidth - 2 - 2 - 6 - 2)
  const mark = ascii ? "#" : "■"
  const row = (name: string, color: ColorName, count: string, amount: string, of: number, text: ColorName): Line => [
    { text: `${mark} `, fg: color },
    ...fit([{ text: truncateEnd(name, nameWidth), fg: text }], nameWidth),
    ...(countWidth ? [{ text: "  " }, ...fit([label(count)], countWidth)] : []),
    { text: `  ${amount.padStart(numberWidth)}`, fg: text },
    label(`  ${percent(of, limit).padStart(4)}`),
    ...(barWidth >= 6 ? [{ text: "  " }, ...meter({ ratio: of / limit, cells: barWidth, color, ascii })] : []),
  ]
  return [
    spread(head, [{ text: percent(used, limit), fg: tone, bold: true }], width),
    contextBar(report, width, ascii),
    ...prose(`${room} ${window}`.trim()),
    [],
    ...parts.map((part) => row(part.label, part.color, countOf(report, part), `≈${tokens(part.tokens)}`, part.tokens, "text")),
    row("Free", "border", "", tokens(free), free, "muted"),
    [],
    ...prose(`${measured ? "The total is the provider's own count" : "The total is an estimate until the next answer"}; the parts (≈) are estimates that add up to it.${report.images ? ` ${plural(report.images, "image")} at ≈${tokens(IMAGE_TOKENS)} each.` : ""}`),
    ...(report.harness && parts.some((part) => part.id === "harness") ? prose(report.harness === "Claude Code" ? "Its prompt, tools and files are one figure while Claude Code is not running; they are listed apart after your next message." : `${report.harness} does not say how its prompt, tools and files split.`) : []),
  ]
}

/** Tool schemas grouped by owner (built-in, an MCP server, an extension): what they cost every request against the calls seen. Biggest first. */
export function rentByOwner(report: ContextReport): Array<{ owner: string; tokens: number; tools: number; uses: number }> {
  const owners = new Map<string, { owner: string; tokens: number; tools: number; uses: number }>()
  for (const entry of report.rent ?? []) {
    const total = owners.get(entry.owner) ?? { owner: entry.owner, tokens: 0, tools: 0, uses: 0 }
    total.tokens += entry.tokens
    total.tools++
    total.uses += entry.uses
    owners.set(entry.owner, total)
  }
  return [...owners.values()].sort((a, b) => b.tokens - a.tokens || a.owner.localeCompare(b.owner))
}

/** An owner this large is worth a hint when none of its tools was called. */
const IDLE_RENT_TOKENS = 600

export function contextSuggestions(report: ContextReport): string[] {
  const out: string[] = []
  for (const owner of rentByOwner(report)) {
    if (owner.owner !== "built-in" && owner.uses === 0 && owner.tokens >= IDLE_RENT_TOKENS) out.push(`${owner.owner} adds ≈${tokens(owner.tokens)} tokens to every request (${owner.tools} tool${owner.tools === 1 ? "" : "s"}) and none was called in this history. Turn it off in /mcp or /extensions, or use /tier.`)
  }
  const result = report.largest.find((message) => message.role === "tool" && message.tokens >= Math.max(1000, contextUsed(report) * 0.05))
  if (result) out.push(`The largest tool result takes ≈${tokens(result.tokens)} tokens (${percent(result.tokens, contextUsed(report))} of what is used): ${result.preview}`)
  for (const read of report.repeatedReads ?? []) out.push(`${read.path} was read ${read.count} times · ≈${tokens(read.tokens)} tokens.`)
  if (contextUsed(report) >= report.compactAtTokens * 0.9) out.push(`Only ${tokens(Math.max(0, report.compactAtTokens - contextUsed(report)))} tokens left before it compacts. /compact summarizes the history now.`)
  return out
}

/** A titled list of what adds tokens, biggest first; the ones past `limit` are one line. Nothing when there is none. */
function listing(title: string, entries: readonly ContextSection[] | undefined, width: number, limit: number, name = (entry: ContextSection) => entry.label): Line[] {
  const rows = [...(entries ?? [])].filter((entry) => entry.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  if (!rows.length) return []
  const rest = rows.slice(limit)
  const total = rows.reduce((sum, entry) => sum + entry.tokens, 0)
  return [...section({
    title, width, body: kvList([
      ...rows.slice(0, limit).map((entry) => ({ label: name(entry), value: `≈${tokens(entry.tokens)}` })),
      ...(rest.length ? [{ label: `${rest.length} more`, value: `≈${tokens(rest.reduce((sum, entry) => sum + entry.tokens, 0))}`, tone: "muted" as const }] : []),
    ], width),
  }).toSpliced(0, 1, spread([{ text: title, fg: "text", bold: true }], [label(`${rows.length} · ≈${tokens(total)}`)], width)), []]
}

/** A path cut from its start: the file's name is what tells it apart. */
const pathEnd = (path: string, width: number) => (textWidth(path) > width ? `…${path.slice(path.length - Math.max(1, width - 1))}` : path)

function resources(report: ContextReport, width: number): Line[] {
  const out: Line[] = [
    ...listing("Memory files", report.memoryFiles, width, 8, (entry) => pathEnd(entry.label, Math.max(12, width - 9))),
    ...listing(report.harness ? "MCP servers" : "MCP tools", report.mcpTools, width, 8, (entry) => (report.harness ? `${entry.label}${entry.count ? ` · ${plural(entry.count, "tool")}` : ""}` : entry.label.replace(/^mcp__/, "").replace("__", " · "))),
    ...listing("Skills", report.skills, width, 5),
    ...listing("Agents", report.agents, width, 5),
    // Tool schemas an extension adds (already inside the tools): a heavy one can be turned off in /extensions.
    ...listing("Extensions", report.extensions, width, 8, (entry) => `${entry.label}${entry.count ? ` · ${plural(entry.count, "tool")}` : ""}`),
  ]
  // The same schemas by owner, against how often they were called: a tool nobody calls still costs its schema every request.
  const rent = report.rent ?? []
  if (rent.length) {
    const owners = rentByOwner(report)
    const idle = rent.filter((entry) => entry.uses === 0)
    out.push(...section({
      title: "Tool definitions, sent with every request", width,
      subtitle: `${idle.length} of ${rent.length} tools not called since the last compaction (≈${tokens(idle.reduce((sum, entry) => sum + entry.tokens, 0))})`,
      body: [
        ...kvList(owners.slice(0, 8).map((owner) => ({ label: `${owner.owner} · ${plural(owner.tools, "tool")} · ${owner.uses ? plural(owner.uses, "call") : "not called"}`, value: `≈${tokens(owner.tokens)}`, ...(owner.uses ? {} : { tone: "warning" as const }) })), width),
        ...(owners.length > 8 ? [[label(`${owners.length - 8} more owners`)]] : []),
      ],
    }), [])
  }
  return out
}

const ROLE: Record<ContextReport["largest"][number]["role"], string> = { user: "You", assistant: "Agent", tool: "Tool" }

/** One row each: who, what it was, its size. */
function largestList(report: ContextReport, width: number): Line[] {
  return report.largest.map((message) => {
    const size: Line = [{ text: `≈${tokens(message.tokens)}`, fg: "text" }]
    const who = ROLE[message.role].padEnd(7)
    return spread([label(who), ...clip([{ text: message.preview || "(no text)", fg: "text" }], Math.max(1, width - who.length - lineWidth(size) - 2))], size, width)
  })
}

function largestRows(report: ContextReport, width: number, ascii: boolean): Line[] {
  if (!report.largest.length) return [[label("No messages yet")]]
  const top = report.largest[0]!.tokens
  return report.largest.flatMap((message): Line[] => [
    [{ text: ROLE[message.role], fg: "text", bold: true }, label(` · ≈${tokens(message.tokens)} tokens · ${percent(message.tokens, contextUsed(report))} of what is used`)],
    meter({ ratio: message.tokens / Math.max(1, top), cells: Math.min(width, 48), color: message.role === "tool" ? "warning" : "success", ascii }),
    ...wrap(message.preview || "(no text)", width).slice(0, 3).map((text): Line => [{ text, fg: "text" }]),
    [],
  ]).slice(0, -1)
}

/** One row per file the history holds: path, how often it was read and edited, and what its results weigh. */
export function fileRows(report: ContextReport, width: number): Line[] {
  const files = report.files ?? []
  if (!files.length) return [[label("No file has been read or edited since the last compaction")]]
  const total = files.reduce((sum, file) => sum + file.tokens, 0)
  const rows: Line[] = [[{ text: `${plural(files.length, "file")} · ≈${tokens(total)} tokens`, fg: "text", bold: true }], []]
  for (const file of files) {
    const facts = `${file.reads ? `read ${file.reads}` : ""}${file.reads && file.edits ? " · " : ""}${file.edits ? `edited ${file.edits}` : ""} · ≈${tokens(file.tokens)}`
    const room = Math.max(8, width - facts.length - 2)
    const shown = file.path.length > room ? `…${file.path.slice(file.path.length - room + 1)}` : file.path
    rows.push([{ text: shown, fg: file.edits ? "warning" : "text" }, { text: " ".repeat(Math.max(2, width - shown.length - facts.length)) }, label(facts)])
  }
  return rows
}

/** Two columns on large terminals, one below the other on small ones; the page scrolls as a whole. */
export function renderContextPage(input: { report: ContextReport | undefined; error?: string; state?: ContextPageState; width: number; height: number; glyphs?: Glyphs }): Line[] {
  const { width, height, state } = input
  const report = input.report && toScale(input.report)
  if (height <= 0 || width <= 0) return []
  const inner = Math.max(1, width - 2)
  const ascii = input.glyphs !== undefined && glyphModeOf(input.glyphs) === "ascii"
  const tabbed = report !== undefined && state !== undefined
  const tab = state?.tab === 1 || state?.tab === 2 ? state.tab : 0
  const hints = tabbed ? HINTS.find((text) => textWidth(text) <= inner) ?? HINTS[1]! : "r refresh · esc back"
  let body: Line[]
  if (!report) body = [[{ text: input.error || "loading context…", fg: input.error ? "warning" : "muted" }]]
  else if (tab === 2) body = fileRows(report, inner)
  else if (tab === 1) body = largestRows(report, inner, ascii)
  else {
    const notes = (w: number) => {
      const found = contextSuggestions(report)
      return found.length ? [...section({ title: "Worth a look", width: w, body: found.map((text): Line => [label(text)]) }), []] : []
    }
    const largest = (w: number) => (report.largest.length ? [...section({ title: "Largest messages", width: w, body: largestList(report, w) }), []] : [])
    const side = resources(report, 40).length > 0
    if (width >= WIDE_WIDTH && side) {
      const [main, aside] = columns(inner, [3, 2], 4)
      body = beside([{ lines: [...overview(report, main!, ascii), [], ...largest(main!), ...notes(main!)], width: main! }, { lines: resources(report, aside!), width: aside! }], 4)
    } else {
      const w = Math.min(inner, WIDE_WIDTH)
      body = [...overview(report, w, ascii), [], ...notes(w), ...largest(w), ...resources(report, w)]
    }
    while (body.length && lineWidth(body.at(-1)!) === 0) body.pop()
  }
  const room = Math.max(0, height - deckChrome(hints, width, { tabs: tabbed }))
  return deck({
    page: "Context", hints, width, height, body,
    ...(report ? { subtitle: report.harness ? `${report.model} on ${report.harness}` : report.model } : {}),
    ...(tabbed ? { tabs: PAGE_TABS, activeTab: tab } : {}),
    scroll: Math.min(state?.scroll ?? 0, Math.max(0, body.length - room)),
  })
}
