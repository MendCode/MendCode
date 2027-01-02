import type { MemoryEntry, MemoryLinkKind } from "@mendcode/protocol"

/** How the tabs of /memory say the same facts: where a memory came from, when it is used and what a link means. Pure. */

const ENGINE_CHAT: Record<string, string> = { native: "a MendCode chat", claude: "a Claude Code chat", codex: "a Codex chat", pi: "a pi chat" }

/** `you`, `Dream`, `a Claude Code chat`, `the agent Hermes`, `the package notes`, or `an agent` when nothing else was recorded. */
export function memoryOrigin(memory: MemoryEntry): string {
  const { originPackage, originEngine } = memory.details ?? {}
  if (originPackage) return `the package ${originPackage}`
  if (originEngine === "dream") return "Dream"
  if (originEngine?.startsWith("acp:")) return `the agent ${originEngine.slice("acp:".length)}`
  if (originEngine) return ENGINE_CHAT[originEngine] ?? originEngine
  return memory.source === "user" ? "you" : "an agent"
}

/** When a memory reaches the model (docs/memory.md § What the agent sees). */
export function memoryUse(memory: MemoryEntry): string {
  if (memory.status === "pending") return "not yet, it waits for you"
  if (memory.status === "archived") return "no longer"
  if (memory.pinned) return "in every prompt (pinned)"
  return memory.scope === "session" ? "in this session, when it fits" : "when it fits the prompt"
}

/** A link read from one end: `supports` from the memory that backs the other up, `supported by` from the other one. */
export function linkPhrase(kind: MemoryLinkKind, incoming: boolean): string {
  if (kind === "related") return "related to"
  if (kind === "conflicts") return "conflicts with"
  if (kind === "supports") return incoming ? "supported by" : "supports"
  return incoming ? "superseded by" : "supersedes"
}

/** The widest phrase, so a list of links lines up. */
export const LINK_PHRASE_WIDTH = "conflicts with".length
