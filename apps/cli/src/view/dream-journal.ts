import type { DreamReport, DreamRun } from "@mendcode/protocol"
import type { ColorName, Line } from "../ui/theme"
import { clip, spread } from "./deck"
import { tokenCount } from "./dream-report"
import { relativeTime, truncateEnd } from "./session-list"
import { wrap } from "./wrap"

/**
 * Dream as a journal: the runs grouped by day and, for the selected one, what it read and what became of each thing
 * it noticed (saved, to review, not kept). The whole safety report stays in `dream-report.ts`, one key away. Pure.
 */

const NOTE_LINES = 6
const MIN_LIST_ROWS = 3
const HOUR = 3_600_000
const DAY = 24 * HOUR
const STATUS_TONE: Record<DreamRun["status"], ColorName> = { running: "primary", done: "success", skipped: "muted", failed: "error" }
const KIND: Record<DreamReport["proposed"][number]["kind"], { mark: string; fg: ColorName }> = { new: { mark: "+", fg: "success" }, update: { mark: "~", fg: "warning" }, archive: { mark: "-", fg: "error" } }
const OUTCOMES = [
  { outcome: "pending", title: "To review", fg: "warning" },
  { outcome: "saved", title: "Saved", fg: "success" },
  { outcome: "dropped", title: "Not kept", fg: "muted" },
] as const

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0)

export function runLabel(run: DreamRun): string {
  if (run.status === "running") return "running…"
  if (run.status === "done") return run.proposed ? plural(run.proposed, "proposal") : "nothing new"
  return run.status
}

/** ` · 12s`, or nothing while the run has not ended. */
export const runSpan = (run: DreamRun) => (run.endedAt ? ` · ${Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))}s` : "")

/** `Today`, `Yesterday`, or the date. */
export function dayLabel(now: number, time: number): string {
  const days = Math.round((midnight(now) - midnight(time)) / DAY)
  if (days <= 0) return "Today"
  if (days === 1) return "Yesterday"
  const [weekday, month, day] = new Date(time).toDateString().split(" ")
  return `${weekday}, ${month} ${Number(day)}`
}

/** `in 5h` or `in 20m`: how long until the daily time (local, as the daemon reads it); undefined when it is not HH:MM. */
export function nextRun(now: number, dreamAt: string): string | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(dreamAt)
  if (!match) return undefined
  const at = new Date(now)
  at.setHours(Number(match[1]), Number(match[2]), 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  const left = at.getTime() - now
  return left < HOUR ? `in ${Math.max(1, Math.round(left / 60_000))}m` : `in ${Math.round(left / HOUR)}h`
}

/** The run in one sentence: what it read and what came of it. */
function story(report: DreamReport): string {
  const count = (outcome: string) => report.proposed.filter((item) => item.outcome === outcome).length
  const results = [count("saved") ? `saved ${count("saved")}` : "", count("pending") ? `left ${count("pending")} for you to review` : ""].filter(Boolean)
  const result = results.length > 1 ? results.join(" and ") : `and ${results[0] ?? "found nothing to keep"}`
  return `It read ${plural(report.read.sessions.length, "chat")} and ${plural(report.read.memories, "memory", "memories")}, ${result}.`
}

/** What the selected run did. Short enough to sit under the list; the caller cuts it to its room. */
export function journalEntry(run: DreamRun, width: number, now = Date.now()): Line[] {
  const rows: Line[] = []
  const paragraph = (text: string, fg: ColorName, max = NOTE_LINES) => {
    for (const line of wrap(oneLine(text), Math.max(1, width)).slice(0, max)) rows.push([{ text: line, fg }])
  }
  const { report } = run
  if (run.status === "running" && run.progress) {
    const { phase, since, attempt, retryAt } = run.progress
    const label = {
      queued: "Queued for background work", reading: "Reading recent chats and saved memories",
      foreground: "Paused while foreground work takes priority", budget: "Checking the model budget",
      model: `Waiting for the model · attempt ${attempt ?? 1}`, retry: `Waiting to retry · attempt ${attempt}`,
      review: "Checking proposed changes", consolidate: "Consolidating related memories", finish: "Saving the report",
    }[phase]
    paragraph(label, phase === "retry" ? "warning" : "text")
    paragraph(`Last stage change: ${relativeTime(now, since)}${retryAt ? ` · retry at ${new Date(retryAt).toTimeString().slice(0, 8)}` : ""}`, "muted")
    return rows
  }
  if (report) paragraph(story(report), "text")
  if (run.error) paragraph(run.error, "error")
  else if (run.notes) paragraph(run.notes, "muted")
  if (run.trigger === "recovered") paragraph("It ran late: its daily time passed while MendCode was not running or the computer slept.", "warning")
  if (!report) {
    paragraph(run.status === "running" ? "Its report appears when the run ends." : "There is no safety report for this run.", "muted")
    return rows
  }

  for (const { outcome, title, fg } of OUTCOMES) {
    const items = report.proposed.filter((item) => item.outcome === outcome)
    if (items.length === 0) continue
    rows.push([], [{ text: title, fg, bold: true }, { text: ` ${items.length}`, fg: "muted" }])
    for (const item of items) {
      const kind = KIND[item.kind]
      const where = ` ${item.category || "other"}${item.scope ? `/${item.scope}` : ""}`
      const room = Math.max(1, width - 5 - where.length)
      rows.push(clip(spread([{ text: `  ${kind.mark} `, fg: kind.fg, bold: true }, { text: truncateEnd(oneLine(item.text), room), fg: outcome === "dropped" ? "muted" : "body" }], [{ text: where, fg: "muted" }], width), width))
    }
  }

  const secrets = report.redactions.evidence + report.redactions.proposals
  const facts: Line[] = [
    ...(report.refused.length ? [[{ text: `${plural(report.refused.length, "idea")} refused`, fg: "muted" as const }]] : []),
    ...(secrets ? [[{ text: `${plural(secrets, "secret")} hidden`, fg: "warning" as const }]] : []),
    [{ text: `${tokenCount(report.budget.used)} of ${tokenCount(report.budget.limit)} tokens`, fg: report.budget.stopped ? "error" : "muted" }],
    ...(report.budget.stopped ? [[{ text: "stopped by the budget", fg: "error" as const }]] : []),
    [{ text: "v full safety report", fg: "muted" }],
  ]
  rows.push([], clip(facts.flatMap((fact, index): Line => (index ? [{ text: " · ", fg: "muted" }, ...fact] : fact)), width))
  for (const failure of report.failures) rows.push([{ text: truncateEnd(`failed: ${oneLine(failure)}`, width), fg: "error" }])
  return rows
}

/** Every row of the list, days included, and where the selected run stands in it. */
function runRows(input: { runs: DreamRun[]; selected: number; width: number; now: number }): { rows: Line[]; at: number } {
  const rows: Line[] = []
  let day = ""
  let at = 0
  input.runs.forEach((run, index) => {
    const label = dayLabel(input.now, run.startedAt)
    if (label !== day) rows.push([{ text: label, fg: "muted", bold: true }])
    day = label
    const chosen = index === input.selected
    if (chosen) at = rows.length
    const left: Line = [
      { text: chosen ? "› " : "  ", fg: "primary", bold: true },
      { text: "● ", fg: STATUS_TONE[run.status] },
      { text: runLabel(run), fg: chosen ? "text" : "muted", bold: chosen },
      ...(run.trigger === "recovered" ? [{ text: " · recovered", fg: "warning" as const }] : []),
    ]
    rows.push(spread(left, [{ text: `${relativeTime(input.now, run.startedAt)}${runSpan(run)}`, fg: "muted" }], input.width))
  })
  return { rows, at }
}

/** The journal in `height` rows: the runs by day, then the selected one. The list keeps at least three rows while the entry can be cut. */
export function renderJournal(input: { runs: DreamRun[]; selected: number; width: number; height: number; now: number }): Line[] {
  const { height, width } = input
  const entry = journalEntry(input.runs[input.selected]!, width, input.now)
  const { rows: list, at } = runRows(input)
  const listRoom = Math.min(list.length, Math.max(1, height), Math.max(MIN_LIST_ROWS, height - entry.length - 1))
  const start = Math.max(0, Math.min(at - listRoom + 1, list.length - listRoom))
  const rows = list.slice(start, start + listRoom)
  const entryRoom = Math.max(0, height - rows.length - 1)
  rows.push([])
  if (entry.length > entryRoom && entryRoom > 0) rows.push(...entry.slice(0, entryRoom - 1), [{ text: "… v shows the full report", fg: "muted" }])
  else rows.push(...entry)
  return rows.slice(0, height)
}
