import type { ColorName, Line, Span } from "../../ui/theme"

/** What a command printed, read for its card in the full view: `facts` go in the header, `rows` under it. */
export type CommandView = { facts: Span[]; rows: Line[] }

/**
 * One kind of command the full view knows how to read. `read` answers undefined for any other command and for an output it finds
 * nothing in; the card then shows the output as printed, as an opened card always does.
 */
export type CommandReader = {
  id: string
  read(command: string, lines: readonly string[]): CommandView | undefined
  /** It reads a command that failed too (a run with failing tests, checks that did not pass). */
  failures?: boolean
}

/** Lines of output a reader goes through: past this the plain output is as good. */
export const MAX_READ_LINES = 4000

export const span = (text: string, fg: ColorName = "text", extra: Partial<Span> = {}): Span => ({ text, fg, ...extra })
export const muted = (text: string): Span => span(text, "muted")

/** Facts side by side: `3 open · 1 draft`. */
export const joined = (facts: readonly Span[][]): Span[] => facts.flatMap((fact, at) => (at ? [muted(" · "), ...fact] : fact))
export const counted = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? word : many}`

const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g
/** Its steps, with what is quoted left out (a message can hold `&&`). */
const stepsOf = (command: string) => command.replace(QUOTED, "''").split(/&&|\|\||;|\n/).map((step) => step.trim()).filter(Boolean)

/** True when nothing in `command` but `programs` prints: other output would be mixed in with theirs. */
export function runsOnly(command: string, programs: string): boolean {
  const allowed = new RegExp(`^(?:[A-Z_]+=\\S*\\s+)*(?:${programs}|cd|export|true|echo)\\b`)
  return stepsOf(command).every((step) => allowed.test(step) && !/\|\s*(?!head|tail|cat)\S/.test(step))
}
