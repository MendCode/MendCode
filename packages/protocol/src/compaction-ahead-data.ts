/**
 * Compaction ahead (docs/compaction.md, "Compaction ahead"): the summary is written in the background from a point before the
 * compaction point, while the session goes on working, and swapped in at the point with no wait.
 * Data and pure functions only, no imports, so the engine, the daemon, the thin terminal client and tests share one declaration.
 */

/** `compaction.mode`: `ahead` writes the summary in the background (default); `classic` writes it at the point, as before; `off` never compacts on its own. */
export const COMPACTION_MODES = ["ahead", "classic", "off"] as const
export type CompactionMode = (typeof COMPACTION_MODES)[number]

/**
 * Where the background summary starts, in percent of the compaction point (`compaction.ahead_start`). At 90 % of a 475,000-token
 * point it starts 47,500 tokens early: in measured sessions (5,290 native calls above 150k tokens) the context grew less than that
 * in 180 s, a slow summary's time, 97 times in 100; at 95 % (23,750 tokens) 88 times in 100.
 */
export const DEFAULT_AHEAD_START_PERCENT = 90
/** Where the ready summary replaces the history, in percent of the compaction point (`compaction.ahead_swap`): at the point itself. */
export const DEFAULT_AHEAD_SWAP_PERCENT = 100
/** Turns that may end after the summary started before it is dropped as too old (`compaction.ahead_max_turns`). */
export const DEFAULT_AHEAD_MAX_TURNS = 20
/** Background summaries one compaction generation may start: a dropped one may be written again, not without end. */
export const AHEAD_STARTS_PER_GENERATION = 3
/**
 * Where Claude Code's background summary starts when `compaction.ahead_start` is not set. Its compactions run inside long turns
 * that grow fast: over 777 automatic compactions of MendCode-driven Claude Code sessions (a summary takes 64 s at the median),
 * a summary started at 80 % of the point was ready in time 91 times in 100; at 90 %, 76 times in 100.
 */
export const DEFAULT_CLAUDE_AHEAD_START_PERCENT = 80
/** How far before its window Claude Code compacts: the summary's room it keeps (a 272,000 window compacts near 239,000). */
export const CLAUDE_COMPACT_RESERVE = 33_000

/** Use half the spare room, counting at most a quarter of the point as spare. */
export function stepCeiling(point: number, hard: number | undefined, reserved = 20_000, summary = 4096) {
  if (!hard || point <= 0) return undefined
  const effectiveHard = Math.min(hard, point * 1.25)
  const margin = reserved + 15_000 + Math.max(0, summary - 4096)
  const ceiling = Math.min(Math.floor((point + effectiveHard) / 2), hard - margin)
  return ceiling > point ? ceiling : undefined
}
export const AHEAD_START_RANGE = { min: 50, max: 99 } as const
export const AHEAD_SWAP_RANGE = { min: 51, max: 100 } as const
export const AHEAD_MAX_TURNS_RANGE = { min: 1, max: 200 } as const

/** Why a background summary was dropped; the compaction at the point then writes its own, as in `classic`. */
export const AHEAD_DISCARD_REASONS = ["prefix_changed", "model_changed", "prompt_changed", "too_many_turns", "compacted", "failed", "too_large", "mode_changed", "forgotten"] as const
export type AheadDiscardReason = (typeof AHEAD_DISCARD_REASONS)[number]

type ModeSettings = { auto?: boolean | undefined; mode?: CompactionMode | undefined; strategy?: string | undefined } | undefined

/** The mode in force: `auto: false` is the older spelling of `off`. */
export function compactionMode(config: ModeSettings): CompactionMode {
  if (config?.auto === false) return "off"
  return config?.mode ?? "ahead"
}
/** Whether the engine compacts on its own (`classic` or `ahead`). */
export const autoCompactionOn = (config: ModeSettings) => compactionMode(config) !== "off"

export type AheadConfig = { mode?: CompactionMode | undefined; auto?: boolean | undefined; strategy?: string | undefined; ahead_start?: number | undefined; ahead_swap?: number | undefined; ahead_idle?: boolean | undefined; ahead_max_turns?: number | undefined }
export type AheadPolicy = {
  /** Context, in tokens, from which the background summary starts. */
  startAt: number
  /** Context, in tokens, from which a ready summary replaces the history. */
  swapAt: number
  /** A ready summary is applied as soon as the session is idle. */
  applyIdle: boolean
  maxTurns: number
}

const clamp = (value: number, range: { min: number; max: number }) => Math.max(range.min, Math.min(range.max, Math.round(value)))

/**
 * The background summary's points for a session whose compaction point is `compactAt`; undefined when the mode is not `ahead`, or
 * when the strategy asks for the provider's own checkpoint (`native`, `auto`), which is not a summary that can be written early.
 */
export function aheadPolicy(config: AheadConfig | undefined, compactAt: number): AheadPolicy | undefined {
  if (compactionMode(config) !== "ahead") return undefined
  if (config?.strategy === "native" || config?.strategy === "auto") return undefined
  const swapPercent = clamp(config?.ahead_swap ?? DEFAULT_AHEAD_SWAP_PERCENT, AHEAD_SWAP_RANGE)
  const startPercent = Math.min(clamp(config?.ahead_start ?? DEFAULT_AHEAD_START_PERCENT, AHEAD_START_RANGE), swapPercent - 1)
  const swapAt = Math.max(2, Math.floor(compactAt * swapPercent / 100))
  return {
    startAt: Math.max(1, Math.min(swapAt - 1, Math.floor(compactAt * startPercent / 100))),
    swapAt,
    applyIdle: config?.ahead_idle !== false,
    maxTurns: clamp(config?.ahead_max_turns ?? DEFAULT_AHEAD_MAX_TURNS, AHEAD_MAX_TURNS_RANGE),
  }
}

export type ClaudeAheadPolicy = {
  /** Context, in tokens, from which the background summary starts. */
  startAt: number
  /** Where Claude Code compacts, in tokens: its window less the summary's room. */
  point: number
  maxTurns: number
}

/**
 * The background summary's points for a Claude Code process started with the compaction window `window`
 * (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`); undefined when the mode is not `ahead` or the window is not known.
 * `ahead_swap` and `ahead_idle` do not apply: Claude Code decides when it compacts.
 */
export function claudeAheadPolicy(config: AheadConfig | undefined, window: number | undefined): ClaudeAheadPolicy | undefined {
  if (compactionMode(config) !== "ahead" || !window || !Number.isFinite(window)) return undefined
  const point = window - CLAUDE_COMPACT_RESERVE
  if (point < 2) return undefined
  const startPercent = clamp(config?.ahead_start ?? DEFAULT_CLAUDE_AHEAD_START_PERCENT, AHEAD_START_RANGE)
  return {
    startAt: Math.max(1, Math.floor(point * startPercent / 100)),
    point,
    maxTurns: clamp(config?.ahead_max_turns ?? DEFAULT_AHEAD_MAX_TURNS, AHEAD_MAX_TURNS_RANGE),
  }
}
