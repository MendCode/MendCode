import { parseTodoListText, type TodoListStatus } from "@mendcode/protocol"

/** User text as data inside the block, escaped like the objective (goal-prompts' own copy stays eager; this file loads late). */
const escapeObjective = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/**
 * The plan of a session goal (docs/goals.md, "The goal plan"): one ordered list of steps that lasts the whole goal, the
 * user's messages since the goal was set, and how the last goal turn ended. The daemon keeps it with the goal and puts it,
 * compact, in every continuation, so the agent updates one plan instead of writing a fresh list each turn and never loses
 * what the user asked meanwhile. Loaded with the first goal: nothing here runs at start-up.
 */

export type PlanStep = { text: string; status: TodoListStatus }
export type GoalPlan = {
  steps: PlanStep[]
  /** The user's messages since the goal was set, oldest first. */
  asks: string[]
  /** Older messages that no longer fit (they are in the transcript and, by now, in the steps). */
  dropped: number
  /** How the last goal turn ended: its final message, clipped. */
  last?: string
  /** Goal turns in a row that advanced no step that was already in the plan. */
  idle: number
}

/** Goal turns in a row that advance no plan step before the continuation tells the agent to go back to the plan. */
export const DRIFT_GOAL_TURNS = 3

/** The bounds that keep the plan block small whatever the session does: under 4 KB at most. */
export const GOAL_PLAN_LIMITS = { steps: 16, stepChars: 110, asks: 6, askChars: 220, askTotal: 1_100, lastChars: 200 } as const

const OPEN: ReadonlySet<TodoListStatus> = new Set(["pending", "in_progress"])
const MARK: Readonly<Record<TodoListStatus, string>> = { pending: "[ ]", in_progress: "[~]", done: "[x]", cancelled: "[-]" }
const RANK: Readonly<Record<TodoListStatus, number>> = { pending: 0, in_progress: 1, done: 2, cancelled: 2 }

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
/** Steps match by their words, not their punctuation, accents or case. */
const keyOf = (text: string) => text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
/** Words that tell no step from another, in English and Spanish; every other word does, however short ("add", "api", "2"). */
const FILLERS: ReadonlySet<string> = new Set("a an and or the of to in on for with other el la los las un una unos unas y e o u de del en con para por al otros otras".split(" "))
const wordsOf = (key: string) => new Set(key.split(" ").filter((word) => word && !FILLERS.has(word)))
/** A reworded step may say a little more, never something else. */
const REWORDED = { minWords: 6, extraShare: 0.2 } as const

/**
 * Whether two steps are the same step reworded: a long one whose every word is in the other, which adds hardly any. Agents restate
 * a catch-all step ("finish X, Y and Z") a little differently every turn; each version kept would fill the plan with copies. A word
 * changed for another ("create", "delete") is another step: a copy too many costs a line, a step taken for another loses open work.
 */
function sameStep(a: string, b: string): boolean {
  if (a === b) return true
  const [short, long] = [wordsOf(a), wordsOf(b)].sort((left, right) => left.size - right.size) as [Set<string>, Set<string>]
  if (short.size < REWORDED.minWords || (long.size - short.size) / long.size > REWORDED.extraShare) return false
  for (const word of short) if (!long.has(word)) return false
  return true
}

/** For each old step, the listed one that is it: the same words first, then a rewording. Each listed step stands for one old step only. */
function pairSteps(old: readonly string[], listed: readonly string[]): Map<number, number> {
  const pairs = new Map<number, number>()
  const taken = new Set<number>()
  for (const same of [(a: string, b: string) => a === b, sameStep]) {
    for (const [at, key] of old.entries()) {
      if (pairs.has(at)) continue
      const match = listed.findIndex((other, index) => !taken.has(index) && same(other, key))
      if (match < 0) continue
      pairs.set(at, match)
      taken.add(match)
    }
  }
  return pairs
}

export const emptyPlan = (): GoalPlan => ({ steps: [], asks: [], dropped: 0, idle: 0 })

/** The stored plan; an unreadable or missing one is empty (a goal from before plans existed starts one). */
export function readPlan(json: string | undefined): GoalPlan {
  if (!json) return emptyPlan()
  try {
    const value = JSON.parse(json) as Partial<GoalPlan>
    const steps = Array.isArray(value.steps) ? value.steps.filter((step): step is PlanStep => typeof step?.text === "string" && step.status in MARK) : []
    const asks = Array.isArray(value.asks) ? value.asks.filter((ask): ask is string => typeof ask === "string") : []
    return { steps, asks, dropped: Number(value.dropped) || 0, ...(typeof value.last === "string" ? { last: value.last } : {}), idle: Number(value.idle) || 0 }
  } catch {
    return emptyPlan()
  }
}

export const writePlan = (plan: GoalPlan) => JSON.stringify(plan)

/**
 * What a `todo` call does to the plan. The list the agent sent wins for the steps it names (their order and status); a step
 * of the plan it left out that was not finished stays, after the step it followed before, so a fresh list cannot drop open
 * work. A step marked cancelled leaves the plan. `advanced`: a step that was in the plan before moved forward.
 */
export function mergeTodo(plan: GoalPlan, todoText: string): { plan: GoalPlan; advanced: boolean } {
  const listed: PlanStep[] = parseTodoListText(todoText).map((item) => ({ text: clip(oneLine(item.text), GOAL_PLAN_LIMITS.stepChars), status: item.status }))
  const listedKeys = listed.map((step) => keyOf(step.text))
  const working = listed.some((step) => step.status === "in_progress")
  const merged = [...listed]
  const leftOut = new Set<PlanStep>()
  const pairs = pairSteps(plan.steps.map((step) => keyOf(step.text)), listedKeys)
  let previous: PlanStep | undefined
  for (const [at, step] of plan.steps.entries()) {
    const match = pairs.get(at)
    if (match === undefined) {
      // Left out: it goes back after the step it followed (open work stays to do, finished work stays as the record).
      const after = previous === undefined ? -1 : merged.indexOf(previous)
      const kept: PlanStep = working && step.status === "in_progress" ? { ...step, status: "pending" } : { ...step }
      merged.splice(after + 1, 0, kept)
      leftOut.add(kept)
      previous = kept
    } else previous = listed[match]!
  }
  const moved = [...pairs].some(([at, match]) => listed[match]!.status !== "cancelled" && RANK[listed[match]!.status] > RANK[plan.steps[at]!.status])
  const steps = trimSteps(merged.filter((step) => step.status !== "cancelled"), leftOut)
  return { plan: { ...plan, steps }, advanced: moved || (plan.steps.length === 0 && steps.length > 0) }
}

/** Over the bound, the oldest finished steps go first, then the oldest steps the agent left out; its own list stays whole. */
function trimSteps(steps: PlanStep[], leftOut: ReadonlySet<PlanStep>): PlanStep[] {
  const out = [...steps]
  while (out.length > GOAL_PLAN_LIMITS.steps) {
    let drop = out.findIndex((step) => !OPEN.has(step.status))
    if (drop < 0) drop = out.findIndex((step) => leftOut.has(step))
    if (drop < 0) drop = out.length - 1
    out.splice(drop, 1)
  }
  return out
}

/** A user message as the plan keeps it: one line, a comment on an answer as `"quote" → reply`. */
export function askText(text: string): string {
  const comments = [...text.matchAll(/<comment\b[^>]*>\s*<quote>([\s\S]*?)<\/quote>([\s\S]*?)<\/comment>/g)].map((match) => `"${clip(oneLine(match[1]!.replace(/```/g, "")), 80)}" → ${oneLine(match[2]!)}`)
  const notes = [...text.matchAll(/<note>([\s\S]*?)<\/note>/g)].map((match) => oneLine(match[1]!))
  const body = comments.length || notes.length ? [...comments, ...notes].join(" · ") : oneLine(text)
  return clip(body, GOAL_PLAN_LIMITS.askChars)
}

/** Adds a user message; past the bounds the oldest ones go (counted, so the block says they exist). */
export function addAsk(plan: GoalPlan, text: string): GoalPlan {
  const ask = askText(text)
  if (!ask) return plan
  const asks = [...plan.asks, ask]
  let dropped = plan.dropped
  while (asks.length > 1 && (asks.length > GOAL_PLAN_LIMITS.asks || asks.reduce((sum, item) => sum + item.length, 0) > GOAL_PLAN_LIMITS.askTotal)) {
    asks.shift()
    dropped += 1
  }
  // The user is steering: whatever drift was counted is over.
  return { ...plan, asks, dropped, idle: 0 }
}

/** A goal turn ended: how it ended, and whether it advanced the plan. */
export function endTurn(plan: GoalPlan, input: { lastText?: string | undefined; advanced: boolean; goalTurn: boolean }): GoalPlan {
  const last = input.lastText?.trim() ? clip(oneLine(input.lastText), GOAL_PLAN_LIMITS.lastChars) : plan.last
  const idle = !input.goalTurn || input.advanced ? 0 : plan.idle + 1
  return { ...plan, ...(last ? { last } : {}), idle }
}

const nextStep = (plan: GoalPlan) => plan.steps.find((step) => step.status === "in_progress") ?? plan.steps.find((step) => step.status === "pending")

/**
 * The block every continuation carries. Bounded by GOAL_PLAN_LIMITS; user text is escaped like the objective, so it can
 * never close the block or fake another.
 */
export function renderPlan(plan: GoalPlan): string {
  const lines = ["<goal_plan>"]
  if (plan.steps.length) {
    lines.push("The goal's plan, kept across turns and compactions. Your todo list is this plan: update it in place, insert new steps where they belong, mark a step cancelled to drop or reword it. A step you leave out stays.")
    plan.steps.forEach((step, index) => lines.push(`${index + 1}. ${MARK[step.status]} ${escapeObjective(step.text)}`))
  } else {
    lines.push("No plan yet: write it now as your todo list, the objective's requirements and the user's messages below as ordered steps. Later turns update it, never replace it.")
  }
  if (plan.asks.length) {
    lines.push("", `The user's messages since the goal was set, oldest first${plan.dropped ? ` (${plan.dropped} older in the transcript)` : ""}. They come before the objective, the newest wins, and each belongs in the plan as steps in its place:`)
    for (const ask of plan.asks) lines.push(`- ${escapeObjective(ask)}`)
  }
  if (plan.last) lines.push("", `The last goal turn ended with: ${escapeObjective(plan.last)}`)
  const next = nextStep(plan)
  if (next) lines.push(`Next: ${escapeObjective(next.text)}`)
  if (plan.idle >= DRIFT_GOAL_TURNS)
    lines.push(`The last ${plan.idle} goal turns advanced no step of this plan. Stop side checks: do the next step now, or update the plan if it is wrong.`)
  lines.push("</goal_plan>")
  return lines.join("\n")
}
