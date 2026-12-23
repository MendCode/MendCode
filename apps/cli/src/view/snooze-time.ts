import { clockTime, shortDay } from "./time"

/** When a chat left for later comes back, read from what a person types (docs/sidebar.md "Tuck away and Later"). Local time, pure. */
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const
const UNIT: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }
const MORNING = { hour: 9, minute: 0 }
/** A year ahead at most: past it a typed number is a mistake. */
const MAX_AHEAD = 366 * UNIT.d!

type Clock = { hour: number; minute: number }
function clockOf(text: string): Clock | undefined {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text)
  if (!match || match[2] === undefined && match[3] === undefined) return undefined
  const [hour, minute, half] = [Number(match[1]), Number(match[2] ?? 0), match[3]]
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return undefined
  return { hour: half ? hour % 12 + (half === "pm" ? 12 : 0) : hour, minute }
}
const at = (now: number, days: number, { hour, minute }: Clock) => {
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, hour, minute).getTime()
}

/**
 * `2h`, `45 minutes`, `3d`, `tomorrow`, `tomorrow 8:30`, `monday`, `monday 9:00`, `17:30`; `someday` has no hour (null). A day without an
 * hour is its morning at 9:00. Undefined for anything else, and for an hour that is not ahead.
 */
export function parseSnooze(text: string, now: number): { until: number | null } | undefined {
  const typed = text.trim().toLowerCase().replace(/\s+/g, " ").replace(/^(?:in|until|on) /, "")
  if (typed === "someday") return { until: null }
  const span = /^(\d+(?:\.\d+)?) ?(m|h|d|w)(?:in(?:ute)?s?|(?:ou)?rs?|ays?|eeks?)?$/.exec(typed)
  if (span) {
    const length = Number(span[1]) * UNIT[span[2]!]!
    return length >= UNIT.m! && length <= MAX_AHEAD ? { until: now + length } : undefined
  }
  const [word, ...rest] = typed.split(" ")
  const said = rest.join(" ").replace(/^at /, "")
  const clock = said ? clockOf(said) : MORNING
  if (word === "tomorrow") return clock && { until: at(now, 1, clock) }
  const day = word!.length >= 3 ? DAYS.findIndex((name) => name.startsWith(word!)) : -1
  if (day >= 0) {
    if (!clock) return undefined
    const ahead = (day - new Date(now).getDay() + 7) % 7
    // Today's own name is today only with an hour that is still to come.
    return { until: at(now, ahead || (said && at(now, 0, clock) > now ? 0 : 7), clock) }
  }
  const alone = clockOf(typed)
  if (!alone) return undefined
  return { until: at(now, at(now, 0, alone) > now ? 0 : 1, alone) }
}

/** `9:00 AM`, `tomorrow 9:00 AM`, `Mon 9:00 AM` within the week, `Oct 9 9:00 AM` after it. */
export function snoozeLabel(until: number | null, now: number): string {
  if (until === null) return "until you bring it back"
  const [date, today] = [new Date(until), new Date(now)]
  const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / UNIT.d!)
  const name = DAYS[date.getDay()]!
  const lead = days <= 0 ? "" : days === 1 ? "tomorrow " : days < 7 ? `${name[0]!.toUpperCase()}${name.slice(1, 3)} ` : `${shortDay(date)} `
  return `${lead}${clockTime(date)}`
}

export type SnoozeChoice = { label: string; until: number | null }
/** What the window offers before anything is typed. */
export function snoozeChoices(now: number): SnoozeChoice[] {
  return [["In 1 hour", "1h"], ["In 3 hours", "3h"], ["Tomorrow", "tomorrow"], ["Monday", "monday"], ["No hour", "someday"]].flatMap(([label, text]) => {
    const read = parseSnooze(text!, now)
    return read ? [{ label: label!, until: read.until }] : []
  })
}
