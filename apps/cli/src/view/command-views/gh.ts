import type { ColorName, Line, Span } from "../../ui/theme"
import { counted, joined, muted, runsOnly, span, type CommandReader, type CommandView } from "./types"

/**
 * GitHub's `gh`: pull requests, issues, releases, runs and checks as rows (number, title, state), instead of the tab-separated columns it
 * prints for a program. A call that asks for JSON, or for a log, is left as printed.
 */
const CALL = /(?:^|&&|;|\n)\s*(?:[A-Z_]+=\S*\s+)*gh\s+(pr|issue|run|release)\s+(list|view|checks|create|merge|close|reopen|ready)\b/g
const RAW = /\s(?:--json|--jq|-q|--template|-t|--log|--log-failed|--web)\b/

const GOOD = new Set(["success", "pass", "completed", "open", "merged"])
const BAD = new Set(["failure", "fail", "cancelled", "timed_out", "startup_failure", "action_required"])
const WAITING = new Set(["pending", "in_progress", "queued", "waiting", "requested"])
const toneOf = (state: string): ColorName => {
  const word = state.toLowerCase()
  return GOOD.has(word) ? "success" : BAD.has(word) ? "error" : WAITING.has(word) ? "warning" : "muted"
}
const day = (date: string | undefined) => (date && /^\d{4}-\d\d-\d\dT/.test(date) ? `  ${date.slice(0, 10)}` : "")
const state = (word: string): Span => span(word.toLowerCase().replaceAll("_", " "), toneOf(word))

type Rows = { rows: Line[]; counts: Map<string, number> }
const count = (into: Rows, word: string) => into.counts.set(word, (into.counts.get(word) ?? 0) + 1)

/** One row of each list, by its columns. False when the line has not the columns of that list. */
const COLUMNS: Record<string, (into: Rows, cells: readonly string[]) => boolean> = {
  "pr list": (into, [number, title, branch, word, date]) => {
    if (!number || !/^\d+$/.test(number) || !title || !word) return false
    count(into, word)
    into.rows.push([span(`#${number} `, "primary"), span(title), muted("  "), state(word), muted(`  ${branch}${day(date)}`)])
    return true
  },
  "issue list": (into, [number, word, title, labels, date]) => {
    if (!number || !/^\d+$/.test(number) || !word || !title) return false
    count(into, word)
    into.rows.push([span(`#${number} `, "primary"), span(title), muted("  "), state(word), muted(`${labels ? `  ${labels}` : ""}${day(date)}`)])
    return true
  },
  "run list": (into, [status, conclusion, title, workflow, branch, , id, elapsed]) => {
    if (!status || !title || !id || !/^\d+$/.test(id)) return false
    const word = conclusion || status
    count(into, word)
    into.rows.push([state(word), muted("  "), span(title), muted(`  ${workflow} · ${branch}${elapsed ? ` · ${elapsed}` : ""}  ${id}`)])
    return true
  },
  "release list": (into, [title, kind, tag, date]) => {
    if (!title || !tag || kind === undefined) return false
    count(into, "release")
    into.rows.push([span(tag, "primary"), span(`  ${title}`), ...(kind ? [muted("  "), span(kind.toLowerCase(), kind === "Latest" ? "success" : "muted")] : []), muted(day(date))])
    return true
  },
  "pr checks": (into, [name, word, elapsed, , note]) => {
    if (!name || !word || !/^(?:pass|fail|pending|skipping|cancel)/.test(word)) return false
    count(into, word)
    into.rows.push([state(word), muted("  "), span(name), muted(`${elapsed && elapsed !== "0" ? `  ${elapsed}` : ""}${note ? `  ${note}` : ""}`)])
    return true
  },
}
/** What went wrong, then what still runs, before what is fine: a long list is cut at its end. */
const ORDER: Record<string, number> = { error: 0, warning: 1 }
const rank = (row: Line) => ORDER[row[0]?.fg as string] ?? 2

function list(kind: string, lines: readonly string[]): CommandView | undefined {
  const into: Rows = { rows: [], counts: new Map() }
  const rest: Line[] = []
  for (const line of lines) {
    if (line.trim() && !COLUMNS[kind]!(into, line.split("\t"))) rest.push([muted(line)])
  }
  if (!into.rows.length) return undefined
  if (kind === "pr checks" || kind === "run list") into.rows.sort((a, b) => rank(a) - rank(b))
  const facts = [...into.counts].map(([word, many]) => [span(word === "release" ? counted(many, "release") : `${many} ${word.toLowerCase().replaceAll("_", " ")}`, kind === "release list" ? "muted" : toneOf(word))])
  return { facts: joined(facts), rows: [...into.rows, ...rest] }
}

/** `gh pr view` for a program: `key:\tvalue` lines, `--`, then the description. */
function page(lines: readonly string[]): CommandView | undefined {
  const at = lines.indexOf("--")
  const fields = new Map<string, string>()
  for (const line of at < 0 ? lines : lines.slice(0, at)) {
    const field = /^([a-z-]+):\t(.*)$/.exec(line)
    if (field) fields.set(field[1]!, field[2]!.trim())
  }
  const title = fields.get("title")
  if (!title) return undefined
  const about = [fields.get("author")?.replace(/ \(.*\)$/, ""), fields.get("labels"), fields.get("reviewers")].filter(Boolean).join(" · ")
  const facts: Span[][] = []
  if (fields.get("number")) facts.push([span(`#${fields.get("number")}`, "primary")])
  if (fields.get("state")) facts.push([state(fields.get("state")!)])
  if (fields.get("additions")) facts.push([span(`+${fields.get("additions")}`, "success"), span(` -${fields.get("deletions") ?? 0}`, "error")])
  const body = at < 0 ? [] : lines.slice(at + 1).filter((line) => line.trim())
  return { facts: joined(facts), rows: [[span(title, "text", { bold: true })], ...(about ? [[muted(about)]] : []), ...body.map((line): Line => [muted(line)])] }
}

/** What a command that changes something answers: its marks and the address of what it made. */
function outcome(lines: readonly string[]): CommandView | undefined {
  const facts: Span[][] = []
  const rows: Line[] = []
  for (const line of lines) {
    const made = /^https:\/\/\S+\/(?:pull|issues)\/(\d+)$/.exec(line.trim())
    if (made) facts.push([span(`#${made[1]}`, "primary")])
    const mark = /^([✓!X]) (.+)$/.exec(line.trim())
    if (mark) rows.push([span(`${mark[1]} `, mark[1] === "✓" ? "success" : mark[1] === "X" ? "error" : "warning"), span(mark[2]!)])
    else if (line.trim()) rows.push([muted(line.trim())])
  }
  return facts.length || rows.some((row) => row.length > 1) ? { facts: joined(facts), rows } : undefined
}

export const ghReader: CommandReader = {
  id: "gh",
  failures: true,
  read(command, lines) {
    const calls = [...command.matchAll(CALL)].map((match) => `${match[1]} ${match[2]}`)
    if (calls.length !== 1 || RAW.test(command) || !runsOnly(command, "gh")) return undefined
    const call = calls[0]!
    if (COLUMNS[call]) return list(call, lines)
    if (call === "pr view" || call === "issue view") return page(lines)
    return /^(?:pr|issue) (?:create|merge|close|reopen|ready)$/.test(call) ? outcome(lines) : undefined
  },
}
