import type { Span } from "../ui/theme"

/** The state of a session's summary written ahead (docs/compaction.md, "Compaction ahead"), as the context figure shows it. */
export type AheadMark = "writing" | "ready"

/** What follows the context figure: muted words, nothing while there is no summary ahead. */
export function aheadSpans(mark: AheadMark | undefined): Span[] {
  if (!mark) return []
  return [{ text: mark === "ready" ? " · summary ready" : " · summary…", fg: "muted" }]
}
