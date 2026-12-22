import type { LiveContext } from "@mendcode/kernel"
import type { ContextSection } from "@mendcode/protocol"

/** Claude Code's category ids to the ones `/context` knows. An id it adds later is shown under its own name. */
const CATEGORIES: Record<string, string> = {
  system_prompt: "system", system_tools: "tools", mcp_tools: "mcp", mcp_instructions: "mcp",
  custom_agents: "agents", memory_files: "memory", skills: "skills", messages: "messages",
}
const LISTED = 200

type Raw = Record<string, unknown>
const rows = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter((entry): entry is Raw => typeof entry === "object" && entry !== null) : [])
const tokensOf = (value: unknown) => (typeof value === "number" && value > 0 ? Math.round(value) : 0)
const textOf = (value: unknown) => (typeof value === "string" ? value : "")
const section = (id: string, label: string, tokens: number, count?: number): ContextSection => ({ id, label, chars: tokens * 4, tokens, ...(count === undefined ? {} : { count }) })
const listed = (sections: ContextSection[]) => sections.filter((entry) => entry.label && entry.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, LISTED)

/**
 * Claude Code's answer to `get_context_usage`. Only what is in the context counts: tools it loads on demand (`deferred`), the free
 * space and the compaction buffer are not. Undefined for an answer without categories.
 */
export function liveContextOf(reply: unknown): LiveContext | undefined {
  const raw = (reply ?? {}) as Raw
  const totals = new Map<string, ContextSection>()
  for (const entry of rows(raw.categories)) {
    const tokens = tokensOf(entry.tokens)
    if (entry.kind !== "used" || !tokens) continue
    const own = textOf(entry.id)
    const id = CATEGORIES[own] ?? (own || "other")
    const before = totals.get(id)
    totals.set(id, section(id, CATEGORIES[own] ? id : textOf(entry.name) || id, tokens + (before?.tokens ?? 0)))
  }
  if (!totals.size) return undefined

  const servers = new Map<string, { tokens: number; tools: number }>()
  const server = (value: unknown, tokens: number, tools: number) => {
    // Claude Code names a server as configured in one list and as a tool-name part in the other.
    const name = textOf(value).replace(/[^A-Za-z0-9_-]/g, "_")
    const before = servers.get(name) ?? { tokens: 0, tools: 0 }
    servers.set(name, { tokens: before.tokens + tokens, tools: before.tools + tools })
  }
  for (const tool of rows(raw.mcpTools)) if (tool.isLoaded === true) server(tool.serverName, tokensOf(tool.tokens), 1)
  for (const entry of rows(raw.mcpInstructions)) server(entry.serverName, tokensOf(entry.tokens), 0)

  const mcpTools = listed([...servers].map(([name, entry]) => section(`mcp:${name}`, name, entry.tokens, entry.tools)))
  const agents = listed(rows(raw.agents).map((entry) => section(`agent:${textOf(entry.agentType)}`, textOf(entry.agentType), tokensOf(entry.tokens))))
  const skills = listed(rows((raw.skills as Raw | undefined)?.skillFrontmatter).map((entry) => section(`skill:${textOf(entry.name)}`, textOf(entry.name), tokensOf(entry.tokens))))
  const memoryFiles = listed(rows(raw.memoryFiles).map((entry) => section(`file:${textOf(entry.path)}`, textOf(entry.path), tokensOf(entry.tokens))))
  const counts: Record<string, number> = { mcp: servers.size, agents: agents.length, skills: skills.length, memory: memoryFiles.length }
  const categories = [...totals.values()].map((entry) => (counts[entry.id] ? { ...entry, count: counts[entry.id]! } : entry))
  const compactAt = raw.isAutoCompactEnabled === true ? tokensOf(raw.autoCompactThreshold) : 0
  return {
    usedTokens: categories.reduce((sum, entry) => sum + entry.tokens, 0),
    measured: typeof raw.apiUsage === "object" && raw.apiUsage !== null,
    ...(compactAt ? { compactAtTokens: compactAt } : {}),
    categories, mcpTools, agents, skills, memoryFiles,
  }
}
