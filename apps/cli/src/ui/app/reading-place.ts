import type { ItemId } from "@mendcode/protocol"
import type { ViewLine } from "../../view/transcript"

/** A row of a block by what it says, not by its number: rows wrap elsewhere at another width, the text above them stays the same. */
export type TextPlace = {
  /** Letters and digits of the block above the row's text (box lines, bullets and blanks change with the width). */
  before: number
  /** Letters and digits of the whole block when it was read. */
  total: number
  /** Rows without text between the row and the text `before` counts to; from the block's end when none follows. */
  lead: number
}

type Row = Pick<ViewLine, "text"> & { kind?: ViewLine["kind"] }

const letters = (line: Row) => line.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0

/** What the block says at `row`. */
export function textPlace(lines: readonly Row[], row: number): TextPlace {
  const sizes = lines.map(letters)
  const at = Math.min(Math.max(0, row), lines.length)
  let text = at
  while (text < sizes.length && sizes[text] === 0) text++
  const sum = (to: number) => sizes.slice(0, to).reduce((total, size) => total + size, 0)
  return { before: sum(text), total: sum(sizes.length), lead: text - at }
}

/** The row of the same block, laid out again, that holds `place`. */
export function rowOfText(lines: readonly Row[], place: TextPlace): number {
  const sizes = lines.map(letters)
  const total = sizes.reduce((sum, size) => sum + size, 0)
  // Rows cut to the width (a tool's card, a table) say more or less at another one: the place is followed in proportion. A message that
  // says more has grown at its end, and what is above the place is the same.
  const grew = total > place.total && lines[0]?.kind !== "tool_call"
  const target = grew || total === place.total || place.total === 0 ? place.before : Math.round((place.before * total) / place.total)
  let seen = 0
  let text = 0
  while (text < sizes.length && (sizes[text] === 0 || seen + sizes[text]! <= target)) seen += sizes[text++]!
  let row = text
  while (row > 0 && text - row < place.lead && sizes[row - 1] === 0) row--
  return row
}

type Source = {
  blockLines(itemId: ItemId, width: number): readonly Row[]
  offsetForAnchor(anchor: { itemId: ItemId; row: number; screenRow: number }, width: number, height: number): number | undefined
}

type FirstRow = { itemId: ItemId; row: number; screenRow: number }

/** The size a frame of the chat is laid out for: the text's columns and the window's rows. */
export type ReadingSize = { width: number; windowHeight: number }

/**
 * Keeps the text a reader has on the first row there while the window changes size. The scroll is rows above the bottom, and at another
 * width the same number is another place of the chat. The place is read once, from the last frame before the drag, and every size of
 * the drag is reckoned from it, so rounding to whole rows never adds up and dragging back shows the same rows. Output that arrives below
 * changes the scroll but not the first row, and keeps the place; only the reader's own scrolling takes a new one.
 */
export function createReadingPlace() {
  let place: (ReadingSize & { key: string; itemId: ItemId; row: number; screenRow: number; offset: number; text?: TextPlace; first: FirstRow }) | undefined
  return {
    /** Whether the window changed since the reader's place was noted, and the scroll has to be found again. */
    moved({ key, offset, follow, width, windowHeight }: ReadingSize & { key: string; offset: number; follow: boolean }) {
      if (!place || place.key !== key || (follow && offset !== place.offset)) return false
      return place.width !== width || place.windowHeight !== windowHeight
    },
    /** The scroll that puts the reader's text back on its row, in a body of `height` rows. */
    offset(source: Source, width: number, height: number): number | undefined {
      if (!place) return undefined
      place.text ??= textPlace(source.blockLines(place.itemId, place.width), place.row)
      return source.offsetForAnchor({ itemId: place.itemId, row: rowOfText(source.blockLines(place.itemId, width), place.text), screenRow: place.screenRow }, width, height)
    },
    /** A frame was laid out. `moved` keeps the text the drag started from; otherwise the first row on screen is the place, or none at the bottom. */
    note({ key, offset, follow, width, windowHeight, moved, visible }: ReadingSize & { key: string; offset: number; follow: boolean; moved: boolean; visible: readonly ViewLine[] }) {
      if (follow && !moved) {
        place = undefined
        return
      }
      const screenRow = visible.findIndex((line) => line.itemId !== undefined && line.row !== undefined)
      const line = visible[screenRow]
      const first = line ? { itemId: line.itemId!, row: line.row!, screenRow } : undefined
      const still = place && first && place.key === key && place.first.itemId === first.itemId && place.first.row === first.row && place.first.screenRow === screenRow
      if (place && (moved || still)) {
        Object.assign(place, { width, windowHeight, offset, ...(first ? { first } : {}) })
        return
      }
      place = first ? { key, ...first, first, offset, width, windowHeight } : undefined
    },
  }
}
