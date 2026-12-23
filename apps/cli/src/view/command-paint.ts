import { activeTheme, type ColorName, type Line, type Span } from "../ui/theme"
import { carryMeta } from "./line-meta"

/** The colour a slash command that exists is written in: the theme's primary, or its accent where the primary is the colour of plain text. */
export function commandColor(): ColorName {
  const { colors } = activeTheme()
  return colors.primary.toLowerCase() === colors.text.toLowerCase() ? "accent" : "primary"
}

/** The first `end` characters of `spans` in the command's colour, bold so it also shows without colour; a selection or a chip keeps its own. */
export function paintCommand(spans: readonly Span[], end: number): Span[] {
  const color = commandColor()
  const out: Span[] = []
  let left = end
  for (const span of spans) {
    if (left <= 0 || span.fg && span.fg !== "text") out.push(span)
    else if (span.text.length <= left) out.push({ ...span, fg: color, bold: true })
    else out.push({ ...span, text: span.text.slice(0, left), fg: color, bold: true }, { ...span, text: span.text.slice(left) })
    left -= span.text.length
  }
  return out
}

/** The same over the rows of a sent message: the command is the first text that starts with its word, after the lead or the header. */
export function paintSent(rows: readonly Line[], word: string): Line[] {
  let done = false
  return rows.map((row) => {
    const at = done ? -1 : row.findIndex((span) => span.text.startsWith(word))
    if (at < 0) return row
    done = true
    return carryMeta(row, [...row.slice(0, at), ...paintCommand(row.slice(at), word.length)])
  })
}
