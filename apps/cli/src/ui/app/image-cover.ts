import type { ImagePlacement } from "../image-layer"

/** A card, picker or palette on the screen, in screen cells. */
export type CoverRect = { top: number; left: number; height: number; width: number }

/** The cells a card's rows take: its top left corner and the widest row (`measure` gives a row's width). */
export function coverOf<Row>({ rows, top, left, measure }: { rows: readonly Row[]; top: number; left: number; measure: (row: Row) => number }): CoverRect {
  return { top, left, height: rows.length, width: rows.reduce((widest, row) => Math.max(widest, measure(row)), 0) }
}

/** Pictures draw above the text, so a picture under a card would show through it: only the ones the cards do not touch stay. */
export function uncovered(placements: readonly ImagePlacement[], covers: readonly CoverRect[]): ImagePlacement[] {
  if (covers.length === 0) return [...placements]
  return placements.filter((placement) => covers.every((cover) =>
    placement.row + placement.rows <= cover.top || cover.top + cover.height <= placement.row || placement.col + placement.cols <= cover.left || cover.left + cover.width <= placement.col))
}
