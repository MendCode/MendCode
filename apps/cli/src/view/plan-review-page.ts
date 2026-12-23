import { PLAN_APPLY_LABELS, type PlanApplyPermission } from "@mendcode/protocol/wire"
import type { PlanReviewRecord } from "@mendcode/protocol"
import type { Line } from "../ui/theme"
import { columns, fit, panelGrid, spread } from "./deck"
import { wrapSpans } from "./markdown"
import { assistantBody } from "./message-views"
import type { MarkdownStyle } from "./markdown-style"
import { styleKey } from "./markdown-style"
import { mermaidGeneration } from "./mermaid-lazy"
import { type createEditor, editorTop, fieldRow, graphemes } from "./editor"
import { textWidth } from "./wrap"

export type PlanStage = "preview" | "edit" | "comments" | "reject"
export type PlanDraft = {
  id: string
  stage: PlanStage
  markdown: string
  comments: string
  destination: string
  /** The access the session takes when the plan is applied (`m` cycles it). */
  permission: PlanApplyPermission
  scroll: number
  /** How far the Review panel is scrolled when it is taller than its room; the wheel moves it while the pointer is over it. */
  reviewScroll: number
  /** Where the Review panel sat on the last frame (0-based cells), so a wheel report can tell which panel it is over. */
  reviewBox?: { left: number; right: number; top: number; bottom: number; overflow: boolean }
  /** The drawn plan, one entry: the rows of the last markdown and width, so scrolling does not draw the plan again. It goes with the draft. */
  drawn?: { key: string; rows: Line[] }
  editor: ReturnType<typeof createEditor>
  note: string
}

export function renderPlanReviewPage(input: { record: PlanReviewRecord; draft: PlanDraft; pending: boolean; width: number; height: number; index: number; count: number; /** How the chat draws an answer (`messageRenderer`, concealed or not): the plan is drawn the same way. */ renderer: "plain" | "markdown" | "full"; markdown: MarkdownStyle }): { rows: Line[]; cursor?: { row: number; col: number } } {
  const { record, draft, pending, width, height } = input
  const compact = width < 70
  const editing = draft.stage !== "preview"
  const room = Math.max(4, width - 4)
  const weight = width < 110 ? 2 : 3
  const side = compact ? 0 : columns(room, [weight, 1])[1]!
  const main = compact ? room : room - side - 1
  const textRoom = compact ? main : main - 4
  draft.editor.setVisualWidth(textRoom)
  const primary = record.phase === "plan" ? "accept" : "apply"
  const hints = !pending ? "←→ review · ↑↓ scroll · esc back" : draft.stage === "preview" ? width < 90 ? `↵ ${primary} · e edit · c notes · r reject · esc` : `enter ${primary} · a accept · e edit · c comments · r reject · t agent · m access · esc close` : draft.stage === "reject" ? "enter reject · esc preview" : `ctrl-o ${primary} · ctrl-s save · esc preview`
  const status = pending ? "Pending" : record.reply?.action ?? "Interrupted"
  const meta: Line[] = [
    [{ text: "Status  ", fg: "primary" }, { text: status, fg: "text" }],
    [{ text: "Phase   ", fg: "primary" }, { text: record.phase, fg: "text" }],
    [{ text: "Agent   ", fg: "primary" }, { text: draft.destination, fg: "text" }],
  ]
  // What applying does to the permissions, said before the keypress (a planning-only packet accepts and changes nothing); a saved apply says what it did.
  const access = pending ? record.phase === "plan" ? undefined : draft.permission : record.reply?.action === "apply" ? record.reply.permission : undefined
  if (access) meta.push([{ text: "Access  ", fg: "primary" }, { text: PLAN_APPLY_LABELS[access], fg: pending && access === "full" ? "warning" : "text" }])
  if (draft.comments) meta.push([{ text: "Comments  ", fg: "primary" }, { text: `${draft.comments.length} chars`, fg: "text" }])
  if (record.reply?.reason) meta.push([{ text: "Reason  ", fg: "primary" }, { text: `${record.reply.reason.length} chars`, fg: "text" }])
  if (record.phase === "plan") meta.push([], [{ text: "Planning only", fg: "warning" }])
  const reviewBody = meta.flatMap((line) => wrapSpans(line, Math.max(4, compact ? room : side - 4)))
  const panelsHeight = Math.max(4, height - 4)
  const mainHeight = compact ? Math.max(3, panelsHeight - Math.min(7, reviewBody.length + 2) - 1) : panelsHeight
  const visible = Math.max(1, mainHeight - (compact ? 2 : 4))
  const visual = draft.editor.visualLines()
  let cursorRow = visual.findLastIndex((row) => row.start <= draft.editor.cursorOffset)
  cursorRow = Math.max(0, cursorRow)
  if (editing) draft.scroll = editorTop(draft.editor, visual, visible)
  const body = editing ? visual.map((row, index) => fieldRow(draft.editor, row, { row: index - draft.scroll, rows: visible })) : planRows({ draft, source: [draft.markdown.replace(/^\s*#\s+[^\n]+\n{1,2}/, ""), ...(draft.comments ? [`## Implementation comments\n\n${draft.comments}`] : []), ...(record.reply?.reason ? [`## Rejection reason\n\n${record.reply.reason}`] : [])].join("\n\n"), room: textRoom, renderer: input.renderer, markdown: input.markdown })
  draft.scroll = Math.max(0, Math.min(draft.scroll, body.length - visible))
  const title = draft.stage === "preview" ? record.title || "Plan" : draft.stage === "edit" ? "Edit plan" : draft.stage === "comments" ? "Implementation comments" : "Reject reason"
  const reviewHeight = compact ? panelsHeight - mainHeight - 1 : panelsHeight
  const reviewVisible = Math.max(1, reviewHeight - (compact ? 2 : 4))
  draft.reviewScroll = Math.max(0, Math.min(draft.reviewScroll, reviewBody.length - reviewVisible))
  const reviewTop = 2 + (compact ? mainHeight + 1 : 0)
  const reviewLeft = 2 + (compact ? 0 : room - side)
  draft.reviewBox = { left: reviewLeft, right: 2 + room - 1, top: reviewTop, bottom: reviewTop + reviewHeight - 1, overflow: reviewBody.length > reviewVisible }
  const groups = compact ? [[{ title, body: body.slice(draft.scroll, draft.scroll + visible), active: true }], [{ title: "Review", body: reviewBody, scroll: draft.reviewScroll }]] : [[{ title, body: body.slice(draft.scroll, draft.scroll + visible), weight, active: true }, { title: "Review", body: reviewBody, weight: 1, scroll: draft.reviewScroll }]]
  const grid = panelGrid({ rows: groups, width: room, heights: compact ? [mainHeight, panelsHeight - mainHeight - 1] : [panelsHeight], compact, padding: !compact })
  const header: Line = [{ text: `${width < 90 ? "Plan" : "Plan review"}${input.count > 1 ? ` · ${input.index + 1}/${input.count}` : ""}`, fg: "primary", bold: true }]
  // Keep a single header hint row even on a narrow terminal.
  const rows: Line[] = [spread(header, [{ text: hints, fg: "muted" }], width), [], ...grid.map((row) => [{ text: "  " }, ...row]), [{ text: draft.note || (body.length > visible ? `${draft.scroll + 1}–${Math.min(body.length, draft.scroll + visible)} / ${body.length}` : ""), fg: draft.note ? "warning" : "muted" }]]
  while (rows.length < height) rows.push([])
  const cursor = editing && cursorRow >= draft.scroll && cursorRow < draft.scroll + visible ? { row: 2 + 2 + cursorRow - draft.scroll, col: 2 + (compact ? 0 : 2) + textWidth(graphemes(draft.editor.text).slice(visual[cursorRow]!.start, draft.editor.cursorOffset).join("")) } : undefined
  return { rows: rows.slice(0, height).map((row) => fit(row, width)), ...(cursor ? { cursor: { row: Math.min(height - 1, cursor.row), col: Math.min(width - 1, cursor.col) } } : {}) }
}

/**
 * The plan drawn as the chat draws an answer (`assistantBody`: the tier's markdown style, diagrams, callouts and tables). Only the last
 * drawing is kept, for the plan, width, renderer and diagram module it was made with, so a held arrow key moves a window over the same rows.
 */
function planRows(input: { draft: PlanDraft; source: string; room: number; renderer: "plain" | "markdown" | "full"; markdown: MarkdownStyle }): Line[] {
  const { draft, source, room, markdown } = input
  // The chat shows a diagram as source at `markdown`; this page has always drawn it, so only `plain` keeps the text raw.
  const renderer = input.renderer === "plain" ? "plain" : "full"
  const key = `${room}:${renderer}:${styleKey(markdown)}:${mermaidGeneration()}:${source}`
  if (draft.drawn?.key === key) return draft.drawn.rows
  const rows = assistantBody({ text: source, renderer, markdown, details: {}, detailsAll: false } as unknown as Parameters<typeof assistantBody>[0], room)
  draft.drawn = { key, rows }
  return rows
}
