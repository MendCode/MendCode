import type { AsideArchive, AsideThread } from "@mendcode/protocol"
import { createEditor, fieldLine, graphemes } from "../../view/editor"
import { textWidth } from "../../view/wrap"
import { modelWithEffort, sessionModelId } from "../../view/model-label"
import { boxPanel, clip, fit, spread } from "../../view/deck"
import { renderMarkdown } from "../../view/markdown"
import type { MarkdownStyle } from "../../view/markdown-style"
import { carryMeta, copyOf, gutterOf, markCopy, markGutter, softWrapOf } from "../../view/line-meta"
import { bodyHighlight, bodyText, highlightLine, lineSpan, rowPictures, rowText, wordSpan, wrappedRows, type BodyLine, type Point, type Selection, type SelectionMap } from "../selection"
import { compact } from "../../view/format"
import { parseToolTitle, toolLabel } from "../../view/tool-card"
import { asciiGlyphs, glyphOf, headerRow, marksOf, toneOf } from "../../view/tool-frame"
import { formatDuration } from "../../view/time"
import { timeAgo } from "../../view/session-list"
import { ANSWER_ACTIONS, SIDE_SUGGESTIONS, actionsOf, sideActions, sideHeader, sideOutput, sideWelcome, type SideAction, type SideRegion } from "../../view/side-panel"
import { glyph, type Line } from "../theme"
import { keyText } from "../key-labels"
import { MOUSE_SGR } from "./constants"
import { sideInPanel } from "./file-slot"
import type { AppContext } from "./context"

/** What the panel shows: the live chat, the list of earlier ones, or one of them (read-only). */
export type SideChatView = "chat" | "list" | "entry"

export type SideChatState = {
  thread: AsideThread
  view: SideChatView
  /** The side chats cleared before (`/btw history`), newest first, and the one selected. */
  history: AsideArchive[]
  pick: number
  open: boolean
  focused: boolean
  draft: string
  editor: ReturnType<typeof createEditor>
  scroll: number
  loaded: boolean
  serial: number
  /** A drag over the exchange, like the transcript's: rows index the drawn lines, columns are cells inside the box. */
  selection?: Selection | undefined
  /** A finished selection kept on screen with `copyOnSelect` off, as the transcript keeps one: ctrl+c copies it, any other key drops it. */
  kept?: Selection | undefined
  /** The exchange's width when `kept` was made: its rows and columns point at other text once the box is drawn at another width. */
  keptWidth?: number | undefined
  /** What the last frame drew, so a press in the box turns into text: every line of the exchange and the first one on screen. */
  drawn?: { map: SelectionMap; start: number; shown: number; top: number; /** The header's buttons (on `headerRow`, the panel's name row unless it says) and, by exchange row, the cells that answer a click. */ header?: readonly SideRegion[]; headerRow?: number; actions?: ReadonlyArray<readonly SideRegion[] | undefined> } | undefined
  /** The last press in the exchange, to count double and triple clicks. */
  press?: { at: number; row: number; col: number; count: number } | undefined
  /** Made large with its size button or ctrl+g. */
  wide?: boolean
  /** The suggested question Enter asks while the chat is empty. */
  suggestion?: number
  /** Where Tab stands in the actions under the newest answer. */
  action?: number | undefined
  /** The tool rows opened to more of their output, by their place in the thread. */
  unfolded?: Set<number>
  /** Closed with Esc once answered: the card opens clean, and PgUp brings the exchange back. */
  tucked?: boolean
}

/** Rows of the box above the exchange: the top border, the name row and the row of what the chat sees; a tall box adds a blank row. */
const EXCHANGE_TOP = 3
/** From this height the box spends a blank row between its header and the exchange; a short sheet keeps it for the answer. */
const SPACED_HEIGHT = 14
/** From this height the keys have a row of their own under the prompt; a shorter box names them beside what the chat sees. */
const KEYS_HEIGHT = 18
/** The box row with the header's buttons. */
const HEADER_ROW = 1
/** Cells of the box left of the exchange: the border and its space. */
const EXCHANGE_LEFT = 2
const DOUBLE_CLICK_MS = 450

const bodyLineOf = (line: Line): BodyLine => {
  const soft = softWrapOf(line)
  const copy = copyOf(line)
  return { text: line.map((span) => span.text).join(""), gutter: gutterOf(line), ...(soft ? { soft } : {}), ...(copy ? { copy } : {}) }
}

/** The `copy` button under an answer: right-aligned on the blank row that follows it, all chrome so a selection skips it. */
function answerCopyRow(text: string, inner: number): Line {
  const label = "copy"
  const from = Math.max(0, inner - label.length)
  const row: Line = [{ text: " ".repeat(from) }, { text: label, fg: "muted" }]
  markGutter(row, 1000)
  markCopy(row, [{ from, to: from + label.length, text, label: "answer" }])
  return row
}

export function sideChat(ctx: AppContext): SideChatState {
  let chat = ctx.state.sideChats.get(ctx.state.sessionId)
  if (!chat) {
    const editor = createEditor()
    chat = {
      thread: { messages: [], busy: false }, view: "chat", history: [], pick: 0, open: false, focused: false, editor,
      get draft() { return editor.text },
      set draft(value: string) { editor.replaceAll(value) },
      scroll: 0, loaded: false, serial: 0,
    }
    ctx.state.sideChats.set(ctx.state.sessionId, chat)
  }
  return chat
}

/** The part of a one-row field that fits `cells`, kept around the cursor (`col`, in graphemes), and the cursor's cell in it. */
export function sideInput(draft: string, col: number, cells: number) {
  const chars = graphemes(draft)
  let start = 0
  const room = Math.max(1, cells)
  while (start < col && textWidth(chars.slice(start, col).join("")) >= room) start++
  return { text: chars.slice(start).join(""), cursor: textWidth(chars.slice(start, col).join("")) }
}

/** A tool the answer ran, drawn like the transcript's own tool row: the kind's glyph (a cross when it failed), its name, its target, how long it took. */
export function sideToolRow(message: AsideThread["messages"][number], width: number, ascii = asciiGlyphs()): Line {
  const { name, detail } = parseToolTitle(message.text)
  const tone = toneOf(message.status === "running" ? "running" : message.status === "error" ? "failed" : "ok")
  const glyph = message.status === "error" ? marksOf(ascii).failed : glyphOf({ name, ascii })
  return headerRow({
    glyph: { text: glyph, fg: tone.glyph, ...(tone.dim && message.status !== "running" ? { dim: true } : {}) },
    label: toolLabel(name), ...(detail ? { target: detail.replace(/\s+/g, " ") } : {}), targetTone: "muted", plain: true, middle: true,
    ...(message.ms !== undefined && message.ms >= 1000 ? { right: formatDuration(message.ms) } : {}), width,
  })
}

type ThreadLook = { style?: MarkdownStyle; /** The answer that carries the action row instead of a plain `copy`. */ answer?: AsideThread["messages"][number]; action?: number; unfolded?: ReadonlySet<number>; ascii: boolean }

/** The exchange of one thread: the question on a band of its own, the tools it ran with what they printed, then the answer. */
function threadLines(thread: Pick<AsideThread, "messages">, inner: number, look: ThreadLook): Line[] {
  const lines: Line[] = []
  for (const [index, message] of thread.messages.entries()) {
    if (!message.text.trim()) continue
    if (message.role === "tool") {
      const open = look.unfolded?.has(index) === true
      lines.push(sideToolRow(message, inner), ...sideOutput({ message, index, open, inner, ascii: look.ascii }))
      continue
    }
    const user = message.role === "user"
    // A blank row before each answer that follows its tools, and before each later question, so the exchanges read apart.
    if (lines.length && (user || thread.messages[index - 1]?.role === "tool")) lines.push([])
    // The user's Markdown look, so code blocks, tables and lists carry the same `copy` buttons as in the transcript.
    const text = renderMarkdown(message.text, Math.max(1, inner - 2), "body", look.style ? { style: look.style } : {})
    // The lead is chrome: a selection copies the text without it, and the buttons move with it.
    text.forEach((line, row) => {
      const lead: Line = [{ text: row > 0 || !user ? "  " : "› ", fg: "primary" }, ...(user ? line.map((span) => ({ ...span, fg: "text" as const, bold: true })) : line)]
      lines.push(carryMeta(line, user ? fit(lead, inner).map((span) => ({ ...span, bg: "element" as const })) : lead, 2))
    })
    if (user) lines.push([])
    else if (message === look.answer) lines.push([], answerActions(message.text, look.action, inner, look.ascii))
    else lines.push(answerCopyRow(message.text, inner))
  }
  return lines
}

/** The action row under the newest answer; its `copy` is the same button as under the others. */
export function answerActions(text: string, action: number | undefined, inner: number, ascii: boolean): Line {
  const row = sideActions(action, inner, ascii)
  markCopy(row, (actionsOf(row) ?? []).flatMap((region) => region.action.kind === "copy" ? [{ from: region.from, to: region.to, text, label: "answer" }] : []))
  return row
}

/** What the side chat has to go on, in one muted row: how much of the main session it was shown, and the side model's prompt in tokens with its cached share. */
export function sideContextText(thread: AsideThread, room = Infinity): string {
  const context = thread.context
  if (!context) return room >= 36 ? "sees the session as of your question" : "sees this session"
  const seen = context.cut ? `saw the last ${compact(context.seen)} chars` : `saw ${compact(context.seen)} chars`
  const prompt = context.tokens ? ` · ${compact(context.tokens)} tok` : ""
  const cached = context.tokens && context.cached ? ` · ${Math.round(context.cached / context.tokens * 100)}% cached` : ""
  // A narrow bar drops the cached share, then the prompt, before it cuts what the chat sees.
  return [seen + prompt + cached, seen + prompt, seen].find((text) => textWidth(text) <= room) ?? seen
}

/** The earlier side chats, one row each: when, the model, and the first question. */
export function historyLines(chat: SideChatState, inner: number, now: number): Line[] {
  if (!chat.history.length) return renderMarkdown("No earlier side chats. Starting a new one keeps the current one here.", inner).map((line) => line.map((span) => ({ ...span, fg: "muted" as const })))
  return chat.history.map((entry, index) => {
    const question = entry.messages.find((message) => message.role === "user")?.text.replace(/\s+/g, " ") ?? ""
    const picked = index === chat.pick
    return fit([{ text: picked ? "› " : "  ", fg: "primary" }, { text: `${timeAgo(now, entry.at)}${entry.model ? ` · ${entry.model}` : ""}  `, fg: "muted" }, { text: question, fg: picked ? "text" : "muted", bold: picked }], inner)
  })
}

/** The input's row in a box `height` rows tall: the last one, or the one above the keys when the box has room to name them. */
export const sideInputRow = (height: number) => height - (height >= KEYS_HEIGHT ? 3 : 2)

/** The last answer the chat can act on: none while it answers or with an earlier chat on screen. */
export const lastAnswer = (chat: SideChatState) => chat.view === "chat" && !chat.thread.busy ? chat.thread.messages.findLast((message) => message.role === "assistant" && message.text.trim()) : undefined
/** An empty live chat shows questions to start with. */
const welcoming = (chat: SideChatState) => chat.view === "chat" && !chat.thread.busy && !chat.thread.error && !chat.thread.messages.some((message) => message.text.trim())

/** The keys that apply now, the longest set that fits. */
function sideKeys(chat: SideChatState, room: number): string {
  const sets = chat.view === "list" ? ["↑↓ pick · enter open · ctrl+n new · esc back", "enter open · esc back", "esc back"]
    : chat.view === "entry" ? ["pgup/pgdn · ctrl+n new · esc back", "esc back"]
    : !chat.focused ? ["ctrl+] type · alt+] close", "ctrl+] type"]
    : welcoming(chat) ? ["↑↓ pick · enter ask · ctrl+r history · esc chat", "↑↓ pick · enter ask · ctrl+r history", "↑↓ pick · enter ask", "enter ask"]
    : lastAnswer(chat) ? ["tab actions · ctrl+n new · ctrl+r history · esc chat", "tab actions · ctrl+n new · esc chat", "tab actions · esc chat", "esc chat"]
    : ["enter send · ctrl+n new · ctrl+r history · esc chat", "ctrl+n new · esc chat", "esc chat"]
  return sets.map(keyText).find((hint) => textWidth(hint) <= room) ?? ""
}

/**
 * The rows of `lines` on screen in a box `inner` cells wide, scrolled by the chat, with its selection lit; notes in `chat.drawn` what
 * a press there turns into. `top` is the box row the first one lands on.
 */
export function exchangeWindow(chat: SideChatState, { lines, inner, room, top }: { lines: Line[]; inner: number; room: number; top: number }): Line[] {
  chat.scroll = Math.min(chat.scroll, Math.max(0, lines.length - room))
  const end = Math.max(room, lines.length - chat.scroll)
  const start = Math.max(0, end - room)
  const map: SelectionMap = { width: inner, bodyTop: 0, bodyBase: 0, body: lines.map(bodyLineOf), promptTop: 0, promptRows: 0, promptFirst: 0, promptInset: 0, promptLines: [] }
  chat.drawn = { map, start, shown: Math.min(room, lines.length - start), top, actions: lines.map(actionsOf) }
  if (chat.kept && chat.keptWidth !== inner) chat.kept = undefined
  const shownSelection = chat.selection ?? chat.kept
  const marks = shownSelection ? bodyHighlight(map, shownSelection) : undefined
  return lines.slice(start, end).map((line, index) => {
    const covered = marks?.get(start + index)
    return covered ? highlightLine(line, covered[0], covered[1]) : line
  })
}

/** The side chat as a box: its name and buttons, what it sees, the exchange with the tools it ran, the prompt, and the keys that apply now. */
export function sideChatRows(chat: SideChatState, width: number, height: number, title = "btw", now = Date.now(), style?: MarkdownStyle): Line[] {
  const inner = Math.max(1, width - 4)
  const ascii = asciiGlyphs()
  const earlier = chat.view === "entry" ? chat.history[chat.pick] : undefined
  // A short sheet keeps its few rows for the answer itself: its actions show once Tab stands on one.
  const answer = height >= SPACED_HEIGHT || chat.action !== undefined ? lastAnswer(chat) : undefined
  const lines: Line[] = chat.view === "list" ? historyLines(chat, inner, now) : threadLines(earlier ?? chat.thread, inner, { ...(style ? { style } : {}), ...(answer ? { answer } : {}), ...(chat.action !== undefined ? { action: chat.action } : {}), ...(chat.unfolded ? { unfolded: chat.unfolded } : {}), ascii })
  if (chat.view === "chat") {
    if (chat.thread.busy) lines.push([{ text: `${glyph("running")} ${chat.thread.status ?? "thinking…"}`, fg: chat.thread.status?.startsWith("Retrying") ? "warning" : "muted" }])
    if (chat.thread.error) lines.push(...renderMarkdown(chat.thread.error, inner).map((line) => line.map((span) => ({ ...span, fg: "error" as const }))))
    if (!lines.length) lines.push(...sideWelcome(chat.suggestion ?? 0, chat.focused && !chat.draft, inner))
  }
  // A short sheet shows the end of the last answer, not the blank row after it.
  while (lines.length > 1 && lines[lines.length - 1]!.length === 0) lines.pop()
  const spaced = height >= SPACED_HEIGHT
  const keyed = height >= KEYS_HEIGHT
  const room = Math.max(1, height - 6 - (spaced ? 1 : 0) - (keyed ? 1 : 0))
  const shown = earlier ?? chat.thread
  const note = chat.view === "list" ? "history" : chat.view === "entry" ? `earlier ${timeAgo(now, earlier?.at ?? now)}` : undefined
  const header = sideHeader({ title, ...(note ? { note } : {}), ...(shown.model ? { model: shown.model } : {}), history: chat.history.length, wide: chat.wide === true, ascii, width: inner })
  const shownLines = exchangeWindow(chat, { lines, inner, room, top: EXCHANGE_TOP + (spaced ? 1 : 0) })
  chat.drawn = { ...chat.drawn!, header: header.regions }
  // The second row says what the answers rest on; the model goes there when the first row had no room for it, and the keys when the box is too short for a row of their own.
  const model = !header.modelShown && shown.model ? shown.model : ""
  const keys = keyed ? "" : sideKeys(chat, inner - 20)
  const rest = chat.view === "chat" ? sideContextText(chat.thread, inner - (model ? textWidth(model) + 3 : 0) - (keys ? textWidth(keys) + 2 : 0)) : ""
  const about = [model, rest].filter(Boolean).join(" · ")
  const body: Line[] = [
    header.line,
    keyed ? fit([{ text: about, fg: "muted" }], inner) : spread(clip([{ text: about, fg: "muted" }], Math.max(0, inner - textWidth(keys) - 2)), [{ text: keys, fg: "muted" }], inner),
    ...(spaced ? [[]] : []), ...shownLines,
  ]
  while (body.length < height - (keyed ? 5 : 4)) body.push([])
  body.push([{ text: "─".repeat(inner), fg: "border" }], chat.view !== "chat"
    ? fit([{ text: "› ", fg: "muted" }, { text: "esc to go back to the side chat", fg: "muted" }], inner)
    : fit([{ text: "› ", fg: chat.focused ? "primary" : "muted" }, ...(chat.draft ? fieldLine(chat.editor, width - 6).line.map((span) => chat.focused ? span : { ...span, fg: "muted" as const }) : [{ text: chat.focused ? "Ask…" : keyText("ctrl+] to type"), fg: "muted" as const }])], inner))
  if (keyed) body.push(spread([{ text: `  ${sideKeys(chat, inner - 2)}`, fg: "muted" }], [{ text: "read only", fg: "muted", dim: true }], inner))
  return boxPanel({ body, width, height, compact: true, active: chat.focused })
}

/**
 * A left-button report over the side chat, `point` in cells of its box (row 0 is the top border). Like the transcript: a drag
 * selects and the release copies, a double click copies a word, a triple click a line, a press on a `copy` button copies what
 * it stands for. True when the report is used up; a plain press inside the exchange returns false so the box still takes the keyboard.
 */
export function sideChatMouse(chat: SideChatState, event: { kind: "press" | "drag" | "release"; point: Point }, input: { copy: (text: string, label: string) => void; now: number; /** The `copyOnSelect` setting: off, a selection is kept for ctrl+c instead of copied. */ copyOnSelect: boolean; /** Runs a button of the box. */ act?: (action: SideAction) => void }): boolean {
  const drawn = chat.drawn
  if (!drawn || !chat.open) return false
  const { map } = drawn
  const inner = map.width
  const row = event.point.row - drawn.top
  const col = Math.max(0, Math.min(inner - 1, event.point.col - EXCHANGE_LEFT))
  const index = drawn.start + Math.max(0, Math.min(drawn.shown - 1, row))
  if (event.kind === "press") {
    chat.selection = undefined
    chat.kept = undefined
    const region = (event.point.row === (drawn.headerRow ?? HEADER_ROW) ? drawn.header : row >= 0 && row < drawn.shown ? drawn.actions?.[index] : undefined)?.find((one) => event.point.col - EXCHANGE_LEFT >= one.from && event.point.col - EXCHANGE_LEFT < one.to)
    if (region && region.action.kind !== "copy" && input.act) {
      chat.press = undefined
      input.act(region.action)
      return true
    }
    if (row < 0 || row >= drawn.shown || event.point.col < EXCHANGE_LEFT || event.point.col >= EXCHANGE_LEFT + inner) return false
    const button = map.body[index]?.copy?.find((region) => region.to > region.from && col >= region.from && col < region.to)
    if (button) {
      chat.press = undefined
      input.copy(button.text, button.label)
      return true
    }
    const last = chat.press
    const count = last && last.row === index && last.col === col && input.now - last.at <= DOUBLE_CLICK_MS && last.count < 3 ? last.count + 1 : 1
    chat.press = { at: input.now, row: index, col, count }
    chat.selection = { anchor: { row: index, col }, focus: { row: index, col }, area: "body", moved: false }
    return false
  }
  const selection = chat.selection
  if (!selection) return false
  if (event.kind === "drag") {
    if (selection.moved || index !== selection.anchor.row || col !== selection.anchor.col) chat.selection = { ...selection, focus: { row: index, col }, moved: true }
    return true
  }
  chat.selection = undefined
  const clicks = chat.press?.row === selection.anchor.row ? chat.press.count : 1
  let picked: Selection | undefined = selection.moved ? { ...selection, focus: { row: index, col } } : undefined
  if (!picked && clicks === 2) {
    const span = wordSpan(rowText(map, selection.anchor.row), selection.anchor.col, rowPictures(map, selection.anchor.row))
    if (span) picked = { ...selection, anchor: { row: selection.anchor.row, col: span[0] }, focus: { row: selection.anchor.row, col: span[1] - 1 }, moved: true }
  } else if (!picked && clicks === 3) {
    const [top, bottom] = wrappedRows(map, selection.anchor.row)
    const end = lineSpan(rowText(map, bottom), rowPictures(map, bottom))
    if (end && rowText(map, top).trim()) picked = { ...selection, anchor: { row: top, col: 0 }, focus: { row: bottom, col: end[1] - 1 }, moved: true }
  }
  const text = picked ? bodyText(map, picked) : ""
  if (text && input.copyOnSelect) input.copy(text, `${text.length} chars`)
  else if (text && picked) {
    chat.kept = picked
    chat.keptWidth = map.width
  }
  return true
}

/** A key while a side-chat selection is kept: ctrl+c copies it and is used up; any other key drops it and goes on. */
export function sideChatKeptKey(chat: SideChatState, key: string, copy: (text: string, label: string) => void): boolean {
  const kept = chat.kept
  const map = chat.drawn?.map
  if (!kept) return false
  chat.kept = undefined
  if (key !== "\x03" || !map) return false
  const text = bodyText(map, kept)
  if (text) copy(text, `${text.length} chars`)
  return true
}

/** Commands typed in the side chat's own input, by what `/btw` does for them. */
const SIDE_COMMANDS: Record<string, "clear" | "history"> = { "/new": "clear", "/clear": "clear", "/history": "history" }

/** ctrl+n, ctrl+r and ctrl+g: the header's new, history and size buttons. */
const SIDE_KEYS: Record<string, "new" | "history" | "size"> = { "\x0e": "new", "\x12": "history", "\x07": "size" }

export function createAside(ctx: AppContext, actions: { /** The command the prompt's line names. */ commandName(): string | undefined; /** A question waits behind what is being typed. */ questionHeld(): boolean }) {
  const { input, state, requestFrame, now } = ctx

  async function loadAside(chat = sideChat(ctx)) {
    const sessionId = state.sessionId
    const serial = chat.serial
    const reply = await input.send({ type: "session.aside.get", sessionId })
    if (serial !== chat.serial) return
    if (reply.ok && reply.result?.thread) chat.thread = reply.result.thread as AsideThread
    else if (!reply.ok) chat.thread = { ...chat.thread, error: reply.error.message }
    chat.loaded = true
    requestFrame()
  }

  function takeKeyboard() {
    state.sidebarFocus = false
    state.rightFocus = false
  }

  /** Puts the side chat away. An answer still on its way goes on and shows when it is opened again. */
  function closeAside(chat: SideChatState) {
    chat.open = false
    chat.focused = false
    chat.action = undefined
    chat.scroll = 0
    chat.tucked = !chat.thread.busy && !chat.thread.error
  }

  /** The `/btw` line being typed in the prompt, which the card draws as its own field; undefined for any other text. */
  function typedAside(): { text: string; cursor: number } | undefined {
    const { text } = ctx.editor
    if (text.charCodeAt(0) !== 47 || state.shellMode || state.editingGoal) return undefined
    const word = /^\/\S+ /.exec(text)?.[0]
    if (!word || actions.commandName() !== "btw") return undefined
    return { text: text.slice(word.length).replace(/\n/g, " "), cursor: Math.max(0, ctx.editor.cursorOffset - graphemes(word).length) }
  }

  /** Whether the card stands in the prompt's place now: `/btw` is open, or being typed. */
  function asideCard(): boolean {
    const chat = state.sideChats.get(state.sessionId)
    return !!chat?.open && !sideInPanel(state, input.screen.size.width) || typedAside() !== undefined
  }

  async function askAside(args: string) {
    const chat = sideChat(ctx)
    const question = args.trim()
    if (!question) {
      // `/btw` alone opens it ready to type, or closes it.
      chat.open = !chat.open
      chat.focused = chat.open
      if (chat.open) takeKeyboard()
      if (chat.open) await loadAside(chat)
      return requestFrame()
    }
    chat.open = true
    // The card stands where the prompt was, so it has the keyboard; in the panel the prompt keeps it.
    if (!sideInPanel(state, input.screen.size.width)) { chat.focused = true; takeKeyboard() }
    if (question === "clear" || question === "new") {
      chat.serial++
      const reply = await input.send({ type: "session.aside.clear", sessionId: state.sessionId })
      chat.thread = reply.ok ? { messages: [], busy: false } : { ...chat.thread, error: reply.error.message }
      chat.view = "chat"
      chat.history = []
      chat.draft = ""
      chat.scroll = 0
      chat.suggestion = 0
      chat.action = undefined
      chat.unfolded?.clear()
      return requestFrame()
    }
    if (question === "history") {
      // The side chats cleared before, newest first; the daemon keeps a few per session.
      const reply = await input.send({ type: "session.aside.get", sessionId: state.sessionId, history: true })
      chat.history = reply.ok ? (reply.result?.history as AsideArchive[] | undefined) ?? [] : []
      if (!reply.ok) chat.thread = { ...chat.thread, error: reply.error.message }
      chat.view = "list"
      chat.pick = 0
      chat.scroll = 0
      chat.focused = true
      takeKeyboard()
      return requestFrame()
    }
    chat.view = "chat"
    chat.action = undefined
    chat.unfolded?.clear()
    if (chat.thread.busy) return
    const serial = ++chat.serial
    chat.tucked = false
    if (!chat.loaded) await loadAside(chat)
    if (serial !== chat.serial || chat.thread.busy) return
    const sessionId = state.sessionId
    chat.thread = { ...chat.thread, messages: [...chat.thread.messages.slice(-63), { role: "user", text: question.slice(0, 4_000) }], busy: true }
    chat.scroll = 0
    requestFrame()
    const reply = await input.send({ type: "session.aside", sessionId, text: question.slice(0, 4_000) })
    // A clear wins over a late completion. Closing or switching sessions retains the live thread.
    if (serial !== chat.serial || !chat.thread.busy) return
    // The daemon sends the whole thread (tools, model); one that sends only the answer's text still fills the panel.
    if (reply.ok) chat.thread = (reply.result?.thread as AsideThread | undefined) ?? { ...chat.thread, messages: [...chat.thread.messages, { role: "assistant", text: String(reply.result?.text ?? "") }], busy: false }
    else chat.thread = { ...chat.thread, busy: false, error: reply.error.message }
    requestFrame()
  }

  function scrollAside(direction: -1 | 1) {
    const chat = sideChat(ctx)
    chat.scroll = Math.max(0, Math.min(10_000, chat.scroll - direction * 6))
    requestFrame()
  }

  /** What a button of the side chat, or the key that stands for it, does. */
  function sideAct(action: SideAction) {
    const chat = sideChat(ctx)
    const last = (role: "user" | "assistant") => chat.thread.messages.findLast((message) => message.role === role && message.text.trim())?.text
    if (action.kind !== "close" && action.kind !== "insert") { chat.focused = true; state.sidebarFocus = false; state.rightFocus = false }
    switch (action.kind) {
      case "new": void askAside("new"); break
      case "history":
        if (chat.view === "chat") void askAside("history")
        else { chat.view = "chat"; chat.scroll = 0 }
        break
      case "size": chat.wide = !chat.wide; break
      case "close": if (chat.view !== "chat" && !sideInPanel(state, input.screen.size.width)) stepBack(chat); else closeAside(chat); break
      case "ask": if (!chat.thread.busy) void askAside(action.text); break
      case "again": { const question = last("user"); if (question && !chat.thread.busy) void askAside(question); break }
      case "copy": { const answer = last("assistant"); if (answer) ctx.copyText(answer, "answer"); break }
      case "insert": {
        // The answer goes into the main prompt as a draft: the user reads it there and sends it, or not.
        const answer = last("assistant")
        if (!answer) break
        ctx.editor.insert(`${ctx.editor.text.trim() ? "\n\n" : ""}From the side chat:\n\n${answer.trim()}\n`)
        chat.focused = false
        chat.action = undefined
        // Over the prompt the card would hide the draft and keep the keys.
        if (!sideInPanel(state, input.screen.size.width)) closeAside(chat)
        break
      }
      case "fold": {
        const open = chat.unfolded ??= new Set()
        if (!open.delete(action.message)) open.add(action.message)
        break
      }
    }
    requestFrame()
  }

  /** From an earlier side chat to their list, and from the list to the live one. */
  function stepBack(chat: SideChatState) {
    chat.view = chat.view === "entry" ? "list" : "chat"
    chat.scroll = 0
  }

  function asideKey(key: string): boolean {
    if (state.page !== "chat" || state.palette) return false
    const chat = sideChat(ctx)
    const panel = sideInPanel(state, input.screen.size.width)
    if (!panel) {
      // Esc on a `/btw` line still being typed drops the line; it never reaches the turn that is running.
      if (!chat.open) {
        if (key === "\x1b" && typedAside() && !state.tuiProfile.vimMode) { ctx.editor.clear(); requestFrame(); return true }
      } else {
        // A question took the prompt's place, or a list has the keyboard: the card waits. The mouse is the transcript's.
        if (state.sidebarFocus || state.rightFocus || MOUSE_SGR.test(key)) return false
        const request = state.transcript.pendingRequests[0]
        if (request?.kind === "question" && !actions.questionHeld()) return false
        chat.focused = true
        if (key === "\x03") {
          if (chat.draft) chat.draft = ""
          else closeAside(chat)
          requestFrame()
          return true
        }
        if (key === "\x1b" && chat.view === "chat" && chat.action === undefined) { closeAside(chat); requestFrame(); return true }
        if (key === "\x07") return true
      }
    } else if (key === "\x03") return false
    if (key === "\x1d") {
      // One key for the whole life of the side chat: it opens it ready to type, takes the keyboard back to it, and closes it from inside.
      if (chat.open && chat.focused) closeAside(chat)
      else { chat.open = true; chat.focused = true }
      takeKeyboard()
      if (chat.open && !chat.loaded) void loadAside(chat)
    } else if (chat.open && key === "\x1b]") closeAside(chat)
    // Esc inside gives the keyboard back to the prompt; outside it is the prompt's own Esc.
    else if (!chat.open || !chat.focused) return false
    // The header's buttons by key, in every view of the box.
    else if (SIDE_KEYS[key]) { sideAct({ kind: SIDE_KEYS[key]! }); return true }
    // The earlier side chats: pick one, read it, and Esc steps back to the list, then to the live chat.
    else if (chat.view !== "chat") {
      if (key === "\x1b") stepBack(chat)
      else if (chat.view === "list" && (key === "\x1b[A" || key === "\x1b[B")) chat.pick = Math.max(0, Math.min(chat.history.length - 1, chat.pick + (key === "\x1b[A" ? -1 : 1)))
      else if (chat.view === "list" && key === "\r" && chat.history[chat.pick]) { chat.view = "entry"; chat.scroll = 0 }
      else if (key === "\x1b[5~" || key === "\x1b[6~") scrollAside(key === "\x1b[5~" ? -1 : 1)
    }
    else if (key === "\x1b") { if (chat.action === undefined) chat.focused = false; else chat.action = undefined }
    // With nothing typed: the arrows pick a suggested question, Tab walks the actions under the answer, and Enter runs what is picked.
    else if (!chat.draft && welcoming(chat) && (key === "\x1b[A" || key === "\x1b[B")) chat.suggestion = Math.max(0, Math.min(SIDE_SUGGESTIONS.length - 1, (chat.suggestion ?? 0) + (key === "\x1b[A" ? -1 : 1)))
    else if (!chat.draft && welcoming(chat) && key === "\r") sideAct({ kind: "ask", text: SIDE_SUGGESTIONS[chat.suggestion ?? 0]! })
    else if (!chat.draft && lastAnswer(chat) && (key === "\t" || key === "\x1b[Z")) { chat.scroll = 0; chat.action = chat.action === undefined ? (key === "\t" ? 0 : ANSWER_ACTIONS.length - 1) : (chat.action + (key === "\t" ? 1 : ANSWER_ACTIONS.length - 1)) % ANSWER_ACTIONS.length }
    else if (!chat.draft && chat.action !== undefined && key === "\r") sideAct({ kind: ANSWER_ACTIONS[chat.action]! })
    else if (key === "\r") {
      // A question typed with the command again (`/btw why?`) is the question.
      const draft = chat.draft.trim().replace(/^\/btw\s+/i, "")
      // Typed in the side chat itself: `/new` (or `/clear`) starts a new chat, `/history` lists the earlier ones.
      const command = SIDE_COMMANDS[draft.toLowerCase()]
      if (command) {
        chat.draft = ""
        void askAside(command)
      } else if (draft && !chat.thread.busy) {
        chat.draft = ""
        void askAside(draft)
      }
    } else if (!panel && chat.tucked && key === "\x1b[5~") chat.tucked = false
    else if (key === "\x1b[5~" || key === "\x1b[6~") scrollAside(key === "\x1b[5~" ? -1 : 1)
    else {
      chat.action = undefined
      chat.editor.key(key === "\n" || key === "\x1b\r" ? " " : key)
      if (chat.draft.length > 4_000) chat.draft = chat.draft.slice(0, 4_000)
    }
    requestFrame()
    return true
  }

  /** `/fetch`: project and app facts from disk and from state the app already holds; nothing is sent to the daemon. */
  async function openFetch() {
    const { projectFacts } = await import("../../view/fetch-info")
    const cwd = input.directory ?? process.cwd()
    const disk = projectFacts({ cwd, now })
    const known = state.sessions.length > 0 ? state.sessions : state.paletteSessions
    const model = sessionModelId(state.effectiveModel?.model, state.transcript.lastUsage?.model, state.modelReport)
    const petRef = state.settingsNow.pet && state.settingsNow.pet !== "off" ? state.settingsNow.pet : undefined
    state.fetchFacts = {
      project: disk.project,
      branch: disk.branch,
      languages: disk.languages,
      ...(known.length > 0 ? { sessions: known.length } : {}),
      ...(model ? { model: modelWithEffort(model, state.effectiveModel?.effort, state.modelReport) } : {}),
      ...(state.todayUsage ? { usageToday: state.todayUsage } : {}),
      ...(petRef ? { pet: state.petList?.find((choice) => choice.ref === petRef)?.name ?? petRef.slice(petRef.indexOf(":") + 1) } : {}),
      ...(input.version ? { version: input.dev ? `${input.version} DEV` : input.version } : {}),
      terminal: `${input.screen.size.width}x${input.screen.size.height}`,
    }
    requestFrame()
  }

  return { typedAside, asideCard, askAside, openFetch, scrollAside, asideKey, loadAside, sideAct }
}
