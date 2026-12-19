import type { ReasoningEffort } from "@mendcode/protocol"

/**
 * Claude Code takes low…max; MendCode's `minimal` maps to its lowest level. A module of its own: the daemon's Claude advisor loads at
 * start-up and needs only this, not the engine's stream mapper.
 */
export function claudeEffort(effort: ReasoningEffort | undefined): string | undefined {
  if (!effort) return undefined
  return effort === "minimal" ? "low" : effort
}
