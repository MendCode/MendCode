import type { MemoryEntry, MemoryKind } from "@mendcode/protocol"
import type { ColorName, Line, Span } from "../ui/theme"
import { clip, spread } from "./deck"
import { memoryOrigin } from "./memory-words"
import { relativeTime, shortenMiddle, timeAgo, truncateEnd } from "./session-list"
import { wrap } from "./wrap"

/**
 * A pending proposal on the Pending tab: one line in the list, and opened as the question it asks (remember this,
 * change this, stop using this) with what would change, why, the words it rests on and who proposed it. Pure.
 */

const KIND: Record<MemoryKind, { badge: string; fg: ColorName; question: string }> = {
  new: { badge: "new", fg: "success", question: "Remember this?" },
  update: { badge: "update", fg: "warning", question: "Change this memory?" },
  archive: { badge: "archive", fg: "error", question: "Stop using this memory?" },
}
const BADGE_WIDTH = "archive".length + 1
const GONE = "(the memory no longer exists)"
const SCOPE: Record<MemoryEntry["scope"], string> = { project: "this project", user: "every project of your area", session: "this session" }
/** Rows each part of a proposal may take where it opens inside the list. */
const INLINE = { text: 5, side: 3, why: 2, evidence: 2 }

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
const kindOf = (memory: MemoryEntry): MemoryKind => memory.kind ?? "new"

function lines(text: string, width: number, max: number | undefined): string[] {
  const wrapped = wrap(oneLine(text), Math.max(1, width))
  if (max === undefined || wrapped.length <= max) return wrapped
  return [...wrapped.slice(0, max - 1), truncateEnd(`${wrapped[max - 1]}…`, Math.max(1, width))]
}

/** The command a memory carries, if any: its kind as a heading, then each of its fields. */
export function actionRows(memory: MemoryEntry, width: number): Line[] {
  const action = memory.details?.action
  if (!action) return []
  const fields = Object.entries(action).filter(([label, value]) => value !== undefined && label !== "text" && label !== "kind")
  return [[], [{ text: `Action · ${action.kind}`, fg: "primary" }], ...fields.flatMap(([label, value]) => lines(`${label}: ${Array.isArray(value) ? value.join(", ") : value}`, width, undefined).map((line): Line => [{ text: line, fg: "muted" }]))]
}

/** A proposal that is not open: what it is, its text, its scope and age. */
export function proposalRow(input: { memory: MemoryEntry; selected: boolean; marker: string; width: number; now: number }): Line {
  const { memory, selected, marker, width, now } = input
  const { badge, fg } = KIND[kindOf(memory)]
  const right: Line = [{ text: ` ${memory.scope} · ${relativeTime(now, memory.updatedAt)}`, fg: "muted" }]
  const head: Line = [{ text: selected ? `${marker} ` : "  ", fg: "warning", bold: true }, { text: badge.padEnd(BADGE_WIDTH), fg, bold: true }]
  const room = Math.max(1, width - 3 - BADGE_WIDTH - right[0]!.text.length)
  return clip(spread([...head, { text: truncateEnd(oneLine(memory.text), room), ...(selected ? { fg: "primary", bold: true } : { fg: "body" }) }], right, width), width)
}

/** The open proposal. `marker` draws it inside the list, with every part capped; without it (the panel beside the list) nothing is cut. */
export function proposalCard(input: { memory: MemoryEntry; previous: MemoryEntry | undefined; directory: string | undefined; width: number; now: number; marker?: string }): Line[] {
  const { memory, previous, directory, width, now, marker } = input
  const inline = marker !== undefined
  const indent: Span[] = inline ? [{ text: "  " }] : []
  const body = Math.max(1, width - (inline ? 2 : 0))
  const kind = kindOf(memory)
  const { badge, fg, question } = KIND[kind]
  const rows: Line[] = []
  const push = (line: Line) => rows.push(clip([...indent, ...line], width))
  const gap = () => { if (!inline) rows.push([]) }

  rows.push(clip(spread([...(inline ? [{ text: `${marker} `, fg: "warning" as const, bold: true }] : []), { text: badge, fg, bold: true }, { text: " · ", fg: "muted" }, { text: question, fg: "primary", bold: true }], inline ? [{ text: relativeTime(now, memory.updatedAt), fg: "warning" }] : [], width), width))
  gap()

  const side = (mark: string, text: string, tone: ColorName, bold: boolean, max: number) =>
    lines(text, body - 2, inline ? max : undefined).forEach((line, index) => push([{ text: index === 0 ? `${mark} ` : "  ", fg: tone, bold: true }, { text: line, fg: tone, ...(bold ? { bold } : {}) }]))
  if (kind === "new") for (const line of lines(memory.text, body, inline ? INLINE.text : undefined)) push([{ text: line, fg: "text" }])
  else {
    side("-", previous?.text ?? (kind === "archive" ? memory.text : GONE), previous || kind === "archive" ? "error" : "muted", false, INLINE.side)
    if (kind === "update") side("+", memory.text, "success", true, INLINE.side)
  }

  const part = (label: string, text: string, max: number) => {
    gap()
    lines(`${label} ${text}`, body, inline ? max : undefined).forEach((line, index) => push(index === 0 ? [{ text: label, fg: "text" }, { text: line.slice(label.length), fg: "muted" }] : [{ text: line, fg: "muted" }]))
  }
  if (memory.reason) part("why", memory.reason, INLINE.why)
  if (memory.details?.evidence) part("evidence", `“${memory.details.evidence}”`, INLINE.evidence)

  if (!inline) rows.push(...actionRows(memory, width))

  gap()
  const elsewhere = memory.scope === "project" && memory.directory !== undefined && memory.directory !== directory
  push([
    { text: memory.scope, fg: memory.scope === "project" ? "heading" : memory.scope === "session" ? "accent" : "link" },
    { text: ` · for ${elsewhere ? shortenMiddle(memory.directory!, Math.max(8, Math.floor(width / 3))) : SCOPE[memory.scope]}${memory.category ? ` · ${memory.category}` : ""}`, fg: "muted" },
  ])
  push([{ text: `from ${memoryOrigin(memory)} · ${timeAgo(now, memory.createdAt)}`, fg: "muted" }])
  if (inline) rows.push([])
  return rows
}
