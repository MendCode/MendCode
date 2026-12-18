import type { Glyphs, Line, Span } from "../ui/theme"
import { factSpans, headerRow, toneOf, type StatusTone } from "./tool-frame"
import { markCopy } from "./line-meta"
import { clip } from "./deck"
import { formatElapsed } from "./time"
import { textWidth, truncateEnd } from "./wrap"

/** The daemon's notice that background children ended (packages/daemon/src/task-owner-wake.ts): what the model reads, never shown as is. */
export const CHILD_NOTICE = "Internal child-task notification."

type EndState = "completed" | "failed" | "cancelled" | "interrupted"

/** One child that ended, as its parent's notice tells it. */
export type ChildDone = {
  taskId: string
  generation: number
  state: EndState
  title: string
  /** The start of its report: its answer, or why it failed or stopped. */
  result: string
  /** What this generation ran on and for how long (notices written before `Ran:` was kept have none). */
  engine?: string
  model?: string
  ms?: number
}

/** What the open chat still knows of a child whose notice has no `Ran:` line (an older notice): its latest generation's run. */
export type ChildRunLookup = (taskId: string) => { generation: number; engine?: string; model?: string; ms?: number } | undefined

const STATES = new Set<string>(["completed", "failed", "cancelled", "interrupted"])
const ENTRY = /^\[Background subagent (\w+)\]\ntask_id: (\S+) · run (\d+)\nTitle: (".*")((?:\n(?!\[Background subagent ).*)*)/gm

function quoted(text: string): string {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "string" ? value : text
  } catch {
    return text.replace(/^"|"$/g, "")
  }
}

/** The children a notice names, in its order; undefined when `text` is not the daemon's child-task notice. */
export function parseChildNotice(text: string): ChildDone[] | undefined {
  if (!text.startsWith(CHILD_NOTICE)) return undefined
  const entries: ChildDone[] = []
  for (const match of text.matchAll(ENTRY)) {
    const [, state, taskId, run, title, rest = ""] = match
    if (!STATES.has(state!)) continue
    const ran = /^Ran: (\S+) · (.+) · (\d+)s$/m.exec(rest)
    const result = /^Result(?: \(start\))?: (".*")$/m.exec(rest)
    entries.push({
      taskId: taskId!,
      generation: Number(run),
      state: state as EndState,
      title: quoted(title!),
      result: result ? quoted(result[1]!) : "",
      ...(ran ? { engine: ran[1]!, model: ran[2]!, ms: Number(ran[3]) * 1000 } : {}),
    })
  }
  return entries.length ? entries : undefined
}

const ENDED_WORD: Record<EndState, string> = { completed: "done", failed: "failed", cancelled: "stopped", interrupted: "stalled" }

/** What the toast of a child notice says: who ended and how (`Sub-agent done: Write a story`), never the notice's text for the model. */
export function childNoticeToast(text: string): string | undefined {
  const entries = parseChildNotice(text)
  if (!entries) return text.startsWith(CHILD_NOTICE) ? "A sub-agent ended" : undefined
  if (entries.length > 1) return `${entries.length} sub-agents ended: ${entries.map((entry) => `${oneLine(entry.title)} (${ENDED_WORD[entry.state]})`).join(", ")}`
  return `Sub-agent ${ENDED_WORD[entries[0]!.state]}: ${oneLine(entries[0]!.title)}`
}

/** The glyph and colour of how a child ended, as a tool call's: done, failed, stopped. */
function endMark(state: EndState, g: Glyphs): { glyph: string; tone: StatusTone; word?: Span } {
  if (state === "completed") return { glyph: g.ok, tone: "ok" }
  if (state === "failed") return { glyph: g.fail, tone: "failed", word: { text: "failed", fg: "error" } }
  if (state === "interrupted") return { glyph: g.warn, tone: "awaiting", word: { text: "stalled", fg: "warning" } }
  return { glyph: g.cross, tone: "cancelled", word: { text: "stopped", fg: "muted" } }
}

const oneLine = (text: string) => text.replace(/[*`]+/g, "").replace(/\s+/g, " ").trim()

/**
 * One row per child the notice names, in the tool rows' frame (`tool-frame` `headerRow`): how it ended, `Task` and its title, what
 * it ran on, a line of its result (or why it failed or stalled) and how long it ran at the right edge. A click on the row opens the
 * child, as its row in the Agents list does. The full tier adds the engine; the minimal tier draws its own tool row's form, with
 * neither the model nor a completed child's answer.
 */
export function childDoneRows(input: { entries: readonly ChildDone[]; width: number; glyphs: Glyphs; mode: "minimal" | "balanced" | "full"; modelLabel: (id: string) => string; lookup?: ChildRunLookup }): Line[] {
  const { width, glyphs: g } = input
  return input.entries.map((entry) => {
    const known = entry.model === undefined ? input.lookup?.(entry.taskId) : undefined
    const run = known && known.generation === entry.generation ? known : entry
    const mark = endMark(entry.state, g)
    if (input.mode === "minimal") {
      // The minimal tier's tool row (`transcript-views.ts` `toolRows`): `◆ Task <title> ✓ · 1m 12s`, and why a failed or stalled one ended.
      const why = entry.state === "completed" ? "" : oneLine(entry.result)
      const spans: Span[] = [
        { text: `${g.tool} `, fg: "muted" },
        { text: `Task ${oneLine(entry.title) || entry.taskId}`, fg: "muted" },
        { text: ` ${mark.glyph}${mark.word ? ` ${mark.word.text}` : ""}`, fg: toneOf(mark.tone).glyph },
        ...(run.ms !== undefined ? [{ text: ` ${g.sep} ${formatElapsed(run.ms)}`, fg: "muted" as const }] : []),
        ...(why ? [{ text: ` ${g.sep} ${why}`, fg: mark.word!.fg! }] : []),
      ]
      const row = clip(spans, width)
      markCopy(row, [{ from: 0, to: width, text: entry.taskId, label: "sub-agent", open: "child" }])
      return row
    }
    const ranOn = !run.model ? [] : [input.modelLabel(run.model), ...(input.mode === "full" && run.engine ? [run.engine] : [])]
    // A child the parent wrote to again ends once per generation: each later one says which run it was.
    const lead: Span[] = [...(mark.word ? [mark.word] : []), ...(entry.generation > 1 ? [{ text: `run ${entry.generation}`, fg: "muted" as const }] : [])]
    const model: Span[] = ranOn.length ? [{ text: ranOn.join(` ${g.sep} `), fg: "muted" }] : []
    const right = run.ms !== undefined ? formatElapsed(run.ms) : undefined
    const excerpt = oneLine(entry.result)
    const title = oneLine(entry.title) || entry.taskId
    // A failed or stalled child keeps room for why: its title gives way to half of what the row has.
    const target = entry.state !== "completed" && excerpt ? truncateEnd(title, Math.max(8, Math.floor((width - 34) / 2))) : title
    const base = { glyph: { text: mark.glyph, fg: toneOf(mark.tone).glyph }, label: "Task", target, width, plain: true }
    const timed = right ? { right } : {}
    // The excerpt takes what the row has left before the duration; two cells part it from what comes before it.
    const roomAfter = (facts: Span[]) => width - 1 - (right ? textWidth(right) + 2 : 0) - headerRow({ ...base, facts: factSpans(facts) }).reduce((sum, span) => sum + textWidth(span.text), 0) - 2
    // A failed or stalled child's reason matters more than what it ran on: on a narrow row the model gives way to it.
    const facts = entry.state !== "completed" && excerpt && model.length && roomAfter([...lead, ...model]) < 12 ? lead : [...lead, ...model]
    const room = roomAfter(facts)
    const shown: Span[] = excerpt && room >= 8 ? [{ text: truncateEnd(excerpt, room), fg: entry.state === "completed" ? "muted" : mark.word!.fg!, ...(entry.state === "completed" ? { dim: true } : {}) }] : []
    const row = headerRow({ ...base, ...timed, facts: factSpans([...facts, ...shown]) })
    markCopy(row, [{ from: 0, to: width, text: entry.taskId, label: "sub-agent", open: "child" }])
    return row
  })
}
