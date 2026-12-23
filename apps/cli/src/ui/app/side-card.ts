import type { AsideThread } from "@mendcode/protocol"
import { fit } from "../../view/deck"
import { fieldLine } from "../../view/editor"
import { renderMarkdown } from "../../view/markdown"
import type { MarkdownStyle } from "../../view/markdown-style"
import { PROMPT_MARGIN } from "../../view/prompt-chrome"
import { asciiGlyphs } from "../../view/tool-frame"
import { actionsOf } from "../../view/side-panel"
import { textWidth, wrap } from "../../view/wrap"
import { glyph, type ColorName, type Line } from "../theme"
import { keyText } from "../key-labels"
import { answerActions, exchangeWindow, historyLines, lastAnswer, sideInput, sideToolRow, type SideChatState } from "./aside"

/**
 * `/btw` as a card in the prompt's place (docs/btw.md): the question being typed, then the newest question with its answer over the
 * next one. Its border wears the accent, so it is never taken for a message of the chat. Pure apart from what it notes in `chat.drawn`
 * for the mouse, like the panel's box (`aside.ts`).
 */

/** Question rows shown before it is cut: the answer is what the card is for. */
const QUESTION_ROWS = 3
/** Cells of the card's frame on both sides: the border and its space. */
const FRAME = 4
const TONE: ColorName = "accent"
const BOX = { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" } as const
const ASCII_BOX = { tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|" } as const

export type SideCard = { rows: Line[]; cursor: { row: number; col: number } }

type CardInput = {
  width: number
  /** Rows the card may take, borders included. */
  maxRows: number
  lead: string
  now: number
  style?: MarkdownStyle
  /** The `/btw` line still being typed in the prompt: the card shows only its field. */
  typed?: { text: string; cursor: number }
}

/** One question with its answer: the question muted, a row per tool while it works (afterwards only those that failed), the answer as the transcript draws it. */
function exchangeLines(messages: AsideThread["messages"], inner: number, style: MarkdownStyle | undefined): Line[] {
  const lines: Line[] = []
  let previous: AsideThread["messages"][number]["role"] | undefined
  for (const [index, message] of messages.entries()) {
    if (!message.text.trim()) continue
    if (message.role === "tool" && message.status !== "error" && messages.slice(index).some((later) => later.role === "assistant" && later.text.trim())) continue
    if (message.role === "user") {
      if (lines.length) lines.push([])
      const rows = wrap(message.text.replace(/\s+/g, " ").trim(), inner)
      lines.push(...rows.slice(0, QUESTION_ROWS).map((text, row): Line => [{ text: row === QUESTION_ROWS - 1 && rows.length > QUESTION_ROWS ? `${text.slice(0, Math.max(0, text.length - 1))}…` : text, fg: "muted" }]))
    } else if (message.role === "tool") lines.push(sideToolRow(message, inner))
    else {
      if (previous === "tool") lines.push([])
      lines.push(...renderMarkdown(message.text, inner, "body", style ? { style } : {}))
    }
    previous = message.role
  }
  return lines
}

/** What the card shows over its field, and how many of those rows are the newest exchange (the ones on screen before any scrolling). */
function cardLines(chat: SideChatState, inner: number, input: CardInput): { lines: Line[]; newest: number } {
  if (chat.view === "list") {
    const lines = historyLines(chat, inner, input.now)
    return { lines, newest: lines.length }
  }
  const earlier = chat.view === "entry" ? chat.history[chat.pick] : undefined
  if (earlier) {
    const lines = exchangeLines(earlier.messages, inner, input.style)
    return { lines, newest: lines.length }
  }
  const { thread } = chat
  const from = Math.max(0, thread.messages.findLastIndex((message) => message.role === "user"))
  const before = exchangeLines(thread.messages.slice(0, from), inner, input.style)
  const newest = exchangeLines(thread.messages.slice(from), inner, input.style)
  if (thread.busy) newest.push([{ text: `${glyph("running")} ${thread.status ?? "thinking…"}`, fg: thread.status?.startsWith("Retrying") ? "warning" : "muted" }])
  if (thread.error) newest.push(...renderMarkdown(thread.error, inner).map((line) => line.map((span) => ({ ...span, fg: "error" as const }))))
  const answer = chat.action !== undefined ? lastAnswer(chat) : undefined
  if (answer) newest.push([], answerActions(answer.text, chat.action, inner, asciiGlyphs()))
  while (newest.length && newest.at(-1)!.length === 0) newest.pop()
  return { lines: [...before, ...(before.length && newest.length ? [[]] : []), ...newest], newest: newest.length }
}

export function renderSideCard(chat: SideChatState, input: CardInput): SideCard {
  const ascii = asciiGlyphs()
  const box = ascii ? ASCII_BOX : BOX
  const width = Math.max(FRAME + 4, input.width - PROMPT_MARGIN * 2)
  const inner = width - FRAME
  const margin = { text: " ".repeat(PROMPT_MARGIN) }
  const row = (line: Line): Line => [margin, { text: `${box.v} `, fg: TONE }, ...fit(line, inner), { text: ` ${box.v}`, fg: TONE }]

  const { lines, newest } = input.typed ? { lines: [], newest: 0 } : cardLines(chat, inner, input)
  // Put away with Esc, an answered exchange comes back with PgUp: a new question starts from a clean card.
  const hidden = chat.tucked && chat.view === "chat" && !chat.thread.busy && !chat.thread.error
  const room = Math.max(1, Math.min(input.maxRows - 4, newest))
  const shown = lines.length && !hidden ? exchangeWindow(chat, { lines, inner, room, top: 1 }) : []
  if (!shown.length) chat.drawn = undefined

  const note = input.typed || chat.view === "chat" ? "" : chat.view === "list" ? " history" : " earlier"
  const close = chat.view === "chat" || input.typed ? "esc" : "esc back"
  const name = `${box.h} `
  const fill = Math.max(1, width - 2 - textWidth(name) - textWidth(`btw${note} `) - textWidth(` ${close} ${box.h}`))
  const top: Line = [margin, { text: `${box.tl}${name}`, fg: TONE }, { text: "btw", fg: TONE, bold: true }, ...(note ? [{ text: note, fg: "muted" as const }] : []), { text: ` ${box.h.repeat(fill)}`, fg: TONE }, { text: ` ${close} `, fg: "muted" }, { text: `${box.h}${box.tr}`, fg: TONE }]
  // A click on the key's name in the border does what the key does.
  const closeFrom = width - 4 - textWidth(close) - 2
  if (chat.drawn) chat.drawn = { ...chat.drawn, headerRow: 0, header: [{ from: closeFrom - 1, to: inner + 1, action: { kind: "close" } }], actions: lines.map(actionsOf) }

  const lead = `${input.lead} `
  const typed = input.typed ? sideInput(input.typed.text, input.typed.cursor, inner - textWidth(lead)) : undefined
  const field: { line: Line; cursor: number } = typed ? { line: typed.text ? [{ text: typed.text, fg: "text" }] : [], cursor: typed.cursor } : chat.draft ? fieldLine(chat.editor, inner - textWidth(lead)) : { line: [], cursor: 0 }
  const hint = chat.view === "list" ? "↑↓ pick · enter open" : chat.view === "entry" ? "pgup/pgdn scroll" : hidden && lines.length ? "Ask… · pgup shows the last answer" : shown.length ? "" : "Ask…"
  const rows: Line[] = [
    top,
    ...shown.map(row),
    ...(shown.length ? [[margin, { text: ascii ? `${box.v}${box.h.repeat(width - 2)}${box.v}` : `├${box.h.repeat(width - 2)}┤`, fg: TONE, dim: true }] as Line] : []),
    row([{ text: lead, fg: TONE, bold: true }, ...(field.line.length ? field.line : [{ text: keyText(hint), fg: "muted" as const }])]),
    [margin, { text: `${box.bl}${box.h.repeat(width - 2)}${box.br}`, fg: TONE }],
  ]
  return { rows, cursor: { row: rows.length - 2, col: PROMPT_MARGIN + 2 + textWidth(lead) + field.cursor } }
}
