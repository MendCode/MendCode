import type { ColorName, Glyphs, Line, Span } from "../ui/theme"
import { onColor } from "./panel-box"
import { lineWidth } from "./wrap"

/**
 * The button row at the top of the left list (docs/sidebar.md "The button row"): every button is an icon, an optional label and a
 * count, drawn in one style, first one at the left edge and the others at the right edge. Pure drawing: which buttons exist, what
 * their icons say and what a press does is decided by the caller.
 */
export type ButtonView = {
  /** The row id the keyboard stops on and a click reports. */
  id: string
  icon: string
  /** The color of the icon while the button is neither focused nor quiet (a spinner in the primary color, a question mark in the warning one). */
  iconFg?: ColorName | undefined
  /** The words after the icon; shown while the row has room. */
  label?: string | undefined
  /** The words instead of `label` while the button is lit (the Active button names itself only when it is on). */
  litLabel?: string | undefined
  count?: number | undefined
  /** The button is on (the Active switch while the list shows only active sessions). */
  lit: boolean
}

/** Where a button was drawn: the cells from the start of the row's content. */
export type ButtonSpan = { id: string; from: number; to: number }

type Look = { picked: boolean; ascii: boolean; quiet: boolean }

/** A glyph name of the set the terminal draws with (`dot`, `ask`, `play`…), or the literal text; a literal wider than ASCII falls back to the set's dot in ASCII mode. */
export function resolveButtonIcon(icon: string, marks: Glyphs, ascii: boolean | undefined): string {
  // Only the set's own names: `__proto__` or `toString` are text like any other, never an object's built-ins.
  const named = Object.hasOwn(marks, icon) ? (marks as Record<string, unknown>)[icon] : undefined
  if (typeof named === "string") return named
  return ascii && /[^\x00-\x7f]/.test(icon) ? marks.dot : icon
}

/** One button as spans. `compact` drops the label, keeping the icon and the count. */
function drawButton(button: ButtonView, { picked, ascii, quiet }: Look, compact: boolean): Line {
  const label = compact ? undefined : button.lit ? button.litLabel ?? button.label : button.label
  const edge = (side: "[" | "]") => quiet ? "" : ascii && button.lit ? side : " "
  const style: Omit<Span, "text"> = quiet
    ? picked ? { fg: "text", bold: true, underline: true } : button.lit ? { fg: "primary", bold: true, underline: true } : { fg: "muted" }
    : picked ? { ...onColor("primary"), bold: true } : button.lit ? { bg: "element", fg: "primary", bold: true, underline: true } : { bg: "element", fg: "text", bold: true }
  const iconStyle: Omit<Span, "text"> = button.iconFg && !picked && !quiet ? { ...style, fg: button.iconFg } : style
  return [
    { text: edge("["), ...style },
    { text: button.icon, ...iconStyle },
    ...(label ? [{ text: ` ${label}`, ...style }] : []),
    ...(button.count !== undefined ? [{ text: ` ${button.count}`, ...style }] : []),
    { text: edge("]"), ...style },
  ]
}

/**
 * The row: the buttons in order, the first at the left edge and the rest at the right edge with a cell between neighbours. When they
 * do not fit, labels go first (from the last button to the first), then the last buttons themselves; a button is never cut in half.
 */
export function layoutButtons({ buttons, picked, width, ascii, quiet }: { buttons: readonly ButtonView[]; picked: string | undefined; width: number; ascii: boolean | undefined; quiet: boolean }): { line: Line; spans: ButtonSpan[] } {
  if (!buttons.length) return { line: [], spans: [] }
  let shown = [...buttons]
  const compact = new Set<string>()
  const draw = (button: ButtonView) => drawButton(button, { picked: button.id === picked, ascii: ascii === true, quiet }, compact.has(button.id))
  const total = () => shown.reduce((sum, button, index) => sum + lineWidth(draw(button)) + (index ? 1 : 0), 0)
  for (let index = shown.length - 1; index >= 0 && total() > width; index--) compact.add(shown[index]!.id)
  while (shown.length > 1 && total() > width) shown = shown.slice(0, -1)
  const drawn = shown.map(draw)
  const widths = drawn.map(lineWidth)
  const rest = widths.slice(1).reduce((sum, value) => sum + value, 0) + Math.max(0, shown.length - 2)
  const restStart = shown.length > 1 ? Math.max(widths[0]! + 1, width - rest) : 0
  const line: Line = [...drawn[0]!]
  const spans: ButtonSpan[] = [{ id: shown[0]!.id, from: 0, to: widths[0]! }]
  let col = widths[0]!
  for (let index = 1; index < shown.length; index++) {
    const start = index === 1 ? restStart : col + 1
    line.push({ text: " ".repeat(start - col) }, ...drawn[index]!)
    spans.push({ id: shown[index]!.id, from: start, to: start + widths[index]! })
    col = start + widths[index]!
  }
  return { line, spans }
}
