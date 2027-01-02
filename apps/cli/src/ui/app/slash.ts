import type { createSession } from "./session"
import { hubNote } from "../../view/hub-notes"
import { portsFor } from "./ports-lazy"
import type { createTranscriptActions } from "./transcript-actions"
import type { createScratch } from "./scratch"
import { runBacklogCommand } from "./backlog"
import type { createGoal } from "./goal"
import type { createUsageLimit } from "./usage-limit"
import type { createDaemon } from "./daemon"
import type { createPrWatchCommand } from "./pr-watch"
import type { createPrompt } from "./prompt"
import type { createPets } from "./pets"
import type { createLoops } from "./loops"
import type { createWorkflows } from "./workflows"
import type { createPermissions } from "./permissions"
import type { createDiagram } from "./diagram"
import type { createAside } from "./aside"
import type { createSetup } from "./setup"
import type { createAgentPicker } from "./agent-picker"
import type { createModel } from "./model"
import type { createProviders } from "./providers"
import type { createContext, AppContext } from "./context"
import type { createUsage } from "./usage"
import type { createChanges } from "./changes"
import type { createMemory } from "./memory"
import type { createSecrets } from "./secrets"
import type { createStorage } from "./storage"
import type { createAgents } from "./agents"
import type { createStatus } from "./status"
import type { createHooks } from "./hooks"
import { featureOn, TIMESTAMP_PLACES } from "@mendcode/protocol/wire"
import { BREAKPOINTS } from "../breakpoints"
import { relaunchMessage, relaunchTargets } from "../../view/relaunch"
import { sidebarVisible } from "../../view/sidebar"
import { createChangesPageState, createLoopsPageState, createMcpsPageState, createMemoryPageState, createStoragePageState, createToolsPageState, createUsagePageState, preload, createAgentsPageState, slashPage, createPackagesPageState, createCustomizePageState, createSettingsPageState, createStatusPageState, createExtensionsPageState, createProvidersPageState, createSecretsPageState } from "../lazy-pages"
import { readReviewComments } from "../../view/review-comments"
import type { createThemePicker } from "./theme-picker"
import type { FooterSegment } from "@mendcode/protocol/wire"
import type { PermissionMode, SessionId } from "@mendcode/protocol"
import { parseFooterCommand } from "../../view/footer"
import { footerRowsOf, parseFooterRowsCommand } from "../../view/footer-rows"
import { parseFooterPackCommand } from "../../view/footer-pack"
import { parseActivityCommand } from "../../view/activity-status"
import { parseSlash } from "../../view/commands"
import { startNewChatPanel } from "./session-look"
import { normalizeHomeMascot, SIDEBAR_MODES, type SidebarMode, type TuiProfile } from "../../view/tui-profile"
import { PRESENTATION_MODES, type PresentationMode } from "../../view/transcript"
import { SELECTABLE_PERMISSION_MODES } from "./constants"
import { keyText } from "../key-labels"
import { botsShown } from "./bots-gate"
import { customizeRow } from "../lazy-pages"

export function createSlash(ctx: AppContext, actions: {
  openGit(args: string): Promise<void>
  openEnvironment(privacy?: boolean): Promise<void>
  recordSlash?: (name: string) => void
  openFind(query?: string): void
  openTasks(): Promise<void>
  openPs(): Promise<void>
  releaseBackgroundWriter(): Promise<void>
  queueCommand(args: string): Promise<void>
  openMarketplace(sourceId?: string): Promise<void>
  openAssets(): Promise<void>
  openCompaction(): Promise<void>
  openPromptMode(args?: string): Promise<void>
  loadPromptMode(): Promise<void>
  openKeymap(): Promise<void>
  openTerminalSetup(): Promise<void>
  openTutorial(args?: string): Promise<void>
  doctorCommand(): Promise<void>
  diagnosticsCommand(text: string): Promise<boolean>
  worktreesCommand(text: string): Promise<boolean>
  /** `git.newSessionWorktree`: moves a session just created into a fresh workspace; a line saying why it stayed in the project, or undefined. */
  placeNewSession(sessionId: SessionId): Promise<string | undefined>
  compoundCommand(text: string): Promise<boolean>
  aiConfigCommand(args: string): Promise<void>
  releaseCommand(text: string): Promise<boolean>
  tsmCommand(text: string): Promise<boolean>
  mflowCommand(text: string): Promise<boolean>
  consoleCommand(text: string): Promise<boolean>
  quickCommand(text: string): Promise<boolean>
  importCommand(text: string): Promise<boolean>
  shareStaticCommand(text: string): Promise<boolean>
  sandboxCommand(text: string): Promise<boolean>
  addDirCommand(text: string): Promise<boolean>
  remoteControlCommand(text: string): Promise<boolean>
  voiceCommand(text: string): Promise<boolean>
  composer: ReturnType<typeof import("./composer-recovery").createComposerRecovery>
  openAcp:() => Promise<void>
  ideCommand(args: string): Promise<void>
  setSidebar: (next: SidebarMode) => void
  footerSegments: () => readonly FooterSegment[]
  footerIsOwn: () => boolean
  refreshThemes: () => void
  switchSession: ReturnType<typeof createSession>["switchSession"]
  openSessions: ReturnType<typeof createSession>["openSessions"]
  attachPasted: ReturnType<typeof createPrompt>["attachPasted"]
  fileOpen: ReturnType<typeof import("./file-open").createFileOpen>
  openPlanReview: () => Promise<void>
  loadUsage: ReturnType<typeof createUsage>["loadUsage"]
  loadMemoryCategories: ReturnType<typeof createMemory>["loadMemoryCategories"]
  loadMemories: ReturnType<typeof createMemory>["loadMemories"]
  loadContext: ReturnType<typeof createContext>["loadContext"]
  contextWindowCommand: ReturnType<typeof createContext>["contextWindowCommand"]
  filesCommand: ReturnType<typeof createContext>["filesCommand"]
  loadSecrets: ReturnType<typeof createSecrets>["loadSecrets"]
  loadChanges: ReturnType<typeof createChanges>["loadChanges"]
  selectChangesSource: ReturnType<typeof createChanges>["selectChangesSource"]
  loadPetChoices: ReturnType<typeof createPets>["loadPetChoices"]
  petCommand: ReturnType<typeof createPets>["petCommand"]
  petNames: ReturnType<typeof createPets>["petNames"]
  loadStorage: ReturnType<typeof createStorage>["loadStorage"]
  peerCommand: (args: string) => Promise<void>
  controlSession: ReturnType<typeof createAgents>["controlSession"]
  loadAgents: ReturnType<typeof createAgents>["loadAgents"]
  authMcp: ReturnType<typeof createAgents>["authMcp"]
  loadMcps: ReturnType<typeof createAgents>["loadMcps"]
  loadTools: ReturnType<typeof createAgents>["loadTools"]
  loadPackages: ReturnType<typeof createAgents>["loadPackages"]
  openIntro: ReturnType<typeof createSetup>["openIntro"]
  openSetup: ReturnType<typeof createSetup>["openSetup"]
  loadStatus: ReturnType<typeof createStatus>["loadStatus"]
  loadExtensionsReport: ReturnType<typeof createStatus>["loadExtensionsReport"]
  openHooks: ReturnType<typeof createHooks>["openHooks"]
  trustCommand: ReturnType<typeof createHooks>["trustCommand"]
  agentCommand: ReturnType<typeof createAgentPicker>["agentCommand"]
  themeCommand: ReturnType<typeof createThemePicker>["themeCommand"]
  modelCommand: ReturnType<typeof createModel>["modelCommand"]
  openConnect: ReturnType<typeof createProviders>["openConnect"]
  loadProviders: ReturnType<typeof createProviders>["loadProviders"]
  loadLoops: ReturnType<typeof createLoops>["loadLoops"]
  createLoop: ReturnType<typeof createLoops>["createLoop"]
  goalCommand: ReturnType<typeof createGoal>["goalCommand"]
  limitCommand: ReturnType<typeof createUsageLimit>["limitCommand"]
  daemonCommand: ReturnType<typeof createDaemon>["daemonCommand"]
  whenIdle: ReturnType<typeof createDaemon>["whenIdle"]
  prCommand: ReturnType<typeof createPrWatchCommand>["prCommand"]
  openReviews(): Promise<void>
  openReviewJob(target: string): Promise<void>
  openWorkflows: ReturnType<typeof createWorkflows>["openWorkflows"]
  workflowCommand: ReturnType<typeof createWorkflows>["workflowCommand"]
  rightSidebarCommand: (args: string, panel?: boolean) => Promise<boolean>
  askAside: ReturnType<typeof createAside>["askAside"]
  openFetch: ReturnType<typeof createAside>["openFetch"]
  setPermission: (next: PermissionMode) => Promise<boolean>
  startDream: ReturnType<typeof createMemory>["startDream"]
  undoMemory: ReturnType<typeof createMemory>["undoMemory"]
  runStashCommand: ReturnType<typeof createPrompt>["runStashCommand"]
  openDrafts: ReturnType<typeof createPrompt>["openDrafts"]
  sessionNav: ReturnType<typeof import("./session-nav").createSessionNav>
  whatsNew: { command(args: string): Promise<void> }
  today: { command(args: string): Promise<void> }
  blueprints: { command(args: string): Promise<void> }
  sessionTree: ReturnType<typeof import("./session-tree").createSessionTree>
  copyAnswer: ReturnType<typeof createPrompt>["copyAnswer"]
  rewind: ReturnType<typeof createSession>["rewind"]
  openHistory(): Promise<void>
  openSkills(): Promise<void>
  openVariants(): Promise<void>
  editInExternalEditor(): Promise<void>
  renameSession(title: string): Promise<void>
  titleCommand(args: string): Promise<void>
  pinCommand(args: string): Promise<void>
  tuckCommand(args: string): Promise<void>
  snoozeCommand(args: string): Promise<void>
  prMetadata(args: string): Promise<boolean>
  fanoutCommand(args: string): Promise<void>
  forkCommand: ReturnType<typeof createSession>["forkCommand"]
  exportSession: ReturnType<typeof createTranscriptActions>["exportSession"]
  copyCommand: ReturnType<typeof createTranscriptActions>["copyCommand"]
  openMessageActions: ReturnType<typeof createTranscriptActions>["openMessageActions"]
  editScratch: ReturnType<typeof createScratch>["editScratch"]
  openPermissions: ReturnType<typeof createPermissions>["openPermissions"]
  approveRetry: ReturnType<typeof createPermissions>["approveRetry"]
  openDiagram: ReturnType<typeof createDiagram>["openDiagram"]
  setMode: (next: PresentationMode) => void
  changeProfile: (patch: Partial<TuiProfile>, options?: { session?: boolean; layer?: boolean }) => void
}) {
  const { input, state, now, editor, localDay, say, fail, requestFrame, setupChoice, drafts } = ctx
  const { openAcp, setSidebar, footerSegments, footerIsOwn, refreshThemes, switchSession, openSessions, attachPasted, loadUsage, loadMemoryCategories, loadMemories, loadContext, loadSecrets, loadChanges, loadPetChoices, loadStorage, loadAgents, loadMcps, authMcp, loadTools, loadPackages, openSetup, loadStatus, loadExtensionsReport, openHooks, trustCommand, agentCommand, themeCommand, modelCommand, openConnect, loadProviders, loadLoops, createLoop, goalCommand, limitCommand, openWorkflows, workflowCommand, askAside, openFetch, setPermission, startDream, undoMemory, runStashCommand, copyAnswer, rewind, forkCommand, exportSession, editScratch, openPermissions, approveRetry, openDiagram, setMode, changeProfile } = actions

  /** Opens a session `/new` or `/bg` just made: in a fresh workspace when `git.newSessionWorktree` is on, and a line when it could not be. */
  async function enterNewSession(sessionId: SessionId) {
    const stayed = await actions.placeNewSession(sessionId)
    await switchSession(sessionId)
    startNewChatPanel(ctx)
    if (stayed) say(stayed, "info")
  }

  function sidebarCommand(args: string) {
    const requested = args.trim().toLowerCase()
    if (requested === "") {
      const { width } = input.screen.size
      // With bots on the icons column shows from the normal breakpoint, so it counts as shown there.
      if (sidebarVisible({ mode: state.tuiProfile.sidebar, width: botsShown(state) && width >= BREAKPOINTS.normal ? BREAKPOINTS.wide : width, minimal: false })) return setSidebar("hidden")
      if (width < BREAKPOINTS.wide) return say(`the sidebar needs ${BREAKPOINTS.wide} columns`, "warning")
      return setSidebar("auto")
    }
    const chosen = SIDEBAR_MODES.find((candidate) => candidate === requested)
    if (!chosen) {
      state.notice = `usage: /sidebar [${SIDEBAR_MODES.join(" | ")}]`
      return
    }
    setSidebar(chosen)
  }

  // ─── /connect and /providers ─────────────────────────────────────────────────────────────────────────────────────────

  /** `/footer +branch -quota` | `reset` | bare ids; saved at once and echoed in the notice. */
  async function footerCommand(args: string) {
    // `rows N`, `row N a b`, `preset NAME` and `icons MODE` shape the footer's rows (profile keys footerRows, footerIcons).
    // Editing starts from the rows on screen: the full view's default rows when nothing was chosen.
    // `pack NAME [text|symbols] [stack|alone]` chooses the footer pack (footer-pack.ts); a footer of the user's own keeps its place.
    const pack = parseFooterPackCommand(args, { pack: state.tuiProfile.footerPack, symbols: state.tuiProfile.footerPackSymbols, stack: state.tuiProfile.footerPackStack })
    if (pack) {
      if (pack.ok) {
        changeProfile(pack.patch)
        refreshThemes()
      }
      const aside = pack.ok && pack.patch.footerPack !== "off" && !state.tuiProfile.footerPackStack && footerIsOwn()
      state.notice = pack.ok ? `${pack.notice}${aside ? " · your own footer stays (add stack to draw the pack above it, /footer reset to use the pack)" : ""}` : pack.error
      requestFrame()
      return
    }
    const shownRows = footerRowsOf({ mode: state.mode, profile: state.tuiProfile, list: state.customFooter })
    const rows = parseFooterRowsCommand(args, { rows: shownRows.rows, icons: state.tuiProfile.footerIcons })
    if (rows) {
      if (rows.ok) changeProfile(rows.patch)
      state.notice = rows.ok ? rows.notice : rows.error
      requestFrame()
      return
    }
    const parsed = parseFooterCommand(args, footerSegments())
    if (!parsed.ok) {
      state.notice = parsed.error
      return
    }
    // `reset` removes the saved list, so the view's tier places the segments again.
    const reset = args.trim().toLowerCase() === "reset"
    if (args.trim()) await setupChoice({ footer: reset ? null : parsed.segments })
    if (reset && (state.tuiProfile.footerRows.length || !state.tuiProfile.footerDefaultRows)) changeProfile({ footerRows: [], footerDefaultRows: true })
    const rowsNow = reset ? footerRowsOf({ mode: state.mode, profile: { footerRows: [], footerDefaultRows: true }, list: undefined }) : footerRowsOf({ mode: state.mode, profile: state.tuiProfile, list: state.customFooter })
    const shown = rowsNow.rows.length ? `rows: ${rowsNow.rows.length}${rowsNow.builtIn ? " (the full view's default; /footer preset classic for one row)" : " (/footer rows 0 to clear)"} · single row: ` : "footer: "
    const list = reset ? footerSegments() : parsed.segments
    state.notice = `${shown}${list.length ? list.join(" ") : "none"}${reset || !state.customFooter ? ` (${state.mode} view default)` : ""}`
  }

  /** Opens another page from a link row of a page, leaving the prompt's draft as it was. */
  async function openFromPage(command: string) {
    const draft = editor.text
    await runSlash(`/${command}`)
    if (draft) editor.insert(draft)
  }

  /** Loads a page's module on first use; a "loading…" notice shows only when the import takes over 50 ms. */
  async function loadPage(name: Parameters<typeof preload>[0] | undefined) {
    if (!name) return
    await preload(name, {
      onSlow: () => {
        state.notice = "loading…"
        requestFrame()
      },
    })
    if (state.notice === "loading…") state.notice = ""
  }

  /** Opens a page again on the way back to its chat: the prompt, the notices on screen and the command history stay as they are. */
  const reopenPage = (command: string) => runSlash(command, true)

  async function runSlash(text: string, reopening = false) {
    const clearPrompt = () => { if (!reopening) editor.clear() }
    const invocation = parseSlash(text)
    if (invocation && !reopening) actions.recordSlash?.(invocation.command.name)
    if (await actions.diagnosticsCommand(text)) { clearPrompt(); return true }
    if (await actions.worktreesCommand(text)) { clearPrompt(); return true }
    if (await actions.compoundCommand(text)) { clearPrompt(); return true }
    if (await actions.releaseCommand(text)) { clearPrompt(); return true }
    if (await actions.tsmCommand(text)) { clearPrompt(); return true }
    if (await actions.quickCommand(text)) { clearPrompt(); return true }
    if (await actions.importCommand(text)) { clearPrompt(); return true }
    if (await actions.shareStaticCommand(text)) { clearPrompt(); return true }
    if (await actions.sandboxCommand(text)) { clearPrompt(); return true }
    if (await actions.addDirCommand(text)) { clearPrompt(); return true }
    if (/^\/ports(?:\s|$)/.test(text.trim())) { clearPrompt(); await (await portsFor(ctx)).command(text); return true }
    if (await actions.remoteControlCommand(text)) { clearPrompt(); return true }
    if (await actions.voiceCommand(text)) { clearPrompt(); return true }
    if (await actions.consoleCommand(text)) { clearPrompt(); return true }
    if (await actions.mflowCommand(text)) { clearPrompt(); return true }
    const parsed = parseSlash(text)
    if (!parsed) return false
    if (parsed.command.custom) return false
    // `/pr comments` is the daemon's `pr-comments` template: the prompt path expands it (prompt.ts expandCustom).
    if (parsed.command.name === "pr" && /^comments(?:\s|$)/i.test(parsed.args)) return false
    // The changes shortcut can open the diff over a comment. Its text is not the slash command.
    if (parsed.command.name !== "changes" || !ctx.comments.composing()) clearPrompt()
    if (!reopening) ctx.toasts.dismiss()
    state.notice = ""
    await loadPage(slashPage(parsed.command.name))
    // With a hub chat open, what the command still does on this machine's own data says so in one line.
    const hubLine = hubNote(parsed.command.name, (state.sessions.find((listed) => listed.sessionId === state.sessionId) ?? state.paletteSessions.find((listed) => listed.sessionId === state.sessionId))?.hub)
    if (hubLine) state.notice = hubLine
    switch (parsed.command.name) {
      case "queue":
        await actions.queueCommand(parsed.args)
        return true
      case "tasks": {
        await actions.openTasks()
        break
      }
      case "ps":
        await actions.openPs()
        break
      case "pause":
      case "unpause":
      case "stop": {
        const target = parsed.args.trim() || state.sessionId
        if (/\s/.test(target)) { fail(`usage: /${parsed.command.name} [session-id]`); break }
        await actions.controlSession(target, parsed.command.name === "unpause" ? "resume" : parsed.command.name)
        break
      }
      case "relaunch": {
        const stopped = (state.agentRoot ?? state.transcript).agentThreads().filter((thread) => thread.stoppedByUser && !state.relaunched.has(thread.itemId))
        if (!stopped.length) { fail("no sub-agent stopped by esc to relaunch"); break }
        const targets = relaunchTargets(stopped, parsed.args)
        if (!targets.length) { fail(`no stopped sub-agent matches "${parsed.args.trim()}"`); break }
        const sent = await input.send({ type: "user.submit", sessionId: state.sessionId, text: relaunchMessage(targets), attachments: [] })
        if (!sent.ok) { fail(sent.error.message); break }
        for (const thread of targets) state.relaunched.add(thread.itemId)
        break
      }
      case "bg": {
        const detached = await input.send({ type: "session.detach", sessionId: state.sessionId })
        if (!detached.ok) { fail(detached.error.message); break }
        changeProfile({ homeRightPanel: "agentManager", homeLayout: "split" })
        await loadAgents()
        const reply = await input.send({ type: "session.create", directory: input.directory ?? "", title: "" })
        if (reply.ok) await enterNewSession(reply.result?.sessionId as SessionId)
        else fail(reply.error.message)
        break
      }
      case "new": {
        // In the chat `/new` asks where first: the "Go to" window on its projects, whose first row is the open folder (↵ is the blank chat here).
        // With no open folder to put first there is nothing to ask against, and it makes the blank chat as before; so does the minimalist tier.
        if (state.page === "chat" && state.settingsNow.tier !== "minimalist" && !input.screen.inline && input.directory && !parsed.args.trim()) {
          state.sidebarBots ??= (await import("./sidebar-bots")).createSidebarBots(ctx)
          await state.sidebarBots.newChatAnywhere({ switchSession, place: actions.placeNewSession })
          break
        }
        const reply = await input.send({ type: "session.create", directory: input.directory ?? "", title: "", reuseEmpty: true })
        if (reply.ok) {
          // The blank chat it reuses may be a bot's, opened and not yet written to: /new makes it a plain chat.
          await state.sidebarBots?.releaseChat(reply.result?.sessionId as SessionId)
          await enterNewSession(reply.result?.sessionId as SessionId)
        } else fail(reply.error.message)
        break
      }
      case "sessions":
        await openSessions()
        break
      case "needs-you": {
        if (input.screen.inline) { say("Open the full terminal to use Needs you", "info"); break }
        const [waiting, notices] = await Promise.all([
          input.send({ type: "session.list", state: "waiting", archived: true, roots: false, limit: 500 }),
          input.remote ? undefined : input.send({ type: "needs-you.list" }),
        ])
        if (!waiting.ok) { fail(waiting.error.message); break }
        const rows: import("../../view/go-to").GoRow[] = []
        for (const chat of (waiting.result?.sessions ?? []) as import("@mendcode/protocol").SessionSummary[]) {
          rows.push({ id: chat.sessionId, kind: "chat", name: chat.pending || chat.title || "Untitled chat", where: chat.pendingKind ?? "approval", mark: chat.pendingKind ?? "approval" })
        }
        // Two notices of one chat are two rows, so a notice's row carries its own id. Opening it is having read it.
        const noticeOf = new Map<string, { sessionId: SessionId; full: string }>()
        if (notices?.ok) {
          for (const item of (notices.result?.items ?? []) as Array<{ id: string; sessionId: SessionId; text: string; createdAt: number; link?: string }>) {
            const full = item.link ? `${item.text}\n${item.link}` : item.text
            noticeOf.set(item.id, { sessionId: item.sessionId, full })
            rows.push({ id: item.id, kind: "chat", name: item.text, where: state.sessions.find((s) => s.sessionId === item.sessionId)?.title || "Agent notice", at: item.createdAt, detail: { fields: [], message: full, whole: true } })
          }
        } else if (notices) say("Agent notices unavailable on this daemon", "warning")
        const picker = state.goTo ??= (await import("./go-to")).createGoTo(ctx)
        await picker.show({ title: "Needs you", folders: [], base: "", home: "", remote: false, start: async () => {}, attention: { rows, open: async (id) => {
          const notice = noticeOf.get(id)
          await switchSession(notice?.sessionId ?? id as SessionId)
          if (!notice) return
          // It leaves the inbox now and the chat does not hold it: it is said whole here, and F4 still opens it once this goes.
          say(notice.full, "info", { title: "Agent notice" })
          await input.send({ type: "needs-you.dismiss", noticeId: id })
        } } })
        break
      }
      case "approvals": {
        const launcher = [...state.childWaiting.keys()].find((id) => id !== state.sessionId) ?? [...state.childWaiting.keys()][0]
        if (!launcher) say("no child session waits for approval", "info")
        else if (launcher !== state.sessionId) await switchSession(launcher as SessionId)
        break
      }
      // `/open src/app.rs:120-140` opens a file in the viewer (`@` completes the path); `/open close` or a bare `/open` with a file open closes it.
      case "open": {
        const raw = parsed.args.trim()
        if (!raw || raw === "close") {
          if (state.fileViewer) actions.fileOpen.close()
          else say("usage: /open <path>[:line[-line]]", "info")
        } else actions.fileOpen.openTarget(raw)
        break
      }
      case "attach": {
        const raw = parsed.args.trim()
        if (!raw) state.notice = "usage: /attach <path>"
        else await attachPasted(raw)
        break
      }
      case "usage":
      case "stats-project":
        state.page = "usage"
        state.usageState = createUsagePageState(localDay(now()))
        if (parsed.command.name === "stats-project") state.usageState.scope = "project"
        state.usageReport = undefined
        requestFrame()
        await loadUsage()
        break
      case "help":
        state.page = "help"
        break
      case "memory":
        if (parsed.args.trim().toLowerCase() === "undo") {
          await undoMemory()
          break
        }
        state.page = "memory"
        state.memoryState = createMemoryPageState()
        state.memoryGraph = undefined
        state.dreamRuns = undefined
        state.evolutionData = undefined
        state.dreamReportAsked.clear()
        requestFrame()
        void loadMemoryCategories()
        await loadMemories()
        break
      case "theme":
        await themeCommand(parsed.args)
        break
      case "context":
        state.page = "context"
        state.contextReport = undefined
        state.contextState = {}
        state.contextError = ""
        requestFrame()
        await loadContext()
        break
      case "files":
        await actions.filesCommand()
        break
      case "context-window":
        await actions.contextWindowCommand(parsed.args)
        break
      case "env":
      case "privacy":
        await actions.openEnvironment(parsed.command.name === "privacy")
        break
      case "secrets":
        state.page = "secrets"
        state.secretsVisit++
        state.secretsState = createSecretsPageState()
        state.secretsList = undefined
        state.secretsError = ""
        requestFrame()
        await loadSecrets()
        break
      case "git":
        await actions.openGit(parsed.args)
        break
      case "changes":
        if (!await actions.selectChangesSource(parsed.args)) break
        state.page = "changes"
        state.changesState = createChangesPageState(!state.changesSource && input.dataDir ? readReviewComments(input.dataDir, state.sessionId) : [])
        if (/^replay\b/.test(parsed.args.trim())) state.changesState = { ...state.changesState, replay: true, focus: "diff" }
        state.changesReport = undefined
        state.changesError = ""
        requestFrame()
        await loadChanges()
        break
      case "pet": {
        // `/pet small|medium|large` is the session pet's size. A pet is chosen by reference (`user:<id>`), never by name, so no pet answers to these words.
        const size = parsed.args.trim().toLowerCase()
        if (size === "small" || size === "medium" || size === "large") {
          changeProfile({ petSize: size })
          break
        }
        if (await actions.petCommand(parsed.args)) break
        if (parsed.args.trim()) {
          const ref = parsed.args.trim()
          // One pet: the start screen's mascot follows it, as in the picker.
          changeProfile({ pet: ref, ...(ref === "off" ? {} : { homeMascot: normalizeHomeMascot(ref) }) })
          await setupChoice({ pet: parsed.args.trim() === "off" ? null : parsed.args.trim() })
          break
        }
        state.page = "pet"
        state.petPickerMascot = false
        state.petList = undefined
        state.petPicker = { selected: 0 }
        requestFrame()
        await loadPetChoices()
        break
      }
      case "storage":
        state.page = "storage"
        state.storageState = createStoragePageState()
        state.storageReport = undefined
        state.storageError = ""
        requestFrame()
        await loadStorage()
        break
      case "agents":
        if (parsed.args) {
          await actions.peerCommand(parsed.args)
          break
        }
        state.page = "agents"
        state.agentsState = createAgentsPageState()
        requestFrame()
        await loadAgents()
        break
      case "ide":
        await actions.ideCommand(parsed.args)
        break
      case "acp":
        await openAcp()
        break
      case "mcps":
        state.page = "mcps"
        state.mcpsState = createMcpsPageState()
        state.mcpsReport = undefined
        state.mcpsError = ""
        requestFrame()
        await loadMcps()
        if (parsed.args) {
          const match = /^auth\s+(\S+)$/.exec(parsed.args.trim())
          if (match) {
            await authMcp(match[1]!)
          } else state.notice = "usage: /mcp auth <server>"
        }
        break
      case "tools":
        state.page = "tools"
        state.toolsState = createToolsPageState()
        state.toolsReport = undefined
        state.toolsError = ""
        requestFrame()
        await loadTools()
        break
      case "profiles":
        state.page = "packages"
        state.packagesState = createPackagesPageState()
        state.packagesReport = undefined
        state.packagesError = ""
        requestFrame()
        await loadPackages()
        // `/profiles install [source]`, `update [name]`, `remove <name...>`, `restore [name]` and `trash` open the page on that step.
        if (parsed.args.trim()) await (await import("./profile-manage")).runProfilesWords(ctx, parsed.args.trim().split(/\s+/))
        break
      case "intro":
        await actions.openIntro()
        break
      case "setup":
        await openSetup({ advanced: /^advanced$/i.test(parsed.args.trim()) })
        break
      case "customize":
        if (/^restore(?:\s|$)/.test(parsed.args.trim())) {
          if (!input.dataDir) { say("Restore requires a local data directory", "warning"); break }
          try {
            const { runProfileRestore } = await import("../../profile-restore")
            const result = runProfileRestore(input.dataDir, parsed.args.trim().split(/\s+/).slice(1))
            say(result.text, "info")
            if (result.restored) {
              const { readTuiProfile } = await import("../../view/tui-profile")
              state.profileBase = readTuiProfile(input.dataDir)
              changeProfile(state.profileBase, { layer: true })
            }
          } catch (error) { say(error instanceof Error ? error.message : String(error), "warning") }
          break
        }
        await actions.loadPromptMode()
        state.page = "customize"
        state.customizeState = createCustomizePageState()
        break
      case "vim": {
        const arg = parsed.args.trim().toLowerCase()
        if (arg !== "" && arg !== "on" && arg !== "off" && arg !== "toggle") { state.notice = "usage: /vim [on|off|toggle]"; break }
        const next = arg === "on" ? true : arg === "off" ? false : !state.tuiProfile.vimMode
        ctx.vim.reset()
        changeProfile({ vimMode: next })
        say(next ? "vim mode on · esc for normal mode" : "vim mode off", "success")
        break
      }
      case "multiline": {
        const arg = parsed.args.trim().toLowerCase()
        if (arg !== "" && arg !== "on" && arg !== "off" && arg !== "toggle") { state.notice = "usage: /multiline [on|off|toggle]"; break }
        const next = arg === "on" ? true : arg === "off" ? false : !state.tuiProfile.multiline
        changeProfile({ multiline: next })
        say(next ? keyText("multiline on · enter adds a line · alt+enter sends") : "multiline off · enter sends", "success")
        break
      }
      case "accessible": {
        const arg = parsed.args.trim().toLowerCase()
        if (arg !== "" && arg !== "on" && arg !== "off" && arg !== "toggle") { state.notice = "usage: /accessible [on|off|toggle]"; break }
        const next = arg === "on" ? true : arg === "off" ? false : !state.tuiProfile.accessible
        changeProfile({ accessible: next })
        say(next ? "screen-reader mode on · plain text, no animation · inline screen and no mouse from the next launch (or mendcode --accessible)" : "screen-reader mode off · normal look back · the screen and mouse follow at the next launch", "success")
        break
      }
      case "shortcuts":
        state.shortcuts = true
        break
      case "prompt-history":
        await actions.composer.openSearch(parsed.args)
        break
      case "backtrack":
        await actions.composer.openBacktrack()
        break
      case "keymap":
        await actions.openKeymap()
        break
      case "terminal-setup":
        await actions.openTerminalSetup()
        break
      case "tutorial":
        await actions.openTutorial(parsed.args)
        break
      case "doctor":
        await actions.doctorCommand()
        break
      case "prompt-mode":
        await actions.openPromptMode(parsed.args)
        break
      case "prompt-chrome":
      case "presentation":
      case "message-rendering":
      case "submit-scroll": {
        // All selectors share the existing customization factory and persistence.
        await preload("customize")
        const field = { "prompt-chrome": "promptChrome", presentation: "presentation", "message-rendering": "messageRenderer", "submit-scroll": "submitScroll" }[parsed.command.name] as "promptContext" | "promptChrome" | "presentation" | "messageRenderer" | "submitScroll"
        const values = { promptContext: ["minimal", "focus", "guide", "full", "custom"], promptChrome: ["box", "top-bottom", "minimal", "ascii-box"], presentation: ["raw", "minimal", "mendcode", "full", "balanced", "auto"], messageRenderer: ["plain", "markdown", "full"], submitScroll: ["bottom", "clear"] }
        const selected = field === "messageRenderer" && parsed.args === "rich" ? "full" : parsed.args
        if (selected && !values[field].includes(selected)) { state.notice = `usage: /${parsed.command.name} ${values[field].join("|")}`; break }
        if (parsed.args) {
          const patch = { [field]: selected } as Partial<TuiProfile>
          if (field === "presentation") {
            patch.messageRenderer = parsed.args === "raw" ? "plain" : parsed.args === "minimal" ? "markdown" : "full"
            patch.reasoning = parsed.args === "raw" ? "expanded" : "collapsed"
          }
          changeProfile(patch)
        } else {
          state.page = "customize"
          state.customizeState = { row: customizeRow(field) }
        }
        break
      }
      case "timestamps": {
        // `/timestamps bottom|top|off` sets it; bare (and the bound toggle) it switches between off and the closing line of each turn.
        const places: readonly string[] = TIMESTAMP_PLACES
        if (parsed.args && !places.includes(parsed.args)) { state.notice = `usage: /timestamps ${places.join("|")}`; break }
        changeProfile({ timestamps: (parsed.args || (state.tuiProfile.timestamps === "off" ? "bottom" : "off")) as TuiProfile["timestamps"] }, { session: true })
        break
      }
      case "thinking": changeProfile({ reasoning: state.tuiProfile.reasoning === "hidden" ? "expanded" : "hidden" }, { session: true }); break
      case "scrollbar": {
        // `/scrollbar auto|always|off` sets it; bare (and the bound toggle) it switches between off and the bar that was always there when it was on.
        const modes = ["auto", "always", "off"]
        if (parsed.args && !modes.includes(parsed.args)) { state.notice = `usage: /scrollbar ${modes.join("|")}`; break }
        changeProfile({ scrollbar: (parsed.args || (state.tuiProfile.scrollbar === "off" ? "always" : "off")) as TuiProfile["scrollbar"] }, { session: true })
        break
      }
      case "jump-to-latest": {
        const positions = ["right", "center", "left", "off"]
        if (parsed.args && !positions.includes(parsed.args)) { state.notice = `usage: /jump-to-latest ${positions.join("|")}`; break }
        if (parsed.args) changeProfile({ jumpHint: parsed.args as TuiProfile["jumpHint"] })
        else {
          await preload("customize")
          state.page = "customize"
          state.customizeState = { row: customizeRow("jumpHint") }
        }
        break
      }
      case "mascot": {
        // `/mascot <pet>|mend` chooses the home mascot and shows it with the title; `off` goes back to the title alone;
        // `animated|static` set a pet's motion, `small|medium|large` its size. Bare, it opens the list (pets need the full tier).
        const arg = parsed.args.trim().replace(/^"(.*)"$/, "$1")
        const word = arg.toLowerCase()
        const shown = state.tuiProfile.logoKind === "mascot" || state.tuiProfile.logoKind === "both"
        const show = shown ? {} : { logoKind: "both" as const }
        const pets = featureOn(state.settingsNow, "pets")
        if (word === "mend") changeProfile({ homeMascot: "mend", ...show })
        else if (word === "mendy") {
          // The built-in sprite of that name was removed; the value keeps working as the ASCII mascot.
          changeProfile({ homeMascot: "mend", ...show })
          ctx.say("Mendy was retired · showing Mend · /pet import <picture> brings your own", "info")
        } else if (word === "off") changeProfile({ logoKind: "wordmark" })
        else if (word === "animated" || word === "static") changeProfile({ mascotMotion: word === "animated" })
        else if (word === "small" || word === "medium" || word === "large") changeProfile({ mascotSize: word })
        else if (!pets) ctx.say(arg ? "A pet mascot needs full tier (/tier full) · /mascot mend is the ASCII one" : "usage: /mascot mend|off · pets need full tier (/tier full)", "info")
        else if (arg) {
          const names = await actions.petNames()
          const pet = names.find((item) => item.ref === arg) ?? names.find((item) => item.id.toLowerCase() === word) ?? names.find((item) => item.name.toLowerCase() === word)
          if (pet) changeProfile({ homeMascot: pet.ref, ...show })
          else state.notice = `no pet named ${arg} · /mascot lists them · usage: /mascot <pet>|mend|off|animated|static|small|medium|large`
        } else {
          state.page = "pet"
          state.petPickerMascot = true
          state.petList = undefined
          state.petPicker = { selected: 0 }
          requestFrame()
          await loadPetChoices()
        }
        break
      }
      case "comments": {
        // `/comments` lists the pending ones; `reply` walks the newest answer; `clear` drops them; `on|off|auto` set the feature; `settings` opens its rows.
        const words = ["list", "reply", "clear", "on", "off", "auto", "settings"]
        const word = parsed.args.trim().toLowerCase() || "list"
        if (!words.includes(word)) { state.notice = `usage: /comments ${words.join("|")}`; break }
        if (word === "on" || word === "off" || word === "auto") changeProfile({ comments: word })
        else if (word === "settings") {
          await preload("customize")
          state.page = "customize"
          state.customizeState = { row: customizeRow("comments") }
        } else if (word === "clear") ctx.comments.run("comment.clear")
        else if (word === "reply") ctx.comments.run("comment.reply")
        else ctx.comments.run("comment.list")
        break
      }
      case "activity": {
        // `/activity above|inside|transcript|off` places it; `+tps -model`, bare part names or `reset` shape what it shows.
        const next = parseActivityCommand(parsed.args, state.tuiProfile.activityParts)
        if (!next.ok) { state.notice = next.error; break }
        if (Object.keys(next.patch).length) changeProfile(next.patch)
        else {
          await preload("customize")
          state.page = "customize"
          state.customizeState = { row: customizeRow("activityPlacement") }
        }
        break
      }
      case "terminal-title": changeProfile({ terminalTitle: !state.tuiProfile.terminalTitle }); break
      case "sticky-prompt": changeProfile({ stickyPrompt: !state.tuiProfile.stickyPrompt }); break
      case "find": actions.openFind(parsed.args); break
      // Copy-friendly output: plain text with no chrome, and back to the automatic look.
      case "raw": changeProfile(state.tuiProfile.presentation === "raw" ? { presentation: "auto", messageRenderer: "full", reasoning: "auto" } : { presentation: "raw", messageRenderer: "plain", reasoning: "expanded" }); break
      case "tips": changeProfile({ homeTips: !state.tuiProfile.homeTips }); break
      case "username": changeProfile(parsed.args ? { username: parsed.args, showUsername: true } : { showUsername: !state.tuiProfile.showUsername }); break
      case "settings":
        state.page = "settings"
        state.settingsPageState = { ...createSettingsPageState(), ...(parsed.args ? { tui: parsed.args } : {}) }
        if (parsed.args) {
          await preload("customize")
          const row = customizeRow(parsed.args)
          if (row < 0) { state.settingsPageState = createSettingsPageState(); state.notice = "Unknown setting"; break }
          state.customizeState = { row }
        }
        break
      case "status":
        state.page = "status"
        state.statusState = createStatusPageState()
        ;[state.statusInfo, state.statusInfoError, state.statusModels, state.mcpsReport, state.mcpsError, state.storageReport, state.storageError, state.extensionsReport, state.extensionsError] = [undefined, "", undefined, undefined, "", undefined, "", undefined, ""]
        requestFrame()
        await loadStatus()
        break
      case "hooks":
        await openHooks()
        break
      case "trust":
        await trustCommand(parsed.args)
        break
      case "extensions":
        if (parsed.args.trim() === "reload") {
          const reply = await input.send({ type: "extensions.reload", directory: input.directory ?? "" })
          if (!reply.ok) fail(reply.error.message)
          else say("Extensions reloaded")
          break
        }
        state.page = "extensions"
        state.extensionsState = createExtensionsPageState()
        state.extensionsReport = undefined
        state.extensionsError = ""
        requestFrame()
        await loadExtensionsReport()
        break
      case "agent":
        await agentCommand(parsed.args)
        break
      case "bot":
        await (await import("./bots")).runBotCommand(ctx, parsed.args, { switchSession: (sessionId) => switchSession(sessionId) })
        break
      case "model":
        await modelCommand(parsed.args)
        break
      case "connect":
        await openConnect(parsed.args)
        break
      case "providers":
        state.page = "providers"
        state.providersState = createProvidersPageState()
        state.providersList = undefined
        state.providersError = ""
        requestFrame()
        await loadProviders()
        break
      case "loops":
        if (parsed.args || /^\/loop(?:\s|$)/i.test(text)) { await createLoop(parsed.args); break }
        state.page = "loops"
        state.loopsState = createLoopsPageState()
        state.loopsLoaded = false
        state.loopsError = ""
        requestFrame()
        await loadLoops()
        break
      case "loop":
        await createLoop(parsed.args)
        break
      case "goal":
        await goalCommand(parsed.args)
        break
      case "pr":
        if (/^\s*dashboard\s*$/i.test(parsed.args)) await actions.openReviews()
        else if (!await actions.prMetadata(parsed.args)) await actions.prCommand(parsed.args)
        break
      case "reviews": {
        const opening = /^open\s+(\S+)$/i.exec(parsed.args.trim())
        if (opening) await actions.openReviewJob(opening[1]!)
        else await actions.openReviews()
        break
      }
      case "limit":
        await limitCommand(parsed.args)
        break
      case "daemon":
        await actions.daemonCommand(parsed.args)
        break
      case "restart":
      case "reload":
        await actions.whenIdle(parsed.command.name)
        break
      case "workflows":
        if (parsed.args) await workflowCommand(parsed.args)
        else await openWorkflows()
        break
      case "btw":
        // Not awaited: the prompt stays usable while the answer is on its way.
        void askAside(parsed.args)
        break
      case "fetch":
        await openFetch()
        break
      case "remember": {
        const user = /^--user\b/.test(parsed.args)
        const text = parsed.args.replace(/^--user\b\s*/, "").trim()
        if (!text) {
          state.notice = "usage: /remember [--user] <text>"
          break
        }
        const reply = await input.send({ type: "memory.add", scope: user ? "user" : "project", ...(input.directory ? { directory: input.directory } : {}), text })
        if (reply.ok) say(`remembered (${user ? "all projects" : "this project"})`, "success")
        else fail(reply.error.message)
        break
      }
      case "plan":
        await setPermission(state.transcript.permissionMode === "plan" ? (state.modeBeforePlan?.sessionId === state.sessionId && state.modeBeforePlan.mode !== "plan" ? state.modeBeforePlan.mode : "ask") : "plan")
        break
      case "dream":
        await startDream()
        break
      case "stash":
        // The command itself is what sits in the prompt, so it cannot stash the prompt: that is the keys' job.
        await runStashCommand(parsed.args === "" ? "list" : parsed.args)
        break
      case "drafts":
        await actions.openDrafts()
        break
      case "tree":
        await actions.sessionTree.open()
        break
      case "label":
        await actions.sessionTree.labelCommand(parsed.args)
        break
      case "recap":
        await actions.sessionNav.recapCommand(parsed.args)
        break
      case "emoji": {
        const listing = input.dataDir ? (await import("../../emoji/store")).listEmojis(input.dataDir) : undefined
        const how = "add one with `mendcode emoji add NAME FILE|URL`"
        say(listing?.emojis.length ? `custom emoji: ${listing.emojis.map((emoji) => `:${emoji.name}:`).join(" ")} · ${how}` : `no custom emoji yet · ${how}`, "info")
        break
      }
      case "changelog":
        await actions.sessionNav.changelogCommand()
        break
      case "today":
        await actions.today.command(parsed.args)
        break
      case "blueprints":
        await actions.blueprints.command(parsed.args)
        break
      case "whatsnew":
        await actions.whatsNew.command(parsed.args)
        break
      case "copy": {
        await actions.copyCommand(parsed.args)
        break
      }
      case "compaction": {
        // `/compaction mode ahead|classic|off`; with no words it opens the panel.
        const [word, mode] = parsed.args.trim().split(/\s+/)
        if (!word) {
          await actions.openCompaction()
          break
        }
        if (word !== "mode" || (mode !== "ahead" && mode !== "classic" && mode !== "off")) {
          fail("usage: /compaction mode ahead|classic|off · /settings Compaction for the rest")
          break
        }
        const { auto: _auto, mode: _mode, ...rest } = state.settingsNow.compaction ?? {}
        const compaction = mode === "ahead" ? rest : { ...rest, mode }
        const reply = await input.send({ type: "settings.set", patch: { compaction: Object.keys(compaction).length ? compaction : null } })
        if (!reply.ok) fail(reply.error.message)
        else say(`compaction mode ${mode}`, "info")
        break
      }
      case "compact": {
        // Queued like a message: it runs now if idle, or right after the current turn.
        const busy = state.transcript.activeTurn !== undefined
        const reply = await input.send({ type: "session.compact", sessionId: state.sessionId })
        if (!reply.ok) fail(reply.error.message)
        else if (busy) say("compaction queued after this turn")
        break
      }
      case "undo":
        await rewind("undo")
        break
      case "redo":
        await rewind("redo")
        break
      case "history":
        await actions.openHistory()
        break
      case "skills":
        await actions.openSkills()
        break
      case "variants":
        await actions.openVariants()
        break
      case "editor":
        await actions.editInExternalEditor()
        break
      case "rename":
        await actions.renameSession(parsed.args)
        break
      case "title": await actions.titleCommand(parsed.args); break
      case "pin": await actions.pinCommand(parsed.args); break
      case "tuck": await actions.tuckCommand(parsed.args); break
      case "snooze": await actions.snoozeCommand(parsed.args); break
      case "fanout": await actions.fanoutCommand(parsed.args); break
      case "timeline":
        await actions.sessionTree.open({ filter: "messages" })
        break
      case "fork":
        await forkCommand(parsed.args)
        break
      case "handoff":
        await forkCommand(`handoff ${parsed.args}`)
        break
      case "export":
        await exportSession(parsed.args)
        break
      case "sidebar":
        if (!(await actions.rightSidebarCommand(parsed.args))) sidebarCommand(parsed.args)
        break
      case "panel":
        await actions.rightSidebarCommand(parsed.args, true)
        break
      case "scratch":
        await editScratch()
        break
      case "backlog":
        await runBacklogCommand(ctx, { switchSession: (sessionId) => switchSession(sessionId as SessionId), openFile: (target) => actions.fileOpen.openTarget(target) }, parsed.args)
        break
      case "permissions": {
        const requested = parsed.args.toLowerCase()
        if (!requested) {
          await openPermissions()
          break
        }
        const next = SELECTABLE_PERMISSION_MODES.find((m) => m === requested)
        if (!next) state.notice = `unknown permission mode: ${requested} (ask, smart, edits, full, plan)`
        else await setPermission(next)
        break
      }
      case "approve":
        await approveRetry()
        break
      case "diagram":
        openDiagram(parsed.args)
        break
      case "view": {
        const requested = parsed.args.toLowerCase()
        const next = PRESENTATION_MODES.find((m) => m === requested) ?? PRESENTATION_MODES[(PRESENTATION_MODES.indexOf(state.mode) + 1) % PRESENTATION_MODES.length]!
        if (requested && next !== requested) state.notice = `unknown view: ${requested} (minimal, balanced, full)`
        else setMode(next)
        break
      }
      case "footer":
        await footerCommand(parsed.args)
        break
      case "quit":
        if (state.pulse) clearInterval(state.pulse)
        drafts.flush()
        await actions.releaseBackgroundWriter()
        input.exit()
        break
      case "messages":
        await actions.openMessageActions()
        break
      case "plan-review":
        await actions.openPlanReview()
        break
      case "marketplace":
        await actions.openMarketplace(parsed.args)
        break
      case "mend-assets":
        await actions.openAssets()
        break
      case "ai-config":
        await actions.aiConfigCommand(parsed.args)
        break
    }
    requestFrame()
    return true
  }

  return { openFromPage, loadPage, reopenPage, runSlash: (text: string) => runSlash(text) }
}
