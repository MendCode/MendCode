import type { ForegroundState, Goal, ItemId, ItemKind, PermissionMode, QueueId, RenderNode, RequestId, SessionEvent, TurnId } from "@mendcode/protocol"
import { glyphs as defaultGlyphs, type Glyphs, type Line, type Span } from "../ui/theme"
import { leavesOpen, withoutUnfinished } from "@mendcode/protocol/unfinished"
import { answeredChat, peerAnswerRow } from "./peer-answer"
import { FOLD_ANSWER } from "./tool-frame"
import { splitGraftTally } from "./graft-tally"
import type { ToolView, TranscriptHooks } from "../extensions/hooks"
import type { RunningItem } from "./turn-state"
import { toolArgs, type ToolArgs } from "../extensions/tool-args"
import { TRANSCRIPT_ITEMS, type TranscriptItem } from "@mendcode/extension-api/views"
import { toolDataField } from "./tool-card-data"
import { errorBox, statusLine, FULL_REASONING_ROWS, reasoningLabelOf, type Attachment, type TurnEnd } from "./chat-blocks"
import { detailsDefaults, markdownStyleFor, renderMarkdown, wrapSpans } from "./markdown"
import { setColorOverrides } from "../ui/theme"
import { ID_PREFIXES, parseMarkdownColors, parseToolRail, toolRailShown, usageContext } from "@mendcode/protocol/wire"
import { mermaidGeneration } from "./mermaid-lazy"
import { commandColor } from "./command-paint"
import { goalCardRows, goalCardTitle, type GoalCard } from "./goal"
import { limitCardLine, limitCardRows, type LimitCard, type UsageLimitView } from "./usage-limit"
import { hasSecretMarker, maskSecretMarkers } from "./secret-markers"
import { graftTraceRender } from "./graft-map"
import { DIFF_OPEN_ROWS, FOLD_CARD, FOLD_PAGE, growsByPage, isCompactTool, isFileEdit, parseToolTitle, SPINNER_FRAMES, splitDiffAt, TOOL_PAGE_LINES, type ToolLevel } from "./tool-card"
import { countsOf } from "./tool-summary"
import { DEFAULT_IMAGE_ROOM, generatedImageCaps, IMAGE_TOOLS, imageWaitConfig, type ImageRoom } from "./image-wait"
import { callArgs, type CallArgs } from "./tool-data"
import { keyText } from "../ui/key-labels"
import { todayTimeOrDateTime } from "./time"
import { fit } from "./deck"
import { formatElapsed } from "./time"
import { DEFAULT_TUI_PROFILE, timestampPlace, type TuiProfile } from "./tui-profile"
import { toolDesignOf } from "./tool-design"
// The start registers the profiles' tool designs through this module, so the designs add no module of their own to the start.
export { registerToolDesignFiles } from "./tool-design"
import { commentsOf } from "./reply-comments"
import type { MessageStyle } from "@mendcode/extension-api"
import type { AssistantMessageModel, CompactionCardModel, ReasoningModel, ToolCardModel, ToolRowModel, TurnStatusModel, UserMessageModel, ViewModels } from "@mendcode/extension-api/views"
import { plainViewHost, type ViewHost } from "./views"
import { assistantBody } from "./message-views"
import { textWidth } from "./wrap"
import { generatedImagePath, imageActionRow, shownImagePath } from "./image-actions"
import { carryMeta, copyOf, foldOf, gutterOf, isHeading, isStrip, markFold, pictureOf, softWrapOf, type CopyRegion } from "./line-meta"
import { createUsageNotes, type CompactNoticeConfig, type UsageNote } from "./usage-notes"
import { modelLabel } from "./model-label"
import { type ChildDone, childDoneRows, parseChildNotice } from "./child-done"
import { compactionFacts, compactionStyle, legacyCompaction, type Compaction } from "./compaction-panel"

/** Tools whose whole result is one line worth reading collapsed (a web search's queries), instead of a line count. */
const INLINE_RESULT_TOOLS = new Set(["web_search"])
/** Tools that ask the user a question (MendCode's own, Claude Code's): their running call hides behind the question card. */
const QUESTION_TOOLS = new Set(["question", "AskUserQuestion"])

/** A collapsed card's hint: the line count, or the result itself for INLINE_RESULT_TOOLS (truncated to `room`). */
function collapsedSummary(tool: string | undefined, output: string[], room: number) {
  const count = `${output.length} line${output.length === 1 ? "" : "s"}`
  if (!INLINE_RESULT_TOOLS.has(tool ?? "") || output.length !== 1 || room < 12) return count
  const line = output[0]!.trim()
  if (textWidth(line) <= room) return line
  let out = ""
  for (const char of line) {
    if (textWidth(out + char) > room - 1) break
    out += char
  }
  return `${out}…`
}

export type Block = {
  itemId: ItemId
  turnId: TurnId
  /** `status` is the synthetic end-of-turn block (completion line, error box); it has no item behind it. */
  kind: ItemKind | "status"
  text: string
  title?: string
  status?: "running" | "ok" | "error" | "cancelled" | "interrupted" | "unknown"
  images?: number
  /** The search pattern of a finished grep or glob call (from the call's arguments), for its one-line card. */
  pattern?: string
  /** The call arguments a card draws from (a sub-agent's agent and model), picked from the call's JSON. */
  args?: CallArgs
  /** The call's whole arguments for tool renderers of extensions, parsed once when it finished. */
  input?: ToolArgs
  /** Attached files (name when the client sent one, mime), for the user message's chips. */
  attachments?: Attachment[]
  /** A system notice queued as a message (a background task ended), not something the user typed. */
  notice?: true
  /** A tool's declared presentation (renderSpec@1), drawn by rich views instead of its text. */
  render?: RenderNode
  /** A tool call the engine made for the agent (the code-map orientation), not one the model asked for. */
  injected?: true
  /** The user's own `!command`: a user message whose text is the raw command. */
  shell?: true
  /** With `shell`: `!!command`, kept out of what the model reads. */
  local?: true
  /** Small facts the tool reported on completion (a shell's `exitCode`/`durationMs`, a task's `toolCalls`). */
  meta?: Record<string, string | number | boolean>
  /** When the item started and completed (ms since epoch, from the events' `at`). */
  at?: number
  endAt?: number
  /** How the turn ended, for `status` blocks. */
  end?: TurnEnd
  /** On the synthetic marker that stands for a run of undone turns: how many messages were undone. */
  undone?: number
  /** On the synthetic card a goal event leaves (docs/goals.md): what changed and the goal as it was then. */
  goal?: GoalCard
  /** On the synthetic card a usage limit leaves when it pauses a turn or the turn resumes (docs/usage-limit.md). */
  limit?: LimitCard
  /** On the synthetic line a usage event leaves (cache miss, thinking left off, what a compaction cost); drawn only when the `cacheNotices` setting is on. */
  note?: UsageNote
  /** On a separator a `transcript` view put above a block (docs/views.md): its rows, drawn as they are. */
  rows?: Line[]
  /** A message sent to a chat another machine runs, before that machine's copy of it arrives (`sending.add`); `note` says why it waits or failed. */
  sending?: { state: "sending" | "waiting" | "failed"; key: string; note?: string }
  /** The seq of the event that made the block: older history let go (`release`) is everything before a seq. */
  seq?: number
}

/** `spans` carry style; `text` is the same content as plain text (tests, search, width). */
/** `gutter`: leading cells that are chrome (inset, lead glyph); `soft`: the row only continues a wrapped line (see `line-meta`). */
export type ViewLine = { text: string; spans: Line; kind: ItemKind | "gap" | "status"; itemId?: ItemId; row?: number; gutter?: number; soft?: "space" | "none"; fold?: number; /** The whole row is one control (`markStrip`). */ strip?: true; /** `copy` buttons drawn in the row (code, table, list, quote and diagram headers). */ copy?: readonly CopyRegion[]; image?: ImageRow }

/** One of the rows an inline image takes: which attachment, its cells, and where it starts (column) and which row of it this is. */
/** The picture index of a chart starts here, past any attachment's. */
const CHART_INDEX = 10_000

/** `row` with the cells `[from, from + count)` replaced by blanks without a colour; the cells before and after keep their spans. */
function blankCells(row: Line, from: number, count: number): Line {
  const [before, after]: [Line, Line] = [[], []]
  let at = 0
  for (const span of row) {
    let [head, tail] = ["", ""]
    for (const char of span.text) {
      const size = textWidth(char)
      if (at + size <= from) head += char
      else if (at >= from + count) tail += char
      at += size
    }
    if (head) before.push({ ...span, text: head })
    if (tail) after.push({ ...span, text: tail })
  }
  return [...before, { text: " ".repeat(count) }, ...after]
}

/**
 * A sub-agent an engine reports inside its own session (Claude Code's Agent tool; packages/engine-claude/src/protocol.ts): the call
 * is a tool item of the conversation, and what the sub-agent does is a transcript of its own that the chat can show in its place.
 */
export type AgentThread = {
  /** The item of the call in the parent conversation. */
  itemId: ItemId
  description: string
  agent: string
  background: boolean
  running: boolean
  status: "running" | "ok" | "error" | "interrupted" | "cancelled"
  /** Stopped by the user's esc and not yet followed by another turn: it is shown as stopped, to be started again (`/relaunch`). */
  stoppedByUser?: true
  /** Why it ended when nothing it did ended it: "engine exited" once the process that ran it is gone. */
  endReason?: string
  startedAt: number | undefined
  endedAt: number | undefined
  /** Tools it has called, the title of the latest, and the tokens it used once it has ended. */
  tools: number
  last: string | undefined
  tokens: number | undefined
  /** What it does now (its latest open item), its finished steps (tool calls, thoughts, messages) and when the step in progress began. */
  current: RunningItem | undefined
  steps: number
  stepAt: number | undefined
  /** The model it runs on, when its engine says (Claude Code's sub-agents do), or until then the one its call asked for; never its parent's. */
  model?: string
}
type ItemEvent = Extract<SessionEvent, { type: "item.started" | "item.delta" | "item.completed" }>
type TurnEndEvent = Extract<SessionEvent, { type: "turn.completed" | "turn.cancelled" | "turn.interrupted" | "turn.failed" }>
const TURN_ENDS = new Set<string>(["turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed"])
/** The most of a sub-agent's last answer a thread keeps for its call's card. */
const AGENT_ANSWER_CHARS = 8_000

/** What the daemon says of a child session a background `task` call started: the card of the call follows it. */
export type ChildTaskView = { state: "queued" | "running" | "needs_input" | "completed" | "failed" | "cancelled" | "interrupted"; result: string; calls?: number; endedAt?: number; /** Its latest generation, what that ran on and for how long: the finished row of an older notice that does not say it. */ generation?: number; engine?: string; model?: string; ms?: number }
const CHILD_ACTIVE: ReadonlySet<ChildTaskView["state"]> = new Set(["queued", "running", "needs_input"])
const isTurnEnd = (event: SessionEvent): event is TurnEndEvent => TURN_ENDS.has(event.type)
const bySeq = (a: SessionEvent, b: SessionEvent) => a.seq - b.seq
/** Blocks named after the event that made them (`note:<seq>:<i>`, `goal:<seq>`, …): the seq the walk in `joinOlder` reads. */
const SEQ_NAMED = /^(?:note|goal|limit|checkpoint|agent-end):(\d+)/
type ThreadState = { transcript: { apply(event: SessionEvent): void; prepend(events: readonly SessionEvent[], missed?: readonly SessionEvent[]): void; setMode(next: PresentationMode): void; setAppearance(next: Partial<TuiProfile> & { reasoning: string; toolOutput: string }): void }; tools: number; last: string | undefined; model: string | undefined; open: Map<ItemId, RunningItem>; steps: number; stepAt: number | undefined; /** The text of its last answer: the result its call's card shows once it ends. */ answer?: string | undefined; /** Each time it ended, by the seq of that event: a message sent to it afterwards starts it again. */ ends: Map<number, Pick<ChildDone, "state" | "result" | "model" | "ms">>; ended: { status: "ok" | "error" | "interrupted" | "cancelled"; at: number; tools: number; tokens: number; durationMs: number; byUser: boolean; reason?: string } | undefined }

export type ImageRow = { sha256: string; index: number; row: number; rows: number; cols: number; col: number }

/**
 * The transcript's view of the inline images (ui/app/image-cards.ts). `slot` answers with the cells an attachment takes within
 * `maxCols` columns, or undefined while it is not shown (not loaded yet, unsupported, images off); `generation` changes whenever
 * any answer may differ, so cached layouts follow.
 */
export type TranscriptImages = {
  generation(): number
  /** Whether charts are painted as pictures now (the same condition as for attachments). */
  charts?(): boolean
  /** With `maxRows` the caller has set both bounds (a generated picture); without, the inline images' own bounds apply too. */
  slot(sha256: string, maxCols: number, maxRows?: number): { cols: number; rows: number } | undefined
}

/**
 * A finished block's rows at one layout (`key`). The rows go when the block falls out of `ROWS_CACHE_BLOCKS`; the count stays.
 * A reasoning block also keeps the layout before (`other`): its cap follows the viewport's height, and one frame can ask for two
 * heights (the sticky prompt takes a row), so without it every reasoning block was laid out twice per frame.
 */
type Cached = { key: string; count: number; lines: ViewLine[] | undefined; other?: Cached }

/**
 * Blocks whose laid-out rows stay in memory (most recently drawn first to keep). Scrolling up through a long history lays
 * out every block it passes; without a bound the rows of all of them stay (about 5 KB of heap per message, 50 MB after
 * a 10,000 message scroll). An older block keeps only its row count and is laid out again when it comes into view.
 */
export const ROWS_CACHE_BLOCKS = 600
/** A tool card of more rows than this is a diff shown whole; only the last few of them keep their rows, more than a screen ever shows. */
const LONG_CARD_ROWS = 60
const ROWS_CACHE_LONG = 8

const TOOL_TAIL_LINES = 4
const INDENT = "  "
/** Columns of padding on both sides of the session column in balanced and full (v1's container `paddingLeft/Right 2`). */
const GUTTER = 2
/** How little of a tool card the full view shows: one row (`line`) or a short preview capped by kind (`brief`). */
type ToolDensity = "line" | "brief"
/** Calls whose card is a plan, a question or a lookup the reader acts on: the full view's density leaves them as they are. */
const DENSITY_EXEMPT = new Set(["todo", "question", "plan_submit", "remember", "session_search", "session_read", "session_notes", "computer_capture", "computer_key", "computer_session", "computer_observe", "computer_code", "bot_note", "bot_skill", "bot_schedule"])
const DEFAULT_REASONING_ROWS = 7
/**
 * Blocks laid out at first: the newest ones. Already loaded older blocks are laid out when the reader reaches
 * the window's top (`loadOlder`); the app fetches another event page once all loaded blocks are laid out.
 */
export const WINDOW_BLOCKS = 400
/** Blocks added to the window each time the reader reaches its top. */
export const WINDOW_STEP = 200
/**
 * Blocks a chat keeps once the reader is back at the bottom after reading far up (`release`): the default window and one step above
 * it, the same 600 blocks whose rows `ROWS_CACHE_BLOCKS` keeps, so nothing kept is laid out again. Like Codex's bounded window, unlike
 * opencode's, which holds every message it ever loaded: the older history is fetched again, page by page, when the reader goes back up.
 */
export const RELEASE_KEEP = WINDOW_BLOCKS + WINDOW_STEP
/**
 * Older history is let go only past two more steps: a reader who went a few pages up and back keeps them, and each release frees at
 * least that much, so going up and down near the top of the kept part never fetches the same pages over and over.
 */
export const RELEASE_AT = RELEASE_KEEP + 2 * WINDOW_STEP

/** v1's reasoning body height: clamp(floor(viewport × 0.32), 4, 14) rows. */
function reasoningRowsFor(height: number) {
  return Math.min(14, Math.max(4, Math.floor(height * 0.32)))
}

/**
 * How much of a turn the transcript shows. Minimal: messages, one summary line per run of tools,
 * no reasoning. Balanced: tool cards with a live tail, reasoning as a one-line summary. Full: tool
 * output and reasoning expanded (reasoning bounded to FULL_REASONING_LINES).
 */
export type PresentationMode = "minimal" | "balanced" | "full"
export const PRESENTATION_MODES: readonly PresentationMode[] = ["minimal", "balanced", "full"]

/**
 * Client-side projection of one session's events. Pure data: no timers, no IO, no renderer.
 * Finished blocks are wrapped once per width and cached; only the live block is re-wrapped,
 * and the viewport reads just the visible slice (the fix for the O(n)-per-token redraw, FC-35).
 */
export function createTranscript(options: { /** Where the slash command a sent message starts with ends; undefined when it starts with none. */ commandOf?: (text: string) => number | undefined; /** The short answer a message typed while a turn ran got, drawn under it. */ quickReply?: (message: { itemId: string; text: string; at?: number | undefined }) => string | undefined; appearance?: Partial<TuiProfile>; /** The full tier: what the sub-agent of a `task` call runs on, by its session id or, while it runs, by what it was asked. */ subagentRun?: (ref: { taskId?: string; description: string }) => Span[] | undefined; glyphs?: Glyphs; mode?: PresentationMode; frame?: () => number; /** False while motion is reduced (setting, env or screen-reader mode): animated cards hold their first frame. */ motion?: () => boolean; now?: () => number; agent?: () => string; hooks?: TranscriptHooks; views?: ViewHost; secretTail?: (n: number) => string | undefined; images?: TranscriptImages; /** How a model id is shown on a turn's end line and a sub-agent card; the app passes the catalog's names, the default prettifies the id. */ modelLabel?: (id: string) => string; /** The notice before a compaction (usage-notes.ts); absent or returning undefined, none is said. */ compactNotice?: () => CompactNoticeConfig | undefined; /** What the terminal gives a generated picture (its rows and cell size): the wait canvas and the finished picture share that box. */ imageRoom?: () => ImageRoom; /** Whether the daemon still runs the session's background item named `description` (a background sub-agent outlives its turn). */ backgroundRunning?: (description: string) => boolean; /** The child session a background `task` call started, by its id or what it was asked: its card follows the child like a call the session waits for. */ childTask?: (ref: { taskId?: string; description: string }) => ChildTaskView | undefined; /** How many of the session's shells and sub-agents run now, for the latest turn's closing line (`timestamps: bottom`). */ background?: () => { shells: number; agents: number }; /** Whether an edit's diff is drawn split; absent, `diffView` decides by the transcript's width. A preview narrower than the chat it shows decides by the chat's. */ splitDiff?: (width: number) => boolean } = {}) {
  const g = options.glyphs ?? defaultGlyphs()
  const shownModel = options.modelLabel ?? ((id: string) => modelLabel(id))
  const images = options.images
  const secretTail = options.secretTail
  /** A block with its `‹secret:N›` markers drawn as `‹secret ··<tail>›` (docs/secrets.md); the block itself keeps the marker. */
  const withSecretTails = (block: Block): Block => {
    if (!secretTail || !(hasSecretMarker(block.text) || (block.title !== undefined && hasSecretMarker(block.title)))) return block
    return { ...block, text: maskSecretMarkers(block.text, secretTail), ...(block.title !== undefined ? { title: maskSecretMarkers(block.title, secretTail) } : {}) }
  }
  /** Terminal extensions' markdown transforms and tool renderers; absent without extensions. */
  const hooks = options.hooks
  /** Custom views and the built-in renderers of the message and tool-card slots (docs/views.md). */
  const views = options.views ?? plainViewHost(g)
  /** Spinner frame for running tool cards (advanced by the app's pulse while a turn runs). */
  const frame = options.frame ?? (() => 0)
  const now = options.now ?? Date.now
  const imageRoom = options.imageRoom ?? (() => DEFAULT_IMAGE_ROOM)
  const roomKey = () => {
    const room = imageRoom()
    return `${room.rows}x${room.cell.width}x${room.cell.height}`
  }
  /** A finished image tool's picture: drawn in the box of its wait canvas rather than the inline images' default bounds. */
  const generatedPicture = (block: Block) => block.kind === "tool_call" && IMAGE_TOOLS.has(parseToolTitle(block.title).name)
  let mode: PresentationMode = options.mode ?? "balanced"
  let toolsExpanded = mode === "full"
  /** ctrl+o: every tool card shows a page of its whole body (and reading calls stop folding). Independent of the view. */
  let toolsOpenAll = false
  /** Cards the reader opened (true) or closed (false) one by one; absent follows the view and ctrl+o. */
  const toolOpen = new Map<ItemId, boolean>()
  /** The page of an opened card, from 0. */
  const toolPage = new Map<ItemId, number>()
  /** What an open find bar opened to show its hits (see `revealFind`): cards with the state they had. */
  const revealedCards = new Map<ItemId, boolean | undefined>()
  let reasoningVisibility: TuiProfile["reasoning"] = "auto"
  let toolOutput: TuiProfile["toolOutput"] = "auto"
  /** True once `setAppearance` ran: a thread created later gets the same appearance. */
  let appearanceChanged = false
  let doneSymbol = g.done
  /** Items opened one by one (a long user message, a compaction summary). */
  const openItems = new Set<ItemId>()
  /** Expanded or collapsed `<details>` blocks of a message, one entry per block (`itemId#ordinal`); absent means the block's own default. */
  const detailsState = new Map<string, boolean>()
  const compactionUpdates = new Map<TurnId, Extract<SessionEvent, { type: "compaction.updated" }>>()
  /** The context a compaction replaced and the context of the first model call after it packed (`packedAt` is that event's seq): its divider's size. */
  const compactionSizes = new Map<TurnId, { before?: number; limit?: number; packedAt?: number; after?: number }>()
  const compactionShift = (turnId: TurnId) => {
    const size = compactionSizes.get(turnId)
    return size?.before !== undefined && size.after !== undefined ? { before: size.before, after: size.after, ...(size.limit ? { limit: size.limit } : {}) } : undefined
  }
  /** A compaction's rows follow its size: rows laid out before the size was known are not reused once it is. */
  const sizeKey = (turnId: TurnId) => {
    const shift = compactionShift(turnId)
    return shift ? `:s${shift.before},${shift.after},${shift.limit ?? ""}` : ""
  }
  const sizeBefore = (usage: typeof lastUsage) => (usage?.contextTokens ? { before: usage.contextTokens, ...((usage.compactAt ?? usage.contextWindow) ? { limit: usage.compactAt ?? usage.contextWindow } : {}) } : {})
  /**
   * The sizes a page cut split, once an older page joined without a replay. A loaded compaction that came before every loaded model
   * call did not know the context it replaced: the page's last call (`pageUsage`, before any loaded event is applied again) is that
   * context. A compaction of the page that packed after the page's last call takes its size afterwards from the first loaded call.
   */
  function sizesAcrossCut(pageUsage: typeof lastUsage, loadedFrom: number | undefined) {
    if (loadedFrom === undefined) return
    let firstCall: Extract<SessionEvent, { type: "usage.recorded" }> | undefined
    let first: Extract<SessionEvent, { type: "compaction.updated" }> | undefined
    for (const event of history.values()) {
      if (event.seq < loadedFrom) continue
      if (event.type === "usage.recorded") {
        const writing = compactionSizes.get(event.turnId)
        if (!(writing?.packedAt !== undefined && event.seq < writing.packedAt) && (!firstCall || event.seq < firstCall.seq)) firstCall = event
      } else if (event.type === "compaction.updated" && event.state === "writing" && (!first || event.seq < first.seq)) first = event
    }
    const redraw = (turnId: TurnId) => {
      for (const block of blocks) if (block.kind === "compaction" && block.turnId === turnId) cache.delete(block.itemId)
    }
    const loadedSize = first && first.seq < (firstCall?.seq ?? Infinity) ? compactionSizes.get(first.turnId) : undefined
    if (loadedSize && loadedSize.before === undefined && pageUsage?.contextTokens) {
      Object.assign(loadedSize, sizeBefore(pageUsage))
      redraw(first!.turnId)
    }
    const after = firstCall ? usageContext(firstCall) : undefined
    if (after === undefined) return
    for (const [turnId, size] of compactionSizes) {
      if (size.packedAt === undefined || size.packedAt >= loadedFrom || size.after !== undefined) continue
      size.after = after
      redraw(turnId)
    }
  }
  /** The first model call after a compaction packed gives its size afterwards; a call that writes the memory does not count. */
  function sizeAfterCompaction(event: Extract<SessionEvent, { type: "usage.recorded" }>) {
    const context = usageContext(event)
    if (context === undefined || compactionUpdates.get(event.turnId)?.state === "writing") return
    for (const [turnId, size] of compactionSizes) {
      if (size.packedAt === undefined || size.after !== undefined || event.seq <= size.packedAt) continue
      size.after = context
      for (const block of blocks) if (block.kind === "compaction" && block.turnId === turnId) cache.delete(block.itemId)
    }
  }
  /** What the transcript shows: the log's blocks without undone turns, with one marker line where a run of them was. */
  const blocks: Block[] = []
  /** Every block of the log in order, undone turns included (their events stay in the log; `turn.restored` brings them back). */
  const all: Block[] = []
  /** Sent messages not in the log yet (`keepSendingLast`). */
  const sendingBlocks: Block[] = []
  const byItem = new Map<ItemId, Block>()
  const undoneTurns = new Set<TurnId>()
  const deletedItems = new Set<ItemId>()
  /** Position of each visible block in `blocks`. */
  const index = new Map<ItemId, number>()
  /** Blocks added to the layout window above its default size, by scrolling up. */
  let conceal = true
  let appearance = { ...DEFAULT_TUI_PROFILE, ...options.appearance }
  let renderer = appearance.messageRenderer
  let timestamps = timestampPlace(appearance.timestamps)
  /** The tool cards' design (the `toolDesign` setting), resolved once per look: a card reads it, never looks it up. */
  let toolDesign = toolDesignOf(appearance.toolDesign)
  let username = appearance.showUsername ? appearance.username : ""
  /** How assistant Markdown is drawn in the current view: the `full` renderer's engine, calmer in balanced, plain in minimal. */
  const markdownStyle = () => markdownStyleFor({ profile: appearance, mode })
  if (options.appearance?.markdownColors) setColorOverrides(parseMarkdownColors(appearance.markdownColors).colors)
  let olderLoaded = 0
  let countsFirst = 0
  let countsGeneration = 0
  const cache = new Map<ItemId, Cached>()
  /** Blocks holding rows in `cache`, least recently used first. */
  const retained = new Set<ItemId>()
  /** Those of them that are long tool cards, least recently used first. */
  const longCards = new Set<ItemId>()
  const continuitySnapshot = new Map<string, import("@mendcode/protocol").ContinuitySummary>()
  const asyncRequests = new Map<RequestId, Extract<SessionEvent, { type: "server.request" }>>()
  const resolvedRequests = new Set<RequestId>()
  const continuity = new Map<string, import("@mendcode/protocol").ContinuitySummary>()
  const requests = new Map<RequestId, { kind: "approval" | "question"; title: string; detail: string; itemId?: ItemId }>()
  /** Per turn: when it started and the tokens its model calls used, for the completion line. */
  const turns = new Map<TurnId, { startedAt: number | undefined; model: string | undefined; input: number; output: number; reasoning: number; usage: boolean; items: number; agent?: string; shell?: true; /** Model calls, the prompt tokens read from the cache, and the cost while every call had a price (null once one did not). */ calls?: number; cacheRead?: number; costMicros?: number | null }>()
  /** Turns whose start came from `seedTurnStart`, not from a loaded page: the page that holds it joins by a replay. */
  const seededTurns = new Set<TurnId>()
  /** Rows of a reasoning body, from the last viewport height. */
  let reasoningRows = DEFAULT_REASONING_ROWS
  /** Tool calls that draw no row (a running question call, which its question card stands for); rebuilt when blocks change. */
  let collapsed: Set<ItemId> | undefined
  /** itemId → how little of a tool card the full view's `toolDensity` shows (absent: the level decides); rebuilt when blocks change. */
  let densities: Map<ItemId, ToolDensity> | undefined
  /** The latest turn end (its closing line says what still runs); rebuilt when blocks change. */
  let lastEnd: { id: ItemId | undefined } | undefined
  let queue: Array<{ queueId: QueueId; preview: string; delivery?: "queue" | "steer" | "restart"; /** Already with the engine, which reads it when the running tool ends: no longer droppable or editable. */ handed?: true; /** A system notice (a background task ended), not something the user typed. */ notice?: true }> = []
  let foreground: ForegroundState = "idle"
  /** What ended the last turn when it did not finish on its own: it is why a held queue waits. */
  let lastStop: "cancel" | "restart" | "interrupt" | undefined
  /** The title of the session whose interrupt cancelled the last turn; undefined when the user cancelled it or it ended another way. */
  let lastStopBy: string | undefined
  let permissionMode: PermissionMode = "ask"
  /** Whether an event gave the state and the mode; and whether the daemon did (`seedState`): then no page back changes them. */
  const heard = { foreground: false, permission: false, seeded: false }
  /** The session's last model call: its model and the context it used (input + cache read + output tokens). */
  let lastUsage: { provider: string; model: string; contextTokens: number | undefined; /** When the provider received the call: its prompt cache's lifetime counts from here. */ callAt?: number; /** The window the engine states, when it manages its own context. */ contextWindow?: number; /** The engine's figures disagreed and the tokens were clamped to the window. */ contextApprox?: boolean; /** Where MendCode packs this session, as the engine said with that call. */ compactAt?: number } | undefined
  const usageNotes = createUsageNotes(options.compactNotice ? { notice: options.compactNotice } : {})
  /** When the latest turn started and, once it ended, when (the activity card's run time). */
  let turnClock: { startedAt: number; endedAt?: number } | undefined
  let activeTurn: TurnId | undefined
  /** When the latest of the ended turns started: a sub-agent the user stopped before it stays in sight (`stoppedByUser`). */
  let settledStart = 0
  /** The session's goal as the last `goal.changed` left it; undefined before one and after `/goal clear`. */
  let goal: Goal | undefined
  /** The last card of the goal in force, and when the goal last changed: that card follows it and has its buttons. */
  let goalCard: ItemId | undefined
  let goalAt = 0
  /** The goal's own turns say so once: the marks after the first, until the user writes or a goal card shows, are not drawn. */
  let goalContinuing = false
  const goalRepeats = new Set<ItemId>()
  /** Answers that went to another chat, and that chat's title: one row until the reader opens it. */
  const peerAnswers = new Map<ItemId, string>()
  /** The session's open usage-limit pause as the last `usage.limit` left it; undefined when nothing is paused. */
  let usageLimit: UsageLimitView | undefined
  let lastSeq = 0
  let totalLinesWidth = 0
  let lineCounts: number[] = []
  /** Blocks a delta grew since the last count, other than the last block. */
  const grown = new Set<ItemId>()
  /** Loaded history only, with one accumulated delta per item. Prepend can join pages cut inside a turn or item. */
  const history = new Map<number, SessionEvent>()
  const deltaSeqs = new Map<ItemId, number>()
  let firstSeq: number | undefined
  /** The seq of the event being applied: the blocks it makes carry it (`Block.seq`). */
  let applying = 0
  /** How many blocks were shown when `release` last ran: it looks again only once another step of them has arrived. */
  let releasedAt = 0
  /** How many log blocks there were at the last `rebuild` (undefined before one): `listBlocks` marks undone runs up to there. */
  let rebuiltAt: number | undefined

  function remember(event: SessionEvent) {
    switch (event.type) {
      case "item.delta": {
        const previousSeq = deltaSeqs.get(event.itemId)
        const previous = previousSeq === undefined ? undefined : history.get(previousSeq)
        if (previousSeq !== undefined) history.delete(previousSeq)
        history.set(event.seq, { ...event, text: byItem.get(event.itemId)?.text ?? (previous?.type === "item.delta" ? previous.text : "") + event.text })
        deltaSeqs.set(event.itemId, event.seq)
        return
      }
      case "item.completed": {
        const block = byItem.get(event.itemId)
        const deltaSeq = deltaSeqs.get(event.itemId)
        if (block && deltaSeq !== undefined) history.delete(deltaSeq)
        if (block) deltaSeqs.delete(event.itemId)
        history.set(event.seq, block ? { ...event, text: block.text } : event)
        return
      }
      case "turn.started":
      case "item.started":
      case "turn.reverted":
      case "turn.restored":
      case "message.revised":
      case "turn.completed":
      case "turn.cancelled":
      case "turn.interrupted":
      case "turn.failed":
      case "foreground.state":
      case "usage.recorded":
      case "session.permission":
      case "goal.changed":
      case "usage.limit":
      case "limit.checkpoint":
      case "queue.changed":
      case "server.request":
      case "server.request.resolved":
      case "continuity.updated":
      case "compaction.updated":
        history.set(event.seq, event)
    }
  }

  /** Counts every change to what the rows say (an event, older history, a new look); find compares it to know its hits are stale. */
  let revision = 0
  function invalidateCounts() {
    revision++
    totalLinesWidth = 0
    collapsed = undefined
    densities = undefined
    lastEnd = undefined
  }

  /** Index in `blocks` of the first laid-out block: everything before it waits for `loadOlder`. */
  const firstShown = () => Math.max(0, blocks.length - WINDOW_BLOCKS - olderLoaded)

  /** A log block joins the list; one of an undone turn is kept but not shown. */
  function add(block: Block) {
    block.seq ??= applying
    all.push(block)
    byItem.set(block.itemId, block)
    if (undoneTurns.has(block.turnId) || deletedItems.has(block.itemId)) return
    index.set(block.itemId, blocks.length)
    blocks.push(block)
    if (sendingBlocks.length) keepSendingLast()
  }

  /**
   * Messages this terminal sent to a chat another machine runs, shown as sent while that machine's copy of them is on its way. They
   * are not part of the log: they stay the last blocks, and each goes when its own item arrives.
   */
  function keepSendingLast() {
    // From the first of them on: what joined the log after them moves before them.
    const start = sendingBlocks.reduce((first, block) => { const at = index.get(block.itemId); return at !== undefined && blocks[at] === block ? Math.min(first, at) : first }, blocks.length)
    for (const block of [...blocks.splice(start).filter((block) => !block.sending), ...sendingBlocks]) { index.set(block.itemId, blocks.length); blocks.push(block) }
  }

  /** The queue id the other machine gave each sent message (`sending.sent`), by key: its copy may arrive in other words (a secret masked). */
  const taken = new Map<string, string>()
  /** What the copy's queue says each message reads, while some are on their way. */
  const queuedTexts = new Map<string, string>()
  /** User messages that arrived while some were on their way and were none of them, as far as known then. */
  const strangers: Array<{ text: string; queueId?: string }> = []
  /** The queue ids of the last messages that arrived: one may be here before its message shows as sent. */
  const here = new Set<string>()
  /** The message a turn started with: its first user item. */
  let opening: string | undefined
  /** The user message whose text comes next (`item.completed`), and the queue id it is known to have. */
  let arriving: { itemId: ItemId; queueId: string } | undefined
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
  /** Whether an arrived message is the one queued as `queueId`: by that id, or (joined to a running turn, which names no id) by its text. */
  const isCopy = (message: { text: string; queueId?: string }, queueId: string, sentText: string) => message.queueId === queueId
    || !(message.queueId && queuedTexts.has(queueId)) && oneLine(message.text) === oneLine(queuedTexts.get(queueId) ?? sentText)
  /** A user message's text arrived: the sent message it is leaves, so nothing shows twice. Someone else's message takes none of the ones still waiting. */
  function arrived(message: { itemId: ItemId; text: string; queueId?: string }) {
    const own = sendingBlocks.find((block) => block.sending!.state !== "failed" && block.sending!.key === message.itemId)
    if (own) return dropSending(own)
    if (message.queueId) {
      const queued = sendingBlocks.find((block) => block.sending!.state !== "failed" && taken.get(block.sending!.key) === message.queueId)
      if (queued) return dropSending(queued)
    }
    // Only legacy hub events without a protocol item id can stand in for a send by text.
    if (message.itemId.startsWith(`${ID_PREFIXES.item}_`)) return
    const legacy = sendingBlocks.find((block) => {
      if (block.sending!.state === "failed") return false
      const queueId = taken.get(block.sending!.key)
      return queueId ? isCopy(message, queueId, block.text) : oneLine(block.text) === oneLine(message.text)
    })
    if (legacy) dropSending(legacy)
    else strangers.push(message)
  }
  function dropSending(block: Block) {
    sendingBlocks.splice(sendingBlocks.indexOf(block), 1)
    taken.delete(block.sending!.key)
    if (!sendingBlocks.length) { strangers.length = 0; queuedTexts.clear() }
    const at = index.get(block.itemId)
    index.delete(block.itemId)
    cache.delete(block.itemId)
    if (at !== undefined && blocks[at] === block) {
      blocks.splice(at, 1)
      for (let i = at; i < blocks.length; i++) index.set(blocks[i]!.itemId, i)
    }
    invalidateCounts()
  }

  /** What `usage.recorded` and `compaction.updated` leave behind: one muted line each, shown only while the matching setting is on. */
  function addNotes(event: { seq: number; turnId: TurnId; at: number }, notes: readonly UsageNote[]) {
    notes.forEach((note, i) => add({ itemId: `note:${event.seq}:${i}` as ItemId, turnId: event.turnId, kind: "status", text: "", status: "ok", at: event.at, note }))
    if (notes.length) invalidateCounts()
  }

  /** The undone turns changed: the visible list is rebuilt from the log's blocks, a marker standing in each run of undone turns. */
  function rebuild() {
    cache.clear()
    rebuiltAt = all.length
    listBlocks()
    invalidateCounts()
  }

  /**
   * The visible list from the log's blocks: up to `rebuiltAt` (the log's length at the last undo, redo or revision) a marker
   * stands in each run of undone turns; a block added after it is hidden without one, as `add` hides it.
   */
  function listBlocks() {
    blocks.length = 0
    index.clear()
    const marked = rebuiltAt ?? 0
    let marker: Block | undefined
    let runMessages = 0
    let runTurns = new Set<TurnId>()
    for (let at = 0; at < all.length; at++) {
      const block = all[at]!
      if (deletedItems.has(block.itemId)) continue
      if (undoneTurns.has(block.turnId)) {
        if (at >= marked) continue
        if (!marker) {
          marker = { itemId: `undone:${block.turnId}` as ItemId, turnId: block.turnId, kind: "status", text: "", status: "ok", undone: 1, ...(block.at !== undefined ? { at: block.at } : {}) }
          cache.delete(marker.itemId)
          index.set(marker.itemId, blocks.length)
          blocks.push(marker)
          runMessages = 0
          runTurns = new Set()
        }
        runTurns.add(block.turnId)
        if (block.kind === "user_message" && !block.notice) runMessages++
        marker.undone = Math.max(1, runMessages || runTurns.size)
        continue
      }
      marker = undefined
      index.set(block.itemId, blocks.length)
      blocks.push(block)
    }
    keepSendingLast()
    planBlocks()
  }

  const ITEM_KIND: Readonly<Record<string, TranscriptItem["kind"]>> = { user_message: "user", agent_message: "assistant", reasoning: "reasoning", tool_call: "tool", compaction: "compaction", status: "status", artifact: "artifact" }

  /**
   * A `transcript` view's plan over the newest blocks (docs/views.md): some left out, the rest in its order, rows of its own above some.
   * Running blocks stay where they are and shown; nothing here changes what a block draws. Only with such a view installed.
   */
  function planBlocks() {
    if (blocks.length === 0 || !views.hasCustom("transcript")) return
    const start = Math.max(0, blocks.length - TRANSCRIPT_ITEMS)
    const window = blocks.slice(start)
    const plan = views.plan({ items: window.map((block) => ({ itemId: block.itemId, turnId: block.turnId, kind: ITEM_KIND[block.kind] ?? "status", ...(block.status !== undefined ? { status: block.status } : {}), ...(block.at !== undefined ? { at: block.at } : {}), ...(block.title ? { title: block.title.slice(0, 80) } : {}) })) })
    if (!plan) return
    const byId = new Map<string, Block>(window.map((block) => [block.itemId, block]))
    const pinned = (block: Block) => block.status === "running"
    const hidden = new Set(plan.hide.filter((id) => byId.has(id) && !pinned(byId.get(id)!)))
    const kept = window.filter((block) => !hidden.has(block.itemId))
    // The blocks that may move fill the places they leave in the order asked for; the rest follow in their own order.
    const places = kept.flatMap((block, at) => (pinned(block) ? [] : [at]))
    const first = [...new Set(plan.order)].flatMap((id) => (byId.has(id) && !hidden.has(id) && !pinned(byId.get(id)!) ? [byId.get(id)!] : []))
    const taken = new Set(first.map((block) => block.itemId))
    const sequence = [...first, ...kept.filter((block) => !pinned(block) && !taken.has(block.itemId))]
    const placed = [...kept]
    places.forEach((at, i) => { placed[at] = sequence[i]! })
    blocks.length = start
    // A block left out has no place: the index of the list before the plan would name another block.
    for (const block of window) index.delete(block.itemId)
    for (const block of placed) {
      const rows = plan.before[block.itemId]
      if (rows?.length) {
        const id = `plan:${block.itemId}` as ItemId
        cache.delete(id)
        index.set(id, blocks.length)
        blocks.push({ itemId: id, turnId: block.turnId, kind: "status", text: "", status: "ok", rows })
      }
      index.set(block.itemId, blocks.length)
      blocks.push(block)
    }
    invalidateCounts()
  }

  /** ctrl+o in balanced opens every fold (tool rows, long messages); full starts with tool details open and messages folded. */
  const detailsOpen = () => toolsExpanded && mode !== "full"
  /** ctrl+o opens the quotes of a sent set of comments in every view (docs/editor.md); the other long messages follow `detailsOpen`. */
  const commentsOpen = (block: Block) => toolsOpenAll && block.kind === "user_message" && appearance.commentFolded && block.text.includes("<mendcode_comments")
  /** Ctrl+O opens every collapsible `<details>` block along with the tool output. */
  const detailsAllOpen = () => toolsExpanded
  /** Whether an answer that went to another chat shows whole: as it was last clicked, else as ctrl+o left everything. */
  const answerOpen = (itemId: ItemId) => detailsState.get(`${itemId}:answer`) ?? (toolsOpenAll || detailsOpen())

  /**
   * The tool calls that draw no row. Every other call keeps at least its own row in every view: calls are never folded into a
   * count (`Read 5 files`, `N tools more`), so the user always sees what ran.
   */
  function collapsePlan() {
    if (collapsed) return collapsed
    const plan = new Set<ItemId>()
    collapsed = plan
    // While a question waits, the running call that asked it draws no row: the question card stands for it (it shows once answered).
    if ([...requests.values()].some((request) => request.kind === "question"))
      for (const block of blocks) if (block.kind === "tool_call" && block.status === "running" && QUESTION_TOOLS.has(parseToolTitle(block.title).name)) plan.add(block.itemId)
    return plan
  }

  /**
   * How much of each tool card the full view's `toolDensity` shows. `dense` (and any other view, `toolOutput` setting or ctrl+o)
   * leaves the plan empty: the level decides, as it always did. `standard` gives every call a short preview capped by kind. `calm`
   * keeps that preview for the calls that are still news (running, waiting for approval, failed, or the latest in the session) and
   * draws every other finished call as one row. A call never changes its own height when it finishes: an earlier one folds to its
   * row when the next call is added, which is the existing settle point of the tool runs.
   */
  function densityPlan() {
    if (densities) return densities
    const plan = new Map<ItemId, ToolDensity>()
    densities = plan
    const setting = appearance.toolDensity
    if (mode !== "full" || setting === "dense" || toolOutput !== "auto" || toolsOpenAll) return plan
    const cards = blocks.filter((block) => block.kind === "tool_call" && block.meta?.memorySaved !== true && !DENSITY_EXEMPT.has(parseToolTitle(block.title).name) && !isOrientation(block) && block.title !== "plan_submit")
    const latest = cards.at(-1)?.itemId
    for (const block of cards) {
      // A call that changed a file keeps its whole preview at every density: what was written is never folded to a row.
      if (isFileEdit(block.title)) continue
      const news = block.status !== "ok" && block.status !== "cancelled" || block.itemId === latest || isAwaiting(block.itemId)
      plan.set(block.itemId, setting === "calm" && !news ? "line" : "brief")
    }
    return plan
  }

  /** Whether a diff shows whole without a click (`diffLength`): the full view's default. */
  const diffsWhole = () => mode !== "minimal" && (appearance.diffLength === "full" || appearance.diffLength === "auto" && mode === "full")

  /** How much of a tool's card shows: a card the reader opened or closed keeps that; else ctrl+o, the `toolOutput` setting and the view decide. */
  function levelOf(block: Block): ToolLevel {
    const own = toolOpen.get(block.itemId)
    if (own) return "full"
    if (own === undefined && toolOutput === "auto" && toolsOpenAll) return "full"
    if (toolOutput === "collapsed") return "summary"
    // A finished change shows its whole diff where the setting says so; one the reader closed keeps to its first rows.
    if (own === undefined && block.status === "ok" && diffsWhole() && isFileEdit(block.title)) return "full"
    // Outside `minimal`, a call that changed a file shows its diff or content as the full view does.
    return toolOutput === "expanded" || mode === "full" || (mode === "balanced" && isFileEdit(block.title)) ? "preview" : "summary"
  }

  /** The engine's own code map (a `graph_map` the agent ran for orientation, not one the model asked for): one folded row or, opened, the card. */
  const isOrientation = (block: Block) => block.injected === true && block.status === "ok" && parseToolTitle(block.title).name === "graph_map" && typeof block.meta?.files === "number"

  /**
   * Whether the engine's code map draws as its card. A card the reader opened or closed keeps that; else ctrl+o opens it; else `codeMapCard`
   * decides (`auto`: open in the full view, one row in balanced). The minimal view keeps the row unless the reader opens it.
   */
  function mapOpen(block: Block) {
    const own = toolOpen.get(block.itemId)
    if (own !== undefined) return own
    if (levelOf(block) === "full") return true
    const setting = appearance.codeMapCard
    return mode !== "minimal" && (setting === "open" || (setting === "auto" && mode === "full"))
  }

  /** A click (or ctrl+x f) on a tool card's rows: open or close the card, or turn to its next page. */
  function toggleTool(block: Block, fold: number) {
    const id = block.itemId
    if (fold === FOLD_PAGE) {
      toolPage.set(id, (toolPage.get(id) ?? 0) + 1)
    } else {
      const open = isOrientation(block) ? mapOpen(block) : levelOf(block) === "full"
      toolOpen.set(id, !open)
      toolPage.delete(id)
    }
    cache.delete(id)
    invalidateCounts()
  }

  const isAwaiting = (itemId: ItemId) => [...requests.values()].some((request) => request.itemId === itemId)

  /** A tool that produced images (image generation) shows an image line, with the file path when its card text ends in one. */
  function styled(block: Block, width: number): Line[] {
    // v1's session column is padded by two: balanced and full inset everything so its panels start at column 3 and its tool rows at 5.
    const inset = mode === "minimal" ? 0 : GUTTER
    const lines = styledBody(block, width - inset)
    const under = block.kind === "tool_call" ? agentRow(block) : undefined
    if (under) lines.push(fit(under, width - inset))
    if (block.kind === "tool_call") foldWholeCard(block, lines)
    const rows = block.kind !== "tool_call" || !block.images ? lines : [...lines, ...imageRows(block, width - inset)]
    // A sent message that waits for, or was refused by, the machine that runs the chat says so under itself; one on its way says nothing.
    if (block.sending?.note && block.sending.state !== "sending") rows.push(fit([{ text: INDENT }, { text: block.sending.note, fg: block.sending.state === "failed" ? "error" : "muted" }], width - inset))
    const answer = quickReplyOf(block)
    if (answer) rows.push(...(mode === "minimal" ? [] : [[]]), ...wrapSpans([{ text: answer, fg: "body" }], width - inset, [{ text: `${g.child} `, fg: "accent" }]))
    return inset ? rows.map((row) => (row.length ? carryMeta(row, [{ text: " ".repeat(inset) }, ...row], inset) : row)) : rows
  }

  /**
   * Every row of a tool card answers a click, not only its header: an opened card closes from any of its rows (its header can be
   * scrolled off), and a card with a header to open from opens from its body rows too. Rows that turn the page keep that.
   */
  function foldWholeCard(block: Block, lines: Line[]) {
    if (levelOf(block) !== "full" && !(mode === "minimal" && opensFromRow(block)) && !lines.some((row) => foldOf(row) === FOLD_CARD)) return
    for (const row of lines) if (foldOf(row) === undefined && row.some((span) => span.text.trim())) markFold(row, FOLD_CARD)
  }

  /** The image line under a tool that made pictures, through the `tool.row` slot. */
  function imageRows(block: Block, width: number): Line[] {
    const model = toolRowModel(block, "images")
    const id = `${block.itemId}:images`
    return views.custom("tool.row", model, { width, height: BLOCK_ROWS, id, memo: "static" })?.lines ?? views.builtin("tool.row", model, { width, height: BLOCK_ROWS }).lines
  }

  /** The file path an image tool's card text ends in, as ` · /path`. */
  function imageWhere(block: Block) {
    const last = block.text.trimEnd().split("\n").at(-1) ?? ""
    return last.startsWith("/") ? ` · ${shownImagePath(last)}` : ""
  }

  function roleStyle(role: "user" | "assistant"): MessageStyle {
    // `assistantName` is the assistant's label text: set, it shows whatever `assistantLabel` says.
    const label = role === "assistant" && appearance.assistantName ? appearance.assistantName : appearance[`${role}Label`] || role === "user" && appearance.showUsername
    return { layout: appearance.messageLayout, icon: appearance[`${role}Icon`], label, lead: appearance[`${role}Lead`], tint: role === "user" && appearance.userTint, ...hooks?.messageStyle?.(role) }
  }

  /** A role's chrome as the view models carry it: the label already resolved to text, the rest defaulted. */
  function styleOf(role: "user" | "assistant"): UserMessageModel["style"] {
    const style = roleStyle(role)
    const label = typeof style.label === "string" ? style.label : style.label ? (role === "user" ? username || "You" : "Assistant") : ""
    return { layout: style.layout ?? "quiet", icon: style.icon ?? "", lead: style.lead ?? "", label, tint: style.tint === true }
  }

  const BLOCK_ROWS = 200
  /** The time a block shows: a message only with `timestamps: top`; a turn's end with `top` or `bottom` (its closing line). */
  const timeOf = (block: Block) => ((block.kind === "status" ? timestamps !== "off" : timestamps === "top") ? todayTimeOrDateTime(block.at ?? 0, now()) : "")

  /** The view slot a block draws through, when it has one. Minimal tool rows, saved memories and submitted plans are not cards. */
  function slotOf(block: Block): keyof ViewModels | undefined {
    if (block.kind === "user_message") return "message.user"
    if (block.kind === "agent_message") return "message.assistant"
    if (block.kind === "reasoning") return "message.reasoning"
    if (block.kind === "tool_call") return toolRowVariant(block) ? "tool.row" : "tool.card"
    // An after-turn extractor's save is an artifact block with the same memory row.
    if (block.kind === "artifact" && block.meta?.memorySaved === true && block.status === "ok") return "tool.row"
    if (block.kind === "compaction") return blocks.findLast((entry) => entry.kind === "compaction" && entry.turnId === block.turnId)?.itemId === block.itemId ? "compaction.card" : undefined
    if (block.kind === "status") return statusVariant(block) ? "turn.status" : undefined
    return undefined
  }

  /** Which of the non-card tool rows a tool call is drawn as, if any. */
  function toolRowVariant(block: Block): ToolRowModel["variant"] | undefined {
    if (block.meta?.memorySaved === true && block.status === "ok") return "memory"
    // The engine's own orientation lookup stays one row until the reader opens it; a `graph_map` the model called keeps its card.
    if (isOrientation(block) && !mapOpen(block)) return "orientation"
    // A submitted plan is content to read, not tool output: always shown in full as markdown.
    if (block.title === "plan_submit" && block.text.trim()) return "plan"
    // An image being generated keeps its wait canvas in every view, as in v1; it becomes a row again once it is done.
    if (block.status === "running" && IMAGE_TOOLS.has(parseToolTitle(block.title).name)) return undefined
    // A finished change opens from its row to its whole diff, as a card does in the other views.
    return mode === "minimal" && !(opensFromRow(block) && levelOf(block) === "full") ? "minimal" : undefined
  }

  /** A call the minimal view keeps on a row of its own, out of the runs it folds, so that a click has a diff to open. */
  const grows = (block: Block) => growsByPage({ title: block.title, text: block.text, status: block.status, written: block.args?.written?.lines.length ? block.args.written : undefined })
  const opensFromRow = (block: Block) => block.status === "ok" && isFileEdit(block.title)

  /** Which turn-status row a status block is. */
  function statusVariant(block: Block): TurnStatusModel["variant"] | undefined {
    if (block.meta?.limitCheckpoint) return "checkpoint"
    if (block.goal) return "goal"
    if (block.limit) return "limit"
    if (block.note) return "note"
    if (block.undone !== undefined) return "undone"
    return block.end ? "end" : undefined
  }

  type Modelled = { slot: keyof ViewModels; model: ViewModels[keyof ViewModels]; prepare?: (model: never) => unknown; extra?: Record<string, unknown> }

  /** The input model of a block's slot (docs/views.md): plain data, the same for the built-in and a custom view. */
  function modelOf(block: Block, width: number): Modelled | undefined {
    const slot = slotOf(block)
    const common = { itemId: block.itemId, turnId: block.turnId, text: block.text, ...(block.at !== undefined ? { at: block.at } : {}), time: timeOf(block), mode }
    if (slot === "message.user") {
      const model: UserMessageModel = {
        ...common,
        // A `!command` always shows when it ran; the other messages only with timestamps on.
        ...(block.shell && !block.notice ? { time: todayTimeOrDateTime(block.at ?? 0, now()) } : {}),
        style: styleOf("user"),
        variant: block.notice ? "notice" : block.shell ? "shell" : "message",
        ...(block.local ? { local: true } : {}),
        ...(block.attachments ? { attachments: block.attachments.map((file) => ({ ...(file.name !== undefined ? { name: file.name } : {}), ...(file.label !== undefined ? { label: file.label } : {}), mime: file.mime })) } : {}),
        images: block.images ?? 0,
        ...(commandEnd(block) !== undefined ? { command: commandEnd(block)! } : {}),
        username,
        expanded: detailsOpen() || openItems.has(block.itemId) || commentsOpen(block),
        ...(appearance.commentFolded && !block.notice && !block.shell && block.text.includes("<mendcode_comments") ? commentsOf(block.text, { layout: appearance.commentSentLayout, collapse: appearance.commentCollapse }, block.attachments) : {}),
      }
      return { slot, model }
    }
    if (slot === "message.assistant") {
      const prefix = `${block.itemId}#`
      const details: Record<number, boolean> = {}
      for (const [key, open] of detailsState) if (key.startsWith(prefix)) details[Number(key.slice(prefix.length))] = open
      const model: AssistantMessageModel = { ...common, text: withoutUnfinished(splitGraftTally(withoutUnfinished(block.text)).text, block.status === "running"), style: styleOf("assistant"), renderer: conceal ? renderer : "plain", details, detailsAll: detailsAllOpen(), markdown: markdownStyle() }
      // A custom view may restyle the built-in's Markdown: it gets those rows too, 4 cells narrower than `width` (room for a rail or indent).
      const prepare = (shown: AssistantMessageModel): AssistantMessageModel => ({ ...shown, body: assistantBody(shown, Math.max(1, width - 4)) })
      return { slot, model, prepare }
    }
    if (slot === "message.reasoning") {
      const ms = block.at && block.endAt ? Math.max(0, block.endAt - block.at) : undefined
      const model: ReasoningModel = {
        itemId: block.itemId,
        turnId: block.turnId,
        text: block.text,
        running: block.status === "running",
        ...(ms !== undefined ? { ms } : {}),
        rows: reasoningVisibility === "expanded" || mode === "full" ? FULL_REASONING_ROWS : reasoningRows,
        oneLine: reasoningVisibility === "collapsed" || (reasoningVisibility !== "expanded" && mode === "minimal"),
        hidden: reasoningVisibility === "hidden",
        label: reasoningLabelOf(appearance.reasoningLabel),
      }
      return { slot, model }
    }
    if (slot === "tool.card") {
      const text = generatedPicture(block) ? shownImagePath(block.text) : block.text
      const output = text.replace(/\s+$/, "").split("\n").filter((l) => l.length > 0)
      // A tool's own spec wins; graft's trace tool (MCP, no spec) is read back from its text into a call map.
      const spec = renderer === "full" ? (block.render ?? (block.status === "ok" ? graftTraceRender(parseToolTitle(block.title).name, block.text) : undefined)) : undefined
      const level = levelOf(block)
      const { name, detail } = parseToolTitle(block.title)
      const summary = output.length ? collapsedSummary(block.title, output, width) : undefined
      const model: ToolCardModel = {
        itemId: block.itemId,
        kind: name,
        detail,
        ...(block.title !== undefined ? { title: block.title } : {}),
        status: block.status,
        text,
        ...(summary !== undefined ? { summary } : {}),
        level,
        expanded: level !== "summary",
        page: toolPage.get(block.itemId) ?? 0,
        counts: countsOf(block.meta),
        ...(block.pattern ? { pattern: block.pattern } : {}),
        // A finished tool's own timing (shell/task report `durationMs`) beats the event clock.
        ...(block.status !== "running" && typeof block.meta?.durationMs === "number"
          ? { elapsedMs: block.meta.durationMs }
          : block.at
            ? { elapsedMs: Math.max(0, (block.status === "running" ? now() : (block.endAt ?? block.at)) - block.at) }
            : {}),
        ...(typeof block.meta?.exitCode === "number" ? { exitCode: block.meta.exitCode } : {}),
        ...(typeof block.meta?.toolCalls === "number" ? { toolCalls: block.meta.toolCalls } : {}),
        ...(block.args?.agent ? { agent: block.args.agent } : {}),
        ...(block.args?.written ? { written: block.args.written } : {}),
        ...(taskRun(block) ?? (block.args?.model ? { model: shownModel(block.args.model) } : {})),
        ...(isAwaiting(block.itemId) ? { awaiting: true } : {}),
        ...(toolOutput === "collapsed" ? { compact: true } : {}),
        ...(densityPlan().has(block.itemId) ? { density: densityPlan().get(block.itemId)! } : {}),
        ...(block.meta ? { meta: block.meta } : {}),
        ...(block.meta ? toolDataField(name, block.meta, block.pattern) : {}),
        frame: frame(),
        tailLines: TOOL_TAIL_LINES,
        mode: mode === "full" ? "full" : "balanced",
        ...(spec ? { render: spec as unknown as Record<string, unknown>, ...(mode === "full" ? { mapDetail: "full" as const } : {}) } : {}),
      }
      const prepare = (shown: ToolCardModel): ToolCardModel => ({ ...shown, output: output.slice(0, 400) })
      // A running image tool draws the wait canvas; reduced motion holds it on its first frame.
      const imageWait = block.status === "running" && IMAGE_TOOLS.has(name) ? imageWaitConfig(appearance, options.motion?.() ?? true, imageRoom()) : undefined
      return { slot, model, prepare, extra: { ...(hooks ? { custom: (view: ToolView) => hooks.tool(block.input ? { ...view, input: block.input } : view) } : {}), ...(imageWait ? { imageWait } : {}), ...((options.splitDiff ? options.splitDiff(width) : splitDiffAt(appearance.diffView, width)) ? { splitDiff: true } : {}), ...(toolRailShown(parseToolRail(appearance.toolRail), name) ? {} : { rail: false }), diffContext: appearance.diffContext, diffLineRows: appearance.diffLineRows, ...(appearance.diffLength === "16" ? { diffRows: 16 } : {}), design: toolDesign } }
    }
    if (slot === "tool.row") return { slot, model: toolRowModel(block, toolRowVariant(block)!) }
    if (slot === "compaction.card") {
      const update = compactionUpdates.get(block.turnId)
      const data = { ...(update ?? legacyCompaction(block.turnId, block.text, block.status)), ...compactionFacts(block.meta), summary: block.text }
      const expanded = detailsOpen() || openItems.has(block.itemId)
      const presentation = appearance.presentation === "auto" && mode === "minimal" ? "minimal" : appearance.presentation
      const model: CompactionCardModel = {
        itemId: block.itemId, turnId: block.turnId, state: data.state, reason: data.reason, summary: data.summary, followUp: data.followUp,
        ...(data.followUpQueueId ? { followUpQueueId: data.followUpQueueId } : {}), ...(data.idle ? { idle: true as const } : {}),
        ...(data.method !== undefined ? { method: data.method } : {}), ...(data.tailTurns !== undefined ? { tailTurns: data.tailTurns } : {}), ...(data.tailTokens !== undefined ? { tailTokens: data.tailTokens } : {}), ...(data.fallbackReason !== undefined ? { fallbackReason: data.fallbackReason } : {}), ...(data.cachedPrefix ? { cachedPrefix: true as const } : {}), ...(data.ahead ? { ahead: true as const } : {}),
        style: compactionStyle({ ...appearance, presentation }), presentation, progress: appearance.compactionProgress, scratchpad: appearance.compactionScratchpad, expanded,
        ...(compactionShift(block.turnId) ? { shift: compactionShift(block.turnId)! } : {}),
      }
      const prepare = (shown: CompactionCardModel): CompactionCardModel => ({ ...shown, summaryRows: shown.expanded ? renderMarkdown(shown.summary, Math.max(1, width - 4)) : [] })
      return { slot, model, prepare }
    }
    if (slot === "turn.status") {
      const variant = statusVariant(block)!
      const model: TurnStatusModel = {
        itemId: block.itemId, variant, mode, meta: appearance.messageMeta, done: doneSymbol, ...(block.at !== undefined ? { at: block.at } : {}), time: timeOf(block),
        // The notice before a compaction follows its own feature and setting (it is only made while they are on), not the `cacheNotices` key.
        cacheNotices: appearance.cacheNotices || block.note?.kind === "context",
        ...(variant === "end" && block.end ? { end: block.end as NonNullable<TurnStatusModel["end"]> } : {}),
        ...(variant === "goal" ? { goal: { ...block.goal, ...(block.itemId === goalCard && goal ? { goal, at: goalAt, live: true } : {}), ...(mode === "minimal" || appearance.presentation === "raw" || g.goal === "@" ? { plain: true } : {}) } as unknown as Record<string, unknown> } : {}),
        ...(variant === "limit" ? { limit: block.limit as unknown as Record<string, unknown> } : {}),
        ...(variant === "note" ? { note: block.note!.text } : {}),
        ...(variant === "undone" ? { undone: block.undone! } : {}),
        ...(variant === "end" ? { timestamps, textColumn: assistantTextColumn(), ...savedOf(block),  ...(timestamps === "bottom" && block.itemId === lastEndId() ? { running: stillRunning() } : {}) } : {}),
      }
      return { slot, model }
    }
    return undefined
  }

  /** Where the assistant's text starts in a block: after its lead (`• `) in the quiet layout, under the classic layout's indent. */
  function assistantTextColumn() {
    const style = styleOf("assistant")
    if (style.layout !== "classic") {
      const prefix = [style.icon, style.lead, style.label].filter(Boolean).join(" ")
      return prefix ? textWidth(prefix) + 1 : 0
    }
    return mode === "minimal" ? INDENT.length : INDENT.length + 1
  }

  /** The session's shells and sub-agents running now, for the latest turn's closing line; none without the app's report. */
  const stillRunning = () => options.background?.() ?? { shells: 0, agents: 0 }

  /** What graft says the turn saved. */
  function savedOf(end: Block): { saved?: string } {
    const reply = blocks.findLast((block) => block.kind === "agent_message" && block.turnId === end.turnId)
    const saved = reply ? splitGraftTally(withoutUnfinished(reply.text)).saved : undefined
    return saved ? { saved } : {}
  }

  /** The latest turn end's item: only its closing line says what still runs (an older one would be stale). */
  function lastEndId() {
    if (!lastEnd) lastEnd = { id: blocks.findLast((block) => block.kind === "status" && block.end !== undefined && !block.limit && !block.goal && !block.note)?.itemId }
    return lastEnd.id
  }

  /** The model of a tool call's non-card row. `minimal` knows how many successful tools its row stands for. */
  function toolRowModel(block: Block, variant: ToolRowModel["variant"]): ToolRowModel {
    const base = { itemId: block.itemId, variant, ...(block.title !== undefined ? { title: block.title } : {}), status: block.status, text: block.text, run: 1, folded: false }
    if (variant === "images") return { ...base, images: block.images ?? 0, where: imageWhere(block) }
    if (variant === "memory") {
      const full = typeof block.meta?.memoryText === "string" ? block.meta.memoryText : ""
      return { ...base, ...(block.meta?.memoryChange === "saved" ? { hint: "/memory undo" } : {}), ...(full ? { detail: full } : {}), open: levelOf(block) === "full" }
    }
    if (variant === "orientation") {
      const count = (value: unknown, noun: string) => `${Number(value).toLocaleString("en-US")} ${noun}`
      return { ...base, text: `Code map · ${count(block.meta?.directories, "dirs")} · ${count(block.meta?.files, "files")}`, hint: keyText("click or ctrl+o to open") }
    }
    if (variant !== "minimal") return base
    const at = index.get(block.itemId) ?? -1
    // Whatever its status, a call that changes a file stays out of the runs: a row above it never moves when it finishes.
    const change = (b: Block | undefined) => b?.kind === "tool_call" && isFileEdit(b.title)
    const hidden = (b: Block | undefined) => b?.kind === "tool_call" && b.meta?.memorySaved !== true && b.status === "ok" && !change(b)
    let run = 1
    while (!change(block) && hidden(blocks[at - run])) run++
    // A failure is never folded away: the last line of its output says what went wrong.
    const reason = block.status !== "running" && block.status !== "ok" ? block.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n").findLast((line) => line.trim()) : undefined
    return { ...base, run, folded: hidden(block) && blocks[at + 1]?.kind === "tool_call" && !change(blocks[at + 1]), ...(reason ? { reason } : {}) }
  }

  /** Rows a custom view marked clickable become the fold rows the transcript's own click handling knows. */
  function markHits(lines: Line[], hits: ReadonlyArray<{ row: number; action: string }>) {
    for (const hit of hits) {
      const row = lines[hit.row]
      if (row && (hit.action === "toggle" || hit.action === "page")) markFold(row, hit.action === "page" ? FOLD_PAGE : FOLD_CARD)
    }
  }

  function styledBody(block: Block, width: number): Line[] {
    if (block.rows) return block.rows
    // Thinking whose text the provider keeps (Claude Code, a Codex item without a summary) has nothing to show: the working row says "Thinking...".
    if (block.kind === "reasoning" && !block.text.trim()) return []
    // A sub-agent's end that repeats its last text carries only its totals: no empty bullet for it.
    if (block.kind === "agent_message" && block.status !== "running" && !block.text.trim() && block.meta?.agentEnd === true) return []
    // The daemon's notice that background children ended is for the model; the chat draws one finished row per child instead.
    const ended = childNoticeOf(block)
    if (ended) return childDoneRows({ entries: ended, width, glyphs: g, mode, modelLabel: shownModel, lookup: childRun })
    const agent = agentEndOf(block)
    if (agent) return childDoneRows({ entries: [agent], width, glyphs: g, mode, modelLabel: shownModel })
    const asker = block.status === "running" ? undefined : peerAnswers.get(block.itemId)
    if (asker !== undefined) {
      // `detailsOpen` is never true in the full view, where ctrl+o must open the row too.
      const open = answerOpen(block.itemId)
      const header = peerAnswerRow({ title: asker, text: block.text, open, width, glyphs: g })
      markFold(header, FOLD_ANSWER)
      return open ? [header, ...messageBody(block, width)] : [header]
    }
    return messageBody(block, width)
  }

  function messageBody(block: Block, width: number): Line[] {
    const role = block.kind === "user_message" && !block.notice ? "user" : block.kind === "agent_message" ? "assistant" : block.kind === "tool_call" ? "tool" : "meta"
    // A custom view of the block's slot comes first (docs/views.md); finished blocks are memoised on their whole input.
    const slot = slotOf(block)
    if (slot && views.hasCustom(slot)) {
      const modelled = modelOf(block, width)!
      const drawn = views.custom(slot as "message.user", modelled.model as never, { width, height: BLOCK_ROWS, id: block.itemId, memo: block.status === "running" ? "none" : "static", ...(modelled.prepare ? { prepare: modelled.prepare } : {}) })
      if (drawn) {
        markHits(drawn.lines, drawn.hits)
        return drawn.lines
      }
    }
    const message = { role, text: block.text, itemId: block.itemId, turnId: block.turnId, ...(block.title !== undefined ? { title: block.title } : {}), ...(block.at !== undefined ? { at: block.at } : {}), ...(block.status !== undefined ? { status: block.status } : {}), ...(block.meta ? { meta: block.meta } : {}) } as const
    const custom = hooks?.message?.(message, width)
    if (custom) return custom
    const transformed = hooks?.markdown(block.text, message, width) ?? block.text
    if (transformed !== block.text) {
      if (role === "user") return renderMarkdown(transformed, width)
      block = { ...block, text: transformed }
    }
    const rows = defaultBody(block, width)
    if (role !== "tool" && role !== "meta") return rows
    const style = hooks?.messageStyle?.(role)
    if (!style) return rows
    const prefix = [style.icon, style.lead, typeof style.label === "string" ? style.label : style.label ? role : ""].filter(Boolean).join(" ")
    const styled = prefix ? [[{ text: prefix, fg: "primary" as const }], ...rows] : rows
    return style.tint ? styled.map((row) => fit(row, width).map((span) => ({ ...span, bg: span.bg ?? "promptBg" as const }))) : styled
  }

  /** The built-in renderer of a block's slot, through the same typed input a custom view receives. */
  function builtinRows(block: Block, width: number): Line[] {
    const modelled = modelOf(block, width)!
    return views.builtin(modelled.slot as "message.user", modelled.model as never, { width, height: BLOCK_ROWS, ...(modelled.extra ? { extra: modelled.extra } : {}) }).lines
  }

  function defaultBody(block: Block, width: number): Line[] {
    switch (block.kind) {
      case "user_message":
        // A message has no text until its item completes: nothing to draw yet.
        return block.text || block.status !== "running" ? builtinRows(block, width) : []
      case "agent_message":
      case "reasoning":
        return builtinRows(block, width)
      case "compaction": {
        if (!slotOf(block)) return []
        const rows = builtinRows(block, width)
        // The divider of a settled compaction opens and folds its memory on a click, like a card.
        if (rows[0] && block.status !== "running" && compactionUpdates.get(block.turnId)?.state !== "writing" && compactionStyle(appearance) !== "quiet") markFold(rows[0], FOLD_CARD)
        return rows
      }
      case "status":
        return slotOf(block) ? builtinRows(block, width) : []
      case "artifact":
        if (slotOf(block)) {
          const rows = builtinRows(block, width)
          if (rows[0]) markFold(rows[0], FOLD_CARD)
          return rows
        }
        return wrapSpans([{ text: block.text || block.title || block.kind, fg: "muted" }], width, [{ text: INDENT }])
      case "tool_call": {
        const rows = builtinRows(block, width)
        // A memory row and the collapsed code map open and close on a click, like a card.
        const variant = toolRowVariant(block)
        if ((variant === "memory" || variant === "orientation") && rows[0]) markFold(rows[0], FOLD_CARD)
        return rows
      }
      default:
        return wrapSpans([{ text: block.text || block.title || block.kind, fg: "muted" }], width, [{ text: INDENT }])
    }
  }

  /** What a block's rows depend on besides its text: the cache is valid while this key is unchanged. */
  function layoutOf(block: Block, width: number) {
    // mermaidGeneration bumps once, the moment the diagram module finishes loading, so any message
    // rendered with its "loading diagram…" placeholder is recomputed with the real diagram after that.
    const hidden = block.kind === "tool_call" && collapsePlan().has(block.itemId) || goalRepeats.has(block.itemId) || coveredNotice(block)
    const open = block.kind === "tool_call" ? toolsExpanded : block.kind === "user_message" || block.kind === "compaction" ? detailsOpen() || openItems.has(block.itemId) || commentsOpen(block) : block.kind === "agent_message" ? detailsAllOpen() || openItems.has(block.itemId) : false
    // A tool card's rows also follow how much of it shows and its page.
    const tool = block.kind === "tool_call" || block.kind === "artifact" && block.meta?.memorySaved === true ? `:${levelOf(block)}${isOrientation(block) && mapOpen(block) ? "m" : ""}${toolPage.get(block.itemId) ?? 0}${block.kind === "tool_call" ? densityPlan().get(block.itemId)?.[0] ?? "" : ""}` : ""
    // The latest turn's closing line also follows what still runs.
    const live = block.kind === "status" && timestamps === "bottom" && block.itemId === lastEndId() ? (({ shells, agents }) => `:r${shells},${agents}`)(stillRunning()) : block.kind === "compaction" ? sizeKey(block.turnId) : ""
    const key =`${doneSymbol}:${reasoningVisibility}:${toolOutput}:${width}:${mode}:${open ? "x" : "c"}${tool}:${mermaidGeneration()}:${hidden ? "h" : "-"}${peerAnswers.has(block.itemId) ? "p" : ""}:${block.kind === "reasoning" ? reasoningRows : ""}${live}${hooks ? `:${hooks.generation()}` : ""}${images && block.attachments?.length ? `:i${images.generation()}${generatedPicture(block) ? `:r${roomKey()}` : ""}` : ""}`
    const thread = block.meta?.subagent === true ? threads.get(block.itemId) : undefined
    const followedKey = followKey(block) + childKey(block) + agentEndKey(block) + commandKey(block) + (quickReplyOf(block) ? ":q" : "") + (block.goal && block.itemId === goalCard ? `:g${goalAt}` : "")
    return { hidden, key: thread ? `${key}:a${thread.tools}${thread.ended ? "e" : ""}${thread.last ?? ""}${followedKey}` : `${key}${followedKey}` }
  }

  const quickReplyOf = (block: Block) => options.quickReply && block.kind === "user_message" && !block.notice && !block.shell && !block.sending ? options.quickReply(block) : undefined
  /** The command a sent message starts with; only a message that starts with `/` is looked at. */
  const commandEnd = (block: Block) => block.kind === "user_message" && !block.notice && !block.shell && block.text.charCodeAt(0) === 47 ? options.commandOf?.(block.text) : undefined
  /** Its colour follows the theme, and the command may be known only once the project's commands have loaded. */
  function commandKey(block: Block): string {
    const end = commandEnd(block)
    return end === undefined ? "" : `:k${end}${commandColor()}`
  }

  /** Marks a block's `rows` as just used; the oldest blocks past `ROWS_CACHE_BLOCKS`, and the oldest long cards past `ROWS_CACHE_LONG`, give their rows back and keep only their count. */
  function retain({ kind, itemId }: Block, rows: number) {
    retained.delete(itemId)
    retained.add(itemId)
    if (retained.size > ROWS_CACHE_BLOCKS) giveBack(retained.values().next().value!)
    if (kind !== "tool_call" || rows <= LONG_CARD_ROWS) return
    longCards.delete(itemId)
    longCards.add(itemId)
    if (longCards.size > ROWS_CACHE_LONG) giveBack(longCards.values().next().value!)
  }

  function giveBack(itemId: ItemId) {
    retained.delete(itemId)
    longCards.delete(itemId)
    const entry = cache.get(itemId)
    if (entry) entry.lines = undefined
    if (entry?.other) entry.other.lines = undefined
  }

  /** A block's cache entry for layout `key`: a reasoning block's layout before becomes the current one again when it is asked for. */
  function cachedAt(block: Block, key: string) {
    const cached = cache.get(block.itemId)
    if (!cached?.other || cached.key === key || cached.other.key !== key) return cached
    const swapped: Cached = { ...cached.other, other: { key: cached.key, count: cached.count, lines: cached.lines } }
    cache.set(block.itemId, swapped)
    return swapped
  }

  /** Rows a block takes at `width`: from the cache without laying it out again, so scrolling a long history costs numbers, not rows. */
  function countOf(block: Block, width: number) {
    block = followed(block)
    if (block.status === "running") return linesOf(block, width).length
    const { key } = layoutOf(block, width)
    const cached = cachedAt(block, key)
    return cached && cached.key === key ? cached.count : linesOf(block, width).length
  }

  /** The latest tool call of the conversation about each child task (its launch, or a later resume naming it): the call whose card follows the task. */
  let latestCalls = new Map<string, string>()
  let latestCallsOf: readonly Block[] | undefined
  let latestCallsAt = -1
  function latestCallOf(taskId: string): string | undefined {
    if (latestCallsOf !== blocks || latestCallsAt !== blocks.length) {
      latestCalls = new Map()
      for (const entry of blocks) {
        // A call that failed changed nothing about the task (a resume refused because it is active): it takes no card from the one that works.
        if (entry.kind !== "tool_call" || entry.status === "error") continue
        const named = typeof entry.meta?.taskId === "string" ? entry.meta.taskId : entry.args?.taskId
        if (named) latestCalls.set(named, entry.itemId)
      }
      latestCallsOf = blocks
      latestCallsAt = blocks.length
    }
    return latestCalls.get(taskId)
  }

  /**
   * A background sub-agent's call ends at once, but its card is the agent's: running while the agent works, with the tools it has
   * called, and at its end the agent's answer, as the card of a call the session waits for. Other blocks are returned as they are.
   */
  function followed(block: Block): Block {
    if (block.kind !== "tool_call") return block
    if (block.meta?.subagent === true) {
      if (block.meta.background !== true) return block
      const thread = agentThread(block)
      const answer = threads.get(block.itemId)?.answer
      const status = thread.running ? "running" : thread.status === "ok" || thread.status === "error" || thread.status === "cancelled" || thread.status === "interrupted" ? thread.status : "ok"
      return { ...block, status, ...(thread.endedAt !== undefined && !thread.running ? { endAt: thread.endedAt } : {}), ...(thread.running ? { text: "" } : answer ? { text: answer } : {}), ...(thread.tools ? { meta: { ...block.meta, toolCalls: thread.tools } } : {}) }
    }
    if (!options.childTask || block.args?.background !== true) return block
    // Only a launch that got its task id follows the child: a failed launch keeps its error, and a card follows only the latest call about its task (a resume starts another generation, and the older cards keep what they showed).
    const taskId = typeof block.meta?.taskId === "string" ? block.meta.taskId : undefined
    if (!taskId || block.status === "error" || latestCallOf(taskId) !== block.itemId) return block
    const description = /^task:\s*(.*)$/s.exec(block.title ?? "")?.[1]?.trim()
    if (description === undefined) return block
    const child = options.childTask({ taskId, description })
    if (!child) return block
    const active = CHILD_ACTIVE.has(child.state)
    const status = active ? "running" : child.state === "completed" ? "ok" : child.state === "failed" ? "error" : child.state === "cancelled" ? "cancelled" : "interrupted"
    return { ...block, status, text: active ? "" : `${taskId ? `task_id: ${taskId}\n` : ""}state: ${child.state}\n${child.result}`, ...(child.endedAt !== undefined && !active ? { endAt: child.endedAt } : {}), ...(child.calls ? { meta: { ...block.meta, toolCalls: child.calls } } : {}) }
  }

  /** The children a finished notice of the daemon names (`view/child-done.ts`), parsed once per text; undefined for any other block. */
  const childNotices = new Map<ItemId, { text: string; entries: ReturnType<typeof parseChildNotice> }>()
  function childNoticeOf(block: Block) {
    if (block.kind !== "user_message" || block.notice !== true || block.status === "running") return undefined
    const known = childNotices.get(block.itemId)
    if (known?.text === block.text) return known.entries
    const entries = parseChildNotice(block.text)
    childNotices.set(block.itemId, { text: block.text, entries })
    return entries
  }

  /**
   * An engine's background sub-agent ended (Claude Code's): its card, where it was launched, may be far above by then, so the chat gets
   * the finished row of MendCode's own children here too. One the session waited for ends on its card, and gets none. The daemon names
   * the agent on the event (`agentTitle`), as its call may be on a page not loaded.
   */
  function addAgentEnd(event: SessionEvent) {
    if (event.type !== "item.completed" || event.meta?.agentEnd !== true) return
    const parent = threadOf.get(event.itemId)
    const id = `agent-end:${event.seq}` as ItemId
    if (!parent || byItem.has(id)) return
    const call = byItem.get(parent)
    const named = call ? (call.meta?.background === true ? call.title : undefined) : typeof event.meta.agentTitle === "string" ? event.meta.agentTitle : undefined
    if (named === undefined) return
    const previous = blocks[blocks.length - 1]
    if (previous) cache.delete(previous.itemId)
    // Of the turn it falls in, not the one that launched the agent: undoing that turn hides it, as the daemon's pages do.
    add({ itemId: id, turnId: activeTurn ?? all.at(-1)?.turnId ?? (id as unknown as TurnId), kind: "status", text: "", status: "ok", at: event.at, meta: { agentParent: parent, agentTitle: named } })
    invalidateCounts()
  }

  /** What the finished row of `addAgentEnd` says; undefined for any other block. */
  function agentEndOf(block: Block): ChildDone | undefined {
    if (block.kind !== "status" || typeof block.meta?.agentParent !== "string" || block.seq === undefined) return undefined
    const parent = block.meta.agentParent as ItemId
    const ends = threads.get(parent)?.ends
    const end = ends?.get(block.seq)
    if (!ends || !end) return undefined
    return { taskId: parent, generation: [...ends.keys()].indexOf(block.seq) + 1, title: String(block.meta.agentTitle).replace(/^agent\s+/, ""), ...end }
  }

  /** An older page may bring earlier ends of the same agent, or the model and answer of this one. */
  function agentEndKey(block: Block): string {
    const end = agentEndOf(block)
    return end ? `:e${end.generation}${end.model ?? ""}${end.result.length}` : ""
  }

  /** What the open chat knows of a child's latest generation: the finished row of an older notice, which does not say what it ran on. */
  function childRun(taskId: string) {
    const child = options.childTask?.({ taskId, description: "" })
    if (!child || child.generation === undefined || CHILD_ACTIVE.has(child.state)) return undefined
    return { generation: child.generation, ...(child.engine ? { engine: child.engine } : {}), ...(child.model ? { model: child.model } : {}), ...(child.ms !== undefined ? { ms: child.ms } : {}) }
  }

  /** What a child's finished row takes from the live list (an older notice only): its rows follow it once the list has landed. */
  function childKey(block: Block): string {
    const entries = childNoticeOf(block)
    if (!entries?.some((entry) => entry.model === undefined)) return ""
    return `:c${entries.map((entry) => { const run = entry.model === undefined ? childRun(entry.taskId) : undefined; return run ? `${run.generation}${run.model}${run.ms}` : "-" }).join(",")}`
  }

  /**
   * The notice that a background sub-agent ended says what its card already shows (its result lands there), so the notice is not drawn
   * a second time: an engine's note when it names a background agent of this conversation whose thread ended. The model still reads it;
   * only the chat leaves it out. The daemon's own child-task notice is drawn as the children's finished rows (`childNoticeOf`).
   */
  function coveredNotice(block: Block): boolean {
    if (block.kind !== "user_message" || block.notice !== true) return false
    if (block.text.startsWith("Internal child-task notification.")) return false
    const head = block.text.split("\n")[0] ?? ""
    return blocks.some((entry) => {
      if (entry.kind !== "tool_call" || entry.meta?.subagent !== true || entry.meta.background !== true) return false
      const description = (entry.title ?? "").replace(/^agent\s+/, "")
      return description.length > 0 && head.includes(description) && threads.get(entry.itemId)?.ended !== undefined
    })
  }

  /** What of a followed block changes its rows besides its status: the child's state and how many calls it has made. */
  function followKey(block: Block): string {
    if (block.kind !== "tool_call" || !(block.meta?.background === true || block.args?.background === true)) return ""
    const shown = followed(block)
    return `:f${shown.status}${shown.meta?.toolCalls ?? ""}${shown.text.length}`
  }

  /**
   * A running block's rows for the rest of this synchronous pass. A frame asks for them three times (the line counts, the total and
   * the viewport) and nothing it shows can change in between; the next pass (a delta, a tick) lays them out again. Kept per block:
   * several calls run at once (sub-agents, parallel tools), and one slot made each of them lay out three times a frame.
   */
  const liveLines = new Map<ItemId, { revision: number; width: number; key: string; text: string; at: number; tick: number; lines: ViewLine[] }>()
  function keepLive(itemId: ItemId, entry: NonNullable<ReturnType<typeof liveLines.get>>) {
    if (!liveLines.size) queueMicrotask(() => liveLines.clear())
    liveLines.set(itemId, entry)
  }

  function linesOf(block: Block, width: number): ViewLine[] {
    block = followed(block)
    const finished = block.status !== "running"
    const { hidden, key } = layoutOf(block, width)
    const cached = cachedAt(block, key)
    if (finished && cached?.key === key && cached.lines) {
      retain(block, cached.count)
      return cached.lines
    }
    const live = finished ? undefined : liveLines.get(block.itemId)
    // A running block can be drawn from the clock and the animation frame alone (an image canvas, a spinner, elapsed time).
    // An answer has no elapsed timer. A long layout can cross a millisecond between counts and viewport in this same pass.
    const at = block.kind === "agent_message" ? 0 : now()
    const tick = frame()
    if (live && live.revision === revision && live.width === width && live.key === key && live.text === block.text && live.at === at && live.tick === tick) return live.lines
    const lines = layOut(block, width, hidden)
    if (finished) {
      const before = block.kind === "reasoning" ? cached : undefined
      const other = before && before.key !== key ? { key: before.key, count: before.count, lines: before.lines } : before?.other
      cache.set(block.itemId, { key, count: lines.length, lines, ...(other ? { other } : {}) })
      retain(block, lines.length)
    } else keepLive(block.itemId, { revision, width, key, text: block.text, at, tick, lines })
    return lines
  }

  function layOut(block: Block, width: number, hidden: boolean): ViewLine[] {
    const finished = block.status !== "running"
    const rows = hidden ? [] : styled(withSecretTails(block), width)
    while (rows.length && !rows.at(-1)!.some((span) => span.text.trim())) rows.pop()
    const kind = block.kind === "status" ? "status" : block.kind
    const lines: ViewLine[] = rows.map((spans, row) => ({ spans, text: spans.map((s) => s.text).join(""), kind, itemId: block.itemId, row, ...(gutterOf(spans) ? { gutter: gutterOf(spans) } : {}), ...(softWrapOf(spans) ? { soft: softWrapOf(spans)! } : {}), ...(foldOf(spans) !== undefined ? { fold: foldOf(spans)! } : {}), ...(isStrip(spans) ? { strip: true as const } : {}), ...(copyOf(spans) ? { copy: copyOf(spans)! } : {}) }))
    // A chart the terminal can paint: its text cells are blanked and the chat view places the picture over them. Each chart of a
    // message has its own index (the row it starts at), so two equal ones are two pictures.
    if (images?.charts?.()) {
      lines.forEach((line, at) => {
        const cells = pictureOf(line.spans)
        if (!cells) return
        line.spans = blankCells(line.spans, cells.col, cells.cols)
        line.text = line.spans.map((span) => span.text).join("")
        line.image = { sha256: cells.key, index: CHART_INDEX + at - cells.row, row: cells.row, rows: cells.rows, cols: cells.cols, col: cells.col }
      })
    }
    // Each image the terminal can draw reserves its rows under the card; the chat view places the picture over them.
    if (images && !hidden && block.attachments?.length) {
      const col = (mode === "minimal" ? 0 : GUTTER) + INDENT.length
      // A generated picture takes the box its wait canvas held (image-wait.ts `generatedImageCaps`).
      const caps = generatedPicture(block) ? generatedImageCaps({ maxCols: width - col - 2, room: imageRoom(), canvas: appearance.imageWaitCanvas }) : undefined
      block.attachments.forEach((file, at) => {
        const slot = file.sha256 && file.mime.startsWith("image/") ? (caps ? images.slot(file.sha256, caps.maxCols, caps.maxRows) : images.slot(file.sha256, width - col - 2)) : undefined
        if (!slot) return
        for (let row = 0; row < slot.rows; row++) lines.push({ text: "", spans: [], kind, itemId: block.itemId, image: { sha256: file.sha256!, index: at, row, rows: slot.rows, cols: slot.cols, col } })
      })
    }
    // A finished generated picture keeps v1's buttons under it: open, folder, copy path.
    const picture = finished && block.status === "ok" && !hidden && generatedPicture(block) ? block.attachments?.find((file) => file.mime.startsWith("image/")) : undefined
    const picturePath = picture ? generatedImagePath({ ...(block.meta ? { meta: block.meta } : {}), text: block.text }) : undefined
    if (picture && picturePath) {
      const spans = imageActionRow({ path: picturePath, mime: picture.mime, ...(picture.bytes !== undefined ? { bytes: picture.bytes } : {}), col: (mode === "minimal" ? 0 : GUTTER) + INDENT.length, width })
      lines.push({ spans, text: spans.map((span) => span.text).join(""), kind, itemId: block.itemId, gutter: 1000, copy: copyOf(spans)! })
    }
    const next = blocks[(index.get(block.itemId) ?? -2) + 1]
    // Rows of one-line tools stack tight; a block tool (shell, diff, todo) or a card with a body gets a blank row around it.
    const stacked = (a: Block | undefined) => a?.kind === "tool_call" && (mode === "minimal" || isCompactTool(a.title) || densityPlan().get(a.itemId) === "line")
    const compactPair = (stacked(block) && stacked(next) && (mode === "minimal" || lines.length === 1)) || (mode === "minimal" && block.kind === "reasoning")
    if (!compactPair && lines.length > 0 && !(next?.kind === "status" && next.end && appearance.messageMeta !== "off")) lines.push({ text: "", spans: [], kind: "gap" })
    return lines
  }

  /**
   * The last answer of a turn that only messages of other chats started goes to the chat that asked, not to the user. One that leaves
   * the work open stays in view: it may be waiting for them.
   */
  function markPeerAnswer(turnId: TurnId) {
    // Its start is on an older page: so may be what the user wrote in it. Judged when that page is read.
    if (!turns.has(turnId) || seededTurns.has(turnId)) return
    let answer: Block | undefined
    let title: string | undefined
    let chat: string | undefined
    for (let at = blocks.length - 1; at >= 0; at--) {
      const block = blocks[at]!
      if (block.turnId !== turnId) {
        if (block.kind === "status") continue
        break
      }
      if (block.kind === "agent_message" && !answer && block.text.trim() && block.meta?.subagent !== true && block.meta?.agentEnd !== true) answer = block
      if (block.kind !== "user_message") continue
      // Nothing was said after the last message: what came before it was not sent as its answer.
      if (!answer) return
      const from = block.notice ? answeredChat(block.text) : undefined
      // Written by the user, or by two chats: each got the answer, and one row names only one of them.
      if (from === undefined || title !== undefined && from.id !== chat) return
      title = from.title
      chat = from.id
    }
    if (!answer || title === undefined || leavesOpen(answer.text)) return
    peerAnswers.set(answer.itemId, title)
    cache.delete(answer.itemId)
    invalidateCounts()
  }

  /** A turn ended: close it with v1's completion line (and the error box for a failed turn). Nothing to say → no block. */
  function finishTurn(event: { turnId: TurnId; at: number }, end: Pick<TurnEnd, "outcome" | "reason" | "error">) {
    settledStart = Math.max(settledStart, turns.get(event.turnId)?.startedAt ?? 0)
    if (byItem.has(`status:${event.turnId}` as ItemId)) return
    activeTurn = undefined
    if (end.outcome === "completed") markPeerAnswer(event.turnId)
    if (turnClock && event.at > 0) turnClock = { ...turnClock, endedAt: event.at }
    const compaction = compactionUpdates.get(event.turnId)
    if (compaction?.state === "writing") {
      compactionUpdates.set(event.turnId, { ...compaction, state: end.outcome === "completed" ? "skipped" : end.outcome === "paused" ? "failed" : end.outcome })
      for (const block of blocks) if (block.kind === "compaction" && block.turnId === event.turnId) cache.delete(block.itemId)
      invalidateCounts()
    }
    const turn = turns.get(event.turnId)
    const quiet = end.outcome === "completed" && !turn?.usage
    const ms = turn?.startedAt !== undefined && event.at > 0 ? Math.max(0, event.at - turn.startedAt) : undefined
    const summary: TurnEnd = { ...end, input: turn?.input ?? 0, output: turn?.output ?? 0, reasoning: turn?.reasoning ?? 0, usage: turn?.usage ?? false, ...(turn?.calls ? { calls: turn.calls, cached: turn.cacheRead ?? 0 } : {}), ...(typeof turn?.costMicros === "number" ? { costMicros: turn.costMicros } : {}), ...(turn?.agent ? { agent: turn.agent } : {}), ...(turn?.model ? { model: shownModel(turn.model) } : {}), ...(ms !== undefined ? { ms } : {}) }
    // A `!command` turn never calls a model; its shell card already shows the duration.
    if (quiet && (ms === undefined || turn?.shell)) return
    // A turn that left nothing on screen (an idle compaction that found nothing to do, an empty wake) says nothing, and never a second closing line in a row.
    if (quiet && !blocks.some((block) => block.turnId === event.turnId && block.kind !== "status")) return
    const previous = blocks[blocks.length - 1]
    if (quiet && previous?.kind === "status" && previous.end) return
    if (previous) cache.delete(previous.itemId)
    add({ itemId: `status:${event.turnId}` as ItemId, turnId: event.turnId, kind: "status", text: "", status: "ok", end: summary, at: event.at })
    invalidateCounts()
  }

  /** A turn's own item, for its closing line: how many it made and whether one was a `!command`. */
  function countTurnItem(event: Extract<SessionEvent, { type: "item.started" }>) {
    const turn = turns.get(event.turnId)
    if (turn) turn.items++
    if (turn && event.meta?.shell === true) turn.shell = true
  }

  /** A model call of a turn, for its closing line: its model, tokens and cost. */
  function countTurnUsage(event: Extract<SessionEvent, { type: "usage.recorded" }>) {
    const turn = turns.get(event.turnId)
    if (!turn) return
    turn.model = event.model
    turn.input += event.input + event.cacheRead + event.cacheWrite
    turn.output += event.output
    turn.reasoning += event.reasoning
    turn.calls = (turn.calls ?? 0) + 1
    turn.cacheRead = (turn.cacheRead ?? 0) + event.cacheRead
    turn.costMicros = turn.costMicros === null || event.costMicros === undefined ? null : (turn.costMicros ?? 0) + event.costMicros
    turn.usage = true
  }

  function keepRequest(event: Extract<SessionEvent, { type: "server.request" }>) {
    requests.set(event.requestId, { kind: event.kind, title: event.title, detail: event.detail, ...(event.itemId ? { itemId: event.itemId } : {}) })
  }

  function keepContinuity(event: Extract<SessionEvent, { type: "continuity.updated" }>) {
    continuity.set(event.record.id, event.record)
    if (continuity.size > 256) continuity.delete(continuity.keys().next().value!)
  }

  /** What a `task` call's sub-agent runs on, when the app says it (the full tier): it takes the place of the model the call named. */
  const taskRun = (block: Block): { run: Span[] } | undefined => {
    if (!options.subagentRun || block.kind !== "tool_call") return undefined
    const described = /^task:\s*(.*)$/s.exec(block.title ?? "")?.[1]?.trim()
    if (described === undefined) return undefined
    const run = options.subagentRun({ ...(typeof block.meta?.taskId === "string" ? { taskId: block.meta.taskId } : {}), description: described })
    return run?.length ? { run } : undefined
  }

  /** Sub-agent threads by the item of their call, and the thread each of their items belongs to. */
  const threads = new Map<ItemId, ThreadState>()
  const threadOf = new Map<ItemId, ItemId>()
  /** While `prepend` rebuilds: each thread's events of the replay, handed to that thread's own prepend at the end. */
  let replayed: Map<ThreadState, SessionEvent[]> | undefined

  /** The thread of the sub-agent call `parent`, made empty on first need. */
  function threadState(parent: ItemId): ThreadState {
    let thread = threads.get(parent)
    if (!thread) {
      // A thread opened after the view changed starts the way the conversation reads now.
      const transcript = createTranscript({ ...options, mode })
      if (appearanceChanged) transcript.setAppearance({ ...appearance, reasoning: reasoningVisibility, toolOutput })
      threads.set(parent, (thread = { transcript, tools: 0, last: undefined, model: undefined, open: new Map(), steps: 0, stepAt: undefined, ends: new Map(), ended: undefined }))
    }
    return thread
  }

  /** The call an item says it belongs to: on its start, and on a sub-agent's end, whose start may be on a page not loaded. */
  function markedParent(event: Extract<SessionEvent, { type: "item.started" | "item.delta" | "item.completed" }>): ItemId | undefined {
    if (event.type === "item.delta" || (event.type === "item.completed" && event.meta?.agentEnd !== true)) return undefined
    const parent = typeof event.meta?.agentParent === "string" ? (event.meta.agentParent as ItemId) : undefined
    // A call never belongs to its own thread.
    return parent === event.itemId ? undefined : parent
  }

  /** An item of a sub-agent goes to its thread, not to this conversation; true when `event` was one. */
  function routeAgent(event: SessionEvent): boolean {
    if (event.type !== "item.started" && event.type !== "item.delta" && event.type !== "item.completed") return false
    const parent = markedParent(event) ?? threadOf.get(event.itemId)
    if (!parent) return false
    threadOf.set(event.itemId, parent)
    const thread = threadState(parent)
    // The thread reads the item as one of its own: without the mark, which would send it to a thread of the thread.
    let own: SessionEvent = event
    if (event.type !== "item.delta" && event.meta && (event.type === "item.started" || markedParent(event))) {
      const { agentParent: _parent, agentModel: _model, ...meta } = event.meta
      own = { ...event, meta }
    }
    if (replayed) {
      const list = replayed.get(thread)
      if (list) list.push(own)
      else replayed.set(thread, [own])
    }
    else thread.transcript.apply(own)
    const ended = thread.ended
    countThread(thread, event)
    cache.delete(parent)
    // A step changes only its call's rows; whether the sub-agent still runs also changes the turn's closing line, so only that recounts every block.
    if (thread.ended !== ended) invalidateCounts()
    else {
      revision++
      grown.add(parent)
    }
    return true
  }

  /** What one of a sub-agent's items changes in its thread's counters (model, tools, steps, what it does now, its end). */
  function countThread(thread: ThreadState, event: ItemEvent) {
    if (event.type === "item.started" && typeof event.meta?.agentModel === "string") thread.model = event.meta.agentModel
    // A message sent to an ended sub-agent starts it again (Claude Code's SendMessage): its new work reopens the thread, until it ends again.
    // What it said before is the answer of the run that ended, not of this one.
    if (event.type === "item.started" && thread.ended && !thread.ended.byUser) { thread.ended = undefined; thread.answer = undefined }
    if (event.type === "item.started" && event.kind === "tool_call") {
      thread.tools++
      if (typeof event.meta?.tool === "string") thread.last = event.meta.tool
    }
    // What it does now, for the activity status of its open thread: the same steps the main agent's row counts.
    if (event.type === "item.started") {
      const title = typeof event.meta?.tool === "string" ? event.meta.tool : ""
      const tool = title ? title.split(":")[0]!.trim() : undefined
      const detail = tool === "shell" && title.includes(":") ? title.slice(title.indexOf(":") + 1).trim() : ""
      thread.open.set(event.itemId, { kind: event.kind, ...(tool ? { tool } : {}), ...(detail ? { detail } : {}) })
      thread.stepAt = event.at
    }
    if (event.type === "item.completed") {
      const kind = thread.open.get(event.itemId)?.kind
      if (kind === "agent_message" && event.text?.trim()) thread.answer = event.text.slice(0, AGENT_ANSWER_CHARS)
      if (thread.open.delete(event.itemId) && event.meta?.agentEnd !== true && (kind === "tool_call" || kind === "reasoning" || kind === "agent_message")) thread.steps++
      thread.stepAt = event.at
    }
    if (event.type === "item.completed" && event.meta?.agentEnd === true) {
      const count = (value: unknown) => (typeof value === "number" ? value : 0)
      if (event.text?.trim()) thread.answer = event.text.slice(0, AGENT_ANSWER_CHARS)
      const reason = typeof event.meta.endReason === "string" ? event.meta.endReason : ""
      const ms = count(event.meta.durationMs)
      thread.ends.set(event.seq, {
        state: event.status === "ok" ? "completed" : event.status === "error" ? "failed" : event.status === "cancelled" ? "cancelled" : "interrupted",
        // A stopped one gave no answer: what it said last is not its result.
        result: event.status === "ok" || event.status === "error" ? thread.answer ?? "" : reason,
        ...(thread.model ? { model: thread.model } : {}), ...(ms ? { ms } : {}),
      })
      thread.ended = { status: event.status === "ok" ? "ok" : event.status === "error" ? "error" : event.status === "cancelled" ? "cancelled" : "interrupted", at: event.at, tools: count(event.meta.toolCalls) || thread.tools, tokens: count(event.meta.tokens), durationMs: count(event.meta.durationMs), byUser: event.meta.stoppedBy === "user", ...(typeof event.meta.endReason === "string" && event.meta.endReason ? { reason: event.meta.endReason } : {}) }
    }
  }

  /**
   * The shown calls that started a sub-agent, found again only when the transcript changed (`revision`, without streamed answer
   * text): the Agents strip asks every frame, and a scan of every loaded block per frame made each key slower the further the
   * reader had paged back, and each frame of a streamed answer cost the length of the chat.
   */
  let subagents: { revision: number; calls: Block[] } | undefined
  function subagentCalls(): Block[] {
    const now = revision - textDeltas
    if (subagents?.revision !== now) subagents = { revision: now, calls: blocks.filter((block) => block.kind === "tool_call" && block.meta?.subagent === true) }
    return subagents.calls
  }

  function agentThread(block: Block): AgentThread {
    const thread = threads.get(block.itemId)
    const background = block.meta?.background === true
    const description = (block.title ?? "agent").replace(/^agent\s+/, "") || "agent"
    // A call the session waits for runs while its item does; a background one until its end is reported, while the turn that started
    // it runs or, after it, while the daemon still lists it among the session's background work.
    const running = background ? !thread?.ended && block.status !== "error" && (activeTurn === block.turnId || options.backgroundRunning?.(description) === true) : block.status === "running"
    const status = running ? "running" : thread?.ended?.status ?? (block.status === "error" ? "error" : block.status === "ok" ? "ok" : "interrupted")
    // Stopped by the user's esc: it stays in sight, to be started again, until a turn begun after that stop has ended.
    const stoppedByUser = thread?.ended?.byUser === true && settledStart < thread.ended.at
    // What the sub-agent's own messages say it runs on; until the first one, the model its call asked for.
    const model = thread?.model ?? (typeof block.meta?.model === "string" ? block.meta.model : undefined)
    return {
      itemId: block.itemId, description, agent: typeof block.meta?.agent === "string" ? block.meta.agent : "agent", background, running, status,
      ...(stoppedByUser ? { stoppedByUser: true as const } : {}),
      ...(!running && thread?.ended?.reason ? { endReason: thread.ended.reason } : {}),
      startedAt: block.at, endedAt: thread?.ended?.at ?? block.endAt, tools: thread?.ended?.tools ?? thread?.tools ?? 0, last: thread?.last, tokens: thread?.ended?.tokens || undefined, ...(model ? { model } : {}),
      current: thread ? [...thread.open.values()].at(-1) : undefined, steps: thread?.steps ?? 0, stepAt: thread?.stepAt,
    }
  }

  /** The line under a sub-agent's call: what it is doing now, or what it took once it has ended. */
  function agentRow(block: Block): Line | undefined {
    if (block.meta?.subagent !== true) return undefined
    const thread = agentThread(block)
    if (!thread.tools && !thread.running && !thread.endReason) return undefined
    const tools = `${thread.tools} tool${thread.tools === 1 ? "" : "s"}`
    const took = thread.startedAt !== undefined && thread.endedAt !== undefined ? formatElapsed(thread.endedAt - thread.startedAt) : undefined
    const text = thread.running
      ? [thread.last ?? (thread.background ? "running in background" : "starting"), ...(thread.tools ? [tools] : [])].join(` ${g.sep} `)
      : [tools, ...(took ? [took] : []), ...(thread.tokens ? [`${thread.tokens < 1000 ? thread.tokens : `${Math.round(thread.tokens / 1000)}k`} tokens`] : [])].join(` ${g.sep} `)
    // An agent whose engine went away says so first, in the warning colour the Agents strip uses for it.
    const ended: Line = thread.endReason ? [{ text: `interrupted ${g.sep} ${thread.endReason}`, fg: "warning" }, { text: ` ${g.sep} `, fg: "muted" }] : []
    return [{ text: `${INDENT}  ${thread.running ? "↳" : "└"} `, fg: "muted" }, ...ended, { text, fg: "muted" }]
  }

  /** Streamed text of answers and thoughts among the changes `revision` counts: `toolsRevision` leaves them out. */
  let textDeltas = 0
  const TEXT_KINDS: ReadonlySet<string> = new Set(["agent_message", "reasoning"])

  /** A user message begins in a live event: which one, and the queue id its turn started with. */
  function noteArrival(event: SessionEvent) {
    if (opening && event.type === "item.started" && event.kind === "user_message" && event.meta?.notice !== true && event.meta?.shell !== true) arriving = { itemId: event.itemId, queueId: opening }
    if (event.type === "turn.started") opening = event.queueId
    else if (event.type === "item.started") opening = undefined
    else if (sendingBlocks.length && event.type === "queue.added") queuedTexts.set(event.queueId, event.displayText ?? event.text)
  }
  function apply(event: SessionEvent) {
    if (event.seq <= lastSeq) return
    firstSeq ??= event.seq
    lastSeq = event.seq
    revision++
    // Read again for an older page (`replayed`), the history brings no message that was on its way.
    if (replayed === undefined) noteArrival(event)
    project(event)
    if (replayed === undefined && event.type === "item.completed" && (sendingBlocks.length || arriving)) {
      const queueId = arriving?.itemId === event.itemId ? arriving.queueId : undefined
      if (queueId) {
        arriving = undefined
        here.add(queueId)
        if (here.size > 16) here.delete(here.values().next().value!)
      }
      const block = byItem.get(event.itemId)
      if (sendingBlocks.length && block?.kind === "user_message" && !block.notice && !block.shell) {
        arrived({ itemId: event.itemId, text: block.text, ...(queueId ? { queueId } : {}) })
      }
    }
    remember(event)
    if (event.type === "item.delta" && !event.input && TEXT_KINDS.has(byItem.get(event.itemId)?.kind ?? "")) textDeltas++
  }

  /** What one event changes in the projection: `apply` without its order check and without keeping the event in `history`. */
  function project(event: SessionEvent) {
    latestCallsAt = -1
    // The blocks this event makes carry its seq, whether it is applied live or re-applied when an older page joins.
    applying = event.seq
    // A sub-agent's item is part of the loaded history too: a rebuild for an older page gives the thread its beginning.
    if (routeAgent(event)) return addAgentEnd(event)
    if (["turn.started", "turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed"].includes(event.type)) usageNotes.apply(event)
    switch (event.type) {
      case "compaction.updated":
        if (event.state === "writing" && !compactionSizes.has(event.turnId)) compactionSizes.set(event.turnId, sizeBefore(lastUsage))
        compactionUpdates.set(event.turnId, event)
        addNotes(event, usageNotes.apply(event))
        for (const block of blocks) if (block.kind === "compaction" && block.turnId === event.turnId) cache.delete(block.itemId)
        if (event.state === "packed" && lastUsage) {
          // An engine that compacts itself says how large the history became (`postTokens`): that is the context until its next call is recorded.
          // Records from before the engine sent it carry the same figure in the card's words: "~205000 → ~70000 tokens".
          const card = blocks.findLast((block) => block.kind === "compaction" && block.turnId === event.turnId && block.status === "ok")
          const packedTo = typeof card?.meta?.postTokens === "number" ? card.meta.postTokens : /Claude Code compacted its context: ~\d+ → ~(\d+) tokens\./.exec(card?.text ?? "")?.[1]
          const packedTokens = packedTo === undefined ? undefined : Number(packedTo)
          const { contextApprox: _approx, ...kept } = lastUsage
          lastUsage = packedTokens !== undefined && Number.isFinite(packedTokens) && packedTokens > 0 ? { ...kept, contextTokens: packedTokens, contextApprox: true } : { ...kept, contextTokens: undefined }
        }
        if (event.state === "packed") {
          const size = compactionSizes.get(event.turnId)
          if (size) Object.assign(size, { packedAt: event.seq }, lastUsage?.contextTokens !== undefined ? { after: lastUsage.contextTokens } : {})
        }
        invalidateCounts()
        break
      case "turn.started":
        activeTurn = event.turnId
        if (event.at > 0) turnClock = { startedAt: event.at }
        turns.set(event.turnId, { startedAt: event.at > 0 ? event.at : undefined, model: undefined, input: 0, output: 0, reasoning: 0, usage: false, items: 0, ...(options.agent ? { agent: options.agent() } : {}) })
        break
      case "item.started": {
        const previous = blocks[blocks.length - 1]
        if (previous) cache.delete(previous.itemId)
        if (event.kind === "user_message") {
          if (event.meta?.notice !== true) goalContinuing = false
          else if (event.meta.goal === "continuation") {
            if (goalContinuing) goalRepeats.add(event.itemId)
            goalContinuing = true
          }
        }
        const title = typeof event.meta?.tool === "string" ? event.meta.tool : typeof event.meta?.title === "string" ? event.meta.title : undefined
        add({ itemId: event.itemId, turnId: event.turnId, kind: event.kind, text: "", status: "running", at: event.at, ...(event.meta?.subagent === true ? { meta: event.meta } : {}), ...(title ? { title } : {}), ...(event.meta?.notice === true ? { notice: true as const } : {}), ...(event.kind === "tool_call" && event.meta?.injected === true ? { injected: true as const } : {}), ...(event.meta?.shell === true ? { shell: true as const } : {}), ...(event.meta?.shell === true && event.meta.local === true ? { local: true as const } : {}), ...(event.kind === "compaction" && event.meta ? { meta: event.meta } : {}) })
        countTurnItem(event)
        invalidateCounts()
        break
      }
      case "item.delta": {
        const block = byItem.get(event.itemId)
        if (block) block.text += event.text
        // A block that grows under a newer one (concurrent tools) is not the live tail the views lay out fresh: its count is redone.
        if (block && blocks.at(-1) !== block) grown.add(event.itemId)
        // A tool input the model is still writing: the card says how much (`writingChars`, `writingLines`) until the input is whole.
        if (block && event.input) {
          const { writingChars: _chars, writingLines: _lines, ...rest } = block.meta ?? {}
          block.meta = event.input.done ? rest : { ...rest, writingChars: event.input.chars, writingLines: event.input.lines }
          if (!Object.keys(block.meta).length) delete block.meta
        }
        break
      }
      case "item.completed": {
        const block = byItem.get(event.itemId)
        if (!block) break
        // Final text replaces streamed text; an empty final text never erases a tool's streamed output.
        if (event.text !== undefined && (block.kind !== "tool_call" || event.text || !block.text)) block.text = event.text
        block.status = event.status
        block.endAt = event.at
        if (event.meta) block.meta = block.kind === "compaction" ? { ...block.meta, ...event.meta } : event.meta
        // A call that started before its input was whole (a sub-agent, an early card) is named again at its end.
        if (block.kind === "tool_call" && (event.meta?.subagent === true || event.meta?.retitled === true) && typeof event.meta.tool === "string" && event.meta.tool) block.title = event.meta.tool
        if (event.attachments?.length) {
          block.images = event.attachments.length
          block.attachments = event.attachments.map((ref): Attachment => ({ mime: ref.mime, sha256: ref.sha256, ...(typeof ref.bytes === "number" ? { bytes: ref.bytes } : {}), ...(ref.name ? { name: ref.name } : {}), ...(ref.label ? { label: ref.label } : {}), ...(ref.at !== undefined ? { at: ref.at } : {}) }))
        }
        if (event.render) block.render = event.render
        if (block.kind === "tool_call" && event.toolInput) {
          const args = callArgs(parseToolTitle(block.title).name, event.toolInput)
          if (args?.pattern) block.pattern = args.pattern
          if (args && (args.agent || args.model || args.description || args.written)) block.args = args
          if (hooks) {
            const input = toolArgs(event.toolInput)
            if (input) block.input = input
          }
        }
        // A finished compaction replaced the history: the old context size is stale until the next model call.
        if (block.kind === "compaction" && event.status === "ok" && !compactionUpdates.has(block.turnId) && lastUsage) lastUsage = { ...lastUsage, contextTokens: undefined }
        invalidateCounts()
        break
      }
      case "turn.reverted":
        undoneTurns.add(event.turnId)
        rebuild()
        break
      case "message.revised": {
        if (event.deleted) deletedItems.add(event.itemId)
        const block = byItem.get(event.itemId)
        if (block) {
          const snapshot = event.snapshot
          block.text = snapshot.text ?? ""
          block.status = snapshot.status
          if (snapshot.render) block.render = snapshot.render
          else delete block.render
          if (snapshot.meta) block.meta = snapshot.meta
          else delete block.meta
          block.images = snapshot.attachments?.length ?? 0
          if (snapshot.attachments?.length) block.attachments = snapshot.attachments.map((ref) => ({ mime: ref.mime, sha256: ref.sha256, ...(typeof ref.bytes === "number" ? { bytes: ref.bytes } : {}), ...(ref.name ? { name: ref.name } : {}), ...(ref.label ? { label: ref.label } : {}), ...(ref.at !== undefined ? { at: ref.at } : {}) }))
          else delete block.attachments
        }
        rebuild()
        invalidateCounts()
        break
      }
      case "turn.restored":
        undoneTurns.delete(event.turnId)
        rebuild()
        break
      case "turn.completed":
        lastStop = undefined
        lastStopBy = undefined
        finishTurn(event, { outcome: "completed" })
        break
      case "turn.cancelled":
        lastStop = "cancel"
        lastStopBy = event.cancelledBy?.title
        finishTurn(event, { outcome: "cancelled" })
        break
      case "turn.interrupted":
        lastStop = event.reason === "restart" ? "restart" : "interrupt"
        lastStopBy = undefined
        finishTurn(event, { outcome: "interrupted", reason: event.reason })
        break
      case "turn.failed":
        lastStop = undefined
        lastStopBy = undefined
        finishTurn(event, { outcome: "failed", error: event.error })
        break
      case "foreground.state":
        foreground = event.state
        heard.foreground = true
        break
      case "session.orchestration": {
        const id = `orchestration:${event.groupId}` as ItemId
        const known = byItem.get(id)
        if (known) { known.text = event.text; cache.delete(id) }
        else add({ itemId: id, turnId: id as unknown as TurnId, kind: "artifact", text: event.text, status: "ok", at: event.at })
        invalidateCounts()
        break
      }
      case "limit.checkpoint":
        add({ itemId: `checkpoint:${event.seq}` as ItemId, turnId: `checkpoint:${event.seq}` as TurnId, kind: "status", text: "", status: "ok", at: event.at, meta: { limitCheckpoint: true } })
        invalidateCounts()
        break
      case "usage.recorded": {
        sizeAfterCompaction(event)
        lastUsage ={ provider: event.provider, model: event.model, contextTokens: usageContext(event), callAt: event.at - (event.profile?.durationMs ?? 0), ...(event.contextWindow ? { contextWindow: event.contextWindow } : {}), ...(event.contextApprox ? { contextApprox: true } : {}), ...(event.compactAt ? { compactAt: event.compactAt } : {}) }
        countTurnUsage(event)
        addNotes(event, usageNotes.apply(event, compactionUpdates.get(event.turnId)?.state === "writing"))
        break
      }
      case "session.permission":
        permissionMode = event.mode
        heard.permission = true
        break
      case "goal.changed": {
        goal = event.change === "cleared" ? undefined : event.goal
        goalAt = event.at
        if (goalCard) {
          cache.delete(goalCard)
          invalidateCounts()
        }
        if (!goal) goalCard = undefined
        if (!goalCardTitle(event.change, event.goal)) break
        const previous = blocks[blocks.length - 1]
        if (previous) cache.delete(previous.itemId)
        // A card belongs to no turn: its own id keeps it out of the undone runs.
        add({ itemId: `goal:${event.seq}` as ItemId, turnId: `goal:${event.seq}` as TurnId, kind: "status", text: "", status: "ok", at: event.at, goal: { change: event.change, goal: event.goal, ...(event.by ? { by: event.by } : {}), ...(event.reason ? { reason: event.reason } : {}), at: event.at } })
        goalCard = `goal:${event.seq}` as ItemId
        goalContinuing = false
        invalidateCounts()
        break
      }
      case "usage.limit": {
        const closed = event.state === "resumed" || event.state === "cleared"
        const fresh = (event.state === "paused" || event.state === "scheduled") && (!usageLimit || usageLimit.turnId !== event.turnId)
        usageLimit = closed ? undefined : { state: event.state as "paused" | "scheduled" | "snoozed" | "ready", message: event.message, at: event.at, ...(event.provider ? { provider: event.provider } : {}), ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}), ...(event.turnId ? { turnId: event.turnId } : {}) }
        // The turn that hit the limit is paused, not failed: its error box gives way to the card.
        const stopped = fresh && event.turnId ? byItem.get(`status:${event.turnId}` as ItemId) : undefined
        if (stopped?.end?.outcome === "failed") {
          const { error: _error, ...rest } = stopped.end
          stopped.end = { ...rest, outcome: "paused" }
          cache.delete(stopped.itemId)
        }
        if (fresh || event.state === "resumed") {
          const previous = blocks[blocks.length - 1]
          if (previous) cache.delete(previous.itemId)
          add({ itemId: `limit:${event.seq}` as ItemId, turnId: `limit:${event.seq}` as TurnId, kind: "status", text: "", status: "ok", at: event.at, limit: { state: event.state === "resumed" ? "resumed" : event.state === "scheduled" ? "scheduled" : "paused", message: event.message, at: event.at, ...(event.provider ? { provider: event.provider } : {}), ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}) } })
        }
        invalidateCounts()
        break
      }
      case "queue.changed":
        queue = event.queue.map((entry) => ({ queueId: entry.queueId, preview: entry.preview, ...(entry.delivery ? { delivery: entry.delivery } : {}), ...(entry.handed ? { handed: true as const } : {}), ...(entry.kind === "notice" ? { notice: true as const } : {}) }))
        break
      case "continuity.updated":
        keepContinuity(event)
        break
      case "server.request":
        keepRequest(event)
        // The folded runs and densities leave an awaited call out (and the asking call of a question), so they are planned again.
        if (event.itemId) cache.delete(event.itemId)
        if (event.itemId || event.kind === "question") invalidateCounts()
        break
      case "server.request.resolved": {
        resolvedRequests.add(event.requestId)
        if (resolvedRequests.size > 256) resolvedRequests.delete(resolvedRequests.values().next().value!)
        asyncRequests.delete(event.requestId)
        if (requests.get(event.requestId)?.itemId || requests.get(event.requestId)?.kind === "question") invalidateCounts()
        requests.delete(event.requestId)
        break
      }
    }
  }

  /**
   * An older page joins the loaded history. `missed`: newer events this transcript never received, which only the older page makes
   * its own (the rest of a sub-agent's item that starts on that page: the parent learns whose it is from the page and hands it over).
   */
  function prepend(events: readonly SessionEvent[], missed: readonly SessionEvent[] = []) {
    const older = events.filter((event) => event.seq < (firstSeq ?? Infinity)).sort(bySeq)
    if (!older.length) return
    revision++
    const previousCount = blocks.length
    // The laid-out rows stay: a block the older page does not touch is the same block after it, and laying out every loaded message
    // again for each page made each page slower than the last. What the page touches (its items, its turns) is laid out anew.
    const touchedItems = new Set<string>()
    const touchedTurns = new Set<string>()
    for (const event of older) {
      if ("itemId" in event && typeof event.itemId === "string") touchedItems.add(event.itemId)
      if ("turnId" in event && typeof event.turnId === "string") touchedTurns.add(event.turnId)
    }
    const current = { foreground, permissionMode }
    if (!joinOlder(older, missed, touchedItems, touchedTurns)) replayWith(older, missed, touchedItems, touchedTurns)
    if (heard.seeded) ({ foreground, permissionMode } = current)
    olderLoaded += Math.max(0, blocks.length - previousCount)
    invalidateCounts()
  }

  /**
   * The older page joined without replaying what is loaded: the page is folded on its own, the loaded blocks follow its blocks, and
   * only the loaded events that read what the page holds are applied again: the rest of an item or a turn the page cuts (a turn's
   * closing line is laid where it closed), the usage notes, the counters of a sub-agent thread the page continues. A page costs its
   * own events and one pass over the loaded ones, where replaying everything for each page made scrolling to the top of a long
   * session replay its log once per page.
   *
   * False, before anything a replay needs is lost, where only a replay joins the page exactly: an undo, a revision, a usage limit or
   * a compaction that reaches across the cut, a turn that ends twice or does not end cleanly, a note that would read differently.
   */
  function joinOlder(older: readonly SessionEvent[], missed: readonly SessionEvent[], touchedItems: ReadonlySet<string>, touchedTurns: ReadonlySet<string>): boolean {
    if (firstSeq === undefined) return false
    // What the page starts: its own items, its sub-agents' items (by the call they belong to) and its turns.
    const items = new Set<ItemId>()
    const subParents = new Map<ItemId, ItemId>()
    const turnsStarted = new Set<TurnId>()
    const turnsEnded = new Set<TurnId>()
    const compacted = new Set<TurnId>()
    for (const event of older) {
      if (event.type === "turn.reverted" || event.type === "turn.restored" || event.type === "message.revised" || event.type === "session.orchestration" || event.type === "usage.limit") return false
      if (event.type === "item.started") {
        if (typeof event.meta?.agentParent === "string") subParents.set(event.itemId, event.meta.agentParent as ItemId)
        else items.add(event.itemId)
      } else if (event.type === "turn.started") turnsStarted.add(event.turnId)
      else if (isTurnEnd(event)) turnsEnded.add(event.turnId)
      else if (event.type === "compaction.updated") compacted.add(event.turnId)
    }
    const parents = new Set(subParents.values())
    // One pass over the loaded events: which read the page, and where a loaded block was made (for a closing line laid among them).
    const reapply: SessionEvent[] = []
    const ends: TurnEndEvent[] = []
    const notesInput: SessionEvent[] = []
    const requestEvents: SessionEvent[] = []
    const continuityEvents: Extract<SessionEvent, { type: "continuity.updated" }>[] = []
    const threadEvents = new Map<ItemId, ItemEvent[]>()
    const handBack = new Map<ItemId, SessionEvent[]>()
    const madeAt = new Map<string, number>()
    const turnStartedAt = new Map<string, number>()
    let undoAt = Infinity
    let lastUndoAt = -Infinity
    const seen = { turnStart: false, end: false, queue: false, foreground: false, permission: false, goal: false, usage: false, limit: false, packs: false }
    const keepFor = <T,>(map: Map<ItemId, T[]>, key: ItemId, value: T) => {
      const list = map.get(key)
      if (list) list.push(value)
      else map.set(key, [value])
    }
    const madeFirst = (id: string, seq: number) => madeAt.set(id, madeAt.has(id) ? NaN : seq)
    const visit = (event: SessionEvent, handed: boolean): boolean => {
      if (handed && !((event.type === "item.delta" || event.type === "item.completed") && items.has(event.itemId))) return false
      if (compacted.size && "turnId" in event && typeof event.turnId === "string" && compacted.has(event.turnId)) return false
      switch (event.type) {
        case "item.started": {
          if (items.has(event.itemId) || subParents.has(event.itemId)) return false
          const parent = typeof event.meta?.agentParent === "string" ? (event.meta.agentParent as ItemId) : threadOf.get(event.itemId)
          if (parent) {
            if (parents.has(parent)) keepFor(threadEvents, parent, event)
          } else if (turnsStarted.has(event.turnId)) {
            reapply.push(event)
            madeAt.set(event.itemId, event.seq)
          }
          break
        }
        case "item.delta":
        case "item.completed": {
          // Without sub-agents on the page, a thread's item is never the page's own: no need to ask whose it is.
          const parent = parents.size ? threadOf.get(event.itemId) ?? subParents.get(event.itemId) : undefined
          if (parent) {
            // A sub-agent's end cut by the page: its finished row is laid by a replay.
            if (event.type === "item.completed" && event.meta?.agentEnd === true && subParents.has(event.itemId)) return false
            if (parents.has(parent)) keepFor(threadEvents, parent, event)
            if (subParents.has(event.itemId)) keepFor(handBack, parent, event)
          } else if (items.has(event.itemId)) reapply.push(event)
          break
        }
        case "message.revised":
          if (items.has(event.itemId)) return false
          undoAt = Math.min(undoAt, event.seq)
          lastUndoAt = Math.max(lastUndoAt, event.seq)
          break
        case "turn.reverted":
        case "turn.restored":
          undoAt = Math.min(undoAt, event.seq)
          lastUndoAt = Math.max(lastUndoAt, event.seq)
          break
        case "turn.started":
          // A turn seeded from its start alone (`seedTurnStart`) is counted whole only by a replay of everything loaded.
          if (turnsStarted.has(event.turnId) || seededTurns.has(event.turnId)) return false
          seen.turnStart = true
          turnStartedAt.set(event.turnId, event.seq)
          notesInput.push(event)
          break
        case "turn.completed":
        case "turn.cancelled":
        case "turn.interrupted":
        case "turn.failed":
          if (turnsEnded.has(event.turnId)) return false
          seen.end = true
          notesInput.push(event)
          madeFirst(`status:${event.turnId}`, event.seq)
          if (turnsStarted.has(event.turnId)) {
            if (event.type !== "turn.completed" || ends.some((end) => end.turnId === event.turnId)) return false
            ends.push(event)
            reapply.push(event)
          }
          break
        case "usage.recorded":
          seen.usage = true
          notesInput.push(event)
          if (turnsStarted.has(event.turnId)) reapply.push(event)
          break
        case "compaction.updated":
          if (touchedTurns.has(event.turnId)) return false
          if (event.state === "packed") seen.packs = true
          notesInput.push(event)
          break
        case "usage.limit":
          if (event.turnId && touchedTurns.has(event.turnId)) return false
          seen.limit = true
          break
        case "session.orchestration":
          madeFirst(`orchestration:${event.groupId}`, event.seq)
          break
        case "queue.changed":
          seen.queue = true
          break
        case "foreground.state":
          seen.foreground = true
          break
        case "session.permission":
          seen.permission = true
          break
        case "goal.changed":
          seen.goal = true
          break
        case "server.request":
        case "server.request.resolved":
          requestEvents.push(event)
          break
        case "continuity.updated":
          continuityEvents.push(event)
          break
      }
      return true
    }
    for (const event of history.values()) if (!visit(event, false)) return false
    for (const event of missed) if (!visit(event, true)) return false
    ends.sort(bySeq)
    // A closing line is laid where its turn closed, among blocks laid out before any undo; the turns' clocks need a loaded start.
    if (ends.length && undoAt < ends.at(-1)!.seq) return false
    if (seen.end && !seen.turnStart) return false

    // The page on its own, from an empty projection. The maps keyed by item or turn are shared: nothing on the page names a loaded
    // key (checked above), and the loaded keys are kept.
    const loaded = { all: all.splice(0), undone: [...undoneTurns], deleted: [...deletedItems], firstSeq, lastSeq, queue, foreground, lastStop, lastStopBy, permissionMode, lastUsage, turnClock, activeTurn, settledStart, goal, usageLimit, rebuiltAt }
    blocks.length = 0
    undoneTurns.clear()
    deletedItems.clear()
    requests.clear()
    continuity.clear()
    // The page's deltas of an item are kept apart from its loaded ones (the page's come first); those of an item the page starts are
    // joined again below, as the replay joins them.
    const loadedDeltas = new Map<ItemId, number>()
    for (const id of touchedItems as ReadonlySet<ItemId>) {
      const seq = deltaSeqs.get(id)
      if (seq === undefined) continue
      loadedDeltas.set(id, seq)
      deltaSeqs.delete(id)
    }
    firstSeq = undefined
    lastSeq = 0
    queue = []
    foreground = "idle"
    lastStop = undefined
    lastStopBy = undefined
    permissionMode = "ask"
    lastUsage = undefined
    usageNotes.reset()
    turnClock = undefined
    activeTurn = undefined
    settledStart = 0
    goal = undefined
    goalCard = undefined
    goalContinuing = false
    goalRepeats.clear()
    usageLimit = undefined
    rebuiltAt = undefined
    replayed = new Map()
    let handed: Map<ThreadState, SessionEvent[]>
    let pageUsage: typeof lastUsage
    try {
      for (const event of older) apply(event)
    } finally {
      pageUsage = lastUsage
      handed = replayed
      replayed = undefined
    }
    const giveUp = () => {
      firstSeq = loaded.firstSeq
      lastSeq = loaded.lastSeq
      return false
    }
    if (seen.limit && usageLimit) return giveUp()
    // Without a loaded model call, the page's last one is the session's, unless a loaded compaction cleared its context size.
    if (!seen.usage && lastUsage && (seen.packs || loaded.all.some((block) => block.kind === "compaction"))) return giveUp()
    for (const event of reapply) if (event.type === "item.completed" && byItem.get(event.itemId)?.kind === "compaction") return giveUp()
    // The usage notes go on from the page's calls to the loaded ones: a loaded note that now reads differently (the first call after
    // the cut compared with the page's last one) is laid again where its call was.
    const renoted: Array<{ event: Extract<SessionEvent, { type: "usage.recorded" | "compaction.updated" }>; notes: UsageNote[] }> = []
    const sameNotes = (event: SessionEvent, notes: readonly UsageNote[]) => {
      for (let i = 0; ; i++) {
        const block = byItem.get(`note:${event.seq}:${i}` as ItemId)
        if (i >= notes.length) return !block
        if (block?.note?.kind !== notes[i]!.kind || block.note.text !== notes[i]!.text) return false
      }
    }
    const compacting = new Map<TurnId, string>()
    const closed = new Set<TurnId>()
    for (const event of notesInput.sort(bySeq)) {
      if (event.type === "compaction.updated" || event.type === "usage.recorded") {
        if (event.type === "compaction.updated") compacting.set(event.turnId, event.state)
        const notes = event.type === "compaction.updated" ? usageNotes.apply(event) : usageNotes.apply(event, compacting.get(event.turnId) === "writing")
        if (!sameNotes(event, notes)) renoted.push({ event, notes })
      } else {
        usageNotes.apply(event)
        if (!isTurnEnd(event)) continue
        if (compacting.get(event.turnId) === "writing") {
          if (closed.has(event.turnId)) return giveUp()
          compacting.set(event.turnId, "closed")
        }
        closed.add(event.turnId)
      }
    }
    // Where a closing line or a note laid again goes among the loaded blocks: before the first one made after its event.
    const madeAfter = (block: Block, seq: number): boolean | undefined => {
      const named = SEQ_NAMED.exec(block.itemId)
      const at = named ? Number(named[1]) : madeAt.get(block.itemId)
      if (at !== undefined) return Number.isNaN(at) ? undefined : at > seq
      const turnAt = turnStartedAt.get(block.turnId)
      return turnAt !== undefined && turnAt > seq ? true : undefined
    }
    const placed = new Map<number, number>()
    const places = [...ends.map((end) => end.seq), ...renoted.map(({ event }) => event.seq)].sort((a, b) => a - b)
    const place = () => {
      for (let walked = 0, p = 0; p < places.length; p++) {
        for (; walked < loaded.all.length; walked++) {
          const after = madeAfter(loaded.all[walked]!, places[p]!)
          if (after === undefined) return false
          if (after) break
        }
        placed.set(places[p]!, walked)
      }
      return true
    }
    if (!place()) {
      // A block of a loaded turn that started before the event: when its item started is read from the loaded events.
      for (const event of history.values()) if (event.type === "item.started" && event.seq < places.at(-1)! && !madeAt.has(event.itemId)) madeAt.set(event.itemId, event.seq)
      if (!place()) return giveUp()
    }

    // The page's compactions, requests and continuity records come before the loaded ones.
    if (compacted.size) {
      const later = [...compactionUpdates].filter(([turnId]) => !compacted.has(turnId))
      for (const [turnId, event] of later) {
        compactionUpdates.delete(turnId)
        compactionUpdates.set(turnId, event)
      }
    }
    for (const event of requestEvents.sort(bySeq)) {
      if (event.type === "server.request") keepRequest(event)
      else if (event.type === "server.request.resolved") requests.delete(event.requestId)
    }
    for (const event of continuityEvents.sort(bySeq)) keepContinuity(event)
    const olderStop = lastStop
    const olderStopBy = lastStopBy
    settledStart = Math.max(settledStart, loaded.settledStart)
    // The loaded blocks follow the page's; what the loaded events add to the page's items and turns is applied again, in order, a
    // closing line or a note laid where its event was.
    const stale = new Set(renoted.map(({ event }) => event.seq))
    let next = 0
    const keepUntil = (until: number) => {
      for (; next < until; next++) {
        const block = loaded.all[next]!
        const named = block.note ? SEQ_NAMED.exec(block.itemId) : null
        if (named && stale.has(Number(named[1]))) {
          byItem.delete(block.itemId)
          cache.delete(block.itemId)
          continue
        }
        all.push(block)
        blocks.push(block)
      }
    }
    // Where the loaded log was at its last undo, redo or revision: `listBlocks` marks undone runs up to there.
    let marked: number | undefined
    const markUndo = () => {
      if (loaded.rebuiltAt === undefined || marked !== undefined) return
      keepUntil(loaded.rebuiltAt)
      marked = all.length
    }
    const steps: Array<{ seq: number; run: () => void }> = []
    for (const event of reapply) {
      if (isTurnEnd(event)) steps.push({ seq: event.seq, run: () => {
        keepUntil(placed.get(event.seq)!)
        finishTurn(event, { outcome: "completed" })
      } })
      else if (event.type === "item.started") steps.push({ seq: event.seq, run: () => countTurnItem(event) })
      else if (event.type === "usage.recorded") steps.push({ seq: event.seq, run: () => countTurnUsage(event) })
      else steps.push({ seq: event.seq, run: () => {
        history.delete(event.seq)
        project(event)
        remember(event)
      } })
    }
    for (const { event, notes } of renoted) steps.push({ seq: event.seq, run: () => {
      keepUntil(placed.get(event.seq)!)
      addNotes(event, notes)
      for (let i = 0; i < notes.length; i++) cache.delete(`note:${event.seq}:${i}` as ItemId)
    } })
    for (const step of steps.sort((a, b) => a.seq - b.seq)) {
      if (step.seq > lastUndoAt) markUndo()
      // A closing line or a note laid again carries the seq of its event, as when it was applied live.
      applying = step.seq
      step.run()
    }
    markUndo()
    keepUntil(loaded.all.length)
    for (const [id, seq] of loadedDeltas) if (!items.has(id)) deltaSeqs.set(id, seq)
    // The undos come back once the blocks are in place: everything laid above was laid before them.
    for (const turnId of loaded.undone) undoneTurns.add(turnId)
    for (const itemId of loaded.deleted) deletedItems.add(itemId)
    rebuiltAt = marked
    listBlocks()
    firstSeq = older[0]!.seq
    lastSeq = loaded.lastSeq
    if (seen.queue) queue = loaded.queue
    if (seen.foreground) foreground = loaded.foreground
    if (seen.permission) permissionMode = loaded.permissionMode
    lastStop = seen.end ? loaded.lastStop : olderStop
    lastStopBy = seen.end ? loaded.lastStopBy : olderStopBy
    sizesAcrossCut(pageUsage, loaded.firstSeq)
    if (seen.usage) lastUsage = loaded.lastUsage
    if (seen.goal) goal = loaded.goal
    if (seen.limit) usageLimit = loaded.usageLimit
    if (seen.turnStart) {
      activeTurn = loaded.activeTurn
      turnClock = loaded.turnClock
    }
    // A thread the page continues counts its items again, the page's first, and takes the page and the rest of its items it missed.
    const olderOf = new Map<ItemId, ItemEvent[]>()
    for (const event of older) {
      if (event.type !== "item.started" && event.type !== "item.delta" && event.type !== "item.completed") continue
      const parent = markedParent(event) ?? threadOf.get(event.itemId)
      if (parent) keepFor(olderOf, parent, event)
    }
    for (const [parent, own] of olderOf) {
      const thread = threads.get(parent)
      if (!thread) continue
      thread.tools = 0
      thread.last = undefined
      thread.open.clear()
      thread.steps = 0
      thread.stepAt = undefined
      thread.answer = undefined
      thread.ends.clear()
      thread.ended = undefined
      for (const event of [...own, ...(threadEvents.get(parent) ?? [])].sort(bySeq)) countThread(thread, event)
      cache.delete(parent)
      thread.transcript.prepend(handed.get(thread) ?? [], (handBack.get(parent) ?? []).sort(bySeq))
    }
    for (const block of blocks) if (touchedItems.has(block.itemId) || touchedTurns.has(block.turnId)) cache.delete(block.itemId)
    if (loaded.rebuiltAt !== undefined) {
      const shown = new Set<string>(blocks.map((block) => block.itemId))
      for (const itemId of cache.keys()) if (!shown.has(itemId)) cache.delete(itemId)
    }
    return true
  }

  /** The older page joined by replaying the whole loaded history after it, for the pages `joinOlder` cannot join exactly. */
  function replayWith(older: readonly SessionEvent[], missed: readonly SessionEvent[], touchedItems: ReadonlySet<string>, touchedTurns: ReadonlySet<string>) {
    const replay = [...older, ...history.values(), ...missed].sort(bySeq)
    const previousSeq = lastSeq
    const previousFirst = firstSeq ?? Infinity
    const subItems = new Set<string>()
    for (const event of older) if ((event.type === "item.started" || event.type === "item.completed") && markedParent(event)) subItems.add(event.itemId)
    all.length = 0
    blocks.length = 0
    byItem.clear()
    index.clear()
    undoneTurns.clear()
    deletedItems.clear()
    requests.clear()
    continuity.clear()
    turns.clear()
    seededTurns.clear()
    compactionUpdates.clear()
    compactionSizes.clear()
    const laidOut = new Map(cache)
    history.clear()
    deltaSeqs.clear()
    firstSeq = undefined
    lastSeq = 0
    queue = []
    foreground = "idle"
    lastStop = undefined
    lastStopBy = undefined
    permissionMode = "ask"
    lastUsage = undefined
    usageNotes.reset()
    turnClock = undefined
    activeTurn = undefined
    settledStart = 0
    goal = undefined
    goalCard = undefined
    goalContinuing = false
    goalRepeats.clear()
    usageLimit = undefined
    rebuiltAt = undefined
    // Judged again with the whole turn: the older page may bring what the user wrote in it.
    peerAnswers.clear()
    invalidateCounts()
    // The threads stay (an open thread view reads them); their counters are counted again from the replay, and each thread
    // takes the events it has not seen through its own prepend: the older ones, and the rest of an item that starts on the page.
    for (const thread of threads.values()) {
      thread.tools = 0
      thread.last = undefined
      thread.open.clear()
      thread.steps = 0
      thread.stepAt = undefined
      thread.answer = undefined
      thread.ends.clear()
      thread.ended = undefined
    }
    replayed = new Map()
    try {
      for (const event of replay) apply(event)
    } finally {
      const handed = replayed
      replayed = undefined
      for (const [thread, own] of handed) {
        const before = own.filter((event) => event.seq < previousFirst)
        if (before.length) thread.transcript.prepend(before, own.filter((event) => event.seq >= previousFirst && subItems.has((event as ItemEvent).itemId)))
      }
    }
    // The replay invalidates every block it applies events to, which is all of them: the rows laid out before come back for each block
    // the older page did not touch.
    const shown = new Set<string>()
    for (const block of blocks) {
      shown.add(block.itemId)
      if (touchedItems.has(block.itemId) || touchedTurns.has(block.turnId)) cache.delete(block.itemId)
      else if (!cache.has(block.itemId)) {
        const before = laidOut.get(block.itemId)
        if (before) cache.set(block.itemId, before)
      }
    }
    for (const itemId of cache.keys()) if (!shown.has(itemId)) cache.delete(itemId)
    lastSeq = Math.max(lastSeq, previousSeq)
  }

  /** The item an event belongs to for `release`: a sub-agent's items belong to the call that started it. */
  function unitOf(event: SessionEvent): ItemId | undefined {
    const itemId = "itemId" in event && typeof event.itemId === "string" ? (event.itemId as ItemId) : undefined
    return itemId === undefined ? undefined : (threadOf.get(itemId) ?? itemId)
  }

  /**
   * The latest seq at or before `target` that history can be cut at: no item kept from it on began before it (its deltas are held as
   * one text, which a page fetched again would add to). Undefined when no such seq drops anything.
   */
  function cutSeqAtOrBefore(target: number) {
    // An older page joins after the loaded events (`joinOlder`): the history is put in seq order here, where order matters.
    const events = [...history.values()].sort(bySeq)
    const began = new Map<ItemId, number>()
    for (const event of events) {
      const unit = unitOf(event)
      // An item whose start is not loaded began before everything here: no cut after its first event.
      if (unit !== undefined && !began.has(unit)) began.set(unit, event.type === "item.started" ? event.seq : -Infinity)
    }
    let reach = Infinity
    for (let at = events.length - 1; at > 0 && reach > -Infinity; at--) {
      const event = events[at]!
      const unit = unitOf(event)
      if (unit !== undefined) reach = Math.min(reach, began.get(unit)!)
      if (event.seq <= target && reach >= event.seq) return event.seq
    }
    return undefined
  }

  /**
   * Lets go of the history far above the reader: the blocks, their rows and the events behind them, so a session read to its top
   * holds no more than one read from its bottom. The newest `keep` blocks stay, and so does every block within `rows` rows of the
   * bottom and from the newest prompt down (the sticky prompt shows it). Offsets count from the bottom, so the viewport does not move.
   * What the replay of older pages counts (usage, the goal, the permission) stays as it is until such a page comes back.
   * Returns the seq to page back from (the daemon's `before` cursor) or undefined when nothing went.
   */
  function release({ keep, width, rows }: { keep: number; width: number; rows: number }): number | undefined {
    if (firstSeq === undefined || blocks.length < keep + 2 * WINDOW_STEP || blocks.length < releasedAt + WINDOW_STEP) return undefined
    releasedAt = blocks.length
    const perBlock = counts(width)
    const first = firstShown()
    let cut = blocks.length
    // Blocks above the laid-out window are never on screen: past it, the rows to keep are already kept.
    for (let kept = 0; cut > 0 && (blocks.length - cut < keep || kept < rows); kept += cut >= first ? (perBlock[cut - first] ?? 0) : rows) cut--
    const prompt = blocks.findLastIndex((block) => block.kind === "user_message")
    if (prompt >= 0) cut = Math.min(cut, prompt)
    const target = blocks.slice(cut).find((block) => block.seq !== undefined)?.seq
    const cutSeq = target === undefined ? undefined : cutSeqAtOrBefore(target)
    if (cutSeq === undefined) return undefined
    let drop = 0
    while (drop < all.length && (all[drop]!.seq ?? -Infinity) < cutSeq) drop++
    if (drop < WINDOW_STEP) return undefined
    const shownBefore = blocks.length
    const gone = new Set(all.splice(0, drop).map((block) => block.itemId))
    for (const itemId of gone) {
      byItem.delete(itemId)
      childNotices.delete(itemId)
      cache.delete(itemId)
      retained.delete(itemId)
      longCards.delete(itemId)
      grown.delete(itemId)
      threads.delete(itemId)
    }
    for (const [itemId, parent] of threadOf) if (gone.has(parent)) threadOf.delete(itemId)
    for (const [itemId, seq] of deltaSeqs) if (seq < cutSeq) deltaSeqs.delete(itemId)
    // An older page joins after the loaded events, so the events before the cut are not only its head.
    for (const seq of [...history.keys()]) if (seq < cutSeq) history.delete(seq)
    const keptTurns = new Set<TurnId>()
    for (const event of history.values()) if ("turnId" in event && typeof event.turnId === "string") keptTurns.add(event.turnId as TurnId)
    if (activeTurn) keptTurns.add(activeTurn)
    for (const turnId of turns.keys()) if (!keptTurns.has(turnId)) turns.delete(turnId)
    for (const turnId of seededTurns) if (!keptTurns.has(turnId)) seededTurns.delete(turnId)
    for (const turnId of compactionUpdates.keys()) if (!keptTurns.has(turnId)) compactionUpdates.delete(turnId)
    for (const turnId of compactionSizes.keys()) if (!keptTurns.has(turnId)) compactionSizes.delete(turnId)
    for (const turnId of undoneTurns) if (!keptTurns.has(turnId)) undoneTurns.delete(turnId)
    firstSeq = cutSeq
    // The kept blocks keep their rows; the undone runs keep the markers they had (the log lost its first `drop` blocks).
    if (rebuiltAt !== undefined) rebuiltAt = Math.max(0, rebuiltAt - drop)
    listBlocks()
    invalidateCounts()
    // The laid-out window keeps its first block, or starts at the first kept one when that went.
    const shownFirst = Math.max(0, first - (shownBefore - blocks.length))
    olderLoaded = Math.max(0, blocks.length - WINDOW_BLOCKS - shownFirst)
    releasedAt = blocks.length
    return cutSeq
  }

  /** Line counts of all blocks at `width`; recomputed only when blocks were added/finished or width changed. */
  function counts(width: number) {
    const first = firstShown()
    // A lazily loaded diagram module changes block heights after the first layout: the counts must follow it.
    const generation = mermaidGeneration() + (images?.generation() ?? 0) * 1_000_003
    if (totalLinesWidth !== width || countsFirst !== first || countsGeneration !== generation || lineCounts.length !== blocks.length - first) {
      lineCounts = blocks.slice(first).map((block) => countOf(block, width))
      countsFirst = first
      countsGeneration = generation
      totalLinesWidth = width
      grown.clear()
    }
    for (const itemId of grown) {
      const at = index.get(itemId)
      if (at !== undefined && at >= first && at - first < lineCounts.length) lineCounts[at - first] = countOf(blocks[at]!, width)
    }
    grown.clear()
    return lineCounts
  }

  /**
   * The reasoning cap follows the viewport's height, which can change between two calls of one frame (the sticky prompt takes a row):
   * only the reasoning blocks are recounted, from their layout at that cap when they have one (`Cached.other`). Recounting every block
   * there cost a layout key per loaded block on every frame (7 ms of a streamed frame after scrolling through 10,000 messages), and
   * laying out every reasoning block again cost 10 ms a frame with a window of 100 reasoning turns.
   */
  function recountReasoning() {
    const first = firstShown()
    if (totalLinesWidth === 0 || countsFirst !== first || lineCounts.length !== blocks.length - first) return
    for (let i = first; i < blocks.length; i++) if (blocks[i]!.kind === "reasoning") lineCounts[i - first] = countOf(blocks[i]!, totalLinesWidth)
  }

  /** A live event joined the log: with a `transcript` view installed the list is planned again (docs/views.md); otherwise nothing. */
  let planned = ""
  function replan() {
    if (!views.hasCustom("transcript")) return
    // Streaming text changes no block's place or state: the plan is made again when a block joins or one of the newest changes state.
    const signature = `${all.length}|${all.slice(-6).map((block) => block.status).join()}`
    if (signature === planned) return
    planned = signature
    listBlocks()
    invalidateCounts()
  }

  /** A sending block's state changed: its rows are laid out again. */
  function restate(key: string, state: "sending" | "waiting" | "failed", note?: string) {
    const block = sendingBlocks.find((entry) => entry.sending!.key === key)
    if (!block) return
    block.sending = { state, key, ...(note ? { note } : {}) }
    cache.delete(block.itemId)
    invalidateCounts()
  }

  return {
    apply,
    replan,
    /** A short answer came for a message already in the chat: its rows are counted again. */
    quickReplied: invalidateCounts,
    /** Messages sent to a chat another machine runs, shown as sent until that machine's copy arrives (`Block.sending`). */
    sending: {
      /** Shows `text` as a sent message now; a message that failed before goes, the new one stands in its place. */
      add({ key, text, at }: { key: ItemId; text: string; at: number }) {
        const real = byItem.get(key)
        if (real?.kind === "user_message" && !real.notice && !real.shell || index.has(`sending:${key}` as ItemId)) return
        for (const failed of sendingBlocks.filter((block) => block.sending!.state === "failed")) dropSending(failed)
        const block: Block = { itemId: `sending:${key}` as ItemId, turnId: `sending:${key}` as TurnId, kind: "user_message", text, status: "ok", at, sending: { state: "sending", key } }
        sendingBlocks.push(block)
        index.set(block.itemId, blocks.length)
        blocks.push(block)
        invalidateCounts()
      },
      /** The machine that runs the chat took it: its own copy is on its way, or came first in other words. */
      sent(key: string, queueId: unknown) {
        const block = sendingBlocks.find((entry) => entry.sending!.key === key)
        if (!block) return
        if (typeof queueId === "string") {
          if (here.has(queueId)) return dropSending(block)
          const came = strangers.findIndex((message) => isCopy(message, queueId, block.text))
          if (came >= 0) { strangers.splice(came, 1); return dropSending(block) }
          taken.set(key, queueId)
        }
        if (block.sending!.state !== "sending") restate(key, "sending")
      },
      /** Held until the machine that runs the chat is reachable: `note` says so under the message. */
      waiting: (key: string, note: string) => restate(key, "waiting", note),
      /** Not sent: `note` says why under the message. */
      failed: (key: string, note: string) => restate(key, "failed", note),
      /** Gone without an item of its own (answered without a turn): the message leaves the transcript. */
      drop(key: string) {
        const block = sendingBlocks.find((entry) => entry.sending!.key === key)
        if (block) dropSending(block)
      },
      /** Whether a queue entry's preview is a message shown here as sent: the queue does not draw it a second time. */
      covers(preview: string) {
        const shown = preview.replace(/\s+/g, " ").trim()
        return shown !== "" && sendingBlocks.some((block) => block.sending!.state !== "failed" && block.text.replace(/\s+/g, " ").trim().startsWith(shown))
      },
      get count() {
        return sendingBlocks.length
      },
    },
    get revision() {
      return revision
    },
    /**
     * `revision` without the text streamed into answers and thoughts: what reads only the tool calls, their files and the list's
     * shape (the panel's galaxy) is stale only when this moves, so a streamed answer does not build it again at every delta.
     */
    get toolsRevision() {
      return revision - textDeltas
    },
    /** The sub-agents an engine reported inside this session, in the order they were called. */
    agentThreads: (): AgentThread[] => subagentCalls().map(agentThread),
    /** The transcript of the sub-agent called by `itemId` (a transcript like this one), when it has reported anything. */
    // A sub-agent that has not reported a step yet (still starting, or thinking) opens on an empty thread that fills as it works.
    agentTranscript: (itemId: ItemId): unknown => threads.get(itemId)?.transcript ?? (blocks.some((block) => block.kind === "tool_call" && block.meta?.subagent === true && block.itemId === itemId) ? threadState(itemId).transcript : undefined),
    /**
     * Whether a sub-agent's thread holds its whole start: the call that started it is loaded, and every event after it is (a session
     * loads newest first, without gaps). False while the window starts inside the thread, which then begins mid-message.
     */
    agentThreadLoaded: (itemId: ItemId): boolean => index.has(itemId),
    prepend,
    /**
     * The session's latest usage record when the opening window holds none (a long turn of an engine that records one per turn): it
     * gives the context and the cache figures their last reading without a note or a position in the log. Applied before the window.
     */
    seedUsage(event: Extract<SessionEvent, { type: "usage.recorded" }>) {
      if (lastUsage) return
      lastUsage = { provider: event.provider, model: event.model, contextTokens: usageContext(event), callAt: event.at - (event.profile?.durationMs ?? 0), ...(event.contextWindow ? { contextWindow: event.contextWindow } : {}), ...(event.contextApprox ? { contextApprox: true } : {}), ...(event.compactAt ? { compactAt: event.compactAt } : {}) }
      usageNotes.apply(event)
      revision++
    },
    /**
     * The session's state and permission mode as the daemon has them, for an opening window with no event that says so: a mode set
     * long ago, a turn at work since before the window. An event already applied is as new as they are and wins.
     */
    seedState(session: { state?: ForegroundState | undefined; permission?: PermissionMode | undefined }) {
      if (!session.state || !session.permission) return
      if (!heard.foreground) foreground = session.state
      if (!heard.permission) permissionMode = session.permission
      heard.seeded = true
      revision++
    },
    /**
     * The start of the turn the opening window begins inside of (`EventsWindow.turnStarted`), applied before the window: its closing
     * line knows when it began without the pages back to it. Only when and who started it; the page that holds it, once read, joins
     * by replaying what is loaded, so the turn is then counted from its own events.
     */
    seedTurnStart(event: Extract<SessionEvent, { type: "turn.started" }>) {
      if (turns.has(event.turnId) || firstSeq !== undefined) return
      seededTurns.add(event.turnId)
      turns.set(event.turnId, { startedAt: event.at > 0 ? event.at : undefined, model: undefined, input: 0, output: 0, reasoning: 0, usage: false, items: 0, ...(options.agent ? { agent: options.agent() } : {}) })
    },
    release,
    get lastSeq() {
      return lastSeq
    },
    get foreground() {
      return foreground
    },
    get lastStop() {
      return lastStop
    },
    get lastStopBy() {
      return lastStopBy
    },
    get permissionMode() {
      return permissionMode
    },
    get lastUsage() {
      return lastUsage
    },
    /** Token totals of the usage events this client has seen, and the last call's own numbers. */
    get sessionUsage() {
      return usageNotes.totals
    },
    get modelUsage() {
      return usageNotes.models
    },
    get lastCall() {
      return usageNotes.last
    },
    /** Estimated cost of the loaded window's calls (micro-USD), and the last calls' timings. */
    get sessionCost() {
      return usageNotes.cost
    },
    get recentCalls() {
      return usageNotes.calls
    },
    /** Advisor consultations in the loaded transcript (docs/advisor.md): how many, and the advisor model's tokens. */
    get advisorUsage() {
      let calls = 0, input = 0, output = 0
      for (const block of blocks) {
        if (block.meta?.advisorTrigger === undefined) continue
        calls++
        input += Number(block.meta.advisorInputTokens ?? 0)
        output += Number(block.meta.advisorOutputTokens ?? 0)
      }
      return { calls, input, output }
    },
    get recentTurnTimes() {
      return usageNotes.turnTimes
    },
    /** Context size at the end of recent turns (the footer forecast). */
    get recentContexts() {
      return usageNotes.contexts
    },
    get turnClock() {
      return turnClock
    },
    get activeTurn() {
      return activeTurn
    },
    get goal() {
      return goal
    },
    get usageLimit() {
      return usageLimit
    },
    get queue() {
      return queue
    },
    restoreContinuity(records: readonly import("@mendcode/protocol").ContinuitySummary[]) {
      continuitySnapshot.clear()
      for (const record of records) continuitySnapshot.set(record.id, record)
    },
    restoreAsyncRequests(events: readonly Extract<SessionEvent, { type: "server.request" }>[]) {
      for (const event of events) if (!resolvedRequests.has(event.requestId)) asyncRequests.set(event.requestId, event)
    },
    get continuityJobs() {
      const combined = new Map(continuitySnapshot)
      for (const [id, record] of continuity) if (!combined.has(id) || combined.get(id)!.updatedAt <= record.updatedAt) combined.set(id, record)
      return [...combined.values()].filter((record) => record.kind === "job")
    },
    get pendingRequests() {
      return [...requests.entries()].map(([requestId, request]) => ({ requestId, ...request })).concat([...asyncRequests.values()].filter((event) => !requests.has(event.requestId) && !resolvedRequests.has(event.requestId)).map((event) => ({ requestId: event.requestId, kind: event.kind, title: event.title, detail: event.detail })))
    },
    blocks: () => blocks as readonly Block[],
    /** Where a shown block is in `blocks()`, -1 when it is not shown: a lookup, not a scan. */
    blockIndex: (itemId: ItemId): number => index.get(itemId) ?? -1,
    /** The laid-out lines of one block at `width`, its trailing blank row included; empty for an unknown block. */
    blockLines(itemId: ItemId, width: number): ViewLine[] {
      const at = index.get(itemId)
      return at === undefined ? [] : linesOf(blocks[at]!, width)
    },
    /** What a block carries as files (images, documents); empty for an unknown block. */
    attachmentsOf: (itemId: ItemId): readonly Attachment[] => byItem.get(itemId)?.attachments ?? [],
    compactions(): Compaction[] {
      const entries = new Map<TurnId, Compaction>()
      for (const [turnId, event] of compactionUpdates) {
        if (undoneTurns.has(turnId)) continue
        entries.set(turnId, { ...event, summary: "", state: event.state === "writing" && activeTurn !== turnId ? "interrupted" : event.state })
      }
      for (const block of blocks) {
        if (block.kind !== "compaction" || undoneTurns.has(block.turnId)) continue
        const data = entries.get(block.turnId) ?? legacyCompaction(block.turnId, block.text, block.status)
        entries.set(block.turnId, { ...data, ...compactionFacts(block.meta), summary: block.text, itemId: block.itemId })
      }
      return [...entries.values()]
    },
    setAppearance(next: Partial<TuiProfile> & { reasoning: string; toolOutput: string }) {
      appearance = { ...appearance, ...next }
      renderer = appearance.messageRenderer
      timestamps = timestampPlace(appearance.timestamps)
      toolDesign = toolDesignOf(appearance.toolDesign)
      username = appearance.showUsername ? appearance.username : ""
      setColorOverrides(parseMarkdownColors(appearance.markdownColors).colors)
      reasoningVisibility = next.reasoning
      toolOutput = next.toolOutput
      doneSymbol = next.doneSymbol ?? g.done
      appearanceChanged = true
      for (const thread of threads.values()) thread.transcript.setAppearance(next)
      cache.clear()
      invalidateCounts()
    },
    get toolsExpanded() {
      return toolsExpanded
    },
    get mode() {
      return mode
    },
    /** Switching mode re-renders from the same events; nothing is refetched. */
    setMode(next: PresentationMode) {
      if (next === mode) return
      mode = next
      // The sub-agents' threads read the same way: one opened next shows the mode the chat says.
      for (const thread of threads.values()) thread.transcript.setMode(next)
      toolsExpanded = next === "full"
      toolsOpenAll = false
      cache.clear()
      invalidateCounts()
    },
    /** Extensions loaded or one was disabled: every cached block is drawn again with the new hooks. */
    refresh() {
      cache.clear()
      invalidateCounts()
    },
    toggleConceal() {
      conceal = !conceal
      cache.clear()
      invalidateCounts()
    },
    get concealed() { return conceal },
    /** Whether a click on the card's page strip adds rows under it. */
    growsByPage(itemId: ItemId): boolean {
      const block = byItem.get(itemId)
      return block?.kind === "tool_call" && grows(block)
    },
    /** The row naming the file whose diff row `row` of an open card belongs to, for the row pinned while that one is scrolled off; undefined for any other block. */
    openDiffHeader(itemId: ItemId, width: number, row: number): ViewLine | undefined {
      const block = byItem.get(itemId)
      if (block?.kind !== "tool_call" || !isFileEdit(block.title) || levelOf(block) !== "full") return undefined
      const lines = linesOf(block, width)
      for (let at = Math.min(row, lines.length - 1); at >= 0; at--) if (isHeading(lines[at]!.spans)) return lines[at]
      return undefined
    },
    /** Ctrl+O (S3): expands or collapses every tool card; only tool caches are invalidated. */
    toggleTools() {
      toolsExpanded = !toolsExpanded
      toolsOpenAll = !toolsOpenAll
      // ctrl+o is a reset for the `<details>` blocks and the cards opened one by one too: they go back to following it.
      detailsState.clear()
      toolOpen.clear()
      toolPage.clear()
      for (const block of blocks) if (block.kind === "tool_call" || block.kind === "user_message" || block.kind === "compaction" || peerAnswers.has(block.itemId)) cache.delete(block.itemId)
      invalidateCounts()
    },
    /**
     * Expands or collapses the `<details>` blocks of one assistant message: the block at `ordinal`, or every block
     * of the message (all open unless all already are) when no ordinal is given. State is kept per block.
     */
    toggleDetails(itemId: ItemId, ordinal?: number) {
      const block = byItem.get(itemId)
      if (!block) return
      if (block.kind === "tool_call" || block.kind === "artifact" && block.meta?.memorySaved === true) return toggleTool(block, ordinal ?? FOLD_CARD)
      if (ordinal === FOLD_ANSWER) {
        detailsState.set(`${itemId}:answer`, !answerOpen(itemId))
        cache.delete(itemId)
        return invalidateCounts()
      }
      if (block.kind === "compaction") {
        if (!openItems.delete(itemId)) openItems.add(itemId)
        cache.delete(itemId)
        return invalidateCounts()
      }
      const defaults = detailsDefaults(block.text)
      const targets = ordinal === undefined ? defaults.map((_, n) => n) : ordinal >= 0 && ordinal < defaults.length ? [ordinal] : []
      const key = (n: number) => `${itemId}#${n}`
      const open = !targets.every((n) => detailsState.get(key(n)) ?? (detailsAllOpen() || defaults[n]))
      for (const n of targets) detailsState.set(key(n), open)
      cache.delete(itemId)
      invalidateCounts()
    },
    /**
     * Find (`/find`) searches the rows on screen, so a hit inside a folded run or a capped tool body would be missed. While a
     * query is typed, the runs and cards whose full text has the query but whose rows do not are opened (a card at the page
     * holding the first hit); `endFind` puts them back. True when something opened or closed, so the caller lays out again.
     */
    revealFind(query: string, width: number): boolean {
      const has = (text: string) => (/[A-Z]/.test(query) ? text : text.toLowerCase()).includes(query)
      const wanted = new Set<ItemId>()
      if (query.length >= 2) {
        for (const block of blocks.slice(firstShown())) {
          if (block.kind !== "tool_call" || block.status === "running" || !has(block.text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\r/g, ""))) continue
          const shows = () => linesOf(block, width).some((line) => has(line.text))
          const was = revealedCards.has(block.itemId)
          if (!was && shows()) continue
          const own = toolOpen.get(block.itemId)
          const lines = block.text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\r/g, "").replace(/\s+$/, "").split("\n").filter((line) => line.length > 0)
          wanted.add(block.itemId)
          if (!was && own !== true) {
            toolOpen.set(block.itemId, true)
            revealedCards.set(block.itemId, own)
          }
          toolPage.set(block.itemId, Math.floor(Math.max(0, lines.findIndex(has)) / (grows(block) ? DIFF_OPEN_ROWS : TOOL_PAGE_LINES)))
          cache.delete(block.itemId)
          invalidateCounts()
        }
      }
      let changed = wanted.size > 0
      for (const [itemId, before] of revealedCards) {
        if (wanted.has(itemId)) continue
        if (before === undefined) toolOpen.delete(itemId)
        else toolOpen.set(itemId, before)
        toolPage.delete(itemId)
        revealedCards.delete(itemId)
        cache.delete(itemId)
        changed = true
      }
      if (changed) invalidateCounts()
      return changed
    },
    /** The find bar closed: what `revealFind` opened goes back. */
    endFind() {
      revealedCards.forEach((before, itemId) => {
        if (before === undefined) toolOpen.delete(itemId)
        else toolOpen.set(itemId, before)
        toolPage.delete(itemId)
        cache.delete(itemId)
      })
      revealedCards.clear()
      invalidateCounts()
    },
    /** Opens or folds one long item (a user message, a compaction summary) on its own. */
    toggleItem(itemId: ItemId) {
      if (!openItems.delete(itemId)) openItems.add(itemId)
      cache.delete(itemId)
      invalidateCounts()
    },
    /**
     * Visible lines for a viewport of `height` rows, `offset` rows above the bottom.
     * Touches only blocks that intersect the viewport.
     */
    from(itemId: ItemId, width: number, height: number): Line[] {
      const at = index.get(itemId)
      if (at === undefined || height <= 0) return []
      const parts: Line[][] = []
      let remaining = height
      for (let i = blocks.length - 1; i >= at && remaining > 0; i--) {
        const lines = linesOf(blocks[i]!, width).slice(-remaining).map((line) => line.spans)
        parts.unshift(lines)
        remaining -= lines.length
      }
      return parts.flat()
    },
    viewport(width: number, height: number, offset = 0): ViewLine[] {
      const rows = reasoningRowsFor(height)
      if (rows !== reasoningRows) {
        reasoningRows = rows
        recountReasoning()
      }
      const perBlock = counts(width)
      const first = firstShown()
      const live = blocks.length > 0 && blocks[blocks.length - 1]?.status === "running" ? blocks.length - 1 : -1
      if (live >= first) perBlock[live - first] = linesOf(blocks[live]!, width).length
      const out: ViewLine[] = []
      let skip = offset
      for (let i = blocks.length - 1; i >= first && out.length < height; i--) {
        const count = perBlock[i - first] ?? 0
        if (skip >= count) {
          skip -= count
          continue
        }
        const lines = linesOf(blocks[i]!, width)
        const end = lines.length - skip
        const start = Math.max(0, end - (height - out.length))
        out.unshift(...lines.slice(start, end))
        skip = 0
      }
      return out
    },
    /** Lines of the laid-out window (the newest `WINDOW_BLOCKS` blocks and whatever `loadOlder` added). */
    totalLines(width: number) {
      const perBlock = counts(width)
      const total = perBlock.reduce((sum, n) => sum + n, 0)
      // A streaming block grows between recounts; the viewport lays it out fresh, so the total must too, or a reader scrolled up drifts with every delta.
      const live = blocks.length > 0 && blocks[blocks.length - 1]?.status === "running" ? blocks.length - 1 : -1
      const first = firstShown()
      return live >= first ? total - (perBlock[live - first] ?? 0) + linesOf(blocks[live]!, width).length : total
    },
    /** Blocks above the window: received, not laid out yet. */
    get olderBlocks() {
      return firstShown()
    },
    /** Lays out `WINDOW_STEP` more blocks above the window; how many were added (0 at the very start). */
    loadOlder() {
      const before = firstShown()
      if (before === 0) return 0
      olderLoaded += WINDOW_STEP
      return before - firstShown()
    },
    /**
     * Keeps the window's first block where it was (`first` is `olderBlocks` read before new events): without it the
     * newest blocks push the window's top out and a reader scrolled up would drift.
     */
    pinWindow(first: number) {
      olderLoaded = Math.max(olderLoaded, blocks.length - WINDOW_BLOCKS - first)
    },
    /**
     * The viewport offset (rows above the bottom) that puts the top of block `itemId` on the first row of a viewport of
     * `height` rows, widening the window to reach it. Undefined when the block is not shown (unknown, or undone).
     */
    offsetFor(itemId: ItemId, width: number, height: number): number | undefined {
      const at = index.get(itemId)
      if (at === undefined) return undefined
      if (at < firstShown()) olderLoaded += firstShown() - at
      const perBlock = counts(width)
      const first = firstShown()
      let before = 0
      for (let i = 0; i < at - first; i++) before += perBlock[i] ?? 0
      const total = perBlock.reduce((sum, n) => sum + n, 0)
      return Math.max(0, Math.min(total - before - height, total - height))
    },
    /** Restores an item row at its previous screen row after prepend changes layout above it. */
    offsetForAnchor(anchor: { itemId: ItemId; row: number; screenRow: number }, width: number, height: number) {
      const at = index.get(anchor.itemId)
      if (at === undefined) return undefined
      if (at < firstShown()) olderLoaded += firstShown() - at
      const perBlock = counts(width)
      const first = firstShown()
      const before = perBlock.slice(0, at - first).reduce((sum, n) => sum + n, 0)
      const total = perBlock.reduce((sum, n) => sum + n, 0)
      return Math.max(0, total - height - before - anchor.row + anchor.screenRow)
    },
    /** Shown blocks (undone turns leave a marker), in order. */
    get visibleCount() {
      return blocks.length
    },
  }
}
export type Transcript = ReturnType<typeof createTranscript>

/** Messages and tool calls among the blocks past the first `from`: what the jump pill counts as new (a turn's closing line is not). */
export function newItems(blocks: readonly Block[], from: number): number {
  let count = 0
  for (let at = Math.max(0, from); at < blocks.length; at++) if (blocks[at]!.kind !== "status") count++
  return count
}

/** Per-session view state kept outside any mounted component, so navigation never loses it (FC-04, I8). */
export function createViewState() {
  /** `unseen` counts the messages and tool calls that arrived below the viewport since the reader left the bottom; zero while following. */
  const sessions = new Map<string, { offset: number; follow: boolean; draft: string; unseen: number }>()
  const get = (sessionId: string) => {
    let state = sessions.get(sessionId)
    if (!state) sessions.set(sessionId, (state = { offset: 0, follow: true, draft: "", unseen: 0 }))
    return state
  }
  const settle = (state: { offset: number; follow: boolean; unseen: number }) => {
    state.follow = state.offset === 0
    if (state.follow) state.unseen = 0
  }
  return {
    get,
    scroll(sessionId: string, delta: number, maxOffset: number) {
      const state = get(sessionId)
      state.offset = Math.min(Math.max(0, state.offset + delta), Math.max(0, maxOffset))
      settle(state)
    },
    /** Puts the viewport `offset` rows above the bottom (clamped), as a jump to a message does. */
    jump(sessionId: string, offset: number, maxOffset: number) {
      const state = get(sessionId)
      state.offset = Math.min(Math.max(0, offset), Math.max(0, maxOffset))
      settle(state)
    },
    /** New content keeps a reader's position steady unless they are following the bottom; `addedItems` new messages and calls are counted. */
    onGrowth(sessionId: string, addedLines: number, addedItems = 0) {
      const state = get(sessionId)
      // An undo removes lines: the offset follows them down, never below the bottom.
      if (!state.follow) {
        state.offset = Math.max(0, state.offset + addedLines)
        if (addedItems > 0) state.unseen += addedItems
        settle(state)
      }
    },
  }
}
