import type { ModelChoice, SessionId } from "@mendcode/protocol"
import type { EnginePort } from "@mendcode/kernel"

/**
 * One engine port that sends each session to the engine of its model: the daemon's own engine, or Claude Code for a
 * session whose model is a Claude Code model. The choice is read at every turn, so switching models in /model
 * moves the next turn, and a per-turn model override (`session send --model`) routes that turn alone. Claude Code is
 * created on its first turn (P5). Shell commands always run on the primary.
 */
export function createEngineRouter(input: { primary: EnginePort; claude: () => Promise<EnginePort>; usesClaude(sessionId: SessionId, override?: ModelChoice): boolean }): EnginePort {
  const { primary } = input
  let claude: Promise<EnginePort> | undefined
  let loaded: EnginePort | undefined
  const claudeEngine = () => (claude ??= input.claude().then((engine) => loaded = engine).catch((error: unknown) => {
    claude = undefined
    throw error
  }))
  /** Sessions whose last turn ran on Claude Code through its own selection (an agent's model), not the session's model. */
  const selected = new Set<SessionId>()
  /** Of those, the ones whose compaction was just asked for: it belongs to Claude Code's conversation. */
  const packing = new Set<SessionId>()
  return {
    async runTurn(turn) {
      selected.delete(turn.sessionId)
      packing.delete(turn.sessionId)
      if (!input.usesClaude(turn.sessionId, turn.selection?.model)) return primary.runTurn(turn)
      if (!input.usesClaude(turn.sessionId)) selected.add(turn.sessionId)
      const engine = await claudeEngine().catch((error: unknown) => error as Error)
      if (engine instanceof Error) return { status: "error", code: "claude_unavailable", message: `[CLAUDE]: ${engine.message}` }
      return engine.runTurn(turn)
    },
    ...(primary.runShell ? { runShell: primary.runShell.bind(primary) } : {}),
    ...(primary.warm ? { warm: primary.warm.bind(primary) } : {}),
    liveContext: async (sessionId) => (input.usesClaude(sessionId) ? loaded : primary)?.liveContext?.(sessionId),
    // Each engine answers only for a turn it runs itself, whatever model the session was moved to since.
    sideAnswer: async (question) => (await loaded?.sideAnswer?.(question)) ?? primary.sideAnswer?.(question),
    needsCompaction: (sessionId) => {
      if (input.usesClaude(sessionId)) return loaded?.needsCompaction(sessionId) ?? false
      if (selected.delete(sessionId) && loaded?.needsCompaction(sessionId)) {
        packing.add(sessionId)
        return true
      }
      return primary.needsCompaction(sessionId)
    },
    ...(primary.contextReport
      ? {
          contextReport: async (sessionId: SessionId) => {
            if (input.usesClaude(sessionId)) throw new Error("[CLAUDE]: Claude Code manages this session's context; /context in Claude Code shows it")
            return primary.contextReport!(sessionId)
          },
        }
      : {}),
    compact: async (compaction) => {
      if (!packing.delete(compaction.sessionId) && !input.usesClaude(compaction.sessionId, compaction.selection?.model)) return primary.compact(compaction)
      const engine = await claudeEngine().catch((error: unknown) => error as Error)
      if (engine instanceof Error) return { status: "error", code: "claude_unavailable", message: `[CLAUDE]: ${engine.message}` }
      return engine.compact(compaction)
    },
    // A conversation Claude Code keeps is cut there; the native engine's history is MendCode's own (the undo already cut it).
    rewind: async (rewind) => {
      if (!claude && !input.usesClaude(rewind.sessionId)) return false
      const engine = await claudeEngine().catch(() => undefined)
      return (await engine?.rewind?.(rewind)) ?? false
    },
    // Only a Claude Code process is kept per session; the engine is not created just to be told to reload.
    refresh: async (sessionId) => (claude ? (await claude.catch(() => undefined))?.refresh?.(sessionId) : undefined),
    ...(primary.prepare ? { prepare: primary.prepare.bind(primary) } : {}),
    ...(primary.release ? { release: primary.release.bind(primary) } : {}),
    forget(id) { selected.delete(id); packing.delete(id); primary.forget?.(id); loaded?.forget?.(id) },
    ...(primary.debugAgent ? { debugAgent: primary.debugAgent.bind(primary) } : {}),
    ...(primary.catalogTools ? { catalogTools: primary.catalogTools.bind(primary) } : {}),
    ...(primary.hostTools ? { hostTools: primary.hostTools.bind(primary) } : {}),
    ...(primary.hostCall ? { hostCall: primary.hostCall.bind(primary) } : {}),
  }
}
