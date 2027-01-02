import { leaveChat } from "./ports-lazy"
import { isRewindConflict, type RewindKind } from "../../view/rewind-card"
import { draftRefs, pendingFromRefs } from "../../view/attachments"
import type { BlobRef, ItemId, RewindReport, SessionMergeReport, SessionTreeNode, TimelineEntry } from "@mendcode/protocol"
import type { SessionId, SessionSummary } from "@mendcode/protocol"
import type { SessionColor } from "@mendcode/protocol/wire"
import { featureOn } from "@mendcode/protocol/wire"
import { contentQuery, FIND_LIMIT, findTerm, isWholeList, SESSION_PAGE } from "../../view/session-query"
import { truncateEnd } from "../../view/wrap"
import { placeholderFor } from "../../view/prompt-chrome"
import { createTurnState } from "../../view/turn-state"
import { createCompactionFacts } from "../../view/compaction-facts"
import { createSessionListState } from "../../view/session-list"
import { preload } from "../lazy-pages"
import type { AppContext } from "./context"
import { followPet } from "./pet-follow"
import { NO_VISITS, withStay } from "../../view/visits"
import { familyOf, refreshLiveTasks } from "./live-tasks"
import { createSessionCache, keepable, type KeptScroll, type KeptSession } from "./session-cache"

export function createSession(ctx: AppContext, actions: {
  resetAudio(): void
  /** A transcript built with the same options as the app's first one (views, model names). */
  newTranscript(): AppContext["state"]["transcript"]
  loadDiffTotals(): Promise<void>
  chatWidth(): number
  maxScroll(): number
  sessionTitle(): string
  dropRevealedSecret(): void
  secretTail(n: number): string | undefined
  endScratchEdit(): void
  endGoalEdit(): void
  loadEffectiveModel(): Promise<void>
  restoreDraft(target: SessionId): Promise<void>
  /** A text as a saved message holds it, its pastes expanded and remembered; and a past message's text with its pastes as chips again (ui/app/prompt.ts). */
  expandedWith(message: { text: string; pastes: readonly import("../../view/paste-placeholders").PendingPaste[] }): string
  chipped(text: string): string
  /** The live loops and workflows of the terminal's project, asked again after the project changed. */
  loadProjectLists(): Promise<void>
  keepDiscarded(options: { track?: boolean }): Promise<void>
  openTranscript(): Promise<void>
  /** Gives the prompt back what a question card set aside, before the chat is left (requests.ts). */
  releasePrompt(): void
  /** Asks for a chat's opening window ahead of the open that takes it (paging.ts). */
  preloadWindow(sessionId: SessionId): void
  /** Asks for the open chat's sub-agents and holds its frame (capped) until they, `also` and its history are in (app.ts). */
  chatPlace(): Promise<import("./chat-place").ChatPlace>
  openWithTasks(also?: ReadonlyArray<Promise<unknown> | undefined>): void
  /** Asks for the background work again when the list on hand is not the chat on screen's (a hub chat's is the hub's; agents.ts). */
  agentShellsForChat(): Promise<void> | undefined
  /** A kept chat catches up from its last event and only then is on screen (paging.ts); "fallback" asks for a fresh open. */
  resumeTranscript(kept: KeptSession, restyle: () => void): Promise<"resumed" | "fallback" | "left">
  /** Lays the transcript on screen out with the terminal profile's look (settings.ts). */
  syncAppearance(): void
  loadEarlier(): Promise<void>
  /** A session was switched to: its age and size decide the resume questions. */
  checkResume(options?: { detail?: Promise<import("@mendcode/client").CommandReply> }): Promise<void>
  /** The terminal now shows another session: what slash commands showed or hid follows it (session-look.ts). */
  sessionLookSwitched(previous: SessionId): void
  /** The open page stays with the chat it was opened in (kept-pages.ts): told before a switch, after it, and when a chat is deleted. */
  keptPages: { leave(sessionId: SessionId): void; comeBack(sessionId: SessionId): void; forget(sessionId: SessionId): void }
  /** `/fork pick`: the tree on the messages, where enter forks. */
  openTree(options: { filter: "messages"; pick: true }): Promise<void>
}) {
  const { input, state, editor, fail, say, requestFrame, view, drafts, now, random } = ctx
  const { loadDiffTotals, chatWidth, maxScroll, sessionTitle, dropRevealedSecret, secretTail, endScratchEdit, endGoalEdit, loadEffectiveModel, restoreDraft } = actions
  let writer: SessionId | undefined
  let writerTick: ReturnType<typeof setInterval> | undefined
  let writerStopped = false
  async function releaseBackgroundWriter() {
    writerStopped = true
    if (writerTick) clearInterval(writerTick)
    writerTick = undefined
    const previous = writer
    writer = undefined
    if (previous) await input.send({ type: "session.background.writer.release", sessionId: previous })
  }
  async function acquireBackgroundWriter(sessionId: SessionId) {
    if (input.remote || writer === sessionId || writerStopped) return
    const reply = await input.send({ type: "session.background.writer.acquire", sessionId })
    if (!reply.ok || !reply.result?.acquired) return
    if (state.sessionId !== sessionId || writerStopped) { await input.send({ type: "session.background.writer.release", sessionId }); return }
    writer = sessionId
    if (writerTick) clearInterval(writerTick)
    writerTick = setInterval(() => { if (writer === sessionId) void input.send({ type: "session.background.writer.acquire", sessionId }) }, 10_000)
    writerTick.unref?.()
  }

  /** Copies this conversation into a new session (a side chat is read-only) and switches to it. */
  async function forkSession(readOnly: boolean) {
    const reply = await input.send({ type: "session.fork", sessionId: state.sessionId, ...(readOnly ? { readOnly: true } : {}) })
    if (!reply.ok) return fail(reply.error.message)
    await switchSession(reply.result?.sessionId as SessionId)
    say(readOnly ? "side chat · read-only, plan mode" : "forked session", "success")
  }

  /** `/undo` and `/redo`: the daemon's report as a card; files changed after the turn make it ask before overwriting them (`force`). */
  async function rewind(kind: RewindKind, force = false, atItemId?: ItemId, prompt?: string, images?: BlobRef[], placed = false) {
    const sessionId = state.sessionId
    // A message this terminal already holds (Esc Esc, the message actions) is in the prompt at once, images too; the daemon's answer
    // follows, and a refused undo puts the prompt back as it was.
    const before = kind === "undo" && prompt !== undefined && !placed ? { text: editor.text, attachments: state.attachments } : undefined
    // The message shows as it was composed (large pastes as their chips); `shown` is what the prompt holds for it.
    let shown = prompt
    if (before) {
      shown = actions.chipped(prompt!)
      ctx.editor.replaceAll(shown)
      state.attachments = pendingFromRefs(images ?? [])
      requestFrame()
    }
    const reply = await input.send({ type: kind === "undo" ? "session.undo" : "session.redo", sessionId, ...(force ? { force: true } : {}), ...(kind === "undo" && atItemId ? { atItemId } : {}), ...(kind === "undo" && state.transcript.activeTurn ? { cancelRunning: true } : {}) })
    if (sessionId !== state.sessionId) return
    if ((!reply.ok || !reply.result) && before && editor.text === shown) {
      ctx.editor.replaceAll(before.text)
      state.attachments = before.attachments
    }
    if (!reply.ok) {
      if (isRewindConflict(reply.error)) state.rewindCard = { kind, state: "conflict", message: reply.error.message, ...(atItemId ? { atItemId } : {}), ...(prompt !== undefined ? { prompt } : {}), ...(images ? { images } : {}) }
      else {
        state.rewindCard = undefined
        fail(reply.error.message)
      }
      return requestFrame()
    }
    if (!reply.result) {
      state.rewindCard = undefined
      return fail(`${kind} returned no report`)
    }
    const report = reply.result as RewindReport
    state.rewindCard = { kind, state: "done", report }
    if (prompt === undefined && kind === "undo" && report.prompt) {
      prompt = report.prompt.text
      images = report.prompt.attachments
    }
    if (kind === "redo" && report.canRedo !== true) { prompt = ""; images = [] }
    if (placed) return requestFrame()
    // A prompt placed before the answer is left as it is now: what was typed into it meanwhile stays, and so does its draft.
    if (prompt !== undefined && (!before || editor.text === shown)) {
      if (!before) {
        state.pastes = []
        ctx.editor.replaceAll(actions.chipped(prompt))
        state.attachments = pendingFromRefs(images ?? [])
      }
      drafts.changed(state.sessionId, { text: prompt, images: images ?? [] })
    }
    void loadDiffTotals()
    requestFrame()
  }

  /** Puts the transcript on the chosen message, widening the laid-out window when it is further up. */
  async function jumpTo(entry: TimelineEntry) {
    if (entry.reverted) return say("that message was undone · /redo brings it back", "warning")
    state.page = "chat"
    const sessionId = state.sessionId
    let offset = state.transcript.offsetFor(entry.itemId, chatWidth(), state.lastBodyHeight)
    while (offset === undefined && state.paging?.more && !state.paging.loading) {
      const first = state.paging.firstSeq
      await actions.loadEarlier()
      if (sessionId !== state.sessionId || first === state.paging?.firstSeq) return
      offset = state.transcript.offsetFor(entry.itemId, chatWidth(), state.lastBodyHeight)
    }
    if (offset === undefined) return say("that message is not in the transcript", "warning")
    view.jump(state.sessionId, offset, maxScroll())
  }

  /** A new session branched from the chosen message (`session.fork` with `atItemId`); this terminal switches to it. */
  async function forkAt(entry: TimelineEntry) {
    if (entry.reverted) return say("that message was undone: fork at one that was not", "warning")
    const reply = await input.send({ type: "session.fork", sessionId: state.sessionId, atItemId: entry.itemId })
    if (!reply.ok) return fail(reply.error.message)
    state.page = "chat"
    await switchSession(reply.result?.sessionId as SessionId)
    say(`forked at "${truncateEnd(entry.preview, 40)}"`, "success")
    return true
  }

  /** Merge-back: the fork's turns since it branched go into its parent as context for the parent's next message (no model call). */
  async function mergeFork(forkId: SessionId) {
    const reply = await input.send({ type: "session.merge", sessionId: forkId })
    if (!reply.ok) { fail(reply.error.message); return false }
    const report = reply.result as SessionMergeReport | undefined
    if (!report) return false
    say(`merged ${report.turns} ${report.turns === 1 ? "turn" : "turns"} (~${report.tokens.toLocaleString("en-US")} tokens${report.omitted ? `, ${report.omitted} older left out` : ""}) into the parent · sent with its next message`, "success")
    return true
  }

  /** `/fork merge` merges this fork into its parent; `/fork merge <id>` merges that fork of this tree (the end of its id is enough). */
  async function mergeCommand(ref: string) {
    if (!ref) return void await mergeFork(state.sessionId)
    const tree = await input.send({ type: "session.tree", sessionId: state.sessionId })
    if (!tree.ok) return fail(tree.error.message)
    const needle = ref.toLowerCase()
    const matches = ((tree.result?.nodes as SessionTreeNode[] | undefined) ?? []).filter((node) => node.parentId && node.kind !== "task" && node.sessionId.toLowerCase().endsWith(needle))
    if (matches.length !== 1) return say(matches.length ? `${ref} matches more than one fork · use more of the id` : `no fork ${ref} in this tree · /tree lists them`, "warning")
    await mergeFork(matches[0]!.sessionId)
  }

  /** `/fork` copies the session; `/fork pick` opens the tree on the messages to choose where; `/fork <n>` forks at the nth message of `/timeline`; `/fork merge [id]` brings a fork back into its parent. */
  async function forkCommand(args: string) {
    if (args.startsWith("handoff ")) {
      const goal = args.slice(8).trim()
      if (!goal || goal.length > 2000) return say("usage: /handoff <goal> (up to 2000 characters)", "warning")
      if (input.remote) return say("handoff is local only", "warning")
      const reply = await input.send({ type: "session.fork", sessionId: state.sessionId, handoffGoal: goal })
      if (!reply.ok) return fail(reply.error.message)
      const handed = reply.result?.sessionId as SessionId
      await switchSession(handed)
      // Another chat was chosen meanwhile: its prompt is not the handoff's.
      if (state.sessionId !== handed) return
      ctx.editor.replaceAll(goal)
      drafts.changed(state.sessionId, { text: goal, images: [] })
      return say("handoff ready · review the goal and send", "success")
    }
    const requested = args.trim().toLowerCase()
    if (requested === "") return forkSession(false)
    if (requested === "pick" || requested === "at") return actions.openTree({ filter: "messages", pick: true })
    if (requested === "merge" || requested.startsWith("merge ")) return mergeCommand(args.trim().slice("merge".length).trim())
    if (!/^[1-9]\d*$/.test(requested)) {
      state.notice = "usage: /fork [pick | <message number> | merge [id]]"
      return
    }
    const reply = await input.send({ type: "session.timeline", sessionId: state.sessionId })
    if (!reply.ok) return fail(reply.error.message)
    const entries = (reply.result?.entries as TimelineEntry[] | undefined) ?? []
    const entry = entries[Number(requested) - 1]
    if (!entry) return say(`no message ${requested} · this session has ${entries.length}`, "warning")
    return forkAt(entry)
  }

  /**
   * A session of another folder (the sidebar's all-projects list, /sessions, a bot) moves the terminal's project to that folder, as
   * launching `mendcode` there would: footer, graph, branch, status line, the project's lists and the folder `/new` starts in follow
   * `input.directory`. Its folder comes from the list this terminal holds, else from the daemon; one the daemon cannot tell changes nothing.
   */
  /** The folder `next` works in, asked for only when no list on hand has it. */
  async function folderOf(next: SessionId, detail: Promise<import("@mendcode/client").CommandReply>): Promise<string | undefined> {
    // The sidebar's bots and other projects already know the folder of the chats they list: no request before the switch.
    // Live rows only: a row kept from the last run may name a folder the chat has left.
    const folder = state.sessions.find((listed) => listed.sessionId === next)?.directory ?? state.sidebarBots?.folderOf(next)
    if (folder) return folder
    const reply = await detail
    return reply.ok ? (reply.result?.session as SessionSummary | undefined)?.directory : undefined
  }

  /** Moves the terminal to `folder`; true when it is another one. */
  function followFolder(folder: string | undefined): boolean {
    if (!folder || folder === input.directory) return false
    input.directory = folder
    state.gitBranch = undefined
    state.branchRequested = false
    state.loops = []
    state.liveLoops.clear()
    state.workflows = []
    state.liveWorkflows.clear()
    if (!input.remote?.readOnly) void input.send({ type: "status.watch", directory: folder, watching: true })
    void actions.loadProjectLists()
    return true
  }

  /** The chats left last, whole: going back to one is a read of what came after, not a rebuild (session-cache.ts). */
  const kept = createSessionCache()
  const profileKey = () => JSON.stringify(state.tuiProfile)

  /** What the chat on screen keeps when it is left; undefined when it is not kept (still opening or paging, too large, no catch-up read). */
  function keptOnLeave(sessionId: SessionId): KeptSession | undefined {
    const paging = state.paging
    if (!input.events?.loadAfter || !paging?.ready || paging.loading) return undefined
    // With a sub-agent's thread open, the session's own transcript is kept; the return shows the conversation, at its bottom.
    const transcript = state.agentRoot ?? state.transcript
    const loaded = paging.loaded ?? 0
    if (!keepable(transcript, loaded)) return undefined
    const local = view.get(sessionId)
    let scroll: KeptScroll = { follow: true }
    if (!state.agentRoot && !local.follow) {
      const rows = transcript.viewport(chatWidth(), state.lastBodyHeight, local.offset)
      const screenRow = rows.findIndex((line) => line.itemId !== undefined && line.row !== undefined)
      const line = rows[screenRow]
      scroll = { follow: false, offset: local.offset, unseen: local.unseen, ...(line?.itemId !== undefined && line.row !== undefined ? { anchor: { itemId: line.itemId, row: line.row, screenRow } } : {}) }
    }
    return { transcript, turnState: state.turnState, compactionFacts: state.compactionFacts, paging: { firstSeq: paging.firstSeq, more: paging.more, loadedEarlier: paging.loadedEarlier, loaded }, scroll, profile: profileKey(), secrets: state.secretTails.size > 0 || state.secretsMissing.size > 0, parentId: state.sessionParentId }
  }

  /** A deleted chat is not kept: nothing could catch it up. */
  function forget(sessionId: SessionId) {
    kept.drop(sessionId)
    actions.keptPages.forget(sessionId)
  }

  /** The stay in the open chat, as `withStay` counts it. */
  const openStay = () => ({ id: state.sessionId, openedAt: state.openedAt, now: now(), lastHumanAt: state.sessions.find((session) => session.sessionId === state.sessionId)?.lastHumanAt })

  /** Counts the switches asked for: one that waited for its chat's folder while another was asked for (or the open chat again) goes nowhere. */
  let switches = 0
  /** Counts the chats moved to: choosing the open one again is no new stay, so its late detail still counts. */
  let stays = 0
  async function switchSession(next: SessionId) {
    const asked = ++switches
    if (next === state.sessionId) return
    // One request for the session's detail: its folder (a sub-agent the list does not hold), its state and mode, the title and the
    // resume questions all read it.
    const detail = input.send({ type: "session.get", sessionId: next })
    // A chat not kept needs its history most: it is asked right after the detail (which is quick, and the folder check waits on it),
    // ahead of the model and the lists the switch also asks for.
    if (!kept.has(next)) actions.preloadWindow(next)
    // Its folder is known before the open chat is left: until then that chat is whole, prompt and subscription included.
    let folder: string | undefined
    if (input.remote) {
      const listed = await input.send({ type: "session.list", limit: 500, archived: true })
      if (asked !== switches) return
      const summary = listed.ok ? (listed.result?.sessions as SessionSummary[] | undefined)?.find((session) => session.sessionId === next) : undefined
      if (!summary) return fail("remote session not found")
      folder = summary.directory
    } else {
      folder = await folderOf(next, detail)
      if (asked !== switches) return
    }
    // The prompt is the leaving session's draft: saved now (a pending save goes out too), and emptied below so the next one starts with its own.
    const promptOwned = !input.remote?.readOnly && !state.editingScratch && !state.editingGoal && state.editingMemory === undefined && !state.planDraft
    if (promptOwned) actions.releasePrompt()
    // With a sub-agent's thread open, the prompt on screen is the thread's: the conversation's, set aside, is the draft.
    const leaving = state.agentMainPrompt ?? { text: editor.text, attachments: state.attachments, pastes: state.pastes }
    // The draft holds the pastes' text, as every draft does; coming back, the chips are rebuilt from the terminal's memory of them.
    // A comment being typed in that thread keeps its own files: they are the editor's.
    const files = state.agentMainPrompt && ctx.comments.composing() ? { attachments: state.attachments, text: editor.text } : leaving
    if (promptOwned) drafts.changed(state.sessionId, { text: actions.expandedWith(leaving), images: draftRefs(files.attachments, files.text) })
    drafts.flush()
    // Save the unfinished comment with its passage before returning the editor to the prompt for history.
    ctx.comments.switching()
    // The history is the project's, shared by its sessions: what is in the prompt is kept as a draft entry, and the next ↑ reads the list again.
    void actions.keepDiscarded({ track: false })
    if (!input.remote) state.recall.prompts = undefined
    // Sent, not awaited: a daemon busy with a turn does not hold the next chat back by two round trips.
    void releaseBackgroundWriter().catch(() => undefined)
    writerStopped = false
    if (input.subscribe) void input.send({ type: "client.unsubscribe", sessionId: state.sessionId }).catch(() => undefined)
    // Read before anything moves: a parent and its sub-agents share the strip's list, and the list knows the next one's parent.
    const family = familyOf(state, next)
    let moved = true
    if (input.remote) {
      input.directory = folder!
      state.gitBranch = undefined
      state.branchRequested = false
    } else moved = followFolder(folder)
    const previousChat = state.sideChats.get(state.sessionId)
    if (previousChat) previousChat.focused = false
    state.rightFocus = false
    actions.resetAudio()
    const previousSession = state.sessionId
    state.visits = { ...withStay(state.visits ?? NO_VISITS, openStay()), walk: [] }
    leaveChat(ctx, previousSession)
    actions.keptPages.leave(previousSession)
    state.changesSource = undefined
    const left = keptOnLeave(previousSession)
    const back = kept.take(next)
    if (left) kept.keep(previousSession, left)
    state.sessionId = next
    const stay = ++stays
    // One of the family draws the list the chat left showed, which is live; any other chat's comes with its first frame (below).
    state.liveTasks = family?.liveTasks
    // The model is the chat's own: with no answer yet none is named, never the one of the chat left.
    state.modelReport = undefined
    state.effectiveModel = undefined
    // The pending comments belong to the session they were made in: they wait in its saved draft and come back with it.
    ctx.comments.reset(next)
    state.mflowWait = undefined
    state.clearFrom = undefined
    state.clearPending = false
    state.sessionParentId = family ? family.parentId : back?.parentId
    state.agentRoot = undefined
    state.agentView = undefined
    state.agentMainPrompt = undefined
    state.agentViews = undefined
    state.sidebarFocus = false
    state.sidebarSelected = next
    state.contextHover = false
    state.notice = ""
    state.agentReport = undefined
    state.secretTails.clear()
    state.secretsMissing.clear()
    state.environmentPage = undefined
    if (state.page === "env") state.page = "chat"
    dropRevealedSecret()
    // Empty also for a kept chat: its copy is as old as the last visit, and takes this one's place once it has caught up (paging.ts).
    const opening = state.transcript = actions.newTranscript()
    // A new transcript starts with the default look: the profile's (labels, timestamps, renderer) is laid on it, as at start.
    actions.syncAppearance()
    if (previousSession !== next) actions.sessionLookSwitched(previousSession)
    state.turnState = createTurnState()
    state.compactionFacts = createCompactionFacts()
    state.compactionLive.session = undefined
    state.compactionLive.focused = false
    state.compactionLive.kept = false
    state.compactionLive.stay = false
    state.openedAt = now()
    state.escArmedAt = 0
    // The third Esc stops the sub-agents of the session that was interrupted, never another's.
    state.agentStopArmedAt = 0
    // Leave the project note saved; reset the session's undo and goal editing cards.
    if (state.editingScratch) endScratchEdit()
    state.rewindCard = undefined
    state.goalPrompt = undefined
    state.returnPrompt = undefined
    if (state.editingGoal) endGoalEdit()
    // Its draft comes back once the chat has opened (`restoreDraft` below): leaving before that must not save this empty prompt over it.
    drafts.opening(next)
    if (promptOwned) {
      editor.clear()
      editor.resetHistory()
      state.attachments = []
      state.pastes = []
      state.suggestion = 0
      state.mentionToken = undefined
      state.mentionResults = []
      state.mentionLastQuery = undefined
    }
    state.shellMode = false
    state.placeholder = placeholderFor(random())
    state.page = "chat"
    actions.keptPages.comeBack(next)
    const model = loadEffectiveModel()
    // The daemon's mode goes on whichever transcript ends up on screen: a kept one takes the placeholder's place below.
    let held: SessionSummary | undefined
    const seed = () => { if (held && stay === stays) state.transcript.seedState(held) }
    const mode = detail.then((reply) => {
      if (reply.ok && reply.result?.session) held = reply.result.session as SessionSummary
      seed()
    })
    // A sub-agent of the family in the same folder changes nothing the folder's list shows: it is not read again either.
    void loadTitle({ detail, listed: !moved && (family !== undefined || state.sessions.some((listed) => listed.sessionId === next)) })
    // Asked once the session is known as itself (a listed sub-agent's parent is set by now), never for the chat that was left.
    // The chat's first frame waits for it, its model and its mode beside the history, so it is drawn once, as it is now.
    // A hub chat's background agents and commands are the hub's: going to or from one asks for them too.
    actions.openWithTasks([actions.agentShellsForChat(), model, mode])
    const resumed = back ? await actions.resumeTranscript(back, () => {
      // Kept under another look (the profile changed while it was away) or another mode: laid out again with the current ones.
      if (profileKey() !== back.profile) actions.syncAppearance()
      if (back.transcript.mode !== state.mode) back.transcript.setMode(state.mode)
      seed()
    }) : "fallback"
    if (resumed === "left") return
    if (resumed === "fallback") {
      // Not kept, or it could not catch up: the chat opens from its newest window, as on a first visit.
      if (back && state.transcript === back.transcript) {
        state.transcript = actions.newTranscript()
        state.turnState = createTurnState()
        state.compactionFacts = createCompactionFacts()
        actions.syncAppearance()
      }
      await actions.openTranscript()
      seed()
    }
    // No history to wait for (a host that reads none): the chat is on screen as it is.
    requestFrame()
    if (state.sessionId !== next) return
    void restoreDraft(next)
    void actions.checkResume({ detail }).catch(() => undefined)
    followPet(state)
    state.pet?.cheer("waving")
    requestFrame()
  }

  let recovering = false
  /**
   * The session this terminal holds is not on the daemon: a replaced daemon (an update, a crash) removes the blank chats when it
   * starts, and a chat deleted elsewhere is gone too. The terminal moves to the project's blank chat, the same one `/new` opens,
   * without a word, and what was typed in the prompt comes along. False when it could not (the caller then reports the original error).
   */
  async function recoverMissingSession(): Promise<boolean> {
    if (recovering || input.remote) return false
    recovering = true
    try {
      const gone = state.sessionId
      const reply = await input.send({ type: "session.create", directory: input.directory ?? "", title: "", reuseEmpty: true })
      const next = reply.ok ? reply.result?.sessionId : undefined
      if (typeof next !== "string") return false
      if (state.sessionId !== gone) return true
      // What was typed has no chat to be saved in: it comes along to the blank chat instead of being lost.
      const typed = { text: editor.text, attachments: state.attachments }
      await switchSession(next as SessionId)
      forget(gone)
      if (typed.text && state.sessionId === next && editor.isEmpty() && state.attachments.length === 0) {
        editor.insert(typed.text)
        state.attachments = typed.attachments
        requestFrame()
      }
      return true
    } finally {
      recovering = false
    }
  }

  /** After a reconnect: the daemon may be a new process that does not have the open chat any more. */
  async function verifySession() {
    const held = state.sessionId
    const reply = await input.send({ type: "session.get", sessionId: held })
    if (!reply.ok && reply.error.code === "unknown_session" && state.sessionId === held) await recoverMissingSession()
  }

  /** Sends a picker mutation, then reloads the daemon's list. */
  async function changeSession(action: { type: "rename"; sessionId: string; title: string } | { type: "delete"; sessionId: string } | { type: "archive"; sessionId: string; restore: boolean } | { type: "pin"; sessionId: string; pinned: boolean } | { type: "tag"; sessionId: string; tags: string[]; color: SessionColor | null | undefined }) {
    const target = action.sessionId as SessionId
    if (action.type === "archive") {
      const place = await actions.chatPlace()
      await (action.restore ? place.bring(target) : place.tuck(target, { stay: true }))
      await reloadSessions()
      return true
    }
    const command = action.type === "pin" ? { type: "session.meta" as const, sessionId: target, input: { action: "pin" as const, pinned: action.pinned } }
      : action.type === "rename" ? { type: "session.rename" as const, sessionId: target, title: action.title }
      : action.type === "tag" ? { type: "session.agent-view.metadata.patch" as const, sessionId: target, patch: { tags: action.tags, ...(action.color === undefined ? {} : { color: action.color }) } }
      : { type: "session.delete" as const, sessionId: target }
    const reply = await input.send(command)
    if (reply.ok && action.type === "delete") forget(target)
    if (!reply.ok) fail(reply.error.message)
    await reloadSessions()
    requestFrame()
    return reply.ok
  }

  let contentSearch = 0
  /** Asks the daemon which sessions have the picker's filter in their messages (local only); the latest question wins. */
  async function searchSessionContent() {
    const serial = ++contentSearch
    const list = state.sessionList
    const query = list.content ? contentQuery(list.filter) : undefined
    if (!query) {
      if (state.sessionList.hits) delete state.sessionList.hits
      if (list.content && list.filter) state.sessionList.hits = {}
      return requestFrame()
    }
    const reply = await input.send({ type: "session.search", text: query.text, ...(query.regex ? { regex: true } : {}), sessionIds: state.sessions.slice(0, 200).map((session) => session.sessionId), limit: 100 })
    if (serial !== contentSearch || !state.sessionList.content || state.sessionList.filter !== list.filter) return
    if (!reply.ok) {
      state.sessionList.hits = {}
      state.sessionList.note = reply.error.message.replace(/^\[DAEMON\]: /, "")
    } else state.sessionList.hits = Object.fromEntries(((reply.result?.hits as Array<{ sessionId: string; snippet: string }> | undefined) ?? []).map((hit) => [hit.sessionId, hit.snippet]))
    requestFrame()
  }

  let finding = 0
  /** The list of /sessions as it was loaded holds every session: a search has nothing to ask for. */
  let allLoaded = false
  /**
   * Asks the daemon for sessions past the loaded page whose title, folder or id hold the filter's longest word (at most
   * `FIND_LIMIT`, in the list's scope). Nothing is asked while the loaded page holds every session; the latest question wins.
   */
  async function findSessions() {
    const serial = ++finding
    const list = state.sessionList
    const term = findTerm(list.filter)
    if (!term || allLoaded) {
      if (list.found) { delete state.sessionList.found; delete state.sessionList.foundFor }
      return requestFrame()
    }
    const folder = list.scope === "project" ? list.directory : undefined
    const reply = await input.send({ type: "session.list", limit: FIND_LIMIT, archived: true, hideEmpty: true, find: term, ...(folder ? { directory: folder, roots: false } : {}) })
    if (serial !== finding || state.sessionList.filter !== list.filter) return
    // A daemon that does not know `find` answers with an error: the loaded page is all there is.
    state.sessionList.found = reply.ok ? (reply.result?.sessions as SessionSummary[] | undefined) ?? [] : []
    state.sessionList.foundFor = list.filter
    requestFrame()
  }

  /** A new filter on /sessions: past the loaded page and, with ^F on, in the messages. */
  async function searchSessions() {
    await Promise.all([searchSessionContent(), findSessions()])
  }

  async function navigateMessage(kind: "next" | "previous" | "last-user") {
    if (kind === "last-user") {
      const sessionId = state.sessionId
      const reply = await input.send({ type: "session.timeline", sessionId })
      if (state.sessionId !== sessionId) return
      if (!reply.ok) return fail(reply.error.message)
      const entry = (reply.result?.entries as TimelineEntry[] | undefined)?.findLast((entry) => !entry.reverted)
      if (entry) await jumpTo(entry)
      return
    }
    const transcript = state.transcript
    const width = chatWidth()
    const local = view.get(state.sessionId)
    const messages = () => transcript.blocks().filter((block) => block.kind === "user_message" || block.kind === "agent_message")
    const anchor = transcript.viewport(width, state.lastBodyHeight, local.offset).find((line) => line.itemId && messages().some((block) => block.itemId === line.itemId))?.itemId
    let list = messages()
    let at = list.findIndex((block) => block.itemId === anchor)
    while (kind === "previous" && at <= 0 && state.paging?.more && !state.paging.loading) {
      const first = state.paging.firstSeq
      await actions.loadEarlier()
      if (transcript !== state.transcript || first === state.paging?.firstSeq) return
      list = messages()
      at = list.findIndex((block) => block.itemId === anchor)
    }
    const target = list[kind === "next" ? Math.max(0, at + 1) : Math.max(0, at - 1)]
    if (target) {
      const offset = transcript.offsetFor(target.itemId, width, state.lastBodyHeight)
      if (offset !== undefined) view.jump(state.sessionId, offset, maxScroll())
    }
    requestFrame()
  }

  async function renameSession(title: string) {
    if (!title.trim()) {
      await openSessions(true)
      state.renameFromChat = true
      const current = state.sessions.find((session) => session.sessionId === state.sessionId)
      state.sessionList.edit = { mode: "rename", sessionId: state.sessionId, draft: current?.title ?? state.agentTitles.get(state.sessionId) ?? "" }
      requestFrame()
      return
    }
    if (title.length > 200) return fail("session title exceeds 200 characters")
    await changeSession({ type: "rename", sessionId: state.sessionId, title: title.trim() })
  }

  function replaceSessions(folder: string | undefined, sessions: SessionSummary[]) {
    state.sessions = sessions
    state.sessionsFolder = folder
    // The sidebar takes its folder's list now: a list of every project may replace it before the next frame.
    if (folder) state.sidebarBots?.sessions()
  }

  /** "This project" asks for the folder's own sessions with their children (nested under them); all projects, the top ones of each. */
  async function reloadSessions() {
    const folder = state.page === "sessions" && state.sessionList.scope === "project" ? state.sessionList.directory : undefined
    const reply = await input.send({ type: "session.list", limit: SESSION_PAGE, archived: true, hideEmpty: true, ...(folder ? { directory: folder, roots: false } : {}) })
    if (!reply.ok) fail(reply.error.message)
    else {
      replaceSessions(folder, (reply.result?.sessions as SessionSummary[] | undefined) ?? [])
      allLoaded = isWholeList(state.sessions)
    }
    // Metadata and message matches belong to the list just replaced: a filter still typed asks again.
    if (state.page === "sessions" && state.sessionList.filter) await searchSessions()
    requestFrame()
  }

  async function openSessions(archived = false) {
    state.renameFromChat = false
    await preload("sessions")
    state.page = "sessions"
    state.sessionList = createSessionListState(input.remote ? undefined : input.directory)
    if (archived) state.sessionList.archived = true
    requestFrame()
    await reloadSessions()
  }

  /** The open folder's list. A failed ask is left in `state.folderRetry` for the sidebar to run on its own backoff. */
  async function loadFolderList(): Promise<void> {
    const sessionId = state.sessionId
    const folder = input.directory
    state.folderRetry = undefined
    const reply = await input.send({ type: "session.list", limit: 50, archived: true, hideEmpty: true, ...(folder ? { directory: folder } : {}) })
    if (!reply.ok) return void (state.folderRetry = loadFolderList)
    if (sessionId !== state.sessionId) return
    replaceSessions(folder, (reply.result?.sessions as SessionSummary[] | undefined) ?? [])
    for (const listed of state.sessions) if (!state.agentTitles.get(listed.sessionId)?.trim()) state.agentTitles.set(listed.sessionId, listed.title)
    requestFrame()
  }

  /** The session's title for the top bar and the terminal title; later changes arrive with `session.activity`. */
  async function loadTitle(options: { detail?: Promise<import("@mendcode/client").CommandReply>; listed?: boolean } = {}) {
    const sessionId = state.sessionId
    // The parent a switch within one family already set (familyOf): the strip's list was asked for it, so it is not asked again.
    const assumedParent = state.sessionParentId
    /** The parent the folder's list gives; a sub-agent it does not hold keeps the one known so far until the detail answers. */
    const parentFromList = () => {
      const own = state.sessions.find((listed) => listed.sessionId === sessionId)
      if (own) state.sessionParentId = own.parentId
    }
    // A switch within the same folder to a session the list already holds: the list is current (activity pushes keep it so), so it is
    // not read again on every switch.
    if (!options.listed) {
      await loadFolderList()
      if (sessionId !== state.sessionId) return
    }
    parentFromList()
    // A chat of another folder is known as a hub's only once its folder's list is in: its background work is asked then.
    void actions.agentShellsForChat()
    const detail = await (options.detail ?? input.send({ type: "session.get", sessionId }))
    if (sessionId !== state.sessionId) return
    if (detail.ok && detail.result?.session) state.sessionParentId = (detail.result.session as import("@mendcode/protocol").SessionDetail).parentId
    // The strip lists the parent's sub-agents once this session is known to be one (and its own again if the parent assumed was wrong).
    if (state.sessionParentId !== assumedParent) void refreshLiveTasks(ctx)
    void acquireBackgroundWriter(sessionId)
    requestFrame()
  }

  /** Read from .git/HEAD by the daemon: on start and after each turn, never on a timer. */
  async function loadBranch() {
    if (!input.directory) return
    const reply = await input.send({ type: "git.branch", directory: input.directory })
    const before = state.gitBranch ?? ""
    state.gitBranch = reply.ok && typeof reply.result?.branch === "string" ? reply.result.branch : ""
    // A frame only when what is drawn changes: no branch draws as an unknown one, so an empty reply schedules nothing.
    if (state.gitBranch !== before) requestFrame()
  }

  return { releaseBackgroundWriter, navigateMessage, renameSession, forkSession, rewind, jumpTo, forkAt, forkCommand, mergeFork, switchSession, changeSession, searchSessionContent, searchSessions, findSessions, reloadSessions, openSessions, loadTitle, loadBranch, recoverMissingSession, verifySession }
}
