import type { createSession } from "./session"
import { inProject } from "../../view/project-scope"
import type { createLoops } from "./loops"
import type { createWorkflows } from "./workflows"
import type { createChanges } from "./changes"
import type { createMemory } from "./memory"
import type { createSecrets } from "./secrets"
import type { createAgents } from "./agents"
import { loadReviewActivity, preload } from "../lazy-pages"
import { sidebarVisible } from "../../view/sidebar"
import { withPushedDraft } from "../../view/session-label"
import { activityState, createActivityMemory, mergeActivity } from "../../view/session-activity"
import { normalizeTuiProfile, panelStarted } from "../../view/tui-profile"
import { resolvePanel } from "../../view/sidebar-spec"
import { profilePanel } from "./session-look"
import { earlyResets, type FooterSegment } from "@mendcode/protocol/wire"
import { createThresholds } from "../../view/threshold-notices"
import { memoryToast } from "../../view/memory-notice"
import type { Settings, GlobalEvent, PermissionMode } from "@mendcode/protocol"
import { planModeNotice, planModelId } from "../../view/plan-mode-notice"
import { goalPromptAfter } from "../../view/goal"
import type { AppContext } from "./context"
import { noteAgentParent } from "./agent-parents"
import { followPet } from "./pet-follow"
import { newItems } from "../../view/transcript"
import { refreshLiveTasks } from "./live-tasks"
import { paced } from "./paced"
import { configureKeyLabels } from "../key-labels"
import { keyboardWanted } from "../keyboard-protocol"
import { childNoticeToast } from "../../view/child-done"

/** Sessions the list keeps from activity pushes; a long-running terminal does not hold every session other terminals made. */
const PUSHED_SESSIONS_MAX = 500

export function createEvents(ctx: AppContext, actions: {
  /** Asks the daemon which models and agent the session runs now (plan mode changes both). */
  loadEffectiveModel(): Promise<void>
  loadTasks(): Promise<void>
  /** Draws the open /tree again (a sub-agent changed), keeping the selected row. */
  reloadTree(): Promise<void>
  loadBackgroundSessions(): Promise<void>
  /** The queue changed (this terminal or another): the open /queue page reads it again. */
  noteQueue(): void
  /** The live level and words of this terminal's on-device dictation. */
  voiceLive(update: { level?: number; text?: string }): void
  /** The open file may have changed on disk (a tool finished, a turn ended): the viewer asks the daemon whether it did. */
  noteFileMaybeChanged(): void
  /** The daemon's answer to whether this chat has a Blueprint draft open. */
  draftOpen(): Promise<boolean>
  /** A `blueprint` call ended: the panel reads the document again (ui/app/blueprint-slot.ts). */
  noteBlueprint(event: import("@mendcode/protocol").SessionEvent | { type: "settings.changed" }): void
  noteMessageRevision(event: import("@mendcode/protocol").MessageRevision): void
  noteAudio(event: Parameters<AppContext["state"]["transcript"]["apply"]>[0]): void
  peerCommandsChanged: (source: import("@mendcode/protocol").SessionId, target: import("@mendcode/protocol").SessionId) => void
  reloadExtensions: (revision: number) => Promise<void>
  /** Runs the command an actionable notice names (a slash command, `page:`, `modal:` or `action:`); only ever called from the user's key or click. */
  runNotice: (command: string) => void
  /** A turn of this session ended: a `/reload` or `/restart` that waited for it runs. */
  noteTurnEnded: () => void
  /** A turn started or ended under a reader following the bottom: the history far above is let go (paging.ts). */
  releaseFar: () => void
  /** The agent's `session_open` asked for this session: the same switch as choosing it in /sessions. */
  openSession: (sessionId: import("@mendcode/protocol").SessionId) => Promise<void>

  chatWidth: () => number
  noteSecretMarkers: ReturnType<typeof createSecrets>["noteSecretMarkers"]
  loadPage: (name: Parameters<typeof preload>[0] | undefined) => Promise<void>
  ringTurnBell: (event: { type: string; at: number; kind?: string; title?: string }) => void
  /** Live session events keep the idle clock and the last turn end for the return prompts. */
  noteReturn: (event: { type: string }) => void
  footerSegments: () => readonly FooterSegment[]
  loadBranch: ReturnType<typeof createSession>["loadBranch"]
  noteReview: ReturnType<typeof createChanges>["noteReview"]
  loadDiffTotals: ReturnType<typeof createChanges>["loadDiffTotals"]
  loadSidebarMcp: () => Promise<void>
  noteActivity: ReturnType<typeof createAgents>["noteActivity"]
  loadMcps: ReturnType<typeof createAgents>["loadMcps"]
  loadAgentShells: ReturnType<typeof createAgents>["loadAgentShells"]
  loadMemories: ReturnType<typeof createMemory>["loadMemories"]
  loadMemoryGraph: ReturnType<typeof createMemory>["loadMemoryGraph"]
  noteLoop: ReturnType<typeof createLoops>["noteLoop"]
  noteWorkflow: ReturnType<typeof createWorkflows>["noteWorkflow"]
  loadMemoryCategories: ReturnType<typeof createMemory>["loadMemoryCategories"]
  applySettings: (settings: Settings) => void
  loadDreamReport: ReturnType<typeof createMemory>["loadDreamReport"]
  loadEvolution: ReturnType<typeof createMemory>["loadEvolution"]
}) {
  const { input, state, say, fail, requestFrame, view, quotas, codegraph } = ctx
  const { chatWidth, noteSecretMarkers, loadPage, ringTurnBell, footerSegments, loadBranch, loadDiffTotals, loadSidebarMcp, noteActivity, loadAgentShells, loadMcps, loadMemories, loadMemoryGraph, noteLoop, noteWorkflow, loadMemoryCategories, applySettings, loadDreamReport, loadEvolution } = actions

  const thresholds = createThresholds()
  /** The new-model notices this terminal already showed. */
  const modelNotices = new Set<string>()
  /** Sub-agents at work change their lists many times a second: the strip and the jobs count are asked again at a bounded pace. */
  const askLiveTasks = paced(() => void refreshLiveTasks(ctx), undefined, undefined, 100)
  const askTaskPage = paced(() => { if (state.page === "tasks") void actions.loadTasks() }, undefined, undefined, 100)
  const askAgentShells = paced(() => void loadAgentShells().then(requestFrame))
  /** Memories whose save just toasted, by id: their follow-up `updated` event stays quiet. */
  const savedToasts = new Map<string, number>()
  /** The memory toast on screen, so the transcript row for the same write (it arrives a moment later) can replace it. */
  let shownMemoryToast: { memoryId: string; toast: unknown } | undefined
  /** A session the agent's `session_open` named in this turn: the terminal switches to it when the turn ends, so the turn finishes where it ran. */
  let openAfterTurn: { from: string; to: import("@mendcode/protocol").SessionId } | undefined

  /** Entering plan mode says who plans and that nothing changes before the review; leaving it says what runs now (the models are asked again first). */
  function announcePlanMode(from: PermissionMode, to: PermissionMode) {
    if ((from === "plan") === (to === "plan")) return
    if (to === "plan") state.modeBeforePlan = { sessionId: state.sessionId, mode: from }
    const notice = () => planModeNotice({ from, to, report: state.modelReport, planModel: planModelId(state.modelReport, state.effectiveModel?.model), buildModel: state.effectiveModel?.model, agent: state.agentReport?.current })
    // A Blueprint draft put the chat there: its panel says so, and there is no plan to review.
    void Promise.all([to === "plan" ? actions.draftOpen() : false, actions.loadEffectiveModel()]).then(([draft]) => { if (!draft && (to !== "plan" || state.transcript.permissionMode === "plan")) say(notice()!, "info"); requestFrame() })
  }

  function onEvent(event: Parameters<typeof state.transcript.apply>[0]) {
    if (event.sessionId !== state.sessionId) return
    // Until the opening window lands, live events wait: applied first they would raise the transcript's cursor past the window and drop it.
    if (state.paging && !state.paging.ready && state.paging.loading) { state.paging.held.push(event); return }
    state.lastEventAt = ctx.now()
    const following = view.get(state.sessionId).follow
    // The growth only matters to a reader who left the bottom (`onGrowth` ignores it otherwise), and no event leaves the bottom for the reader,
    // so for a follower it costs no layout here: the next frame lays out once whatever all the events before it changed.
    const measured = !following
    const before = measured ? state.transcript.totalLines(chatWidth()) : 0
    const blocksBefore = measured ? state.transcript.visibleCount : 0
    const windowTop = state.transcript.olderBlocks
    state.turnState.apply(event)
    state.compactionFacts.apply(event)
    const permissionBefore = state.transcript.permissionMode
    state.transcript.apply(event)
    state.transcript.replan()
    if (event.type === "session.permission") {
      announcePlanMode(permissionBefore, event.mode)
      // The mode shown is the one the chat's host reports back, so a change made here, on another terminal or by the host is said once it took effect.
      if (event.mode !== permissionBefore && (event.mode === "plan") === (permissionBefore === "plan")) say(`permission: ${event.mode}`, "info")
    }
    if (event.type === "item.completed" && event.meta?.memorySaved === true && event.meta.memoryId === shownMemoryToast?.memoryId && ctx.toasts.current === shownMemoryToast?.toast) ctx.toasts.dismiss()
    if (event.type === "session.workspace.changed") {
      input.directory = event.directory
      state.gitBranch = undefined
      state.branchRequested = false
      state.sessions = state.sessions.map((session) => session.sessionId === event.sessionId ? { ...session, directory: event.directory } : session)
      void loadBranch()
      void loadDiffTotals()
      void loadSidebarMcp()
    }
    if (event.type === "message.revised") actions.noteMessageRevision(event)
    if (state.clearPending && event.type === "item.started" && event.kind === "user_message") {
      state.clearFrom = event.itemId
      state.clearPending = false
    }
    // A reader scrolled up keeps the window's top where it was, so new blocks cannot push their position off.
    if (!following) state.transcript.pinWindow(windowTop)
    // Extensions listening to the stats hear about a call or a compaction when it lands, with no surface needing to draw it.
    if ((event.type === "usage.recorded" || event.type === "compaction.updated") && ctx.stats.listeners > 0) ctx.stats.read()
    if (event.type === "turn.started") state.rewindCard = undefined
    if (event.type === "goal.changed" && !state.goalPrompt) state.goalPrompt = goalPromptAfter(event)
    if (event.type === "item.completed" && event.status === "ok" && typeof event.meta?.openSession === "string" && event.meta.openSession.startsWith("ses_")) openAfterTurn = { from: event.sessionId, to: event.meta.openSession as import("@mendcode/protocol").SessionId }
    if (["turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed"].includes(event.type)) {
      state.mflowWait = undefined
      actions.noteTurnEnded()
      const open = openAfterTurn?.from === event.sessionId ? openAfterTurn.to : undefined
      openAfterTurn = undefined
      if (open) void actions.openSession(open).then(requestFrame)
    }
    noteSecretMarkers(event)
    followPet(state)
    // Approvals draw a diff: load its module when a turn starts so it is ready by the first request.
    if (event.type === "turn.started" || event.type === "server.request") void loadPage("approval").then(() => requestFrame())
    if (event.type === "server.request" && event.planReview) void loadPage("plan-review").then(() => requestFrame())
    actions.noteBlueprint(event)
    ringTurnBell(event)
    if (state.fileViewer && (event.type === "item.completed" || event.type === "turn.completed")) actions.noteFileMaybeChanged()
    if (event.type === "queue.changed" || event.type === "foreground.state") actions.noteQueue()
    actions.noteReturn(event)
    actions.noteAudio(event)
    if (event.type === "turn.completed") {
      if (state.statusLoaded) void loadAgentShells()
      if (footerSegments().includes("branch")) void loadBranch()
      void loadDiffTotals()
      if (state.sidebarMcpAsked) void loadSidebarMcp()
    }
    // A finished background task arrives as a system notice message: say so in a toast, like v1.
    // A sub-agent's end is said by who ended and how: the daemon's notice is written for the model.
    if (event.type === "queue.added" && event.notice) say((childNoticeToast(event.text) ?? event.text.split("\n")[0]!).slice(0, 200), "info")
    // A /compact that did nothing says why; with no card in the transcript it would otherwise just vanish.
    if (event.type === "compaction.updated" && event.state === "skipped" && event.reason === "manual") say(event.note ?? "Nothing to compact", "info")
    if (measured) view.onGrowth(state.sessionId, state.transcript.totalLines(chatWidth()) - before, newItems(state.transcript.blocks(), blocksBefore))
    // After the growth is counted: a release shortens the transcript above the reader, which is no growth to follow.
    if (following && (event.type === "turn.started" || event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted" || event.type === "turn.failed")) actions.releaseFar()
    requestFrame()
  }

  /** The open session's ancestors as `task.changed` named them (and its own parent), the session itself first. */
  function openLineage(): Set<string> {
    const lineage = new Set<string>([state.sessionId])
    let at = state.sessionParentId ?? state.agentParents.get(state.sessionId)
    while (at && !lineage.has(at)) {
      lineage.add(at)
      at = state.agentParents.get(at)
    }
    return lineage
  }

  /** Whether a sub-agent of `parentId` belongs to the open session's tree: its parent is the open session, one of its ancestors, or below one. */
  function inOpenTree(parentId: string): boolean {
    const lineage = openLineage()
    const seen = new Set<string>()
    for (let at: string | undefined = parentId; at && !seen.has(at); at = state.agentParents.get(at)) {
      if (lineage.has(at)) return true
      seen.add(at)
    }
    return false
  }

  /** What each session's last activity push showed, so a push that moved only its clock draws nothing. */
  const activityMemory = createActivityMemory()
  /** Each session's last pushed state, so the list of background work is asked again only when one starts, rests or pauses. */
  const stateMemory = createActivityMemory(500, activityState)

  function onGlobal(event: GlobalEvent) {
    if (event.type === "mflow.waiting") {
      if (event.sessionId !== state.sessionId) return
      state.mflowWait = event.file !== null && event.deadlineAt !== null ? { file: event.file, deadlineAt: event.deadlineAt } : undefined
      requestFrame()
      return
    }
    if (event.type === "review.changed") return actions.noteReview(event)
    // The PR reviews running now, whole: the watching session draws their steps and the footer of any other session names them.
    if (event.type === "pr.review.activity") {
      state.reviewActivity = event.jobs
      if (event.jobs.length) void loadReviewActivity().then(requestFrame, () => undefined)
      requestFrame()
      return
    }
    if (event.type === "host.load") {
      state.hostLoad = event.kinds.length ? event : undefined
      requestFrame()
      return
    }
    // The code graph's counts for one project directory: kept for the footer's `codegraph` segment, which reads them only when it draws.
    if (event.type === "codegraph.status") {
      if (event.state === "none") codegraph.delete(event.directory)
      else codegraph.set(event.directory, event)
      requestFrame()
      return
    }
    // A summary written ahead: the context figure of that session's footer and status line says it is being written or ready.
    if (event.type === "compaction.ahead") {
      if (event.state === "none") state.aheadStates.delete(event.sessionId)
      else state.aheadStates.set(event.sessionId, event.state)
      return requestFrame()
    }
    // `api.toast` from a daemon extension: the toast line only. The prompt, its focus and the transcript are untouched, and nothing reaches the model.
    if (event.type === "children.waiting") {
      const before = state.childWaiting.get(event.launcher)
      if (event.total) state.childWaiting.set(event.launcher, { launcherTitle: event.launcherTitle, total: event.total, children: event.children })
      else state.childWaiting.delete(event.launcher)
      // The terminal that has the launcher open shows the card itself; any other says who waits and where to answer.
      const fresh = event.children.filter((child) => !before?.children.some((known) => known.sessionId === child.sessionId))
      if (fresh.length && event.launcher !== state.sessionId) {
        const who = fresh.length === 1 ? `"${fresh[0]!.title}"` : `${fresh.length} child sessions`
        say(`${who} from "${event.launcherTitle || event.launcher}" ${fresh.length === 1 ? "waits" : "wait"} for approval`, "warning", { hint: "/approvals", oneLine: true, ms: 12_000 })
      }
      return requestFrame()
    }
    if (event.type === "extension.feedback") {
      // The daemon says a new model when it finds it and again when a terminal next lists the models: a terminal that heard it once stays quiet.
      if (event.extension === "models") {
        if (modelNotices.has(event.text)) return
        modelNotices.add(event.text)
      }
      const command = event.action?.command
      return say(`${event.extension}: ${event.text}`, event.level, command ? { action: { label: event.action!.label, run: () => actions.runNotice(command) } } : {})
    }
    if (event.type === "extensions.changed") {
      void actions.reloadExtensions(event.revision)
      return
    }
    if (event.type === "tui.changed") {
      // The stored profile changed (customize_ui): only the keys that differ from the stored copy are new, so a profile's layer
      // keeps every other key it holds instead of seeing them all as the user's.
      const stored = panelStarted(normalizeTuiProfile(event.profile)), before = state.profileBase as Record<string, unknown>
      const changed = Object.fromEntries(Object.entries(stored).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])))
      state.profileBase = stored
      state.tuiProfile = normalizeTuiProfile({ ...state.tuiProfile, ...changed })
      configureKeyLabels({ setting: state.tuiProfile.altLabel })
      input.screen.setKeyboard?.(keyboardWanted(state.tuiProfile.keyProtocol, input.platform))
      applySettings(state.settingsNow)
      requestFrame()
      return
    }
    if (event.type === "voice.live") {
      actions.voiceLive({ ...(event.level !== undefined ? { level: event.level } : {}), ...(event.text !== undefined ? { text: event.text } : {}) })
      return
    }
    if (event.type === "aside.changed") {
      const chat = state.sideChats.get(event.sessionId)
      if (chat) chat.thread = event.thread
      return requestFrame()
    }
    if (event.type === "quick.reply") {
      state.quickReplies.add(event)
      state.transcript.quickReplied()
      return event.sessionId === state.sessionId ? requestFrame() : undefined
    }
    if (event.type === "sidebar.changed") {
      if (event.directory && event.directory !== input.directory) return
      const directory = input.directory ?? process.cwd()
      void input.send({ type: "sidebar.get", directory }).then((reply) => {
        if (directory !== (input.directory ?? process.cwd())) return
        if (reply.ok) {
          // The panel's file changed: a session that chose its own cards keeps them, and the bar opens only where a turn is running
          // (the agent that built it is working there); every other terminal keeps it as shown or hidden.
          const own = state.sessionLook.get(state.sessionId)
          state.panelSpec = (reply.result?.widgets ?? []) as typeof state.tuiProfile.sidebarWidgets
          state.panelSpecDirectory = directory
          if (own?.sidebarWidgets) return
          // A preset the session chose follows the profile's version of it: editing the custom galaxy changes the session's galaxy too.
          const widgets = own?.panelPreset ? resolvePanel(own.panelPreset, profilePanel(state)).widgets : state.panelSpec
          const working = state.transcript.foreground !== "idle"
          state.tuiProfile = { ...state.tuiProfile, sidebarWidgets: widgets, ...(working && widgets.length ? { rightSidebar: true } : {}) }
          state.rightScroll = 0
          requestFrame()
        }
      })
      return
    }
    if (event.type === "mcp.changed") {
      if (event.directory !== input.directory) return
      if (state.page === "mcps" || state.page === "status") void loadMcps()
      if (state.sidebarMcpAsked) void loadSidebarMcp()
      return
    }
    if (event.type === "usage.today") {
      state.todayUsage = { tokens: event.tokens, calls: event.calls, ...(event.costMicros ? { costMicros: event.costMicros } : {}) }
      return requestFrame()
    }
    // A running count from an engine that records its usage later: the activity line only, and only for the open session's turn.
    if (event.type === "turn.tokens") {
      if (event.sessionId === state.sessionId && state.turnState.noteLive(event)) requestFrame()
      return
    }
    if (event.type === "agent-commands.changed") return actions.peerCommandsChanged(event.sourceSessionId, event.targetSessionId)
    if (event.type === "task.changed") {
      noteAgentParent(state, event.sessionId, event.parentId)
      followPet(state)
      if (state.page === "tasks" && event.parentId === state.sessionId) askTaskPage()
      if (event.parentId === state.sessionId || event.parentId === state.sessionParentId) askLiveTasks()
      if (state.page === "agents") void actions.loadBackgroundSessions()
      if (state.page === "tree") void actions.reloadTree()
      // The agents card draws the open session's tree: a sub-agent of another session's work asks for nothing and draws nothing.
      if (inOpenTree(event.parentId)) state.sidebarTreeRev++
      else if (state.page !== "tree" && state.page !== "agents" && state.page !== "tasks") return
      requestFrame()
      return
    }
    if (event.type === "session.background.changed") {
      if (state.page === "agents") void actions.loadBackgroundSessions()
      // An engine's own background tasks (Claude Code's) come and go with this event: the jobs count follows them.
      askAgentShells()
      return
    }
    if (event.type === "session.removed") {
      // Deleted in another terminal (this one's own delete reloads the list): the row goes from every list, with no request.
      const id = event.sessionId
      state.sessions = state.sessions.filter((session) => session.sessionId !== id)
      state.paletteSessions = state.paletteSessions.filter((session) => session.sessionId !== id)
      // /sessions merges its search results back into the list: a deleted chat must not stay selectable there.
      if (state.sessionList.found) state.sessionList.found = state.sessionList.found.filter((session) => session.sessionId !== id)
      state.agentSessions.delete(id)
      state.sidebarBots?.onRemoved(id)
      state.homeBots?.onRemoved(id)
      requestFrame()
      return
    }
    if (event.type === "session.activity") {
      // Most pushes of a working session move only its clock and current tool: no frame and no request of their own.
      const shows = activityMemory.changed(event)
      const moved = stateMemory.changed(event)
      noteActivity(event)
      // A background sub-agent's card in the chat counts its tool calls as it works: the list is asked again, at the bounded pace, while it does.
      if (event.sessionId !== state.sessionId && state.liveTasks?.some((task) => task.taskId === event.sessionId && task.background && task.parentId === state.sessionId && task.state === "running")) askLiveTasks()
      // A sub-agent of the open session started or stopped working: the pet's `agents` state follows it.
      if (event.sessionId !== state.sessionId) followPet(state)
      // Background work starts and ends with a change of state: the list of it is asked again then, not on every tool of every session
      // (its own changes arrive as `session.background.changed`).
      if ((shows || state.page === "agents") && (state.statusLoaded || state.page === "agents" || (state.page === "chat" && (state.dockOpen || state.tuiProfile.rightSidebar && state.tuiProfile.sidebarWidgets.some((widget) => widget.type === "jobs"))))) {
        if (moved || state.page === "agents") void loadAgentShells()
        requestFrame()
      }
      const { sessionId: id, title } = event
      // Bots on or every project listed: that list follows the same push (before this terminal's own list takes it, so a new session is still new to it), with no request.
      state.sidebarBots?.onActivity(event)
      state.homeBots?.onActivity(event)
      // Another chat of yours, here or on a hub, starts to wait for you: one notice that opens it. A sub-agent's is the card of its parent.
      if (event.state === "waiting_approval" && id !== state.sessionId && !event.parentId && event.archivedAt == null && !state.sessions.some((session) => session.sessionId === id && (session.state === "waiting_approval" || session.parentId))) {
        const what = event.pendingKind === "question" ? "asks you something" : event.pendingKind === "plan" ? "has a plan to review" : "waits for approval"
        say(`"${title || "Untitled session"}" ${what}`, "warning", { action: { label: "open", run: () => void actions.openSession(id).then(requestFrame) }, oneLine: true, ms: 12_000 })
      }
      // Sessions pushed by other terminals join at the top; past the cap the oldest go (the open one stays), and /sessions reads the rest again.
      state.sessions = mergeActivity(state.sessions, event, { cap: PUSHED_SESSIONS_MAX, keep: state.sessionId })
      // The open chat's hub went away while `/restart` or `/reload` waited for its turn: that turn is stale, so the wait ends.
      if (id === state.sessionId && event.hubAway !== undefined && state.waitingFor) actions.noteTurnEnded()
      state.paletteSessions = state.paletteSessions.map((session) => (session.sessionId === id ? withPushedDraft({ ...session, title }, event.draft) : session))
      if (state.page === "sessions" || state.page === "chat" && shows && (state.sidebarBots?.live() === true || sidebarVisible({ mode: state.tuiProfile.sidebar, width: input.screen.size.width, minimal: state.mode === "minimal" }))) requestFrame()
      return
    }
    if (event.type === "memory.changed") {
      const toast = memoryToast(event)
      // A write that adds details right after saving (a proposal's metadata) is one save, not two toasts.
      const savedAt = savedToasts.get(event.memoryId)
      // The write is in the transcript on screen when this session's own memory tool is running: its row is the notice, so no toast.
      const rowFollows = state.page === "chat" && state.transcript.blocks().some((block) => block.meta?.memoryId === event.memoryId || block.kind === "tool_call" && block.status === "running" && /^(memory|memory_graph|remember)\b/.test(block.title ?? ""))
      if (toast && !rowFollows && !(event.change === "updated" && savedAt !== undefined && ctx.now() - savedAt < 3_000)) {
        if (event.change === "added") savedToasts.set(event.memoryId, ctx.now())
        if (savedToasts.size > 50) savedToasts.delete(savedToasts.keys().next().value!)
        say(toast.message, toast.variant, { title: toast.title, ...(toast.hint ? { hint: toast.hint } : {}), oneLine: true })
        shownMemoryToast = { memoryId: event.memoryId, toast: ctx.toasts.current }
      }
      if (state.page === "memory") void loadMemories()
      if (state.page === "memory" && state.memoryState.tab === "graph") void loadMemoryGraph()
      return requestFrame()
    }
    if (event.type === "loop.changed") {
      noteLoop(event.loop, event.deleted === true)
      if (event.loop.state === "completed" && !event.deleted) state.pet?.cheer("jumping")
      if (state.page !== "loops" || !state.loopsLoaded) return requestFrame()
      if (state.loopsState.scope === "project" && event.loop.directory !== input.directory) return
      const known = state.loops.some((loop) => loop.loopId === event.loop.loopId)
      state.loops = event.deleted
        ? state.loops.filter((loop) => loop.loopId !== event.loop.loopId)
        : known
          ? state.loops.map((loop) => (loop.loopId === event.loop.loopId ? event.loop : loop))
          : [event.loop, ...state.loops]
      return requestFrame()
    }
    if (event.type === "workflow.changed") {
      const run = event.workflow
      noteWorkflow(run, event.deleted === true)
      if (run.state === "completed" && !event.deleted) state.pet?.cheer("jumping")
      // The lists the page draws before the daemon answers follow the live updates too, or a reopened page would show the older runs.
      for (const scope of ["project", "all"] as const) {
        const seen = state.workflowsSeen[scope]
        if (!seen || scope === "project" && !inProject(run.directory, input.directory)) continue
        state.workflowsSeen[scope] = event.deleted ? seen.filter((entry) => entry.workflowId !== run.workflowId) : seen.some((entry) => entry.workflowId === run.workflowId) ? seen.map((entry) => (entry.workflowId === run.workflowId ? run : entry)) : [run, ...seen]
      }
      if (state.page !== "workflows" || !state.workflowsLoaded) return requestFrame()
      if (state.workflowsState.scope === "project" && !inProject(run.directory, input.directory)) return
      const known = state.workflows.some((entry) => entry.workflowId === run.workflowId)
      state.workflows = event.deleted ? state.workflows.filter((entry) => entry.workflowId !== run.workflowId) : known ? state.workflows.map((entry) => (entry.workflowId === run.workflowId ? run : entry)) : [run, ...state.workflows]
      return requestFrame()
    }
    if (event.type === "status.line") {
      if (event.directory !== input.directory) return
      state.statusLine = { left: event.left, right: event.right, ...(event.leftRows ? { leftRows: event.leftRows } : {}), ...(event.rightRows ? { rightRows: event.rightRows } : {}) }
      // A script that could not run is reported once, not on every push.
      const problem = event.problems[0] ?? ""
      if (problem && problem !== state.statusProblem) state.notice = problem
      state.statusProblem = problem
      return requestFrame()
    }
    if (event.type === "settings.changed") {
      if (state.page === "memory" && state.memoryState.tab === "policies") void loadMemoryCategories()
      applySettings(event.settings as Settings)
      return actions.noteBlueprint(event)
    }
    if (event.type === "release.available") {
      say(event.installed ? `Updated to ${event.version} · restart MendCode` : `Update ${event.version} · ${event.channel} · /release-channel`, "info")
      state.updateAvailable = { version: event.version, installed: event.installed === true }
      if (state.releaseReport) state.releaseReport = { ...state.releaseReport, latest: event.version, status: event.installed ? "installed" : "update-available" }
      return requestFrame()
    }
    if (event.type === "dream.changed") {
      if (event.run.directory !== (state.page === "memory" ? state.memoryState.workspace.root ?? input.directory : input.directory)) return
      if (state.dreamRuns) state.dreamRuns = [event.run, ...state.dreamRuns.filter((run) => run.runId !== event.run.runId)].sort((a, b) => b.startedAt - a.startedAt || b.runId - a.runId)
      if (event.run.status === "running") return requestFrame()
      if (state.page === "memory" && state.memoryState.tab === "dream") void loadDreamReport()
      if (state.page === "memory" && state.memoryState.tab === "evolution") void loadEvolution()
      const { status, proposed, error, notes } = event.run
      if (status === "done") say(proposed ? `dream: ${proposed} proposal${proposed === 1 ? "" : "s"} · /memory to review` : "dream: nothing new to remember", "success")
      else if (status === "skipped") say(`dream skipped: ${notes ?? ""}`, "warning")
      else fail(`dream failed: ${error ?? ""}`)
      return requestFrame()
    }
    if (event.type !== "quota.snapshot") return
    // A window the provider reset before its time (a bonus or "reset now" it granted) is said at once, and marked for a few minutes.
    const previous = quotas.get(event.provider)
    const reset = earlyResets(previous, event)
    const resetAt = reset.length ? ctx.now() : previous?.earlyResetAt
    quotas.set(event.provider, resetAt !== undefined ? { ...event, earlyResetAt: resetAt } : event)
    if (reset.length) say(`${event.provider} quota reset early (${reset.join(", ")}): usage starts over`, "success")
    // A reached limit explains why the next turn fails, so it is said even with the notices off; the percentages are not.
    for (const notice of thresholds.quota(event, ctx.now())) if (state.tuiProfile.usageNotices || notice.tone === "error") say(notice.text, notice.tone)
    if (state.usageReport) state.usageReport = { ...state.usageReport, quotas: [...quotas.values()] }
    requestFrame()
  }

  return { onEvent, onGlobal }
}
