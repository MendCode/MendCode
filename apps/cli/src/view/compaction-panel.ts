import type { SessionEvent, TurnId } from "@mendcode/protocol"
import { IDLE_COMPACT_NOTE } from "@mendcode/protocol/wire"
import type { ColorName, Line } from "../ui/theme"
import type { TuiProfile } from "./tui-profile"
import { fit } from "./deck"
import { compact } from "./format"
import { wrapSpans } from "./markdown"
import { textWidth } from "./wrap"

const INDENT = "  "

export type Compaction = Pick<Extract<SessionEvent, { type: "compaction.updated" }>, "turnId" | "reason" | "idle" | "state" | "followUp" | "followUpQueueId"> & { summary: string; itemId?: string; method?: string; tailTurns?: number; tailTokens?: number; fallbackReason?: string; /** The summary request repeated the session's last request, which the provider reads from its prompt cache. */ cachedPrefix?: true; /** Written ahead, in the background, and installed with no wait. */ ahead?: true }

export function compactionFacts(meta: Record<string, string | number | boolean> | undefined) {
  return { ...(typeof meta?.compactionMethod === "string" ? { method: meta.compactionMethod } : {}), ...(typeof meta?.tailTurns === "number" ? { tailTurns: meta.tailTurns } : {}), ...(typeof meta?.tailTokens === "number" ? { tailTokens: meta.tailTokens } : {}), ...(typeof meta?.fallbackReason === "string" ? { fallbackReason: meta.fallbackReason } : {}), ...(meta?.cachedPrefix === true ? { cachedPrefix: true as const } : {}), ...(meta?.ahead === true ? { ahead: true as const } : {}) }
}

/** The muted line of a compaction that installed a summary written ahead while the session was idle. */
const AHEAD_IDLE_NOTE = "Summary written ahead, installed while idle"

export function compactionStyle(profile: TuiProfile) {
  if (profile.compactionStyle !== "auto") return profile.compactionStyle
  return profile.presentation === "raw" ? "quiet" : profile.presentation === "minimal" ? "minimal" : "cockpit"
}

export function compactionHeading(state: Compaction["state"]) {
  return state === "writing" ? "Packing context" : state === "packed" ? "Context packed" : state === "skipped" ? "Compaction skipped" : `Compaction ${state}`
}

export function compactionStages(data: Compaction): Line[] {
  const packed = data.state === "packed"
  return [
    [{ text: "● Capture transcript", fg: "primary" }],
    [{ text: `${packed ? "●" : data.state === "writing" ? "◐" : "○"} ${data.method === "native" ? "Native checkpoint" : data.method ? `Memory · ${data.method}` : "Write memory"}`, fg: packed ? "primary" : "text" }],
    ...(data.cachedPrefix ? [[{ text: data.ahead ? "  written ahead on the cached prefix" : "  repeats the cached prefix", fg: "muted" as const }]] : []),
    [{ text: `${packed && (data.tailTokens ?? 0) > 0 ? "●" : "○"} Preserve tail${data.tailTokens === undefined ? "" : data.tailTokens === 0 ? " · off" : ` · ${data.tailTurns ?? 0} turns`}`, fg: (data.tailTokens ?? 0) > 0 ? "text" : "muted" }],
    ...((data.tailTokens ?? 0) > 0 ? [[{ text: `  ~${data.tailTokens} tokens`, fg: "muted" as const }]] : []),
    ...(data.fallbackReason ? [[{ text: `Portable fallback · ${data.fallbackReason}`, fg: "warning" as const }]] : []),
    [{ text: `${data.followUpQueueId ? "●" : "○"} Continue${data.followUpQueueId ? " · queued" : data.followUp.trim() ? " · follow-up saved" : " · no follow-up"}`, fg: data.followUpQueueId ? "primary" : "muted" }],
  ]
}

const isWriting = (data: Compaction) => data.state === "writing"

/** The muted line under a compaction's heading: who started it. One that ran while idle says why it ran at all. */
export const compactionReason = (data: Pick<Compaction, "reason" | "idle" | "state" | "ahead">) => data.idle ? (data.state === "packed" ? (data.ahead ? AHEAD_IDLE_NOTE : IDLE_COMPACT_NOTE) : "idle") : data.reason

/** How large the context was before a compaction and after it: tokens, and the point the session packs at when known. */
export type CompactionShift = { before: number; after: number; limit?: number }

/** `64% → 9%` of the point the session packs at, or `128K → 18K` tokens when that point is unknown. */
export function compactionShiftText(shift: CompactionShift): string {
  if (shift.limit) return `${Math.round((shift.before / shift.limit) * 100)}% → ${Math.round((shift.after / shift.limit) * 100)}%`
  return `${compact(shift.before)} → ${compact(shift.after)}`
}

const COMPACTION_HINT = "/compaction"
/** The idle sentence where the divider has no room for the whole of it. */
const IDLE_SHORT_NOTE = "idle, before the cache expired"
/** Rule cells kept on each side of the label, so the row still reads as a divider when it is narrow. */
const RULE_MIN = 2

/**
 * `──── Context packed · auto · 64% → 9% · /compaction ────`: the label of the goal divider (`titledRule`), with the facts muted
 * after it. When the row is narrow the facts give way one by one: the reason takes its shorter wordings (longest first), then
 * the hint, the size and the reason go, and the title is cut last.
 */
export function compactionDivider(input: { title: string; tone: ColorName; facts: { reasons: readonly string[]; size?: string; hint?: string }; width: number }): Line {
  const { title, tone, facts, width } = input
  const room = Math.max(0, width - INDENT.length * 2 - 2 - RULE_MIN * 2)
  const shortest = facts.reasons.at(-1)
  const tries = [
    ...facts.reasons.map((reason) => [reason, facts.size, facts.hint]),
    [shortest, facts.size],
    [shortest],
    [],
  ].map((parts) => parts.filter((part): part is string => !!part).map((part) => ` · ${part}`).join(""))
  const tail = tries.find((text) => textWidth(title) + textWidth(text) <= room) ?? ""
  const label = textWidth(title) + textWidth(tail) <= room ? title : title.slice(0, Math.max(1, room - 1)) + "…"
  const free = Math.max(0, width - INDENT.length * 2 - 2 - textWidth(label) - textWidth(tail))
  const left = Math.floor(free / 2)
  return fit([{ text: INDENT }, { text: `${"─".repeat(left)} `, fg: "border" }, { text: label, fg: tone, bold: true }, ...(tail ? [{ text: tail, fg: "muted" as const }] : []), { text: ` ${"─".repeat(free - left)}`, fg: "border" }], width)
}

export function renderCompactionPanel(input: { data: Compaction; profile: TuiProfile; width: number; expanded: boolean; summaryRows: Line[]; shift?: CompactionShift }): Line[] {
  const { data, profile, width } = input
  const heading = compactionHeading(data.state)
  const style = compactionStyle(profile)
  const tone = data.state === "failed" ? "error" : data.state === "cancelled" || data.state === "interrupted" ? "warning" : "primary"
  // While the memory is being written the panel above the prompt (`compactionPanel`) shows the progress; the transcript only marks the place.
  if (style === "quiet" || isWriting(data)) {
    const side = Math.max(0, Math.floor((width - textWidth(heading) - 2) / 2))
    const rule = fit([{ text: "─".repeat(side), fg: "border" }, { text: ` ${heading} `, fg: tone }, { text: "─".repeat(Math.max(0, width - side - textWidth(heading) - 2)), fg: "border" }], width)
    // The quiet style has no body: a compaction nobody asked for still says, in one muted line, why it ran.
    return data.idle && data.state === "packed" ? [rule, fit([{ text: compactionReason(data), fg: "muted" }], width)] : [rule]
  }
  // A settled compaction is one divider; a click on it (or the details key) opens the compacted memory under it.
  const rule = compactionDivider({ title: heading, tone, width, facts: { reasons: data.idle && data.state === "packed" ? [compactionReason(data), IDLE_SHORT_NOTE, "idle"] : [compactionReason(data)], ...(input.shift ? { size: compactionShiftText(input.shift) } : {}), hint: COMPACTION_HINT } })
  if (!input.expanded) return [rule]
  const followUp: Line[] = profile.compactionScratchpad && data.followUp.trim() ? [[], [{ text: INDENT }, { text: "Follow-up", fg: "primary" }], ...data.followUp.split("\n").flatMap((line) => wrapSpans([{ text: line, fg: "text" as const }], width, [{ text: INDENT }])).slice(0, 3)] : []
  return [rule, ...input.summaryRows.map((row): Line => [{ text: INDENT }, ...row]), ...followUp]
}

export const legacyCompaction = (turnId: TurnId, summary: string, status?: string): Compaction => ({ turnId, reason: "manual", state: status === "running" ? "writing" : status === "ok" ? "packed" : "failed", followUp: "", summary })
