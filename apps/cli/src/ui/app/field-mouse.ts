import { FIELD, graphemes, offsetAtColumn, rowIndexAt, type Editor } from "../../view/editor"
import { scrollWindow } from "../../view/prompt-window"
import { textWidth } from "../../view/wrap"
import { mouseEvent, wordSpan, type Point } from "../selection"
import type { AppContext } from "./context"
import { AUTOSCROLL_MAX_ROWS, AUTOSCROLL_MS, DOUBLE_CLICK_MS } from "./mouse-selection"

/**
 * The mouse and `ctrl+c` in every editable box that is not the prompt (the Scratchpad, a commit message, a plan's comments, the side
 * chat's field…): a press puts the cursor, a drag selects, a double click takes a word and a triple click a line, and what is copied is
 * the editor's own text, never the rows it was wrapped into. The boxes are found in the last frame by their spans' marks (`markField`),
 * so nothing is tracked while the mouse is still.
 */

/** A drag past the end of a one-row field moves its text by at most this many characters a step. */
const AUTOSCROLL_MAX_CELLS = 8

/** `shown`: the screen rows a press counts on, when the card that holds the box shows only some of its rows. `block`: the row that draws the cursor as a cell of its own. */
type Box = { editor: Editor; top: number; left: number; rows: number; width: number; line: boolean; shown?: { from: number; to: number }; block?: number }
/** A cell of a box as text: the grapheme offset under it, whether there is one there, and the row it is on (its text, first offset and cell). */
type Spot = { at: number; over: boolean; text: string; start: number; col: number; row: number }

const cells = (chars: readonly string[]) => textWidth(chars.join(""))
const inside = (box: Box, point: Point) => {
  const { from, to } = box.shown ?? { from: box.top, to: box.top + box.rows }
  return point.row >= from && point.row < to && point.col >= box.left && point.col < box.left + box.width + (point.row === box.block ? 1 : 0)
}

/** How many of `chars` start before cell `col`. */
function charsBefore(chars: readonly string[], col: number): number {
  let at = 0
  for (let used = 0; at < chars.length && used < col; at++) used += textWidth(chars[at]!)
  return at
}

export function createFieldMouse(ctx: AppContext, focus: (editor: Editor) => void) {
  const { state, requestFrame } = ctx
  let drag: { box: Box; anchor: Spot; from: Point; pointer: Point; clicks: number; moved: boolean } | undefined
  let lastPress: { at: number; point: Point; count: number } | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  /** The boxes of the last frame that show some text. */
  function boxes(): Box[] {
    const found = new Map<Editor, Box>()
    state.drawnRows?.forEach((row, y) => {
      if (!row.some((span) => span[FIELD])) return
      let left = 0
      for (const span of row) {
        const mark = span[FIELD]
        const known = mark && found.get(mark.editor)
        if (known?.shown) known.shown.to = y + 1
        if (mark && !known) found.set(mark.editor, { editor: mark.editor, top: y - mark.row, left, rows: mark.rows, width: mark.width, line: mark.line === true, ...(mark.cut ? { shown: { from: y, to: y + 1 } } : {}) })
        if (mark?.block) found.get(mark.editor)!.block = y
        left += textWidth(span.text)
      }
    })
    return [...found.values()]
  }

  /** The text at screen `point`, the nearest cell of the box when it is outside. */
  function spotAt(box: Box, point: Point, pressed = false): Spot {
    const { editor } = box
    const chars = graphemes(editor.text)
    let col = Math.max(0, Math.min(box.width - (pressed && point.row === box.block ? 0 : 1), point.col - box.left))
    if (box.line) {
      col += cells(chars.slice(0, editor.view?.top ?? 0))
      let at = 0
      for (let used = 0; at < chars.length && used + textWidth(chars[at]!) <= col; at++) used += textWidth(chars[at]!)
      return { at, over: at < chars.length, text: chars.join(""), start: 0, col, row: 0 }
    }
    const rows = editor.visualLines()
    const row = Math.max(0, Math.min(rows.length - 1, (editor.view?.top ?? 0) + Math.max(0, Math.min(box.rows - 1, point.row - box.top))))
    const { text, start, end } = rows[row]!
    // A box that draws its cursor as a block has the rest of that row one cell to the right, until something is selected.
    if (pressed && state.drawnRows?.[box.top + row - (editor.view?.top ?? 0)]?.some((span) => span[FIELD]?.editor === editor && span[FIELD].block) && rowIndexAt(rows, editor.cursorOffset) === row && col > cells(chars.slice(start, editor.cursorOffset))) col--
    const at = offsetAtColumn({ rows, chars, index: row, column: col })
    return { at, over: at < end, text, start, col, row }
  }

  /** The box keeps the rows it shows although the cursor moved: only the wheel, a drag past its edge or a key scrolls it. */
  function holdView(editor: Editor) {
    if (editor.view) editor.view = { ...editor.view, cursor: editor.cursorOffset }
  }

  function selectTo(at: number, over: boolean) {
    if (!drag) return
    const { box: { editor }, anchor } = drag
    const back = at < anchor.at
    const from = back && anchor.over ? anchor.at + 1 : anchor.at
    const to = !back && over ? at + 1 : at
    if (from === to) editor.moveTo(to)
    else editor.select(from, to)
    drag.moved = true
    holdView(editor)
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = undefined
  }

  /** One step of a drag held past the box's edge; false when there is no more text that way. */
  function pastEdge(): boolean {
    if (!drag) return false
    const { box, pointer } = drag
    const { editor } = box
    const size = graphemes(editor.text).length
    if (box.line) {
      const left = pointer.col < box.left
      const step = Math.min(AUTOSCROLL_MAX_CELLS, left ? box.left - pointer.col : pointer.col - (box.left + box.width - 1))
      const to = left ? Math.max(0, (editor.view?.top ?? 0) - step) : Math.min(size, spotAt(box, pointer).at + step)
      selectTo(to, false)
      return left ? to > 0 : to < size
    }
    const up = pointer.row < box.top
    const distance = up ? box.top - pointer.row : pointer.row - (box.top + box.rows - 1)
    const view = editor.view
    if (view) editor.view = scrollWindow(view, (up ? -1 : 1) * Math.min(AUTOSCROLL_MAX_ROWS, distance))
    const more = !!editor.view && (up ? editor.view.top > 0 : editor.view.top + editor.view.rows < editor.view.total)
    if (!more) selectTo(up ? 0 : size, false)
    else {
      const spot = spotAt(box, pointer)
      selectTo(spot.at, spot.over)
    }
    return more
  }

  function follow() {
    if (!drag) return stop()
    const { box, pointer } = drag
    const out = box.line ? pointer.col < box.left || pointer.col >= box.left + box.width : pointer.row < box.top || pointer.row >= box.top + box.rows
    if (!out) {
      stop()
      const spot = spotAt(box, pointer)
      selectTo(spot.at, spot.over)
    } else if (!pastEdge()) stop()
    else if (!timer) {
      timer = setInterval(follow, AUTOSCROLL_MS)
      timer.unref?.()
    }
    requestFrame()
  }

  /** Copies what is selected in `editor`; the cursor goes to `at`, or stays. */
  function copyFrom(editor: Editor, at = editor.cursorOffset) {
    const text = editor.selectedText
    editor.moveTo(at)
    holdView(editor)
    if (text) ctx.copyText(text, `${text.length} chars`)
    requestFrame()
  }

  function press(box: Box, point: Point, shift = false) {
    stop()
    const now = ctx.now()
    const again = lastPress && lastPress.point.row === point.row && lastPress.point.col === point.col && now - lastPress.at <= DOUBLE_CLICK_MS && lastPress.count < 3
    lastPress = { at: now, point, count: again ? lastPress!.count + 1 : 1 }
    // What is selected here replaces a selection kept anywhere else, so ctrl+c copies what was chosen last.
    state.selection = undefined
    for (const { editor } of boxes()) {
      if (editor === box.editor || !editor.selection) continue
      editor.moveTo(editor.cursorOffset)
      holdView(editor)
    }
    const anchor = spotAt(box, point, true)
    box.editor.moveTo(anchor.at, shift)
    holdView(box.editor)
    drag = shift ? undefined : { box, anchor, from: point, pointer: point, clicks: lastPress.count, moved: false }
    requestFrame()
  }

  /** The word (two clicks) or the whole line, however it wraps (three), where the press landed. */
  function pick({ box: { editor, line }, anchor, clicks }: NonNullable<typeof drag>) {
    if (clicks === 2) {
      const span = wordSpan(anchor.text, anchor.col)
      const chars = graphemes(anchor.text)
      return span ? { from: anchor.start + charsBefore(chars, span[0]), to: anchor.start + charsBefore(chars, span[1]) } : undefined
    }
    if (line) return { from: 0, to: graphemes(editor.text).length }
    const rows = editor.visualLines()
    let first = anchor.row
    let last = anchor.row
    while (first > 0 && rows[first - 1]!.end === rows[first]!.start) first--
    while (last < rows.length - 1 && rows[last]!.end === rows[last + 1]!.start) last++
    return { from: rows[first]!.start, to: rows[last]!.end }
  }

  /** One mouse report; `wheel` is the rows it scrolls when it is one. True when a box used it. */
  function onMouse(key: string, wheel: number | undefined): boolean {
    if (wheel !== undefined) {
      const at = /^\x1b\[<\d+;(\d+);(\d+)M$/.exec(key)
      const point = at ? { col: Number(at[1]) - 1, row: Number(at[2]) - 1 } : undefined
      const box = point && boxes().find((one) => inside(one, point))
      const view = box?.editor.view
      if (!box || box.line || !view || view.total <= view.rows) return false
      box.editor.view = scrollWindow(view, wheel)
      if (drag?.box.editor === box.editor) follow()
      requestFrame()
      return true
    }
    const event = mouseEvent(key)
    if (!event) return false
    if (event.kind === "press") {
      drag = undefined
      const box = boxes().find((one) => inside(one, event.point))
      if (!box) return false
      focus(box.editor)
      press(box, event.point, event.shift === true)
      return true
    }
    if (!drag) return false
    if (event.kind === "drag") {
      if (!drag.moved && event.point.row === drag.from.row && event.point.col === drag.from.col) return true
      drag.pointer = event.point
      follow()
      return true
    }
    stop()
    const done = drag
    drag = undefined
    if (!done.moved) {
      const picked = done.clicks > 1 ? pick(done) : undefined
      if (!picked || picked.to <= picked.from) return true
      done.box.editor.select(picked.from, picked.to)
      holdView(done.box.editor)
    }
    if (state.tuiProfile.copyOnSelect) copyFrom(done.box.editor, done.anchor.at)
    else requestFrame()
    return true
  }

  /** Any key but the mouse: it ends a drag, and ctrl+c copies what is selected in a box on screen. True when the key was used. */
  function onKey(key: string): boolean {
    drag = undefined
    stop()
    if (key !== "\x03" || state.selection?.moved) return false
    // The box that has the keyboard first: another one may still show what was selected in it before.
    const chosen = boxes().filter((one) => one.editor.selection)
    const box = chosen.find((one) => state.editingScratch && one.editor === ctx.scratchEditor) ?? chosen[0]
    if (!box) return false
    copyFrom(box.editor)
    return true
  }

  /** A press on a box that was drawn without the keyboard (its text from row `first`): it takes the drag from here on. */
  function open(box: Omit<Box, "line">, first: number, point: Point) {
    box.editor.setVisualWidth(box.width)
    box.editor.view = { top: first, cursor: box.editor.cursorOffset, rows: box.rows, total: box.editor.visualLines().length }
    press({ ...box, line: false }, point)
  }

  return { onMouse, onKey, open }
}
