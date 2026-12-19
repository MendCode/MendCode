import type { SessionId } from "@mendcode/protocol"

/** Scripted-run limits of one session (`session.run.configure`); every field only narrows what the session may do. */
export type RunLimits = {
  maxSteps?: number
  tools?: readonly string[]
  excludeTools?: readonly string[]
  offline?: boolean
  /** `--no-context-files`: AGENTS.md, CLAUDE.md and the other instruction files stay out of this session's system prompt. */
  noContextFiles?: boolean
  /** No `<mendcode_memory>` block: a PR review child gets only the memory its reviewer's scope allows, given in its prompt. */
  noMemory?: boolean
  /**
   * The session works in a checkout of someone else's code (a PR head): an external harness loads none of that checkout's own
   * settings (Claude Code's `.claude/settings*.json` hooks and permission rules), so a pull request cannot run commands through them.
   */
  untrustedCheckout?: boolean
  /** A bare sub-agent: an external harness runs none of the user's hooks either (Claude Code's `disableAllHooks`), so none adds context. */
  noHooks?: boolean
  /** A bare sub-agent: its agent profile's prompt (a user or project `general` carries conventions) stays out of the system prompt. */
  noAgentPrompt?: boolean
  /**
   * The language an external harness answers in, over the user's own setting for it (Claude Code's `language`): a PR review child
   * writes in the repository's `template.language`, never in the language of whoever runs the daemon.
   */
  responseLanguage?: string
  /** Extra workspace directories for this session (`--add-dir`); the only field that widens access. */
  addDirs?: readonly string[]
  systemPrompt?: string
  appendSystemPrompt?: string
  /** An extension's `setActiveTools`: only these names (or patterns) stay offered, on top of every other limit. */
  activeTools?: readonly string[]
  /**
   * A client asked for these tool limits (`mendcode run --tools/--exclude-tools/--offline`), not the daemon for its own sessions (a PR
   * review child, a bare sub-agent): such a run fails on an engine that would ignore them (run-limit-guard.ts).
   */
  requestedTools?: boolean
}

type Patch = { [K in keyof RunLimits]?: RunLimits[K] | null | undefined }

/** In-memory store shared by the command handler and the engine: nothing here survives the daemon or the session. */
export function createRunLimitsStore() {
  const limits = new Map<SessionId, RunLimits>()
  return {
    get: (sessionId: SessionId): RunLimits | undefined => limits.get(sessionId),
    configure(sessionId: SessionId, patch: Patch): RunLimits {
      const next: Record<string, unknown> = { ...limits.get(sessionId) }
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue
        if (value === null) delete next[key]
        else next[key] = value
      }
      if (Object.keys(next).length) limits.set(sessionId, next as RunLimits)
      else limits.delete(sessionId)
      return next as RunLimits
    },
    delete: (sessionId: SessionId) => void limits.delete(sessionId),
  }
}

export type RunLimitsStore = ReturnType<typeof createRunLimitsStore>

/** The project prompt with the run's replacement or addition applied; unchanged without limits. */
export function systemWithLimits(system: string, limits: RunLimits | undefined) {
  if (!limits) return system
  const base = limits.systemPrompt ?? system
  return limits.appendSystemPrompt ? `${base}\n\n${limits.appendSystemPrompt}` : base
}

type AppendBase = (root: string) => string | undefined

/**
 * The `<mendcode_memory>` block for the engines that run whole sessions in their own process (Claude Code, Codex, pi, ACP agents):
 * appended once to the system text they start with, with no prompt, so the choice and its order stay put and their cached prefix
 * holds. A session whose run limits say no memory (a PR review child) gets the base text alone. Kept here, a module the daemon
 * already loads at start, so it adds no module of its own.
 */
export function createMemoryAppender({ block, noMemory, place }: { block(input: { directory: string; prompt: string; sessionId: SessionId }): string; noMemory(sessionId: SessionId): boolean; /** One line saying where a chat a device prompted runs (chat-place.ts); empty for any other. */ place?(sessionId: SessionId): string }) {
  const forSession = (base: AppendBase, sessionId: SessionId) => (root: string) =>
    [base(root), place?.(sessionId) ?? "", noMemory(sessionId) ? "" : block({ directory: root, prompt: "", sessionId })].filter(Boolean).join("\n\n") || undefined
  return {
    /** An engine built per session (Codex): the text for that session. */
    forSession,
    /** An engine shared by sessions that asks with the session id (Claude Code, pi, ACP agents). */
    perSession: (base: AppendBase) => (root: string, sessionId: SessionId) => forSession(base, sessionId)(root),
  }
}

/** Why memory review skips a session with run limits: a PR review child (no memory) or another scripted or headless run; else undefined. */
export function reviewIneligible(limits: Pick<RunLimitsStore, "get">, sessionId: SessionId): string | undefined {
  const own = limits.get(sessionId)
  if (!own) return undefined
  return own.noMemory ? "PR review or no-memory run" : "scripted run"
}
