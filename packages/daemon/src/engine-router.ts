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
  /** The last turn's engine and whether it requested compaction, independent of later model changes. */
  const selected = new Map<SessionId, { claude: boolean; packing: boolean }>()
  const compactionRoutes = new WeakMap<Parameters<EnginePort["compact"]>[0], boolean>()
  const usesClaude = (sessionId: SessionId) => selected.get(sessionId)?.claude ?? input.usesClaude(sessionId)
  return {
    async runTurn(turn) {
      const claude = input.usesClaude(turn.sessionId, turn.selection?.model)
      selected.set(turn.sessionId, { claude, packing: false })
      if (!claude) return primary.runTurn(turn)
      const engine = await claudeEngine().catch((error: unknown) => error as Error)
      if (engine instanceof Error) return { status: "error", code: "claude_unavailable", message: `[CLAUDE]: ${engine.message}` }
      return engine.runTurn(turn)
    },
    ...(primary.runShell ? { runShell: primary.runShell.bind(primary) } : {}),
    ...(primary.warm ? { warm: primary.warm.bind(primary) } : {}),
    liveContext: async (sessionId) => (usesClaude(sessionId) ? loaded : primary)?.liveContext?.(sessionId),
    // Each engine answers only for a turn it runs itself, whatever model the session was moved to since.
    sideAnswer: async (question) => (await loaded?.sideAnswer?.(question)) ?? primary.sideAnswer?.(question),
    needsCompaction: (sessionId) => {
      const state = selected.get(sessionId)
      const needed = usesClaude(sessionId) ? loaded?.needsCompaction(sessionId) ?? false : primary.needsCompaction(sessionId)
      if (state) state.packing = needed
      else if (needed) selected.set(sessionId, { claude: input.usesClaude(sessionId), packing: true })
      return needed
    },
    ...(primary.contextReport
      ? {
          contextReport: async (sessionId: SessionId) => {
            if (usesClaude(sessionId)) throw new Error("[CLAUDE]: Claude Code manages this session's context; /context in Claude Code shows it")
            return primary.contextReport!(sessionId)
          },
        }
      : {}),
    compact: async (compaction) => {
      const state = selected.get(compaction.sessionId)
      const useClaude = compactionRoutes.get(compaction) ?? (state?.packing ? state.claude : input.usesClaude(compaction.sessionId, compaction.selection?.model))
      compactionRoutes.set(compaction, useClaude)
      if (state) state.packing = false
      if (!useClaude) return primary.compact(compaction)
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
    forget(id) { selected.delete(id); primary.forget?.(id); loaded?.forget?.(id) },
    ...(primary.debugAgent ? { debugAgent: primary.debugAgent.bind(primary) } : {}),
    ...(primary.catalogTools ? { catalogTools: primary.catalogTools.bind(primary) } : {}),
    ...(primary.hostTools ? { hostTools: primary.hostTools.bind(primary) } : {}),
    ...(primary.hostCall ? { hostCall: primary.hostCall.bind(primary) } : {}),
  }
}
