import { hostCellPixels, terminalPixels } from "./terminal-pixels"
import { backgroundPaint, createTerminalMode, MODE_SUBSCRIBE, MODE_UNSUBSCRIBE, paintSequence } from "./terminal-mode"
import { createTerminalFocus, FOCUS_SUBSCRIBE, FOCUS_UNSUBSCRIBE } from "./terminal-focus"
import { createKeyboardProtocol, translateKey } from "./keyboard-protocol"
import { createInlineRegion } from "./inline-region"
import type { CellPixels } from "../pets/frames"
import { cells, takeCells } from "../view/wrap"
import { createMemoryGovernor, framesPerCollection } from "./memory-governor"
import type { ImageLayer, ImagePlacement } from "./image-layer"
import { activeTheme, colorDepth, colorOverrides, sgr, type Line, type Theme } from "./theme"
import { HYPERLINK_CLOSE, hyperlinkOpen, hyperlinksAllowed, safeLink } from "./hyperlink"

/** A row as the escape string to write, plus how many cells it fills (≤ width; escapes and controls never pass). */
function encode(line: Line, width: number, depth: "truecolor" | "256", links = false) {
  let out = ""
  let used = 0
  for (const span of line) {
    const taken = takeCells(span.text, width - used)
    const text = taken.text
    used += taken.width
    if (!text) continue
    const style = sgr(span, depth)
    const body = style ? `${style}${text}\x1b[0m` : text
    const link = links ? safeLink(span.link) : undefined
    out += link ? `${hyperlinkOpen(link)}${body}${HYPERLINK_CLOSE}` : body
    if (used >= width) break
  }
  return { out, used }
}

/** Whether two rows hold the same spans: the same text and the same style keys and values, in the same order. */
export function sameSpans(a: Line, b: Line): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! as Record<string, unknown>
    const y = b[i]! as Record<string, unknown>
    if (x === y) continue
    let keys = 0
    for (const key in x) {
      if (x[key] !== y[key]) return false
      keys++
    }
    for (const _ in y) keys--
    if (keys !== 0) return false
  }
  return true
}

/** Synchronized output (DEC mode 2026): the terminal shows the whole frame at once; terminals without it ignore it. */
const SYNC_START = "\x1b[?2026h"
const SYNC_END = "\x1b[?2026l"

/**
 * Differential terminal renderer (T10a decision B): keeps the previous frame and rewrites only rows
 * that changed. Draws only when asked; it owns no timers.
 */
export function createScreen(
  output: { write(data: string): unknown; columns?: number; rows?: number; isTTY?: boolean },
  env: Record<string, string | undefined> = process.env,
  options: { images?: ImageLayer; cellPixels?: CellPixels; /** How long the terminal's cell-size report is awaited before the default is used (150 ms). */ cellReportMs?: number; inline?: boolean; mouse?: boolean; keyboard?: boolean; collectGarbage?: () => void; /** This process replaced one that left its frame on the alternate screen (`/restart`): the first frame paints over it instead of clearing. */ keepFrame?: boolean } = {},
) {
  // Frame-driven collection (memory-governor.ts); tests pass `collectGarbage` to watch the schedule.
  // An explicit MENDCODE_GC_FRAMES sets the whole cadence, start-up frames included.
  const governor = createMemoryGovernor({ every: framesPerCollection(env), ...(env.MENDCODE_GC_FRAMES === undefined ? {} : { startupFrames: 0 }), ...(options.collectGarbage ? { collect: options.collectGarbage } : {}) })
  let previous: string[] = []
  /** A copy of the spans each row of `previous` was encoded from, at its width; trusted only while `previous` holds that row. */
  let drawnRows: Array<{ line: Line; width: number } | undefined> = []
  let drawnLook: Theme | undefined
  let drawnColors: ReturnType<typeof colorOverrides> | undefined
  let drawnLinks = false
  let held: Line[] | undefined
  // Inline mode (--no-alt-screen): the chat lives in a region at the bottom of the normal screen and finished output
  // scrolls into the terminal's own scrollback. Pages and overlays borrow the alternate screen while they are open.
  const inline = options.inline === true
  let keepFrame = options.keepFrame === true && !inline
  const region = createInlineRegion()
  let alt = !inline
  let size = { width: output.columns ?? 80, height: output.rows ?? 24 }
  /** The size changed since the last frame: the next one writes every row over what the terminal still shows. */
  let resized = false
  /** The last frame carried images: only then does a layer that cannot place them again need the screen erased. */
  let pictured = false
  /** Erases an inline region the terminal rearranged, written with the frame that draws it again. */
  let regionErase = ""
  const geometry = terminalPixels({ size: () => size, write: (data) => output.write(data), tty: output.isTTY === true, host: hostCellPixels(env, options.cellPixels), ...(options.cellReportMs !== undefined ? { timeoutMs: options.cellReportMs } : {}) })
  // Optional graphics layer, drawn above the text after the row diff.
  let images = inline ? undefined : options.images
  images?.setSize?.(size.width, size.height)
  // Kitty and Ghostty keep images when text is rewritten; MENDCODE_IMAGES_REPLACE=rows re-places an image whose rows changed, for unverified terminals.
  const replaceOnRows = env.MENDCODE_IMAGES_REPLACE === "rows"
  const noRows: ReadonlySet<number> = new Set()
  const depth = colorDepth(env)
  // OSC 8 hyperlinks on spans that carry a `link`; the app turns them off with the `hyperlinks` setting.
  const linksAllowed = hyperlinksAllowed(env)
  let links = linksAllowed
  // Button + SGR mouse reporting for wheel scroll. MENDCODE_MOUSE=0 keeps native click-drag selection
  // (most terminals still allow selecting with shift/option held while reporting is on).
  // Screen-reader mode passes `mouse: false`: reporting would swallow the terminal's own selection and cursor review.
  const mouse = options.mouse !== false && env.MENDCODE_MOUSE !== "0"
  // Presses (1000), drags (1002), then every move (1003): each replaces the one before, so a terminal keeps the last it knows.
  // Termux on Android knows only the first two: asked for 1003 alone, it sent no taps.
  const mouseOn = mouse ? "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h" : ""
  const mouseOff = mouse ? "\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l" : ""

  // The window title (OSC 2): the shell's title is pushed on enter and popped on leave (xterm title stack).
  // MENDCODE_TERMINAL_TITLE=0 leaves it alone.
  const titles = env.MENDCODE_TERMINAL_TITLE !== "0"
  let title = ""
  let cursorShape: "default" | "bar" | "block" = "default"

  // The terminal's light/dark mode (the `system` theme and the theme's background): asked for on request (the full-screen
  // chat asks as it starts), never on entering, so a prompt that does not read it never receives the reply.
  // MENDCODE_TERMINAL_MODE=0 never asks.
  const terminalMode = createTerminalMode(env)
  const modeAllowed = env.MENDCODE_TERMINAL_MODE !== "0" && output.isTTY === true
  let modeSubscribed = false

  // The theme's background behind every cell (terminal-mode.ts `backgroundPaint`): set once as the terminal's default
  // colours (OSC 10/11/12), so the rows' SGR stays what it was and erased or unwritten cells take it too. Only on the
  // alternate screen: inline output stays in the scrollback, where the terminal's colours come back. Re-decided when the
  // theme or the terminal's answer changes; the terminal's own colours go back on leaving.
  // Painting saves the colours the terminal answered with; unpainting sets those exact ones back (terminal-mode.ts `restore`).
  let painted: string | undefined
  let paintInputs: { theme: Theme; mode: string | undefined; answered: boolean } | undefined
  function paintChange(): string {
    const theme = activeTheme()
    if (paintInputs && paintInputs.theme === theme && paintInputs.mode === terminalMode.mode && paintInputs.answered === terminalMode.answered) return ""
    paintInputs = { theme, mode: terminalMode.mode, answered: terminalMode.answered }
    const paint = backgroundPaint({ theme, mode: terminalMode.mode, answered: terminalMode.answered })
    if (!paint) return unpaint()
    const next = paintSequence(paint)
    if (next === painted) return ""
    if (painted === undefined) terminalMode.hold()
    painted = next
    return next
  }
  function unpaint(): string {
    if (painted === undefined) return ""
    painted = undefined
    return terminalMode.restore()
  }
  function paintRestore(): string {
    paintInputs = undefined
    return unpaint()
  }

  // Window focus (DEC 1004), asked for while the screen is entered so notifications can wait for the user to look away.
  // MENDCODE_FOCUS_EVENTS=0 never asks; terminals that do not know the mode ignore it and the focus stays unknown.
  const focus = createTerminalFocus()
  const focusAllowed = env.MENDCODE_FOCUS_EVENTS !== "0" && output.isTTY === true
  const focusOn = focusAllowed ? FOCUS_SUBSCRIBE : ""
  const focusOff = focusAllowed ? FOCUS_UNSUBSCRIBE : ""

  // The kitty keyboard protocol (keyboard-protocol.ts): the caller decides (`keyboard`: a Mac, the setting on); MENDCODE_KEY_PROTOCOL=0 never asks.
  // The terminal is asked on entering and the flags are pushed only after it answers; leaving, suspending and the process exit pop them.
  const keyboard = createKeyboardProtocol({ write: (data) => output.write(data), enabled: options.keyboard === true && env.MENDCODE_KEY_PROTOCOL !== "0" && output.isTTY === true })
  let entered = false
  // After `leave` the terminal is someone else's (the shell, an editor) until `enter`: a frame asked for meanwhile (a timer, a late event
  // while the process finishes closing) must not reach it, or its text and images stay on the shell's screen.
  let left = false
  let altKeyboard = false

  return {
    get cellPixels() { return geometry.value },
    resolveCellPixels(host?: CellPixels) { return geometry.resolve(host) },
    consumeTerminalInput(data: string) { return terminalMode.consume(geometry.consume(focus.consume(keyboard.consume(data)))) },
    /** A key arrived: the frame collection due now waits until the keys rest (memory-governor.ts). */
    noteInput() { governor.noteInput() },
    get keyboard() { return keyboard },
    /** One key as the sequence the app binds: with the keyboard protocol on, a `CSI u` key becomes `a`, `\r`, `\x03` or `\x1bq`; otherwise the key unchanged. */
    translateKey(seq: string, altBound?: (seq: string) => boolean) { return keyboard.translate(seq, altBound) },
    /** The same for raw input that is not split into keys (the crash screen reads single keys). */
    translateKeys(data: string) { return keyboard.active ? data.replace(/\x1b\[[\d:;]*u/g, (seq) => translateKey(seq)) : data },
    /** The setting changed: the protocol is popped, or asked for when the screen is entered. */
    setKeyboard(on: boolean) { keyboard.setEnabled(on && env.MENDCODE_KEY_PROTOCOL !== "0" && output.isTTY === true, entered) },
    /** The flags go back before the process ends by any path (the exit handler calls it; leaving the screen already did). */
    releaseKeyboard() {
      const pop = keyboard.release()
      if (pop) output.write(pop)
    },
    get terminalMode() { return terminalMode },
    get focus() { return focus },
    /** Asks the terminal for its mode and for later changes; the answers arrive through `consumeTerminalInput`. */
    requestTerminalMode() {
      if (!modeAllowed || modeSubscribed || left) return
      modeSubscribed = true
      output.write(MODE_SUBSCRIBE)
    },
    get size() {
      return size
    },
    get imageProtocol() {
      return images?.protocol ?? "off"
    },
    /** Switching protocols first overwrites old placements, then forces text to be restored next frame. */
    setImages(next?: ImageLayer) {
      const clear = images?.clearAll()
      if (clear && !left) output.write(clear)
      images = inline ? undefined : next
      images?.setSize?.(size.width, size.height)
      previous = []
    },
    /** Turns OSC 8 links on or off (the `hyperlinks` setting); `MENDCODE_HYPERLINKS=0` keeps them off. The next draw repaints every row. */
    setHyperlinks(on: boolean) {
      const next = on && linksAllowed
      if (next === links) return
      links = next
      previous = []
    },
    /** True when the chat runs without the alternate screen (`--no-alt-screen`). */
    get inline() { return inline },
    /** Inline mode only: shows a page or an overlay on the alternate screen, or goes back to the inline region. */
    fullscreen(on: boolean) {
      if (!inline || on === alt || held || left) return
      alt = on
      previous = []
      // The alternate screen keeps its own flag stack: the keys of a page there use the protocol too, and the flags come off before it is left.
      const push = on ? keyboard.alternate(true) : ""
      const pop = !on && altKeyboard ? keyboard.alternate(false) : ""
      altKeyboard = push !== ""
      output.write(on ? `\x1b[?1049h${push}${mouseOn}\x1b[2J` : `${mouseOff}${pop}\x1b[?1049l`)
    },
    enter() {
      images?.invalidate()
      entered = true
      left = false
      if (inline) output.write(`${titles ? "\x1b[22;0t" : ""}\x1b[?25l\x1b[?2004h${focusOn}`)
      // After `/restart` the shell's title is still on the stack under the previous process's, which stays shown until this one sets its own.
      else output.write(`\x1b[?1049h${titles && !keepFrame ? "\x1b[22;0t" : ""}\x1b[?25l\x1b[?2004h${focusOn}${mouseOn}${keepFrame ? "" : "\x1b[2J"}`)
      keepFrame = false
      // Back from the shell or an editor (leaving turned the reports off and put the terminal's colours back): asked again, as it may have changed meanwhile.
      if (modeSubscribed && modeAllowed) output.write(MODE_SUBSCRIBE)
      keyboard.ask()
    },
    /**
     * `handOver`: the process is about to be replaced by one that enters again at once (`/restart`): the modes are
     * reset, but the alternate screen and its frame stay, so nothing flashes between the two.
     */
    leave(handOver = false) {
      // Leaving twice (two quick exits, then the process's exit handler) must not pop modes the shell pushed or print over it.
      if (left) return
      entered = false
      left = true
      governor.dispose()
      geometry.stop()
      const altPop = altKeyboard ? keyboard.alternate(false) : ""
      altKeyboard = false
      // Our images go before the alternate screen is left so none stays on the screen we return to.
      // Handing over, the title stays (no flash of the shell's in the tab): the next process takes over its place on the title stack.
      const closing = `\x1b[0m${paintRestore()}${cursorShape === "default" ? "" : "\x1b[0 q"}${keyboard.release()}${mouseOff}${modeSubscribed ? MODE_UNSUBSCRIBE : ""}${focusOff}\x1b[?2004l\x1b[?25h${titles && title && !(handOver && !inline) ? "\x1b[23;0t" : ""}${images?.clearAll() ?? ""}`
      if (!inline) return void output.write(handOver ? `${closing}\x1b[?25l` : `${closing}\x1b[?1049l`)
      // The prompt and footer go; the history stays in the scrollback and the shell continues under it.
      if (alt) { alt = false; previous = []; output.write(`${mouseOff}${altPop}\x1b[?1049l`) }
      output.write(`${regionErase || region.clear()}${closing}`)
      regionErase = ""
    },
    /**
     * A message over the whole screen (the crash screen): the app's own frames are replaced by `rows` until `release`,
     * and an inline chat borrows the alternate screen for it. Cursor and images are hidden meanwhile.
     */
    hold(rows: Line[]) {
      if (left) return
      if (!held && inline && !alt) {
        alt = true
        output.write(`\x1b[?1049h${mouseOn}\x1b[2J`)
      }
      held = rows
      previous = []
      this.draw(rows)
    },
    release() {
      if (!held) return
      held = undefined
      previous = []
      images?.invalidate()
    },
    get held() { return held !== undefined },
    /** The terminal cursor's shape (DECSCUSR), written only when it changes; vim mode uses a block outside insert mode. */
    setCursorShape(shape: "default" | "bar" | "block") {
      if (shape === cursorShape || left) return
      cursorShape = shape
      output.write(shape === "block" ? "\x1b[2 q" : shape === "bar" ? "\x1b[6 q" : "\x1b[0 q")
    },
    /** Sets the window title when it changed; control characters are dropped and it is capped at 80 cells. */
    setTitle(next: string) {
      if (!titles || left) return
      const clean = [...cells(next.replace(/[\x00-\x1f\x7f]/g, " "))].map((cell) => cell.text).join("").slice(0, 80)
      if (clean === title) return
      title = clean
      output.write(`\x1b]2;${clean}\x07`)
    },
    /** A control sequence outside the frame: the bell, or an OSC 52 clipboard write. It draws nothing, so the row diff stays valid. */
    write(data: string) {
      if (left) return
      output.write(data)
    },
    /** Forgets what was drawn, so the next `draw` repaints every row (after another program used the terminal). */
    invalidate() {
      previous = []
      // Another program used the terminal: whatever the region held is gone, so it starts again where the cursor is.
      if (inline && !alt) region.clear()
      regionErase = ""
      images?.invalidate()
    },
    /**
     * The terminal has a new size. Nothing is written here: while a window is dragged the last frame stays on screen until the next
     * `draw` covers it in one synchronized frame. Erasing now would leave the screen empty for as long as that frame takes to lay out.
     */
    resize(width: number, height: number) {
      // A terminal that is closing reports no size.
      if (!(width >= 1 && height >= 1)) return
      size = { width, height }
      previous = []
      resized = true
      images?.setSize?.(width, height)
      if (images?.replaceAll) images.replaceAll()
      else images?.invalidate()
      // The terminal reflows the old rows in its own way: the region is erased where it was and drawn again.
      if (inline && !left) regionErase ||= region.clear()
    },
    /**
     * Paints one frame. In inline mode `rows` is the live region (not a whole screen) and `finished` the lines that
     * became final since the last frame: they are written above the region once and never repainted.
     */
    draw(rows: Line[], cursor?: { row: number; col: number }, placements?: ImagePlacement[], finished: Line[] = []) {
      if (left) return
      if (held) {
        rows = held
        cursor = undefined
        placements = undefined
        finished = []
      }
      if (inline && !alt) {
        const done = finished.map((line) => `${encode(line, size.width, depth, links).out}`)
        const live = rows.slice(0, size.height).map((line) => {
          const encoded = encode(line, size.width, depth, links)
          return `${encoded.out}${encoded.used < size.width ? "\x1b[K" : ""}`
        })
        const erase = regionErase
        regionErase = ""
        const out = `${erase}${done.length ? region.commit(done) : ""}${region.draw(live, cursor)}`
        output.write(`${SYNC_START}${out}${SYNC_END}`)
        governor.frame()
        return out.length
      }
      const changedRows = new Set<number>()
      const wanted = placements ?? []
      const repaint = images?.repaintRows?.(wanted) ?? noRows
      // Empty unless the theme or the terminal's answer changed since the last frame.
      let out = inline ? "" : paintChange()
      const covering = resized
      resized = false
      // The window may be smaller again by the time this frame arrives: without wrapping, a row too long for it is cut instead of pushing the
      // others down. The bottom-right cell, which no row writes, may hold a character of the old size.
      if (covering) out += `\x1b[0m\x1b[?7l${pictured && !images?.replaceAll ? "\x1b[2J" : `\x1b[${size.height};${size.width}H\x1b[K`}`
      // The colours a row's names resolve to: another theme, per-role colours (`markdownColors`, a new object on every change) or link setting encodes every row again.
      const look = activeTheme()
      const colors = colorOverrides()
      if (look !== drawnLook || colors !== drawnColors || links !== drawnLinks) {
        drawnRows = []
        drawnLook = look
        drawnColors = colors
        drawnLinks = links
      }
      for (let y = 0; y < size.height; y++) {
        // The bottom-right cell is never written: some terminals scroll the screen when it is filled.
        const width = y === size.height - 1 ? size.width - 1 : size.width
        const line = rows[y] ?? []
        // A row with the same spans as the one on screen is not encoded again: most rows of a streamed frame are unchanged.
        const kept = drawnRows[y]
        if (kept && previous[y] !== undefined && kept.width === width && !repaint.has(y) && sameSpans(kept.line, line)) continue
        drawnRows[y] = { line: line.map((span) => ({ ...span })), width }
        const encoded = encode(line, width, depth, links)
        if (encoded.out !== previous[y] || repaint.has(y)) {
          // EL alone does not remove graphics in every terminal: overwrite the old image's cells, then restore text.
          if (repaint.has(y)) out += `\x1b[${y + 1};1H\x1b[0m${" ".repeat(width)}`
          // Erasing after a full row would hit the pending-wrap cell and delete the row's last character.
          out += `\x1b[${y + 1};1H${encoded.out}${encoded.used < width ? "\x1b[K" : ""}`
          previous[y] = encoded.out
          changedRows.add(y)
        }
      }
      // Uploads can be large: they go before the synchronized frame. Placements and deletions switch with the text, inside it.
      pictured = images !== undefined && wanted.length > 0
      if (images) {
        const uploads = images.uploads(wanted)
        if (uploads) output.write(uploads)
        out += images.places(wanted, replaceOnRows || images.replaceOnRows ? changedRows : noRows)
      }
      if (covering) out += "\x1b[?7h"
      out += cursor ? `\x1b[${cursor.row + 1};${cursor.col + 1}H\x1b[?25h` : "\x1b[?25l"
      output.write(`${SYNC_START}${out}${SYNC_END}`)
      governor.frame(covering)
      return out.length
    },
  }
}
export type Screen = ReturnType<typeof createScreen>
