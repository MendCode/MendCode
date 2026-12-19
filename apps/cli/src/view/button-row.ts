import type { Line, Span } from "../ui/theme"
import { onColor } from "./panel-box"
import { textWidth } from "./wrap"

/** A button of a row; the one that is `on` (what Enter runs) is filled with the primary color. */
export type RowButton<Action> = { label: string; action: Action; on?: boolean }
/** The cells `[from, to)` of a row that run `action`. */
export type ButtonRegion<Action> = { from: number; to: number; action: Action }

/** Buttons side by side with a blank cell between them, starting at `from`: the side chat's and `/whatsnew`'s. */
export function buttonRow<Action>(list: ReadonlyArray<RowButton<Action>>, from: number): { spans: Line; regions: ButtonRegion<Action>[]; width: number } {
  const spans: Span[] = []
  const regions: ButtonRegion<Action>[] = []
  let col = from
  for (const [index, button] of list.entries()) {
    if (index) { spans.push({ text: " " }); col++ }
    const text = ` ${button.label} `
    spans.push(button.on ? { text, ...onColor("primary"), bold: true } : { text, fg: "text", bg: "element" })
    regions.push({ from: col, to: col + textWidth(text), action: button.action })
    col += textWidth(text)
  }
  return { spans, regions, width: col - from }
}
