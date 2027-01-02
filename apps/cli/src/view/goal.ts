import { GOAL_MAX_OBJECTIVE_CHARS, GOAL_MAX_TOKEN_BUDGET, type GoalStatus } from "@mendcode/protocol/wire"
import type { Goal, GoalBy, GoalChange } from "@mendcode/protocol"
import type { ColorName, Glyphs, Line, Span } from "../ui/theme"
import { buttonRow } from "./button-row"
import { titledRule } from "./chat-blocks"
import { carryMeta, markCopy, markGutter } from "./line-meta"
import { wrapSpans } from "./markdown"
import type { InfoCard } from "./rewind-card"
import { onColor } from "./panel-box"
import { lineWidth, textWidth, truncateEnd } from "./wrap"

/**
 * Session goals in the terminal (docs/goals.md): the `/goal` command's arguments, the footer indicator, the transcript
 * card and the facts a summary shows. Pure: a goal and a clock in, styled rows out.
 */

const INDENT = "  "
const OBJECTIVE_ROWS = 3
/** Wider than any row: the buttons are not text a selection copies. */
const CHROME_GUTTER = 1000

export type GoalCommand =
  | { kind: "summary" }
  | { kind: "set"; objective: string; tokenBudget?: number }
  | { kind: "edit" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "clear" }
  | { kind: "budget"; tokens: number | null }

export type GoalParse = { ok: true; command: GoalCommand } | { ok: false; error: string }

export const GOAL_USAGE = "/goal <objective> · edit · pause · resume · cancel · budget <tokens|off>"

export type GoalAction = "pause" | "resume" | "edit" | "cancel"

/** What can be done with a goal now, in the order its card's buttons and `/goal ` show them. A finished goal has nothing left to do. */
export function goalActions(goal: Goal): GoalAction[] {
  if (goal.status === "complete") return []
  if (goal.status === "budget_limited") return ["edit", "cancel"]
  return [goal.status === "active" && goal.stalled === undefined ? "pause" : "resume", "edit", "cancel"]
}

/** `50000`, `50k`, `1.5m`, `2b`: a whole number of tokens; undefined when the text is not one, null for `off`. */
export function parseTokenCount(text: string): number | null | undefined {
  const value = text.trim().toLowerCase().replace(/[_,]/g, "")
  if (value === "off" || value === "none") return null
  const match = /^(\d+(?:\.\d+)?)([kmb])?$/.exec(value)
  if (!match) return undefined
  const scale = match[2] === "k" ? 1e3 : match[2] === "m" ? 1e6 : match[2] === "b" ? 1e9 : 1
  const tokens = Math.round(Number(match[1]) * scale)
  return tokens >= 1 && tokens <= GOAL_MAX_TOKEN_BUDGET ? tokens : undefined
}

/**
 * The arguments of `/goal`. A bare word (`pause`, `resume`, `cancel`, `off` or `clear`, `edit`) or `budget <n>` is a subcommand;
 * anything else is the objective, so "pause the deploy after the tests" still sets a goal. `--budget <n>` may lead the objective.
 */
export function parseGoalCommand(args: string): GoalParse {
  const text = args.trim()
  if (!text) return { ok: true, command: { kind: "summary" } }
  const lower = text.toLowerCase()
  if (lower === "off" || lower === "cancel") return { ok: true, command: { kind: "clear" } }
  if (lower === "pause" || lower === "resume" || lower === "clear" || lower === "edit") return { ok: true, command: { kind: lower } }
  const budget = /^budget(?:\s+(\S+))?$/i.exec(text)
  if (budget) {
    const tokens = budget[1] === undefined ? undefined : parseTokenCount(budget[1])
    return tokens === undefined ? { ok: false, error: `budget needs a token count like 50000, 50k or 1.5m, or off (max ${GOAL_MAX_TOKEN_BUDGET.toLocaleString("en-US")})` } : { ok: true, command: { kind: "budget", tokens } }
  }
  let objective = text
  let tokenBudget: number | undefined
  const flag = /^--budget(?:=|\s+)(\S+)\s*([\s\S]*)$/.exec(text)
  if (flag) {
    const tokens = parseTokenCount(flag[1]!)
    if (typeof tokens !== "number") return { ok: false, error: "--budget needs a token count like 50000, 50k or 1.5m" }
    tokenBudget = tokens
    objective = flag[2]!.trim()
    if (!objective) return { ok: false, error: `the goal needs an objective: ${GOAL_USAGE}` }
  }
  if (objective.length > GOAL_MAX_OBJECTIVE_CHARS) return { ok: false, error: `the objective is ${objective.length.toLocaleString("en-US")} characters; the limit is ${GOAL_MAX_OBJECTIVE_CHARS.toLocaleString("en-US")}` }
  return { ok: true, command: { kind: "set", objective, ...(tokenBudget !== undefined ? { tokenBudget } : {}) } }
}

/** 640 / 1.2k / 12k / 1.5m: the size of a token count in a short space. */
export function shortTokens(value: number): string {
  if (value < 1_000) return String(Math.max(0, Math.round(value)))
  const units: Array<[number, string]> = [[1e3, "k"], [1e6, "m"], [1e9, "b"], [1e12, "t"]]
  let at = value < 1e6 ? 0 : value < 1e9 ? 1 : value < 1e12 ? 2 : 3
  const format = (unit: number) => {
    const scaled = value / unit
    return scaled < 10 ? scaled.toFixed(1).replace(/\.0$/, "") : String(Math.round(scaled))
  }
  let text = format(units[at]![0])
  if (Number(text) >= 1_000 && at < units.length - 1) text = format(units[++at]![0])
  return `${text}${units[at]![1]}`
}

/** 45s / 4m / 1h 5m: whole units, never a fraction. */
export function shortElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** Time spent on the goal: what the daemon counted plus the turn running right now. */
export function goalElapsedMs(goal: Goal, now: number): number {
  return goal.timeUsedSeconds * 1000 + (goal.status === "active" && goal.activeSince !== undefined ? Math.max(0, now - goal.activeSince) : 0)
}

const STATUS_LABEL: Readonly<Record<GoalStatus, string>> = {
  active: "active",
  paused: "paused",
  blocked: "blocked",
  usage_limited: "usage limit",
  budget_limited: "budget reached",
  complete: "complete",
}

const STATUS_COLOR: Readonly<Record<GoalStatus, ColorName>> = {
  active: "primary",
  paused: "muted",
  blocked: "warning",
  usage_limited: "warning",
  budget_limited: "warning",
  complete: "success",
}

/** `12k of 50k tokens` / `12k tokens`. */
const tokenFacts = (goal: Goal) => (goal.tokenBudget !== undefined ? `${shortTokens(goal.tokensUsed)} of ${shortTokens(goal.tokenBudget)} tokens` : `${shortTokens(goal.tokensUsed)} tokens`)

/** The footer's goal indicator: `◎ goal 12k/50k · 4m` while it works, `◎ goal · paused` (and so on) when it does not. */
export function goalSpans(goal: Goal, now: number, glyphs: Glyphs): Span[] {
  const stalled = goal.status === "active" && goal.stalled !== undefined
  const color: ColorName = stalled ? "warning" : STATUS_COLOR[goal.status]
  const head: Span[] = [{ text: `${glyphs.goal} goal`, fg: color }]
  if (goal.status === "active" && !stalled) {
    const used = goal.tokenBudget !== undefined ? `${shortTokens(goal.tokensUsed)}/${shortTokens(goal.tokenBudget)}` : goal.tokensUsed > 0 ? shortTokens(goal.tokensUsed) : ""
    return [...head, ...(used ? [{ text: ` ${used}`, fg: "text" as const }] : []), { text: ` · ${shortElapsed(goalElapsedMs(goal, now))}`, fg: "muted" }]
  }
  return [...head, { text: ` · ${stalled ? "stalled" : STATUS_LABEL[goal.status]}`, fg: color }]
}

/** A goal's name where there is one row for it: the first clause of what the user wrote. */
export function goalTitle(goal: Goal): string {
  if (goal.objectiveFile) return "Goal kept in a file"
  const first = goal.objective.split("\n").map((line) => line.trim()).find(Boolean) ?? ""
  const end = /^.{12,}?(?=[.,;:](?:\s|$))/u.exec(first)?.[0] ?? first
  return end.charAt(0).toUpperCase() + end.slice(1)
}

/** What a row says of a goal after its name: time and tokens while it works, else why it does not. */
function goalState(goal: Goal, now: number): { icon: "goal" | "pause" | "warn" | "done"; color: ColorName; text: string } {
  const time = shortElapsed(goalElapsedMs(goal, now))
  if (goal.status === "active") return goal.stalled !== undefined ? { icon: "warn", color: "warning", text: goal.stalled } : { icon: "goal", color: "primary", text: `${time} · ${tokenFacts(goal)}` }
  if (goal.status === "paused") return { icon: "pause", color: "muted", text: `paused · ${time}` }
  if (goal.status === "complete") return { icon: "done", color: "success", text: `done in ${time} · ${tokenFacts(goal)}` }
  return { icon: "warn", color: "warning", text: (goal.status === "blocked" ? goal.note : undefined) ?? STATUS_LABEL[goal.status] }
}

export type GoalLineHit = { row: number; from: number; to: number; action: GoalAction | "toggle" }

/** The clicks of the goal's row (its first row at screen row `top`) that a card of `width` cells drawn over it leaves in sight. */
export function uncoveredHits(hits: readonly GoalLineHit[], top: number, card: { top: number; left: number; height: number; width: number }): GoalLineHit[] {
  return hits.flatMap((hit) => {
    if (top + hit.row < card.top || top + hit.row >= card.top + card.height) return [hit]
    return [{ ...hit, to: Math.min(hit.to, card.left) }, { ...hit, from: Math.max(hit.from, card.left + card.width) }].filter((part) => part.from < part.to)
  })
}

/**
 * The goal's own row over the prompt (`goalPlacement: above`): its name, how it goes and what can be done, the same row in every state.
 * Open (`/goal`, or a click on it) the whole objective is under it, in at most `room` more rows. `pick` is the action Tab stands on.
 */
export function goalLineRows(input: { goal: Goal; now: number; width: number; inset: number; glyphs: Glyphs; ascii?: boolean; open?: boolean; pick?: number | undefined; room?: number }): { rows: Line[]; hits: GoalLineHit[] } {
  const { goal, now, inset, glyphs } = input
  const state = goalState(goal, now)
  const icon = state.icon === "goal" ? glyphs.goal : state.icon === "done" ? glyphs.ok : state.icon === "warn" ? "!" : input.ascii ? "=" : "⏸"
  const one = (text: string) => text.replace(/\s+/g, " ").trim()
  const lead: Line = [...(inset ? [{ text: " ".repeat(inset) }] : []), { text: `${icon} `, fg: state.color }]
  const start = lineWidth(lead)
  const width = Math.max(start + 1, input.width)
  const actions = goalActions(goal)
  const barWidth = actions.reduce((sum, action) => sum + action.length, 0) + Math.max(0, actions.length - 1) * 3
  // On a narrow row the name and the state stay; open, the actions get rows of their own: Tab never stands on one that is not shown.
  const bar = actions.length > 0 && width - start - barWidth - 2 >= 28
  const room = width - start - (bar ? barWidth + 2 : 0)
  const facts = one(state.text)
  const title = truncateEnd(one(goalTitle(goal)), Math.min(room, Math.max(12, room - Math.min(textWidth(facts), Math.floor(room / 2)) - 3)))
  const factRoom = room - textWidth(title) - 3
  const row: Line = [...lead, { text: title, fg: "text", bold: true }, ...(factRoom >= 4 ? [{ text: " · ", fg: "muted" as const }, { text: truncateEnd(facts, factRoom), fg: state.color === "warning" ? "warning" as const : "muted" as const }] : [])]
  const hits: GoalLineHit[] = [{ row: 0, from: 0, to: lineWidth(row), action: "toggle" }]
  const put = (line: Line, index: number, at: number, rowIndex: number) => {
    const action = actions[index]!
    line.push(input.open && input.pick === index ? { text: action, ...onColor("primary"), bold: true } : { text: action, fg: "muted" })
    hits.push({ row: rowIndex, from: at, to: at + action.length, action })
  }
  if (bar) {
    let at = width - barWidth
    row.push({ text: " ".repeat(at - lineWidth(row)) })
    for (const [index, action] of actions.entries()) {
      if (index) { row.push({ text: " · ", fg: "muted" }); at += 3 }
      put(row, index, at, 0)
      at += action.length
    }
  }
  if (!input.open) return { rows: [row], hits }
  const inner = Math.max(1, width - start)
  const pad = (spans: Line): Line => [{ text: " ".repeat(start) }, ...spans]
  const started = new Date(goal.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
  const last = wrapSpans([{ text: `${goal.tokenBudget !== undefined ? `budget ${shortTokens(goal.tokenBudget)} tokens` : "no token limit"} · started ${started} · esc closes`, fg: "muted" }], inner)
  const why = goal.stalled ?? goal.note
  const noted = why ? wrapSpans([{ text: one(why), fg: state.color === "warning" ? "warning" : "muted" }], inner).slice(0, 2) : []
  const chosen: Line[] = []
  if (!bar) {
    let at = 0
    for (const [index, action] of actions.entries()) {
      if (!chosen.length || at + 3 + action.length > inner) { chosen.push([]); at = 0 }
      else { chosen.at(-1)!.push({ text: " · ", fg: "muted" }); at += 3 }
      put(chosen.at(-1)!, index, start + at, chosen.length)
      at += action.length
    }
    // More rows of actions than the room leaves beside one of the objective: the ones around the picked action show, and Tab moves them.
    const shown = Math.max(1, (input.room ?? 8) - 1)
    if (chosen.length > shown) {
      const picked = hits.find((hit) => hit.action === actions[input.pick ?? 0])?.row ?? 1
      const from = Math.min(picked - 1, chosen.length - shown)
      chosen.splice(0, chosen.length, ...chosen.slice(from, from + shown))
      hits.splice(0, hits.length, ...hits.flatMap((hit) => hit.row === 0 ? [hit] : hit.row > from && hit.row <= from + shown ? [{ ...hit, row: hit.row - from }] : []))
    }
  }
  // With little height the objective keeps a row before the limit does, and the limit before the reason, which the first row already says.
  const left = Math.max(1, (input.room ?? 8) - chosen.length)
  const foot = last.length < left ? last : []
  const reason = noted.slice(0, Math.max(0, left - foot.length - 1))
  const most = left - foot.length - reason.length
  const text = goal.objective.trim().split("\n").filter((line) => line.trim()).flatMap((line) => wrapSpans([{ text: line.trim(), fg: "text" }], inner))
  const objective: Line[] = text.length <= most ? text
    : most === 1 ? [[{ text: truncateEnd(`${text[0]!.map((span) => span.text).join("")} …`, inner), fg: "text" }]]
    : [...text.slice(0, most - 1), [{ text: `… ${text.length - most + 1} more lines`, fg: "muted" }]]
  return { rows: [row, ...[...chosen, ...objective, ...reason, ...foot].map(pad)], hits }
}

/** The facts under a goal's objective: status, time, tokens. */
const goalFactList = (goal: Goal, now: number) => [goal.status === "active" && goal.stalled !== undefined ? "active, not continuing" : STATUS_LABEL[goal.status], shortElapsed(goalElapsedMs(goal, now)), tokenFacts(goal)]
export const goalFacts = (goal: Goal, now: number): string => goalFactList(goal, now).join(" · ")

/** The title a `goal.changed` event earns a card for; undefined for changes the footer shows on its own (pause, resume, usage). */
export function goalCardTitle(change: GoalChange, goal: Goal): { title: string; color: ColorName } | undefined {
  if (change === "created") return { title: "Goal set", color: "heading" }
  if (change === "stalled") return goal.status === "active" && goal.stalled !== undefined ? { title: "Goal waiting", color: "warning" } : undefined
  if (change !== "status") return undefined
  switch (goal.status) {
    case "complete":
      return { title: "Goal complete", color: "success" }
    case "blocked":
      return { title: "Goal blocked", color: "warning" }
    case "budget_limited":
      return { title: "Goal budget reached", color: "warning" }
    case "usage_limited":
      return { title: "Goal stopped · usage limit", color: "warning" }
    default:
      return undefined
  }
}

/** The objective, clipped to a few rows; a clipped one ends in an ellipsis. */
function objectiveRows(objective: string, width: number): Line[] {
  const rows = objective
    .trim()
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => wrapSpans([{ text: line.trim(), fg: "text", bold: true }], width))
  if (rows.length <= OBJECTIVE_ROWS) return rows
  return [...rows.slice(0, OBJECTIVE_ROWS - 1), [{ text: `… ${rows.length - OBJECTIVE_ROWS + 1} more lines`, fg: "muted", dim: true }]]
}

/** A row in the middle of the chat; the blank cells before it are not text a selection copies. */
function centered(row: Line, width: number): Line {
  const left = Math.max(0, Math.floor((width - lineWidth(row)) / 2))
  return left ? carryMeta(row, [{ text: " ".repeat(left) }, ...row], left) : row
}

/** `────── ◎ goal · continuing ──────`: the goal's own turn, as quiet as the card's rule is clear. */
export const goalTurnRow = (text: string, width: number, glyphs: Glyphs): Line => titledRule(`${glyphs.goal} ${text}`, width, "muted").map((span) => ({ ...span, bold: false, dim: true }))

export type GoalCard = { change: GoalChange; goal: Goal; by?: GoalBy; reason?: string; at: number; /** The card of the goal in force: it follows the goal and has the buttons. */ live?: true; /** Buttons as `[pause]`. */ plain?: true }

/**
 * The transcript card of a goal event, centered: a rule across the chat with the state in its middle, the objective, the time and the tokens,
 * what the agent or the daemon said, and the buttons of what can be done now. Only the card of the goal in force is `live`: an older one says what happened and has no buttons.
 */
export function goalCardRows(card: GoalCard, width: number, glyphs: Glyphs): Line[] {
  const head = goalCardTitle(card.change, card.goal)
  if (!head) return []
  const { goal } = card
  const stalled = goal.status === "active" && goal.stalled !== undefined
  const color = stalled ? "warning" : STATUS_COLOR[goal.status]
  const icon = goal.status === "complete" ? glyphs.ok : color === "warning" ? "!" : glyphs.goal
  // The card of a goal that was replaced or went on to another card only says that it was set.
  const old = !card.live && card.change === "created"
  const [status, ...facts] = old ? ["set", ...(goal.tokenBudget !== undefined ? [`budget ${shortTokens(goal.tokenBudget)}`] : [])] : goalFactList(goal, card.at)
  const room = Math.max(1, width - INDENT.length * 2)
  const body = objectiveRows(goal.objective, room)
  if (facts.length) body.push(...wrapSpans([{ text: facts.join(" · "), fg: "muted" }], room))
  const why = stalled ? goal.stalled : goal.note
  if (why && !old) body.push(...wrapSpans([{ text: why, fg: color === "warning" ? "warning" : "muted" }], room))
  const rows = [titledRule(`${icon} Goal ${status}`, width, old ? "muted" : color), ...body.map((row) => centered(row, width))]
  const actions = card.live ? goalActions(goal) : []
  if (actions.length) {
    const buttons = actions.map((action) => ({ label: action, action }))
    const size = buttonRow(buttons, 0, card.plain).width
    const left = Math.floor((width - size) / 2)
    if (left >= 0) {
      const bar = buttonRow(buttons, left, card.plain)
      const row: Line = [...(left ? [{ text: " ".repeat(left) }] : []), ...bar.spans]
      markGutter(row, CHROME_GUTTER)
      markCopy(row, bar.regions.map(({ from, to, action }) => ({ from, to, text: action, label: `${action} goal`, open: "goal" as const })))
      rows.push(row)
    }
  }
  return rows
}

/** What `/goal` shows with no arguments, for the card over the transcript. */
export function goalSummaryBody(goal: Goal | undefined, now: number): Array<{ text: string; fg: ColorName; label?: string }> {
  if (!goal) return [{ text: "No goal in this session. Set one with /goal <objective>.", fg: "muted" }]
  const rows: Array<{ text: string; fg: ColorName; label?: string }> = [
    { label: "objective", text: clip(goal.objective, 600), fg: "text" },
    { label: "status", text: goal.status === "active" && goal.stalled !== undefined ? "active, not continuing" : STATUS_LABEL[goal.status], fg: goal.status === "active" && goal.stalled !== undefined ? "warning" : STATUS_COLOR[goal.status] === "primary" ? "text" : STATUS_COLOR[goal.status] },
    { label: "tokens", text: tokenFacts(goal), fg: "text" },
    { label: "time", text: shortElapsed(goalElapsedMs(goal, now)), fg: "text" },
  ]
  if (goal.stalled !== undefined) rows.push({ label: "waiting", text: goal.stalled, fg: "warning" })
  if (goal.note) rows.push({ label: "note", text: goal.note, fg: "muted" })
  return rows
}

/** The one key hint a summary ends with, by what the goal can do next. */
export function goalSummaryHint(goal: Goal | undefined): string {
  if (!goal) return "esc closes"
  const next = goal.status === "complete" ? "/goal <objective> starts another" : `tab and enter choose${goal.status === "budget_limited" ? " · /goal budget <tokens> raises it" : ""}`
  return `${next} · esc closes`
}

/** What the card over the transcript asks or shows: the summary, a replacement that needs a yes, or a resume that does. */
export type GoalPrompt = { kind: "summary"; /** The button Tab stands on. */ pick?: number } | { kind: "replace"; objective: string; tokenBudget?: number } | { kind: "resume"; question: string }

/** The question `/goal resume` asks, or why the goal cannot be resumed. */
export function goalResumeQuestion(goal: Goal | undefined): { ok: true; question: string } | { ok: false; reason: string } {
  if (!goal) return { ok: false, reason: "no goal in this session" }
  switch (goal.status) {
    case "paused":
      return { ok: true, question: "Resume paused goal?" }
    case "blocked":
      return { ok: true, question: "Resume blocked goal?" }
    case "usage_limited":
      return { ok: true, question: "Resume goal after the usage limit?" }
    case "active":
      return goal.stalled !== undefined ? { ok: true, question: "Continue the goal now?" } : { ok: false, reason: "the goal is already working" }
    case "budget_limited":
      return { ok: false, reason: "the goal reached its token budget: raise it with /goal budget <tokens>" }
    case "complete":
      return { ok: false, reason: "the goal is complete: /goal <objective> starts another" }
  }
}

/**
 * The card a live `goal.changed` opens by itself: a goal that stopped because its turns kept failing (after the daemon's own
 * retries) asks to continue, so one `y` resumes it. A cancel, a pause or any other stop opens nothing.
 */
export function goalPromptAfter(event: { type: string; change?: GoalChange; goal?: Goal }): GoalPrompt | undefined {
  if (event.type !== "goal.changed" || event.change !== "stalled" || !event.goal?.stalled?.startsWith("the last turn failed")) return undefined
  const question = goalResumeQuestion(event.goal)
  return question.ok ? { kind: "resume", question: question.question } : undefined
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text)

/** The card for a prompt: a title, rows and the keys. */
export function goalPromptCard(prompt: GoalPrompt, goal: Goal | undefined, now: number): InfoCard {
  if (prompt.kind === "summary") return { title: "Goal", body: goalSummaryBody(goal, now), hint: goalSummaryHint(goal), ...(goal && goalActions(goal).length ? { buttons: goalActions(goal).map((action, index) => ({ label: action, action, ...(index === prompt.pick ? { on: true } : {}) })) } : {}) }
  if (prompt.kind === "resume") return { title: prompt.question, body: goal ? goalSummaryBody(goal, now).filter((row) => row.label !== "note") : [], hint: "y resume · esc cancel" }
  const budget = prompt.tokenBudget !== undefined ? ` · budget ${shortTokens(prompt.tokenBudget)}` : ""
  return {
    title: "Replace the current goal?",
    body: [
      ...(goal ? [{ label: "current", text: clip(goal.objective, 300), fg: "muted" as const }, { label: "status", text: goalFacts(goal, now), fg: "muted" as const }] : []),
      { label: "new", text: `${clip(prompt.objective, 300)}${budget}`, fg: "text" as const },
    ],
    hint: "y replace it · esc cancel",
  }
}
