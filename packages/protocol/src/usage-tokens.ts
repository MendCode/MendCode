/** The four token counts every usage record carries. */
export type UsageTokenCounts = { input: number; output: number; cacheRead: number; cacheWrite: number }

/**
 * The one meaning of "tokens" in every usage total (the footer's today, the usage page, `mendcode usage`, insights): input + output
 * + cache read + cache write. `input` is the uncached part in every engine, so nothing is counted twice; reasoning is part of
 * `output` and is never added again. Zod-free: thin clients import it from the wire entry.
 */
export function usageTokens(counts: UsageTokenCounts): number {
  return counts.input + counts.output + counts.cacheRead + counts.cacheWrite
}
