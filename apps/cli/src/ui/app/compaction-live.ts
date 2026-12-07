import { compactFallback } from "./compact-fallback"
import { PROMPT_MARGIN } from "../../view/prompt-chrome"
import { SPINNER_FRAMES } from "../../view/tool-card"
import { advanceArcade, arcadeField, arcadeInput, isLoaded, pickGame, preload, pressArcade, renderLiveCompaction, startArcade, stepArcade, viewArcade } from "../lazy-pages"
import type { Line } from "../theme"
import type { AppContext } from "./context"

type Scratch = { top: number; left: number; width: number; rows: number; first: number; cursor?: { row: number; col: number } }

/**
 * The panel shown above the prompt while the context is being compacted (`compactionPanel` in /customize): a framed
 * progress panel, a stats chart, an arcade of small games, the project scratchpad or one quiet line. This is its
 * controller: it loads the panel code on the first compaction, starts a random game, ticks it from the render
 * loop's frames (never from a timer of its own), owns the keyboard only while the arcade has focus, and lets go of
 * everything the moment the compaction is over. The one exception: a game that has the keys when the compaction ends
 * stays (`kept`), score and all, until Esc/q/Tab/ctrl+c closes it.
 */
export function createCompactionLive(ctx: AppContext, actions: { editScratch(): Promise<void>; endScratchEdit(): void; ensureScratch(): Promise<void> }) {
  const { input, state, random, editor, requestFrame } = ctx
  const live = state.compactionLive
  /** The width and rows the last frame offered, so `n` can start the next game on the same field. */
  let fitted = { width: 0, room: 0 }
  let arcadeShown = false
  let wasCompacting = false

  const mode = () => (state.mode === "minimal" ? "quiet" : state.tuiProfile.compactionPanel)
  const compacting = () => state.page === "chat" && state.transcript.foreground === "compacting"
  /** A game with the keys counts as kept from the moment the compaction ends, before the next frame's `sync` records it. */
  const playing = () => live.kept || ((live.focused || live.stay) && live.session !== undefined && arcadeShown)
  const visible = () => state.page === "chat" && (state.transcript.foreground === "compacting" || playing())
  const moduleName = () => (mode() === "arcade" ? "compactionArcade" : "compactionLive")

  function rememberBest() {
    const session = live.session
    if (session) live.best[session.definition.id] = Math.max(live.best[session.definition.id] ?? 0, session.instance.best)
  }

  function startGame(avoid?: string) {
    rememberBest()
    live.session = undefined
    const definition = pickGame(random, avoid)
    const field = arcadeField(definition, fitted.width, fitted.room)
    if (field) live.session = startArcade({ definition, ...field, random, best: live.best[definition.id] ?? 0, now: performance.now() })
  }

  /** Lets go of the game, the keyboard and the scratchpad editor the panel was holding. */
  function stop() {
    rememberBest()
    live.session = undefined
    live.focused = false
    live.kept = false
    live.stay = false
    live.area = undefined
    arcadeShown = false
    if (live.scratchPanel) {
      live.scratchPanel = false
      if (state.editingScratch && !state.dockOpen) actions.endScratchEdit()
    }
  }

  /** Once per frame before drawing: loads the panel code, and plays the frames since the last one while the arcade has focus. */
  function sync() {
    const now = compacting()
    // A game left with Esc stays for the compaction it was left in; a new compaction starts clean.
    if (now && !wasCompacting) live.stay = false
    wasCompacting = now
    if (now) live.kept = false
    // The compaction just ended while the game had the keys: it stays playable until it is closed.
    else if (!live.kept && state.page === "chat" && playing()) live.kept = true
    if (live.kept && (!live.session || (!live.focused && !live.stay) || mode() !== "arcade")) stop()
    if (!visible()) {
      if (live.session || live.focused || live.scratchPanel || live.area) stop()
      return
    }
    const name = moduleName()
    if (!isLoaded(name) && !live.loading) live.loading = preload(name).catch(() => undefined).then(() => { live.loading = undefined; requestFrame() })
    if (mode() !== "arcade" && live.session) {
      rememberBest()
      live.session = undefined
      live.focused = false
    }
    // Play time is the monotonic clock, not the app's: a game steps by the time that passed while it had the keys.
    // Reduced motion draws no frames of its own, so there each move key is the step instead.
    if (live.session) advanceArcade(live.session, performance.now(), live.focused && !state.reducedMotion)
  }

  /** The panel's rows for `width` columns and at most `room` rows, margin included; undefined when nothing shows. `indicator` says the activity line already shows a spinner, so the panel draws none. */
  function rows(request: { width: number; room: number; indicator?: boolean }): { rows: Line[]; scratch?: Scratch } | undefined {
    live.scratchPanel = false
    arcadeShown = false
    if (!visible() || !isLoaded(moduleName()) || request.room < 1) {
      live.area = undefined
      return undefined
    }
    const width = Math.max(1, request.width - PROMPT_MARGIN * 2)
    fitted = { width, room: request.room }
    if (mode() === "arcade" && !live.session) startGame()
    const chosen = mode() === "arcade" && !live.session ? "panel" : mode()
    if (chosen === "scratchpad") void actions.ensureScratch()
    const session = live.session
    const view = chosen === "arcade" && session ? viewArcade(session, live.focused) : undefined
    const out = renderLiveCompaction({
      mode: chosen,
      width,
      maxRows: request.room,
      facts: state.compactionFacts.snapshot(),
      ...(state.compactionFacts.lastCall ? { lastCall: state.compactionFacts.lastCall } : {}),
      limit: { tokens: state.contextReport?.compactAtTokens ?? compactFallback(state), kind: "threshold" },
      now: ctx.now(),
      spinner: request.indicator ? "" : state.reducedMotion ? "⋯" : SPINNER_FRAMES[state.spinFrame % SPINNER_FRAMES.length]!,
      ...(view ? { arcade: { view, focused: live.focused, fieldRows: view.rows.length, ...(live.kept ? { done: true } : {}) } } : {}),
      scratch: { text: state.scratchNote, editing: state.editingScratch !== undefined, editor: ctx.scratchEditor, readOnly: input.remote?.readOnly === true },
    })
    arcadeShown = out.mode === "arcade" && view !== undefined
    live.scratchPanel = out.mode === "scratchpad" && out.scratch !== undefined
    // A kept game keeps the keys while the terminal is too narrow for it: letting go would close it for good.
    if (live.focused && !arcadeShown && !live.kept) live.focused = false
    const margin = { text: " ".repeat(PROMPT_MARGIN) }
    const scratch = out.scratch ? { ...out.scratch, left: out.scratch.left + PROMPT_MARGIN, ...(out.scratch.cursor ? { cursor: { row: out.scratch.cursor.row, col: out.scratch.cursor.col + PROMPT_MARGIN } } : {}) } : undefined
    return { rows: out.rows.map((line): Line => [margin, ...line]), ...(scratch ? { scratch } : {}) }
  }

  /** Whether the keyboard goes to the game: the prompt sees nothing while this is true. */
  const focused = () => live.focused && visible()

  /** Tab on an empty prompt puts the arcade or the scratchpad editor in focus. */
  async function enterKey(key: string): Promise<boolean> {
    if (key !== "\t" || !visible() || !editor.isEmpty()) return false
    if (live.scratchPanel) {
      await actions.editScratch()
      return true
    }
    if (arcadeShown && live.session) {
      live.focused = true
      requestFrame()
      return true
    }
    return false
  }

  /** A key while the arcade has focus: moves, space, `f`, `r`, `n` for another game, Esc/q/Tab/ctrl+c to leave (to close it once the compaction is over). Anything else is ignored. */
  function playKey(key: string) {
    const session = live.session
    if (!visible() || !session) {
      live.focused = false
      return requestFrame()
    }
    const action = arcadeInput(key)
    if (action?.type === "leave" && live.kept) stop()
    else if (action?.type === "leave") {
      live.focused = false
      live.stay = state.tuiProfile.compactionArcadeStay
    }
    else if (action?.type === "next") startGame(session.definition.id)
    else if (action) {
      pressArcade(session, action.key)
      // Reduced motion draws no frames of its own, so each move key is also one step of the game.
      if (state.reducedMotion && session.definition.ticks && action.key !== "restart" && action.key !== "space") stepArcade(session)
      else if (state.reducedMotion && action.key === "space") session.instance.settle?.()
    }
    requestFrame()
  }

  /**
   * A click inside the panel focuses the arcade. A click anywhere else, like the wheel, never takes the game's focus
   * away or pauses it: only a key (Esc/q/Tab/ctrl+c) gives the keyboard back. The scratchpad has its own click handler.
   */
  function click(point: { row: number; col: number }): boolean {
    const area = live.area
    const inside = area !== undefined && point.row >= area.top && point.row < area.top + area.rows && point.col >= 0 && point.col < area.width
    if (inside && arcadeShown && live.session && !live.focused) {
      live.focused = true
      return true
    }
    return inside && live.focused
  }

  /** The panel's screen position, set by the chat layout once it knows where the rows landed. */
  function place(area: { top: number; rows: number; width: number } | undefined) {
    live.area = area
  }

  return { sync, rows, place, focused, enterKey, playKey, click, mode, visible }
}
