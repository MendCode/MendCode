import { foldForPage } from "./caps-pages"
import { FOLD_CARD } from "../../view/tool-frame"
import { scopeToggleHit } from "../lazy-pages"
import type { createSession } from "./session"
import { modelWithEffort } from "../../view/model-label"
import { chipRowAttachments, liveAttachments } from "../../view/attachments"
import type { createScratch } from "./scratch"
import type { createGoal } from "./goal"
import type { createPrompt } from "./prompt"
import { sideChat, sideChatKeptKey, type createAside } from "./aside"
import type { createModel } from "./model"
import type { createAgents } from "./agents"
import { noteRecent } from "../../view/model-prefs"
import type { PermissionMode, ModelsReport, SessionId } from "@mendcode/protocol"
import { workflowOf } from "../../view/session-label"
import { noteCmdKeys } from "../key-labels"
import { COMMENT_KEY, KEY_ACTIONS, LEADER_TIMEOUT_MS, resolveKey, takesBack, type BindingAction } from "../keymap"
import { sidebarButtonExtension } from "@mendcode/protocol/wire"
import { mouseGesture } from "../mouse-gestures"
import type { TuiActions } from "@mendcode/extension-api"
import { nextVariantChoice, nextModelChoice } from "../model-cycle"
import { answersForItself, parseSlash, runsOnSelect, takesArguments } from "../../view/commands"
import { shellPlaceholderFor } from "../../view/prompt-chrome"
import { buttonToken, isButtonId, projectSessions, SETTLED_MORE, SETTLED_ROW, SIDEBAR_GAP, sidebarStops } from "../../view/sidebar"
import { autoSettled, SETTLED_FIRST, SETTLED_PAGE } from "../../view/sidebar-marks"
import { scrollSidebarWindow, sidebarClickAllowed } from "../../view/sidebar-window"
import { approvalChoicesOf, type ApprovalChoice, type PanelRequest } from "../../view/request-panel"
import type { AppContext } from "./context"
import { EDIT_ACTIONS, type EditAction } from "../../view/editor-actions"
import type { AgentsReport } from "@mendcode/protocol"
import { HOME_BOT_PREFIX, homeVisibleSessions, type HomeSession } from "../../view/home"
import { PERMISSION_MODES, MOUSE_SGR, SUSPEND_AGAIN_MS } from "./constants"
import { rightBarCells } from "../../view/right-bar"
import { rightClick } from "../selection"
import { createMouseSelection } from "./mouse-selection"
import { createFieldMouse } from "./field-mouse"
import { loopbackPort } from "@mendcode/protocol/loopback"
import { portsFor } from "./ports-lazy"
import { createDetails } from "./details"
import { createOptionKeys } from "./option-keys"
import { createBlockCopy } from "./block-copy"
import { footerShowsModel } from "../../view/tui-profile"
import { fileInSlot, panelWanted, sideChatWide } from "./file-slot"
import { HANDED_OVER, queuePolicy, sendNowQueue, takeableQueue, userQueue } from "./queue-policy"
import { fastStep, wheelStep } from "./page-wheel"

/** The arrows of a terminal in application-cursor mode, as the list reads them. */
const APPLICATION_ARROWS: Record<string, string> = { "\x1bOA": "\x1b[A", "\x1bOB": "\x1b[B", "\x1bOC": "\x1b[C", "\x1bOD": "\x1b[D" }

/** Two Tabs closer than this are one key held down, which then changes the list's tab at the second pace. */
const TAB_REPEAT_MS = 120
const TAB_HOLD_MS = 450

export function createKeys(ctx: AppContext, actions: {
  slashMenu: ReturnType<typeof import("./slash-menu").createSlashMenu>
  /** Tuck away, Later and their undo, loaded by the first key that needs them. */
  chatPlace(): Promise<import("./chat-place").ChatPlace>
  /** Esc while dictating drops the clip; false when nothing is being dictated. */
  cancelVoice(): boolean
  /** Holding space on the plain prompt dictates; true when the key was taken for it. */
  voiceKey(key: string): boolean
  /** The find bar's keys while it is open (false lets a key through). */
  findKey(key: string): Promise<boolean>
  openFind(query?: string): void
  composer: ReturnType<typeof import("./composer-recovery").createComposerRecovery>
  stopConsole(): void
  compactionLive: ReturnType<typeof import("./compaction-live").createCompactionLive>
  openAgent(id: string): Promise<void>
  /** A click on a card of the chat: true when it was a sub-agent's call and that sub-agent is being opened. */
  openAgentCard(itemId: import("@mendcode/protocol").ItemId): boolean
  navigateSession(action: import("./subagents").SessionNavigation): Promise<boolean>
  releaseBackgroundWriter(): Promise<void>
  /** Keys while a return prompt is open (true when it took the key). */
  returnKey(key: string): Promise<boolean>
  psKey(key: string): Promise<boolean>
  stashKey(key: string): void
  draftsKey(key: string): Promise<void>
  queueKey(key: string): Promise<void>
  restoreUnsent: ReturnType<typeof createPrompt>["restoreUnsent"]
  scratchKey: ReturnType<typeof createScratch>["scratchKey"]
  endScratchEdit: ReturnType<typeof createScratch>["endScratchEdit"]
  endGoalEdit: ReturnType<typeof createGoal>["endGoalEdit"]
  syncMentions: ReturnType<typeof createPrompt>["syncMentions"]
  convertShortcode: ReturnType<typeof createPrompt>["convertShortcode"]
  paletteInput: (key: string) => Promise<void>
  openPalette: () => Promise<void>
  scrollTranscript: (lines: number) => void
  pageKey: (key: string) => Promise<void>
  suggestionPool: ReturnType<typeof createPrompt>["suggestionPool"]
  runSlash: (text: string) => Promise<boolean>
  chatWidth: () => number
  /** Whether the left list shows at this width (the search draws in it). */
  sidebarShown: (width: number) => boolean
  /** The columns the left list takes, without the gap. */
  sidebarCells: (width: number) => number
  /** The columns the transcript's text is laid out in (the chat column less the scrollbar's). */
  transcriptWidth: () => number
  pickApproval: (index: number) => Promise<void>
  pickQuestion: (index: number) => void | Promise<void>
  questionKey: (key: string) => Promise<boolean>
  planReviewKey: (key: string) => Promise<boolean>
  pasteClipboardImage: ReturnType<typeof createPrompt>["pasteClipboardImage"]
  pendingPanelRequest: () => (PanelRequest & { kind: "approval" | "question"; }) | undefined
  tuiActions: TuiActions
  rewind: ReturnType<typeof createSession>["rewind"]
  confirmGoalPrompt: ReturnType<typeof createGoal>["confirmGoalPrompt"]
  goalAction: ReturnType<typeof createGoal>["goalAction"]
  goalCardKey: ReturnType<typeof createGoal>["goalCardKey"]
  /** ctrl+s with the usage-limit bar open (false when it is not) and a click on one of its chips. */
  limitKey: () => Promise<boolean>
  limitClick: (row: number, col: number) => Promise<boolean>
  /** esc with an armed auto-resume in the minimal view, where the one muted line says `esc cancel` (false when it does not apply). */
  limitEscape: () => Promise<boolean>
  /** esc while `/reload` or `/restart` waits for the response: the wait is dropped (false when nothing waits). */
  cancelWait: () => boolean
  rightKey: (key: string) => Promise<boolean>
  /** The file viewer's controller as the terminal sees it before it is loaded (`file-open.ts`). */
  fileOpen: ReturnType<typeof import("./file-open").createFileOpen>
  asideKey: ReturnType<typeof createAside>["asideKey"]
  modelQuickKey(key: string): Promise<void>
  scrollAside: ReturnType<typeof createAside>["scrollAside"]
  recallOlder: ReturnType<typeof createPrompt>["recallOlder"]
  recallNewer: ReturnType<typeof createPrompt>["recallNewer"]
  ranCommand: ReturnType<typeof createPrompt>["ranCommand"]
  keepDiscarded: ReturnType<typeof createPrompt>["keepDiscarded"]
  onEscape: () => Promise<void>
  scrollApproval: (direction: -1 | 1) => boolean
  resolveRequest: (choice: ApprovalChoice["choice"], label?: string) => Promise<void>
  toggleApprovalExplain: () => boolean
  submit: () => Promise<void>
  loadCustomCommands: ReturnType<typeof createPrompt>["loadCustomCommands"]
  runExtensionCommand: (text: string) => Promise<boolean>
  openExtensionPage: (id: string) => void
  openExtensionModal: (id: string) => void
  /** A key while an extension modal is open: the modal takes every key but the mouse. */
  extensionModalKey: (key: string) => void
  runExtensionAction: (id: string) => boolean
  loadAgentShells: ReturnType<typeof createAgents>["loadAgentShells"]
  editScratch: ReturnType<typeof createScratch>["editScratch"]
  undoEdit: ReturnType<typeof createPrompt>["undoEdit"]
  stashPrompt: ReturnType<typeof createPrompt>["stashPrompt"]
  restoreStash: ReturnType<typeof createPrompt>["restoreStash"]
  editInExternalEditor: ReturnType<typeof createPrompt>["editInExternalEditor"]
  copyAnswer: ReturnType<typeof createPrompt>["copyAnswer"]
  setPermission: (next: PermissionMode) => Promise<boolean>
  takeModels: ReturnType<typeof createModel>["takeModels"]
  changeModelPrefs: ReturnType<typeof createModel>["changeModelPrefs"]
  switchSession: ReturnType<typeof createSession>["switchSession"]
  /** A workflow run's own session opens /workflows on that run; false when it is no run's. */
  openWorkflowOf(sessionId: SessionId): Promise<boolean>
  /** Saves a profile change (`x` on a project row hides the project). */
  changeProfile: (patch: Partial<import("../../view/tui-profile").TuiProfile>) => void
  homeSessions: () => HomeSession[]
  navigateMessage(kind: "next" | "previous" | "last-user"): Promise<void>
  /** `file.open`: the first file path of the selection or the item in view (a list when there are several). */
  openPathInView(): Promise<void>
  /** A left click on the Changes page: a file of its list or the heading of its diff opens in the viewer. */
  changesClick(at: { row: number; col: number }): boolean
  gitClick(at: { row: number; col: number }): Promise<boolean>
}) {
  const { input, state, now, editor, say, fail, requestFrame, drafts, random, leader } = ctx
  let suspendArmedAt = -Infinity
  const details = createDetails(ctx, { chatWidth: () => actions.transcriptWidth(), openFile: (path) => actions.fileOpen.openFile(path) })
  const blockCopy = createBlockCopy(ctx, { chatWidth: () => actions.transcriptWidth() })
  const mouseSelection = createMouseSelection(ctx, { by: (rows) => actions.scrollTranscript(rows), width: () => actions.transcriptWidth(), offset: () => ctx.view.get(state.sessionId).offset, fold: details.click, card: (itemId) => actions.openAgentCard(itemId), openPath: (text, at) => actions.fileOpen.clickPath(text, at), openUrl: (url) => {
    // A loopback address in a chat the hub runs is the hub's own: forward its port first (docs/sync.md, "Ports of a hub chat").
    if (loopbackPort(url) !== undefined && [...state.sessions, ...state.paletteSessions].some((listed) => listed.sessionId === state.sessionId && listed.hub !== undefined)) { void portsFor(ctx).then((ports) => ports.click(url)); return }
    void input.send({ type: "url.open", url }).then((reply) => { if (!reply.ok) fail(`not opened: ${reply.error.message}`) })
  }, openImage: (path, reveal) => void input.send({ type: "image.open", path, ...(reveal ? { reveal: true } : {}) }).then((reply) => { if (!reply.ok) fail(`not opened: ${reply.error.message.replace(/^\[[A-Z]+\]: /, "")}`) }), goalAction: (action) => void actions.goalAction(action), openChild: (taskId) => void actions.openAgent(taskId).then(() => ctx.requestFrame()) })
  /** When the last Tab reached the list, and when one last changed its tab. */
  let tabAt = Number.NEGATIVE_INFINITY
  let tabStepAt = Number.NEGATIVE_INFINITY
  // A press in the side chat's field gives it the keyboard; the other boxes are only drawn as fields while they have it.
  const fields = createFieldMouse(ctx, (box) => {
    const chat = sideChat(ctx)
    chat.kept = undefined
    if (box === ctx.scratchEditor) chat.focused = false
    if (box !== chat.editor) return
    chat.focused = true
    if (state.editingScratch) actions.endScratchEdit()
    state.sidebarFocus = false
    state.rightFocus = false
  })
  const vim = ctx.vim
  const optionKeys = createOptionKeys(ctx)
  /** A session row of the list opens its chat; a workflow's run opens on /workflows, where its tasks are. */
  async function openRow(id: SessionId) {
    const summary = (state.sidebarBots?.sessions() ?? state.sessions).find((session) => session.sessionId === id)
    if (summary && workflowOf(summary)?.root && (await actions.openWorkflowOf(id))) {
      state.sidebarFocus = false
      return
    }
    await actions.switchSession(id)
  }
  const rowActions = { ...actions, switchSession: openRow }
  const rowChat = (id: string | undefined) => id !== undefined && (state.sidebarBots?.live() ? state.sidebarBots.rowSession(id) : state.sessions.find((session) => session.sessionId === id))
  /** ctrl+k as shipped (a rebound key keeps only its own meaning), on an empty prompt with nothing queued and nothing to answer. */
  const opensGoTo = (key: string) => key === "\x0b" && state.bindings.inline.get(key) === "queue.drop" && editor.isEmpty() && state.transcript.queue.length === 0 && !state.shellMode && !actions.pendingPanelRequest()
  /** The "Go to" window over everything (ui/app/go-to.ts); the inline screen has no cards and opens the sessions instead. */
  async function openGoTo() {
    if (input.screen.inline) return void await actions.runSlash("/sessions")
    state.sidebarBots ??= (await import("./sidebar-bots")).createSidebarBots(ctx)
    await state.sidebarBots.goTo(rowActions)
  }
  /** Vim mode applies to the prompt while the setting is on; switching it off drops back to plain insert. */
  function vimOn() {
    if (!state.tuiProfile.vimMode && vim.mode !== "insert") vim.reset()
    if (state.tuiProfile.vimMode) void vim.load()
    return state.tuiProfile.vimMode
  }
  const vimLive = () => vimOn() && !actions.pendingPanelRequest()
  /** Enter inserts a newline while `/multiline` is on, except for a slash command (one line), shell mode and an answer to a pending request. */
  const multilineOn = () => state.tuiProfile.multiline && !state.shellMode && !actions.pendingPanelRequest() && !state.editingScratch && !state.editingGoal && !state.editingMemory && !state.planDraft && !(editor.lines().length === 1 && editor.text.startsWith("/"))
  const { endScratchEdit, endGoalEdit, syncMentions, convertShortcode, paletteInput, openPalette, scrollTranscript, pageKey, suggestionPool, runSlash, chatWidth, pickApproval, pickQuestion, pasteClipboardImage, pendingPanelRequest, tuiActions, rewind, confirmGoalPrompt, scrollAside, recallOlder, recallNewer, onEscape, scrollApproval, resolveRequest, toggleApprovalExplain, submit, loadCustomCommands, runExtensionCommand, openExtensionPage, loadAgentShells, editScratch, undoEdit, stashPrompt, restoreStash, editInExternalEditor, copyAnswer, setPermission, takeModels, changeModelPrefs } = actions

  /** A left-button press as a 0-based screen position; undefined for any other key or mouse report. */
  function clickOf(key: string): { row: number; col: number } | undefined {
    const match = /^\x1b\[<0;(\d+);(\d+)M$/.exec(key)
    return match ? { col: Number(match[1]) - 1, row: Number(match[2]) - 1 } : undefined
  }

  function wheelOf(key: string): -1 | 1 | undefined {
    const match = MOUSE_SGR.exec(key)
    if (!match) return undefined
    const button = Number(match[1]) & ~(4 | 8 | 16)
    return button === 64 ? -1 : button === 65 ? 1 : undefined
  }

  /** A mouse report's button and 0-based screen position; undefined for any other key. */
  function pointerOf(key: string): { button: number; col: number; row: number } | undefined {
    const match = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(key)
    return match ? { button: Number(match[1]), col: Number(match[2]) - 1, row: Number(match[3]) - 1 } : undefined
  }

  /**
   * Where the left list sits on the chat page: its columns (0 while it does not show), the side, and how far the chat is shifted by it.
   * The same width the layout gives the right bar (a set `sidebarWidth`, the hysteresis), or the mouse offsets drift from what is drawn.
   */
  function sidebarGeometry() {
    const { width } = input.screen.size
    const rightWanted = panelWanted(state) || fileInSlot(state)
    const rightCells = rightWanted ? rightBarCells({ columns: width, setting: state.tuiProfile.sidebarWidth, collapsed: state.rightBarCollapsed, wide: sideChatWide(state) }).cells : 0
    const rightWidth = rightCells ? rightCells + 1 : 0
    // On a page the list is beside it and nothing else is: the right panel is the chat's.
    const sideWidth = state.page === "chat" ? width - chatWidth() - rightWidth : actions.sidebarShown(width) ? actions.sidebarCells(width) + SIDEBAR_GAP : 0
    const onRight = (state.page !== "chat" || !rightWidth) && state.tuiProfile.sidebarSide === "right"
    return { width, rightWidth, sideWidth, onRight, offset: onRight ? 0 : sideWidth }
  }

  /** The pointer is over the left list's columns. */
  const overSidebar = (col: number, geometry: ReturnType<typeof sidebarGeometry>) => geometry.sideWidth > 0 && (geometry.onRight ? col >= geometry.width - geometry.sideWidth : col < geometry.sideWidth)

  /** A read that is only left presses over the left list: they choose a chat and can answer nothing. */
  const listPress = (data: string) => state.page === "chat" && /^(\x1b\[<0;\d+;\d+[Mm])+$/.test(data) && [...data.matchAll(/<0;(\d+);/g)].every((match) => overSidebar(Number(match[1]) - 1, sidebarGeometry()))

  /** A plain prompt: not an edit card (scratch, goal, memory, plan), a question or a menu. Only its text counts as a draft. */
  const plainPrompt = () => state.page === "chat" && !state.palette && !state.promptSearch && !state.editingScratch && !state.editingGoal && !state.editingMemory && !state.planDraft && !actions.pendingPanelRequest()

  /**
   * Any key that empties a prompt holding worthwhile text without sending it (ctrl+c, ctrl+u, a select-all delete, undo of a
   * paste…) saves that text as a draft entry of the project's history, with a one-line toast.
   */
  async function onKey(key: string) {
    if ((key === "\x1bOS" || key === "\x1b[14~") && state.commandOutput && !state.commandOutputReturn) {
      const output = state.commandOutput
      const parent = state.page
      const { preload, createTextPageState } = await import("../lazy-pages")
      await preload("recap")
      if (state.page !== parent) return
      state.commandOutputReturn = { page: parent, ...(state.textPage ? { text: state.textPage } : {}), ...(state.textReturn ? { textReturn: state.textReturn } : {}) }
      const offered = output.action && state.noticeAction?.label === output.action ? output.action : undefined
      // The action of the notice shown here, kept with it: a newer notice that arrives while this one is read never takes its Enter.
      state.shownNoticeAction = offered ? state.noticeAction : undefined
      state.textPage = createTextPageState({ title: output.title, sections: [{ lines: [output.message, ...(output.hint ? [output.hint] : []), ...(offered ? [`enter  ${offered}`] : [])] }] })
      state.page = "text"
      ctx.toasts.dismiss()
      return requestFrame()
    }
    // A chat was just put away: the key that undoes is the notice's until another key is pressed.
    const undoing = MOUSE_SGR.test(key) ? undefined : state.chatPlace?.claim(optionKeys.takingBack(key))
    if (undoing) {
      await undoing
      return requestFrame()
    }
    // The latest actionable notice (`api.toast` with an action) runs on the user's own keypress only: F6 from anywhere, Enter on it while it shows and the prompt is empty.
    const noticeKey = key === "\x1b[17~" || key === "\r" && editor.isEmpty() && !state.sidebarFocus && !!ctx.toasts.current?.action && plainPrompt() && !state.chatPlace?.isOpen() && !state.goTo?.isOpen() && !state.sidebarSearch?.isOpen()
    if (noticeKey && state.noticeAction && !state.palette && state.page !== "text") {
      const run = state.noticeAction.run
      ctx.toasts.dismiss()
      run()
      return requestFrame()
    }
    const before = plainPrompt() ? editor.text : ""
    const submits = state.submits
    await handleKey(key)
    // An edit of a recalled entry makes it the text being typed: ↑/↓ no longer jump through the history from the middle of it.
    if (state.recall.index >= 0 && editor.text !== state.recall.shown) state.recall.index = -1
    // A key that opens another page with the prompt's text (the sessions picker, a model list…) takes the text out of the prompt too.
    if (before && editor.isEmpty() && state.submits === submits) void actions.keepDiscarded({ text: before, toast: true })
  }

  /** The contexts the keyboard is in now, most specific first. */
  function activeContexts(): string[] {
    // What owns the keyboard on its own (an extension modal, the palette, a search, the scratch pad, the arcade) is in no page's context.
    if (state.extModalId || state.palette || state.promptSearch || state.page === "tutorial") return []
    if (state.page === "chat" && (state.editingScratch || actions.compactionLive.focused())) return []
    if (state.page === "changes") return ["changes"]
    if (state.page === "extension" && state.extPageId) return [`page:${state.extPageId}`]
    if (state.page === "file") return ["file"]
    if (state.page !== "chat") return []
    return [...(state.fileViewer?.focused ? ["file"] : vimLive() && vim.mode === "normal" ? ["vim"] : []), "chat"]
  }

  /** What `keybindings.json` → `contexts` says about this key in the contexts now active. */
  function contextHit(key: string) {
    for (const name of activeContexts()) {
      const hit = state.bindings.contexts?.get(name)?.get(key)
      if (hit) return hit
    }
    return undefined
  }

  async function handleKey(typed: string) {
    // Back in the chat the trail is over: a page opened from here later has no parent page.
    if (state.page === "chat") state.pageSeen = undefined
    // Before anything drops the selection or types the key: Option+Q arriving as `œ` is the comment key where that key means something (ui/app/option-keys.ts).
    const rewritten = optionKeys.rewrite(typed, plainPrompt() && !MOUSE_SGR.test(typed) && !(vimLive() && vim.mode !== "insert"))
    // Caps Lock: a page of letter shortcuts reads `Q` as `q` (ui/app/caps-pages.ts).
    let key = foldForPage(state, rewritten)
    // `keybindings.json` → `contexts`: the key of the context the user is in may do something else, nothing, or be another key. Looked up only when the file has any.
    if (state.bindings.contexts && !MOUSE_SGR.test(key)) {
      const hit = contextHit(key)
      if (hit?.kind === "action") return runKeyAction(hit.action)
      if (hit?.kind === "ignore") return
      if (hit) key = hit.seq
    }
    // `keybindings.json` → `mouse`: a bound gesture runs its action before the click does what it does by default.
    if (state.bindings.mouse && MOUSE_SGR.test(key)) {
      const gesture = mouseGesture(key, input.screen.size)
      const bound = gesture && !state.palette && !state.extModalId ? state.bindings.mouse.get(gesture) : undefined
      if (bound) return runKeyAction(bound)
    }
    // The tutorial's practice chat is a whole terminal of its own: every key (ctrl+c and esc included) is its, never this one's.
    if (state.page === "tutorial") return MOUSE_SGR.test(key) ? undefined : pageKey(key)
    // An extension modal owns the keyboard while it is open, ctrl+c included (it closes the modal); mouse reports are dropped.
    if (state.extModalId) return MOUSE_SGR.test(key) ? undefined : actions.extensionModalKey(key)
    // The boxes with an editor of their own (the scratch pad, a commit message, a plan's comments…): the mouse selects in them and ctrl+c copies it.
    if (!state.palette && !state.modelQuick) {
      const wheel = wheelOf(key)
      if (MOUSE_SGR.test(key) ? fields.onMouse(key, wheel && wheel * state.tuiProfile.wheelLines) : fields.onKey(key)) return
    }
    if (await actions.planReviewKey(key)) return requestFrame()
    // The scratch pad has the keys; the mouse still works on the rest of the screen, and a selection kept there is copied from there.
    if (state.page === "chat" && state.editingScratch && !MOUSE_SGR.test(key)) return state.selection && mouseSelection.onKey(key) ? undefined : actions.scratchKey(key)
    // The compaction arcade owns every key but the mouse while it has focus; the prompt sees none of them.
    if (state.page === "chat" && actions.compactionLive.focused() && !MOUSE_SGR.test(key)) return actions.compactionLive.playKey(key)
    // A kept mouse selection: ctrl+c copies it; any other key drops it.
    const globalKey = state.bindings.direct.get(key)
    // ctrl+x then w is the comment key too: ctrl+x keeps a kept selection and the offer after a copy for the chord, and so does the chord itself.
    const armed = leader.armedAt !== undefined && now() - leader.armedAt <= LEADER_TIMEOUT_MS
    const chord = armed ? state.bindings.leader.get(key) ?? state.bindings.leader.get(key.toLowerCase()) : undefined
    // The actions that work on the selection keep it: quoting or commenting on it, and opening the file paths inside it.
    const usesSelection = (action: string) => action === "selection.quote" || action === "selection.comment" || action === "file.open"
    const commentChord = chord !== undefined && "action" in chord && usesSelection(chord.action)
    const leading = key === state.bindings.leaderKey && !armed && (state.selection !== undefined || ctx.comments.offering())
    const quoting = commentChord || leading || globalKey && "action" in globalKey && usesSelection(globalKey.action)
    if (!commentChord && !leading) ctx.comments.noteInput(key)
    if (state.selection && !MOUSE_SGR.test(key) && !quoting && mouseSelection.onKey(key)) return
    // A selection kept in the side chat (`copyOnSelect` off): ctrl+c copies it there instead of reaching the prompt.
    if (!MOUSE_SGR.test(key) && sideChatKeptKey(sideChat(ctx), key, (text, label) => ctx.copyText(text, label))) return requestFrame()
    // The comment modes (composing, the list, the reply mode) take their keys here; a key that is not theirs closes the mode and goes on.
    if (state.page === "chat" && !state.palette && ctx.comments.modal() && !pendingPanelRequest() && ctx.comments.key(key)) return requestFrame()
    if (state.returnPrompt && state.page === "chat" && await actions.returnKey(key)) return requestFrame()
    if (state.psCard && state.page === "chat" && await actions.psKey(key)) return requestFrame()
    // With the keyboard in the list, the keys that undo are its `u`.
    if (state.page === "chat" && state.sidebarFocus && !state.palette && !state.sidebarSearch?.isOpen() && !state.goTo?.isOpen() && !state.chatPlace?.isOpen() && takesBack(state.bindings, key)) {
      await (await actions.chatPlace()).undo()
      return requestFrame()
    }
    if (globalKey && "action" in globalKey && globalKey.action === "terminal.suspend") return runKeyAction(globalKey.action)
    // The find bar owns the keyboard while it is open; the wheel and the paging keys still scroll the transcript.
    if (state.page === "chat" && state.find && await actions.findKey(key)) return
    // The prompt-history search bar takes the keyboard the same way (the wheel and paging keys still scroll).
    if (state.page === "chat" && state.promptSearch && await actions.composer.searchKey(key)) return requestFrame()
    // The left list's search takes every key but the mouse while it is open (ui/app/sidebar-search.ts).
    if (state.page === "chat" && key === "\t" && state.sidebarSearch?.isOpen()) {
      if (!tabSteps()) return
      // The keyboard goes back to where Tab came from: the list or the prompt.
      state.sidebarSearch.close(true)
      return runButton("button:sidebar.all")
    }
    if (state.page === "chat" && state.sidebarSearch?.isOpen() && await state.sidebarSearch.key(key, actions)) return requestFrame()
    noteCmdKeys(key)
    // The "Go to" window does the same (ui/app/go-to.ts); its own key goes one row down.
    if (state.page === "chat" && state.goTo?.isOpen() && globalKey && "action" in globalKey && globalKey.action === "goto.open") return void await state.goTo.key("\x0b")
    if (state.page === "chat" && state.goTo?.isOpen() && await state.goTo.key(key)) return requestFrame()
    // So does the one that asks until when (ui/app/chat-place.ts).
    if (state.page === "chat" && state.chatPlace?.isOpen() && await state.chatPlace.key(key)) return requestFrame()
    if (state.page === "compaction" && state.compactionView?.editing) return pageKey(key)
    const { width, height } = input.screen.size
    // The keymap editor waiting for a key takes ctrl+c too (it is reserved, and says so) instead of quitting.
    if (key === "\x03" && state.page === "keymap" && state.keymapState?.capture) return pageKey(key)
    if (key === "\x03" && await actions.questionKey(key)) return requestFrame()
    // In the `/btw` card it clears the field, then closes the card: the prompt under it is not touched.
    if (key === "\x03" && !state.modelQuick && actions.asideKey(key)) return
    if (key === "\x03") {
      if (state.modelQuick) {
        state.modelQuick = undefined
        return requestFrame()
      }
      // v1: Ctrl+C clears what is typed; it exits only from an empty prompt (or any other page).
      if (state.page === "chat" && !state.palette && state.editingScratch) return endScratchEdit()
      if (state.page === "chat" && !state.palette && state.editingGoal) return endGoalEdit()
      // Text selected in the prompt (shift+arrows, select-all): ctrl+c copies all of it, off screen or not, and keeps the draft.
      const picked = state.page === "chat" && !state.palette ? editor.selectedText : ""
      if (picked) {
        ctx.copyText(picked, `${picked.length} chars`)
        editor.moveTo(editor.cursorOffset)
        return requestFrame()
      }
      if (state.page === "chat" && !state.palette && !editor.isEmpty()) {
        editor.clear()
        state.planDraft = undefined
        state.suggestion = 0
        syncMentions()
        return requestFrame()
      }
      if (state.page === "chat" && !state.palette && state.shellMode) {
        state.shellMode = false
        return requestFrame()
      }
      // An empty prompt with comments pending: ctrl+c keeps them as a draft instead of leaving; a second one leaves as usual.
      if (state.page === "chat" && !state.palette && ctx.comments.ctrlC()) return requestFrame()
      if (state.rightTick) {
        clearInterval(state.rightTick)
        state.rightTick = undefined
      }
      state.ideStopped = true
      if (state.ideTimer) { clearInterval(state.ideTimer); state.ideTimer = undefined }
      if (state.pulse) clearInterval(state.pulse)
      drafts.flush()
      await actions.releaseBackgroundWriter()
      // Extensions stop what they started (a helper process) before the terminal goes.
      await state.ext?.dispose()
      actions.stopConsole()
      return input.exit()
    }
    const scratchClick = clickOf(key)
    if (state.page === "chat" && scratchClick && state.scratchArea && scratchClick.row >= state.scratchArea.top && scratchClick.row < state.scratchArea.top + state.scratchArea.rows && scratchClick.col >= state.scratchArea.left && scratchClick.col < state.scratchArea.left + state.scratchArea.width) {
      // The press that opens the pad already starts a selection in it.
      if (!state.editingScratch && !input.remote?.readOnly) fields.open({ ...state.scratchArea, editor: ctx.scratchEditor }, state.scratchArea.first, scratchClick)
      return editScratch()
    }
    // The keys that move the keyboard or the right slot are keymap keys: where one is bound it acts at once, from any row; unbound (keybindings.json), alt+} and alt+{ do nothing.
    const slotKey = state.bindings.direct.get(key)
    const slotAction = slotKey && "action" in slotKey && (slotKey.action === "panel.focus" || slotKey.action === "file.switch") ? slotKey.action : undefined
    if (slotAction) return runKeyAction(slotAction)
    // So is the "Go to" key, from the prompt, a list or a panel; an approval or a question keeps the keyboard until it is answered.
    if (state.page === "chat" && !state.palette && !state.modelQuick && slotKey && "action" in slotKey && slotKey.action === "goto.open") return runKeyAction("goto.open")
    // And the ones that put the chat away. In the list they are its `x` and `l`, on the row selected.
    const placing = state.page === "chat" && !state.palette && !state.modelQuick && slotKey && "action" in slotKey && (slotKey.action === "session.tuck" || slotKey.action === "session.snooze") ? slotKey.action : undefined
    if (placing && !state.sidebarFocus) return runKeyAction(placing)
    if (placing) key = placing === "session.tuck" ? "x" : "l"
    if (key !== "\x1b}" && key !== "\x1b{" && await actions.fileOpen.key(key)) return
    if (key !== "\x1b}" && await actions.rightKey(key)) return
    if (actions.asideKey(key)) return
    // The quick model switch owns the keyboard while it is open, mouse reports included.
    if (state.modelQuick && state.page === "chat" && !state.palette) return actions.modelQuickKey(key)
    if (state.palette) return paletteInput(key)
    if (state.page === "chat" && await actions.compactionLive.enterKey(key)) return requestFrame()
    if (state.bindings.inline.get(key) === "palette" && state.page === "chat" && !state.transcript.pendingRequests.some((request) => request.kind === "approval")) return openPalette()
    const pointer = state.page === "chat" ? pointerOf(key) : undefined
    // A sideways wheel (66, 67) does nothing on the chat page: the left list opens and closes with /sidebar.
    if (pointer && (pointer.button & ~(4 | 8 | 16)) >= 66 && (pointer.button & ~(4 | 8 | 16)) <= 67) return
    const wheel = wheelOf(key)
    // Over the left list the wheel moves the list's window, never the chat; a search drawn over the list keeps the wheel to itself.
    // Every mouse report says whether the pointer is over the list: the list holds still while it is (ui/app/sidebar-bots.ts).
    if (pointer) state.sidebarBots?.pointer(overSidebar(pointer.col, sidebarGeometry()))
    // The list drawn beside a page takes the wheel at its own columns too; the rest of a page's wheel is the page's.
    const listPointer = pointer ?? (wheel !== undefined ? pointerOf(key) : undefined)
    if (wheel !== undefined && listPointer && overSidebar(listPointer.col, sidebarGeometry())) {
      state.selection = undefined
      // The rows the wheel moves are the user's own doing: the click guard lets the next click through.
      state.sidebarInputAt = now()
      if (!state.sidebarSearch?.isOpen() && scrollSidebarWindow(state.sidebarScroll, wheel * state.tuiProfile.wheelLines)) requestFrame()
      return
    }
    if (wheel !== undefined) {
      const notch = state.tuiProfile.wheelLines
      // Over a prompt taller than its box the wheel scrolls the prompt, never the transcript behind it.
      if (state.page === "chat" && listPointer && mouseSelection.wheelPrompt({ row: listPointer.row, col: listPointer.col - sidebarGeometry().offset }, wheel * notch)) return
      // A transcript selection stays on its text while the wheel moves it, so a drag can reach past one screen.
      if (state.page === "chat") mouseSelection.scrollUnder(-wheel * notch)
      else state.selection = undefined
      // Every page with rows or text scrolls the way its own keys do (ui/app/page-wheel.ts); not while a value is typed.
      const customizing = state.page === "customize" || state.page === "settings" && state.settingsPageState.tui
      const typing = state.page === "customize" || state.page === "settings" ? customizing ? state.customizeState.typing !== undefined || state.customizeState.menu !== undefined : state.settingsPageState.typing !== undefined : false
      const step = wheelStep({ page: state.page, usageTab: state.page === "usage" ? state.usageState.tab : undefined, typing })
      if (step) for (let i = 0; i < (step.repeat === "notch" ? notch : 1); i++) await pageKey(wheel < 0 ? step.up : step.down)
      return requestFrame()
    }
    const menu = state.page === "chat" && editor.lines().length === 1 && !state.shellMode && !pendingPanelRequest() ? actions.slashMenu.model(chatWidth(), Math.max(3, height - 9)) : undefined
    const suggestions = menu?.items ?? []
    const mentionActive = state.page === "chat" && !state.shellMode && suggestions.length === 0 && state.mentionToken !== undefined && state.mentionResults.length > 0
    const complete = async (index: number, textOnly = false) => {
      const command = suggestions[index]?.command
      if (!command) return
      // A command of a feature that is off runs nothing: its row and the notice name the switch that turns it on (docs/commands.md).
      const gated = suggestions[index]?.gated
      if (gated) {
        if (!textOnly) editor.clear()
        say(`/${command.name} ${gated}`, "info")
        return requestFrame()
      }
      state.suggestion = 0
      editor.clear()
      // An argument word: Tab writes it and a space; Enter sends the line as typed, unless another word has to follow.
      if (command.argument?.path) {
        editor.insert(`/${command.name}`)
        return requestFrame()
      }
      if (command.argument) {
        editor.insert(`/${command.name}${textOnly || command.argument.more ? " " : ""}`)
        if (!textOnly && !command.argument.more) return submit()
        return requestFrame()
      }
      if (!textOnly && (command.setting || runsOnSelect(command))) {
        state.submits++
        actions.ranCommand(`/${command.name}`)
      }
      if (!textOnly && command.setting) await runSlash(`/settings ${command.setting}`)
      else if (!textOnly && runsOnSelect(command)) await runSlash(`/${command.name}`)
      else editor.insert(`/${command.name}${takesArguments(command) ? " " : ""}`)
      return requestFrame()
    }
    const closeMentions = () => {
      state.mentionToken = undefined
      state.mentionResults = []
      state.mentionLastQuery = undefined
      return requestFrame()
    }
    const completeMention = (index: number) => {
      const entry = state.mentionResults[index]
      if (!entry || !state.mentionToken) return closeMentions()
      editor.replaceCurrentLine(state.mentionToken.start, editor.cursor.col, state.mentionToken.emoji ? (entry.glyph ? `${entry.glyph} ` : `:${entry.path}: `) : `${state.mentionToken.slash ? "/" : "@"}${entry.path} `)
      return closeMentions()
    }
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(key)
    // A right click pastes the clipboard into the prompt when `rightClickPaste` is on (the daemon reads it; never for a remote client).
    if (state.page === "chat" && state.tuiProfile.rightClickPaste && rightClick(key) && !pendingPanelRequest() && !state.editingScratch && !state.editingGoal && !state.editingMemory) return pasteClipboardImage()
    const { sideWidth, onRight, offset } = sidebarGeometry()
    if (mouse && state.page === "chat" && mouseSelection.onMouse(key, offset)) return
    if (mouse && state.page === "chat") {
      const col = Number(mouse[2]) - 1 - offset
      const row = Number(mouse[3]) - 1
      const area = state.petArea
      const petHover = !!area && row >= area.top && row < area.bottom && col >= area.from && col < area.to
      if (state.petHover !== petHover) {
        state.petHover = petHover
        if (petHover) state.pet?.cheer("waving")
        requestFrame()
      }
      mouseSelection.hover(row, col)
      state.imagePreview?.hover(row, col)
      const homeHover = state.homeArea?.hits.find((hit) => row === state.homeArea!.top + hit.row && col >= hit.from && col < hit.to)?.sessionId
      if (state.homeHover !== homeHover) {
        state.homeHover = homeHover
        // The pointer becomes a hand over a row a click opens, as over a web address (OSC 22).
        input.screen.write?.(homeHover ? "\x1b]22;pointer\x1b\\" : "\x1b]22;default\x1b\\")
        requestFrame()
      }
      const hover = row === 0 && !!state.contextArea && col >= state.contextArea.from && col < state.contextArea.to
      if (state.contextHover !== hover) {
        state.contextHover = hover
        requestFrame()
      }
    }
    const screenClick = clickOf(key)
    if (screenClick && sideWidth > 0 && (onRight ? screenClick.col >= width - sideWidth : screenClick.col < offset)) {
      const sideCol = onRight ? screenClick.col - (width - sideWidth) : screenClick.col
      // A row of buttons has one hit per button, each over its own cells; the gap between two hits no row owns.
      const hit = (onRight ? screenClick.col >= width - sideWidth : screenClick.col < sideWidth - SIDEBAR_GAP) ? state.sidebarHits?.find((hit) => hit.row === screenClick.row && (!hit.span || (sideCol >= hit.span.from && sideCol < hit.span.to))) : undefined
      // A line whose row changed a moment ago without the user's doing: the click was aimed at the row that was there, so it is dropped.
      if (hit && !sidebarClickAllowed(state.sidebarGuard, screenClick.row, now())) return requestFrame()
      state.sidebarInputAt = now()
      if (hit?.sessionId === SETTLED_ROW) state.sidebarSettledOpen = !state.sidebarSettledOpen
      else if (hit?.sessionId === SETTLED_MORE) state.sidebarSettledShown = (state.sidebarSettledShown ?? SETTLED_FIRST) + SETTLED_PAGE
      else if (hit && state.sidebarSearch?.isOpen()) await state.sidebarSearch.activate(hit.sessionId, actions)
      // The `+` that ends a project's or a bot's row starts a chat there; the rest of the row does what Enter does (a header folds).
      else if (hit && isButtonId(hit.sessionId)) await runButton(hit.sessionId)
      else if (hit?.work && state.sidebarBots?.live() && sideCol >= hit.work.from && sideCol < hit.work.to) await openGoTo()
      else if (hit?.plus && state.sidebarBots?.live() && sideCol >= hit.plus.from && sideCol < hit.plus.to) await state.sidebarBots.newChat(hit.sessionId, rowActions)
      else if (hit?.fold && state.sidebarBots?.live() && sideCol >= hit.fold.from && sideCol < hit.fold.to) state.sidebarBots.toggleFold(hit.sessionId)
      else if (hit && state.sidebarBots?.live()) await state.sidebarBots.activate(hit.sessionId, rowActions)
      else if (hit) await openRow(hit.sessionId as typeof state.sessionId)
      return requestFrame()
    }
    const click = screenClick ? { ...screenClick, col: screenClick.col - offset } : undefined
    if (click && state.page === "whatsnew" && state.whatsNew) {
      const hit = state.whatsNew.hits?.find((hit) => hit.row === click.row && click.col >= hit.from && click.col < hit.to)
      if (hit) {
        state.whatsNew.clicked = hit.target
        return pageKey("\r")
      }
    }
    if (click && state.page === "chat" && actions.compactionLive.click(click)) return requestFrame()
    // A click on a row of the Agents strip opens that sub-agent: its session, or its thread when it lives inside this one.
    const agentHit = click && state.page === "chat" && state.agentsArea ? state.agentsArea.ids[click.row - state.agentsArea.top] : undefined
    if (agentHit) {
      await actions.openAgent(agentHit)
      return requestFrame()
    }
    const home = click && state.page === "chat" ? state.homeArea?.hits.find((hit) => click.row === state.homeArea!.top + hit.row && click.col >= hit.from && click.col < hit.to) : undefined
    if (home) {
      state.homeSelected = undefined
      state.homeHover = undefined
      if (home.sessionId.startsWith(HOME_BOT_PREFIX)) await state.homeBots?.open(home.sessionId, actions)
      else await actions.switchSession(home.sessionId as typeof state.sessionId)
      return requestFrame()
    }
    if (click && state.page === "chat" && click.row === 0 && state.contextArea && click.col >= state.contextArea.from && click.col < state.contextArea.to) return requestFrame()
    if (state.page === "chat" && leader.armedAt === undefined && !state.sidebarFocus && state.tuiProfile.homeRightPanel === "agentManager" && state.transcript.blocks().length === 0 && !state.paging?.more && !state.paging?.loading && !pendingPanelRequest() && editor.isEmpty()) {
      // The sessions the Agent View lists, then the bots drawn under it (experimental bots), in the order they are on screen.
      const botStops = (state.homeArea?.hits ?? []).filter((hit) => hit.sessionId.startsWith(HOME_BOT_PREFIX)).toSorted((a, b) => a.row - b.row || a.from - b.from).map((hit) => ({ id: hit.sessionId }))
      const sessions = [...homeVisibleSessions(actions.homeSessions()).filter((session) => session.id).map((session) => ({ id: session.id! })), ...botStops]
      const selected = sessions.findIndex((session) => session.id === state.homeSelected)
      // Down enters the list; up stays the prompt's history until a row is selected.
      if (sessions.length && (key === "\x1b[B" || (key === "\x1b[A" && selected >= 0))) {
        const next = selected < 0 ? 0 : (selected + (key === "\x1b[B" ? 1 : -1) + sessions.length) % sessions.length
        state.homeSelected = sessions[next]!.id
        return requestFrame()
      }
      if (key === "\x1b" && state.homeSelected) {
        state.homeSelected = undefined
        return requestFrame()
      }
      if (key === "\r" && selected >= 0) {
        state.homeSelected = undefined
        const chosen = sessions[selected]!.id
        if (chosen.startsWith(HOME_BOT_PREFIX)) await state.homeBots?.open(chosen, actions)
        else await actions.switchSession(chosen as typeof state.sessionId)
        return requestFrame()
      }
    }
    if (state.page === "chat" && sideWidth > 0 && !pendingPanelRequest() && !state.editingScratch && !state.editingGoal && !suggestions.length && !mentionActive) {
      const sessions = projectSessions(autoSettled(state.sessions, state.sessionId), input.directory ?? "", state.sessionId)
      const multi =state.sidebarBots?.live() ? state.sidebarBots : undefined
      // Terminals in application-cursor mode send ESC O A..D for the arrows; the list takes both forms.
      const arrow = multi ? APPLICATION_ARROWS[key] ?? key : key
      // The key that enters the list. In the multi-project list a session with sub-agents working keeps the plain arrows for them
      // (session.child.next/previous, and the list shows the hint), and Alt+arrow enters the list instead.
      // A sub-agent's thread open in the chat holds them too, in either list: the arrows change sibling there.
      const entering = state.agentView !== undefined || multi?.holdsArrows() ? (onRight ? key === "\x1b[1;3C" || key === "\x1bf" : key === "\x1b[1;3D" || key === "\x1bb") : arrow === (onRight ? "\x1b[C" : "\x1b[D")
      if (!state.sidebarFocus && entering && editor.isEmpty()) {
        state.sidebarFocus = true
        state.sidebarSelected = state.sessionId
        return requestFrame()
      }
      if (state.sidebarFocus && !mouse) {
        // The rows the list draws, the folded Settled row among them; Enter (or the arrow away from the prompt) on it folds or unfolds.
        const stops = multi ? multi.stops() : sidebarStops(sessions, state.sidebarSettledOpen === true, state.sidebarSettledShown ?? SETTLED_FIRST)
        const index = Math.max(0, stops.indexOf(state.sidebarSelected ?? state.sessionId))
        const onSettled = !multi && stops[index] === SETTLED_ROW
        state.sidebarInputAt = now()
        // Up from the first row wraps to the last and down from the last to the first.
        if (key === "/") await openSidebarSearch()
        else if (opensGoTo(key)) await openGoTo()
        else if (multi && key === "w") return runKeyAction("sidebar.active")
        else if (multi && key === "\r" && stops[index] && isButtonId(stops[index]!)) await runButton(stops[index]!)
        // `n` starts a chat where the row says (its project at once, its bot after a folder is picked); `N` always asks for the folder; `r` takes the list as it is now.
        else if (multi && key === "n" && stops[index]) await multi.newChat(stops[index]!, rowActions)
        else if (multi && key === "N") await multi.newChatAnywhere(rowActions)
        else if (multi && key === "r") multi.refresh()
        else if (arrow === "\x1b[A" || arrow === "\x1b[B") state.sidebarSelected = stops[(index + (arrow === "\x1b[B" ? 1 : -1) + stops.length) % stops.length]
        // Tab goes through the All, Recent and Search tabs, where the list draws them.
        else if (key === "\t" && stops.includes("button:sidebar.all")) {
          await nextListTab()
        }
        else if (multi && (key === "\t" || key === "]" || key === "[" || key === "\x1b[Z")) {
          // `]` and `[` (Tab too in a list without tabs, and Shift+Tab) land on the first row of the next and the previous section, wrapping; going back inside a section stops at its own first row first.
          const starts = multi.sectionStarts().map((id) => stops.indexOf(id)).filter((at) => at >= 0)
          const next = key === "\t" || key === "]" ? starts.find((at) => at > index) ?? starts[0] : starts.findLast((at) => at < index) ?? starts.at(-1)
          if (next !== undefined) state.sidebarSelected = stops[next]
        } else if (multi && key === "b") {
          const bot = multi.firstBot()
          if (bot) state.sidebarSelected = bot
        } else if (multi && key === "o" && stops[index] && multi.isBot(stops[index]!)) await multi.openPage(stops[index]!, actions)
        // `x` tucks a chat away (on a project it hides it), `l` leaves it for later, `u` takes the last of those back.
        else if ((key === "x" || key === "l") && rowChat(stops[index])) {
          const place = await actions.chatPlace()
          // Read after the wait: the key before this one has moved the selection on by now.
          const row = state.sidebarSelected ?? stops[index]
          if (!rowChat(row)) return
          if (key === "x") await place.toggle(row as typeof state.sessionId, { stops })
          else place.ask(row as typeof state.sessionId, { stops })
        } else if (key === "u") await (await actions.chatPlace()).undo()
        else if (multi && key === "x" && stops[index]) multi.hideProject(stops[index]!, actions)
        // Space folds or opens any header; the arrow toward the list's edge folds an open one and the other opens a folded one (otherwise it returns to the prompt, as before).
        else if (multi && key === " " && stops[index]) multi.toggleFold(stops[index]!)
        else if (multi && stops[index] && !multi.isBot(stops[index]!) && ((arrow === (onRight ? "\x1b[C" : "\x1b[D") && multi.foldState(stops[index]!) === "open") || (arrow === (onRight ? "\x1b[D" : "\x1b[C") && multi.foldState(stops[index]!) === "folded"))) multi.toggleFold(stops[index]!)
        else if (!multi && stops[index] === SETTLED_MORE && key === "\r") {
          state.sidebarSettledShown = (state.sidebarSettledShown ?? SETTLED_FIRST) + SETTLED_PAGE
          // The last page takes the more row away: the selection moves to the first session it revealed, which now stands where the row stood.
          const next = sidebarStops(sessions, state.sidebarSettledOpen === true, state.sidebarSettledShown)
          if (!next.includes(SETTLED_MORE)) state.sidebarSelected = next[index]
        } else if (onSettled && (key === "\r" || key === " " || (onRight ? arrow === "\x1b[C" : arrow === "\x1b[D"))) state.sidebarSettledOpen = !state.sidebarSettledOpen
        else if (key === "\r" && stops[index] && multi) await multi.activate(stops[index]!, rowActions)
        else if (key === "\r" && stops[index]) {
          state.sidebarFocus = false
          await openRow(stops[index]! as typeof state.sessionId)
        } else if (key === "\x1b" || (onRight ? arrow === "\x1b[D" : arrow === "\x1b[C")) state.sidebarFocus = false
        return requestFrame()
      }
    } else state.sidebarFocus = false
    if (click && state.popupArea && suggestions.length && click.row >= state.popupArea.top && click.row < state.popupArea.top + state.popupArea.count) {
      const index = actions.slashMenu.hit(click.row - state.popupArea.top, chatWidth(), Math.max(3, height - 9))
      if (index !== undefined && suggestions[index]?.command) return complete(index)
    }
    if (click && state.mentionPopupArea && mentionActive && click.row >= state.mentionPopupArea.top && click.row < state.mentionPopupArea.top + state.mentionPopupArea.count) {
      const index = state.mentionPopupArea.first + (click.row - state.mentionPopupArea.top)
      if (index < state.mentionResults.length) return completeMention(index)
    }
    if (click && state.page === "chat") {
      if (state.pinnedCard?.row === click.row && click.col >= 0) return details.click(state.pinnedCard.itemId, FOLD_CARD)
      const hit = state.requestArea?.hits.find((candidate) => click.row === state.requestArea!.top + candidate.row && (candidate.from === undefined || click.col >= candidate.from && click.col < candidate.to!))
      if (state.requestArea && hit) return state.requestArea.kind === "approval" ? pickApproval(hit.index) : pickQuestion(hit.index)
      const chip = state.sendChipArea
      if (chip && click.row === chip.row && click.col >= chip.from && click.col < chip.to) return promoteQueued()
      const goalHit = state.goalArea?.hits.findLast((hit) => click.row === state.goalArea!.top + hit.row && click.col >= hit.from && click.col < hit.to)
      if (goalHit && goalHit.action !== "toggle") return actions.goalAction(goalHit.action)
      if (goalHit) {
        state.goalPrompt = state.goalArea!.open ? undefined : { kind: "summary" }
        return requestFrame()
      }
      const goalButton = state.goalPrompt && state.goalButtons?.row === click.row ? state.goalButtons.regions.find((region) => click.col >= region.from && click.col < region.to) : undefined
      if (goalButton) return actions.goalAction(goalButton.action)
      if (await actions.limitClick(click.row, click.col)) return
      if (state.noticeArea && click.row === state.noticeArea.row && state.noticeAction) {
        const run = state.noticeAction.run
        ctx.toasts.dismiss()
        return run()
      }
    }
    // The Changes page is the one page with clickable parts (a file opens in the viewer); every other page ignores the mouse.
    const pageClick = state.page === "changes" ? click : undefined
    // Inside the Git page the first row is the tabs row; the rows below it are the Changes page, one row lower than it draws itself.
    if (state.page === "changes" || state.page === "git-commit" || state.page === "git-pr" || state.page === "git-init" || state.page === "worktrees" || state.page === "warp") {
      if (click && await actions.gitClick(click)) return
    }
    if (pageClick && actions.changesClick(pageClick)) return
    // The Sessions page's scope toggle (row 1): a click on the other option is the same as its ^L key.
    if (click && state.page === "sessions" && click.row === 1 && !state.sessionList.folders && !state.sessionList.edit) {
      const picked = scopeToggleHit({ state: state.sessionList, col: click.col, ...(process.env.HOME ? { home: process.env.HOME } : {}) })
      if (picked && picked !== (state.sessionList.scope === "project" ? "project" : "all")) return pageKey("\x0c")
    }
    if (MOUSE_SGR.test(key)) return
    if (state.page === "queue") return actions.queueKey(key)
    if (state.page !== "chat") {
      // Stash and drafts have their own handlers; every other page goes through pageKey.
      const send = state.page === "stash" ? actions.stashKey : state.page === "drafts" ? actions.draftsKey : pageKey
      // Shift with an arrow: five rows at a time on any page whose arrows move a list or text (page-wheel.ts).
      const typing = state.page === "settings" ? state.settingsPageState.tui ? state.customizeState.typing !== undefined || state.customizeState.menu !== undefined : state.settingsPageState.typing !== undefined : false
      const fast = fastStep({ page: state.page, key, usageTab: state.page === "usage" ? state.usageState.tab : undefined, typing })
      if (fast) { for (let i = 0; i < fast.times; i++) await send(fast.key); return }
      return send(key)
    }
    if (await actions.questionKey(key)) return requestFrame()
    // After alt+j / alt+shift+j the next character is where the cursor goes; anything else cancels the jump and acts as usual.
    if (editor.jumpPending) {
      const jumped = /^[^\x00-\x1f\x7f\x1b]$/u.test(key) && editor.jumpTo(key)
      if (editor.jumpPending) editor.cancelJump()
      if (jumped || /^[^\x00-\x1f\x7f\x1b]$/u.test(key)) return requestFrame()
    }
    // The shortcut overlay closes on any key, which then acts as usual; `?` on an empty prompt opens it (`??` types a question mark).
    const overlayWasOpen = state.shortcuts
    if (overlayWasOpen) {
      state.shortcuts = false
      if (key === "\x1b") return requestFrame()
    }
    if (key === "?" && !overlayWasOpen && state.tuiProfile.shortcutOverlay && editor.isEmpty() && liveAttachments(state.attachments, editor.text).length === 0 && !state.shellMode && !pendingPanelRequest() && !state.editingScratch && !state.editingGoal && !state.editingMemory && !state.planDraft && !(vimLive() && vim.mode !== "insert")) {
      state.shortcuts = true
      return requestFrame()
    }
    // A bracketed paste already inserts clipboard text on its own (onPaste/onInput); Ctrl+V (\x16) is
    // the terminal's separate forwarded keypress, used here only to pull an image off the clipboard.
    // Vim mode: Esc leaves insert and visual mode (a mention popup closes first), ctrl+r redoes in normal mode instead of restoring a draft.
    if (vimLive() && (key === "\x1b" ? (vim.mode !== "normal" || vim.pending !== "") && !mentionActive : key === "\x12" && vim.mode !== "insert")) {
      vim.key(key)
      return requestFrame()
    }
    if (state.bindings.inline.get(key) === "image.paste") return pasteClipboardImage()
    if (state.bindings.inline.get(key) === "drafts.restore" && !pendingPanelRequest() && !state.editingScratch && !state.editingGoal) return void await actions.restoreUnsent()
    // v1's keymap: ctrl+x chords, ctrl+t, F2/F3. Not while a popup or a request owns the keys.
    // The tray editor owns all editing keys while its scratchpad has focus.
    if (!suggestions.length && !mentionActive && !pendingPanelRequest() && !state.editingScratch && !state.editingGoal) {
      const resolved = resolveKey(leader, key, now(), state.bindings)
      if (resolved.kind === "armed") {
        if (state.leaderTimer) clearTimeout(state.leaderTimer)
        state.leaderTimer = setTimeout(() => {
          state.leaderTimer = undefined
          leader.armedAt = undefined
          requestFrame()
        }, LEADER_TIMEOUT_MS)
        state.leaderTimer.unref?.()
        return requestFrame()
      }
      if (resolved.kind !== "pass" && state.leaderTimer) (clearTimeout(state.leaderTimer), (state.leaderTimer = undefined))
      if (resolved.kind === "cancelled") return requestFrame()
      if (resolved.kind === "action") return runKeyAction(resolved.action, key)
      if (resolved.kind === "run") {
        state.ext?.runKey(resolved, tuiActions)
        return requestFrame()
      }
    }
    if (state.voice && key === "\x1b") { actions.cancelVoice(); return }
    if (plainPrompt() && actions.voiceKey(key)) return requestFrame()
    // The undo/redo card owns esc (and `y` on an empty prompt when it asks to overwrite changed files); typing goes on underneath.
    if (state.rewindCard && key === "\x1b") {
      state.rewindCard = undefined
      return requestFrame()
    }
    if (state.rewindCard?.state === "conflict" && key === "y" && editor.isEmpty()) {
      const { kind, atItemId, prompt, images } = state.rewindCard
      state.rewindCard = undefined
      await rewind(kind, true, atItemId, prompt, images)
      return requestFrame()
    }
    // The /goal card owns esc, and `y` on an empty prompt when it asks something; typing goes on underneath.
    if (state.goalPrompt && key === "\x1b") {
      state.goalPrompt = undefined
      return requestFrame()
    }
    if (state.goalPrompt && await actions.goalCardKey(key)) return
    if (state.goalPrompt && state.goalPrompt.kind !== "summary" && key === "y" && editor.isEmpty()) {
      await confirmGoalPrompt()
      return requestFrame()
    }
    // The /fetch card owns Esc; side-chat input is handled before the main prompt.
    if (state.fetchFacts && key === "\x1b") {
      state.fetchFacts = undefined
      return requestFrame()
    }
    // The prompt's own keys (PgUp, ctrl+o, shift+tab…) by what they do now, after keybindings.json.
    const inline = state.bindings.inline.get(key)
    // v1: `!` as the first character of an empty prompt switches to shell mode and is consumed. Not while a request waits (typing then answers it).
    if (key.startsWith("!") && !state.shellMode && !state.editingMemory && editor.isEmpty() && !pendingPanelRequest() && !(vimLive() && vim.mode !== "insert")) {
      state.shellMode = true
      state.shellPlaceholder = shellPlaceholderFor(random())
      editor.insert(key.slice(1))
      return requestFrame()
    }
    if ((key === "\x7f" || key === "\b") && state.shellMode && editor.isEmpty()) {
      state.shellMode = false
      return requestFrame()
    }
    // A fully typed command name is simply submitted (so `/attach` with no path reports its usage); anything shorter completes the highlighted one.
    if (menu && actions.slashMenu.key(key)) return requestFrame()
    const selected = Math.min(state.suggestion, suggestions.length - 1)
    // Enter on the exact name of a switched-off command answers with its hint even while a looser match is highlighted first.
    const typedName = key === "\r" && state.suggestion === 0 ? parseSlash(editor.text)?.command.name : undefined
    const gatedAt = suggestions.findIndex((_, index) => {
      const { gated, command } = suggestions[index]!
      return !!gated && !!command && !answersForItself(command.name) && ((index === selected && (key === "\t" || key === "\r")) || command.name === typedName)
    })
    if (gatedAt >= 0) return complete(gatedAt, key === "\t")
    const chosen = suggestions[selected]?.command
    // Enter on a half-typed argument word (`/pr rev`) takes the highlighted one, like a half-typed command; a word that only contains what was typed
    // (`/sandbox on`, read-only) is never taken for it, and on a blank word Enter runs the command as typed.
    const typedArgument = editor.text.trim().toLowerCase()
    const halfArgument = chosen?.argument && !chosen.argument.path && !chosen.argument.prose && /\S$/.test(editor.text) && typedArgument !== `/${chosen.name}` && `/${chosen.name}`.startsWith(typedArgument)
    if (chosen && (key === "\t" || key === "\r" && ((!parseSlash(editor.text) && editor.text !== `/${chosen.name}`) || halfArgument || state.suggestion > 0 || chosen.argument && actions.slashMenu.picked()))) return complete(Math.min(state.suggestion, suggestions.length - 1), key === "\t")
    if (mentionActive && (key === "\t" || key === "\r")) return completeMention(Math.min(state.mentionSuggestion, state.mentionResults.length - 1))
    if (mentionActive && key === "\x1b") return closeMentions()
    if (mentionActive && (key === "\x1b[A" || key === "\x1b[B")) {
      state.mentionSuggestion = (state.mentionSuggestion + (key === "\x1b[B" ? 1 : state.mentionResults.length - 1)) % state.mentionResults.length
      return requestFrame()
    }
    // Home and End scroll the transcript to its top and bottom while nothing is typed (otherwise they move within the line).
    if (editor.isEmpty() && (inline === "scroll.top" || inline === "scroll.bottom")) {
      scrollTranscript(inline === "scroll.top" ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER)
      return requestFrame()
    }
    const pendingApproval = state.mode !== "minimal" && editor.isEmpty() && state.transcript.pendingRequests[0]?.kind === "approval" ? state.transcript.pendingRequests[0] : undefined
    if (pendingApproval && (key === "\x1b[A" || key === "\x1bOA" || key === "\x1b[B" || key === "\x1bOB")) {
      const count = approvalChoicesOf(pendingPanelRequest()).length
      state.approvalChoice = (state.approvalChoice + (key.endsWith("B") ? 1 : count - 1)) % count
      return requestFrame()
    }
    // ↑ and ↓ move the cursor one visual row; the prompt's history takes over only at the first and the last one.
    if ((key === "\x1b[A" || key === "\x1bOA") && !editor.canMoveRows(-1)) {
      // While something is queued, ↑ on an empty prompt edits it, as alt+↑ does; the prompt history follows once the queue is empty.
      if (editor.isEmpty() && state.recall.index === -1 && !pendingPanelRequest() && actions.composer.canEditQueued()) {
        await actions.composer.editQueued()
        return requestFrame()
      }
      if (editor.isEmpty() && !pendingPanelRequest() && inline === "session.parent" && await actions.navigateSession("session.parent")) return requestFrame()
      await recallOlder()
      return requestFrame()
    }
    if (editor.isEmpty() && !pendingPanelRequest() && (inline === "session.child.next" || inline === "session.child.previous") && await actions.navigateSession(inline)) return requestFrame()
    if ((key === "\x1b[B" || key === "\x1bOB") && state.recall.index >= 0 && !editor.canMoveRows(1)) {
      recallNewer()
      return requestFrame()
    }
    if (key === "\x1b" && state.shellMode) {
      state.shellMode = false
      return requestFrame()
    }
    if (key === "\x1b" && editor.isEmpty() && !pendingPanelRequest() && await actions.limitEscape()) return requestFrame()
    if (key === "\x1b" && !pendingPanelRequest() && actions.cancelWait()) return
    if (key === "\x1b") return onEscape()
    if (inline === "permission.next") return cyclePermission()
    // With the list's tabs on screen, Tab is theirs from the empty prompt too, which keeps the keyboard; `/view` changes the view.
    if (key === "\t" && inline === "view.next" && editor.isEmpty() && !pendingPanelRequest() && sidebarGeometry().sideWidth > 0 && state.sidebarBots?.live() && state.sidebarBots.stops().includes("button:sidebar.all")) return nextListTab()
    if (inline === "view.next" && editor.isEmpty() && !pendingPanelRequest()) return void await runSlash("/view")
    if (inline === "queue.send" && editor.isEmpty() && state.transcript.visibleCount === 0 && !state.transcript.queue.length) return void await runSlash("/sessions")
    if (inline === "queue.send" && (userQueue(state.transcript.queue)[0] || state.transcript.usageLimit)) return promoteQueued()
    // Backspace on an empty prompt takes the last chip off the row (an attachment with a token in the text is removed with its token instead).
    const lastChip = (key === "\x7f" || key === "\b") && editor.isEmpty() ? chipRowAttachments(liveAttachments(state.attachments, editor.text), state.tuiProfile.attachmentChips).at(-1) : undefined
    if (lastChip) {
      state.attachments = state.attachments.filter((item) => item !== lastChip)
      return requestFrame()
    }
    if (inline === "queue.drop" && editor.isEmpty() && state.transcript.queue.length > 0) return dropLastQueued()
    if (opensGoTo(key)) return openGoTo()
    if (inline === "queue.flip") return sendFlipped()
    if (inline === "tools.expand") state.transcript.toggleTools()
    else if ((inline === "scroll.up" || inline === "scroll.down") && scrollApproval(inline === "scroll.up" ? -1 : 1)) {
      // a long approval preview owns PgUp/PgDn while it is pending
    } else if (inline === "scroll.up") scrollTranscript(height - 6)
    else if (inline === "scroll.down") scrollTranscript(-(height - 6))
    else if (key === "?" && editor.isEmpty() && !state.planDraft && toggleApprovalExplain()) {
      // the explanation of the pending approval is shown or hidden
    }
    else if (editor.isEmpty() && !state.planDraft && state.transcript.pendingRequests[0]?.kind === "approval" && approvalChoicesOf(pendingPanelRequest()).some((option) => option.key === key))
    {
      const picked = approvalChoicesOf(pendingPanelRequest()).find((option) => option.key === key)!
      await resolveRequest(picked.choice, picked.label)
    }
    else if (/^[1-9]$/.test(key) && editor.isEmpty() && !state.planDraft && state.mode !== "minimal" && state.transcript.pendingRequests[0]?.kind === "approval") {
      const option = approvalChoicesOf(pendingPanelRequest())[Number(key) - 1]
      if (option) await resolveRequest(option.choice, option.label)
    } else if (key === "\r" && editor.isEmpty() && !state.planDraft && state.mode !== "minimal" && state.transcript.pendingRequests[0]?.kind === "approval") {
      const option = approvalChoicesOf(pendingPanelRequest())[state.approvalChoice]
      if (option) await resolveRequest(option.choice, option.label)
    }
    else if (vimLive() && vim.mode === "normal" && editor.isEmpty() && !pendingPanelRequest() && (key === "G" && vim.pending === "" || key === "g" && vim.pending === "g")) {
      // Normal mode on an empty prompt: `gg` and `G` have no line to move to, so they take the transcript to its start and its latest, as Home and End do.
      vim.key(key)
      scrollTranscript(key === "g" ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER)
    }
    else if (vimLive() && vim.key(key) === "handled") {
      // Consumed by normal or visual mode (or recorded in insert mode, which passes the key on).
      syncMentions()
    }
    // `/multiline`: Enter adds a line and the newline keys (shift/alt/ctrl+Enter) send. Slash commands and shell lines still send on Enter.
    else if (inline === "edit.newline" && multilineOn() && !state.bindings.disabled.has(key)) return (vim.reset(), submit())
    else if (key === "\r" && multilineOn() && !state.bindings.disabled.has(key)) { if (!editor.isEmpty()) editor.action("newline") }
    else if (inline?.startsWith("edit.")) editor.action(inline.slice(5) as EditAction)
    else if (!state.bindings.disabled.has(key) && editor.key(key) === "submit") return (vim.reset(), submit())
    else {
      state.suggestion = 0
      if (editor.text.startsWith("/")) void loadCustomCommands(editor.text === "/")
      // A closing `:` may complete `:name:`; the emoji data loads here, the first time one is typed.
      if (key === ":") await convertShortcode()
      syncMentions()
    }
    requestFrame()
  }

  /** Whether this Tab changes the list's tab: every tap does, a key held down only every `TAB_HOLD_MS`, so each view can be read. */
  function tabSteps(): boolean {
    const at = now()
    const held = at - tabAt < TAB_REPEAT_MS
    tabAt = at
    if (held && at - tabStepAt < TAB_HOLD_MS) return false
    tabStepAt = at
    return true
  }

  /** All, Recent, Search and around; the search itself answers the Tab that leaves it. */
  async function nextListTab() {
    if (tabSteps()) await runButton(state.sidebarRecent ? "button:sidebar.search" : "button:sidebar.recent")
  }

  /** `/` in the focused list or `sidebar.search` from the chat: the list's search, loaded by its first use. */
  async function openSidebarSearch() {
    if (state.page !== "chat" || !actions.sidebarShown(input.screen.size.width)) return say("the session list is not shown here · /sidebar or a wider terminal shows it", "info")
    state.sidebarSearch ??= (await import("./sidebar-search")).createSidebarSearch(ctx)
    state.sidebarSearch.show()
  }

  /**
   * A press on a button of the list's top row that runs an action: the keymap action it names, or the one an extension's `ext:<id>`
   * button answers with (`api.sidebarButton`). The prompt keeps the keyboard and its draft.
   */
  async function runButton(id: string) {
    const token = buttonToken(id)
    if (token === "sidebar.all" || token === "sidebar.recent") {
      const recent = token === "sidebar.recent"
      state.sidebarRecent = recent
      if (state.sidebarBots) state.sidebarBots.saveTab(recent)
      else if (input.dataDir) {
        const { writeSidebarTab } = await import("./sidebar-tab")
        if (state.sidebarRecent === recent) writeSidebarTab(input.dataDir, recent)
      }
      state.sidebarScroll = undefined
      if (state.sidebarFocus) state.sidebarSelected = id
      return requestFrame()
    }
    if (token === "active") return runKeyAction("sidebar.active")
    const extension = sidebarButtonExtension(token)
    const action = extension !== undefined ? state.ext?.button(extension)?.action : token
    if (!action) return say(`the ${token} button has nothing to run now`, "info")
    if (!/^(command|page|modal|action):/.test(action) && !(KEY_ACTIONS as readonly string[]).includes(action)) return say(`unknown button action: ${action}`, "warning")
    await runKeyAction(action as BindingAction)
  }

  /** A keymap action, through the same handlers as the slash commands; a draft in the prompt survives it. */
  async function runKeyAction(action: BindingAction, key?: string) {
    if (action === "sidebar.search") { await openSidebarSearch(); return requestFrame() }
    // Not through the slash commands: those put the draft back in the prompt, and here the prompt may be the next chat's by then.
    if (action === "session.tuck" || action === "session.snooze") {
      const place = await actions.chatPlace()
      return action === "session.tuck" ? place.tuck(state.sessionId) : place.ask(state.sessionId)
    }
    if (action === "session.tuck-undo") return (await actions.chatPlace()).undo()
    if (action === "sidebar.active") {
      state.sidebarRecent = false
      actions.changeProfile({ sidebarActiveOnly: !state.tuiProfile.sidebarActiveOnly })
      // The row the keyboard was on may have left the list; the open chat never does.
      if (state.sidebarFocus && state.sidebarSelected && state.sidebarBots?.live()) {
        // The rows held still for the reader are of the list before this key.
        state.sidebarBots.follow([])
        if (!state.sidebarBots.stops().includes(state.sidebarSelected)) state.sidebarSelected = state.sessionId
      }
      return requestFrame()
    }
    if (action === "selection.quote") { mouseSelection.quote(); return requestFrame() }
    // The comment key: with comments off (or `commentKey` set to quote) it keeps its old job of quoting the selection into the prompt.
    // ctrl+g never had that job: it always comments.
    if (action === "selection.comment") {
      if (!ctx.comments.commentKey({ always: key === COMMENT_KEY })) mouseSelection.quote()
      return requestFrame()
    }
    if (action === "comment.list" || action === "comment.reply" || action === "comment.clear") {
      ctx.comments.run(action)
      return requestFrame()
    }
    if (action === "session.child.first" || action === "session.child.next" || action === "session.child.previous" || action === "session.parent") {
      await actions.navigateSession(action)
      return requestFrame()
    }
    const slash: Partial<Record<BindingAction, string>> = {
      new: "/new", sessions: "/sessions", model: "/model", theme: "/theme", compact: "/compact", quit: "/quit", agents: "/agents", usage: "/usage", changes: "/changes", help: "/help",
      "message.undo": "/undo", "message.redo": "/redo", "session.timeline": "/timeline", "session.history": "/history", "variant.list": "/variants", "extensions.open": "/extensions", "session.export": "/export", "sidebar.toggle": "/sidebar", "panel.toggle": "/panel", "diagram.open": "/diagram", "messages.open": "/messages", "voice.toggle": "/voice",
    }
    const command = action.startsWith("command:") ? `/${action.slice("command:".length)}` : slash[action]
    if (command) {
      const draft = editor.text
      if (!(await runExtensionCommand(command))) {
        if (command === "/undo" || command === "/redo") {
          state.notice = ""
          await rewind(command === "/undo" ? "undo" : "redo")
        } else await runSlash(command)
      }
      if (draft && (state.page === "chat" || state.page === "theme") && command !== "/undo" && command !== "/redo") editor.insert(draft)
    } else if (action.startsWith("edit.") && EDIT_ACTIONS.includes(action.slice(5) as EditAction)) editor.action(action.slice(5) as EditAction)
    else if (action.startsWith("page:")) openExtensionPage(action.slice("page:".length))
    else if (action.startsWith("modal:")) actions.openExtensionModal(action.slice("modal:".length))
    else if (action.startsWith("action:")) actions.runExtensionAction(action.slice("action:".length))
    else if (action === "dock") {
      state.dockOpen = !state.dockOpen
      // The Jobs panel shows the session's background shell tasks: ask for them when the dock opens.
      if (state.dockOpen) void loadAgentShells()
    } else if (action === "scratch.edit") await editScratch()
    else if (action === "model.next" || action === "model.previous" || action === "model.favorite.next" || action === "model.favorite.previous") await cycleModel("model", action.endsWith("previous") ? -1 : 1, action.includes("favorite"))
    else if (action === "agent.picker") await runSlash("/agent")
    else if (action === "agent.next" || action === "agent.previous") {
      const sessionId = state.sessionId
      const reply = await input.send({ type: "agents.list", sessionId })
      if (!reply.ok) return fail(reply.error.message)
      const report = reply.result as AgentsReport
      const agents = report.agents.filter((agent) => agent.trusted && !agent.disable && !agent.hidden && agent.mode !== "subagent")
      const at = agents.findIndex((agent) => agent.name === report.current)
      const next = agents[(at + (action === "agent.next" ? 1 : -1) + agents.length) % agents.length]
      if (next && sessionId === state.sessionId) await runSlash(`/agent ${next.name}`)
    }
    else if (action === "stash.list") await runSlash("/stash list")
    else if (action === "terminal.suspend") {
      if (process.platform === "win32" || !input.terminal?.suspendProcess) say("terminal suspend unavailable", "warning")
      else if (now() - suspendArmedAt > SUSPEND_AGAIN_MS) {
        // One press is too easy to hit by mistake (it is also the undo of a chat put away): the first only says what the second does.
        suspendArmedAt = now()
        say("press it again to suspend MendCode · fg in the shell brings it back", "info")
      }
      else {
        suspendArmedAt = -Infinity
        if (await input.terminal.suspendProcess() === false) say("not suspended: this window has no shell to bring MendCode back from", "warning")
      }
    }
    else if (action === "scrollbar.toggle" || action === "username.toggle" || action === "terminal-title.toggle" || action === "tips.toggle" || action === "thinking.toggle" || action === "sticky-prompt.toggle") {
      const commands = { "scrollbar.toggle": "/scrollbar", "username.toggle": "/username", "terminal-title.toggle": "/terminal-title", "tips.toggle": "/tips", "thinking.toggle": "/thinking", "sticky-prompt.toggle": "/sticky-prompt" }
      await runSlash(commands[action])
    }
    else if (action === "effort.next") await cycleModel("effort")
    else if (action === "effort.previous") await cycleModel("effort", -1)
    else if (action === "panel.focus") { if (!(await actions.fileOpen.key("\x1b}"))) await actions.rightKey("\x1b}") }
    else if (action === "file.switch") await actions.fileOpen.key("\x1b{")
    else if (action === "file.close") actions.fileOpen.close()
    else if (action === "file.open") await actions.openPathInView()
    else if (action === "queue.edit") await actions.composer.editQueued()
    else if (action === "history.search") await actions.composer.openSearch()
    else if (action === "history.previous") await recallOlder()
    else if (action === "history.next") { if (state.recall.index >= 0) recallNewer() }
    else if (action === "backtrack.open") await actions.composer.openBacktrack()
    else if (action === "shortcuts.toggle") state.shortcuts = !state.shortcuts
    else if (action === "palette") {
      if (!state.transcript.pendingRequests.some((request) => request.kind === "approval")) await openPalette()
    } else if (action === "tools.expand") state.transcript.toggleTools()
    else if (action === "permission.next") await cyclePermission()
    else if (action === "view.next") await runSlash("/view")
    else if (action === "queue.send") await promoteQueued()
    else if (action === "queue.drop") await dropLastQueued()
    else if (action === "goto.open") { if (state.page === "chat" && !pendingPanelRequest()) await openGoTo() }
    else if (action === "attention.open") { if (state.page === "chat" && !pendingPanelRequest()) await actions.runSlash("/needs-you") }
    else if (action === "queue.flip") await sendFlipped()
    else if (action === "image.paste") await pasteClipboardImage()
    else if (action === "edit.undo") undoEdit("undo")
    else if (action === "edit.redo") undoEdit("redo")
    else if (action === "stash.push") stashPrompt()
    else if (action === "stash.pop") restoreStash()
    else if (action === "drafts.restore") await actions.restoreUnsent()
    else if (action === "editor.open") await editInExternalEditor()
    else if (action === "message.copy") copyAnswer()
    else if (action === "messages.conceal") state.transcript.toggleConceal()
    else if (action === "transcript.find") actions.openFind()
    else if (action === "details.toggle") details.toggleFocused()
    else if (action === "block.copy") blockCopy.copyFocused()
    else if (action === "message.next" || action === "message.previous" || action === "message.last-user") await actions.navigateMessage(action.slice(8) as "next" | "previous" | "last-user")
    else if (action === "scroll.line-up") scrollTranscript(1)
    else if (action === "scroll.line-down") scrollTranscript(-1)
    else if (action === "scroll.half-up") scrollTranscript(Math.max(1, Math.floor(state.lastBodyHeight / 2)))
    else if (action === "scroll.half-down") scrollTranscript(-Math.max(1, Math.floor(state.lastBodyHeight / 2)))
    else if (action === "scroll.top") scrollTranscript(Number.MAX_SAFE_INTEGER)
    else if (action === "scroll.bottom") scrollTranscript(-Number.MAX_SAFE_INTEGER)
    else if (action === "scroll.up") scrollTranscript(input.screen.size.height - 6)
    else if (action === "scroll.down") scrollTranscript(-(input.screen.size.height - 6))
    requestFrame()
  }

  async function cyclePermission() {
    const current = state.transcript.permissionMode
    // Leaving plan goes back to the mode the session had before it; without one known, the cycle's own order.
    const before = state.modeBeforePlan && state.modeBeforePlan.sessionId === state.sessionId ? state.modeBeforePlan.mode : undefined
    await setPermission(current === "plan" && before && before !== "plan" ? before : PERMISSION_MODES[(PERMISSION_MODES.indexOf(current) + 1) % PERMISSION_MODES.length]!)
  }

  /**
   * ctrl+shift+enter: sends the prompt once the other way round. Under `after-response` it is a steer (joins the running turn
   * after its next tool result); under `after-tools` (the default where the engine allows it) and `immediate` it waits for the response.
   * With no turn running it is an ordinary send.
   */
  async function sendFlipped() {
    const flipped = queuePolicy(state) === "after-response" ? "steer" : "queue"
    state.nextDelivery = state.transcript.foreground === "idle" ? undefined : flipped
    await submit()
    state.nextDelivery = undefined
    requestFrame()
  }

  /** The newest queued message is removed (ctrl+k on an empty prompt). */
  async function dropLastQueued() {
    const last = takeableQueue(state.transcript.queue).at(-1)
    if (!last) return userQueue(state.transcript.queue).length ? say(HANDED_OVER, "warning") : undefined
    const reply = await input.send({ type: "queue.remove", sessionId: state.sessionId, queueId: last.queueId })
    if (!reply.ok) {
      if (reply.error.code === "target_mismatch") say("that message already started", "warning")
      else fail(reply.error.message)
    }
    requestFrame()
  }

  /** F2 / F3: the next model or effort for this session, through `session.model.set`, with the result in a toast. */
  async function cycleModel(kind: "model" | "effort", direction = 1, favorite = false) {
    const listed = await input.send({ type: "models.list", ...(state.sessionId ? { sessionId: state.sessionId } : {}) })
    if (!listed.ok) return fail(listed.error.message)
    const report = listed.result as ModelsReport
    const choice = kind === "model" ? nextModelChoice(report, favorite ? state.modelPrefs.favorites : state.modelPrefs.recents, direction) : nextVariantChoice(report, direction)
    if (!choice) return say(report.selectable ? `no other ${kind} to cycle to` : `${report.engine} engine chooses its own model`)
    if (!state.sessionId) return say("model: no session yet")
    if (takeModels(await input.send({ type: "session.model.set", sessionId: state.sessionId, choice }))) {
      if (kind !== "model") changeModelPrefs(noteRecent(state.modelPrefs, choice.model))
      if (!footerShowsModel(state.tuiProfile)) say(`model: ${modelWithEffort(choice.model, choice.variant ?? choice.effort, state.modelReport)}`, "success")
    }
    else fail(state.modelError)
  }

  /** Ctrl+S and the ` ↗ SEND ` chip: the first queued message goes now. */
  async function promoteQueued() {
    const first = sendNowQueue(state.transcript.queue, state.transcript.activeTurn !== undefined)
    // Nothing queued but a turn paused by a usage limit: the key continues it (Resume at reset).
    if (!first) {
      if (!userQueue(state.transcript.queue).length && await actions.limitKey()) requestFrame()
      return
    }
    const reply = await input.send({ type: "queue.promote", sessionId: state.sessionId, queueId: first.queueId })
    // The daemon took the message first (it started or was steered): the send already happened, nothing to report.
    if (!reply.ok && reply.error.code !== "target_mismatch") fail(reply.error.message)
    requestFrame()
  }

  return { onKey, runKeyAction, listPress }
}
