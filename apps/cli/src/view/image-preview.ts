import type { ColorName, Line, Span } from "../ui/theme"
import { fit } from "./deck"
import { textWidth, truncateEnd } from "./wrap"

/** The card over the prompt with a pasted image before it is sent: one line of facts and, where the terminal draws pictures, the image. */
export type ImagePreviewFacts = { name: string; mime: string; width?: number; height?: number; size: string }
export type ImagePreviewCard = { rows: Line[]; top: number; left: number; /** Where the picture goes, in the same cells as `top` and `left`. */ picture?: { row: number; col: number; cols: number; rows: number } }

const CARD: ColorName = "panel"
const PADDING = 2
const LEFT = 2
/** The largest picture, in cells, and the fewest rows worth drawing one in. */
export const PREVIEW_MAX_COLS = 56
export const PREVIEW_MAX_ROWS = 14
export const PREVIEW_MIN_ROWS = 3
/** Rows of the card that are not the picture: a blank row over and under the title, and one under the picture. */
const CHROME_ROWS = 4
const MIN_WIDTH = 24

const formatOf = (mime: string) => mime.replace(/^image\//, "").replace(/\+.*$/, "").toUpperCase()

/** The room a picture has in a card that ends at row `bottom` of a chat `width` cells wide; undefined when there is none. */
export function previewRoom({ width, bottom }: { width: number; bottom: number }): { cols: number; rows: number } | undefined {
  const rows = Math.min(PREVIEW_MAX_ROWS, bottom - CHROME_ROWS)
  const cols = Math.min(PREVIEW_MAX_COLS, width - LEFT * 2 - PADDING * 2)
  return rows < PREVIEW_MIN_ROWS || cols < 6 ? undefined : { cols, rows }
}

/** The card with its last row right over `bottom`; undefined when there is no room for even its title. */
export function renderImagePreview({ facts, picture, width, bottom, separator }: { facts: ImagePreviewFacts; picture?: { cols: number; rows: number } | undefined; width: number; bottom: number; separator: string }): ImagePreviewCard | undefined {
  const most = width - LEFT * 2 - PADDING * 2
  const height = picture ? picture.rows + CHROME_ROWS : 3
  if (width < MIN_WIDTH || bottom < height) return undefined
  const detail = [formatOf(facts.mime), facts.width && facts.height ? `${facts.width}×${facts.height}` : "", facts.size].filter(Boolean).map((part) => ` ${separator} ${part}`).join("")
  const inner = Math.min(most, Math.max(picture?.cols ?? 0, textWidth(facts.name + detail)))
  const painted = (spans: Span[]): Line => [{ text: " ".repeat(PADDING), bg: CARD }, ...fit(spans, inner).map((span) => ({ ...span, bg: CARD })), { text: " ".repeat(PADDING), bg: CARD }]
  const blank = painted([])
  const title = painted([{ text: truncateEnd(facts.name, inner), fg: "accent", bold: true }, { text: truncateEnd(detail, Math.max(0, inner - textWidth(facts.name))), fg: "muted" }])
  const top = bottom - height
  return {
    rows: [blank, title, blank, ...(picture ? [...Array.from({ length: picture.rows }, () => blank), blank] : [])],
    top,
    left: LEFT,
    ...(picture ? { picture: { row: top + 3, col: LEFT + PADDING, cols: picture.cols, rows: picture.rows } } : {}),
  }
}
