import type { AsyncLocalStorage } from "node:async_hooks"
import type { SessionId } from "@mendcode/protocol"
import type { AppContext, Page } from "./context"

type State = AppContext["state"]
type Key = keyof State

/** Where a page comes back from: `keep` alone is drawn again as it was; `command` opens it anew for the chat, then `keep` puts the row, tab and filter back. */
type Way = { command?: string | ((state: State) => string); keep?: readonly Key[] | ((state: State) => readonly Key[]) }

/**
 * The pages that wait with the chat they were open in. A page that is not here leaves the chat on screen, as always: `env` and
 * `connect` hold secrets or a key being typed, `setup`, `intro` and the bot cards are one-time steps, `sessions` is how a chat is
 * chosen, and the file viewer follows its own rules.
 */
const WAYS: Partial<Record<Page, Way>> = {
  // Nothing of these belongs to a chat or is read for it: the page object itself comes back.
  help: { keep: ["helpScroll"] },
  settings: { keep: ["settingsPageState", "customizeState"] },
  customize: { keep: ["customizeState"] },
  keymap: { keep: ["keymapState"] },
  "terminal-setup": { keep: ["terminalSetupState"] },
  text: { keep: ["textPage", "textReturn", "commandOutputReturn"] },
  whatsnew: { keep: ["whatsNew"] },
  diagram: { keep: ["diagramSources", "diagramView"] },
  stash: { keep: ["stashState"] },
  sidebar: { keep: ["sidebarEdit"] },
  extension: { keep: ["extPageId"] },
  // These show the chat's or its project's data: read again, so another chat's is never on screen.
  usage: { command: "/usage", keep: ["usageState"] },
  memory: { command: "/memory", keep: ["memoryState"] },
  "memory-assistant": { command: "/memory" },
  context: { command: "/context", keep: ["contextState"] },
  // A revealed value is never kept: only the list opens again.
  secrets: { command: "/secrets" },
  changes: { command: "/changes", keep: ["changesState"] },
  "git-commit": { command: "/git commit" },
  "git-pr": { command: "/git pr" },
  "git-init": { command: "/git" },
  storage: { command: "/storage", keep: ["storageState"] },
  agents: { command: "/agents", keep: ["agentsState"] },
  "agent-commands": { command: "/agents commands" },
  tasks: { command: "/tasks", keep: ["taskSelected", "taskScroll"] },
  mcps: { command: "/mcps", keep: ["mcpsState"] },
  acp: { command: "/acp" },
  tools: { command: "/tools", keep: ["toolsState"] },
  packages: { command: "/profiles", keep: ["packagesState"] },
  marketplace: { command: "/marketplace" },
  loops: { command: "/loops", keep: ["loopsState"] },
  workflows: { command: "/workflows", keep: ["workflowsState"] },
  status: { command: "/status", keep: ["statusState"] },
  extensions: { command: "/extensions", keep: ["extensionsState"] },
  hooks: { command: "/hooks", keep: ["hooksState"] },
  providers: { command: "/providers", keep: ["providersState"] },
  permissions: { command: "/permissions", keep: ["permissionsState"] },
  skills: { command: "/skills", keep: ["skillsState"] },
  // An older page of it also keeps its turns: the command opens the newest ones.
  history: { command: "/history", keep: (state) => (state.historyState.page > 0 ? ["historyState", "historyReport"] : ["historyState"]) },
  tree: { command: "/tree", keep: ["treeState"] },
  messages: { command: "/messages" },
  export: { command: "/export" },
  queue: { command: "/queue" },
  drafts: { command: "/drafts", keep: ["draftsState"] },
  compaction: { command: "/compaction" },
  "prompt-mode": { command: "/prompt-mode" },
  "plan-review": { command: "/plan-review" },
  theme: { command: "/theme" },
  agent: { command: "/agent" },
  model: { command: "/model all" },
  "model-picker": { command: "/model search" },
  variants: { command: "/variants" },
  pet: { command: (state) => (state.petPickerMascot ? "/mascot" : "/pet") },
  worktrees: { command: "/worktrees" },
  warp: { command: "/warp" },
  ide: { command: "/ide" },
  tsm: { command: "/tsm" },
  mflow: { command: "/mflow" },
  console: { command: "/console" },
  share: { command: "/share" },
  compound: { command: "/compound" },
  "ai-config": { command: "/ai-config" },
  "release-channel": { command: "/release-channel" },
  diagnostics: { command: "/diagnostics" },
}

/** At most this many chats keep a page; past it, the one left longest ago opens on its chat. */
const MAX_KEPT = 16

/** A question waiting for an answer is not asked again later, and a check or an install that ran meanwhile does not show as still running. */
function settled(value: unknown) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value
  const { confirm: _confirm, confirmAll: _all, confirmBatch: _batch, ...rest } = value as Record<string, unknown>
  const install = rest.install as { step?: string } | undefined
  if (install?.step === "installing") delete rest.install
  else if (install?.step === "checking") rest.install = { ...install, step: "source" }
  return "confirmDelete" in rest ? { ...rest, confirmDelete: false } : rest
}

/** A page on its way back; `left` once its chat was left again. */
type Reopening = { sessionId: SessionId; entry: KeptPage; left?: true }
type KeptPage = { page: Page; command?: string; values: Array<[Key, unknown]>; links: State["pageLinks"]; source: State["changesSource"] }

/** The page open over a chat waits with that chat: switching to another and back finds it as it was. */
export function createKeptPages(ctx: AppContext, deps: {
  /** Opens a page with its own command, leaving the prompt, the notices and the command history alone (slash.ts). */
  reopen(command: string): Promise<unknown>
  /** Reads what a page's kept tab, range or scope shows and its command's opening did not. */
  reload: Partial<Record<Page, () => unknown>>
  /** The Reviews page keeps its own data (reviews.ts). */
  reviews: { leave(sessionId: SessionId): void; comeBack(sessionId: SessionId): void; forget(sessionId: SessionId): void }
}) {
  const { state, requestFrame } = ctx
  const kept = new Map<SessionId, KeptPage>()
  /** The page on its way back: a chat left again before it opened still has it. */
  let opening: Reopening | undefined
  let within: AsyncLocalStorage<Reopening> | undefined
  /** Runs a page's command so that, once its chat was left, what the command still does can open no page over the next chat. */
  function runFor(mine: Reopening, command: string) {
    if (!within) {
      const { AsyncLocalStorage } = require("node:async_hooks") as typeof import("node:async_hooks")
      const store = within = new AsyncLocalStorage<Reopening>()
      let page = state.page
      Object.defineProperty(state, "page", { configurable: true, enumerable: true, get: () => page, set: (next: Page) => { if (!store.getStore()?.left) page = next } })
    }
    return within.run(mine, () => deps.reopen(command))
  }

  function keep(sessionId: SessionId, entry: KeptPage) {
    kept.delete(sessionId)
    kept.set(sessionId, entry)
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
  }

  /** The terminal leaves `sessionId` for another chat. */
  function leave(sessionId: SessionId) {
    deps.reviews.leave(sessionId)
    const entry = opening && opening.sessionId === sessionId ? opening.entry : undefined
    // Still on its way: not drawn yet, or drawn and reading. Closed by a key, it is gone (the key moved `pageSeen`).
    const pending = entry && (state.page === entry.page || state.page === "chat" && state.pageSeen === entry.page) ? entry : undefined
    if (opening) opening.left = true
    opening = undefined
    if (pending) return keep(sessionId, pending)
    const way = WAYS[state.page]
    if (!way) return
    // A text page that asks to apply something, or still waits for its text, belongs to the moment it was opened in.
    if (state.page === "text" && (!state.textPage || state.textPage.confirm || state.textPage.status === "loading")) return
    const command = typeof way.command === "function" ? way.command(state) : way.command
    const keys = typeof way.keep === "function" ? way.keep(state) : way.keep ?? []
    keep(sessionId, { page: state.page, ...(command ? { command } : {}), values: keys.map((key) => [key, command ? settled(state[key]) : state[key]]), links: state.pageLinks, source: state.changesSource })
  }

  /** The terminal is on `sessionId` again. */
  function comeBack(sessionId: SessionId) {
    deps.reviews.comeBack(sessionId)
    const entry = kept.get(sessionId)
    if (!entry) return
    kept.delete(sessionId)
    if (entry.command) return void reopen(sessionId, entry)
    put(entry)
    state.page = entry.page
    arrived(entry)
  }

  function put(entry: KeptPage) {
    for (const [key, value] of entry.values) Object.assign(state, { [key]: value })
  }

  /** Esc on a page opened from another one still goes back to that one. */
  function arrived(entry: KeptPage) {
    state.pageLinks = entry.links ?? []
    state.pageSeen = entry.page
    requestFrame()
  }

  async function reopen(sessionId: SessionId, entry: KeptPage) {
    const mine: Reopening = { sessionId, entry }
    opening = mine
    state.pageSeen = entry.page
    try {
      await runFor(mine, entry.command!)
    } catch (error) {
      if (opening === mine) ctx.fail(error instanceof Error ? error.message : String(error))
    }
    if (opening !== mine) return
    opening = undefined
    // Closed meanwhile, or the page had nothing to open for (a plan that is gone): the chat stays.
    if (state.sessionId !== sessionId || state.page !== entry.page) return
    state.notice = ""
    const comments = state.changesState?.comments
    put(entry)
    if (entry.page === "changes") {
      // The comments are the ones saved for this chat, not the ones that were on screen.
      state.changesState = { ...state.changesState, comments }
      if (entry.source) {
        state.changesSource = entry.source
        state.changesReport = undefined
      }
    }
    arrived(entry)
    await deps.reload[entry.page]?.()
  }

  function forget(sessionId: SessionId) {
    kept.delete(sessionId)
    deps.reviews.forget(sessionId)
  }

  return { leave, comeBack, forget }
}
