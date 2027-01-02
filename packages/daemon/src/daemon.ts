import { CACHE_SAMPLES_MAX, CACHE_SAMPLE_MIN_PROMPT_TOKENS, CACHE_SAMPLE_WINDOW_MS, DEFAULT_COMPACT_AT_TOKENS, cacheLifetime, fastFor, taskMode, estimateTokens, usageContext, usageTokens } from "@mendcode/protocol/wire"
import { AGENT_CALLER_CAPABILITY, BOT_HOME_CAPABILITY, AgentsReport, startedQueueIds, MAX_INLINE_TEXT, type BotIdentity } from "@mendcode/protocol"
import { claudeAlias, claudeCompactPolicy } from "./claude-models"
import { recoverUsage } from "./usage-recovery"
import { createConsole } from "./console"
import { previewPastedEnvironment, readEnvironmentImport } from "./environment-import"
import { focusedHandoff } from "./focused-handoff"
import { createLimitCheckpoint } from "./limit-checkpoint"
import { planHandoff } from "./handoff"
import { threadMcpEnabled, type BridgeEngine } from "./thread-mcp-policy"
import { createHostMcp } from "./host-mcp"
import { createIdleGc } from "./idle-gc"
import { routesOf } from "./command-routes"
import { createIdleDeltaFold } from "./idle-delta-fold"
import { createSessionSharing } from "./session-sharing"
import { createMflow } from "./mflow"
import { createMflowHttp, mflowListenerAddress } from "./mflow-http"
import { createMflowHooks } from "./mflow-hooks"
import type { createProjectRest } from "./project-rest"
import { ProjectRestError } from "./project-git"
import { createProjectControl, projectSources } from "./project-control"
import type { GithubProcess } from "./github"
import { createStaticShare } from "./session-static-share"
import { sandboxStatus } from "./sandbox-status"
import { createChannels, type ChannelsOptions } from "./channels"
import { createSessionMetadata } from "./session-metadata"
import { sessionStatsText } from "./session-stats-text"
import { createFanout } from "./fanout"
import { attachPrReference } from "./pr-reference"
import { createSessionLifecycle, lifecycleOf } from "./session-lifecycle"
import { createContinuity } from "./continuity"
import { createBudgets, type BudgetPort, type BudgetUsage } from "./budgets"
import { ATTRIBUTION_ROLES, createAuxiliaryUsage, type AuxiliaryComplete, type AuxiliaryUsagePort } from "./usage-auxiliary"
import { createSetupService } from "./setup"
import { createReasoningService } from "./reasoning"
import { createActivityAudio, type AudioPlayer } from "./activity-audio"
import { createVoice, type VoiceRecorder } from "./voice"
import { createVoiceRecorder } from "./voice-recorder"
import type { LocalDictation } from "./voice-local"
import { createReviews } from "./review"
import { createCacheControl } from "./cache"
import { createMessageMutations } from "./message-mutations"
import { createSessionHttpApi, validateSessionHttpListener } from "./session-http"
import { createDebug } from "./debug"
import { createTracing, validateOtlp, type OtlpExporter } from "./tracing"
import { createMemoryModel, type MemoryOrigin } from "./memory-model"
import { createMemoryControl } from "./memory-control"
import { inspectRefusal } from "./memory-preview"
import { consolidationCategories, dreamTime, fullMemoryTier, memorySettings } from "./memory-config"
import { daemonLogs } from "./daemon-logs"
import { consolidateMemory } from "./memory-consolidation"
import { retryDreamCall } from "./dream-retry"
import { createSemanticConsolidator } from "./memory-consolidator"
import { createMemoryAssistant } from "./memory-assistant"
import { createInteractions } from "./interactions"
import { readFileApi } from "./file-rest"
import { viewFile } from "./file-view"
import { GIT_ACTIONS_OFF, denyingRule } from "./git-actions-policy"
import { GitActionRefusal } from "./git-remote"
import { editFile } from "./file-edit"
import { FileApiError } from "./file-rest-process"
import { createFileFrecency } from "./file-frecency"
import { createModelResolutions } from "./model-resolutions"
import { createMemorySharing } from "./memory-sharing"
import { createMemoryWorkspaces } from "./memory-workspaces"
import { readPlanReviews, remotePlanReply } from "./plan-review"
import { createPlanFiles, planListLines } from "./plan-files"
import { permissionsStatus } from "./permissions"
import { readScratchpad, writeScratchpad } from "./scratchpad"
import { changeBacklog, readBacklog } from "./backlog"
import { createSessionRecall, SessionRecallError } from "./session-recall"
import type { ComputerOptions } from "./computer"
import type { BrowserOptions } from "./browser"
import { createLazyComputerControl, createLazyBrowserControl } from "./lazy-controls"
import { keepResetCredits, parseRemoteAddress, replaceSecretMarkers, followPlaced, shiftPlaced } from "@mendcode/protocol/wire"
import { botPeerRefusal } from "./bot-peer"
import { remoteBackoff, remoteTokens, tailscaleAddress, validateRemoteListener, type RemoteListenerOptions } from "./remote"
import { isLoopbackHost, isReadOnlyCommand } from "@mendcode/protocol/wire"
import type { createHttpAdapter, HttpPeer } from "./http"
import { httpConfig, type HttpOptions } from "./http-config"
import { createPtyService, PtyError } from "./pty"
import type { PtyDriver } from "./pty-native"
import { createWorkspaces, WorkspaceError } from "./workspaces"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { addTodayPast, readTodayPast } from "./today-past"
import { blueprintKey, blueprintRequest, readOpenDraft, type OpenDraft } from "./blueprint-request"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { defaultLocalTransport, localEndpointPath, removeLocalEndpoint, writeLocalEndpoint, type LocalTransport } from "@mendcode/client/local-endpoint"
import { homedir } from "node:os"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { stat } from "node:fs/promises"
import { remoteInstructions } from "./remote-instructions"
import { ancestorLayers, BUILTIN_PACKAGE, claimLook, diagnosticLines, emptyDiagnostics, extensionLayers, foreignLayers, withForeignLayers, installPackage, listPackages, LookOwnedError, manifestCompatProblem, packageKey, PackageError, PackageNotInstalledError, readLayerFooterPacks, readLayerThemes, readLayerToolDesigns, releaseLook, removePackage, restorePackage, RESERVED_AGENTS, stageCapturedLook, type ExtensionLayer, type PackageHost, type ResourceDiagnostics } from "@mendcode/packages"
import { EXTENSION_API_VERSION } from "@mendcode/extension-api"
import { ADMIN_SHELL_TOOL, agentProcesses, canonicalDir, createCustomToolRegistry, shell, type CustomToolRegistry, type SessionRecallPort } from "@mendcode/tools"
import { createPackageCatalog } from "./package-catalog"
import { createPackageAuthoring } from "./package-authoring"
import { AttachmentError, decodeAttachment, imageDimensions, normalizeDroppedPath, readAttachment, resolvePastedPath } from "./attachments"
import { createClipboardReader, type ClipboardReader } from "./clipboard"
import { createTuiControl } from "./tui-control"
import { createThemes } from "./themes"
import { composePromptParts, createPromptModes, promptBuildReport } from "./prompt-modes"
import { promptFilesFor } from "./prompt-context"
import { createUiReload, type UiReloadReport } from "./customize-ui"
import { NotGitError, readChanges } from "./changes"
import type { loadCustomCommands as loadCommandFiles } from "./custom-commands"
import { fileClaims } from "./precedence"
import { createSelfPackages } from "./self-packages"
import { createCommandExecution } from "./command-execution"
import { createInlineShellTable, type InlineShell } from "./inline-shell"
import { expandMcpMentions, expandMcpPrompt, type McpContentPort } from "./mcp-content"
import { createRunLimitsStore, reviewIneligible, type RunLimitsStore } from "./run-limits"
import { configureRunLimits } from "./run-limit-guard"
import { createSessionPermissionRules } from "./session-permission-rules"
import { createGrantStore, type AgentPort, type EngineHooks, type GoalPort, type GrantStore, type SecretsPort } from "@mendcode/engine-native"
import { createGoalPrompts } from "./goal-prompts"
import { createGoals } from "./goals"
import { createUsageLimit } from "./usage-limit"
import { createQuotaRefresh, windowsSpent, type RefreshProbe } from "./quota-refresh"
import type { CodegraphStatus, CodegraphStatusHub } from "./codegraph-status"
import { graphIndexMode } from "./graph-gate"
import { normalizeQuotaRefresh, type QuotaRefreshProvider } from "@mendcode/protocol/wire"
import { capPermission, declaredRoots, memoryNoticeMeta, memoryNoticeText, restatesRequest, saysItLasts, structuredValidator } from "@mendcode/engine-native"
import { clearRepeats, expiredPending, memoryMaintenance } from "./memory-maintenance"
import { closestLinks } from "./memory-links"
import { closestMemories, CONFLICT_REASON, coveredBy, findContradiction, findDuplicate, findNearDuplicate, normalizeMemoryText, projectNamedIn, quoteSupports, similarFirst } from "./memory-duplicates"
import type { createMemoryExtraction, ExtractedMemory } from "./memory-extraction"
import { createChildTasks, visibleTasks, joinInstructions } from "./child-tasks"
import { activeDescendants } from "./agent-tree"
import { createTaskOwnerWake } from "./task-owner-wake"
import { createRestartResume } from "./restart-resume"
import { createSessionBackground } from "./session-background"
import { createAgentRegistry } from "./agents"
import { createAgentFile } from "./agent-create"
import { generateAgentContent } from "./agent-generate"
import { readEventsWindow, withAgentTitle } from "./events-window"
import { createSecretsService } from "./secrets"
import { createEngineHooks, createExtensions, createPromptFiles, forgetSessionEntries, type DaemonExtensions, type PromptFiles } from "./extensions"
import { foreignCall, OVERLAP_TOOLS } from "./overlap-tools"
import { createExtensionSessions } from "./extension-sessions"
import { createExtensionDialogs, DIALOGS_CAPABILITY } from "./extension-dialogs"
import type { createChildElevation as CreateChildElevation } from "./child-elevation"
import type { createChildApprovals as CreateChildApprovals } from "./child-approvals"
import { createPartLoader } from "./part-loader"
import type { createUnattendedRequests as CreateUnattendedRequests } from "./unattended-requests"
import { createAskedRequests } from "./asked-requests"
import { createStatusScripts } from "./status-scripts"
import { approvalRulePatch, offerFor } from "./approval-rules"
import { createShellHooks } from "./shell-hooks"
import { withShellHooks } from "./shell-hooks-engine"
import { readSessionHistory } from "./session-reader"
import { loadSystemPrompt, createSkillLoader, type SkillLoader } from "@mendcode/engine-native"
import { systemPartsWith } from "./extensions/prompt-files"
import { packageContextCost } from "./package-context"
import { createSessionAutomation, goalPlace } from "./session-automation"
import { lastMeasuredContext, readContextWindow, windowOverride } from "./session-context-window"
import { sessionContextWindow } from "./model-context-window"
import { createMentionRouting, expandAgentMentions, leadingMention } from "./agent-mentions"
import type { createRestSessions } from "./session-rest"
import type { createRestMutations } from "./session-rest-mutate"
import { readRestArchives } from "./session-rest-archives"
import { createServerControl, processMemory } from "./server-control"
import { residentBytes, residentMemoryUsage } from "./resident-memory"
import { createServerConfigExtras } from "./server-config-extras"
import { createSessionHistory } from "./session-history"
import { sessionPanelSavings } from "./session-panel"
import { withExternalAgent, withHandoff } from "./external-turn"
import { createPortableContext, handoffNote } from "./portable-context"
import { createHarnessHistory, harnessContextReport } from "./harness-context"
import { createSideNotes } from "./side-notes"
import type { ContextReport, UsageReport, UsageWasteReport } from "@mendcode/protocol"
import type { SessionStats } from "@mendcode/store"
import { pacer } from "./pacer"

/** Events of a harness session `/context` reads at a time. */
const HARNESS_CONTEXT_PAGE = 1_000
/** How long a provider keeps a cached prompt when nothing says it: the shortest documented lifetime. */
const UNKNOWN_CACHE_LIFETIME_MS = 5 * 60_000
import { createSessionTransfer } from "./session-transfer"
import { createForeignThreads } from "./thread-foreign"
import { createTurnSnapshots, withTurnSnapshots } from "./turn-snapshots"
import { activeRecipe, readRecipes } from "./recipes"
import type { createCompoundHost } from "./compound"
import type { CompoundCall } from "@mendcode/engine-native"
import { catalogChoice, catalogConfig, catalogPresets } from "./catalog-control"
import { createProviderAuth, type ProviderAuthService } from "./provider-auth"
import { addMcpConfig, decideMcpConfig, pendingMcpServers } from "./mcp-config"
import { builtinDir } from "./builtin"
import { installPlugin } from "./extensions/plugin-install"
import { createPluginMetadata } from "./extensions/plugin-metadata"
import type { Completion } from "@mendcode/dream"
import {
  type ModelRole,
  CommandId,
  DREAM_DEFAULT_MAX_TOKENS,
  MAX_PINNED_MEMORIES,
  MEMORY_CATEGORIES,
  memoryCategoryId,
  memoryPolicyFor,
  redactEventText,
  redactSecrets,
  visibleEvents,
  createIdFactory,
  decodeFrame,
  encodeFrame,
  isCompatibleVersion,
  MAX_FRAME_BYTES,
  PROMPT_BODY_MAX_BYTES,
  TEXT_PUT_MAX_BYTES,
  inlineTexts,
  onlyPasted,
  pastedText,
  ATTACHMENT_READ_CHUNK,
  PROTOCOL_VERSION,
  type BlobRef,
  type ClientId,
  type Command,
  type ResolvedCommand,
  type ErrorCode,
  type ForegroundState,
  type Frame,
  type GlobalEvent,
  type MemoryEntry,
  type MemoryId,
  type ModelChoice,
  type DreamTrigger,
  type McpServerStatus,
  type McpStatusReport,
  type MemoryCategoryInfo,
  type MemoryScope,
  type MemoryGraphReport,
  type MemoryLink,
  type MemoryLinkKind,
  type ModelInfo,
  QueueId,
  type SessionEvent,
  type Settings,
  type SessionId,
  type UsageProfile,
  agentRefusal,
  effectiveWorktreeGcDays,
  worktreeCapBytes,
} from "@mendcode/protocol"
import { effectiveSettings, featureOn, modelContextOf } from "@mendcode/protocol/wire"
import {
  createJobScheduler,
  createResourceRegistry,
  createScope,
  createSessionActor,
  realClock,
  type Clock,
  type TimerHandle,
  type EnginePort,
  type GlobalEventDraft,
  type SessionActor,
  type SessionEventDraft,
  type SideQuestion,
  type TurnInput,
} from "@mendcode/kernel"
import { openStore, type Store } from "@mendcode/store"
import type { CreateLoopInput } from "@mendcode/loops"
import { createLazyLoops } from "./lazy-loops"
import { runLoopCheck, workspaceFingerprint } from "./loop-checks"
import { createLoopPort } from "./loop-port"
import { describeTrigger } from "../../loops/src/schedule"
import { LOOP_INTERPRET_SYSTEM, LOOP_INTERPRET_TIMEOUT_MS, loopInterpretRequest, readInterpretation } from "./loop-interpret"
import { createWorktreePort } from "./worktree-port"
import type { GhRun } from "./pr-watch"
import { lazyPrWatch } from "./lazy-pr-watch"
import { hasSavedPrWork } from "./saved-pr-work"
import { lazyReviewSessions } from "./lazy-review-sessions"
import { lazyPrReviewPort } from "./lazy-pr-review-port"
import { createGitWorktrees, isGitCheckout } from "./loop-worktree"
import { lazyWorkflows } from "./lazy-workflows"
import { createWorkflowRouter } from "./workflow-routing"
import { createWorkflowMerge, workflowWorktreeHeld } from "./workflow-merge"
import { createTaskWorktrees } from "./task-worktree"
import { createAutomationLedgerHost } from "./automation-ledger"
import { areaOf, defaultPermissionFor, rolesFor, rolesPatch, shellFor } from "./areas"
import { memoryGraph } from "./memory-graph"
import { checkWindow, dateKey, nextCheckIn, windows } from "./dream-schedule"
import { dreamMachinery, dreamProjectSkip, hasNewMaterial } from "./dream-projects"
import { createEvolutionPromotions } from "./evolution-promotion"
import { createPeers, peerReply, answersFrom, askedBy } from "./peers"
import { createThreads, threadMentions } from "./threads"
import { tierDisabledPackages } from "./package-tier"
import { connectionOrigin, createAgentGate, createPeerOrigin, isHumanTerminal, isProgram, personAnswers, type AgentOrigin } from "./agent-origin"
import { createSessionStarter } from "./session-start"
import { threadAssignments } from "./thread-assignment"
import { markDeviceChat } from "./chat-place"
import { continuationTurnOptions, crossEngineRemoteRefusal, needsHuddleExclusion, REMOTE_HOST_SETTINGS, remoteExecutionCommand, remoteEngineAllowed, remoteEngineRefusal, remoteExecutionSettings, remoteRefusal, remoteTurnOptions, runCapablePeer } from "./remote-policy"
import { SETTINGS_PROPOSAL_LOCAL } from "./settings-tool"
import { createToolInheritance, mergeToolLimits, noToolLimits, type ToolLimits } from "./tool-inheritance"
import { createAgentCommands } from "./agent-commands"
import { ASIDE_SESSION_CHARS, asideTranscript, createAsideStore } from "./aside"
import { ASIDE_FULL_AGENT, ASIDE_READ_AGENT, createAsideSessions } from "./aside-session"
import { RECAP_SYSTEM, RECAP_TIMEOUT_MS, recapPrompt, recapText } from "./recap"
import { readSidebar, sidebarScope, updateSidebar } from "./sidebar"
import { systemReport } from "./system-report"
import { recentContext } from "./recent-context"
import { ACP_MODEL_PREFIX, acpAgentKey } from "../../engine-acp/src/agents"
import { contextLimits, modelCompactAt } from "./context-limits"
import { createIdleCompaction } from "./idle-compaction"
import { queryFiles } from "./files-query"
import { createWorktreeManager } from "./worktrees"
import { createTsmManager } from "./tsm"
import { daemonLogger, stderrLog, type LogLevel } from "./logging"
import { readGitStatus } from "./git-status"
import { readGitBranch } from "./git-branch"
import { searchFiles } from "./files-index"
import { createInteractiveProcesses } from "./interactive-processes"
import { createBackgroundTasks, type BackgroundPort, type InteractivePort, type LoopPort, type PeerPort, type ReviewPort, type WorkflowPort } from "@mendcode/tools"
import { backgroundNotice, isBackgroundNotice, quietNotice, watchNotice } from "./background-notice"
import { createQuietCommands, QUIET_LIMITS } from "./quiet-commands"
import { findModel, PermissionMode } from "@mendcode/protocol"
import { asideRoles, CatalogRefreshError, catalogId, catalogModel, claudeFamilyId, filteredCatalog, imageRefusal, invalidChoice, modelsReport, nearModels, resolveModel, usableEffort, modelEngine, type ModelCatalog } from "./models"
import type { ProviderService } from "./providers"
import { createActivityThrottle } from "./session-activity"
import { createLiveTokens } from "./live-tokens"
import { createUsageToday, localDay } from "./usage-today"
import type { WastePrice } from "./usage-waste"
import { hostedReport, hostsReports, STATS_HERE_EVENTS } from "./report-hosted"
import { createUsageWaste, usageProject } from "./usage"
import { createReleaseControl, type ReleaseOptions } from "./release-control"
import { createUsageWeather, type UsageWeatherService } from "./usage-weather"
import { createIdeBridge, type IdeAdapter } from "./ide"
import { createTuiRequests } from "./tui-requests"
import { createLoopWatch, loopWatchThreshold } from "./loop-watch"
import { typing, yieldToKeys } from "./hosting"
import { DEV_VERSION } from "@mendcode/program"

/** Loop commands that start nothing and change nothing: a peer sends them without limiting the loop. */
const LOOP_READS: ReadonlySet<string> = new Set(["loop.list", "loop.templates", "loop.interpret", "loop.snapshot", "loop.events", "loop.artifacts", "loop.receipt", "loop.export"])

/** A client that cannot keep up is disconnected and resumes later with afterSeq (never unbounded buffering). */
export const MAX_CLIENT_BACKLOG_BYTES = 4 * 1024 * 1024
const REPLAY_PAGE = 500
const RECENT_COMMANDS = 1_000
/** A reply above this many bytes (an attachment chunk, a page of events) is kept for retries in the byte-bounded part only. */
export const RECENT_LARGE_REPLY_BYTES = 16 * 1024
/** Bytes of large replies kept for retries: always at least the newest, since a frame is at most `MAX_FRAME_BYTES`. */
export const RECENT_LARGE_BUDGET_BYTES = 1024 * 1024

/**
 * The answers to recent commands, by command, so a client that retries one (after a reconnect) gets the same answer instead of
 * running it twice. Small answers (acks, ids) are kept by count. Large ones are kept within a byte budget of their own: a terminal
 * hosting its daemon reads every picture it shows in 96 KB chunks and pages of history up to 256 KB, and keeping the last thousand
 * of those held hundreds of MB of base64 text for the rest of the session. Only reads answer that large, and a read run again is
 * harmless, so a large answer that left is no loss; a small one is never pushed out by them.
 */
/** Reads outside `READ_ONLY_COMMANDS` (they hold content a read-only token may not see) that are as safe to run twice. */
const REREAD_SAFE: ReadonlySet<string> = new Set(["attachment.read", "settings.get", "changes.query", "changes.file", "file.view", "scratchpad.get", "prompt.history"])

export function createRecentReplies<T>({ count = RECENT_COMMANDS, largeBytes = RECENT_LARGE_REPLY_BYTES, budget = RECENT_LARGE_BUDGET_BYTES }: { count?: number; largeBytes?: number; budget?: number } = {}) {
  const small = new Map<string, T>()
  const large = new Map<string, { frame: T; bytes: number }>()
  /** Commands whose large answer was let go: they ran. A retry of one that changed something must not run it again (`dropped`). */
  const gone = new Set<string>()
  let largeTotal = 0
  function forget(key: string) {
    small.delete(key)
    gone.delete(key)
    const old = large.get(key)
    if (old) { large.delete(key); largeTotal -= old.bytes }
  }
  return {
    set(key: string, frame: T, bytes: number) {
      forget(key)
      if (bytes <= largeBytes) {
        small.set(key, frame)
        if (small.size > count) small.delete(small.keys().next().value!)
        return
      }
      large.set(key, { frame, bytes })
      largeTotal += bytes
      for (const [oldest, entry] of large) {
        if (largeTotal <= budget || oldest === key) break
        large.delete(oldest)
        largeTotal -= entry.bytes
        gone.add(oldest)
        if (gone.size > count) gone.delete(gone.values().next().value!)
      }
    },
    get(key: string): T | undefined {
      return small.get(key) ?? large.get(key)?.frame
    },
    /** Whether the command ran and its answer, too large to keep, was let go. */
    dropped: (key: string) => gone.has(key),
    get size() { return small.size + large.size },
    get largeBytes() { return largeTotal },
  }
}
/** `storage.clean` without an age and without the retentionDays setting. */
const DEFAULT_RETENTION_DAYS = 90
/** Minutes a background sub-agent's approval waits for the user before it is rejected as timed out (`subagentApprovalTimeout`; 0 never). */
const DEFAULT_SUBAGENT_APPROVAL_TIMEOUT_MINUTES = 10
/** Minutes an approval or question of a session nobody has open waits before it is rejected (`unattendedApprovalTimeout`; 0 never). */
const DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MINUTES = 10
/** `storage.clean` with `compact`: sessions idle this long lose the streaming deltas of their finished messages. */
const DEFAULT_DELTA_IDLE_DAYS = 3
/** How long a settled session waits, with the daemon idle, before its superseded foreground and queue snapshots are deleted. */
const SETTLED_PRUNE_DELAY_MS = 10_000
/** The wait between two small steps of idle maintenance that has more to do. */
const IDLE_STEP_AGAIN_MS = 50
/** After the socket listens, how long start-up work no client waits for (`afterListen`) lets the first terminal open its chat. */
const AFTER_LISTEN_MS = 2_000
const BUSY = new Set(["generating", "tool", "waiting_approval", "compacting", "cancelling"])
/** Sub-agents counted per session for the left list; more than this many at once still shows as this many. */
const MAX_LIVE_AGENTS = 99
/** `meta` keys of engine sub-agents counted as running (`markAgent`); the most a start ends as orphaned. */
const ENGINE_AGENT_MARK = "engine-agent:"
/** How long after an engine says nothing runs in its background a sub-agent still counted there may take to report its end. */
export const LOST_AGENT_MS = 30_000
const MAX_ORPHANED_AGENTS = 200
/** `session.tree`: nodes returned in all, how many forks get their unmerged count, and how deep sub-agents of sub-agents go. */
const TREE_NODES = 400
const TREE_MERGE_COUNTS = 50
const TREE_TASK_DEPTH = 4
const oneLine = (text: string, max: number) => redactSecrets(text).text.replace(/\s+/g, " ").trim().slice(0, max)
/** The session a child in its own worktree came from (its project's agents and trust apply); undefined for any other session. */
const worktreeParent = (task: { parentId: string; worktree?: unknown } | undefined) => (task?.worktree ? task.parentId : undefined)

/** A connection past `hello`: every command it sends after that has a client id. */
type AdmittedConnection = Connection & { clientId: string }
/** What a slice of the command handler (`dispatchCommand`) answers for a command type it does not hold. */
const UNHANDLED: unique symbol = Symbol("unhandled")
type CommandSlice = (connection: AdmittedConnection, command: Command) => Promise<void | typeof UNHANDLED>

/** Images one client may read back before sending them; the oldest goes first. */
const ATTACHED_KEPT = 32

/** Notes that `connection` attached `ref`, so it can draw the image before a message carries it. */
function attachedBy(connection: Connection, ref: BlobRef): BlobRef {
  if (!ref.mime.startsWith("image/")) return ref
  const attached = (connection.attached ??= new Map())
  attached.delete(ref.sha256)
  attached.set(ref.sha256, { bytes: ref.bytes, mime: ref.mime })
  if (attached.size > ATTACHED_KEPT) attached.delete(attached.keys().next().value!)
  return ref
}

type Connection = {
  id: number
  response?(frame: Frame): void
  signal?: AbortSignal
  /** Aborted when the client goes away, so work started for it (a worktree scan) stops. */
  ended?: AbortController
  directory?: string
  trace?: boolean
  /** The images this client just attached, by hash: it may read them back for the prompt's preview before any message carries them. */
  attached?: Map<string, { bytes: number; mime: string }>
  remoteAddress?: string
  peer?: { name: string; hash: string; readOnly: boolean; scope?: "sync" | "sync-run" | "bot"; root?: string; loopback?: boolean; author?: "message" | "command"; request?: string }
  /** The client was started by a session's own shell: it reads, and works only inside that session's authority (agent-origin.ts). */
  agent?: AgentOrigin | undefined
  /** What `hello` said of the client: its name and whether it runs inside another agent's shell (`caller:agent`). Only ever lowers the origin from `cli` to `agent`; see `connectionOrigin`. */
  client?: { name: string; callerAgent: boolean; botHome: boolean }
  rejected?: boolean
  /** Loopback TCP local transport: the per-start secret was presented. */
  localAuthed?: boolean
  authTimer?: ReturnType<typeof setTimeout>
  clientId?: ClientId
  socket: { write(data: Uint8Array): number; end(): void }
  /** Bytes the kernel socket did not accept yet; flushed on `drain`. */
  pending: Uint8Array[]
  backlog: number
  decoder: TextDecoder
  buffer: string
  subscriptions: Map<SessionId, number>
  /** A local terminal that draws extension dialogs (`extension-dialogs` in its hello); nobody else is asked one. */
  dialogs?: boolean
  /** Status-line watches by resolved directory: the function stops this connection's watch. */
  statusWatches: Map<string, () => void>
}

const encoder = new TextEncoder()

function flush(connection: Connection) {
  while (connection.pending.length > 0) {
    const chunk = connection.pending[0]!
    const written = connection.socket.write(chunk)
    connection.backlog -= written
    if (written < chunk.byteLength) {
      connection.pending[0] = chunk.subarray(written)
      return
    }
    connection.pending.shift()
  }
}

/** MCP server control; the process entry passes the manager. Absent in tests and offline engines. */
export interface McpControl extends Omit<McpContentPort, "getPrompt"> {
  cachedPrompts?(directory: string): import("@mendcode/mcp").McpServerPrompt[]
  listPrompts?(directory: string): Promise<{ prompts: import("@mendcode/mcp").McpServerPrompt[]; issues: Array<{ server?: string; message: string }> }>
  getPrompt?(input: { directory: string; server: string; name: string; args: Record<string, string> }): Promise<string | import("@mendcode/protocol").McpPromptResult>
  getPromptResult?(input: { directory: string; server: string; name: string; args: Record<string, string> }): Promise<import("@mendcode/protocol").McpPromptResult>
  debug?(input: { directory: string; server: string }): Promise<import("@mendcode/protocol").McpDebugReport>
  invalidate?(directory?: string): void | Promise<void>
  suspend?(input: { directory?: string; server: string }): Promise<void>
  status(directory: string): Promise<McpStatusReport>
  restart(input: { directory: string; server: string }): Promise<McpServerStatus>
  startAuth?(input: { directory: string; server: string }): Promise<{ url: string; completion: Promise<McpServerStatus> }>
  cancelAuth?(input: { directory: string; server: string }): Promise<void>
  forgetAuth?(input: { directory: string; server: string }): Promise<McpServerStatus>
  connect?(input: { directory: string; server: string }): Promise<McpServerStatus>
  disconnect?(input: { directory: string; server: string }): Promise<McpServerStatus>
  finishAuth?(input: { directory: string; server: string; code: string }): Promise<McpServerStatus>
  waitAuth?(input: { directory: string; server: string; signal?: AbortSignal }): Promise<McpServerStatus>
}

/** What an engine takes from the daemon's extensions: the loaded modules, the engine's interception points and the prompt files. */
export type EngineExtensions = DaemonExtensions & { hooks: EngineHooks; prompts: PromptFiles; reload(directory: string): Promise<UiReloadReport> }

export type DaemonOptions = RemoteListenerOptions & {
  /** Session sync timings (tests shorten them): a device's round interval, a lease's length and how long an idle held session waits before it goes back to the hub. */
  sync?: { tickMs?: number; awayMs?: number; diskFree?: (folder: string) => { freeBytes: number; totalBytes: number } | undefined; leaseMs?: number; idleReleaseMs?: number; followMs?: number; codeRoots?: string[]; roundRequests?: number }
  /**
   * `descendants`: every local client that descends from this process is agent-origin unless the user opened its terminal
   * here. On for the real daemon; off by default so a host that starts its own clients (tests, embeddings) is not refused.
   * Clients that come from a session's shell are recognised either way.
   */
  agentOrigin?: { descendants?: boolean; /** Stands in for the terminal check of an admin approval, where a test's client has no terminal. */ atTerminal?: () => boolean }
  /** Experimental bots: apps whose bots `bot.list` shows in `external` (bot-service.ts). None ships yet. */
  botConnectors?: readonly import("./bot-service").BotConnector[]
  /**
   * Where other programs keep this user's chats, for `threads` (thread-foreign.ts): Codex and Claude Code homes and the previous
   * MendCode's database. Absent: `threads` knows only this daemon's sessions, which is what a private data directory gets.
   */
  foreignThreads?: { homes: Required<import("./session-import-source").ForeignHomes>; v1Db?: string }
  /** Native PTY is opt-in. Tests and embeddings can supply a local driver. */
  pty?: { enabled?: boolean; driver?: PtyDriver }
  /** Model-owned interactive processes (`shell_session`); never reachable from HTTP or remote clients, and independent of `pty`. Tests can supply a local driver. */
  interactive?: { driver?: PtyDriver }
  /** Shorter times for the watch on commands that hang, for tests. */
  quietCommands?: { checkMs: number; quietMs: number }
  /** This machine's readings and how often they are taken, for tests. */
  hostLoad?: { read(): import("./host-load").LoadSample; checkMs: number }
  http?: HttpOptions
  /** The chats the machine's ACP agents keep themselves (`acp.chats`): whether an agent exists here, its list and one chat's replay. Loaded on first use. */
  acpChats?: { known(agent: string): boolean; list(input: { agent: string; cwd?: string; cursor?: string }): Promise<{ supported: boolean; chats: Array<{ id: string; title?: string; cwd?: string; updatedAt?: number }>; next?: string }>; read(input: { agent: string; chatId: string; cwd?: string }): Promise<{ supported: boolean; messages: Array<{ role: "user" | "assistant" | "tool"; text: string }>; truncated: boolean }> }
  /** False disables the adapter's TCP listener; a string enables the loopback session HTTP bridge. */
  httpListen?: boolean | string
  web?: string
  audioPlayer?: AudioPlayer
  /** Dictation test seams: the microphone recorder and the transcription transport. */
  voice?: { recorder?: VoiceRecorder; fetch?: typeof fetch; /** On-device dictation; main.ts gives it, tests leave it out. */ local?: LocalDictation }
  petImages?: import("../../tools/src/tools/image_api").ImageApi
  release?: ReleaseOptions
  computer?: ComputerOptions
  /** Model-owned headless browser (`browser` tool); opt-in, never reachable from HTTP or remote clients. Tests supply a fake driver. */
  browser?: Omit<BrowserOptions, "hasSession">
  dir: string
  /** Package registry and tarball access; tests pass local fakes. Defaults to `npm pack` and `fetch`. */
  packageFetchers?: import("@mendcode/packages").PackageFetchers
  console?: { request?: typeof fetch; openUrl?(url: string): Promise<void>; debounceMs?: number }
  mflowListen?: string
  /** Chat bridge test seams (docs/channels.md): the Telegram and Discord transports, environment and daemon client. */
  channels?: Pick<ChannelsOptions, "fetch" | "env" | "connect" | "discord">
  socketPath: string
  /** `tcp` listens on 127.0.0.1 behind a per-start secret published in `<dir>/mendd.endpoint` (Windows default); `unix` uses `socketPath`. Defaults from the platform and `MENDCODE_V2_LOCAL_TRANSPORT`. */
  localTransport?: LocalTransport
  defaultDirectory?: string
  engine(input: { /** Queue a notice in a session from the engine (Claude Code answered a background task's end on its own). */ notify(sessionId: SessionId, text: string): void; /** A session's summary written ahead started, is ready or is gone (docs/compaction.md, "Compaction ahead"). */ compactionAhead(sessionId: SessionId, state: "writing" | "ready" | "none", reason?: import("@mendcode/protocol").AheadDiscardReason): void; /** Background tasks an engine runs by itself (Claude Code's), listed with the daemon's own shells. */ engineBackground(sessionId: SessionId, tasks: ReadonlyArray<{ id: string; description: string; kind: string; command?: string }>, stop?: (taskId: string) => Promise<void>): void; /** What an engine's background sub-agent does after its turn ended, recorded under that turn. */ engineAgentEvent(sessionId: SessionId, turnId: import("@mendcode/protocol").TurnId, event: import("@mendcode/kernel").EngineEvent): void; trace: import("@mendcode/protocol").TracePort; budget: BudgetPort; /** Records an engine's own calls outside a turn (the permission reviewer) for `/usage`. */ auxiliary: AuxiliaryUsagePort; reasoning: import("@mendcode/engine-native").ReasoningPort; continuity: import("@mendcode/kernel").ContinuityForSession; tasks: import("@mendcode/kernel").TaskPort; clock: Clock; store: Store; grants: GrantStore; runLimits: RunLimitsStore; sessionRules(sessionId: SessionId): readonly import("@mendcode/protocol").PermissionRule[]; emitGlobal(event: GlobalEventDraft): void; secrets: SecretsPort; memory: MemoryAccess; background(sessionId: SessionId): BackgroundPort; interactive(sessionId: SessionId): InteractivePort; workflows(sessionId: SessionId): WorkflowPort; peers(sessionId: SessionId): PeerPort; huddle: import("@mendcode/engine-native").HuddlePort; sessionMeta(sessionId: SessionId): NonNullable<import("@mendcode/tools").ToolContext["sessionMeta"]>; threads(sessionId: SessionId): import("@mendcode/tools").ThreadPort; packages(sessionId: SessionId): import("@mendcode/tools").PackagePort; loops(sessionId: SessionId): LoopPort; bot(sessionId: SessionId): import("@mendcode/tools").BotPort | undefined; today(sessionId: SessionId): import("@mendcode/tools").TodayPort | undefined; blueprint(sessionId: SessionId): import("@mendcode/tools").BlueprintPort | undefined; loopRun: import("@mendcode/engine-native").LoopRunPort; worktrees(sessionId: SessionId): import("@mendcode/tools").WorktreePort; prWatch(sessionId: SessionId): import("@mendcode/tools").PrWatchPort; prReview(sessionId: SessionId): import("@mendcode/tools").PrReviewPort; review(sessionId: SessionId): ReviewPort; goals(sessionId: SessionId): GoalPort; customTools: CustomToolRegistry; skills: SkillLoader; extensionLayers(directory: string): ExtensionLayer[]; agents: AgentPort; plans: { latest(sessionId: SessionId): import("@mendcode/protocol").PlanReview | undefined; pointer?(sessionId: SessionId): string | undefined; roots?(sessionId: SessionId): string[]; anchored?(sessionId: SessionId): void }; extensions: EngineExtensions; recall(sessionId: SessionId): SessionRecallPort; compound(sessionId: SessionId): CompoundCall | undefined; aiConfig(sessionId: SessionId): import("@mendcode/tools").AIConfigPort; inlineShell(text: string): InlineShell[]; computer(sessionId: SessionId): import("@mendcode/tools").ComputerPort; browser(sessionId: SessionId): import("@mendcode/tools").BrowserPort; harness: { args(sessionId: SessionId): string[]; servers(sessionId: SessionId): ReturnType<ReturnType<typeof createHostMcp>["servers"]>; waiting(): boolean; instructions(sessionId: SessionId, harness?: import("./host-mcp").HostHarness): Promise<string | undefined> }; /** The local owner's settings write (`mendcode_settings` after the user approved): saved, announced, followed. */ settingsWrite(patch: Record<string, unknown>): Promise<Settings>; /** Overlap notes (docs/overlap.md): shell and edit calls of every engine that runs its tools here, per repository. */ overlap: import("./repo-overlap").OverlapPort }): EnginePort & { stop?(): void }
  reasoningEvaluator?: import("@mendcode/engine-native").ReasoningEvaluator
  /** Extension diagnostics (load failures, the first error of each extension); defaults to stderr. */
  log?(level: "debug" | "info" | "warn" | "error", message: string): void
  logLevel?: LogLevel
  trace?: boolean
  otlp?: OtlpExporter
  /** Per-handler time limit of extension hooks in ms (HOOK_TIMEOUT_MS by default). */
  extensionHookTimeoutMs?: number
  /** Consecutive failures after which an extension handler is stopped for the session (3 by default); tests lower it. */
  extensionBreakerThreshold?: number
  /** Home folder whose `.agents` and `.claude` skills, commands and agents are read; none when unset (tests stay hermetic). */
  foreignHome?: string
  /** The folder every Today chat is made in (docs/today.md), whatever folder the terminal is in; the user's home when unset. */
  todayDirectory?: string
  /** Whether extensions load at all; defaults to `MENDCODE_EXTENSIONS !== "0"`. */
  extensionsEnabled?: boolean
  /** Whether shell command hooks (`hooks.json`) run at all; defaults to `MENDCODE_HOOKS !== "0"`. */
  shellHooksEnabled?: boolean
  /** `--safe-mode`: reported in `daemon.info`; the host also turns extensions, hooks, MCP and project tools off (docs/tiers.md). Profiles are dropped here. */
  safeMode?: boolean
  clock?: Clock
  cancelGraceMs?: number
  /** A development daemon (docs/dev-mode.md): the PR review watch, Dream and loop triggers never run in it, whatever its settings say. */
  dev?: boolean
  /** Reported in the handshake so clients can detect a stale daemon. */
  buildId?: string
  /** What stayed below the normal priority when the process started (priority.ts); absent when nothing did. */
  priority?: import("./priority").Priority
  mcp?: McpControl
  lsp?: Pick<import("@mendcode/lsp").LspManager, "query"> & Partial<Pick<import("@mendcode/lsp").LspManager, "diagnostics" | "status" | "workspaceSymbols">>
  /** `lsp install`: downloads a builtin server into the LSP cache (main.ts passes `installLspServer` with the cache folder). */
  lspInstall?: (input: { server: "typescript" | "python" | "go"; cwd: string }) => Promise<{ id: string; command?: string[]; already?: boolean; reason?: string }>
  formatter?: Pick<import("@mendcode/lsp").FormatterManager, "status" | "file">
  githubProcess?: GithubProcess
  /** PR watch (docs/pr-watch.md): `gh` runner and poll period; tests inject a fake runner, production runs the user's own `gh` every minute. */
  prWatch?: { run?: GhRun; intervalMs?: number }
  /** The PR reviewer's processes and review children (docs/pr-review.md); tests inject fakes. `noGraph` skips the code graph. */
  prReview?: { hosted?: import("./github").GithubProcess; run?: GhRun; call?: import("./pr-review/publish").GhCall; git?: import("./pr-review/context").GitRun; intervalMs?: number; noGraph?: boolean; sessions?(owner: string, directory: string): import("./pr-review/engine").ReviewSessionFactory }
  /** Where the code graph's indexer reports its counts (`codegraph.status` to local terminals, for the footer). Absent: no counts are sent. */
  codegraphStatus?: CodegraphStatusHub
  /** `codegraph.overview` (the Galaxy panel's code mode): builds or refreshes the code graph of a directory on that explicit request. Absent: the reply says the code graph is off. */
  codeOverview?: import("@mendcode/codegraph").CodeOverview
  /** Which folders the code graph indexes (`/graph`, `codegraph_index`; docs/code-graph.md). Absent: every folder but the home folder. */
  codeGate?: import("@mendcode/codegraph").IndexGate
  /** Builds the code graph of an eligible project when a session opens or a turn begins, and refreshes it past a threshold (feature `graph_autopilot`, docs/code-graph.md). Absent: nothing builds by itself. */
  graphAutopilot?: import("@mendcode/codegraph").GraphAutopilot
  /** Quota refresh probes (docs/usage-limit.md): how the daemon asks each provider for its windows when the user listed it in `quotaRefresh`. Production supplies the engine paths; tests inject fakes and a short tick. No probe is ever sent without the user's setting. */
  quotaRefresh?: { probes?: Partial<Record<QuotaRefreshProvider, RefreshProbe>>; tickMs?: number; random?: () => number }
  /** Hermetic bridge transport for tests; production binds only 127.0.0.1. */
  /** Tests serve the native-tools bridge without a socket. */
  hostMcpListener?: Parameters<typeof createHostMcp>[0]["listen"]
  /** One tool-less completion on the user's Claude login (headless `claude -p`), for the cheap helper calls of a Claude Code session. */
  claudeComplete?: (input: { system: string; prompt: string; images?: import("@mendcode/engine-native").RequestImage[]; signal: AbortSignal; model: ModelChoice }) => Promise<{ text: string; usage?: BudgetUsage | undefined }>
  threadMcpListener?: Parameters<typeof import("./thread-mcp")["createThreadMcp"]>[0]["listen"]
  /** Injectable for tests; defaults to the real OS clipboard reader (osascript/sips, wl-paste/xclip). */
  clipboard?: ClipboardReader
  /** Local IDE adapter; tests provide a fake and never launch a real editor. */
  ide?: IdeAdapter
  /**
   * One tool-less model completion for Dream (and Evolution); without it `dream.run` is refused. `model` is the dream
   * role's model when the engine lets the user choose. Returning the provider's token counts lets the run keep to its
   * budget exactly; a plain string is counted by estimate.
   */
  extractMemory?(job: import("@mendcode/protocol").ExtractionJob, signal: AbortSignal, onUsage?: (usage: BudgetUsage) => void, saved?: readonly string[]): Promise<ExtractedMemory[]>
  dream?: { complete(prompt: string, signal: AbortSignal, model?: ModelChoice): Promise<Completion> }
  /** Whether the schedule and the recovery may run Dream for a folder; the default skips temporary folders, missing folders, linked worktrees and the data directory. */
  dreamEligible?(directory: string): boolean
  /** One tool-less model call (`/btw` side questions); without it they are refused. */
  complete?(input: { system: string; prompt: string; images?: import("@mendcode/engine-native").RequestImage[]; signal: AbortSignal; model?: ModelChoice; onText?(text: string): void }): Promise<string>
  /** Setup helper completion with observed usage when the adapter exposes it. */
  setupTimeoutMs?: number
  setupComplete?(input: { system: string; prompt: string; signal: AbortSignal; model?: ModelChoice; onText?(text: string): void }): Promise<{ text: string; usage?: BudgetUsage | undefined }>
  /** Reported by `daemon.info`. `login` checks the subscription login (never returns the token). */
  info?: { engine: string; model?: string; effort?: string; login?(): Promise<{ ok: boolean; message?: string }>; harnesses?(): Promise<import("./harness-status").HarnessStatus[]> }
  /** Models `/model` can pick from; without it the engine picks its own and choices are refused. */
  models?: ModelCatalog
  /** Local host fakes for compound acceptance tests; production uses isolated git worktrees. */
  compoundHost?: Pick<Parameters<typeof createCompoundHost>[0], "workspace" | "snapshot" | "check">
  /** API-key providers (providers.json); without it the `providers.*` commands are refused. The process entry builds it and feeds its models into `models`. */
  providers?: ProviderService
  providerAuth?: ProviderAuthService
  /** Called after an accepted `daemon.shutdown` once resources are released (the process entry exits here). */
  onShutdown?(): void
  /** A session was deleted: what the process entry keeps for it outside the daemon (One Tree's files) goes too. */
  onSessionRemoved?(sessionId: SessionId): void
  /** A detached daemon stops itself after this long with no client, no work and nothing standing (`keepAliveReport`); unset keeps it running. */
  idleExitMs?: number
  /** Opens an http/https address in the default browser (`url.open`, a click on a link); the system handler by default. */
  openUrl?(url: string): Promise<void>
  /** Opens an image file in the system's viewer, or shows it in its folder (`image.open`); the system handler by default. */
  openImage?(input: { path: string; reveal?: boolean }): Promise<void>
  /** Opens a desktop app by name (`app.open`, a bot card's "Open in <app>"); `open -a` on macOS by default. */
  openApp?(app: string): Promise<void>
  /** The subscription account for `/usage` (name, email, plan); without it the report has no profile. */
  usageProfile?(): Promise<UsageProfile>
  /** A model's public API price (USD per million tokens), for the waste report's dollars: models.dev's, by provider (a subscription by its vendor's API). */
  listPrice?(provider: string, model: string): WastePrice | undefined
  /** Runtime installation is opt-in; omitted in the standard daemon. Never checks releases implicitly. */
  runtimeUpgrade?(input: import("@mendcode/protocol").RestUpgradeInput, signal: AbortSignal): Promise<import("@mendcode/protocol").RestUpgradeResult>
  runtimeInfo?: { version: string; channel: string }
  memoryUsage?(): ReturnType<typeof process.memoryUsage>
  /** Explicit host opt-in. Absent means no weather network access. */
  usageWeather?: UsageWeatherService
}

/**
 * What an engine may do with memory: read the saved entries a session may see (all, or those matching its prompt) and
 * propose new ones. A proposal follows its category's policy: review (pending, the default), auto (saved) or never (dropped).
 */
export type MemoryAccess = {
  request(directory: string, input: import("@mendcode/protocol").MemoryModelInput, sessionId?: string, approved?: boolean): Record<string, unknown>
  saved(directory: string): MemoryEntry[]
  /** Saved memories visible to a session: its profile's user memories, its project's and (with `sessionId`) its own. */
  visible(input: { directory: string; sessionId?: SessionId }): MemoryEntry[]
  /** Those matching any distinctive word of `prompt`, best first; `rank` is bm25 (lower is better). */
  related(input: { directory: string; sessionId?: SessionId; prompt: string; limit: number }): Array<{ memory: MemoryEntry; rank: number }>
  links(memoryIds: MemoryId[]): MemoryLink[]
  /** The consolidated user profile of the area `directory` belongs to, if Dream wrote one. */
  profile(input: { directory: string }): import("@mendcode/protocol").MemoryProfile | undefined
  propose(entry: { scope: MemoryScope; directory?: string; sessionId?: SessionId; text: string; category: string }): { memoryId?: string; outcome: "pending" | "saved" | "dropped" }
  /** Saved memories visible from `directory` and their links. */
  graph(directory: string): MemoryGraphReport
  /** Links two saved memories; undefined when refused. */
  link(input: { from: MemoryId; to: MemoryId; kind: MemoryLinkKind }): MemoryLink | undefined
}

/** The `body.id` of a frame that failed validation, if it is a well-formed command id. */
function rawCommandId(line: string): string | undefined {
  try {
    const id = (JSON.parse(line) as { body?: { id?: unknown } } | null)?.body?.id
    return typeof id === "string" && CommandId.safeParse(id).success ? id : undefined
  } catch {
    return undefined
  }
}

/**
 * Starts the daemon. A start that throws at any point first releases what it had opened (once its store, and with it the data
 * directory, is its own), then rethrows its own error: a failure while tearing down is logged, never reported in its place.
 */
export async function startDaemon(options: DaemonOptions) {
  const started: StartedDaemon = {}
  try {
    return await openDaemon(options, started)
  } catch (error) {
    try { await started.stop?.() }
    catch (teardown) { (options.log ?? stderrLog)("warn", `[DAEMON]: releasing a failed start: ${teardown instanceof Error ? teardown.message : String(teardown)}`) }
    throw error
  }
}
/** Filled by `openDaemon` once its store is open: how a failed start releases what it had opened. */
type StartedDaemon = { stop?: () => Promise<void> }

async function openDaemon(options: DaemonOptions, started: StartedDaemon) {
  if (options.otlp) validateOtlp(options.otlp)
  // Asked for at start (the environment switch): refuse to start. Switched on later (`/tier computer on`): it stays off on such a listener, see `computerOn`.
  const computerLoopback = !options.listen || isLoopbackHost(parseRemoteAddress(options.listen).hostname)
  if (options.computer?.enabled === true && !computerLoopback) throw new Error("Computer control requires a loopback-only daemon listener")
  const computerSwitch = options.computer?.enabled
  const computerOn = () => computerLoopback && (typeof computerSwitch === "function" ? computerSwitch() : computerSwitch === true)
  const remoteConfig = validateRemoteListener(options)
  const sessionHttpConfig = validateSessionHttpListener(typeof options.httpListen === "string" ? options.httpListen : undefined)
  const serverConfig = httpConfig(options.dir, options.http)
  if (serverConfig.enabled && !remoteTokens(options.dir).list().length) throw new Error("HTTP server requires a remote token; create one against --dir first")
  const tokens = remoteTokens(options.dir)
  const backoff = remoteBackoff()
  const clock = options.clock ?? realClock
  const pty = createPtyService({ enabled: options.pty?.enabled ?? serverConfig.pty, ...(options.pty?.driver ? { driver: options.pty.driver } : {}), now: () => clock.now(), active: (peer) => { try { return tokens.active(peer) } catch { return false } } })
  const clipboard = options.clipboard ?? createClipboardReader()
  const ide = createIdeBridge(options.dir, options.ide)
  const tuiControl = createTuiControl(options.dir)
  // `auto` follows the model of each call; outside a session (status, sources, /setup) it reads the project's main model.
  const promptModel = (directory: string) => resolveModel({ role: "main", roles: rolesFor(store.settings.get(), directory), catalog }).model
  const promptModes = createPromptModes(options.dir, { defaultModel: promptModel })
  const projectControl = createProjectControl({ dir: options.dir, settings: () => store.settings.get(), now: () => clock.now(), model: promptModel })
  const promptInstructions = projectControl.instructions
  let promptPackaged: ReturnType<typeof loadSystemPrompt> | undefined
  /** Set by `stop()`; declared before the store opens, since a start that fails runs `stop()` from wherever it got to. */
  let stopped = false
  /** Since when nothing has needed this daemon: no client, no work, nothing standing. */
  let unneededSince: number | undefined
  /** A restart asked while work ran (`daemon.shutdown` with `whenIdle`): it stops the daemon once that work ends. */
  let restartWhenIdle: ReturnType<typeof setInterval> | undefined
  /** With `idleExitMs`: stops a daemon nothing has needed for that long. Armed once start has finished. */
  let idleWatch: ReturnType<typeof setInterval> | undefined
  const storeWarnings: string[] = []
  let warnStore = (message: string) => { storeWarnings.push(message) }
  const store = openStore({ dir: options.dir, now: () => clock.now(), warn: (message) => warnStore(message), groupCommits: true, deferFileCheck: true,
    unpackImage: async bytes => (await import("./unpack-image")).unpackOffThread(bytes) })
  // From here the data directory is this daemon's (the store holds its writer lock): a start that fails from now on releases it.
  started.stop = stop
  /**
   * Start-up work no client waits for, run once the socket listens and the first requests (a terminal's hello, its chat) had their
   * turn: a start answers in the same time on a data directory of years as on a new one.
   */
  const afterListen: Array<() => unknown> = [() => store.privacy.checkFiles()]
  // Session sync loads near the end of start: a device's copies of hub chats refuse local writes from here on, the restart's own repairs included.
  if (existsSync(path.join(options.dir, "sync.json"))) store.guardMirrors()
  // Saved loops need recovery at launch. Finish their import before arming any startup timers;
  // an empty store leaves the scheduler module unevaluated until a loop is used.
  const configuredLoops = store.loops.all().length ? await import("@mendcode/loops") : undefined
  // Instruction URLs in the user's settings are downloaded ahead, so the first prompt already has them (remote-instructions.ts).
  void remoteInstructions(options.dir).prefetch(store.settings.get().instructions ?? [])
  if (options.models) options = { ...options, models: filteredCatalog(options.models, () => store.settings.get()) }
  const worktrees = createWorktreeManager({ dir: options.dir, sessions: (directory) => store.listSessions({ directory, limit: 100 }).map((session) => session.sessionId), focus: (directory) => promptModes.status(directory).focusID })
  const evolutionPromotions = createEvolutionPromotions({ store, dir: options.dir, now: () => clock.now() })
  const tsm = createTsmManager({ dir: options.dir, worktrees })
  let github: ReturnType<typeof import("./github").createGithub> | undefined
  const githubProcess: GithubProcess = async (input) => (await import("./github")).githubProcess(input)
  const ghProcess: GhRun = async (input) => (await import("./pr-watch")).ghProcess(input)
  const ids = createIdFactory({ now: () => clock.now() })
  const registry = createResourceRegistry()
  const root = createScope({ name: "mendd", clock, registry })
  const audio = createActivityAudio({ dir: options.dir, clock, ...(options.audioPlayer ? { player: options.audioPlayer } : {}) })
  /** Opt-in dictation (`voice.enabled`): the daemon alone records and uploads; never reachable from remote clients. */
  const voice = createVoice({ dir: options.dir, clock, settings: () => effectiveSettings(store.settings.get(), { safeMode: options.safeMode }), recorder: options.voice?.recorder ?? createVoiceRecorder(), ...(options.voice?.local ? { local: options.voice.local } : {}), allowed: () => featureOn(store.settings.get(), "voice", { safeMode: options.safeMode === true }), live: (owner, update) => { const connection = owner as Connection; if (connections.has(connection)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: { type: "voice.live", gseq: 0, at: clock.now(), ...update } }) }, ...(options.providers?.imageTransport ? { credentials: (provider: string) => options.providers!.imageTransport!(provider) } : {}), ...(options.voice?.fetch ? { fetch: options.voice.fetch } : {}) })
  const connections = new Set<Connection>()
  const huddleOn = () => featureOn(store.settings.get(), "huddle", { safeMode: options.safeMode })
  let huddleHost: Promise<ReturnType<typeof import("./huddle-host").createHuddleHost>> | undefined
  const huddles = () => huddleHost ??= import("./huddle-host").then(({ createHuddleHost }) => {
    const host = createHuddleHost(store, (message) => {
      const members = host.members(message.room)
      for (const connection of connections) {
        if (connection.rejected || connection.agent || connection.client?.callerAgent || connection.peer && (connection.peer.scope !== undefined || connection.peer.readOnly || !activePeer(connection))) continue
        for (const session of members) {
          if (!connection.subscriptions.has(session)) continue
          const directory = store.sessionDirectory(session)
          const base = connection.directory ?? (connection.remoteAddress ? options.defaultDirectory ?? process.cwd() : undefined)
          // A live message is delivered only where `huddle.read` would give it.
          if (!directory || sessionTargetAllowed(connection.directory, directory, false) === false || connection.remoteAddress && !knownProjectDirectory(directory) || base && usageProject(canonicalDir(directory)).id !== usageProject(canonicalDir(base)).id) continue
          send(connection, { v: PROTOCOL_VERSION, kind: "global", body: { type: "huddle.message", gseq: 0, at: clock.now(), message } })
          break
        }
      }
    }, (message) => logLine("warn", message), huddleOn)
    return host
  })
  /** `attachment.put` pieces of a file still being sent, by connection and upload id (a long paste as text). */
  const partialUploads = new Map<string, { pieces: Uint8Array[]; bytes: number; at: number }>()
  /** Whose unfinished upload it is: each HTTP request is a connection of its own, so there the token owns it. */
  const uploadOwner = (connection: Connection) => connection.remoteAddress === "http" && connection.peer ? `http-${connection.peer.hash}:` : `${connection.id}:`
  const trace = createTracing({ dir: options.dir, enabled: () => options.trace === true || [...connections].some((connection) => connection.trace === true), openTelemetry: () => store.settings.get().experimental?.openTelemetry === true, ...(options.otlp ? { exporter: options.otlp } : {}) })
  const tracedTurns = new Map<SessionId, { turnId: import("@mendcode/protocol").TurnId; span: ReturnType<typeof trace.start> }>()
  let mflowListener: ReturnType<typeof Bun.serve> | undefined
  const mflow = createMflow({ dir: options.dir, now: () => clock.now(), listener: () => mflowListener?.url.origin })
  const actors = new Map<SessionId, SessionActor>()
  /** Background tasks Claude Code runs for a session, as it last reported them; shown with the daemon's own shells (`background.list`). */
  const engineTasks = new Map<SessionId, Array<{ id: string; description: string; kind: string; command?: string; startedAt: number }>>()
  /** Background agents an engine runs inside its own process (Claude Code's): stopping the daemon stops that process, so they are running work. */
  /** How to stop one of a session's engine tasks (Claude Code's `stop_task`), while it has any. */
  const engineTaskStops = new Map<SessionId, (taskId: string) => Promise<void>>()
  const engineJobs = () => [...engineTasks.values()].reduce((count, tasks) => count + tasks.length, 0)
  let setupDone = false
  const earlyForeground = new Map<SessionId, ForegroundState>()
  /**
   * Background jobs that are work in hand. A nightly Dream still waiting for every session to rest is not: it has done nothing, and a
   * stop leaves it to the next start (`interruptedDreams`). Counted, it kept memory from being collected and a restart from happening
   * for as long as any chat worked.
   */
  const liveJobs = () => scheduler.snapshot().reduce((count, job) => count + (job.jobType === "dream" && job.state === "scheduled" ? 0 : 1), 0)
  const idleGc = createIdleGc({ clock, busy: () => [...actors.values()].some(actorWorking) || liveJobs() > 0 || engineJobs() > 0 })
  /** A session with something in flight that a restart or a reload would drop: a turn, or a compaction (which has no turn of its own). */
  const actorWorking = (actor: SessionActor) => { const now = actor.snapshot(); return Boolean(now.turnId) || now.foreground === "compacting" }
  const recentCommands = createRecentReplies<Frame>()
  const serverEventObservers = new Set<(event: import("@mendcode/protocol").RestServerEvent) => void>()
  const disposingDirectories = new Set<string>()
  let disposingGlobal = false
  function publishServerEvent(event: SessionEvent | GlobalEvent) {
    if (!serverEventObservers.size) return
    const { type, ...properties } = event
    const directory = "sessionId" in event ? store.sessionDirectory(event.sessionId) : "directory" in event ? event.directory : undefined
    let projectedType: string = type
    if (event.type === "server.lifecycle") projectedType = event.change === "upgraded" ? "installation.updated" : event.directory ? "server.instance.disposed" : "server.disposed"
    const value = JSON.parse(redactSecrets(JSON.stringify({ directory: directory ?? "global", payload: { id: "seq" in event ? `${event.sessionId}:${event.seq}` : event.type === "quick.reply" ? `quick:${event.queueId}` : `global:${event.gseq}`, type: projectedType, properties } })).text) as import("@mendcode/protocol").RestServerEvent
    for (const observe of serverEventObservers) try { observe(value) } catch { serverEventObservers.delete(observe) }
  }
  let nextConnection = 1

  const logLine = daemonLogger(() => options.logLevel ?? store.settings.get().logLevel ?? "INFO", options.log ?? stderrLog)
  warnStore = (message) => logLine("warn", message)
  for (const message of storeWarnings.splice(0)) warnStore(message)
  /** A loop held past a second says so in the log, with the commands it happened under (docs/performance.md). */
  const loopWatch = createLoopWatch({ log: (message) => logLine("warn", message), thresholdMs: loopWatchThreshold(process.env), facts: () => `rss ${Math.round(process.memoryUsage.rss() / 1048576)} MB` })

  /** Pasted secrets (K1): markers in everything stored or shown to the model, values only in the encrypted store and in tool runs. */
  const secrets = createSecretsService({ store, log: logLine })
  /** Opt-in Telegram and Discord bridges: idle (no network, no listener) until channels.json enables one. */
  const channels = createChannels({ dir: options.dir, socketPath: options.socketPath, now: () => clock.now(), mask: (sessionId, text) => secrets.mask(sessionId as SessionId, text), log: (level, message) => logLine(level, message), transcribe: (clip) => voice.transcribe(clip), ...options.channels })

  /** Text a user typed with its secrets swapped for markers; `undefined` (with the reply sent by the caller) when the key file is unusable. */
  function captured(sessionId: SessionId, text: string): { text: string } | { ok: false; code: ErrorCode; message: string } {
    const result = secrets.capture(sessionId, text)
    return "error" in result ? { ok: false, code: "internal", message: result.error } : result
  }

  /** An answer the user typed, as the session it is for gets it: pasted secrets are markers in its text and hidden in its list. */
  function safeAnswer<A extends string[][] | undefined>(sessionId: SessionId, answer: { text: string; answers: A }): { text: string; answers: A } | { ok: false; code: ErrorCode; message: string } {
    const swapped = captured(sessionId, answer.text)
    return "ok" in swapped ? swapped : { text: swapped.text, answers: answer.answers?.map((each) => each.map((text) => redactSecrets(text).text)) as A }
  }

  /** Answers of recent `user.submit` calls by session and `clientRequestId` (bounded), so a retried send is not queued twice. */
  const submitRequests = new Map<string, { ok: true; result?: Record<string, unknown> }>()
  function rememberRequest(key: string, answer: { ok: true; result?: Record<string, unknown> }) {
    submitRequests.set(key, answer)
    if (submitRequests.size > 1000) submitRequests.delete(submitRequests.keys().next().value!)
  }

  /** Only the native engine has a point between tool results where a queued message can join the running turn; Claude Code, Codex and ACP turns cannot take one. */
  /** The session's main model and the external harness that runs it (none for the native engine). */
  function sessionRunner(sessionId: SessionId) {
    if (options.info?.engine !== "native") return undefined
    const directory = store.sessionDirectory(sessionId)
    if (!directory) return undefined
    const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }
    const model = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), directory), catalog })
    return { model, engine: modelEngine(model, catalog) }
  }

  /** Claude Code and pi take a message typed while they work into the running turn on their own; the native engine does it after tool results. */
  const harnessSteers = (engine: ReturnType<typeof modelEngine>) => engine === "claude" || engine === "pi"

  function engineTakesSteer(sessionId: SessionId): boolean {
    const runner = sessionRunner(sessionId)
    if (!runner) return false
    return runner.engine ? harnessSteers(runner.engine) : !runner.model.model.startsWith("acp:")
  }

  /**
   * The queue policy: the user's, else `after-tools` wherever the engine takes a message mid-turn (MendCode's own, Claude Code,
   * pi), as Claude Code does; Codex and ACP agents wait for the response.
   */
  function queueModeOf(sessionId: SessionId) {
    return store.settings.get().queue?.mode ?? (engineTakesSteer(sessionId) ? "after-tools" as const : undefined)
  }

  /**
   * Background shell tasks of every session; one that ends on its own tells its session with a notice. A running turn reads it after its
   * next tool result (so the model that started the task is not left waiting for it); an idle session is woken by it, and after a user
   * cancel it waits for the user (FC-13).
   */
  // Commands the agent leaves running have no cap unless the user sets `processLimits` (docs/interactive-tools.md); read at each start and sweep.
  const minutesToMs = (minutes: number | undefined) => minutes === undefined ? undefined : minutes * 60_000
  const interactive = createInteractiveProcesses({ ...(options.interactive?.driver ? { driver: options.interactive.driver } : {}), caps: () => { const limits = store.settings.get().processLimits; return { idleMs: minutesToMs(limits?.idleMinutes), maxLifetimeMs: minutesToMs(limits?.lifetimeMinutes) } } })
  // The exit notice is dropped unread once shell_output gave the model that task's exit and final output itself.
  const background: ReturnType<typeof createBackgroundTasks> = createBackgroundTasks({ lifetimeMs: () => minutesToMs(store.settings.get().processLimits?.lifetimeMinutes), onExit: (sessionId, task, tail) => void actorFor(sessionId as SessionId)?.notify(backgroundNotice(task, tail, undefined, (text) => secrets.mask(sessionId as SessionId, text)), undefined, false, "steer", true, () => background.exitShown(sessionId, task.id)), onWatch: (sessionId, task, lines, final) => void actorFor(sessionId as SessionId)?.notify(watchNotice(task, lines.map((line) => secrets.mask(sessionId as SessionId, line)), final, (text) => secrets.mask(sessionId as SessionId, text)), undefined, false, "steer", true) })

  /** A command that hangs never ends, so nothing above speaks of it: its session is told once (docs/interactive-tools.md). */
  const quietCommands = createQuietCommands({
    processes: () => agentProcesses.running(),
    quietMs: () => minutesToMs(store.settings.get().processLimits?.quietMinutes) ?? options.quietCommands?.quietMs ?? QUIET_LIMITS.quietMs,
    ...(options.quietCommands ? { checkMs: options.quietCommands.checkMs } : {}),
    report: (quiet) => {
      const sessionId = quiet.sessionId as SessionId
      logLine("warn", `[DAEMON]: ${quiet.name} (pid ${quiet.pid}) of session ${sessionId} has done nothing for ${Math.round(quiet.quietMs / 60_000)} min`)
      void actorFor(sessionId)?.notify(quietNotice(quiet, (text) => secrets.mask(sessionId, text)), undefined, false, "steer", true, () => !quietCommands.stillQuiet(quiet))
    },
  })

  /** This machine's load while chats work (docs/host-load.md): the module loads with the first turn while `load_watch` is on. */
  const loadWatchOn = () => featureOn(store.settings.get(), "load_watch", { safeMode: options.safeMode === true })
  let hostLoad: import("./host-load").HostLoad | undefined
  let hostLoadLoading: Promise<void> | undefined
  let hostLoadShown: GlobalEvent | undefined
  function watchHostLoad() {
    if (!loadWatchOn()) return
    if (hostLoad) return hostLoad.arm()
    hostLoadLoading ??= import("./host-load").then(({ createHostLoad, createLoadReader }) => {
      if (stopped) return
      hostLoad = createHostLoad({
        read: options.hostLoad?.read ?? createLoadReader({ folder: options.dir }),
        ...(options.hostLoad ? { checkMs: options.hostLoad.checkMs } : {}),
        working: () => loadWatchOn() && ([...actors.values()].some(actorWorking) || background.listAll().some((task) => task.status === "running")),
        enabled: loadWatchOn,
        processes: () => agentProcesses.running(),
        publish: ({ top, ...report }) => {
          const sessionId = top?.sessionId as SessionId | undefined
          const title = sessionId && store.hasSession(sessionId) ? store.sessionInfo(sessionId)?.title?.trim().slice(0, 200) : undefined
          const body: GlobalEvent = { type: "host.load", gseq: 0, at: clock.now(), ...report, ...(top ? { top: { name: top.name.slice(0, 200), cores: top.cores, ...(sessionId ? { sessionId } : {}), ...(title ? { title } : {}) } } : {}) }
          hostLoadShown = report.kinds.length ? body : undefined
          if (report.kinds.length) logLine("warn", `[DAEMON]: the machine is overloaded (${report.kinds.join(", ")})${report.load !== undefined ? `, load ${report.load} on ${report.cores} cores` : ""}${top ? `, most by ${top.name}` : ""}`)
          publishServerEvent(body)
          for (const connection of connections) if (isHumanTerminal(connection)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body })
        },
      })
      hostLoad.arm()
    }).catch((error) => { hostLoadLoading = undefined; logLine("warn", `[DAEMON]: the load watch did not start: ${error instanceof Error ? error.message : String(error)}`) })
  }

  /** Where extensions are found for a project: what ships with MendCode, enabled profiles, then the user's and the project's own folders. */
  const builtin = builtinDir(options.dir)
  // Safe mode drops every installed profile (user and project); MendCode's own folder and the user's and project's own folders stay.
  const runtimeDisabledPackages = () => [...(store.settings.get().disabledProfiles ?? []), ...tierDisabledPackages(store.settings.get())]
  /** What a profile's `compatibility` is checked against when it is installed or enabled. */
  const packageHost: PackageHost = { appVersion: options.runtimeInfo?.version ?? DEV_VERSION, apiVersion: EXTENSION_API_VERSION }
  const layersFor = (directory: string) => extensionLayers({ userDir: options.dir, directory: path.resolve(directory), disabled: runtimeDisabledPackages(), disabledResources: store.settings.get().disabledProfileResources ?? [], builtinDir: builtin })
    .filter((layer) => !options.safeMode || !layer.pkg || layer.pkg === BUILTIN_PACKAGE)
  /**
   * The layers the skill, command and agent loaders read: `layersFor` plus the data-only `.agents` and `.claude` folders (settings
   * `foreignResources`, default on) and the `.mendcode` folders of the project's parent folders inside its repository.
   */
  const resourceLayersFor = (directory: string) => {
    const layers = layersFor(directory)
    const parents = ancestorLayers({ directory: path.resolve(directory), userDir: options.dir, ...(options.foreignHome ? { home: options.foreignHome } : {}) })
    const foreign = store.settings.get().foreignResources === false ? { user: [], project: [] } : foreignLayers({ directory: path.resolve(directory), home: options.foreignHome })
    return withForeignLayers(layers, { user: foreign.user, project: [...parents, ...foreign.project] }, options.dir)
  }
  const packageCatalog = createPackageCatalog({ capabilities: () => featureOn(store.settings.get(), "profile_capabilities"), host: packageHost, userDir: options.dir, now: clock.now, disabled: () => store.settings.get().disabledProfiles ?? [], runtimeDisabled: runtimeDisabledPackages, disabledResources: () => store.settings.get().disabledProfileResources ?? [], ...(options.packageFetchers ? { fetchers: options.packageFetchers } : {}), layers: layersFor, promptMode: (directory) => promptModes.status(directory).mode, setDisabled: (keys) => {
    const settings = store.settings.set({ disabledProfiles: keys.length ? keys : null })
    globalSink.append({ type: "settings.changed", settings })
  }, setDisabledResources: (keys) => {
    const settings = store.settings.set({ disabledProfileResources: keys.length ? keys : null })
    globalSink.append({ type: "settings.changed", settings })
  }, reload: (directory) => reloadPackages(directory) })
  const packageAuthoring = createPackageAuthoring({ settings: () => store.settings.get(), prompt: (directory) => promptModes.status(directory), tui: () => tuiControl.run({ operation: "status" }).profile, now: clock.now, reload: (directory) => reloadPackages(directory) })
  /** After a profile is installed, enabled, disabled, removed or edited: the MCP server set is rebuilt (stale servers stop) before the UI reloads. */
  const reloadPackages = async (directory: string) => {
    await options.mcp?.invalidate?.()
    return uiReload.reload(directory)
  }

  type ManagedCommand = Extract<Command, { type: "profiles.list" | "profiles.install" | "profiles.capture" | "profiles.remove" | "profiles.restore" | "profiles.enable" }>
  async function managePackages(command: ManagedCommand): Promise<Record<string, unknown>> {
    const directory = path.resolve(command.directory)
    if (command.type === "profiles.capture") {
      // The stored profile becomes a profile's look, installed through the same audit and look claim as any folder.
      const staged = stageCapturedLook({ userDir: options.dir, name: command.name, profile: tuiControl.run({ operation: "status" }).profile })
      try {
        const report = await managePackages({ ...command, type: "profiles.install", source: staged.dir, scope: "user" })
        return { ...report, skipped: staged.skipped }
      } finally { staged.cleanup() }
    }
    const setDisabled = (keys: string[]) => globalSink.append({ type: "settings.changed", settings: store.settings.set({ disabledProfiles: keys.length ? keys : null }) })
    try {
      if (command.type === "profiles.install") {
        const installed = await installPackage({ spec: command.source, scope: command.scope, userDir: options.dir, directory, replace: command.replace === true, now: clock.now, host: packageHost, ...(options.packageFetchers ? { fetchers: options.packageFetchers } : {}) })
        const key = packageKey(command.scope, installed.name)
        const disabled = store.settings.get().disabledProfiles ?? []
        const next = disabled.filter((entry) => entry !== key)
        if (next.length !== disabled.length) setDisabled(next)
        // Installing enables it, so it claims the look like `profiles.enable` does; when another profile owns the look this one stays installed but off.
        try { claimLook({ userDir: options.dir, directory, key, disabled: runtimeDisabledPackages() }) } catch (error) {
          if (error instanceof LookOwnedError) { setDisabled([...new Set([...next, key])]); await reloadPackages(directory) }
          throw error
        }
      }
      if (command.type === "profiles.remove") {
        if (!removePackage({ name: command.name, scope: command.scope, userDir: options.dir, directory, purge: command.purge === true, now: clock.now }))
          throw new PackageNotInstalledError(`${packageKey(command.scope, command.name)} is not installed`)
        releaseLook({ userDir: options.dir, directory, key: packageKey(command.scope, command.name) })
      }
      if (command.type === "profiles.restore") {
        restorePackage({ name: command.name, scope: command.scope, userDir: options.dir, directory, removedAt: command.removedAt })
        // Back from the Trash it stays off until the user enables it (which checks it again).
        setDisabled([...new Set([...(store.settings.get().disabledProfiles ?? []), packageKey(command.scope, command.name)])])
      }
      if (command.type === "profiles.enable") {
        const pkg = listPackages({ userDir: options.dir, directory }).find((item) => item.key === command.key)
        if (!pkg) throw new PackageError(`${command.key} is not installed`)
        if (command.enabled && pkg.manifest) {
          const incompatible = manifestCompatProblem(pkg.manifest, packageHost)
          if (incompatible) throw new PackageError(`${command.key} ${incompatible}`)
        }
        // Claiming the look can refuse (another profile owns it); that happens before anything is changed.
        const claim = command.enabled ? claimLook({ userDir: options.dir, directory, key: command.key, disabled: runtimeDisabledPackages(), ...(command.switch ? { switch: true } : {}) }) : undefined
        if (!command.enabled) releaseLook({ userDir: options.dir, directory, key: command.key })
        const current = store.settings.get().disabledProfiles ?? []
        setDisabled(command.enabled ? [...new Set([...current.filter((key) => key !== command.key), ...(claim?.off ? [claim.off] : [])])] : [...new Set([...current, command.key])])
      }
    } catch (error) {
      if (error instanceof PackageError) throw error
      throw error
    }
    if (command.type !== "profiles.list") await reloadPackages(directory)
    const packages = listPackages({ userDir: options.dir, directory, disabled: runtimeDisabledPackages() })
    const layers = resourceLayersFor(directory)
    for (const pkg of packages) {
      const cost = packageContextCost(pkg, layers.find((layer) => layer.dir === pkg.dir))
      if (cost) Object.assign(pkg, { contextCost: cost })
    }
    return { directory, packages }
  }

  const selfPackagePorts = new Map<SessionId, import("@mendcode/tools").PackagePort>()
  const selfPackages = (sessionId: SessionId) => {
    let port = selfPackagePorts.get(sessionId)
    if (!port) {
      const directory = store.sessionDirectory(sessionId)
      if (!directory) throw new PackageError("Session directory unavailable")
      port = createSelfPackages({ userDir: options.dir, directory, host: packageHost, local: () => !options.safeMode && featureOn(store.settings.get(), "profile_tools") && store.meta.get(`session.local-tools.restricted:${sessionId}`) !== "true", trusted: () => (store.settings.get().trustedToolDirs ?? []).includes(canonicalDir(directory)), disabled: runtimeDisabledPackages, disabledResources: () => store.settings.get().disabledProfileResources ?? [], layers: () => resourceLayersFor(directory), manage: (command) => managePackages(command as ManagedCommand), catalog: (command) => packageCatalog(command as Parameters<typeof packageCatalog>[0]) })
      selfPackagePorts.set(sessionId, port)
    }
    return port
  }

  /** Script-backed status lines of watched projects; sent only to the connections watching that directory. */
  const statusLines = createStatusScripts({
    clock,
    layersFor,
    isTrusted: (directory) => (store.settings.get().trustedToolDirs ?? []).includes(canonicalDir(directory)),
    quotas: () => store.latestQuota(),
    publish: (line) => {
      const event: GlobalEvent = { type: "status.line", gseq: 0, at: clock.now(), ...line }
      for (const connection of connections) if (connection.clientId && connection.statusWatches.has(line.directory)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
  })

  /** Custom tools of every layer's `tools/`; project ones (the project's own and its profiles') once the directory is trusted. */
  const customTools = createCustomToolRegistry({ userDir: options.dir, trustedDirs: () => store.settings.get().trustedToolDirs ?? [], layers: layersFor })

  /**
   * Extensions (TypeScript modules: hooks, tools, commands): loaded lazily per directory, project ones only in directories
   * trusted for project tools (the same `trustedToolDirs` and matching as custom tools). `MENDCODE_EXTENSIONS=0` turns them off.
   */
  const extensionsEnabled = options.extensionsEnabled ?? process.env.MENDCODE_EXTENSIONS !== "0"
  /** Scripted-run limits (`session.run.configure`) and an extension's `setActiveTools`: the engine reads them, they die with the session. */
  const runLimits = createRunLimitsStore()
  /** The tool limits of a turn follow what it starts: sub-agents, workflow agents and loops (tool-inheritance.ts). */
  const toolInheritance = createToolInheritance({ store, runLimits })
  const manager = createExtensions({
    dataDir: options.dir,
    layersFor,
    isTrusted: (directory) => {
      const canonical = canonicalDir(directory)
      return (store.settings.get().trustedToolDirs ?? []).some((trusted) => trusted === canonical || canonicalDir(trusted) === canonical)
    },
    notify: (sessionId, text) => void actorFor(sessionId as SessionId)?.notify(text),
    log: logLine,
    enabled: extensionsEnabled,
    isDisabled: (name) => (store.settings.get().disabledExtensions ?? []).includes(name),
    tier: () => store.settings.get().tier,
    // `api.toast`: shown on this machine's terminals only, never stored and never part of the model's context.
    feedback: ({ extension, text, level, action }) => {
      const event: GlobalEvent = { type: "extension.feedback", gseq: 0, at: clock.now(), extension, text, level, ...(action ? { action } : {}) }
      for (const connection of connections) if (connection.clientId && !connection.remoteAddress && !connection.peer) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
    ...(options.extensionHookTimeoutMs ? { hookTimeoutMs: options.extensionHookTimeoutMs } : {}),
    ...(options.extensionBreakerThreshold ? { breakerThreshold: options.extensionBreakerThreshold } : {}),
    // `api.setModel`, `setThinkingLevel`, `setActiveTools`, `sendUserMessage`: what `/model`, a narrower tool list and a typed message do, nothing more.
    sessions: createExtensionSessions({
      directory: (sessionId) => store.hasSession(sessionId) ? store.sessionDirectory(sessionId) : undefined,
      current: (sessionId) => resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog }),
      engineOf: (sessionId) => {
        if (options.info?.engine && options.info.engine !== "native") return options.info.engine
        const model = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
        return model.model.startsWith("acp:") ? acpAgentKey(model.model) : modelEngine(model, catalog) ?? "native"
      },
      catalog: async (directory) => {
        await catalog.refresh?.()
        const extra = catalog.selectable ? await manager.providerModels(directory) : []
        return extra.length ? { ...catalog, list: () => [...catalog.list().filter((model) => !extra.some((item) => item.id === model.id)), ...extra] } : catalog
      },
      choose: (sessionId, choice) => {
        store.setSessionModel(sessionId, choice)
        usageLimit.revalidate(sessionId)
        reasoning.port.manual(sessionId)
      },
      runLimits,
      userMessages: (sessionId, query) => store.userMessages(sessionId, query),
      submit: async (sessionId, text, delivery) => {
        const actor = actorFor(sessionId)
        if (!actor) return { ok: false, error: "sendUserMessage: unknown session" }
        const swapped = captured(sessionId, text)
        if ("ok" in swapped) return { ok: false, error: `sendUserMessage: ${swapped.message}` }
        const result = await actor.handle({ id: ids("command"), clientId: extensionClientId, type: "user.submit", sessionId, text: swapped.text, attachments: [], ...(delivery === "steer" ? { delivery: "steer" as const } : {}) })
        return result.ok ? { ok: true } : { ok: false, error: `sendUserMessage: ${result.message}` }
      },
    }),
    dialogs: { ask: (request) => extensionDialogs.ask(request) },
    memory: {
      directory: (sessionId) => store.hasSession(sessionId as SessionId) ? store.sessionDirectory(sessionId as SessionId) : undefined,
      recall: async (directory, input) => (await import("./memory-package-api")).recallMemory(packageMemory(), directory, input),
      contribute: async (sessionId, input) => (await import("./memory-package-api")).contributeMemory({ ...packageMemory(), id: () => ids("memory"), changed: (memoryId, change) => announceMemory(memoryId, change) }, { sessionId: sessionId as SessionId, input }),
    },
    flagValues: (sessionId) => sessionFlags(sessionId as SessionId),
    sessionExists: (sessionId) => store.hasSession(sessionId as SessionId),
    now: () => clock.now(),
  })
  const extensionClientId = ids("client")
  /** The extension flags (`--name`, `--name=value`) the CLI invocation of a session passed, kept with the session (`extensions.flags`). */
  const sessionFlags = (sessionId: SessionId): Record<string, string | boolean> | undefined => {
    const stored = store.meta.get(`session.extension-flags:${sessionId}`)
    if (!stored) return undefined
    try { return JSON.parse(stored) as Record<string, string | boolean> } catch { return undefined }
  }
  /** Extension dialogs (`api.ui`): asked as the session's async questions, shown only where a local terminal declared it draws them. */
  const extensionDialogs = createExtensionDialogs({
    canShow: (sessionId) => [...connections].some((connection) => connection.dialogs === true && !connection.remoteAddress && !connection.peer && connection.subscriptions.has(sessionId)),
    turnOf: (sessionId) => actors.get(sessionId)?.snapshot().turnId,
    requestId: () => ids("request"),
    turnId: () => ids("turn"),
    emit: (event) => void sessionSink.append(event),
    mask: (sessionId, text) => secrets.mask(sessionId, text),
  })
  /**
   * A session's shell asking for a child above its own mode: one card to the user (child-elevation.ts). The module loads on the
   * first such request; until then there is nothing pending or approved, so the other calls have nothing to do.
   */
  let elevation: ReturnType<typeof CreateChildElevation> | undefined
  let elevationLoading: Promise<ReturnType<typeof CreateChildElevation>> | undefined
  async function askChildElevation(input: Parameters<ReturnType<typeof CreateChildElevation>["request"]>[0]) {
    elevationLoading ??= import("./child-elevation").then((module) => (elevation = module.createChildElevation({
        humanSessions(launcher) {
          const project = store.sessionDirectory(launcher)
          const open = [...connections].filter(isHumanTerminal).flatMap((connection) => [...connection.subscriptions.keys()])
          const nearby = project ? open.filter((id) => id !== launcher && store.sessionDirectory(id) !== undefined && canonicalDir(store.sessionDirectory(id)!) === canonicalDir(project)) : []
          return [...new Set([...open.filter((id) => id === launcher), ...nearby])]
        },
        turnOf: (sessionId) => actors.get(sessionId)?.snapshot().turnId,
        requestId: () => ids("request"),
        turnId: () => ids("turn"),
        emit: (event) => void sessionSink.append(event),
        mask: (sessionId, text) => secrets.mask(sessionId, text),
        facts(child) {
          const directory = store.sessionDirectory(child) ?? ""
          const model = resolveModel({ role: "main", session: store.sessionModel(child), roles: rolesFor(store.settings.get(), directory), catalog })
          const limits = runLimits.get(child)
          const agent = store.sessionAgent(child)
          return {
            title: store.sessionInfo(child)?.title ?? "",
            directory,
            model: `${model.model}${model.effort ? ` (effort ${model.effort})` : ""}`,
            ...(agent && agent !== "build" ? { agent } : {}),
            ...(limits?.addDirs?.length ? { addDirs: limits.addDirs } : {}),
            ...(limits?.maxSteps ? { maxTurns: limits.maxSteps } : {}),
            ...(limits?.systemPrompt !== undefined ? { systemPrompt: "replaced" as const } : limits?.appendSystemPrompt ? { systemPrompt: "appended" as const } : {}),
          }
        },
        fresh: (child) => store.turns.list(child).length === 0 && store.queueOf(child).length === 0 && actors.get(child)?.snapshot().turnId === undefined,
        async apply(child, mode, clientId) {
          await actorFor(child)?.handle({ id: ids("command"), clientId: (clientId ?? taskClientId) as never, type: "session.permission.set", sessionId: child, mode })
        },
      })))
    return (await elevationLoading).request(input)
  }
  /**
   * Approvals sessions started from another session's shell wait for, grouped for their launcher (child-approvals.ts). The module
   * loads when the first such request appears; a daemon whose sessions are all the user's own never loads it.
   */
  let childApprovals: ReturnType<typeof CreateChildApprovals> | undefined
  let launcherOf: (child: string) => string | undefined = () => undefined
  /** Requests of a top-level session nobody has open end after `unattendedApprovalTimeout` minutes (unattended-requests.ts); loaded by the first such request. */
  let unattended: ReturnType<typeof CreateUnattendedRequests> | undefined
  /** Set with sync, on a hub: whether a connected device has the chat open (a device's screen counts as someone watching). */
  let syncAttended: ((sessionId: SessionId) => boolean) | undefined
  /** Chats a person typed in from their own screen since the daemon started: what these ask waits for them, whichever chat they look at. */
  const typedIn = new Set<SessionId>()
  const watched = (sessionId: SessionId) => syncAttended?.(sessionId) === true || personAnswers({ sessionId, connections, typed: typedIn.has(sessionId), human: store.sessionSummary(sessionId)?.lastHumanAt !== undefined })
  const unattendedPart = createPartLoader({
    load: () => import("./unattended-requests").then((module) => {
      unattended = module.createUnattendedRequests({
        minutes: () => store.settings.get().unattendedApprovalTimeout ?? DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MINUTES,
        isChild: (sessionId) => launcherOf(sessionId) !== undefined,
        attended: watched,
        resolve: async ({ sessionId, requestId, decision }) => { await actorFor(sessionId)?.handle({ id: ids("command"), clientId: taskClientId as never, type: "request.resolve", sessionId, requestId, decision }) },
      })
    }),
    failed: (error) => logLine("error", `[DAEMON]: the time limit of unattended requests failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  function observeUnattended(event: SessionEvent) {
    // Once the module loads, what ends a request waits for it as the request does: an answer it missed would leave a timer behind.
    if (!unattendedPart.started() && (event.type !== "server.request" || event.async || (store.settings.get().unattendedApprovalTimeout ?? DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MINUTES) <= 0)) return
    unattendedPart.run(() => { if (!stopped) unattended?.observe(event) })
  }
  const childApprovalsPart = createPartLoader({
    load: () => import("./child-approvals").then((module) => {
      childApprovals = module.createChildApprovals({
        launcherOf: (child) => launcherOf(child) as SessionId | undefined,
        humanSessions: (launcher) => {
          const project = store.sessionDirectory(launcher)
          const open = [...connections].filter(isHumanTerminal).flatMap((connection) => [...connection.subscriptions.keys()])
          const nearby = project ? open.filter((id) => id !== launcher && store.sessionDirectory(id) !== undefined && canonicalDir(store.sessionDirectory(id)!) === canonicalDir(project)) : []
          return [...new Set([...open.filter((id) => id === launcher), ...nearby])]
        },
        title: (sessionId) => store.sessionInfo(sessionId)?.title ?? "",
        turnOf: (sessionId) => actors.get(sessionId)?.snapshot().turnId,
        requestId: () => ids("request"),
        turnId: () => ids("turn"),
        queueId: () => ids("queue"),
        timeoutMinutes: () => store.settings.get().subagentApprovalTimeout ?? DEFAULT_SUBAGENT_APPROVAL_TIMEOUT_MINUTES,
        emit: (draft) => void sessionSink.append(draft),
        mask: (sessionId, text) => secrets.mask(sessionId, text),
        safeAnswer,
        notify: async (launcher, text, queueId) => actorFor(launcher)?.notify(text, queueId, false, "steer"),
        queued: (launcher, queueId) => actors.get(launcher)?.snapshot().queue.includes(queueId) ?? false,
        unqueue: (launcher, queueId) => void actors.get(launcher)?.handle({ id: ids("command"), clientId: taskClientId as never, type: "queue.remove", sessionId: launcher, queueId }).catch(() => undefined),
        announce: (waiting) => {
          const event: GlobalEvent = { type: "children.waiting", gseq: 0, at: clock.now(), ...waiting }
          for (const connection of connections) if (connection.clientId && isHumanTerminal(connection)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
        },
        async resolveChild({ child, requestId, decision, clientId }) {
          await actorFor(child)?.handle({ id: ids("command"), clientId: (clientId ?? taskClientId) as never, type: "request.resolve", sessionId: child, requestId, decision })
        },
      })
    }),
    failed: (error) => logLine("error", `[DAEMON]: the approvals of sub-sessions failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  function observeChildApprovals(event: SessionEvent) {
    if (!childApprovalsPart.started() && (event.type !== "server.request" || event.async || !launcherOf(event.sessionId))) return
    childApprovalsPart.run(() => { if (!stopped) childApprovals?.observe(event) })
  }
  /**
   * Shell command hooks (`hooks.json`): user ones run as configured, project ones only in a directory trusted for project
   * tools. They are read from this machine's folders only; nothing a client sends configures them. `MENDCODE_HOOKS=0` turns them off.
   */
  const shellHooks = createShellHooks({
    layersFor,
    isTrusted: (directory) => {
      const canonical = canonicalDir(directory)
      return (store.settings.get().trustedToolDirs ?? []).some((trusted) => trusted === canonical || canonicalDir(trusted) === canonical)
    },
    now: () => clock.now(),
    log: logLine,
    mask: (sessionId, text) => secrets.mask(sessionId as SessionId, text),
    enabled: options.shellHooksEnabled ?? process.env.MENDCODE_HOOKS !== "0",
    continueSession: (sessionId, text) => void actorFor(sessionId as SessionId)?.notify(text),
    isChild: (sessionId) => store.tasks.get(sessionId) !== undefined || workflows.execution(sessionId as SessionId) !== undefined || asideSessions.isAside(sessionId as SessionId),
    // `http` hooks reach only URLs the user listed in `allowedHttpHookUrls`; `prompt` hooks use the budgeted completion (native engine only).
    allowedHttpUrls: () => store.settings.get().allowedHttpHookUrls,
    ...(options.complete ? { complete: ({ sessionId, ...request }: { system: string; prompt: string; signal: AbortSignal; sessionId?: string }) => completeBudgeted!({ ...request, auxiliary: { role: "hook", ...(sessionId && store.hasSession(sessionId as SessionId) ? { sessionId: sessionId as SessionId } : {}) } }) } : {}),
  })
  const pluginMetadata = createPluginMetadata(options.dir)
  /** Bots: loaded by the first turn of a bot's session (see `runTurn`), never for any other. */
  let botMemoryModule: typeof import("./bot-memory") | undefined
  /** The recent-activity digest of a bot's turn, loaded with the memory reader (never at start). */
  let botRecallModule: typeof import("./bot-recall") | undefined
  /** What a bot learns with (notes, skills, schedules), loaded with the same first turn. */
  let botLearnModule: typeof import("./bot-learn") | undefined
  /**
   * `/today` (docs/today.md, today.ts): loaded by the first `today.open` or the first turn of a Today chat, never at start. What the
   * user asked Today to do from now on lives in `today.json`; the daemon reads it once, on the first memory proposal or turn that
   * asks, so a rule decides a proposal and a Today chat is recognized without loading the module.
   */
  let todayModule: typeof import("./today") | undefined
  let todayPrefsNow: import("./today").TodayPrefs | undefined
  const todayPrefs = (): import("./today").TodayPrefs => todayPrefsNow ??= (() => {
    const none = { version: 1 as const, onboarded: false, instructions: [], rules: [], sessions: [] }
    try {
      const raw = JSON.parse(readFileSync(path.join(options.dir, "today.json"), "utf8")) as Partial<import("./today").TodayPrefs>
      const list = <T,>(value: T[] | undefined, keep: (entry: T) => boolean) => (Array.isArray(value) ? value.filter((entry) => !!entry && typeof entry === "object" && keep(entry)) : [])
      return { ...none, onboarded: raw.onboarded === true, instructions: list(raw.instructions, (entry) => typeof entry.text === "string"), rules: list(raw.rules, (rule) => rule.action === "accept" || rule.action === "decline"), sessions: list(raw.sessions, (entry) => typeof entry.sessionId === "string") }
    } catch { return none }
  })()
  const isTodaySession = (sessionId: SessionId) => todayPrefs().sessions.some((entry) => entry.sessionId === sessionId)
  /** Where Today chats live: the user's home, never the project a terminal has open. Resolved on first use. */
  let todayFolder: string | undefined
  const todayDirectory = () => (todayFolder ??= canonicalDir(options.todayDirectory ?? homedir()))
  /**
   * A listed session that is a Today chat made in Today's folder: lists show it under Today instead of a project. Only a session
   * in that folder asks, so `today.json` is read when such a session is listed and never for the others; older Today chats made in
   * a project folder keep listing under that project.
   */
  /** Today chats older than the days `today.json` keeps (today-past.ts): read when a session of Today's folder is first listed. */
  let todayPast: Set<string> | undefined
  const pastToday = () => (todayPast ??= new Set(readTodayPast(options.dir)))
  const todayMark = (sessionId: SessionId, directory: string): { today?: true } => (directory === todayDirectory() && (isTodaySession(sessionId) || pastToday().has(sessionId)) ? { today: true } : {})
  /** What a Today rule says of a memory proposed in `directory` with `category`: the most specific rule wins (project and kind, project, kind). */
  function todayMemoryRule(directory: string | undefined, category: string): "accept" | "decline" | undefined {
    const rules = todayPrefs().rules
    if (!rules.length) return undefined
    const project = directory ? canonicalDir(directory) : undefined
    const kind = memoryCategoryId(category)
    const weight = (rule: (typeof rules)[number]) => (rule.project ? 2 : 0) + (rule.category ? 1 : 0)
    return rules.filter((rule) => (!rule.project || rule.project === project) && (!rule.category || rule.category === kind)).sort((a, b) => weight(b) - weight(a))[0]?.action
  }
  async function loadToday() {
    if (!todayModule) {
      todayModule = await import("./today")
      todayPrefsNow = todayModule.readTodayPrefs(options.dir)
    }
    return todayModule
  }
  /** The bot a session runs as: a trusted bot of the user's own folder while the flag is on; undefined for every other session. */
  function botNameOf(sessionId: SessionId): string | undefined {
    const name = botMemoryModule && botsOn() ? store.sessionAgent(sessionId) : undefined
    const directory = name ? store.sessionDirectory(sessionId) : undefined
    const bot = name && directory ? agents.auxiliary(directory, name) : undefined
    return bot?.bot && bot.source === "user" && bot.trusted ? name : undefined
  }
  /** Whether the session runs as an agent that has a `bot:` block: the only turns that load the bots' modules. */
  function isBotSession(sessionId: SessionId): boolean {
    const name = store.sessionAgent(sessionId)
    const directory = name ? store.sessionDirectory(sessionId) : undefined
    return Boolean(name && directory && agents.auxiliary(directory, name)?.bot)
  }
  let botSummaryAsker: ((sessionId: string) => void) | undefined
  let botDigestCache: { key: string; at: number; text: string } | undefined
  /** Custom agents (`agents/*.md` of every layer); project ones follow the directory's trust, like custom tools. */
  const agents = createAgentRegistry({
    layers: resourceLayersFor,
    isTrusted: (directory) => {
      const canonical = canonicalDir(directory)
      return (store.settings.get().trustedToolDirs ?? []).some((trusted) => trusted === canonical || canonicalDir(trusted) === canonical)
    },
    // A child in its own worktree reads agents (and their trust) from its parent's project, as a workflow agent does from its source.
    directoryOf: (sessionId) => workflowContext(sessionId)?.workflow.sourceDirectory ?? store.sessionDirectory((store.meta.get(`session.fanout.owner:${sessionId}`) || (worktreeParent(store.tasks.get(sessionId)) ?? sessionId)) as SessionId),
    // A report-only loop session is in plan mode; a bot's own schedule keeps the bot as its agent (the session's mode still caps it to reading).
    selected: (sessionId) => livePermission(sessionId) === "plan" && !loops.forSession(sessionId)?.agent ? "plan" : store.sessionAgent(sessionId),
    kept: (sessionId) => store.sessionAgent(sessionId),
    planExitAgent: () => store.settings.get().plan_exit_agent ?? store.settings.get().planExitAgent,
    settings: () => store.settings.get(),
    modelExists: (id) => findModel(options.models?.list() ?? [], id) !== undefined,
    select: (sessionId, name) => {
      const next = name === "build" ? undefined : name
      const previous = store.sessionAgent(sessionId)
      store.setSessionAgent(sessionId, next)
      resetPickForAgentSwitch(sessionId, previous, next)
    },
    isChild: (sessionId) => store.tasks.get(sessionId) !== undefined || workflows.execution(sessionId) !== undefined || asideSessions.isAside(sessionId),
    botsOn: () => botsOn(),
    botRecall: (name, sessionId) => {
      const recall = botRecallModule
      if (!recall || !botsOn()) return ""
      const now = clock.now()
      // `primary` is asked several times in a turn: one digest serves them all.
      if (botDigestCache?.key === `${name}:${sessionId}` && now - botDigestCache.at < 2_000) return botDigestCache.text
      botSummaryAsker ??= recall.summaryAsker({ now: () => clock.now(), ask: (id) => void metadata.summary(id as SessionId).catch(() => {}) })
      const sessions = sessionAutomation.list({ agent: name, roots: true, since: now - recall.DIGEST_WINDOW_MS, hideEmpty: true, limit: 30 }).map((session) => ({
        sessionId: session.sessionId, title: session.title, directory: session.directory, updatedAt: session.updatedAt, status: session.status, summary: session.summary,
        stale: store.meta.get(`session.summary.seq:${session.sessionId}`) !== String(store.lastSeq(session.sessionId) ?? 0),
      }))
      const text = recall.botDigest({ sessions, excludeSessionId: sessionId, now, wantSummary: botSummaryAsker })
      botDigestCache = { key: `${name}:${sessionId}`, at: now, text }
      return text
    },
    botSkills: (name) => botLearnModule && botsOn() ? botLearnModule.botSkillsPrompt({ dir: options.dir, name }) : "",
    // Every folder's active sessions: a bot sees all sessions (docs/permissions.md).
    botOverview: (_name, sessionId) => botRecallModule && botsOn()
      ? botRecallModule.workspaceOverview({ sessions: sessionAutomation.list({ active: true, roots: true, limit: 12 }).map((session) => ({ sessionId: session.sessionId, title: session.title, directory: session.directory, status: session.status })), excludeSessionId: sessionId })
      : "",
    botHint: () => botRecallModule && botsOn() ? `${botRecallModule.BOT_RECALL_HINT} ${botRecallModule.BOT_TOOLS_HINT}` : "",
    botMemory: (name, directory) => botMemoryModule && botsOn() ? botMemoryModule.botMemoryPrompt({ dir: options.dir, name, directory: canonicalDir(directory) }) : "",
    today: (sessionId) => isTodaySession(sessionId),
    blueprint: (sessionId) => openBlueprint(sessionId),
  })
  /**
   * The model a session's agent names (a bot's `model:`) when the catalog lists it. At turn time the agent's model wins over the session's
   * (the engine's `choiceFor`), so the daemon routes, checks and reports that one, not the session's. Undefined for a session on no agent.
   */
  function agentModelOf(sessionId: SessionId, models: { list(): ModelInfo[] }, override?: string, missing?: (choice: ModelChoice) => void): ModelChoice | undefined {
    if (!override && !store.sessionAgent(sessionId)) return undefined
    // The user picked a model in this chat: it runs, not the one the bot names (the bot's model is the chat's starting point).
    if (!override && store.meta.get(pickedModelKey(sessionId))) return undefined
    // Only the model is read: the prompt a bot's turn builds (memory, digest, overview) is not, so asking never costs a chat opening that.
    const profile = agents.port().primary(sessionId, override, { prompt: false })
    // Looked up as `foreignEngine` does: a full Claude Code id (`claude-opus-5-6`) counts through its alias. An exact match here sent the turn to the native engine, which then refused it.
    if (!profile?.model) return undefined
    const choice = { model: profile.model, ...(profile.effort ? { effort: profile.effort } : {}), ...(profile.variant ? { variant: profile.variant } : {}) }
    if (findModel(models.list(), profile.model)) return choice
    missing?.(choice)
  }
  /** Pre-change copies of the files a turn's write/edit/apply_patch calls touch, so `session.undo` can put them back. */
  const snapshots = createTurnSnapshots({ store })
  const mflowHooks = createMflowHooks({
    service: mflow,
    inner: withShellHooks(createEngineHooks(manager), shellHooks),
    alive: (sessionId, turnId) => { const snapshot = actors.get(sessionId as SessionId)?.snapshot(); return snapshot?.turnId === turnId && !snapshot.stopping },
    onWait: (sessionId, wait) => globalSink.append({ type: "mflow.waiting", sessionId: sessionId as SessionId, file: wait?.file ?? null, deadlineAt: wait?.deadlineAt ?? null }),
    cancel: (sessionId) => {
      const actor = actors.get(sessionId as SessionId), turnId = actor?.snapshot().turnId
      if (actor && turnId) void actor.handle({ id: ids("command"), clientId: ids("client"), type: "turn.cancel", sessionId: sessionId as SessionId, turnId })
    },
  })
  const extensions: EngineExtensions = Object.assign(manager, { hooks: withTurnSnapshots(mflowHooks.hooks, snapshots), prompts: createPromptFiles({ layersFor, enabled: extensionsEnabled }), reload: (directory: string) => uiReload.reload(directory) })

  const asides = createAsideStore(options.dir)
  const asidePermission = (main: SessionId) => capPermission(livePermission(main), agents.port().primary(main, undefined, { prompt: false })?.permission)
  /** Whether a side session only reads: always, except beside a main session with full access (docs/btw.md). */
  const asideReads = (id: SessionId) => asideSessions.isAside(id) && livePermission(id) !== "full"
  /** `/btw`: a hidden child session per main session (docs/btw.md). */
  const asideSessions = createAsideSessions({
    meta: store.meta,
    hasSession: (id) => store.hasSession(id),
    directory: (id) => store.sessionDirectory(id),
    create(main, directory) {
      const side = ids("session")
      store.createSession({ id: side, directory, title: "btw", parentId: main })
      store.secrets.copy(main, side)
      return side
    },
    agent: (side, acts) => store.setSessionAgent(side, acts ? ASIDE_FULL_AGENT : ASIDE_READ_AGENT),
    model(main, side, acts) {
      if (!catalog.selectable) return undefined
      const session = store.sessionModel(main)
      const roles = rolesFor(store.settings.get(), store.sessionDirectory(main))
      // The aside role, or the model the session itself runs, so a side question is answered as well as a prompt. A Claude Code
      // session keeps it only with full access: that engine cannot hold a side session to the read-only agent's tools.
      const own = roles.aside ?? session ?? roles.main
      const claude = acts && modelEngine(own, catalog) === "claude" && options.safeMode !== true && store.meta.get(`session.local-tools.restricted:${main}`) !== "true"
      const choice = claude ? usableEffort(own!, catalog) : resolveModel({ role: "aside", session, roles: asideRoles(roles, session, catalog), catalog })
      store.setSessionModel(side, choice)
      return catalogModel(catalog, choice.model)?.name ?? choice.model
    },
    transcript(main, afterSeq) {
      const last = store.lastSeq(main) ?? 0
      const from = Math.max(afterSeq, last - 4_000)
      const events = visibleEvents(store.readAfter(main, from, 4_000))
      // What is still being written is sent again, finished, with the next question.
      const open = new Map<string, number>()
      for (const event of events) {
        if (event.type === "item.started") open.set(event.itemId, event.seq)
        else if (event.type === "item.completed") open.delete(event.itemId)
      }
      const text = asideTranscript(events, ASIDE_SESSION_CHARS)
      return { text, seq: open.size ? Math.min(...open.values()) - 1 : last, cut: from > afterSeq || text.startsWith("…") }
    },
    now: () => clock.now(),
    // The main session's mode. Only with full access does the side session act; in any other it reads (`tasks.readOnly`), whatever the mode (docs/btw.md).
    permission: asidePermission,
    async submit(side, text, mode, question, attended, away) {
      const actor = actorFor(side)
      if (!actor) throw new Error("side session is gone")
      await actor.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId: side, mode })
      // A question from elsewhere is a prompt from elsewhere: the same engines and the same tool limits.
      if (away) {
        const model = modelOfTurn(side, undefined)
        const refusal = remoteEngineRefusal({ engine: modelEngine(model, catalog) ?? options.info?.engine, model: model.model, allowed: store.settings.get().remoteEngines, directLocal: false })
        if (refusal) throw new Error(refusal)
      }
      const result = await actor.handle({ id: ids("command"), clientId: taskClientId, type: "user.submit", sessionId: side, text, attachments: [], ...(away ? { turnOptions: remoteTurnOptions() } : {}) }, question, undefined, attended)
      if (!result.ok) throw new Error(result.message)
    },
    async cancel(side) {
      const turnId = actors.get(side)?.snapshot().turnId
      if (turnId) await actorFor(side)!.handle({ id: ids("command"), clientId: taskClientId, type: "turn.cancel", sessionId: side, turnId })
    },
    deny(side, requestId, reason) {
      void actorFor(side)?.handle({ id: ids("command"), clientId: taskClientId, type: "request.resolve", sessionId: side, requestId, decision: { kind: "deny", reason } })
    },
    remove: (side) => void removeSession(side),
    removeLater(side) {
      // The turn that just ended may still hold its actor for a moment: the side session goes once it is free.
      let tries = 0
      const attempt = () => { if (!stopped && removeSession(side) === "busy" && ++tries < 50) setTimeout(attempt, 100).unref?.() }
      setTimeout(attempt, 0).unref?.()
    },
    thread: (main) => asides.get(main),
    save(main, thread, persist) {
      asides.set(main, thread, persist)
      publishAside(main, thread)
    },
    redact: (text) => redactSecrets(text).text,
  })

  /** "Approve for this session" grants: the engine reads them, `permissions.list` and `permissions.revoke` manage them. */
  const grants = createGrantStore(() => clock.now(), store.permissionRecords, (id) => store.sessionInfo(id)?.parentId as SessionId | undefined)
  /** Per-session permission rules set through REST `permission`: the engine reads them, they die with the session. */
  const sessionPermissions = createSessionPermissionRules({ dir: options.dir, parentOf: (id) => store.sessionInfo(id)?.parentId as SessionId | undefined })

  // globalSink is declared below; the engine only calls emitGlobal after startup, so the closure is safe.
  const skills = createSkillLoader({ userDir: options.dir, layers: resourceLayersFor, paths: (directory) => projectSources(directory, store.settings.get()).skills, enabled: (directory, name) => !(store.settings.get().disabledSkills?.[canonicalDir(directory)] ?? []).includes(name) })
  /**
   * Command files plus the enabled skills the user can run as `/name`; built-in and custom commands win a name clash and the clash is reported.
   * What ships with MendCode itself (the `builtin` profile's skills) stays out of the slash menu: the model and `/skills` reach it, the menu keeps its fixed built-in list.
   */
  const slashSkills = (directory: string) => skills.list(directory).filter((skill) => skill.pkg !== BUILTIN_PACKAGE && skills.enabled(directory, skill.name))
  const loadCustomCommands = async (input: Parameters<typeof loadCommandFiles>[0]) => (await import("./custom-commands")).loadCustomCommands({ ...input, skills: slashSkills(input.directory) })
  /**
   * What `/doctor` prints about skills, commands and agents: names another layer overrides, entries a cap left out, fields
   * no loader reads, fields read but not applied, and files that failed. One line per finding, in the same words everywhere.
   */
  const resourceChecks = async (directory: string): Promise<Array<{ name: string; ok: boolean; detail: string }>> => {
    const commandReport = emptyDiagnostics()
    await (await import("./custom-commands")).loadCustomCommands({ directory, userDir: options.dir, layers: resourceLayersFor(directory), skills: slashSkills(directory), report: commandReport })
    const agentReport = agents.report({ directory })
    const agentFindings: ResourceDiagnostics = { ...emptyDiagnostics(), overridden: agentReport.overridden ?? [], problems: agentReport.problems }
    const all: Array<[string, ResourceDiagnostics]> = [["skills", skills.inspect(directory).diagnostics], ["commands", commandReport], ["agents", agentFindings]]
    // An override (another layer's skill of the same name) and a field warning are worth a look, not a broken install.
    const notice = (detail: string) => / is overridden by |: warning: |^warning: /.test(detail)
    // Severity comes from the findings themselves, not the lines shown: "… and N more" fails only when a real problem is among them.
    return all.flatMap(([kind, diagnostics]) => {
      const failing = diagnostics.dropped.length > 0 || diagnostics.problems.some((problem) => !notice(`${problem.file}: ${problem.message}`))
      return diagnosticLines(diagnostics, 12).map((detail) => notice(detail) || (!failing && detail.startsWith("…"))
        ? { name: `${kind} resources`, ok: true, level: "warn" as const, detail }
        : { name: `${kind} resources`, ok: !failing, detail })
    })
  }
  /** `/name args` of a skill: the skill's text goes in as an argument so shell markers inside it stay inert. */
  const skillInvocation = async (directory: string, command: { name: string; skill?: boolean | undefined }, args: string) => {
    const loaded = command.skill ? skills.load(directory, command.name, { user: true }) : undefined
    if (command.skill && !loaded) throw new Error(`skill ${command.name} is not available`)
    return loaded ? (await import("./custom-commands")).skillCommandText({ dir: loaded.skill.dir, body: loaded.body }, args) : undefined
  }
  const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: options.info?.model ?? "engine default" } }
  const modelResolutions = createModelResolutions(options.dir)
  const providerAuth =options.providerAuth ?? createProviderAuth({ dir: options.dir, providers: options.providers })
  let aiConfig: Promise<ReturnType<typeof import("./ai-config").createAIConfigService>> | undefined
  const getAIConfig = () => (aiConfig ??= import("./ai-config").then(({ createAIConfigService }) => createAIConfigService({ dir: options.dir, catalog, resolve: modelResolutions.apply, settings: () => store.settings.get(), engine: options.info?.engine ?? "unknown", sessionDirectory: (sessionId) => store.sessionDirectory(sessionId), now: () => clock.now(), safeMode: options.safeMode === true, ...(options.providers ? { providers: () => options.providers!.list(true) } : {}) })))
  const budgets = createBudgets({ dir: options.dir, settings: () => store.settings.get(), seed: () => store.usageDaily({ from: "0000-01-01", to: "9999-12-31" }).reduce((sum, row) => ({ costMicros: sum.costMicros + row.costMicros, knownCalls: sum.knownCalls + row.calls - row.costUnknownCalls, unknownCalls: sum.unknownCalls + row.costUnknownCalls }), { costMicros: 0, knownCalls: 0, unknownCalls: 0 }) })
  let petGenerator: ReturnType<typeof import("./pet-generator").createPetGenerator> | undefined
  const reasoning = createReasoningService({ safeMode: options.safeMode === true, dir: options.dir, store, catalog, engine: options.info?.engine ?? "unknown", budget: budgets, ...(options.reasoningEvaluator ? { evaluator: options.reasoningEvaluator } : {}) })
  const setup = createSetupService({ dir: options.dir, store, catalog, engine: options.info?.engine ?? "unknown", complete: Boolean(options.complete || options.setupComplete), budgets, prompt: (directory) => promptModes.status(directory), ...(options.info?.login ? { login: options.info.login } : {}), ...(options.providers?.inventory ? { inventory: () => options.providers!.inventory!() } : {}) })
  const setupCalls = new Set<AbortController>()
  /** Calls outside turns go to `/usage`'s Auxiliary section (docs/usage.md); the ledger keeps counting them as before. */
  // A call outside turns adds to the footer's today too (`usageToday` exists before any such call runs).
  const auxiliaryUsage = createAuxiliaryUsage({ store, now: () => clock.now(), price: (usage) => budgets.price(usage), log: (message) => logLine("warn", message), recorded: (call) => usageToday.record(call) })
  /** One tool-less completion outside a turn: guarded by the budget, counted by the ledger and recorded under `auxiliary`'s role. */
  const completeBudgeted: AuxiliaryComplete | undefined = options.complete ? async ({ auxiliary, onUsage, ...request }) => {
    const model = request.model ?? catalog.defaults
    await budgets.guard({ model: model.model, signal: request.signal })
    let usage: BudgetUsage | undefined
    try {
      const answer = options.setupComplete ? await options.setupComplete(request) : { text: await options.complete!(request) }
      usage = answer.usage
      budgets.record(answer.usage)
      return answer.text
    } catch (error) { budgets.record(); throw error }
    finally { auxiliaryUsage.record(auxiliary, usage, model.model); onUsage?.(usage) }
  } : undefined
  /**
   * One small helper call about a session: the `summary` role's model (then `small`, then the cheaper peer of the session's model), or
   * Claude Haiku/Sonnet on the user's Claude login for a Claude Code session with neither set. Undefined without a helper model.
   */
  async function askCheaply({ sessionId, role, system, prompt, signal }: { sessionId: SessionId; role: "summary"; system: string; prompt: string; signal: AbortSignal }): Promise<string | undefined> {
    const roles = rolesFor(store.settings.get(), store.sessionDirectory(sessionId))
    const session = store.sessionModel(sessionId)
    const auxiliary = { role, sessionId }
    const claudeTier = session && !roles.summary && !roles.small && options.claudeComplete && modelEngine(session, catalog) === "claude"
      ? catalog.list().filter((info) => info.engine === "claude" && catalog.allows?.(info.id) !== false)
      : []
    const cheap = claudeTier.find((info) => /haiku/i.test(info.id)) ?? claudeTier.find((info) => /sonnet/i.test(info.id))
    if (cheap) {
      const model = { model: cheap.id }
      await budgets.guard({ model: model.model, signal })
      let usage: BudgetUsage | undefined
      try {
        const answer = await options.claudeComplete!({ system, prompt, signal, model })
        usage = answer.usage
        budgets.record(answer.usage)
        return answer.text
      } catch (error) { budgets.record(); throw error }
      finally { auxiliaryUsage.record(auxiliary, usage, model.model) }
    }
    if (!completeBudgeted) return undefined
    const model = options.models?.selectable ? resolveModel({ role: "summary", session, roles, catalog: options.models }) : undefined
    return completeBudgeted({ system, prompt, signal, ...(model ? { model } : {}), auxiliary })
  }
  /**
   * `task_status` action `progress` and the bridge's `task_progress`: asked by the main agent when the user asks how far along a
   * sub-agent is. The module loads on first use; the cheap model is the `summary` role's (then `small`, then the cheaper peer of the
   * session's model), or Claude Haiku/Sonnet on the user's Claude login for a Claude Code session with neither set. Counted as `summary`.
   */
  async function agentProgress(parentId: SessionId, taskId: string | undefined, signal: AbortSignal): Promise<string> {
    const { createAgentProgress, PROGRESS_LIMITS } = await import("./agent-progress")
    return createAgentProgress({
      now: () => clock.now(),
      tasks: { get: (id) => tasks.get(id), list: (parent) => tasks.list(parent) },
      events: {
        // Sequence numbers are not dense (streamed deltas are folded out), so the newest events are read by count.
        tail: (id, limit) => store.readBefore(id, undefined, limit),
        head: (id, limit) => store.readAfter(id, 0, limit),
      },
      ask: ({ signal: outer, ...request }) => askCheaply({ ...request, role: "summary", signal: AbortSignal.any([outer, AbortSignal.timeout(PROGRESS_LIMITS.timeoutMs)]) }),
    }).progress(parentId, taskId, signal)
  }
  const extractBudgeted: DaemonOptions["extractMemory"] = options.extractMemory ? async (job, signal) => {
    const model = resolveModel({ role: "memoryExtractor", roles: rolesFor(store.settings.get(), job.directory), catalog })
    await budgets.guard({ model: model.model, signal })
    let usage: BudgetUsage | undefined
    let failed = false
    try { return await options.extractMemory!(job, signal, (value) => { usage = value }, closestMemories(store.memories.list({ directory: job.directory, status: "saved", profile: areaOf(store.settings.get(), job.directory) }), job.text)) }
    catch (error) { failed = true; throw error }
    finally {
      budgets.record(usage)
      // A request the provider refused or that was cut short used no tokens: it is a failed job (the extraction ledger has it), not a call.
      if (!failed || usage) auxiliaryUsage.record({ role: "memoryExtractor", sessionId: job.sessionId, directory: job.directory }, usage, model.model)
    }
  } : undefined
  const debug = createDebug({ options, store, agents, extensions: manager, customTools, skills, id: () => ids("session"), paths: (directory) => systemReport("config-paths", { dir: options.dir, directory, socketPath: options.socketPath, engine: options.info?.engine ?? "unknown", settings: store.settings.get(), catalog }).facts.paths })
  const taskClientId = ids("client")
  const sessionBackground = createSessionBackground({
    store, now: () => clock.now(), mask: (sessionId, text) => secrets.mask(sessionId, text),
    changed: (sessionId) => { globalSink.append({ type: "session.background.changed", sessionId }) },
    metadataChanged: (sessionId) => { globalSink.append({ type: "agent-commands.changed", sourceSessionId: sessionId, targetSessionId: sessionId }) },
  })
  const ownerWake = createTaskOwnerWake({ store, mask: (sessionId, text) => secrets.mask(sessionId, text), notify: async (sessionId, text, queueId) => actorFor(sessionId)?.notify(text, queueId, true), state: (sessionId) => {
    const actor = actorFor(sessionId)?.snapshot()
    return actor?.held && store.lastTurnStatus(sessionId) === "cancelled" ? "cancelled" : actor?.turnId || actor?.held || actor?.paused || actor?.pendingRequests || actor?.queue.length ? "busy" : "ready"
  } })
  root.onDispose(ownerWake.stop)
  const compoundCalls = new Map<SessionId, CompoundCall>()
  let threadBridge: ReturnType<typeof import("./thread-mcp")["createThreadMcp"]> | undefined
  // MendCode's native tools for a Claude Code, Codex or ACP session (`harness_tools`): no listener until such a session starts a process.
  const hostBridge = createHostMcp({
    enabled: () => !options.safeMode && featureOn(store.settings.get(), "harness_tools"),
    directory: (sessionId) => store.sessionDirectory(sessionId),
    graphAutopilot: () => featureOn(store.settings.get(), "graph_autopilot", { safeMode: options.safeMode }),
    tools: async (input) => (await rawEngine.hostTools?.(input)) ?? [],
    call: async (input) => (await rawEngine.hostCall?.(input)) ?? { output: "Native tools are unavailable", isError: true },
    unbridged: (sessionId) => {
      const model = turnRuns.get(sessionId)?.model ?? modelOfTurn(sessionId, undefined)
      const key = model.model.startsWith("acp:") ? acpAgentKey(model.model) : modelEngine(model, catalog)
      return (key === "claude" || key === "codex" || key?.startsWith("acp:")) && !threadMcpEnabled(store.settings.get(), key as BridgeEngine, options.safeMode) ? key : undefined
    },
    ...(options.hostMcpListener ? { listen: options.hostMcpListener } : {}),
  })
  type Delivery = { generation: number; queueId: QueueId; submitting?: boolean }
  const removalPrefix = "task.cancelled-delivery:"
  const removalKey = (sessionId: SessionId, queueId: string) => `${removalPrefix}${sessionId}:${queueId}`
  function cancelledDeliveries(sessionId: SessionId) {
    const key = removalPrefix + sessionId
    // Older stores kept a single delivery under the session key itself.
    return store.meta.list(key).filter((row) => row.key === key || row.key.startsWith(`${key}:`)).map((row) => row.value)
  }
  const waitingTasks = new Map<SessionId, Delivery>()
  const submittingTasks = new Map<SessionId, { generation: number; messageId: string }>()
  /** Which queued entry carries a child's task, kept so a restart can still stop it. */
  const pendingKey = "task.pending-delivery:"
  function forgetDelivery(sessionId: SessionId, queueId: string) {
    if (waitingTasks.get(sessionId)?.queueId === queueId) waitingTasks.delete(sessionId)
    store.meta.delete(removalKey(sessionId, queueId))
    if (store.meta.get(removalPrefix + sessionId) === queueId) store.meta.delete(removalPrefix + sessionId)
    if (store.meta.get(pendingKey + sessionId)?.endsWith(`:${queueId}`)) store.meta.delete(pendingKey + sessionId)
  }
  function discardStoredDelivery(sessionId: SessionId, queueId: string) {
    store.tasks.discardDelivery(sessionId, queueId)
    forgetDelivery(sessionId, queueId)
    // No actor held the entry, so nobody else says the queue changed: the transcript and replay read it from these events.
    const left = store.queueOf(sessionId)
    sessionSink.append({ type: "queue.changed", sessionId, queue: left.map((entry) => ({ queueId: entry.queueId, preview: (entry.displayText ?? entry.text).slice(0, 200), attachments: entry.attachments.length, kind: entry.compact ? "compact" : entry.notice ? "notice" : entry.shell ? "shell" : "message" })) })
    if (!actors.get(sessionId) && !left.length) sessionSink.append({ type: "foreground.state", sessionId, state: "idle" })
  }
  async function removeDelivery(actor: SessionActor | undefined, sessionId: SessionId, queueId: QueueId) {
    if (actor === undefined) return discardStoredDelivery(sessionId, queueId)
    const result = await actor.handle({ id: ids("command"), clientId: taskClientId, type: "queue.remove", sessionId, queueId })
    if (!result.ok && result.code !== "target_mismatch") throw new Error(result.message)
    if (result.ok === false && actor.hasDelivery(queueId)) return
    if (result.ok === false && store.queueOf(sessionId).some((entry) => entry.queueId === queueId)) discardStoredDelivery(sessionId, queueId)
    else forgetDelivery(sessionId, queueId)
  }
  const tasks = createChildTasks({
    awaitingDelivery(task, started) {
      const sessionId = task.taskId
      const pending = waitingTasks.get(sessionId)
      if (pending?.generation === task.generation) {
        if (started?.includes(pending.queueId)) waitingTasks.delete(sessionId)
        else return true
        return false
      }
      return submittingTasks.get(sessionId)?.generation === task.generation
    },
    store, now: () => clock.now(), id: () => ids("session"),
    queueId: () => ids("queue"), wake: () => ownerWake.schedule(),
    changed: (task) => { globalSink.append({ type: "task.changed", sessionId: task.taskId, parentId: task.parentId }); mentionRouting.settled(task) },
    isolation: {
      refused: (parent) => options.safeMode ? "is off in safe mode" : !featureOn(store.settings.get(), "task_worktree") ? "needs the full tier (task_worktree)" : livePermission(parent) === "plan" ? "is not available in plan mode" : undefined,
      worktrees: createTaskWorktrees({ dir: options.dir, merge: createWorkflowMerge({ dir: options.dir }) }),
    },
    background: (task) => { sessionBackground.register(task.taskId, { state: task.state === "running" ? "working" : task.state === "cancelled" || task.state === "interrupted" ? "stopped" : task.state, summary: task.result.slice(0, 4000) }) },
    agent: (parent, name, command) => command ? !agents.selectable(store.sessionDirectory(parent)!, name, true) : agents.port().subagents(store.sessionDirectory(parent)!).some((agent) => agent.name === name),
    permission: (parent) => capPermission(livePermission(parent), agents.port().primary(parent, undefined, { prompt: false })?.permission),
    // The PR reviewer's limits: no AGENTS.md/CLAUDE.md of any level, no memory, no skills; a Claude Code child loads only the user's
    // settings and, unlike a review, runs none of the user's hooks.
    bare: (child) => void runLimits.configure(child, { noContextFiles: true, noMemory: true, noHooks: true, noAgentPrompt: true, excludeTools: ["skill"] }),
    // Only these engines take the limits above; pi, OpenCode, Cursor and ACP agents would load their own instructions and skills.
    bareRefused: (parent, model) => {
      const settings = store.settings.get()
      const choice = model ?? resolveModel({ role: "subagent", session: store.sessionModel(parent), roles: rolesFor(settings, store.sessionDirectory(parent)), catalog, cheapSubagent: featureOn(settings, "cheap_subagents", { safeMode: options.safeMode }) })
      const engine = catalogModel(catalog, choice.model)?.engine ?? (choice.model.startsWith("acp:") ? "acp" : "native")
      return engine === "native" || engine === "claude" || engine === "codex" ? undefined : `bare runs on MendCode's own engine, Claude Code or Codex; ${choice.model} would still load its own instructions and skills`
    },
    // A child holds the tool limits its parent's turn has (a peer's exclusions, a scripted run's limits), at every start and resume.
    inherit: (child, parent, bare, extra) => void toolInheritance.forChild(child, parent, bare ? ["skill"] : [], extra),
    // Only MendCode's own engine enforces them; Claude Code, Codex, pi, OpenCode, Cursor and ACP agents run their own tools.
    limitsRefused: (parent, model, extra) => {
      const limits = mergeToolLimits(toolInheritance.carried(parent), extra)
      if (noToolLimits(limits)) return undefined
      const settings = store.settings.get()
      const choice = model ?? resolveModel({ role: "subagent", session: store.sessionModel(parent), roles: rolesFor(settings, store.sessionDirectory(parent)), catalog, cheapSubagent: featureOn(settings, "cheap_subagents", { safeMode: options.safeMode }) })
      const engine = catalogModel(catalog, choice.model)?.engine ?? (choice.model.startsWith("acp:") ? "acp" : "native")
      return engine === "native" ? undefined : `this turn limits the tools its sub-agents may use, and ${choice.model} runs on ${engine}, which would ignore the limits: use a model on MendCode's own engine`
    },
    model: (parent, input) => {
      const previous = input.task_id ? store.sessionModel(input.task_id) : undefined
      const hash = input.model?.lastIndexOf("#") ?? -1
      const shorthand = hash > 0 ? input.model!.slice(hash + 1) : undefined
      if (shorthand && input.variant && shorthand !== input.variant) throw new Error("conflicting task variants")
      let raw = hash > 0 ? input.model!.slice(0, hash) : input.model
      // A model named without its provider (`gpt-6.1-terra`) is the one catalog id it can only mean.
      if (raw) raw = catalogId(catalog, raw) ?? claudeFamilyId(catalog, raw) ?? raw
      // A model that only runs on another engine (Claude Code's `claude-opus`) names that engine itself: asking for it is the opt-in.
      const engine = input.engine ?? (raw ? modelEngine({ model: raw }, catalog) : undefined)
      const agent = agents.port().subagents(store.sessionDirectory(parent)!).find((agent) => agent.name === (input.agent ?? (input.task_id ? store.sessionAgent(input.task_id) : "general")))
      // Everything wrong with an engine delegation in one error, so the next call is right instead of the third.
      const restricted = !!engine && engine !== "native" && !!agent && !!(agent.tools || agent.deny?.some((tool) => tool !== "todo") || agent.permissionRules?.length)
      const restrictedNote = restricted ? `agent "${agent!.name}" limits tools or paths, which ${engine} cannot enforce: omit agent (a general sub-agent) to use ${raw ?? "this model"}, or keep "${agent!.name}" on a native model` : undefined
      if (engine) {
        if (store.meta.get(`session.local-tools.restricted:${parent}`) === "true") throw new Error(crossEngineRemoteRefusal(engine))
        if (options.safeMode || store.settings.get().tier !== "full" || !featureOn(store.settings.get(), "subagents")) throw new Error(`cross-engine delegation needs the full tier${raw ? ` (${raw} runs on the ${engine} engine)` : ""}`)
        const engineOf = (model: ModelChoice) => modelEngine(model, catalog) ?? (model.model.startsWith("acp:") ? acpAgentKey(model.model) : "native")
        raw ??= previous?.model
        // Another engine is never given a model it was not asked for; the error names that engine's ids so the next call can be exact.
        const ofEngine = catalog.list(true).filter((model) => engineOf({ model: model.id }) === engine).map((model) => model.id)
        if (!raw) throw new Error(ofEngine.length ? `engine delegation needs an exact model; ${engine} models: ${ofEngine.slice(0, 6).join(", ")}` : `no ${engine} model is configured: ${engine === "native" ? "connect a provider in /connect" : `${input.engine} must be installed and signed in`} (\`mendcode models\` lists the ids)`)
        if (engineOf({ model: raw }) !== engine) throw new Error(`model ${raw} does not run on the ${engine} engine${ofEngine.length ? `; its models: ${ofEngine.slice(0, 6).join(", ")}` : ""}${restrictedNote ? `; also ${restrictedNote}` : ""}`)
      }
      if (restrictedNote) throw new Error(restrictedNote)
      const fallback = previous ?? resolveModel({ role: "subagent", session: store.sessionModel(parent), roles: rolesFor(store.settings.get(), store.sessionDirectory(parent)), catalog, cheapSubagent: featureOn(store.settings.get(), "cheap_subagents", { safeMode: options.safeMode }) })
      const variant = input.variant ?? shorthand ?? (!raw && !previous ? agent?.model ? agent.variant : store.settings.get().subagent_variant : undefined)
      const choice = { ...(raw ? { model: raw } : !previous && agent?.model ? { model: agent.model } : fallback), ...(variant ? { variant } : {}), ...(!variant && !raw && !previous && agent?.effort ? { effort: agent.effort } : {}) }
      if (!catalog.selectable && !raw && !variant && !agent?.model && !agent?.effort) return previous
      const problem = invalidChoice(choice, catalog, engine ? "main" : "subagent")
      // The model that asked gets the ids it probably meant, so its next call can be right.
      const near = problem?.startsWith("unknown model") ? nearModels(catalog, choice.model) : []
      if (problem) throw new Error(near.length ? `${problem}; use an exact id such as ${near.join(", ")}` : `${problem}; \`mendcode models\` lists the ids`)
      return choice
    },
    describe: (parent, model) => {
      const settings = store.settings.get()
      const choice = usableEffort(model ?? resolveModel({ role: "subagent", session: store.sessionModel(parent), roles: rolesFor(settings, store.sessionDirectory(parent)), catalog, cheapSubagent: featureOn(settings, "cheap_subagents", { safeMode: options.safeMode }) }), catalog)
      const info = catalogModel(catalog, choice.model)
      const engine = info?.engine ?? (choice.model.startsWith("acp:") ? acpAgentKey(choice.model) : "native")
      const fast = info && fastFor(settings, engine === "claude" ? { engine, id: claudeAlias(choice).model } : info, choice.fast, choice.parameters?.service_tier)
      return { model: choice.model, ...(info?.name ? { name: info.name.slice(0, 160) } : {}), ...(info?.provider ? { provider: info.provider } : {}), engine, ...(choice.effort ? { effort: choice.effort } : {}), ...(choice.variant ? { variant: choice.variant } : {}), ...(fast ? { fast: true } : {}) }
    },
    submit: async (sessionId, text, mode, command, generation) => {
      const messageId = ids("item")
      submittingTasks.set(sessionId, { generation, messageId })
      try {
        if (generation > 1) for (const saved of cancelledDeliveries(sessionId)) await removeDelivery(actors.get(sessionId), sessionId, QueueId.parse(saved))
        // A restart can interrupt a generation whose instruction is still queued: it goes along with the new one, as one entry a
        // stop can remove, neither lost nor read twice. The old entry stays until the new one is stored.
        const actor = actorFor(sessionId)
        if (actor === undefined) throw new Error("unknown child session")
        let instruction = text, shown = command?.displayText, files = command?.attachments ?? []
        const earlier = waitingTasks.get(sessionId)
        const older = earlier && earlier.generation < generation ? earlier : undefined
        const waiting = older && store.queueOf(sessionId).find((entry) => entry.queueId === older.queueId)
        // A running turn may already hold the old one: it is taken back first, as a stop would.
        const running = actor.snapshot().turnId !== undefined
        if (older && running) await removeDelivery(actor, sessionId, older.queueId)
        const replaces = running ? undefined : older?.queueId
        if (waiting && (!running || waitingTasks.get(sessionId) !== older) && waiting.text !== text) {
          const joined = (old: string, next: string) => {
            const both = joinInstructions(old, next, MAX_INLINE_TEXT)
            if (both.cut) logLine("warn", `[TASK]: ${sessionId}: the waiting instruction and the new one do not fit one message; the start of the waiting one was left out`)
            return both.text
          }
          instruction = joined(waiting.text, text)
          if (shown !== undefined) shown = joined(waiting.displayText ?? waiting.text, shown)
          files = [...waiting.attachments, ...files].slice(-32)
        }
        const safe = captured(sessionId, instruction)
        if ("ok" in safe) throw new Error(safe.message)
        await actor.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId, mode })
        const display = shown !== undefined ? captured(sessionId, shown) : undefined
        if (display && "ok" in display) throw new Error(display.message)
        const current = store.tasks.get(sessionId)
        if (current?.generation === generation && current.state === "cancelled") return
        if ((current?.generation === generation && current.state === "queued") === false) throw new Error("child generation changed before submission")
        const result = await actor.handle({ id: ids("command"), clientId: taskClientId, type: "user.submit", sessionId, messageId, delivery: "queue", text: safe.text, attachments: files, ...(display ? { displayText: display.text } : {}), ...(replaces ? { replaces } : {}) }, display?.text)
        if (!result.ok) throw new Error(result.message)
        const delivery = waitingTasks.get(sessionId)
        if (!delivery || delivery.queueId !== result.result?.queueId) return
        delete delivery.submitting
        const latest = store.tasks.get(sessionId)
        if (latest?.generation === generation && latest.state === "queued") return
        await removeDelivery(actor, sessionId, delivery.queueId)
      } finally {
        if (submittingTasks.get(sessionId)?.messageId === messageId) submittingTasks.delete(sessionId)
      }
    },
    cancel: async (sessionId) => {
      const turnId = actors.get(sessionId)?.snapshot().turnId
      if (turnId) await actorFor(sessionId)!.handle({ id: ids("command"), clientId: taskClientId, type: "turn.cancel", sessionId, turnId })
    },
  })
  // A task still queued when the last daemon ended is interrupted now, but its entry is still there for a parent's stop to remove.
  for (let page = store.meta.list(pendingKey); page.length; page = store.meta.list(pendingKey, 1_000, page.at(-1)!.key)) {
    for (const row of page) {
      const sessionId = row.key.slice(pendingKey.length) as SessionId
      const [generation, queueId] = row.value.split(":") as [string, QueueId]
      if (store.tasks.get(sessionId)?.generation === Number(generation) && store.queueOf(sessionId).some((entry) => entry.queueId === queueId)) waitingTasks.set(sessionId, { generation: Number(generation), queueId })
      else store.meta.delete(row.key)
    }
  }
  /** Whether a session may start sub-agents: a side question never, a workflow task only when `subagentDepth` nests, anything else below that depth. */
  const nests = (sessionId: SessionId) => asideSessions.isAside(sessionId) ? false : workflows.execution(sessionId) !== undefined ? (store.settings.get().subagentDepth ?? 1) > 1 : tasks.port.nests(sessionId)
  /** `@name message` to a child this session already has: it continues that child (docs/agents.md, "`@agent` mentions"). */
  const mentionRouting = createMentionRouting({
    children: (parentId) => tasks.list(parentId),
    task: (taskId) => store.tasks.get(taskId),
    file: path.join(options.dir, "agent-mentions.json"),
    resume: (parentId, task, prompt) => tasks.port.run(parentId, { description: task.description, prompt, task_id: task.taskId, background: true }, new AbortController().signal),
    failed: (parentId, task, message) => void actorFor(parentId)?.notify(secrets.mask(parentId, `A message for @${task.agent} (task ${task.taskId}) could not be sent when it finished: ${message}`)),
  })
  const recall = createSessionRecall(store)
  const computer = createLazyComputerControl(store, options.dir, { ...options.computer, enabled: computerOn })
  const browser = createLazyBrowserControl({ ...options.browser, hasSession: (sessionId) => store.hasSession(sessionId as SessionId) })

  /** Inline shell of custom commands: held here, run by the engine as `shell` tool calls of the turn (docs/commands.md). */
  const inlineShells = createInlineShellTable()
  const commandExecution = createCommandExecution({
    catalog,
    ...(options.info?.engine ? { engine: options.info.engine } : {}),
    inlineShell: (command) => inlineShells.hold(command),
    prompt: async (input) => {
      if (!options.mcp?.getPrompt && !options.mcp?.getPromptResult) throw new Error("MCP prompts are unavailable")
      const result = await (options.mcp.getPromptResult?.(input) ?? options.mcp.getPrompt!(input))
      return typeof result === "string" ? result : (await import("../../mcp/src/prompts")).promptText(result)
    },
  })
  // Overlap notes (docs/overlap.md): the tracker module loads with the first shell or edit call while `overlap_notes` is on.
  let overlapTracker: import("./repo-overlap").RepoOverlap | undefined
  let overlapLoading: Promise<import("./repo-overlap").RepoOverlap> | undefined
  /** Reads before the tracker loaded: it starts with them, so an edit from one of them is known to be old. */
  const MAX_EARLY_READS = 400
  const earlyReads: import("./repo-overlap").OverlapRead[] = []
  const overlapOn = () => featureOn(store.settings.get(), "overlap_notes", { safeMode: options.safeMode === true })
  const overlap: import("./repo-overlap").OverlapPort = {
    async begin(call) {
      if (!OVERLAP_TOOLS.test(call.tool) || !overlapOn()) return undefined
      overlapTracker ??= await (overlapLoading ??= import("./repo-overlap").then(({ createRepoOverlap }) => {
        const tracker = createRepoOverlap({ enabled: overlapOn, now: () => clock.now(), session: (id) => (store.hasSession(id as SessionId) ? store.sessionInfo(id as SessionId) : undefined) })
        tracker.onSharing((id) => publishActivity(id as SessionId, actors.get(id as SessionId)?.snapshot().foreground ?? "idle", true))
        for (const call of earlyReads.splice(0)) tracker.read(call)
        return tracker
      }))
      return overlapTracker.begin(call)
    },
    read(call) {
      if (overlapTracker) return overlapTracker.read(call)
      if (!overlapOn()) return
      earlyReads.push({ ...call, at: clock.now() })
      if (earlyReads.length > MAX_EARLY_READS) earlyReads.shift()
    },
    sharing: (sessionId) => overlapTracker?.sharing(sessionId) ?? false,
  }
  /** Whether a session's engine runs its tools itself (Codex, pi, an ACP agent): its calls are heard from its events, once per turn. */
  const ownToolsEngine = (sessionId: SessionId) => {
    const engine = options.info?.engine && options.info.engine !== "native" ? options.info.engine : (() => {
      const model = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
      return model.model.startsWith("acp:") ? "acp" : modelEngine(model, catalog) ?? "native"
    })()
    return engine !== "native" && engine !== "claude"
  }
  const continuity = createContinuity({ store, now: () => clock.now(), requestId: () => ids("request"), emit: (event) => void sessionSink.append(event), mask: (sessionId, text) => secrets.mask(sessionId, text), notify: async (record, text) => actorFor(record.sessionId)?.notify(text) })
  const rawEngine = options.engine({
    overlap,
    notify: (sessionId, text) => void actorFor(sessionId)?.notify(secrets.mask(sessionId, text)),
    compactionAhead: (sessionId, state, reason) => aheadChanged(sessionId, state, reason),
    engineAgentEvent: (sessionId, turnId, event) => actorFor(sessionId)?.agentEvent(turnId, event),
    engineBackground: (sessionId, tasks, stop) => {
      const before = new Map((engineTasks.get(sessionId) ?? []).map((task) => [task.id, task.startedAt]))
      if (tasks.length) engineTasks.set(sessionId, tasks.map((task) => ({ ...task, startedAt: before.get(task.id) ?? clock.now() })))
      else {
        engineTasks.delete(sessionId)
        endLostAgents(sessionId)
      }
      if (tasks.length && stop) engineTaskStops.set(sessionId, stop)
      else engineTaskStops.delete(sessionId)
      // A stopping daemon's engines end their processes after the database closed: nobody is left to tell.
      try { globalSink.append({ type: "session.background.changed", sessionId }) } catch (error) { if (!(error instanceof RangeError)) throw error }
    },
    continuity: continuity.forSession,
    compound: (sessionId) => compoundCalls.get(sessionId),
    reasoning: reasoning.port,
    budget: budgets,
    auxiliary: auxiliaryUsage,
    trace,
    // A side session (`/btw`) runs as a child: its agent's tools and model, no orientation, no recall.
    tasks: { ...tasks.modelPort, status: (parentId, input, signal) => input.action === "progress" ? agentProgress(parentId, input.task_id, signal) : tasks.modelPort.status(parentId, input, signal), isChild: (sessionId) => tasks.modelPort.isChild(sessionId) || asideSessions.isAside(sessionId), nests, readOnly: asideReads, personal: (sessionId) => asideSessions.isAside(sessionId) && !asideReads(sessionId) },
    clock,
    store,
    grants,
    runLimits,
    sessionRules: sessionPermissions.effective,
    customTools,
    skills,
    extensions,
    secrets,
    extensionLayers: layersFor,
    agents: {
      ...agents.port(),
      // A model the user picked in a bot's chat runs instead of the bot's own (agentModelOf says the same for the other engines).
      primary: (sessionId, override, detail) => {
        const profile = agents.port().primary(sessionId, override, detail)
        if (!profile || override || !store.meta.get(pickedModelKey(sessionId))) return profile
        const { model: _model, effort: _effort, variant: _variant, ...rest } = profile
        return rest
      },
    },
    plans: { latest: (sessionId) => readPlanReviews(store, sessionId, 1)[0], pointer: (sessionId) => planFiles.pointer(sessionId), roots: (sessionId) => planFiles.roots(sessionId), anchored: (sessionId) => planFiles.anchored(sessionId) },
    background: (sessionId) => background.forSession(sessionId),
    interactive: (sessionId) => interactive.forSession(sessionId),
    // The host is built below; tools only call this during turns, after startup.
    workflows: (sessionId) => workflows.port(sessionId, store.sessionInfo(sessionId)?.directory ?? process.cwd()),
    peers: (sessionId) => peers.port(sessionId),
    huddle: (id) => store.huddleToolSeen(id) && huddleOn() ? huddles().then((host) => host.engine(id)) : undefined,
    threads: (sessionId) => assignments.port(sessionId, threads.port(sessionId)),
    packages: selfPackages,
    sessionMeta: (sessionId) => async (request) => {
      if (!featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode }) || store.meta.get(`session.local-tools.restricted:${sessionId}`) === "true") throw new Error("Session metadata is disabled or local only")
      if (request.action === "settle") return lifecycle.requestSettle(sessionId, request.reason)
      return lifecycle.run(sessionId, request)
    },
    recall: (sessionId) => recall.port(sessionId),
    computer: (sessionId) => computer.port(sessionId),
    harness: { args: (sessionId) => hostBridge.args(sessionId), servers: (sessionId) => hostBridge.servers(sessionId), waiting: () => hostBridge.waiting(), instructions: (sessionId, harness) => hostBridge.instructions(sessionId, harness) },
    settingsWrite: (patch) => writeSettings(patch),
    browser: (sessionId) => {
      const port = browser.port(sessionId)
      return { run: async (request, signal) => store.meta.get(`session.local-tools.restricted:${sessionId}`) === "true" && ["tabs", "open_tab", "select_tab", "close_tab"].includes(request.action)
        ? { ok: false as const, error: "Browser tab control is local only" }
        : port.run(request, signal) }
    },
    review: (sessionId) => reviews.port(sessionId),
    // Built below with the loop service; tools only call this during turns.
    // A bot's learning tools (notes, skills, its own schedules): only for a bot's session with the flag on.
    bot: (sessionId) => {
      const name = botLearnModule ? botNameOf(sessionId) : undefined
      const directory = name ? store.sessionDirectory(sessionId) : undefined
      return name && directory ? botLearnModule!.createBotPort({ dir: options.dir, name, directory: canonicalDir(directory), sessionId, redact: (text) => secrets.mask(sessionId, text), loops: { list: () => loops.list(), stop: (loopId) => loops.stop(loopId), create: createLoop } }) : undefined
    },
    // The Today chat's tool: only for a Today chat, once its module is loaded (the turn's start loads it).
    today: (sessionId) => (todayModule && isTodaySession(sessionId) ? todayService().port : undefined),
    // The tool of a chat with a Blueprint draft open; the documents module loads with its first call.
    blueprint: (sessionId) => (openBlueprint(sessionId) ? { save: async (document) => (await import("./blueprint-commands")).saveBlueprint(blueprintDeps, sessionId, document) } : undefined),
    loops: (sessionId) => createLoopPort({ directory: store.sessionInfo(sessionId)?.directory ?? process.cwd(), sessionId, service: loops, create: createLoop }),
    // Loop runs: report-only runs have no plan tools; reads the loop's creator could make without asking do not ask again.
    // A workflow task reads what the session that started its run could read without asking, and its package.
    loopRun: { reportOnly: (sessionId) => loops.reportOnlySession(sessionId), inheritedReads: (sessionId) => {
      const workflow = workflowContext(sessionId)?.workflow
      if (!workflow) return loopInheritedReads(sessionId)
      const starter = starterReads(workflow.originSessionId)
      const roots = [...(starter?.roots ?? []), ...(workflow.packageRoot ? [workflow.packageRoot] : [])]
      return starter?.all || roots.length ? { all: starter?.all ?? false, roots } : undefined
    } },
    // The project service is built on first use; the `worktree` tool only calls this during turns.
    worktrees: (sessionId) => worktreePort(sessionId),
    prWatch: (sessionId) => prWatch.port(sessionId),
    // `pr_review`: the session's `/pr review` and the reviewer's jobs, through the service's own control (built on first use). Like
    // `pr.review` it runs gh on this machine, so a session restricted to local tools is refused.
    prReview: (sessionId) => lazyPrReviewPort({
      sessionId,
      directory: () => store.sessionInfo(sessionId)?.directory,
      control: async (input) => store.meta.get(`session.local-tools.restricted:${sessionId}`) === "true" ? { ok: false, message: "the PR reviewer runs gh on this machine and is local only" }
        : !prReviewOn() ? { ok: false, message: "The PR reviewer is off: the user turns it on with /pr on (experimental.pr_review)" }
        : (await prReviewService()).control(input),
    }),
    // Built below with the goal service; the goal tools only call this during turns.
    goals: (sessionId) => goals.port(sessionId),
    aiConfig: (sessionId) => ({ run: async (input) => (await getAIConfig()).port(sessionId).run(input) }),
    inlineShell: (text) => inlineShells.find(text),
    emitGlobal: (event) => void globalSink.append(event),
    memory: {
      request: (directory, input, sessionId, approved) => modelMemory.request(directory, input, sessionId ? originOf(sessionId as SessionId) : undefined, approved),
      saved: (directory) => store.memories.list({ directory, status: "saved", profile: areaOf(store.settings.get(), directory) }),
      visible: ({ directory, sessionId }) => store.memories.list({ directory, status: "saved", profile: areaOf(store.settings.get(), directory), ...(sessionId ? { session: sessionId } : {}) }),
      related: ({ directory, sessionId, prompt, limit }) => store.memories.related({ text: prompt, directory, limit, profile: areaOf(store.settings.get(), directory), ...(sessionId ? { session: sessionId } : {}) }),
      links: (memoryIds) => store.memories.links(memoryIds),
      profile: ({ directory }) => store.memoryProfiles.read(areaOf(store.settings.get(), directory)),
      propose: (entry) => proposeMemory(entry),
      graph: (directory) => graphFor(directory),
      link: (input) => linkMemories(input),
    },
  })

  /** The engine that runs a model's turns, as the handoff records it: the daemon's own ("native"), "claude", "pi" or "acp:<agent>"; undefined where the engine cannot be switched (Codex, faux). */
  const engineKeyOf = (model: ModelChoice, models: ModelCatalog = catalog) => (modelEngine(model, models) ?? (model.model.startsWith("acp:") ? acpAgentKey(model.model) : options.info?.engine === "native" ? "native" : undefined))
  // Saved optional-engine choices must not fall through to native calls. OpenCode Zen is a separate, catalogued provider.
  const retiredEngineChoice = (model: ModelChoice) => ["opencode", "cursor"].includes(model.model.split(":")[0]!) && !catalog.list().some((entry) => entry.id === model.model && !entry.engine)
  /** Half of where the native engine packs this model: what it takes of another engine's conversation, so the next call has room. */
  const rebuildBudget = (choice: ModelChoice) => {
    const info = catalog.list().find((entry) => entry.id === choice.model)
    const settings = store.settings.get()
    const at = (info ? modelCompactAt({ model: info, providers: options.providers?.list(true) ?? [], settings }) : undefined) ?? settings.compactAtTokens ?? DEFAULT_COMPACT_AT_TOKENS
    return Math.floor(at / 2)
  }
  /**
   * The conversation another engine ran, appended to the native history as its own messages (docs/sessions.md, "Engine
   * switch"). Done when the session moves to the native engine, outside any turn, so the next turn's undo mark includes it;
   * a session that moved before this existed gets it at its next turn or `/compact`.
   */
  const importForeign = (sessionId: SessionId, choice: ModelChoice, untilTurnId?: string) => {
    if (options.info?.engine !== "native" || engineKeyOf(choice) !== "native") return undefined
    const rebuilt = portable.rebuild({ sessionId, untilTurnId, budgetTokens: rebuildBudget(choice), to: choice.model, write: true })
    if (rebuilt) store.engineMessages.save(sessionId, "native", [...store.engineMessages.load(sessionId, "native"), ...rebuilt.messages])
    return rebuilt
  }
  const retiredEngineError = { status: "error" as const, code: "engine_unavailable", message: "[DAEMON]: optional engine removed; select an available model or use a portable handoff" }
  /** The default a session without a model of its own last followed, once it ran a turn (`keepSessionEngine`). Cleared by `/model`. */
  const followedKey = (sessionId: SessionId) => `session.followed-default:${sessionId}`
  /** Set when the user picks a model for the session (`/model`): that pick runs instead of the model its agent (bot) names. */
  function pickedModelKey(sessionId: SessionId) {
    return `session.model-picked:${sessionId}`
  }
  /**
   * Another bot brings its own model again: a model picked for the previous bot no longer overrides it. Selecting the same bot again,
   * assigning a bot to a chat that had none (its first message) or leaving for build/plan keeps the user's pick.
   */
  function resetPickForAgentSwitch(sessionId: SessionId, previous: string | undefined, next: string | undefined) {
    if (previous && next && previous !== next) store.meta.set(pickedModelKey(sessionId), "")
  }
  /** A session that inherits the model and the agent of another keeps the pick that made that model win over the agent's. */
  function inheritPickedModel(from: SessionId, to: SessionId) {
    if (store.meta.get(pickedModelKey(from))) store.meta.set(pickedModelKey(to), "1")
  }
  /** What a session without a model of its own follows in its project: the `main` role, else the catalog's default model. */
  const followedDefault = (sessionId: SessionId): ModelChoice => {
    const main = rolesFor(store.settings.get(), store.sessionDirectory(sessionId)).main
    return main && catalog.allows?.(main.model) !== false ? main : { model: catalog.defaults.model }
  }
  /** The model the session's last call ran on, from its newest events (a hub chat's copy here names no model of its own). */
  function lastUsedModel(sessionId: SessionId, catalog: ModelCatalog): ModelChoice | undefined {
    const model = store.recentUsage(sessionId, 1)[0]?.model
    return model ? { model: catalogModel(catalog, model)?.id ?? model } : undefined
  }
  function modelDetails(sessionId: SessionId) {
    // A chat the hub runs uses the hub's agents and default: this device's say nothing about it.
    if (syncHubOf?.(sessionId)) {
      // The copy's own event log: calls synced from the hub are left out of this device's usage table.
      const used = store.recentUsage(sessionId, 1)[0]
      return used?.model ? { usedModel: { model: used.model, provider: used.provider, different: false } } : {}
    }
    let missing: ModelChoice | undefined
    const agent = agentModelOf(sessionId, catalog, undefined, (choice) => { missing = choice })
    // Model parameters can hold private values (metadata, keys); read-only peers receive this, so they stay out.
    const { parameters: _private, ...configuredModel } = agent ?? missing ?? store.sessionModel(sessionId) ?? followedDefault(sessionId)
    const last = store.usageCalls.lastModel(sessionId)
    const canonical = (name: string) => catalogModel(catalog, name)?.id ?? claudeFamilyId(catalog, name) ?? name
    const sameFamilyVersion = (short: string, full: string) => {
      const entry = catalogModel(catalog, short)
      return entry?.engine === "claude" && /^claude-[a-z]+$/.test(short) && full.startsWith(`${short}-`) && /^\d+(?:-\d+)*$/.test(full.slice(short.length + 1))
    }
    const configured = canonical(configuredModel.model)
    // Codex reports its model without the prefix the catalog lists it under.
    const used = last?.model ? canonical(last.provider === "codex" && configured.startsWith("codex:") ? `codex:${last.model}` : last.model) : ""
    return { configuredModel, ...(last?.model ? { usedModel: { ...last, different: configured !== used && !sameFamilyVersion(configured, used) && !sameFamilyVersion(used, configured) } } : {}) }
  }
  /**
   * The default is for new sessions (docs/sessions.md, "The default model and running sessions"). A session that follows it and already
   * ran keeps following it on the same engine, but a default moved to another engine (Claude Code, pi, an ACP agent, or back to the
   * daemon's own) does not move it: it gets the default it followed as its own model, as `/model` would set it. `ran` records the default
   * a turn starts on; a record of a model the catalog does not list (yet) is left for later.
   */
  function keepSessionEngine(sessionId: SessionId, ran = false, override?: string) {
    if (!catalog.selectable || !store.hasSession(sessionId) || store.sessionModel(sessionId)) return
    let missing = false
    if (agentModelOf(sessionId, catalog, override, () => { missing = true }) || missing) return
    if (override && (agentModelOf(sessionId, catalog, undefined, () => { missing = true }) || missing)) return
    const saved = store.meta.get(followedKey(sessionId))
    let before: ModelChoice | undefined
    try { before = saved ? JSON.parse(saved) as ModelChoice : undefined } catch { before = undefined }
    if (before && !catalogModel(catalog, before.model)) return
    const now = followedDefault(sessionId)
    if (before && engineKeyOf(before) !== engineKeyOf(now) && !invalidChoice(before, catalog) && !retiredEngineChoice(before)) return store.setSessionModel(sessionId, before)
    const value = JSON.stringify(now)
    if ((before || ran) && saved !== value) store.meta.set(followedKey(sessionId), value)
  }

  /** The text and the other attachments of a message whose `text/plain` attachments are put back in where their labels stand. */
  function withPastedTexts(input: Pick<TurnInput, "text" | "attachments" | "authority">): Pick<TurnInput, "text" | "attachments" | "authority"> {
    const texts = new Map<number, string>()
    input.attachments.forEach((ref, index) => {
      if (ref.mime !== "text/plain") return
      try { texts.set(index, pastedText(store.readBlob(ref.sha256))) } catch { texts.set(index, "\n[a pasted text is no longer available]\n") }
    })
    const inlined = inlineTexts(input.text, input.attachments, texts)
    const pasted = input.authority && onlyPasted(input.authority.text, input.attachments, texts)
    return { text: inlined.text, attachments: inlined.refs, ...(input.authority && pasted ? { authority: { ...input.authority, pasted } } : {}) }
  }

  /** Loop notices the creator's model has not read yet: one entry per loop, folded into the user's next message. In memory only; the transcript keeps every notice. */
  const LOOP_NOTES_MAX = 5
  type LoopNote = { text: string; runs: number; seq: number }
  const loopNotes = new Map<SessionId, Map<string, LoopNote>>()
  /** What each session's latest turn runs with: a queued message that names the same model and agent can join it (`runsAs`). */
  const turnRuns = new Map<SessionId, { turnId: string; model: ModelChoice; /** The model the engine routers were handed, if the turn named one. */ named: ModelChoice | undefined; agent: string; selection: { model?: ModelChoice | undefined; agent?: string | undefined } | undefined; /** Its plan was approved: nothing else joins it. */ closed?: true }>()
  const agentNow = (sessionId: SessionId) => livePermission(sessionId) === "plan" ? "plan" : store.sessionAgent(sessionId) ?? "build"
  const agentWins = (agent: ModelChoice | undefined, selected?: ModelChoice) => Boolean(agent && (!selected || modelEngine(agent, catalog) || agent.model.startsWith("acp:")))
  const resolveTurn = (sessionId: SessionId, selection: { model?: ModelChoice | undefined; agent?: string | undefined } | undefined) => {
    let missing: string | undefined
    const agent = agentModelOf(sessionId, catalog, selection?.agent, (choice) => { missing = choice.model })
    const wins = agentWins(agent, selection?.model)
    const routed = (wins ? agent : selection?.model) ?? resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
    const refusal = missing && !selection?.model && (options.info?.engine !== "native" || modelEngine(routed, catalog) || routed.model.startsWith("acp:"))
      ? { status: "error" as const, code: "engine_unavailable", message: `[DAEMON]: Bot ${selection?.agent ?? store.sessionAgent(sessionId)} names unavailable model ${missing}; use /model to choose an available model for this chat or change the bot model.` } : undefined
    return { model: missing && !selection?.model && !refusal ? { model: missing } : routed, selection: agent && wins && selection?.model?.model !== agent.model ? { ...selection, model: agent } : selection, refusal }
  }
  const modelOfTurn = (sessionId: SessionId, selection: { model?: ModelChoice | undefined; agent?: string | undefined } | undefined) => resolveTurn(sessionId, selection).model
  function runsAs(sessionId: SessionId, turnId: string, selection: { model?: ModelChoice | undefined; agent?: string | undefined }): boolean {
    const turn = turnRuns.get(sessionId)
    if (turn?.turnId !== turnId || turn.closed) return false
    // A turn that named no agent follows the session's: once that changed, a message for either one gets its own turn.
    if (selection.agent && (selection.agent !== turn.agent || (!turn.selection?.agent && agentNow(sessionId) !== turn.agent))) return false
    if (!selection.model) return true
    // The chat's model was changed while the turn runs: which of the two its next call uses is the engine's matter, so the message waits.
    if (!isDeepStrictEqual(modelOfTurn(sessionId, turn.selection), turn.model)) return false
    // What the message leaves unsaid (its effort, say) asks for nothing else than what runs.
    return Object.entries(modelOfTurn(sessionId, selection)).every(([key, value]) => value === undefined || isDeepStrictEqual(value, turn.model[key as keyof ModelChoice]))
  }
  /** What quick answers told the user and the running agent has not read yet (`side-notes.ts`). */
  const sideNotes = createSideNotes()
  const engine: typeof rawEngine = {
    ...rawEngine,
    async runTurn(turn) {
      // Model history decodes grouped rows in place; appends never rewrite the prefix.
      if (assignments.take(turn.sessionId, turn.deliveryId, turn.text, turn.authority?.synthetic === true)) turn = { ...turn, confirmedAssignment: true }
      // Bots: the memory reader loads at the first turn of a bot's session, never for any other turn.
      if (botsOn() && isBotSession(turn.sessionId)) {
        botMemoryModule ??= await import("./bot-memory")
        botRecallModule ??= await import("./bot-recall")
        botLearnModule ??= await import("./bot-learn")
      }
      // A Today chat's turn loads Today's module (its tool's port), also after a restart; no other turn does.
      if (isTodaySession(turn.sessionId)) await loadToday()
      const unread =!turn.authority?.synthetic ? loopNotes.get(turn.sessionId) : undefined
      if (unread?.size) {
        loopNotes.delete(turn.sessionId)
        const { foldRunNotices } = await import("@mendcode/loops")
        const notices = `${foldRunNotices([...unread.values()])}\n\n`
        turn = { ...turn, text: notices + turn.text, attachments: shiftPlaced(turn.attachments, notices.length) }
      }
      // A system continuation must not acquire tools its paused peer turn could not call, including after restart.
      const restrictionKey = `session.local-tools.restricted:${turn.sessionId}`
      if (turn.authority?.synthetic) {
        // The paused prompt's own exclusions come back too, not only the peer set: whatever it launches inherits them (tool-inheritance.ts).
        const turnOptions = continuationTurnOptions(turn.turnOptions, store.meta.get(restrictionKey) === "true")
        const saved = toolInheritance.pausedExcluded(turn.sessionId)
        const resumed = saved.length ? { ...turnOptions, excludeTools: [...new Set([...(turnOptions?.excludeTools ?? []), ...saved])] } : turnOptions
        if (resumed) turn = { ...turn, turnOptions: resumed }
      } else {
        const excluded = turn.turnOptions?.excludeTools ?? []
        store.meta.set(restrictionKey, String(excluded.includes("threads") && excluded.includes("pr_watch")))
      }
      // The run a peer fired, in the loop's own chat (an in-place run reuses it): that run's turns hold the peer's limits and no other run's.
      const firedLoop = lazyLoops.service?.forSession(turn.sessionId)
      const firedLimits = firedLoop ? toolInheritance.runLimits(firedLoop.loopId, firedLoop.runs)?.excludeTools : undefined
      if (firedLimits?.length) turn = { ...turn, turnOptions: { ...turn.turnOptions, excludeTools: [...new Set([...(turn.turnOptions?.excludeTools ?? []), ...firedLimits])] } }
      // Sub-agents of this turn read these; a stamped session (a workflow agent, a loop run) holds the limits it was made under.
      toolInheritance.apply(turn.sessionId)
      const exclusions = turn.turnOptions?.excludeTools ?? []
      if (needsHuddleExclusion(exclusions) || needsHuddleExclusion(runLimits.get(turn.sessionId)?.excludeTools)) {
        turn = { ...turn, turnOptions: { ...turn.turnOptions, excludeTools: [...new Set([...exclusions, "huddle"])] } }
      }
      toolInheritance.recordTurn(turn.sessionId, turn.turnOptions?.excludeTools ?? [])
      const resolved = resolveTurn(turn.sessionId, turn.selection)
      if (resolved.refusal && (turn.turnOptions?.noReply && turn.authority?.synthetic) !== true) return resolved.refusal
      keepSessionEngine(turn.sessionId, true, turn.selection?.agent)
      const model = modelOfTurn(turn.sessionId, turn.selection)
      if (retiredEngineChoice(model)) return retiredEngineError
      turnRuns.set(turn.sessionId, { turnId: turn.turnId, model, named: resolved.selection?.model, agent: turn.selection?.agent ?? agentNow(turn.sessionId), selection: turn.selection })
      const setPermissionMode = turn.setPermissionMode
      // An approved plan ends the plan agent inside the turn: a message that still names an agent waits for its own turn.
      // What it ran with is kept, for its compaction and side answers.
      turn = { ...turn, setPermissionMode: (mode) => { const run = turnRuns.get(turn.sessionId); if (run && mode !== "plan") run.closed = true; setPermissionMode(mode) } }
      // Every engine router reads the turn's selection, so a bot names its model even when it uses the native engine.
      if (resolved.selection !== turn.selection) turn = { ...turn, selection: resolved.selection }
      // A recorded notice (`actor.record`, the PR reviewer's news): already in the transcript, answered by no model on any engine. Only
      // the native engine keeps it in its own history; another program's engine is not started for it.
      if (turn.turnOptions?.noReply && turn.authority?.synthetic) {
        if (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:")) return { status: "ok" }
        return rawEngine.runTurn(turn)
      }
      // Only the native engine runs a command's inline shell through its own permission pipeline; no other engine may see a marker as an approved command.
      if (inlineShells.find(turn.text).length && (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:"))) return { status: "error", code: "unsupported", message: "[DAEMON]: inline shell in commands needs the native engine and a native model" }
      if (turn.turnOptions && Object.keys(turn.turnOptions).length) {
        // The model may have changed since the prompt was queued; an engine that cannot honour the options refuses rather than ignores them.
        if (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:")) {
          const excluded = turn.turnOptions.excludeTools ?? []
          // This exact restriction is enforced here, not delegated to the outside engine. It also survives synthetic wakes.
          const localPolicyOnly = Object.keys(turn.turnOptions).every((key) => key === "excludeTools") && excluded.every((key) => remoteTurnOptions().excludeTools!.includes(key)) && excluded.includes("threads") && excluded.includes("pr_watch")
          if (!localPolicyOnly) return { status: "error", code: "unsupported", message: "[DAEMON]: per-prompt options need the native engine" }
          turn = { ...turn, turnOptions: undefined }
        }
        // A message recorded without a reply calls no model, so no budget applies.
        if (turn.turnOptions?.noReply) return rawEngine.runTurn(turn)
      }
      try {
        const report = budgets.report(model.model)
        if (report.enforcement.blockers.length) throw new Error(report.enforcement.blockers.join("; "))
      } catch (error) { return { status: "error", code: "budget", message: (error as Error).message } }
      // Native requests check again before every call, including retries and compaction.
      if (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:")) {
        try { await budgets.guard({ model: model.model, signal: turn.signal, ask: turn.ask }) }
        catch (error) { return { status: "error", code: "budget", message: (error as Error).message } }
      }
      // The conversation this engine did not run (the session moved between native, Claude Code and ACP agents, a fork
      // started on one, a fork was merged back) goes in front of the message as budgeted context (docs/sessions.md).
      const external = Boolean(modelEngine(model, catalog)) || model.model.startsWith("acp:")
      // A long paste kept as a text attachment goes back into the message for an engine that reads it as text, here and in
      // every message it takes mid-turn; the native engine reads it from the attachment itself.
      if (external) {
        const takeQueued = turn.takeQueued
        turn = { ...turn, ...withPastedTexts(turn), ...(takeQueued ? { takeQueued: async (take) => { const queued = await takeQueued(take); return queued ? { ...queued, ...withPastedTexts(queued) } : undefined } } : {}) }
      }
      turn = sideNotes.attach(turn, external)
      const told = sideNotes.take(turn.sessionId)
      if (!external) importForeign(turn.sessionId, model, turn.turnId)
      const carried = portable.prepare({ sessionId: turn.sessionId, turnId: turn.turnId, key: engineKeyOf(model) })
      // An engine of another program (Claude Code, an ACP agent) takes the agent override as a permission ceiling and instructions.
      const profile = agents.port().primary(turn.sessionId, turn.selection?.agent)
      // After a compaction (whichever engine did it) the first turn is told where the plan file is, not given the plan.
      const planNote = planFiles.afterCompaction(turn.sessionId)
      // A message sent to the plan agent stops naming it once its plan is approved; from there the session's own agent counts.
      let messageAgent = turn.selection?.agent
      const currentProfile = () => agents.port().primary(turn.sessionId, messageAgent, { prompt: false })
      const planApproved = messageAgent === "plan" ? () => { messageAgent = undefined } : undefined
      const routed = withHandoff(external ? withExternalAgent(turn, profile, currentProfile, planApproved) : turn, [...carried.blocks, ...(planNote ? [planNote.text] : []), ...(told ? [told] : [])])
      const key = model.model.startsWith("acp:") ? acpAgentKey(model.model) as `acp:${string}` : modelEngine(model, catalog) ?? options.info?.engine
      let lease: ReturnType<NonNullable<typeof threadBridge>["open"]> | undefined
      try {
        // A sub-agent gets no thread bridge (no sub-agents of its own) unless `subagentDepth` lets it nest.
        if (nests(turn.sessionId) && (key === "claude" || key === "codex" || key?.startsWith("acp:")) && threadMcpEnabled(store.settings.get(), key as BridgeEngine, options.safeMode)) {
          const bridgeKey = key as BridgeEngine
          const module = await import("./thread-mcp")
          const { createOrchestrationReceipts } = await import("./orchestration-receipts")
          const { bridgeAuthorizer } = await import("./thread-mcp-approval")
          threadBridge ??= module.createThreadMcp({ clock, ...(options.threadMcpListener ? { listen: options.threadMcpListener } : {}) })
          const directory = store.sessionDirectory(turn.sessionId)!
          const allowed = () => !turn.signal.aborted && threadMcpEnabled(store.settings.get(), bridgeKey, options.safeMode) && store.sessionDirectory(turn.sessionId) === directory && store.meta.get(restrictionKey) !== "true"
          if (allowed()) lease = threadBridge.open({
            engine: bridgeKey, turn: routed, allowed, threads: threads.port(turn.sessionId),
            receipts: { project: directory, run: createOrchestrationReceipts(store.meta, (owner) => store.sessionSummary(owner as SessionId)?.lastHumanAt).run },
            models: catalog.list(true).map((info) => ({ id: info.id, engine: info.engine ?? (info.id.startsWith("acp:") ? acpAgentKey(info.id) : "native") })),
            authorize: bridgeAuthorizer({ turn: routed, directory, settings: () => store.settings.get(), profile: currentProfile, sessionRules: () => sessionPermissions.effective(turn.sessionId), allowed, mask: (text) => secrets.mask(turn.sessionId, text) }),
            create: async (title) => {
              const id = ids("session")
              const safe = captured(turn.sessionId, title)
              if ("ok" in safe) return { ok: false, message: safe.message }
              try { tasks.admitIdle(turn.sessionId, id) }
              catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Child admission denied" } }
              store.createSession({ id, directory, title: safe.text, parentId: turn.sessionId })
              store.setSessionModel(id, model)
              announceSession(id, directory, turn.sessionId)
              await actorFor(id)!.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId: id, mode: routed.permissionMode() })
              globalSink.append({ type: "task.changed", sessionId: id, parentId: turn.sessionId })
              return { ok: true, output: `sessionId=${id} state=idle` }
            },
            progress: (taskId, signal) => agentProgress(turn.sessionId, taskId, signal),
            delegate: async (args, signal) => {
              const safe = captured(turn.sessionId, args.prompt)
              if ("ok" in safe) return { ok: false, message: safe.message }
              const description = captured(turn.sessionId, args.description)
              if ("ok" in description) return { ok: false, message: description.message }
              const task = await tasks.port.run(turn.sessionId, { ...args, description: description.text, prompt: safe.text }, signal)
              return { ok: true, output: `task_id: ${task.taskId}\nstate: ${task.state}${taskMode(task.run)}\n${secrets.mask(task.taskId, task.result)}` }
            },
          })
          // `args` stays a getter: each start of the process reads it, and it writes Claude Code's config again when it is gone.
          if (lease) { const bridge = lease; routed.externalMcp = { get args() { return bridge.args }, servers: lease.servers, instructions: lease.instructions, cwd: directory, scrub: lease.scrub, waiting: lease.waiting, stream: lease.stream, keep: lease.keep } }
        }
        // Calls Claude Code, Codex, pi or an ACP agent makes to MendCode's tools during this turn run as calls of this turn.
        const leave = key === "claude" || key === "codex" || key === "pi" || key?.startsWith("acp:") ? hostBridge.enter(routed) : undefined
        const outcome = await rawEngine.runTurn(routed).finally(() => { leave?.(); sideNotes.detach(turn.sessionId) })
        if (outcome.status === "ok") { carried.commit(); planNote?.done() }
        // The native engine keeps its own turn in its history however it ended: it is not handed to it again as another engine's.
        else if (!external) carried.ran()
        return outcome.status === "error" && lease ? { ...outcome, message: lease.scrub(outcome.message) } : outcome
      } catch (error) {
        if (lease) throw new Error(lease.scrub(error instanceof Error ? error.message : String(error)))
        throw error
      } finally { lease?.release() }
    },
    needsCompaction: (sessionId) => rawEngine.needsCompaction(sessionId, turnRuns.get(sessionId)?.named),
    async compact(turn) {
      // The automatic compaction of a turn names nothing of its own: it runs with what that turn ran with, whatever was changed since.
      const run = turnRuns.get(turn.sessionId)
      const ran = !turn.selection && run?.turnId === turn.turnId ? run : undefined
      const resolved = ran ? { model: ran.model, selection: { ...ran.selection, model: ran.named ?? ran.model }, refusal: undefined } : resolveTurn(turn.sessionId, turn.selection)
      if (resolved.refusal) return resolved.refusal
      const selected = resolved.model
      if (retiredEngineChoice(selected)) return retiredEngineError
      // Like a turn, a bot's compaction names the bot's model so the engine router picks the engine its turns ran on, not the session's default.
      if (resolved.selection !== turn.selection) turn = { ...turn, selection: resolved.selection }
      if (options.info?.engine !== "native") {
        const model = resolveModel({ role: "compaction", roles: rolesFor(store.settings.get(), store.sessionDirectory(turn.sessionId)), catalog })
        try { await budgets.guard({ model: model.model, signal: turn.signal }) }
        catch (error) { return { status: "error", code: "budget", message: (error as Error).message } }
      }
      const outcome = await rawEngine.compact(turn)
      if (outcome.status !== "ok" || !outcome.empty) return outcome
      // Nothing of its own yet after an engine switch: the other engine's conversation becomes its history, then packs like any.
      if (importForeign(turn.sessionId, selected)) return rawEngine.compact(turn)
      const key = engineKeyOf(selected)
      const handoff = key ? portable.preview({ sessionId: turn.sessionId, key }) : undefined
      return handoff ? { ...outcome, note: handoffNote(handoff, selected.model) } : outcome
    },
  }

  /** The global events a sync token hears: the live tail of a session, a workflow run, a sub-agent and a chat's background work changing (each filtered below), and the daemon's own lifecycle notice. */
  const SYNC_PEER_GLOBALS = new Set<string>(["sync.tail", "sync.feed", "sync.inbox", "workflow.changed", "task.changed", "session.background.changed", "server.lifecycle"])
  const LOCAL_TERMINAL_GLOBALS = new Set<string>(["voice.live", "extension.feedback", "children.waiting", "tui.control.request", "mflow.waiting"])
  /** `encoded`: the frame already encoded by the caller (a reply, measured before it is sent); only an unfiltered ack or error passes it. */
  function send(connection: Connection, frame: Frame, encoded?: string) {
    // A bot hears only the sessions it subscribed to: the daemon's broadcasts (other projects, settings, quota) are not for it.
    if (connection.peer?.scope === "bot" && frame.kind === "global") return
    // A sync device follows a hub through `sync.tail` pushes and the two progress events below; nothing else the daemon broadcasts (loop prompts, settings, usage, other sessions' activity) is for it.
    if ((connection.peer?.scope === "sync" || connection.peer?.scope === "sync-run") && frame.kind === "global" && !SYNC_PEER_GLOBALS.has(frame.body.type)) return
    // What a terminal on this machine alone hears (the microphone level, an extension's toast, its launcher and control requests, a file waiting on the owner) does not go to a remote client; memory changes carry text a read-only peer cannot read.
    if (connection.remoteAddress && frame.kind === "global" && (LOCAL_TERMINAL_GLOBALS.has(frame.body.type) || (connection.peer?.readOnly && frame.body.type === "memory.changed"))) return
    // A workflow's progress reaches a sync peer only when it is a run token's and a chat of this machine that no device holds started the run (docs/sync.md).
    // The same holds for a sub-agent's progress (`task.changed`), which a device follows through its parent chat.
    // So does a chat's background work changing (an engine's agents and commands, the model's shells): the device asks the hub for the list again.
    if ((connection.peer?.scope === "sync" || connection.peer?.scope === "sync-run") && frame.kind === "global" && (frame.body.type === "workflow.changed" || frame.body.type === "task.changed" || frame.body.type === "session.background.changed") && (connection.peer.scope === "sync" || !deviceFollows(frame.body.type === "workflow.changed" ? frame.body.workflow.originSessionId : frame.body.type === "task.changed" ? frame.body.parentId : frame.body.sessionId))) return
    // The whole settings object (proxy URL credentials, provider parameters) is not for a read-only peer; `settings.get` is denied to it as well.
    if (connection.peer?.readOnly && frame.kind === "global" && frame.body.type === "settings.changed") return
    // A read-only token cannot read drafts (`draft.get`, `draft.list`), so it does not hear of one in an activity push either.
    if (connection.peer?.readOnly && frame.kind === "global" && frame.body.type === "session.activity" && frame.body.draft !== undefined) {
      const { draft: _typed, ...rest } = frame.body
      frame = { ...frame, body: rest }
    }
    if (connection.response) return connection.response(frame)
    const bytes = encoder.encode(encoded ?? encodeFrame(frame))
    connection.pending.push(bytes)
    connection.backlog += bytes.byteLength
    flush(connection)
    if (connection.backlog > MAX_CLIENT_BACKLOG_BYTES) connection.socket.end()
  }

  /**
   * Experimental bots: what memory review found in a bot's session is also kept as the bot's own notes (everywhere for the user
   * scope, this project for the project scope), deduped and redacted, so the bot's next chat in any folder starts knowing it.
   * The bot memory module is loaded by the bot's own turns, so a session of a bot always finds it; with the flag off nothing is written.
   */
  function keepBotNotes(job: { sessionId: string; directory: string }, memories: ReadonlyArray<{ scope: string; text: string; directory: string }>) {
    const module = botMemoryModule
    const name = module && botsOn() ? store.sessionAgent(job.sessionId as SessionId) : undefined
    const bot = name ? agents.auxiliary(job.directory, name) : undefined
    if (!module || !name || !bot?.bot || bot.source !== "user" || !bot.trusted) return
    const notes = (scope: string, directory?: string) => memories.filter((memory) => memory.scope === scope && (!directory || memory.directory === directory)).slice(0, 6).map((memory) => redactSecrets(memory.text).text)
    module.appendBotNotes({ dir: options.dir, name }, notes("user"))
    for (const directory of new Set(memories.map((memory) => memory.directory))) module.appendBotNotes({ dir: options.dir, name, directory: canonicalDir(directory) }, notes("project", directory))
  }
  /** Loops and workflows observe every session event (a map lookup per event each). */
  let extractedNotices: MemoryEntry[] = []
  const extractionOptions: Parameters<typeof createMemoryExtraction>[0] = {
    store, now: () => clock.now(), settings: (directory) => memorySettings(store.settings.get(), directory), extract: extractBudgeted,
    // A scripted run (headless, eval, replay, PR review child) configures run limits: it is not a conversation to learn from.
    ineligible: (sessionId) => reviewIneligible(runLimits, sessionId as SessionId),
    folderSkip: dreamSkip, dataDir: options.dir,
    commit: (job, memories) => {
      let proposed = 0
      const notices: MemoryEntry[] = []
      extractedNotices = notices
      if (!dreamEligible(job.directory)) { maintainMemory(job.directory); return 0 }
      // What the user asked in this turn: a fact that only restates it is the task, not a durable fact, so it waits for review. So does one for every project that the user never said lasts.
      const asked = job.text.split("\n").filter((line) => line.startsWith("user:")).map((line) => line.slice(5)).join(" ")
      const notes: Array<{ scope: string; text: string; directory: string }> = []
      for (const { quote, ...memory } of memories.slice(0, 20)) {
        if (!memory.text.trim() || memory.text.length > 2_000) continue
        // A user rule that names one known project belongs to that project, not to every chat.
        const home = memory.scope === "user" ? projectNamedIn(memory.text, [job.directory, ...new Set([...store.memories.list({ profile: areaOf(store.settings.get(), job.directory) }).flatMap((entry) => (entry.scope === "project" && entry.directory ? [entry.directory] : [])), ...(store.settings.get().trustedToolDirs ?? [])])]) : undefined
        const scope = home ? "project" : memory.scope
        const directory = home ?? job.directory
        if (directory !== job.directory && !dreamEligible(directory)) continue
        const known = store.memories.list({ directory, profile: areaOf(store.settings.get(), directory) })
        if (findDuplicate(known, memory.text)) continue
        const conflict = findContradiction(known, memory.text, scope)
        if (conflict === null) continue
        if (conflict) {
          const settings = memorySettings(store.settings.get(), directory)
          if (settings.memoryEnabled === false || [memory.category, conflict.category].some((category) => memoryPolicyFor(category, settings.memoryPolicies) === "never" || todayMemoryRule(directory, category) === "decline")) continue
          const text = redactSecrets(memory.text).text
          const key = normalizeMemoryText(text)
          if (known.some((row) => row.status === "pending" && row.kind === "update" && row.targetId === conflict.memoryId && normalizeMemoryText(row.text) === key)) continue
          if (addRevision({ kind: "update", targetId: conflict.memoryId, text, reason: CONFLICT_REASON, forceReview: true })) proposed++
          continue
        }
        const near = findNearDuplicate(known, memory.text, scope)
        if (near) { if (near.status !== "archived") store.memories.update(near.memoryId, {}); continue }
        // Bot notes have no review: only what the quote shows and the settings allow to be kept.
        const supported = quoteSupports({ text: memory.text, quote })
        const settings = memorySettings(store.settings.get(), directory)
        if (supported && settings.memoryEnabled !== false && memoryPolicyFor(memory.category, settings.memoryPolicies) !== "never" && todayMemoryRule(directory, memory.category) !== "decline") notes.push({ scope, text: memory.text, directory })
        const result = proposeMemory({ ...memory, scope, directory, origin: originOf(job.sessionId), forceReview: memorySettings(store.settings.get(), job.directory).memoryRequireApproval !== false || restatesRequest(asked, memory.text) || !supported || scope === "user" && !saysItLasts(asked) })
        if (result.outcome !== "dropped") proposed++
        if (result.outcome === "saved" && result.memoryId) {
          const written = store.memories.get(result.memoryId as MemoryId)
          if (written) notices.push(written)
        }
      }
      keepBotNotes(job, notes)
      maintainMemory(job.directory)
      return proposed
    },
    settled: (job) => {
      const notices = extractedNotices
      extractedNotices = []
      for (const memory of notices) {
        const itemId = ids("item")
        const notice = { action: "saved" as const, memoryId: memory.memoryId, scope: memory.scope, text: memory.text }
        sessionSink.append({ type: "item.started", sessionId: job.sessionId, turnId: job.turnId, itemId, kind: "artifact" })
        sessionSink.append({ type: "item.completed", sessionId: job.sessionId, itemId, status: "ok", text: memoryNoticeText(notice), meta: memoryNoticeMeta(notice) })
      }
    },
  }
  /**
   * Memory review loads at its first real use: a finished turn or a compaction where generation is on, a job left queued by an earlier
   * run, or the Extraction tab. A terminal whose tier never reviews memory never evaluates it. Events that arrive while it loads are
   * kept in order and handed to it once it exists.
   */
  type MemoryExtraction = ReturnType<typeof createMemoryExtraction>
  let extractionReady: MemoryExtraction | undefined
  let extractionLoad: Promise<MemoryExtraction> | undefined
  const extractionBacklog: SessionEvent[] = []
  const loadExtraction = () => (extractionLoad ??= import("./memory-extraction").then(({ createMemoryExtraction }) => {
    const created = createMemoryExtraction(extractionOptions)
    for (const event of extractionBacklog.splice(0)) created.observe(event)
    return (extractionReady = created)
  }))
  const generationOn = (directory: string | undefined) => { const settings = memorySettings(store.settings.get(), directory); return settings.memoryEnabled !== false && settings.memoryGenerate === true }
  const extraction = {
    observe(event: SessionEvent) {
      if (extractionReady) return extractionReady.observe(event)
      if (event.type !== "turn.completed" && !(event.type === "compaction.updated" && event.state === "writing")) return
      const directory = store.sessionDirectory(event.sessionId)
      if (!directory || !generationOn(directory)) return
      extractionBacklog.push(event)
      void loadExtraction()
    },
    /** A waiting job (also one a previous run left) needs the worker; with none and nothing loaded there is nothing to wake. */
    wake() {
      if (extractionReady) return extractionReady.wake()
      if (extractionLoad) return
      if (store.extraction.list().some((job) => job.state === "queued" || job.state === "running")) void loadExtraction().then((loaded) => loaded.wake())
    },
    async stop() { if (extractionLoad) await (await extractionLoad).stop() },
  }
  function maintainMemory(directory?: string) {
    const raw = store.settings.get()
    const settings = memorySettings(raw, directory)
    const report = memoryMaintenance(store.memories.list({ ...(directory ? { directory } : {}), profile: areaOf(settings, directory) }), settings.memoryMaintenance)
    if (report.policy === "auto-consolidate" && settings.memoryEnabled !== false) for (const duplicate of report.duplicates) {
      store.memories.update(duplicate.memoryId, { status: "archived", reason: "Duplicate of another memory" })
      store.memories.link({ from: duplicate.canonicalId, to: duplicate.memoryId, kind: "supersedes" })
      globalSink.append({ type: "memory.changed", memoryId: duplicate.memoryId, change: "updated" })
    }
    // A proposal nobody decided in `memoryPendingDays` leaves Pending: restorable from Archived, never silently saved.
    const now = clock.now()
    const groups = new Map<string | undefined, MemoryEntry[]>()
    for (const entry of store.memories.list({ status: "pending" })) {
      const group = groups.get(entry.directory)
      if (group) group.push(entry)
      else groups.set(entry.directory, [entry])
    }
    for (const [dir, entries] of groups) {
      const policy = dir === directory ? settings : memorySettings(raw, dir)
      if (policy.memoryEnabled === false || policy.memoryPendingDays === 0) continue
      for (const expired of expiredPending(entries, { now, days: policy.memoryPendingDays })) {
        if (expired.action === "delete") { const before = store.memories.get(expired.memoryId); store.memories.delete(expired.memoryId); announceMemory(expired.memoryId, "deleted", before) }
        else { store.memories.update(expired.memoryId, { status: "archived", reason: "Proposal not decided in time" }); announceMemory(expired.memoryId, "updated") }
      }
    }
    linkCloseMemories(directory)
    return report
  }
  /** Ties saved memories that have no link to the closest ones (`only`: just that one), so the graph fills itself as they are saved. */
  function linkCloseMemories(directory?: string, only?: MemoryEntry, profile = only?.profile ?? areaOf(store.settings.get(), directory)) {
    if (memorySettings(store.settings.get(), directory).memoryEnabled === false) return
    const entries = store.memories.list({ ...(directory ? { directory } : {}), status: "saved", profile }).filter((entry) => only?.scope !== "user" || entry.scope === "user")
    const linked = new Set(store.memories.links(entries.map((entry) => entry.memoryId)).flatMap((link) => [link.from as string, link.to as string]))
    for (const link of closestLinks(entries, linked, only?.memoryId)) linkMemories({ ...link, kind: "related" })
  }
  let catalogRest: Promise<ReturnType<typeof import("./catalog-rest").createCatalogRest>> | undefined
  const getCatalogRest = () => (catalogRest ??= import("./catalog-rest").then(({ createCatalogRest }) => createCatalogRest({
    providers: options.providers, auth: providerAuth, extensions, catalog, engine, mcp: options.mcp, lsp: options.lsp,
    commands: async (directory) => {
      const { mcpCommands, mcpCatalogCommands } = await import("./custom-commands")
      const commands = await loadCustomCommands({ directory, userDir: options.dir, layers: resourceLayersFor(directory), prompts: mcpCommands(options.mcp?.cachedPrompts?.(directory) ?? []), extra: await extensions.commandEntries(directory) })
      const prompts = (await options.mcp?.catalog?.(directory))?.prompts ?? []
      const seen = new Set(commands.map((command) => command.name))
      for (const prompt of prompts) {
        const command = mcpCatalogCommands([prompt])[0]!
        if (!seen.has(command.name)) { commands.push(command); seen.add(command.name) }
      }
      return commands.map(({ body, mcp: _mcp, ...summary }) => ({ ...summary, template: body }))
    },
    changed: (directory, server) => { if (!stopped) globalSink.append({ type: "mcp.changed", directory, server }) },
  })))
  extraction.wake()
  const metadata = createSessionMetadata({ store, complete: options.info?.engine === "native" ? completeBudgeted : undefined, settings: () => store.settings.get(), agent: (id, role) => agents.auxiliary(store.sessionDirectory(id)!, role), model: (id, role) => resolveModel({ role, session: store.sessionModel(id), roles: rolesFor(store.settings.get(), store.sessionDirectory(id)), catalog }), changed: (id) => publishActivity(id, actors.get(id)?.snapshot().foreground ?? "idle", true) })
  let wakeSettledPrune: (() => void) | undefined
  /** Accepted and applied plans as Markdown files (feature `plan_files`, docs/plan-review.md). */
  const planFiles = createPlanFiles({ dir: options.dir, enabled: () => featureOn(store.settings.get(), "plan_files", { safeMode: options.safeMode === true }), location: () => store.settings.get().plan_files_location ?? "data", directoryOf: (sessionId) => store.sessionDirectory(sessionId), now: () => clock.now() })
  /** What a chat the hub runs shows this machine's sessions that wrote to it: its turns reach these through sync, not through an actor (`syncPorts().publish`). */
  const mirrorObservers: Array<(event: SessionEvent) => void> = []
  const sessionObservers: Array<(event: SessionEvent) => void> = [planFiles.observe,asideSessions.observe, (event) => {
    if (tasks.observe(event) === false) return
    sessionBackground.observe(event)
  }, ownerWake.observe, (event) => observeChildApprovals(event), (event) => observeUnattended(event), extraction.observe, metadata.observe, (event) => { if (event.type === "turn.completed") maintainMemory(store.sessionDirectory(event.sessionId)) }]
  // An engine alias (`claude-opus`) resolves to a concrete id in the first answer's usage; remember it so the next launch names it at once.
  sessionObservers.push((event) => {
    if (event.type !== "usage.recorded") return
    const alias = modelResolutions.aliasOf(event.provider, event.model, catalog.list())
    // The window the engine states for the model it ran replaces the catalog's figure in the next models report.
    if (alias && event.contextWindow) modelResolutions.noteWindow(event.provider, event.model, event.contextWindow)
    // A session pinned to a full id of the family (`claude-haiku-4-5`) says nothing about what the alias means today, and neither does a
    // turn that called no model (`/compact` with a summary made ahead): its name may be an older model of the session.
    if (alias && usageTokens(event) > 0 && !resolveModel({ role: "main", session: store.sessionModel(event.sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(event.sessionId)), catalog }).model.startsWith(`${alias}-`)) modelResolutions.note(event.provider, alias, event.model)
  })
  const interactions = createInteractions((sessionId) => store.sessionDirectory(sessionId))
  sessionObservers.push(interactions.observe)
  // A child's context grows with each model call: the Agents strip of its parent asks again when one is recorded.
  sessionObservers.push((event) => {
    if (event.type !== "usage.recorded" || !tasks.port.isChild(event.sessionId)) return
    const parentId = store.sessionInfo(event.sessionId)?.parentId as SessionId | undefined
    if (parentId) globalSink.append({ type: "task.changed", sessionId: event.sessionId, parentId })
  })
  // Idle bridge children are sessions too. Reuse the lineage invalidation event for their turns.
  sessionObservers.push((event) => {
    if (!["turn.started", "turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted", "server.request", "server.request.resolved"].includes(event.type)) return
    if (!store.meta.get(`orchestration.lineage:${event.sessionId}`) || tasks.port.isChild(event.sessionId)) return
    const parentId = store.sessionInfo(event.sessionId)?.parentId as SessionId | undefined
    if (parentId) globalSink.append({ type: "task.changed", sessionId: event.sessionId, parentId })
  })

  /** `session.start` for extensions: fire and forget, isolated. */
  function announceSession(sessionId: SessionId, directory: string, parentId?: string) {
    void shellHooks.sessionStart({ sessionId, cwd: directory, source: parentId ? "child" : "startup", ...(parentId ? { parentId } : {}) }).catch(() => {})
    if (!extensionsEnabled) return
    void extensions.fire("session.start", directory, { sessionId, cwd: directory, ...(parentId ? { parentId } : {}) }).catch(() => {})
  }

  /** `turn.start` / `turn.end` for extensions, from the session event log; the queued text is remembered until its turn starts. */
  const queuedText = new Map<string, string>()
  const TURN_ENDS = { "turn.completed": "completed", "turn.cancelled": "cancelled", "turn.interrupted": "interrupted", "turn.failed": "failed" } as const
  sessionObservers.push((event) => {
    if (event.type === "turn.completed" || event.type === "turn.failed") {
      // The external `notify` command: a Notification hook whose matcher names `turn_completed` or `turn_failed`.
      const directory = store.sessionInfo(event.sessionId)?.directory
      if (directory) void shellHooks.notification({ sessionId: event.sessionId, cwd: directory, type: event.type === "turn.completed" ? "turn_completed" : "turn_failed", title: event.type === "turn.completed" ? "turn finished" : "turn failed", message: event.type === "turn.failed" ? event.error.message : "" }).catch(() => {})
    }
    if (event.type === "turn.completed") {
      const directory = store.sessionInfo(event.sessionId)?.directory
      if (directory) {
        void shellHooks.stop({ sessionId: event.sessionId, cwd: directory }).catch(() => {})
        void shellHooks.subagentStop({ sessionId: event.sessionId, cwd: directory }).catch(() => {})
      }
    }
    if (event.type === "server.request") {
      // `Notification` hooks: the agent is waiting for the user (an approval or a question).
      const directory = store.sessionInfo(event.sessionId)?.directory
      if (directory) void shellHooks.notification({ sessionId: event.sessionId, cwd: directory, type: event.kind === "approval" ? "permission_prompt" : "question", title: event.title, message: event.detail }).catch(() => {})
    }
    if (!extensionsEnabled) return
    if (event.type === "queue.edited") {
      if (queuedText.has(event.queueId)) queuedText.set(event.queueId, event.text)
      return
    }
    if (event.type === "queue.added") {
      queuedText.set(event.queueId, event.text)
      if (queuedText.size > 500) queuedText.delete(queuedText.keys().next().value!)
      return
    }
    if (event.type !== "turn.started" && !(event.type in TURN_ENDS)) return
    const cwd = store.sessionInfo(event.sessionId)?.directory
    if (!cwd) return
    if (event.type === "turn.started") {
      const text = queuedText.get(event.queueId) ?? ""
      queuedText.delete(event.queueId)
      void extensions.fire("turn.start", cwd, { sessionId: event.sessionId, cwd, turnId: event.turnId, text }).catch(() => {})
    } else if (event.type in TURN_ENDS) void extensions.fire("turn.end", cwd, { sessionId: event.sessionId, cwd, turnId: (event as { turnId: string }).turnId, outcome: TURN_ENDS[event.type as keyof typeof TURN_ENDS] }).catch(() => {})
  })
  /** Footer "today": seeded from the store once, then counted per usage.recorded (see usage-today.ts). */
  const usageWeather = createUsageWeather(options.usageWeather, () => clock.now())
  const usageToday = createUsageToday({
    clock,
    seed: (() => {
      const day = localDay(clock.now())
      // The turns' daily sums and the calls outside turns (not those whose turns the sums already hold), as `mendcode usage` counts today.
      return [...store.usageDaily({ from: day, to: day }), ...store.usageAuxiliary.days({ from: day, to: day }, ATTRIBUTION_ROLES)].reduce(
        (sum, entry) => ({ tokens: sum.tokens + usageTokens(entry), calls: sum.calls + entry.calls, costMicros: sum.costMicros + entry.costMicros }),
        { tokens: 0, calls: 0, costMicros: 0 },
      )
    })(),
    emit: (event) => {
      for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
  })

  /** What a running turn is doing right now, for the agent view: when it started, tools in flight, requests waiting. */
  const live = new Map<SessionId, { since: number; tools: Map<string, string>; pending: Map<string, string>; kinds: Map<string, "approval" | "question" | "plan">; compactions: Set<string>; /** Shell and edit calls of an engine that runs its own tools (Codex, pi, ACP), told to overlap notes. */ foreign?: Map<string, Promise<import("./repo-overlap").OverlapHandle | undefined>> }>()
  /**
   * The sub-agents working for each session right now, for the left list: its child sessions with a turn running (`child:<id>`) and
   * the engine's own sub-agent calls (`item:<id>`, a Claude Code `Agent` call), which outlive the turn while they run in the background.
   */
  const liveAgents = new Map<SessionId, Set<string>>()
  function noteAgent(sessionId: SessionId, key: string, running: boolean) {
    const set = liveAgents.get(sessionId)
    if (running) {
      if (set?.has(key) || (set?.size ?? 0) >= MAX_LIVE_AGENTS) return false
      liveAgents.set(sessionId, (set ?? new Set()).add(key))
      return true
    }
    if (!set?.delete(key)) return false
    if (!set.size) liveAgents.delete(sessionId)
    return true
  }
  /**
   * What a chat the hub runs waits for, read from its copied events: it has no live entry here, so without this its row could not
   * tell a question from an approval. Asked only while the chat waits.
   */
  function mirrorPending(sessionId: SessionId): { pending?: string; pendingKind?: "approval" | "question" | "plan" } {
    const request = store.pendingRequestsOf(sessionId)[0]
    return request ? { pending: request.title.slice(0, 200), pendingKind: request.planReview ? "plan" : request.kind } : {}
  }
  function liveInfo(sessionId: SessionId): { since?: number; tool?: string; pending?: string; pendingKind?: "approval" | "question" | "plan"; paused?: boolean; agents?: number; compacting?: boolean; sharing?: boolean } {
    const paused = actors.get(sessionId)?.snapshot().paused ? { paused: true } : {}
    const agents = liveAgents.get(sessionId)?.size ? { agents: liveAgents.get(sessionId)!.size } : {}
    const entry = live.get(sessionId)
    if (!entry) return { ...paused, ...agents }
    const tool = [...entry.tools.values()].at(-1)
    const pending = [...entry.pending.values()].at(-1)
    const pendingKind = [...entry.kinds.values()].at(-1)
    // A call of this session runs at the same time as another one in its checkout (overlap notes).
    const sharing = overlapTracker?.sharing(sessionId) ? { sharing: true } : {}
    return { since: entry.since, ...(tool ? { tool } : {}), ...(pending ? { pending, ...(pendingKind ? { pendingKind } : {}) } : {}), ...paused, ...agents, ...(entry.compactions.size ? { compacting: true } : {}), ...sharing }
  }
  /** A sub-agent's turn starting or ending moves its parent's count; a Claude Code agent call is counted until its end is reported. */
  function trackAgents(event: SessionEvent) {
    const id = event.sessionId
    const ended = event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted" || event.type === "turn.failed"
    if (event.type === "turn.started" || ended) {
      const parentId = store.sessionInfo(id)?.parentId as SessionId | undefined
      if (parentId && noteAgent(parentId, `child:${id}`, event.type === "turn.started")) publishActivity(parentId, actors.get(parentId)?.snapshot().foreground ?? "idle")
      return false
    }
    if (event.type === "item.started" && event.kind === "tool_call" && event.meta?.subagent === true) return noteAgent(id, `item:${event.itemId}`, true) && markAgent(id, event.itemId, event.turnId)
    if (event.type !== "item.completed") return false
    // A background agent's call completes as soon as it is launched; its end comes later as an `agentEnd` under that call.
    if (event.meta?.agentEnd === true && typeof event.meta.agentParent === "string") return noteAgent(id, `item:${event.meta.agentParent}`, false) && markAgent(id, event.meta.agentParent)
    if (event.meta?.background === true && event.status === "ok") {
      if (liveAgents.get(id)?.has(`item:${event.itemId}`)) backgroundCalls.add(event.itemId)
      return false
    }
    return noteAgent(id, `item:${event.itemId}`, false) && markAgent(id, event.itemId)
  }
  /**
   * An engine's sub-agent counted as running is kept in `meta` too (`engine-agent:<session>:<call>` → its turn): a daemon that ended
   * before hearing it end (killed, crashed) leaves the mark, and the next start ends that agent (`endOrphanedAgents`).
   */
  function markAgent(sessionId: SessionId, itemId: string, turnId?: string) {
    const key = `${ENGINE_AGENT_MARK}${sessionId}:${itemId}`
    if (turnId) store.meta.set(key, turnId)
    else {
      store.meta.delete(key)
      backgroundCalls.delete(itemId)
    }
    return true
  }
  /** Calls counted in `liveAgents` that went to the background: the only ones `endLostAgents` may end. */
  const backgroundCalls = new Set<string>()
  const lostAgentChecks = new Set<SessionId>()
  /** The engine runs nothing in the background any more: a background sub-agent still counted after a while ended unheard, and is ended here. */
  function endLostAgents(sessionId: SessionId) {
    const lost = () => [...liveAgents.get(sessionId) ?? []].filter((key) => key.startsWith("item:") && backgroundCalls.has(key.slice(5))).map((key) => key.slice(5) as import("@mendcode/protocol").ItemId)
    if (lostAgentChecks.has(sessionId) || !lost().length) return
    lostAgentChecks.add(sessionId)
    const timer = clock.setTimer(LOST_AGENT_MS, () => {
      lostAgentChecks.delete(sessionId)
      if (stopped || engineTasks.has(sessionId)) return
      for (const agentParent of lost()) {
        const turnId = store.meta.get(`${ENGINE_AGENT_MARK}${sessionId}:${agentParent}`) as import("@mendcode/protocol").TurnId | undefined
        const actor = turnId && actorFor(sessionId)
        if (!actor) continue
        const itemId = ids("item")
        actor.agentEvent(turnId, { type: "item.started", itemId, kind: "agent_message", meta: { agentParent } })
        actor.agentEvent(turnId, { type: "item.completed", itemId, status: "interrupted", text: "", meta: { agentParent, agentEnd: true, stoppedBy: "engine", endReason: "end not reported" } })
        logLine("warn", `[DAEMON]: session ${sessionId} counted a sub-agent its engine no longer runs; marked interrupted`)
      }
    })
    timer.unref?.()
  }
  /** The sub-agents a previous daemon left marked running: nothing runs them now, so each ends `interrupted`, "engine exited". */
  function endOrphanedAgents() {
    for (const { key, value } of store.meta.list(ENGINE_AGENT_MARK, MAX_ORPHANED_AGENTS)) {
      store.meta.delete(key)
      const [sessionId, itemId] = key.slice(ENGINE_AGENT_MARK.length).split(":") as [SessionId | undefined, string | undefined]
      if (!sessionId || !itemId || !value || !store.hasSession(sessionId) || store.writeRefusal(sessionId, "item.completed")) continue
      const endId = ids("item")
      sessionSink.append({ type: "item.started", sessionId, turnId: value as import("@mendcode/protocol").TurnId, itemId: endId, kind: "agent_message", meta: { agentParent: itemId } })
      sessionSink.append({ type: "item.completed", sessionId, itemId: endId, status: "interrupted", text: "", meta: { agentParent: itemId, agentEnd: true, stoppedBy: "engine", endReason: "engine exited" } })
      logLine("warn", `[DAEMON]: session ${sessionId} had a sub-agent running when its engine ended unseen; marked interrupted`)
    }
  }
  function trackLive(event: SessionEvent) {
    const id = event.sessionId
    const agentsMoved = trackAgents(event)
    if (event.type === "turn.started") return void live.set(id, { since: event.at, tools: new Map(), pending: new Map(), kinds: new Map(), compactions: new Set(), ...(overlapOn() && ownToolsEngine(id) ? { foreign: new Map() } : {}) })
    if (event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted" || event.type === "turn.failed") {
      for (const handle of live.get(id)?.foreign?.values() ?? []) void handle.then((open) => open?.end("", false))
      return void live.delete(id)
    }
    // The queue length lands right after the event; publish once the actor has settled.
    if (event.type === "queue.added" || event.type === "queue.changed") return void queueMicrotask(() => publishActivity(id, actors.get(id)?.snapshot().foreground ?? "idle"))
    const entry = live.get(id)
    if (!entry) {
      if (agentsMoved) publishActivity(id, actors.get(id)?.snapshot().foreground ?? "idle")
      return
    }
    let changed = agentsMoved
    // An engine that runs its own tools: its shells and edits are known to overlap notes, so other sessions' results name them.
    if (entry.foreign && event.type === "item.started" && event.kind === "tool_call") {
      const call = foreignCall(String(event.meta?.tool ?? ""))
      const cwd = store.sessionDirectory(id)
      if (call && cwd && entry.foreign.size < MAX_LIVE_AGENTS) entry.foreign.set(event.itemId, overlap.begin({ sessionId: id, cwd, ...call }).catch(() => undefined))
    } else if (entry.foreign && event.type === "item.completed") {
      const handle = entry.foreign.get(event.itemId)
      entry.foreign.delete(event.itemId)
      void handle?.then((open) => open?.end(event.text ?? "", event.status === "ok"))
    }
    if (event.type === "item.started" && event.kind === "tool_call") (entry.tools.set(event.itemId, String(event.meta?.tool ?? "tool").slice(0, 200)), (changed = true))
    else if (event.type === "item.started" && event.kind === "compaction") (entry.compactions.add(event.itemId), (changed = true))
    else if (event.type === "item.completed") changed = entry.tools.delete(event.itemId) || entry.compactions.delete(event.itemId) || changed
    else if (event.type === "server.request") (entry.pending.set(event.requestId, event.title.slice(0, 200)), entry.kinds.set(event.requestId, event.planReview ? "plan" : event.kind), (changed = true))
    else if (event.type === "server.request.resolved") (entry.kinds.delete(event.requestId), (changed = entry.pending.delete(event.requestId)))
    if (changed) publishActivity(id, actors.get(id)?.snapshot().foreground ?? "idle")
  }

  /** What follows an event the store appended: live tracking, usage, observers and the clients watching the session. */
  function broadcast(event: SessionEvent) {
    if (event.type === "turn.started") {
      watchHostLoad()
      try { snapshots.begin(event.sessionId, event.turnId, store.sessionDirectory(event.sessionId) ?? "") }
      catch (error) { logLine("warn", `[DAEMON]: could not capture ${event.turnId}: ${error instanceof Error ? error.message : String(error)}`) }
    }
    if (extensionsEnabled) {
      const directory = store.sessionDirectory(event.sessionId)
      if (directory) void extensions.fireEvent(directory, event).catch(() => {})
    }
    trackLive(event)
    if (event.type === "usage.recorded") { budgets.record(event); usageToday.record(event) }
    // A finished turn's file snapshots get their "after" state now (for undo's conflict check and redo).
    if (event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted" || event.type === "turn.failed") {
      try {
        snapshots.seal(event.sessionId, event.turnId)
      } catch (error) {
        logLine("warn", `[DAEMON]: could not seal the file snapshot of ${event.turnId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const observe of sessionObservers) observe(event)
    event = withAgentTitle(store, event)
    publishServerEvent(event)
    for (const connection of connections) {
      const cursor = connection.subscriptions.get(event.sessionId)
      if (cursor === undefined || event.seq <= cursor) continue
      connection.subscriptions.set(event.sessionId, event.seq)
      send(connection, { v: PROTOCOL_VERSION, kind: "event", body: event })
    }
  }

  const sessionSink = {
    append(draft: SessionEventDraft) {
      // Secrets never reach the session log or its clients (K1); the engine keeps its own history for the model.
      const priced = draft.type === "usage.recorded" && draft.costMicros === undefined ? budgets.price(draft) : undefined
      const event = store.sessionSink.append(redactEventText(priced === undefined ? draft : { ...draft, costMicros: priced }))
      if (event.type === "turn.started") tracedTurns.set(event.sessionId, { turnId: event.turnId, span: trace.start("session.turn", { sessionId: event.sessionId, turnId: event.turnId }) })
      const active = tracedTurns.get(event.sessionId)
      trace.start("daemon.event", { sessionId: event.sessionId, seq: event.seq, ...(active ? { turnId: active.turnId } : {}) }, event.type).end()
      if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.cancelled") {
        active?.span.end(event.type === "turn.failed" ? "error" : event.type === "turn.cancelled" ? "cancelled" : "ok")
        tracedTurns.delete(event.sessionId)
      }
      broadcastInOrder(event)
      return event
    },
  }
  /**
   * An observer may append while the event it observes is being broadcast (a failed turn opens a usage-limit pause). The
   * nested event waits until the outer one reached the clients: delivered first, its higher seq would make every client
   * skip the outer event (`turn.failed` never arrived, and a headless run waited for it forever).
   */
  let broadcasting = false
  const nestedEvents: SessionEvent[] = []
  function broadcastInOrder(event: SessionEvent) {
    if (broadcasting) return void nestedEvents.push(event)
    broadcasting = true
    try {
      broadcast(event)
    } finally {
      try {
        for (let next = nestedEvents.shift(); next; next = nestedEvents.shift()) broadcast(next)
      } finally {
        nestedEvents.length = 0
        broadcasting = false
      }
    }
  }

  /** Undo, redo, fork points, timeline and export. Busy means a turn is running or still finishing: its history must not be rewritten under it. */
  const projectsDir = options.foreignThreads ? path.join(options.foreignThreads.homes.claude, "projects") : ""
  const restore = async (externalId: string) => {
    const { claudeRestore } = await import("./session-import-source")
    await claudeRestore(store, options.dir, projectsDir)(externalId)
  }
  const transfers = createSessionTransfer({ store, ids, restore, ...(options.foreignThreads ? { homes: options.foreignThreads.homes } : {}) })
  const history = createSessionHistory({
    store,
    snapshots,
    publish: broadcast,
    isBusy: (sessionId) => {
      const actor = actors.get(sessionId)?.snapshot()
      return live.has(sessionId) || (actor !== undefined && (actor.turnId !== undefined || BUSY.has(actor.foreground)))
    },
    now: () => clock.now(),
  })
  /** Portable handoff between engines and merge-back of forks (docs/sessions.md): context for an engine that did not run the conversation. */
  const portable = createPortableContext({ store, history, cap: () => store.settings.get().handoffTokenCap, primary: "native" })
  const messageMutations = createMessageMutations({
    store, capture: captured, publish: broadcast,
    busy: (id) => live.has(id) || Boolean(actors.get(id)?.snapshot().turnId) || BUSY.has(actors.get(id)?.snapshot().foreground ?? "idle"),
  })
  const consoleService = createConsole({ dir: options.dir, settings: () => store.settings.get(), now: () => clock.now(), ...options.console })
  const sessionSharing = createSessionSharing({ dir: options.dir, store, console: consoleService, history, settings: () => store.settings.get(), now: () => clock.now(), ...(options.console?.debounceMs === undefined ? {} : { debounceMs: options.console.debounceMs }) })
  sessionObservers.push(sessionSharing.observe, (event) => observeQuickReplies(event))
  const staticShare = createStaticShare({ dir: options.dir, store, history, gh: options.githubProcess ?? githubProcess, now: () => clock.now() })
  function publishAside(sessionId: SessionId, thread: import("@mendcode/protocol").AsideThread) {
    const event: GlobalEvent = { type: "aside.changed", gseq: 0, at: clock.now(), sessionId, thread }
    for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
  }
  /** Short answers to messages typed while a turn runs (feature `quick_replies`, docs/sessions.md): the module loads with the first such message. */
  /** Messages being stored now that hold a custom command's text, run by a person in their own app over HTTP. */
  /** By chat and message: two apps may name a message alike in two chats. */
  const authored = new Map<string, "message" | "command">()
  const authoredKey = (sessionId: SessionId, messageId: string) => `${sessionId}\0${messageId}`
  /** The request of a message being stored now that came with more around it (`HttpPeer.request`). */
  const requestOf = new Map<string, string>()
  const asked = createAskedRequests({ chat: (id) => actors.get(id)?.snapshot() })
  let quickReplies: Promise<ReturnType<typeof import("./quick-reply").createQuickReplies>> | undefined
  const quickRepliesOn = () => rawEngine.sideAnswer !== undefined && featureOn(store.settings.get(), "quick_replies", { safeMode: options.safeMode === true })
  /** Whether the provider still has the conversation in its cache since the model last wrote (`at`): one long step can outlast it. */
  function cacheSince(sessionId: SessionId, at: number | undefined): SideQuestion["cache"] {
    const last = store.recentUsage(sessionId, 1)[0]
    if (at === undefined || !last) return "unknown"
    const provider = options.providers?.list(true).find((entry) => entry.id === last.provider)
    const lifetime = cacheLifetime({ provider: last.provider, type: provider?.type, baseUrl: provider?.baseUrl, model: last.model, ttl: last.cacheTtl, overrides: store.settings.get().cacheLifetimeMinutes })
    return clock.now() - at >= (lifetime?.ms ?? UNKNOWN_CACHE_LIFETIME_MS) ? "cold" : lifetime ? "warm" : "unknown"
  }
  function observeQuickReplies(event: SessionEvent) {
    asked.observe(event)
    // The entry has left the queue, so there is nothing for a restart to keep.
    const taken = event.type === "turn.started" && event.queueId ? startedQueueIds(event)
      : event.type === "item.started" && event.kind === "user_message" && typeof event.meta?.queueId === "string" ? [event.meta.queueId] : undefined
    if (taken) {
      const pending = store.meta.get(pendingKey + event.sessionId)
      if (pending && taken.some((id) => pending.endsWith(`:${id}`))) store.meta.delete(pendingKey + event.sessionId)
    }
    if (event.type === "queue.added" && event.messageId) {
      const key = authoredKey(event.sessionId, event.messageId)
      const submission = submittingTasks.get(event.sessionId)
      if (submission?.messageId === event.messageId) {
        waitingTasks.set(event.sessionId, { generation: submission.generation, queueId: event.queueId, submitting: true })
        store.meta.set(pendingKey + event.sessionId, `${submission.generation}:${event.queueId}`)
      }
      const request = requestOf.get(key)
      if (request) asked.add(event.sessionId, event.messageId, { queueId: event.queueId, request })
    }
    // An undone message takes with it what was said about it.
    if (event.type === "turn.reverted") return sideNotes.forget(event.sessionId)
    if (event.type === "queue.edited") return sideNotes.withdraw(event.sessionId, event.queueId)
    if (event.type !== "queue.added" || event.origin !== "tui" || event.program || event.notice || event.shell || event.compact) return
    // A custom command is no question to answer: its text was written by whoever made it.
    const author = event.messageId ? authored.get(authoredKey(event.sessionId, event.messageId)) : undefined
    if (author === "command") return
    // Recorded without a model call: a quick answer would be one.
    if (event.turnOptions?.noReply) return
    // What an app says a person typed is no command, also when it starts with a path.
    if (author !== "message" && event.displayText !== undefined && /^\/[\w:.-]+(?:\s|$)/.test(event.displayText)) return
    const turnId = actors.get(event.sessionId)?.snapshot().turnId
    if (!turnId || !quickRepliesOn()) return
    // Meant for another model or agent than the ones at work: it waits for its own turn, and these never read it.
    if (event.selection && !runsAs(event.sessionId, turnId, event.selection)) return
    quickReplies ??= import("./quick-reply").then(({ createQuickReplies }) => createQuickReplies({
      now: () => clock.now(),
      enabled: quickRepliesOn,
      events: { tail: (id, limit) => store.readBefore(id, undefined, limit), after: (id, seq, limit) => store.readAfter(id, seq, limit) },
      title: (id) => store.sessionInfo(id)?.title,
      afterStep: (id) => queueModeOf(id) === "after-tools",
      queued: (id, queueId) => actors.get(id)?.snapshot().queue.includes(queueId) ?? false,
      told: sideNotes.pending,
      asked: asked.of,
      ask: async ({ lastModelAt, ...request }) => {
        // The native engine checks the budget at its own call; another program's side question is checked here, as its turns are.
        const model = turnRuns.get(request.sessionId)?.model ?? modelOfTurn(request.sessionId, undefined)
        if (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:")) await budgets.guard({ model: model.model, signal: request.signal })
        const answer = await rawEngine.sideAnswer?.({ ...request, cache: cacheSince(request.sessionId, lastModelAt) })
        if (answer?.usage) {
          budgets.record(answer.usage)
          auxiliaryUsage.record({ role: "quickReply", sessionId: request.sessionId }, answer.usage, answer.usage.model)
        }
        return answer?.text
      },
      publish: (reply, note) => {
        if (note) sideNotes.add(reply.sessionId, { ...note, answer: reply.text })
        const body: GlobalEvent = { type: "quick.reply", gseq: 0, at: clock.now(), ...reply }
        publishServerEvent(body)
        for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body })
      },
    }))
    void quickReplies.then((replies) => replies.added(event), () => { quickReplies = undefined })
  }
  const limitCheckpoint = createLimitCheckpoint(store, () => clock.now(), (sessionId) => {
    // Do not deliver a higher sequence from inside the current event's broadcast.
    queueMicrotask(() => { if (store.sessionInfo(sessionId)) sessionSink.append({ type: "limit.checkpoint", sessionId }) })
  }, (sessionId) => {
    if (store.meta.get(`session.local-tools.restricted:${sessionId}`) === "true") return false
    const model = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
    return !model.model.includes(":") && !catalog.list().find((entry) => entry.id === model.model)?.provider
  }, () => tuiControl.run({ operation: "profile" }).profile.limitCheckpoint !== false)
  sessionObservers.push(limitCheckpoint.observe)
  /** Quota readings with the provider's previous one, for what is created after the sink (the usage-limit pauses). */
  const quotaObservers: Array<(previous: Extract<GlobalEvent, { type: "quota.snapshot" }> | undefined, next: Extract<GlobalEvent, { type: "quota.snapshot" }>) => void> = []
  const globalSink = {
    append(draft: GlobalEventDraft) {
      const latest = draft.type === "quota.snapshot" ? store.latestQuota() : []
      // A turn's quota headers say nothing of reset credits: the ones the provider's usage page listed last stay with the reading.
      const event: GlobalEvent = store.globalSink.append(keepResetCredits(draft, latest))
      limitCheckpoint.quota(event)
      publishServerEvent(event)
      for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
      // Turning Blueprints off ends every open draft now, also of a chat that never runs a turn before they are on again.
      if (event.type === "settings.changed" && !featureOn(store.settings.get(), "blueprints")) {
        for (let rows = store.meta.list(blueprintKey("")); rows.length; rows = store.meta.list(blueprintKey(""))) for (const { key } of rows) store.meta.delete(key)
      }
      if (event.type === "quota.snapshot" && quotaObservers.length) {
        const previous = latest.find((snapshot) => snapshot.provider === event.provider)
        // After the reading went out, and outside this append: a pause that resumes writes session events of its own.
        queueMicrotask(() => { for (const observe of quotaObservers) observe(previous, event) })
      }
      return event
    },
  }
  const reviews = createReviews({
    dir: options.dir,
    directory: (sessionId) => store.sessionDirectory(sessionId),
    now: () => clock.now(),
    changed: (sessionId, review, reload) => {
      const event: GlobalEvent = { type: "review.changed", gseq: 0, at: clock.now(), sessionId, review, ...(reload ? { reload: true } : {}) }
      for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
  })
  // Project folders are watched only for directories trusted for project resources (the same list as custom tools and extensions).
  const uiReload = createUiReload({ dir: options.dir, emit: (event) => globalSink.append(event), projects: () => (store.settings.get().trustedToolDirs ?? []).filter((trusted) => path.isAbsolute(trusted)), load: async (directory) => {
    extensions.invalidateAll()
    const listed = await extensions.list(directory)
    // Servers an extension registers (`api.registerMcpServer`) follow its reload: added, changed or gone from the next turn.
    await options.mcp?.invalidate?.()
    return listed.flatMap((entry) => entry.errors.map((error) => `${entry.name}: ${error}`))
  } })
  const tuiRequests = createTuiRequests()
  /** Live session panel: pushed to every terminal, throttled per session, never persisted. */
  const activity = createActivityThrottle({
    clock,
    emit: (event) => {
      for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
  })
  /** The running turn's output tokens as the engine reports them before any usage record holds them: pushed to every terminal, throttled per session, never stored. */
  const liveTokens = createLiveTokens({
    clock,
    emit: (event) => {
      for (const connection of connections) if (connection.clientId) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
  })
  /** A running child with how full its context is, from the last model call its own session recorded (the Agents strip shows it). */
  function withContext<T extends { taskId: SessionId; state: string }>(task: T): T & { context?: { tokens: number; limit?: number }; calls?: number } {
    if (task.state !== "running" && task.state !== "needs_input") return task
    const calls = tasks.liveCalls(task.taskId)
    const counted = calls ? { ...task, calls } : task
    const last = store.recentUsage(task.taskId, 1).at(-1)
    if (last?.context === undefined) return counted
    const limit = last.contextWindow ?? last.compactAt
    return { ...counted, context: { tokens: last.context, ...(limit ? { limit } : {}) } }
  }
  /** Chats a terminal's "new chat" handed out that nothing was typed in yet: other terminals do not hear of them until they have something. */
  const quietEmpties = new Set<SessionId>()
  /** Sub-agent sessions that asked the user something: their activity is published until they end. */
  const askingChildren = new Set<SessionId>()
  /** Sub-agents whose activity was pushed because they share their checkout with another running call (overlap notes). */
  const sharingChildren = new Set<SessionId>()
  /** Sub-agents announced as working: a list that draws them under their parent hears when one starts and when it ends, not each step between. */
  const workingChildren = new Set<SessionId>()
  /** Where chats stand when one was tucked away with another or left for later (session-places.ts); loaded by the first one that is. */
  let places: import("./session-places").SessionPlaces | undefined
  /** `draft` is given only when the session's unsent draft changed (null: it was cleared); other pushes leave a terminal's idea of it alone. */
  /** Whoever wants to hear that a session's listing changed (session sync: a renamed copy, a chat's busy state). */
  const activityListeners: Array<(sessionId: SessionId) => void> = []
  function publishActivity(sessionId: SessionId, state: ForegroundState, force = false, draft?: import("@mendcode/protocol").SessionDraft | null) {
    for (const listen of activityListeners) listen(sessionId)
    const info = store.sessionInfo(sessionId)
    if (!info) return
    // A sub-agent is heard of once it waits on the user (its parent's Agents strip says "needs you"), until it ends.
    if (info.parentId) {
      // Also heard of while it shares its checkout with another running call, and once more when that ends (the strip's marker goes).
      const sharing = overlapTracker?.sharing(sessionId) === true
      const shared = sharing ? !sharingChildren.has(sessionId) && Boolean(sharingChildren.add(sessionId)) : sharingChildren.delete(sessionId)
      const working = BUSY.has(state)
      const turned = working ? !workingChildren.has(sessionId) && Boolean(workingChildren.add(sessionId)) : workingChildren.delete(sessionId)
      if (state === "waiting_approval") askingChildren.add(sessionId)
      else if (!askingChildren.has(sessionId) && !shared && !turned) return
      if (state === "idle" || state === "error") askingChildren.delete(sessionId)
    }
    if (quietEmpties.has(sessionId)) {
      if (store.emptySessions.has(sessionId)) return
      quietEmpties.delete(sessionId)
    }
    const queued = actors.get(sessionId)?.snapshot().queue.length
    // A chat the hub runs has no actor here: whoever asks, its state is what its copied events say.
    if (syncHubOf?.(sessionId)) state = mirrorForeground(sessionId)
    const launchedBy = info.parentId ? info.parentId as SessionId : store.sessionLauncher(sessionId)
    const { later = null, backAt = null } = places?.fields(sessionId) ?? {}
    activity.push({ sessionId, goal: goalPlace(store, sessionId) ?? null, ...(info.parentId ? { parentId: info.parentId as SessionId } : {}), ...(launchedBy ? { launchedBy } : {}), directory: info.directory, title: info.title, state,updatedAt: info.updatedAt, archivedAt: info.archivedAt, later, backAt, lifecycle: lifecycleOf(store, sessionId), ...(queued ? { queued } : {}), ...(draft !== undefined ? { draft } : {}), ...(syncHubOf?.(sessionId) ?? {}), ...liveInfo(sessionId), ...(state === "waiting_approval" && syncHubOf?.(sessionId) ? mirrorPending(sessionId) : {}) }, { force })
  }
  const scheduler = createJobScheduler({ clock, scope: root.child("jobs"), sink: globalSink, ids })

  /**
   * Dream for one project as a P5 background job: it yields to foreground work and never touches a
   * session actor (FC-01). One run per project at a time.
   */
  /** A run the user did not ask for needs something new: a session of the project touched, or a memory saved or proposed, since the project's last finished run. */
  function dreamHasNewMaterial(directory: string) {
    const last = store.dreamRuns.lastFinished(directory)
    if (!last) return true
    return hasNewMaterial({
      lastStartedAt: last.startedAt,
      lastEndedAt: last.endedAt,
      sessionsUpdatedAt: store.listSessions({ directory, limit: 12, hideEmpty: true }).map((session) => session.updatedAt),
      memoriesUpdatedAt: store.memories.list({ directory, profile: areaOf(store.settings.get(), directory) }).filter((memory) => memory.status !== "archived" && !memory.details?.action).map((memory) => memory.updatedAt),
    })
  }
  type JournalRun = import("@mendcode/protocol").DreamRun
  type DreamProgress = NonNullable<JournalRun["progress"]>
  const dreamProgress = new Map<number, DreamProgress>()
  const liveDream = (run: JournalRun) => {
    const progress = run.status === "running" && dreamProgress.get(run.runId)
    return progress ? { ...run, progress } : run
  }
  function startDream(directory: string, trigger: DreamTrigger = "manual", policy?: "disabled" | "preview" | "auto-consolidate", deterministic = false): { runId: number; completion: Promise<import("@mendcode/protocol").DreamRun> } | { error: string; code: ErrorCode } {
    const dream = options.dream
    if (!dream) return { error: "[DAEMON]: Dream needs the native engine", code: "invalid_command" }
    // By itself it never reads the chats of someone who turned memory off.
    if (trigger !== "manual" && memorySettings(store.settings.get(), directory).memoryEnabled === false) return { error: "[DAEMON]: memory is off for this project", code: "invalid_command" }
    if (store.dreamRuns.list(directory).some((run) => run.status === "running")) return { error: "[DAEMON]: a Dream run is already in progress for this project", code: "busy" }
    const run = store.dreamRuns.start(directory, trigger)
    let finish!: (run: import("@mendcode/protocol").DreamRun) => void
    const completion = new Promise<import("@mendcode/protocol").DreamRun>((resolve) => { finish = resolve })
    const announce = (phase: DreamProgress["phase"], attempt?: number, wait?: number) => {
      const since = clock.now()
      dreamProgress.set(run.runId, { phase, since, ...(attempt ? { attempt } : {}), ...(wait !== undefined ? { retryAt: since + wait } : {}) })
      globalSink.append({ type: "dream.changed", run: liveDream(run) })
    }
    const onAttempt = (attempt: number, wait?: number) => announce(wait === undefined ? "model" : "retry", attempt, wait)
    announce("queued")
    scheduler.schedule({
      jobType: "dream",
      priority: "P5",
      run: async (job) => {
        const settings = memorySettings(store.settings.get(), directory)
        const evolutionRevision = store.evolution.policyRevision()
        const memoryOn = settings.memoryEnabled !== false
        const consolidationPolicy = memoryOn ? policy ?? settings.dreamConsolidationPolicy ?? "disabled" : "disabled"
        const mergesApply = memoryOn && (consolidationPolicy === "auto-consolidate" || consolidationPolicy === "disabled" && settings.memoryRequireApproval === false)
        /** Memories whose merged text was not applied: the ones folded into them must not go before it is. */
        const heldKeepers = new Set<string>()
        /** Whether `keeper`, saying `text`, can stand for `gone`. */
        const folds = (gone: MemoryEntry | undefined, keeper: MemoryEntry, text: string) => gone?.status === "saved" && !gone.pinned && gone.source !== "user" && keeper.status === "saved" && keeper.scope === gone.scope && keeper.directory === gone.directory && keeper.profile === gone.profile && coveredBy(gone.text, text)
        announce("reading")
        let closing: Parameters<typeof store.dreamRuns.finish>[1]
        try {
          const { runDream, profileDue, profileMemories } = await import("@mendcode/dream")
          // The area's user profile is rewritten in this run's one call only when its user memories changed since it was written.
          const area = areaOf(store.settings.get(), directory)
          const profileAt = clock.now()
          const userMemories = store.memories.list({ directory, profile: area }).filter((memory) => memory.scope === "user")
          const currentProfile = store.memoryProfiles.read(area)
          const profile = profileDue(currentProfile, userMemories) ? { task: { ...(currentProfile ? { current: currentProfile } : {}), memories: profileMemories(userMemories) }, at: profileAt, save: (next: import("@mendcode/protocol").MemoryProfile) => store.memoryProfiles.write(area, next) } : undefined
          const result = await runDream({
            directory,
            ...(trigger !== "manual" && !dreamHasNewMaterial(directory) && !profile ? { skip: "Nothing new since the last run" } : {}),
            ...(profile ? { profile } : {}),
            // Newest events of each session, and its last event number: an unchanged session reuses its cached digest without reading them.
            // A run the user did not ask for reads only the sessions that changed since the project's last completed run: the model read the others then.
            sessions: (dir) => {
              const since = trigger === "manual" ? undefined : store.dreamRuns.lastRead(dir)
              return store.listSessions({ directory: dir, limit: 12 }).filter((s) => since === undefined || s.updatedAt > since).map((s) => ({ sessionId: s.sessionId, title: s.title, seq: s.lastSeq, events: () => visibleEvents(store.readAfter(s.sessionId, Math.max(0, s.lastSeq - 2_000), 2_000)) }))
            },
            // Repeats first and together: Dream's window then holds them whatever their age, and it merges them.
            memories: (dir) => similarFirst(store.memories.list({ directory: dir, profile: areaOf(store.settings.get(), dir) })),
            complete: async (prompt, signal) => {
              const model = resolveModel({ role: "dream", roles: rolesFor(store.settings.get(), directory), catalog })
              announce("budget")
              await budgets.guard({ model: model.model, signal })
              let used: BudgetUsage | undefined
              let failedCall = false
              try {
                const completion = await retryDreamCall({ call: () => dream.complete(prompt, signal, model), signal, onAttempt })
                announce("review")
                const usage = typeof completion === "string" ? undefined : completion.usage
                used = usage ? { provider: model.model.split(":")[0]!, ...usage, model: model.model } : undefined
                budgets.record(used)
                return completion
              } catch (error) { failedCall = true; budgets.record(); throw error }
              finally { if (!failedCall || used) auxiliaryUsage.record({ role: "dream", directory }, used, model.model) }
            },
            // A user-scope proposal belongs to the profile of the project Dream read; the category's policy decides what becomes of it.
            propose: (entry) => trigger !== "manual" && !dreamEligible(entry.directory ?? directory) ? "dropped"
              : proposeMemory({ ...entry, directory: entry.directory ?? directory, origin: { originEngine: "dream" }, ...(consolidationPolicy === "preview" ? { forceReview: true } : {}) }).outcome,
            // A repeat is merged at once when proposals need no approval here; the archived one can be restored. Anything else waits.
            revise: (entry) => {
              const target = store.memories.get(entry.targetId as MemoryId)
              if (trigger !== "manual" && !dreamEligible(target?.directory ?? directory)) return "dropped"
              const revisionId = addRevision(entry)
              // Until the merged text is in place, what it takes in stays.
              if (entry.merge) heldKeepers.add(entry.targetId)
              if (!revisionId || !target || store.memories.get(revisionId)?.status !== "pending" || !mergesApply || target.pinned || target.source === "user") return
              if (entry.merge) {
                // With nothing it may really take in, it is a plain update, which waits for review.
                if (redactSecrets(entry.text).count || !coveredBy(target.text, entry.text) || !entry.merge.some((id) => folds(store.memories.get(id as MemoryId), target, entry.text))) return
              } else {
                const keeper = entry.keepId ? store.memories.get(entry.keepId as MemoryId) : undefined
                if (!keeper || heldKeepers.has(keeper.memoryId) || !folds(target, keeper, keeper.text)) return
              }
              if (decidePendingMemory(revisionId, true) !== "done") return
              heldKeepers.delete(entry.targetId)
              if (entry.keepId) store.memories.link({ from: entry.keepId as MemoryId, to: target.memoryId, kind: "supersedes" })
              return "saved"
            },
            link: (link) => consolidationPolicy !== "preview" && linkMemories({ from: link.from as MemoryId, to: link.to as MemoryId, kind: link.kind }) !== undefined,
            signal: job.signal,
            checkpoint: async () => {
              const previous = dreamProgress.get(run.runId)?.phase ?? "reading"
              const timer = clock.setTimer(500, () => announce("foreground"))
              try { await job.checkpoint() } finally {
                timer.cancel()
                if (dreamProgress.get(run.runId)?.phase === "foreground") announce(previous)
              }
            },
            maxTokens: settings.dreamMaxTokens ?? DREAM_DEFAULT_MAX_TOKENS,
            digests: { get: (sessionId, input) => store.digests.get(sessionId as SessionId, input), put: (sessionId, input) => store.digests.put(sessionId as SessionId, input) },
            ...(settings.evolution && settings.evolution !== "off" ? { evolution: { mode: settings.evolution, workflows: settings.evolutionWorkflows === true, port: {
              record: (entries) => { if (store.evolution.policyRevision() === evolutionRevision) store.evolution.record(entries) },
              recurring: (dir) => store.evolution.policyRevision() === evolutionRevision ? store.evolution.recurring(dir) : [],
              suggest: (candidate) => store.evolution.policyRevision() === evolutionRevision ? store.evolution.suggest({ ...candidate, policyRevision: evolutionRevision }) : undefined,
            }, runId: run.runId } } : {}),
          })
          closing =
            result.status === "done"
              ? { status: "done", proposed: result.proposed, notes: result.notes, report: result.report }
              : result.status === "skipped"
                ? { status: "skipped", notes: result.reason, report: result.report }
                : { status: "failed", error: result.error, report: result.report }
          if (result.status !== "failed" && consolidationPolicy !== "disabled") {
            announce("consolidate")
            // Semantic consolidation only when the user configured a `memoryConsolidator` role this daemon can call; otherwise the host gates alone decide.
            const configured = deterministic || !options.models?.selectable ? undefined : rolesFor(store.settings.get(), directory).memoryConsolidator
            const consolidator = configured ? resolveModel({ role: "memoryConsolidator", roles: rolesFor(store.settings.get(), directory), catalog }) : undefined
            const usable = consolidator && consolidator.model === configured?.model ? consolidator : undefined
            const meter = usable ? (await import("@mendcode/dream")).createMeter({ limit: Math.max(0, (settings.dreamMaxTokens ?? DREAM_DEFAULT_MAX_TOKENS) - result.report.budget.used), signal: job.signal, complete: async (prompt, signal) => {
              announce("budget")
              await budgets.guard({ model: usable.model, signal })
              let used: BudgetUsage | undefined
              let failedCall = false
              try {
                const completion = await retryDreamCall({ call: () => dream.complete(prompt, signal, usable), signal, onAttempt })
                announce("consolidate")
                const usage = typeof completion === "string" ? undefined : completion.usage
                used = usage ? { provider: usable.model.split(":")[0]!, ...usage, model: usable.model } : undefined
                budgets.record(used)
                return completion
              } catch (error) { failedCall = true; budgets.record(); throw error }
              finally { if (!failedCall || used) auxiliaryUsage.record({ role: "memoryConsolidator", directory }, used, usable.model) }
            } }) : undefined
            const { fallback, ...pass } = await consolidateMemory({ entries: () => store.memories.list({ directory, profile: areaOf(store.settings.get(), directory) }), policy: consolidationPolicy, limit: settings.memoryGlobalCompactionMaxEntries ?? 50, categories: consolidationCategories(store.settings.get()), holdForReview: trigger !== "manual" && fullMemoryTier(store.settings.get()),
              apply: async (memory) => { await cliMemory.run(directory, { operation: "apply", memoryId: memory.memoryId }) },
              archive: (memory, why) => { store.memories.update(memory.memoryId, { status: "archived", reason: why.reason }); if (why.canonicalId) store.memories.link({ from: why.canonicalId as MemoryId, to: memory.memoryId, kind: "supersedes" }); globalSink.append({ type: "memory.changed", memoryId: memory.memoryId, change: "updated" }) },
              ...(meter ? { semantic: createSemanticConsolidator({ call: meter.call }) } : {}),
            })
            const consolidation = { ...pass, ...(meter && usable && pass.mode === "semantic" ? { semantic: { model: usable.model.slice(0, 200), ...meter.snapshot().model, ...(fallback ? { fallback } : {}) } } : {}) }
            closing.report = { ...result.report, consolidation }
            closing.notes = `${closing.notes ?? ""}${closing.notes ? " · " : ""}consolidation ${consolidationPolicy}${consolidation.mode === "semantic" ? " (semantic)" : ""}: ${consolidation.applied} applied, ${consolidation.archived} archived, ${consolidation.pendingAfter} pending`
            if (result.status === "skipped" && consolidation.decisions.length) closing.status = "done"
            if (consolidation.decisions.some((decision) => decision.outcome === "failed")) closing = { ...closing, status: "failed", error: "Consolidation could not resolve a proposal" }
          }
        } catch (error) {
          // A bug or a storage error must not leave the run "running" forever: that would refuse every later run of the project.
          closing = { status: "failed", error: error instanceof Error ? error.message.slice(0, 500) : String(error) }
        }
        // A daemon that stopped mid-run is resumed at its next start (resumeInterruptedDreams), not reported as a model failure.
        if (job.signal.aborted && closing!.status === "failed") closing = { ...closing!, error: `${DREAM_INTERRUPTED}: the daemon stopped` }
        // Nightly compaction: exact duplicates among generated memories are archived with the pass (policy memoryMaintenance).
        else if (closing!.status !== "failed") { maintainMemory(directory); if (closing!.status === "done") linkCloseMemories() }
        announce("finish")
        dreamProgress.delete(run.runId)
        const finished = store.dreamRuns.finish(run.runId, closing!)
        if (finished) { globalSink.append({ type: "dream.changed", run: finished }); finish(finished) }
      },
    })
    return { runId: run.runId, completion }
  }

  /**
   * Scheduled Dream (settings.dreamAt). The daemon remembers the day of the last window it handled (meta `dream.window`).
   * At each check a newer window runs once for every project with a session updated in the last 24 h: `scheduled` when it is
   * on time, `recovered` when the daemon was down or the machine asleep (first check after it; several missed days are one
   * run). Checks happen at the window and at most every 15 minutes before it, so a wake from sleep is noticed soon. Turning
   * the schedule on or changing its time never recovers a window retroactively. Off (no timer) while `dreamTime` gives none — P6.
   */
  const DREAM_WINDOW_KEY = "dream.window"
  const DREAM_INTERRUPTED = "Interrupted"
  /** A run left `running` by a crash or kill is closed now, so it is found by `interruptedDreams` and never blocks its project. */
  store.dreamRuns.abandonRunning(`${DREAM_INTERRUPTED}: the daemon stopped`)
  /**
   * Projects whose newest run (within 36 h) was cut short by a stop: they run again, one run each. Session digests the cut run
   * already built are cached, so the resumed run only does what is left. A project with a newer run is not listed.
   */
  function interruptedDreams(): string[] {
    return store.dreamRuns.interrupted({ since: clock.now() - 36 * 3_600_000, errorPrefix: DREAM_INTERRUPTED, limit: 200 }).filter(dreamEligible).slice(0, MAX_RECOVERED_DREAMS)
  }
  /** Why Dream may not run by itself on a folder (see `dreamProjectSkip`), or undefined. */
  function dreamSkip(directory: string) {
    return options.dreamEligible ? (options.dreamEligible(directory) ? undefined : "not eligible") : dreamProjectSkip(directory, { dataDir: options.dir })
  }
  function dreamEligible(directory: string) { return dreamSkip(directory) === undefined }
  /** At most this many interrupted projects are resumed per check; the rest wait for the next one (every 15 minutes while scheduled). */
  const MAX_RECOVERED_DREAMS = 5
  let dreamTimer: TimerHandle | undefined
  /**
   * `reset`: the schedule was just turned on or moved, so the window that already passed today counts as handled. `explicit`: a
   * tick someone asked for (`dream.control tick`, `daemon.tick`); only that runs on a development daemon, which never arms a timer.
   * `skipped` lists the active folders the window left out and why.
   */
  function armDreamSchedule(reset = false, explicit = false): { status: string; reason: string; runs: Array<{ runId: number }>; skipped?: Array<{ directory: string; reason: string }> } {
    dreamTimer?.cancel()
    dreamTimer = undefined
    const at = dreamTime(store.settings.get())
    const runs: Array<{ runId: number }> = []
    const skipped: Array<{ directory: string; reason: string }> = []
    if (!at || !options.dream || options.dev && !explicit) return { status: "skipped", reason: options.dev && at && options.dream ? "Development daemon" : !at ? "Schedule disabled" : "Dream is not configured", runs }
    const handled = store.meta.get(DREAM_WINDOW_KEY)
    if (reset || handled === undefined) store.meta.set(DREAM_WINDOW_KEY, dateKey(windows(clock.now(), at).last))
    else {
      const verdict = checkWindow({ now: clock.now(), at, handled })
      if (verdict.action === "run") {
        store.meta.set(DREAM_WINDOW_KEY, verdict.day)
        const since = clock.now() - 86_400_000
        // Real projects only: a session with a user turn, not machinery, in a folder that exists and is not a temporary or linked worktree.
        const active = new Set(store.listSessions({ limit: 500, since, hideEmpty: true }).filter((s) => !dreamMachinery(s.title)).map((s) => s.directory))
        for (const directory of active) {
          const why = dreamSkip(directory)
          if (why) { active.delete(directory); if (skipped.length < 50) skipped.push({ directory, reason: why }) }
        }
        for (const directory of active) {
          const started = startDream(directory, verdict.trigger)
          if (!("error" in started)) runs.push({ runId: started.runId })
        }
      }
    }
    for (const directory of interruptedDreams()) {
      const started = startDream(directory, "recovered")
      if (!("error" in started)) runs.push({ runId: started.runId })
    }
    if (!options.dev) dreamTimer = clock.setTimer(nextCheckIn(clock.now(), at), () => armDreamSchedule())
    return { status: runs.length ? "started" : "skipped", reason: runs.length ? "Daily window due" : "No unhandled active window", runs, ...(skipped.length ? { skipped } : {}) }
  }

  /**
   * Storage retention. `storage.clean` and the daily timer share this: sessions open in a terminal are
   * protected on top of the store's own rules (active turn, queue, live loop).
   */
  /** Aborted when the client that asked has gone away (or timed out and closed its connection). */
  const clientGone = (connection: Connection) => connection.signal && connection.ended ? AbortSignal.any([connection.signal, connection.ended.signal]) : connection.signal ?? connection.ended?.signal

  async function cleanWorktrees(input: { dryRun?: boolean; worktreeIdleDays?: number; artifacts?: boolean; external?: boolean; signal?: AbortSignal }) {
    const capBytes = worktreeCapBytes(store.settings.get().worktreeCapGb)
    const worktrees = await (await projectRestService()).storage.clean({
      ...(input.worktreeIdleDays === undefined ? {} : { idleDays: input.worktreeIdleDays }),
      ...(input.dryRun ? { dryRun: true } : {}),
      ...(input.artifacts ? { artifacts: true } : {}),
      ...(input.external ? { external: true } : {}),
      ...(capBytes && !input.artifacts ? { capBytes } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    })
    return { worktreesRemoved: worktrees.removed, worktreeBytes: worktrees.bytes }
  }

  async function cleanStorage(input: { olderThanDays: number; dryRun?: boolean; vacuum?: boolean; compact?: boolean; deltaIdleDays?: number; worktrees?: boolean; worktreeIdleDays?: number; artifacts?: boolean; external?: boolean; worktreesOnly?: boolean; signal?: AbortSignal }) {
    // `mendcode worktrees gc`: only the worktrees, the database is not touched.
    if (input.worktreesOnly) return { dryRun: input.dryRun === true, olderThanDays: 0, sessionsRemoved: 0, eventsRemoved: 0, blobsRemoved: 0, bytesReclaimed: 0, protectedSessions: 0, vacuumed: false, ...await cleanWorktrees(input) }
    const protect = new Set<string>()
    for (const connection of connections) for (const id of connection.subscriptions.keys()) protect.add(id)
    // A full vacuum goes last, after compaction has rewritten rows, so it gives back everything at once.
    const { sessionIds, ...cleaned } = store.cleanStorage({ olderThanDays: input.olderThanDays, protect, ...(input.dryRun ? { dryRun: true } : {}), ...(input.vacuum && !input.compact ? { vacuum: true } : {}) })
    let result: typeof cleaned & { compactedRows?: number; compactComplete?: boolean; deltaEventsRemoved?: number; worktreesRemoved?: number; worktreeBytes?: number } = cleaned
    if (input.compact) {
      const compacted = store.compactStorage({ protect, deltaIdleDays: input.deltaIdleDays ?? DEFAULT_DELTA_IDLE_DAYS, ...(input.dryRun ? { dryRun: true } : {}), ...(input.vacuum ? { vacuum: true } : {}) })
      result = {
        ...cleaned,
        bytesReclaimed: cleaned.bytesReclaimed + compacted.bytesReclaimed,
        vacuumed: cleaned.vacuumed || compacted.vacuumed,
        compactedRows: compacted.engineRows + compacted.eventRows + compacted.snapshotRows,
        compactComplete: compacted.complete,
        deltaEventsRemoved: compacted.deltaEvents,
      }
    }
    if (input.worktrees || input.artifacts) result = { ...result, ...await cleanWorktrees(input) }
    if (!input.dryRun) {
      // Idle actors of removed sessions hold nothing worth keeping; drop them like a deleted session.
      for (const id of sessionIds as SessionId[]) {
        actors.delete(id)
        sessionScopes.get(id)?.dispose()
        sessionScopes.delete(id)
        scheduler.setForegroundBusy(id, false)
        activity.forget(id)
        liveTokens.forget(id)
        secrets.drop(id)
      }
    }
    return result
  }

  /**
   * The daily memory tidy, with no model call: agent memories another one already says in full are archived (restorable) and those
   * without a link are tied to the ones on their topic. Once a day, a while after the daemon starts, so it needs no setup and
   * reaches what was saved before this existed. No timer while memory is not in use (P6).
   */
  const MEMORY_TIDY_KEY = "memory.tidy", MEMORY_TIDY_START_MS = 5 * 60_000, DAY_MS = 86_400_000
  let memoryTidyTimer: TimerHandle | undefined
  function armMemoryTidy() {
    memoryTidyTimer?.cancel()
    memoryTidyTimer = undefined
    const settings = memorySettings(store.settings.get())
    if (options.dev || settings.memoryEnabled === false || settings.memoryUse !== true) return
    const last = Number(store.meta.get(MEMORY_TIDY_KEY) ?? 0)
    memoryTidyTimer = clock.setTimer(Math.min(DAY_MS, Math.max(MEMORY_TIDY_START_MS, last + DAY_MS - clock.now())), () => {
      store.meta.set(MEMORY_TIDY_KEY, String(clock.now()))
      tidyMemories()
      armMemoryTidy()
    })
  }
  function tidyMemories() {
    // What the user set wins: approval asked for by hand or maintenance turned down leaves the repeats to Pending and to them.
    const mayArchive = (directory?: string) => {
      const set = { ...store.settings.get(), ...(directory ? store.settings.get().memoryProjects?.[directory] : {}) }
      return set.memoryEnabled !== false && set.memoryRequireApproval !== true && set.memoryMaintenance !== "disabled" && set.memoryMaintenance !== "preview"
    }
    for (const { memoryId, keep } of clearRepeats(store.memories.list({ status: "saved" }))) {
      if (!mayArchive(store.memories.get(memoryId)?.directory)) continue
      linkMemories({ from: keep, to: memoryId, kind: "supersedes" })
      store.memories.update(memoryId, { status: "archived", reason: "Another memory already says this" })
      announceMemory(memoryId, "updated")
    }
    const profiles = new Set(store.memories.list({ status: "saved" }).flatMap((entry) => entry.scope === "user" && entry.profile ? [entry.profile] : []))
    for (const profile of [undefined, ...profiles]) linkCloseMemories(undefined, undefined, profile)
  }

  /** Daily at 03:30 local while `retentionDays` is set (off, no timer, otherwise — P6). A missed window is not caught up. */
  const RETENTION_AT = { hours: 3, minutes: 30 }
  let retentionTimer: TimerHandle | undefined
  let coldStart: TimerHandle | undefined
  let coldStorage: ReturnType<typeof import("./cold-storage").createColdStorage> | undefined
  function armRetentionSchedule() {
    retentionTimer?.cancel()
    retentionTimer = undefined
    const armed = store.settings.get()
    if (coldStorage) coldStorage.configure()
    else if (armed.coldAfterDays) coldStart ??= clock.setTimer(60_000, startColdStorage)
    else { coldStart?.cancel(); coldStart = undefined }
    if (!armed.retentionDays && !effectiveWorktreeGcDays(armed.worktreeGcDays)) return
    const next = new Date(clock.now())
    next.setHours(RETENTION_AT.hours, RETENTION_AT.minutes, 0, 0)
    if (next.getTime() <= clock.now()) next.setDate(next.getDate() + 1)
    retentionTimer = clock.setTimer(next.getTime() - clock.now(), () => {
      const { retentionDays } = store.settings.get()
      const worktreeGcDays = effectiveWorktreeGcDays(store.settings.get().worktreeGcDays)
      // Retention also compacts: what the daily pass keeps is moved into the compact forms.
      if (retentionDays || worktreeGcDays) {
        runStoragePass("daily storage pass", async (signal) => {
          await cleanStorage({ olderThanDays: retentionDays ?? 0, signal, ...(retentionDays ? { compact: true } : {}), ...(worktreeGcDays ? { worktrees: true, worktreeIdleDays: worktreeGcDays } : {}) })
          if (worktreeGcDays && !signal.aborted) await cleanWorktrees({ artifacts: true, worktreeIdleDays: worktreeGcDays, signal })
        })
      }
      armRetentionSchedule()
    })
  }

  /**
   * The worktree half of the daily pass, once, a while after the daemon starts: a machine that sleeps through 03:30 still
   * gets it. Removes what is safe, then clears the dependency and build folders of idle worktrees that must stay.
   */
  const WORKTREE_START_PASS_MS = 10 * 60_000
  let worktreeStartTimer: TimerHandle | undefined
  function armWorktreeStartPass() {
    if (options.dev || !effectiveWorktreeGcDays(store.settings.get().worktreeGcDays)) return
    worktreeStartTimer = clock.setTimer(WORKTREE_START_PASS_MS, () => {
      worktreeStartTimer = undefined
      const idleDays = effectiveWorktreeGcDays(store.settings.get().worktreeGcDays)
      if (!idleDays) return
      runStoragePass("worktree pass after start", async (signal) => {
        await cleanWorktrees({ worktreeIdleDays: idleDays, signal })
        if (!signal.aborted) await cleanWorktrees({ artifacts: true, worktreeIdleDays: idleDays, signal })
      })
    })
  }

  /**
   * The timed storage passes still running. A stop aborts them and waits for them before the store closes: a pass that fired just
   * before a stop never reads a closed database.
   */
  const storagePasses = { abort: new AbortController(), running: new Set<Promise<void>>() }
  function runStoragePass(name: string, pass: (signal: AbortSignal) => Promise<void>) {
    const { signal } = storagePasses.abort
    if (signal.aborted) return
    const running: Promise<void> = pass(signal)
      .catch((error: unknown) => { if (!signal.aborted) logLine("warn", `[DAEMON]: ${name} failed: ${error instanceof Error ? error.message : String(error)}`) })
      .finally(() => storagePasses.running.delete(running))
    storagePasses.running.add(running)
  }

  /** Users save directly; agent proposals land as pending for review (approval-first, like v1). */
  /** The saved memories visible from `directory` (its profile's user memories and its project's) as a graph. */
  const workspaceMemory = createMemoryWorkspaces({ store, profile: (directory) => areaOf(store.settings.get(), directory) })
  const sharingMemory = createMemorySharing({ dir: options.dir, store, profile: (directory) => areaOf(store.settings.get(), directory), id: () => ids("memory"), changed: (memoryId) => announceMemory(memoryId, "added") })

  const modelMemory = createMemoryModel({ store, profile: (directory) => areaOf(store.settings.get(), directory), now: () => clock.now(), id: () => ids("memory"), categories: categoriesReport, changed: (memoryId, change, entry) => announceMemory(memoryId, change, entry), propose: proposeMemory,
    // The last two messages: the rule may come just before an "ok, go on".
    // A headless run has no typed message: its prompt is what the user said.
    asked: (sessionId) => {
      const typed = store.userMessages(sessionId, { limit: 2, read: true })
      return (typed.length ? typed : store.userMessages(sessionId, { limit: 2, origin: "cli", read: true })).map((message) => message.text)
    },
    control: {
      categoryPolicy: (category, policy) => {
        const policies = { ...store.settings.get().memoryPolicies }
        if (policy === undefined || policy === MEMORY_CATEGORIES.find((entry) => entry.id === category)!.policy) delete policies[category]
        else policies[category] = policy
        globalSink.append({ type: "settings.changed", settings: store.settings.set({ memoryPolicies: Object.keys(policies).length ? policies : null }) })
      },
      settings: (patch) => { globalSink.append({ type: "settings.changed", settings: store.settings.set(patch) }); extraction.wake() },
      dreamAt: (at) => { globalSink.append({ type: "settings.changed", settings: store.settings.set({ dreamAt: at }) }); armDreamSchedule(true) },
      dryRun: (directory) => { const started = startDream(directory, "manual", "preview"); return "error" in started ? { error: started.error } : { runId: started.runId } },
    } })
  const cliMemory = createMemoryControl({ store, profile: (directory) => areaOf(store.settings.get(), directory), id: () => ids("memory"), now: () => clock.now(), extract: extractBudgeted, resolve: modelMemory.resolve,
    changed: (memoryId, change, entry) => announceMemory(memoryId, change, entry),
    settingsChanged: () => { globalSink.append({ type: "settings.changed", settings: store.settings.get() }); extraction.wake() },
  })
  const memoryAssistant = createMemoryAssistant({ dir: options.dir, store, complete: completeBudgeted, browse: workspaceMemory.browse, profile: (directory) => areaOf(store.settings.get(), directory), draft: modelMemory.draft, model: (directory) => options.models?.selectable ? resolveModel({ role: "memoryAssistant", roles: rolesFor(store.settings.get(), directory), catalog: options.models }) : undefined, models: (directory) => {
    if (!options.models?.selectable) return []
    const roles = rolesFor(store.settings.get(), directory)
    const candidates = (["memoryAssistant", "memoryExtractor", "small", "main"] as const).map((role) => resolveModel({ role, roles, catalog: options.models! }))
    return candidates.filter((candidate, index) => candidates.findIndex((other) => JSON.stringify(other) === JSON.stringify(candidate)) === index)
  }, now: () => clock.now() })

  function graphFor(directory: string | undefined) {
    const saved = store.memories.list({ ...(directory ? { directory, profile: areaOf(store.settings.get(), directory) } : {}), status: "saved" })
    return memoryGraph(saved, store.memories.links(saved.map((memory) => memory.memoryId)))
  }

  /** Links two saved memories; pending or archived ones cannot be linked. */
  function linkMemories(input: { from: MemoryId; to: MemoryId; kind: MemoryLinkKind }) {
    if (store.memories.get(input.from)?.status !== "saved" || store.memories.get(input.to)?.status !== "saved") return undefined
    const link = store.memories.link(input)
    if (link) globalSink.append({ type: "memory.changed", memoryId: link.from, change: "linked" })
    return link
  }

  /**
   * Stores a memory. A user-scope memory keeps no directory: the one given only says which profile it belongs to. A
   * session-scope memory belongs to `sessionId` (its directory is the session's) and goes with it.
   */
  function addMemory(entry: { scope: MemoryScope; directory?: string; sessionId?: SessionId; text: string; category: string; source: "user" | "agent"; status: "saved" | "pending"; pinned?: boolean; details?: MemoryEntry["details"] }) {
    const memoryId = ids("memory")
    const directory = entry.scope === "session" && entry.sessionId ? store.sessionInfo(entry.sessionId)?.directory : entry.directory
    const place = entry.scope === "user" ? { profile: areaOf(store.settings.get(), directory) } : directory ? { directory } : {}
    store.memories.add({
      memoryId,
      scope: entry.scope,
      ...place,
      ...(entry.scope === "session" && entry.sessionId ? { sessionId: entry.sessionId } : {}),
      text: entry.text,
      category: entry.category,
      status: entry.status,
      source: entry.source,
      ...(entry.pinned ? { pinned: true } : {}),
      ...(entry.details ? { details: entry.details } : {}),
    })
    announceMemory(memoryId, "added")
    return memoryId
  }

  /** `memory.changed` with what changed (scope, status, text), so a client can say it. A deleted memory is passed in as it was. */
  /** What the memory API for packages (`memory.recall`, `memory.contribute`, `api.memory`) reads: the store, the area's profile and the clock. */
  function packageMemory() { return { store, profile: (directory: string) => areaOf(store.settings.get(), directory), now: () => clock.now() } }
  function announceMemory(memoryId: MemoryId, change: "added" | "updated" | "deleted" | "linked", before?: MemoryEntry) {
    const entry = change === "deleted" ? before : change === "linked" ? undefined : store.memories.get(memoryId)
    const described = entry && !entry.details?.action ? { scope: entry.scope, status: entry.status, text: entry.text.replace(/\s+/g, " ").trim().slice(0, 200) } : {}
    globalSink.append({ type: "memory.changed", memoryId, change, ...described })
    if ((change === "added" || change === "updated") && entry?.status === "saved" && entry.scope !== "session") linkCloseMemories(entry.directory, entry)
  }

  /**
   * Where `memory.update` with a `scope` puts a memory. User scope keeps the memory's profile, or takes the one of the
   * project or session it came from; session scope takes the session's project as its directory. A pending Dream revision
   * refers to its target by id and so cannot move.
   */
  function memoryDestination(command: { scope?: MemoryScope | undefined; directory?: string | undefined; sessionId?: SessionId | undefined }, current: MemoryEntry): { place: { scope: MemoryScope; directory?: string; sessionId?: SessionId; profile?: string } } | { error: string; code: ErrorCode } {
    if (current.kind === "update" || current.kind === "archive") return { error: "a pending revision cannot change scope", code: "invalid_command" }
    if (command.scope === "project") return { place: { scope: "project", directory: command.directory! } }
    if (command.scope === "session") {
      const sessionId = command.sessionId!
      if (!store.hasSession(sessionId)) return { error: "session memory needs the id of an existing session", code: "unknown_session" }
      const directory = store.sessionInfo(sessionId)?.directory
      return { place: { scope: "session", sessionId, ...(directory ? { directory } : {}) } }
    }
    return { place: { scope: "user", profile: current.scope === "user" ? (current.profile ?? areaOf(store.settings.get(), undefined)) : areaOf(store.settings.get(), current.directory) } }
  }

  /**
   * The agent's (or Dream's, or Evolution's) proposal, handled by its category's policy: `never` drops it, `review` leaves
   * it pending, `auto` saves it. A text that had a secret redacted always waits for review, and `cap: "review"` means
   * the caller allows nothing beyond review (Evolution's suggest mode). The agent only knows markers, but a proposal is
   * stored for long: a secret it still carries (read from a file) is redacted.
   */
  function proposeMemory(entry: { scope: MemoryScope; directory?: string; sessionId?: SessionId; text: string; category: string; forceReview?: boolean; cap?: "review"; details?: MemoryEntry["details"]; origin?: MemoryOrigin }): { memoryId?: string; outcome: "pending" | "saved" | "dropped" } {
    if (entry.scope === "session" && !(entry.sessionId && store.hasSession(entry.sessionId))) return { outcome: "dropped" }
    const safe = redactSecrets(entry.text)
    const settings = memorySettings(store.settings.get(), entry.directory)
    if (settings.memoryEnabled === false) return { outcome: "dropped" }
    const all = store.memories.list({ ...(entry.directory ? { directory: entry.directory } : {}), profile: areaOf(settings, entry.directory) })
    // Repeating a memory (saved, pending or archived, any scope here) proposes nothing: an archived one stays archived until the user restores it.
    if (findDuplicate(all, safe.text)) return { outcome: "dropped" }
    const entries = all.filter((memory) => memory.status !== "archived")
    if (entries.length >= (settings.memoryMaxEntries ?? 50)) return { outcome: "dropped" }
    if (entry.scope === "project" && entries.filter((memory) => memory.scope === "project").length >= (settings.memoryProjectMaxEntries ?? 3)) return { outcome: "dropped" }
    const policy = memoryPolicyFor(entry.category, settings.memoryPolicies)
    if (policy === "never") return { outcome: "dropped" }
    // What the user told Today for this project or kind (docs/today.md): "never keep" drops the proposal, "always accept" saves it
    // without a review, so nothing piles up in Pending. A redacted secret and a caller's review cap still wait for the user.
    const rule = todayMemoryRule(entry.directory, entry.category)
    if (rule === "decline") return { outcome: "dropped" }
    const review = safe.count > 0 || entry.cap === "review" || rule !== "accept" && (policy === "review" || entry.forceReview === true)
    const { forceReview: _forceReview, cap: _cap, origin, ...rest } = entry
    const memoryId = addMemory({ ...rest, ...(origin ? { details: { ...rest.details, ...origin } } : {}), text: safe.text, source: "agent", status: review ? "pending" : "saved" })
    return { memoryId, outcome: review ? "pending" : "saved" }
  }

  /** Where a memory a session produced came from: the session and the engine that ran its turns (`native`, `claude`, `codex`, `pi`, `acp:<agent>`). */
  function originOf(sessionId: SessionId): MemoryOrigin {
    const model = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
    return { originSessionId: sessionId, originEngine: (engineKeyOf(model) ?? options.info?.engine ?? "native").slice(0, 40) }
  }

  /** Every category with the policy in force. */
  function categoriesReport(): MemoryCategoryInfo[] {
    const overrides = store.settings.get().memoryPolicies
    return MEMORY_CATEGORIES.map((category) => ({ id: category.id, label: category.label, description: category.description, defaultPolicy: category.policy, policy: overrides?.[category.id] ?? category.policy }))
  }

  /** A Dream revision waits as a pending row that copies the target's scope and category; it is never applied on its own. */
  function addRevision(entry: { kind: "update" | "archive"; targetId: string; text: string; reason: string; forceReview?: boolean }) {
    const target = store.memories.get(entry.targetId as MemoryId)
    if (!target || target.status !== "saved") return undefined
    // A Today rule for the target's project or kind decides the revision too: declined ones are never stored, accepted ones are applied below.
    const rule = todayMemoryRule(target.directory, target.category)
    if (rule === "decline") return undefined
    const memoryId = ids("memory")
    const safe = entry.kind === "archive" ? { text: target.text, count: 0 } : redactSecrets(entry.text)
    store.memories.add({
      memoryId,
      scope: target.scope,
      ...(target.directory ? { directory: target.directory } : {}),
      ...(target.profile ? { profile: target.profile } : {}),
      text: safe.text,
      category: target.category,
      status: "pending",
      source: "agent",
      kind: entry.kind,
      targetId: target.memoryId,
      reason: entry.reason,
    })
    announceMemory(memoryId, "added")
    // A revision whose text had a secret redacted waits for the user, as a new proposal does.
    if (!entry.forceReview && rule === "accept" && !safe.count) decidePendingMemory(memoryId, true)
    return memoryId
  }

  /**
   * Decides one pending proposal as `memory.update` does: a Dream revision is applied to its target or dropped, a new memory is
   * saved or archived. A drafted action of the Memory assistant is not decided here (`/memory` reviews those).
   */
  function decidePendingMemory(memoryId: MemoryId, accept: boolean): "done" | "stale" | "missing" {
    const memory = store.memories.get(memoryId)
    if (!memory || memory.status !== "pending" || memory.details?.action) return "missing"
    if (memory.kind === "update" || memory.kind === "archive") {
      const resolved = store.memories.resolveRevision(memoryId, accept)
      if (resolved.result === "not_a_revision") return "missing"
      globalSink.append({ type: "memory.changed", memoryId, change: "deleted" })
      if (resolved.result === "applied") globalSink.append({ type: "memory.changed", memoryId: resolved.targetId, change: "updated" })
      return resolved.result === "stale" ? "stale" : "done"
    }
    if (!store.memories.update(memoryId, { status: accept ? "saved" : "archived", ...(accept ? {} : { reason: "Proposal rejected" }) })) return "missing"
    announceMemory(memoryId, "updated")
    return "done"
  }

  /** Today's service over this daemon's sessions and memories (docs/today.md); built once, after `loadToday`. */
  let todayBuilt: ReturnType<typeof import("./today").createToday> | undefined
  function todayService() {
    const brief = (session: import("@mendcode/protocol").SessionDetail): import("./today").TodaySession => ({ sessionId: session.sessionId, title: session.title, directory: session.directory, updatedAt: session.updatedAt, status: session.status ?? "idle", ...(session.summary ? { summary: session.summary } : {}), ...(session.agent ? { agent: session.agent } : {}) })
    return todayBuilt ??= todayModule!.createToday({
      dir: options.dir,
      now: () => clock.now(),
      prefs: { get: todayPrefs, set: (next) => { todayPrefsNow = next } },
      retire: (sessionIds) => { todayPast = new Set(addTodayPast(options.dir, sessionIds)) },
      sessions: (since) => sessionAutomation.list({ roots: true, since, hideEmpty: true, limit: 120 }).map(brief),
      waiting: () => sessionAutomation.list({ roots: true, state: "waiting", limit: 30 }).map(brief),
      pending: () => {
        const waiting = store.memories.list({ status: "pending", session: "all" })
        const origin = (memory: MemoryEntry) => (memory.details?.originSessionId ? store.sessionDirectory(memory.details.originSessionId as SessionId) : undefined)
        return {
          drafts: waiting.filter((memory) => memory.details?.action).length,
          memories: waiting.filter((memory) => !memory.details?.action).map((memory) => {
            const project = memory.directory ?? origin(memory)
            return { memoryId: memory.memoryId, ...(project ? { project: canonicalDir(project) } : {}), ...(memory.reason === CONFLICT_REASON ? { conflict: true } : {}), category: memory.category, kind: memory.kind === "update" || memory.kind === "archive" ? memory.kind : "new" as const, text: memory.text }
          }),
        }
      },
      decide: (memoryId, accept) => decidePendingMemory(memoryId as MemoryId, accept),
      // As the `threads` tool reads a session's last answer: its newest assistant message, only the start.
      ending: (sessionId) => {
        for (const item of store.recall.page(sessionId as SessionId, Number.MAX_SAFE_INTEGER, 12)) {
          if (item.kind !== "agent_message") continue
          let text = ""
          for (const chunk of store.recall.chunks(item)) { text += chunk; if (text.length >= 400) break }
          if (text.trim()) return text
        }
        return undefined
      },
      loops: () => loops.list().length,
      canonical: canonicalDir,
    })
  }

  const sessionScopes = new Map<SessionId, ReturnType<typeof root.child>>()

  function applyForeground(sessionId: SessionId, state: ForegroundState) {
    // A turn waiting for the user uses nothing, so background jobs such as Dream do not wait for it.
    scheduler.setForegroundBusy(sessionId, BUSY.has(state) && state !== "waiting_approval")
    publishActivity(sessionId, state)
    if (state === "idle") { queueMicrotask(() => maybeEvict(sessionId)); idleGc.idle() }
  }

  /** An idle session with no queue and no subscribers holds no memory; its actor is rebuilt on demand (I11). */
  function maybeEvict(sessionId: SessionId) {
    const actor = actors.get(sessionId)
    if (!actor) return
    const snapshot = actor.snapshot()
    // A command posted in the same pass (a child resumed as its turn ends) is waiting in the mailbox: evicting now would drop it.
    if (snapshot.turnId || snapshot.queue.length > 0 || snapshot.paused || snapshot.mailbox > 0) return
    // A user cancel holds the session, and the hold lives in the actor: while a background task still runs, a rebuilt actor
    // would give its exit notice a turn of its own instead of keeping it for the user's next message (FC-13).
    if (snapshot.held && background.listAll(sessionId).some((task) => task.status === "running")) return
    for (const connection of connections) if (connection.subscriptions.has(sessionId)) return
    actors.delete(sessionId)
    sessionScopes.get(sessionId)?.dispose()
    sessionScopes.delete(sessionId)
    scheduler.setForegroundBusy(sessionId, false)
    engine.release?.(sessionId)
  }

  /**
   * The user writes in an idle chat whose model is an external agent: its process starts now (`EnginePort.prepare`), since one on another
   * machine takes seconds. Not for a chat the hub runs, nor with the thread bridge on, whose turns start a process of their own.
   */
  function prepareEngine(sessionId: SessionId) {
    const model = store.sessionModel(sessionId)?.model
    if (!engine.prepare || !model?.startsWith("acp:") || syncHubOf?.(sessionId)) return
    const snapshot = actors.get(sessionId)?.snapshot()
    if (snapshot?.turnId || snapshot?.queue.length) return
    const bot = agentModelOf(sessionId, catalog)
    if (bot && bot.model !== model || threadMcpEnabled(store.settings.get(), acpAgentKey(model) as BridgeEngine, options.safeMode)) return
    engine.prepare(sessionId)
  }

  function actorFor(sessionId: SessionId) {
    const existing = actors.get(sessionId)
    if (existing) return existing
    if (!store.hasSession(sessionId)) return undefined
    const restoredQueue = store.queueOf(sessionId)
    const scope = root.child(`session:${sessionId}`)
    sessionScopes.set(sessionId, scope)
    const actor = createSessionActor({
      sessionId,
      clock,
      scope,
      engine,
      sink: sessionSink,
      cancelledQueueIds: () => cancelledDeliveries(sessionId),
      onQueueRemoved(queueId) {
        const pending = waitingTasks.get(sessionId)
        if (pending?.queueId === queueId) tasks.cancelQueued(sessionId, pending.generation)
        forgetDelivery(sessionId, queueId)
      },
      ids,
      ...(options.cancelGraceMs ? { cancelGraceMs: options.cancelGraceMs } : {}),
      restoredQueue: restoredQueue.map((entry) => (entry.notice && isBackgroundNotice(entry.text) ? { ...entry, rides: true as const } : entry.notice && !entry.turnOptions && entry.text.startsWith("[reply from session ") ? { ...entry, reply: true as const } : entry)),
      permissionMode: store.permissionModeOf(sessionId),
      queueMode: () => queueModeOf(sessionId),
      runsAs: (turnId, selection) => runsAs(sessionId, turnId, selection),
      askedBy,
      // A request to think an idea through opens its draft as a turn starts: inside a running one it would stay writable.
      startsOwnTurn: (text) => blueprintRequest(text) && !openBlueprint(sessionId) && blueprintChat(sessionId) && canSaveDraft(sessionId),
      canSteer: () => engineTakesSteer(sessionId),
      waitingNotice: () => ownerWake.waiting(sessionId),
      onForeground: (state) => {
        // An actor that changes state while the daemon is still wiring itself up (a background exit, a task owner wake) would
        // read bindings declared further down; the latest state is kept and applied when the setup ends.
        if (!setupDone) { earlyForeground.set(sessionId, state); return }
        applyForeground(sessionId, state)
      },
      onError: (error, kind) => logLine("warn", `[DAEMON]: session ${sessionId}: ${kind} refused: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`),
      onLiveOutput: (turnId, output, estimated) => liveTokens.push(sessionId, turnId, output, estimated),
      onPause: () => publishActivity(sessionId, actors.get(sessionId)?.snapshot().foreground ?? "idle", true),
    })
    actors.set(sessionId, actor)
    return actor
  }

  /** The session's permission mode right now: the running actor's, else the stored one. */
  const livePermission = (sessionId: SessionId) => actors.get(sessionId)?.snapshot().permissionMode ?? store.permissionModeOf(sessionId)
  /**
   * The Blueprint draft open in a chat (docs/blueprints.md): a record of the session plus plan mode, so leaving plan mode by any way
   * ends it, and so does turning Blueprints off: the chat is then only in plan mode. Only a chat in plan mode reads the record.
   */
  const openBlueprint = (sessionId: SessionId): OpenDraft | undefined => {
    const draft = livePermission(sessionId) === "plan" && blueprintsOn() ? readOpenDraft(store.meta.get(blueprintKey(sessionId))) : undefined
    return draft?.closing ? undefined : draft
  }
  const blueprintsOn = () => featureOn(store.settings.get(), "blueprints", { safeMode: options.safeMode === true })
  /** A chat of the user's own: not a sub-agent, a loop, a review, Today or a bot, which are not for thinking an idea through. */
  const blueprintChat = (sessionId: SessionId) => blueprintsOn() && !readOnlyRun(sessionId) && store.tasks.get(sessionId) === undefined && workflows.execution(sessionId) === undefined && !loops.forSession(sessionId) && !reviewSessions.isReview(sessionId) && !isTodaySession(sessionId) && !isBotSession(sessionId) && !asideSessions.isAside(sessionId)
  // Full access taken from a session is taken from its side chat too, also in the middle of an answer.
  sessionObservers.push((event) => {
    if (event.type !== "session.permission" || event.mode === "full") return
    const side = asideSessions.sideOf(event.sessionId)
    // `edits` and `smart` approve writes of the answer under way, whose tools were already chosen: it asks instead, and nobody there answers.
    if (side && livePermission(side) === "full") void actorFor(side)?.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId: side, mode: event.mode === "plan" ? "plan" : "ask" })
  })
  // Whatever took the chat out of plan mode (a command, the agent picker, an approved plan) ended its draft.
  sessionObservers.push((event) => { if (event.type === "session.permission" && event.mode !== "plan") store.meta.delete(blueprintKey(event.sessionId)) })
  const setMode = async (sessionId: SessionId, mode: PermissionMode) => {
    if (livePermission(sessionId) === mode) return
    const set = await actorFor(sessionId)?.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId, mode })
    if (!set?.ok) throw new Error(set ? set.message : "unknown session")
  }
  /** The draft is written by a MendCode tool: Claude Code, Codex, ACP and pi have it only through `harness_tools`. */
  const canSaveDraft = (sessionId: SessionId, selection?: Parameters<typeof modelOfTurn>[1]) => {
    const model = modelOfTurn(sessionId, selection)
    const engine = model.model.startsWith("acp:") ? "acp" : modelEngine(model, catalog) ?? options.info?.engine ?? "native"
    return !["acp", "claude", "codex", "pi"].includes(engine) || !options.safeMode && featureOn(store.settings.get(), "harness_tools")
  }
  async function startBlueprint(sessionId: SessionId, resumed?: string) {
    // A draft closed and not yet given its access back: plan mode is still its own, not the chat's.
    const closing = readOpenDraft(store.meta.get(blueprintKey(sessionId)))
    const previous = closing?.closing ? closing.previous : livePermission(sessionId)
    store.meta.set(blueprintKey(sessionId), JSON.stringify({ previous, ...(resumed ? { path: resumed, resumed: true } : {}) } satisfies OpenDraft))
    try { await setMode(sessionId, "plan") } catch (error) { store.meta.delete(blueprintKey(sessionId)); throw error }
  }

  async function withdrawAsyncNotices(sessionId?: SessionId) {
    const experimental = store.settings.get().experimental
    const sessions = sessionId ? [sessionId] : [...new Set(store.continuity.list().map((record) => record.sessionId))]
    for (const id of sessions) {
      const notices = store.queueOf(id).filter((entry) => entry.notice && (sessionId ? entry.text.startsWith("[Async ") : experimental?.async_tools !== true && entry.text.startsWith("[Async job ") || experimental?.async_questions !== true && entry.text.startsWith("[Async question ")))
      for (const entry of notices) await actorFor(id)?.handle({ type: "queue.remove", sessionId: id, queueId: entry.queueId, id: ids("command"), clientId: taskClientId })
    }
  }

  /**
   * The events from a session's last `turn.started` to its end, read newest page first: a restart after a crash in a long
   * session parses its last turn, not its whole log. Undefined when the session never started a turn.
   */
  function lastTurnEvents(sessionId: SessionId) {
    let tail: SessionEvent[] = []
    let before: number | undefined
    for (;;) {
      const page = store.readBefore(sessionId, before, REPLAY_PAGE)
      if (!page.length) return undefined
      const startIndex = page.findLastIndex((event) => event.type === "turn.started")
      if (startIndex >= 0) return page.slice(startIndex).concat(tail)
      tail = page.concat(tail)
      before = page[0]!.seq
    }
  }

  /**
   * Turns an orderly shutdown interrupted are carried on by this start with one steering turn each (restart-resume.ts); a turn that
   * was running when a daemon died without stopping is only closed below, never re-run (FC-37, I15).
   */
  const restartResume = createRestartResume({
    store,
    enabled: () => store.settings.get().resumeAfterRestart !== false,
    now: () => clock.now(),
    lastTurn: lastTurnEvents,
    resume: async (sessionId, text) => (await actorFor(sessionId)?.steer({ text, label: "daemon restarted · resumed", meta: { restart: "resume" }, afterRestart: true })) ?? false,
    tell: async (launcher, text, queueId) => actorFor(launcher)?.notify(text, queueId, false, "steer"),
    title: (sessionId) => secrets.mask(sessionId, store.sessionInfo(sessionId)?.title ?? ""),
    queueId: () => ids("queue"),
    log: logLine,
    // One meta read at start; the module that formats the list loads only when the previous stop killed something.
    lost: async () => {
      if (!store.meta.get("restart.lost")) return new Map()
      const { readLost, lostText } = await import("./restart-drain")
      return new Map([...readLost(store.meta)].map(([sessionId, items]) => [sessionId, lostText(items)]))
    },
    lostTold: (sessionId) => void import("./restart-drain").then(({ forgetLost }) => forgetLost(store.meta, sessionId)).catch(() => undefined),
    // With resumeAfterRestart off nothing starts a turn on its own after a restart; the list stays in the daemon log.
    tellLost: async (sessionId, text) => store.settings.get().resumeAfterRestart === false || (await actorFor(sessionId)?.notify(text)) !== undefined,
  })
  sessionObservers.push(restartResume.observe)
  /**
   * The queues the previous daemon's restart wait held come back held, like every restored queue; that hold was the wait's, not
   * the user's: after the interrupted turns are resumed (they go first), the messages of those sessions go on, in order. One meta
   * read at start; the module loads only when the previous stop held something.
   */
  async function releaseDrainHolds() {
    if (!store.meta.get("restart.held")) return
    const { takeHeld } = await import("./restart-drain")
    for (const sessionId of takeHeld(store.meta)) {
      if (stopped) return
      if (store.settings.get().resumeAfterRestart === false) continue
      if (!store.hasSession(sessionId as SessionId)) continue
      if (await actorFor(sessionId as SessionId)?.releaseRestoredHold()) logLine("info", `[DAEMON]: session ${sessionId}: the messages the restart held go on`)
    }
  }

  /** What runs in a session that a stop would kill: a tool call in flight, a compaction, Claude Code's background tasks, the session's background shells. */
  function runningWork(sessionId: SessionId, openTools: (events: SessionEvent[]) => string[]): string[] {
    const now = actors.get(sessionId)?.snapshot()
    const items: string[] = []
    if (now?.foreground === "compacting") items.push("compaction")
    if (now?.turnId && !now.stopping && now.openItems > 0) items.push(...openTools(lastTurnEvents(sessionId) ?? []))
    for (const task of engineTasks.get(sessionId) ?? []) items.push(`background ${/agent/i.test(task.kind) ? "agent" : "task"}: ${task.command || task.description || task.kind}`)
    for (const task of background.listAll(sessionId)) if (task.status === "running") items.push(`background shell: ${task.command}`)
    return items.map((item) => secrets.mask(sessionId, item))
  }
  /** What in a session's running turn waits for the user (an approval or question card): a stop cuts nothing there, the turn resumes. */
  function askingWork(sessionId: SessionId, turnWork: (events: SessionEvent[]) => { asking: string[] }): string[] {
    const now = actors.get(sessionId)?.snapshot()
    if (!now?.turnId || now.stopping || now.pendingRequests === 0) return []
    return turnWork(lastTurnEvents(sessionId) ?? []).asking.map((item) => secrets.mask(sessionId, item))
  }
  const sessionTitle = (sessionId: SessionId) => secrets.mask(sessionId, store.sessionInfo(sessionId)?.title ?? "")
  /** The wait of a forced restart (`daemon.shutdown` with `drainMs`); loaded by the first one. */
  let restartDrain: import("./restart-drain").RestartDrain | undefined
  async function loadRestartDrain() {
    if (restartDrain) return restartDrain
    const { createRestartDrain, openToolCalls, turnWork } = await import("./restart-drain")
    return restartDrain ??= createRestartDrain({
      sessions: () => actors.keys(),
      running: (sessionId) => runningWork(sessionId, openToolCalls),
      asking: (sessionId) => askingWork(sessionId, turnWork),
      title: sessionTitle,
      paused: (sessionId) => actors.get(sessionId)?.snapshot().paused === true,
      // Letting go of its own pause leaves a user cancel's hold in place.
      hold: (sessionId, on) => actors.get(sessionId)?.pause(on, true) ?? Promise.resolve(),
      // After the reply that started the wait is out; the stop interrupts the turns still open, for the next start to resume.
      stop: () => void setTimeout(() => void stop().then(() => options.onShutdown?.()), 10),
      now: () => clock.now(),
      log: logLine,
    })
  }

  /** A turn that was running when the previous daemon died is closed as interrupted, never re-run (FC-37, I15). */
  function recoverInterruptedTurns() {
    for (const { sessionId } of store.sessionsWithActiveTurn()) {
      // A copy of a hub chat: its turn runs (or ended) on the hub, and the hub's own end arrives with the next copy. An end written
      // here would take the seq the hub's next event needs and stop the copy for good.
      if (store.writeRefusal(sessionId, "turn.interrupted")) continue
      const events = lastTurnEvents(sessionId)
      const started = events?.[0]
      if (started?.type !== "turn.started") continue
      const openItems = new Set<string>()
      const openRequests = new Set<string>()
      const planRequests = new Set<string>()
      for (const event of events!) {
        if (event.type === "item.started") openItems.add(event.itemId)
        if (event.type === "item.completed") openItems.delete(event.itemId)
        if (event.type === "server.request" && !event.async) { openRequests.add(event.requestId); if (event.planReview) planRequests.add(event.requestId) }
        if (event.type === "server.request.resolved") openRequests.delete(event.requestId)
      }
      for (const requestId of openRequests) sessionSink.append({ type: "server.request.resolved", sessionId, requestId: requestId as never, resolution: "abandoned", ...(planRequests.has(requestId) ? { planReview: { kind: "plan_review", action: "close", reason: "Interrupted by restart" } } : {}) })
      for (const itemId of openItems) sessionSink.append({ type: "item.completed", sessionId, itemId: itemId as never, status: "interrupted" })
      // A shutdown that did not wait for the engine (it kept running past the stop) still recorded the turn: the cause stays on the event.
      const shutdown = store.resumes.get(sessionId)?.turnId === started.turnId
      sessionSink.append({ type: "turn.interrupted", sessionId, turnId: started.turnId, reason: "restart", ...(shutdown ? { cause: "daemon_shutdown" as const } : {}) })
      sessionSink.append({ type: "foreground.state", sessionId, state: store.queueOf(sessionId).length > 0 ? "queued" : "idle" })
      // Only a daemon that ended without stopping (a kill, a crash, the process hosting it gone) leaves a turn open.
      logLine("warn", `[DAEMON]: session ${sessionId} had a turn running when the previous daemon ended without stopping; marked interrupted`)
    }
  }
  recoverInterruptedTurns()
  endOrphanedAgents()
  for (const task of store.tasks.unsettled(["interrupted"])) if (task.background && task.state === "interrupted" && ["queued", "working", "needs_input"].includes(store.sessionBackground.get(task.taskId)?.state ?? "")) sessionBackground.register(task.taskId, { state: "stopped", summary: task.result.slice(0, 4000) })
  ownerWake.schedule()
  continuity.recover()
  // Armed at the end of start, after every service below exists: start awaits lazy modules, and a resumed turn must not run first.
  let resumeTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * Loops: each run is a normal message in the loop's root session, submitted as the daemon's own
   * client, so the session actor keeps all its guarantees. Started after crash recovery so an
   * interrupted run is closed as interrupted.
   */
  const loopClientId = ids("client")
  const lazyLoops = createLazyLoops(async () => {
    const { createLoopService, runNotice } = configuredLoops ?? await import("@mendcode/loops")
    const service = createLoopService({
      store: store.loops,
      clock,
      ids,
      createSession: ({ directory, title, readOnly, permission, agent, loopId }) => {
        const id = ids("session")
        store.createSession({ id, directory, title })
        store.meta.set(`session.title.manual:${id}`, "true")
        // Each run and audit of a loop made in a limited turn has the limits the loop was created under.
        if (loopId) toolInheritance.stampFromLoop(id, loopId, lazyLoops.service?.get(loopId as never)?.runs)
        // A bot's schedule runs as that bot (its memory, skills and digest apply).
        if (agent) store.setSessionAgent(id, agent)
        announceSession(id, directory)
        const actor = actorFor(id)
        // The mailbox keeps order: plan mode is set before the audit prompt that follows is handled.
        // A loop's own session has the mode it inherited from its creator, else the user's default for new sessions.
        const mode = readOnly ? "plan" : permission ?? defaultPermissionFor(store.settings.get(), directory)
        if (mode && mode !== "ask") void actor?.handle({ id: ids("command"), clientId: loopClientId, type: "session.permission.set", sessionId: id, mode })
        return id
      },
      runCheck: runLoopCheck,
      fingerprint: workspaceFingerprint,
      // Worktree loops: each run gets its own git worktree under the data dir, never inside the user's checkout.
      worktree: createGitWorktrees({ root: path.join(options.dir, "loop-worktrees") }),
      submit: async ({ sessionId, text }) => {
        const actor = actorFor(sessionId)
        if (!actor) return { error: "loop session no longer exists" }
        const swapped = captured(sessionId, text)
        if ("ok" in swapped) return { error: swapped.message }
        const result = await actor.handle({ id: ids("command"), clientId: loopClientId, type: "user.submit", sessionId, text: swapped.text, attachments: [] })
        return result.ok ? { queueId: result.result?.queueId as QueueId } : { error: result.message }
      },
      // A hung auditor is cancelled by its exact turn (explicit target, FC-09/10).
      cancelTurn: ({ sessionId, turnId }) => actorFor(sessionId)?.handle({ id: ids("command"), clientId: loopClientId, type: "turn.cancel", sessionId, turnId }),
      onChange: (loop) => void globalSink.append({ type: "loop.changed", loop }),
      // One short notice per run in the session that created the loop: one card per loop in the transcript (a `session.orchestration` event, replaced while unread), no turn and no model call; the model reads it with the user's next message.
      notify: ({ loop, run }) => {
        const creator = loop.creatorSessionId
        if (!creator || !store.hasSession(creator)) return
        const text = secrets.mask(creator, runNotice(loop, run))
        const waiting = loopNotes.get(creator) ?? new Map<string, LoopNote>()
        const earlier = waiting.get(loop.loopId)
        const runs = (earlier?.runs ?? 0) + 1
        // One card per loop in the transcript (keyed by the loop); a notice nobody read yet is replaced, not stacked.
        const card = sessionSink.append({ type: "session.orchestration", sessionId: creator, groupId: `loop:${loop.loopId}`.slice(0, 64), text: runs > 1 ? `${text} · ${runs} runs` : text })
        if (earlier) store.dropSupersededCard(creator, earlier.seq)
        waiting.set(loop.loopId, { text, runs, seq: card.seq })
        for (const oldest of [...waiting.keys()].slice(0, Math.max(0, waiting.size - LOOP_NOTES_MAX))) waiting.delete(oldest)
        loopNotes.set(creator, waiting)
      },
    })
    return service
  }, !options.dev)
  const loops = lazyLoops.service
  sessionObservers.push(loops.observe)
  if (configuredLoops) await lazyLoops.load()

  /** Creates and edits share the input checks and the worktree's git checkout requirement. */
  async function loopProblem(input: CreateLoopInput): Promise<string | undefined> {
    const { checkProblems, createProblems } = await import("@mendcode/loops")
    const problems = [...checkProblems(input.checks ?? []), ...(createProblems(input) ? [createProblems(input)!] : [])]
    if (problems.length) return problems[0]!
    if (input.workspace === "worktree" && !(await isGitCheckout(input.directory))) return `${input.directory} is not a git checkout, so its runs cannot use worktrees`
    return undefined
  }

  /** What a command sent by a remote client or an authenticated peer adds to whatever it starts: the exclusions its own turns have. The machine's own user adds none. */
  const peerLimits = (connection: Connection): ToolLimits | undefined => (connection.remoteAddress || connection.peer) && !directLocalPeer(connection) ? { excludeTools: [...remoteTurnOptions().excludeTools!] } : undefined
  const peerName = (connection: Connection) => connection.peer?.name ?? "a remote client"

  /** A chat a session's own shell starts holds the limits of the turn that ran the shell: it is not a way out of them. */
  const startedByAgent = (origin: AgentOrigin, id: SessionId) => {
    agentGate.started(origin, id)
    if (origin.sessionId) toolInheritance.restrict(id, toolInheritance.carried(origin.sessionId as SessionId))
  }
  /** A chat another one opens is put where that one stands, before anyone hears of it: one tucked away does not fill the list with what it starts. */
  const openedFrom = async (launcher: string | undefined, id: SessionId) => {
    if (launcher && isAway(launcher as SessionId)) (await loadPlaces()).inherit(id, launcher as SessionId)
  }

  async function createLoop(input: CreateLoopInput, added?: ToolLimits, by?: string): Promise<{ ok: true; loop: ReturnType<typeof loops.create> } | { ok: false; message: string }> {
    const problem = await loopProblem(input)
    if (problem) return { ok: false, message: problem }
    // The loop starts with its creator's permission mode and never has more than it: a creator in full access makes a full-access loop.
    const creatorMode = input.creatorSessionId && store.hasSession(input.creatorSessionId) ? livePermission(input.creatorSessionId) : undefined
    const permission = creatorMode ? capPermission(input.permission ?? creatorMode, creatorMode) : input.permission
    const loop = (await lazyLoops.load()).create({ ...input, ...(permission ? { permission } : {}) })
    // A loop made in a limited turn (a peer's, a scripted run's) runs, reports and audits with those limits, every time and after a restart. Stamped before any run starts.
    const limits = mergeToolLimits(input.creatorSessionId && store.hasSession(input.creatorSessionId) ? toolInheritance.carried(input.creatorSessionId) : undefined, added)
    toolInheritance.stampLoop(loop.loopId, limits)
    if (limits) toolInheritance.stamp(loop.sessionId, limits)
    // Shown in /loops, so nobody wonders why its runs lack tools.
    const marked = limits && by ? (await lazyLoops.load()).mark(loop.loopId, `limited: created from ${by}`) : undefined
    return { ok: true, loop: marked ?? loop }
  }

  /** What a loop's session may read without asking: anything when its creator is in full access, else the creator's extra directories and external-directory grants, plus the paths declared at creation. */
  function loopInheritedReads(sessionId: SessionId): { all: boolean; roots: string[] } | undefined {
    const loop = loops.forSession(sessionId)
    if (!loop) return undefined
    const roots = [...declaredRoots(loop.reads)]
    const starter = starterReads(loop.creatorSessionId)
    if (starter?.all) return { all: true, roots }
    roots.push(...(starter?.roots ?? []))
    return roots.length ? { all: false, roots } : undefined
  }
  /** What a session could read without asking: anything in full access, else its extra directories and external-directory grants. */
  function starterReads(starter: SessionId | undefined): { all: boolean; roots: string[] } | undefined {
    if (!starter || !store.hasSession(starter)) return undefined
    if (livePermission(starter) === "full") return { all: true, roots: [] }
    return { all: false, roots: [...declaredRoots(store.settings.get().additionalDirectories, runLimits.get(starter)?.addDirs), ...grants.list(starter).filter((grant) => grant.rulePermission === "external_directory" && grant.pattern).map((grant) => grant.pattern!.replace(/\/\*$/, ""))] }
  }

  /** Workflows: the host loads its package only when a workflow command arrives or a run is still live. */
  const workflowClientId = ids("client")
  const workflowRouter = createWorkflowRouter({ dir: options.dir, catalog, crossEngine: () => options.safeMode ? "cross-engine agents are off in safe mode" : store.settings.get().tier !== "full" || !featureOn(store.settings.get(), "subagents") ? "an agent on another engine needs the full tier" : undefined, roles: (directory) => rolesFor(store.settings.get(), directory), sessionModel: (run) => run.originSessionId ? store.sessionModel(run.originSessionId) : undefined, agent: (directory, name) => agents.port().subagents(directory).find((agent) => agent.name === name) })
  const automationLedger = createAutomationLedgerHost(store)
  const workflows = lazyWorkflows({
    store: store.workflows,
    definitions: store.workflowDefinitions,
    clock,
    ids,
    layersFor,
    limitedBy: (root) => toolInheritance.limitedBy(root),
    // The workflow tools of a limited turn: what they start and retry holds that turn's limits.
    limitsFor: (sessionId) => { const limits = toolInheritance.carried(sessionId); return noToolLimits(limits) ? undefined : { start: (root) => toolInheritance.restrict(root, limits, "a limited chat"), touch: (id) => toolInheritance.touch(id, limits, "a limited chat") } },
    dataDir: options.dir,
    journal: store.workflowJournal,
    merge: createWorkflowMerge({ dir: options.dir }),
    userMessages: (sessionId, query) => store.userMessages(sessionId as SessionId, query),
    isTrusted: (directory) => {
      const canonical = canonicalDir(directory)
      return (store.settings.get().trustedToolDirs ?? []).some((trusted) => trusted === canonical || canonicalDir(trusted) === canonical)
    },
    defaultPermission: (directory) => defaultPermissionFor(store.settings.get(), directory),
    size: () => store.settings.get().workflows?.size,
    sessionPermission: (sessionId) => store.hasSession(sessionId) ? livePermission(sessionId) : undefined,
    prepareTask: workflowRouter.prepare,
    routingProblems: workflowRouter.problems,
    validateAgent: workflowRouter.agentProblem,
    createSession: ({ directory, title, parentId, readOnly, permission, model, agent }) => {
      const id = ids("session")
      store.createSession({ id, directory, title, ...(parentId ? { parentId } : {}) })
      // A workflow started in a limited turn (a peer's, a scripted run's) holds those limits in every agent and audit, through retries and restarts.
      if (parentId) toolInheritance.stamp(id, toolInheritance.carried(parentId))
      if (model) store.setSessionModel(id, model)
      if (agent) store.setSessionAgent(id, agent)
      announceSession(id, directory, parentId)
      const mode = readOnly ? "plan" : permission
      if (mode && mode !== "ask") void actorFor(id)?.handle({ id: ids("command"), clientId: workflowClientId, type: "session.permission.set", sessionId: id, mode })
      return id
    },
    submit: async ({ sessionId, text }) => {
      const actor = actorFor(sessionId)
      if (!actor) return { error: "workflow session no longer exists" }
      const swapped = captured(sessionId, text)
      if ("ok" in swapped) return { error: swapped.message }
      const result = await actor.handle({ id: ids("command"), clientId: workflowClientId, type: "user.submit", sessionId, text: swapped.text, attachments: [] })
      return result.ok ? { queueId: result.result?.queueId as QueueId } : { error: result.message }
    },
    cancelTurn: ({ sessionId, turnId }) => actorFor(sessionId)?.handle({ id: ids("command"), clientId: workflowClientId, type: "turn.cancel", sessionId, turnId }),
    deleteSession: (sessionId) => removeSession(sessionId) !== "busy",
    runCheck: runLoopCheck,
    fingerprint: workspaceFingerprint,
    ledger: (workflowId, category, query) => (store.automationLedger.known("workflow", workflowId) ? store.automationLedger.page("workflow", workflowId, category, query) : undefined),
    emit: (event) => void globalSink.append(event),
    notifyOrigin: (sessionId, text) => { if (store.hasSession(sessionId)) void actorFor(sessionId)?.notify(secrets.mask(sessionId, text), undefined, false, "steer") },
    // From the starting chat, after the user approved there: only a tool approval, never an answer, and never a command that runs as admin (a terminal of the machine only).
    answerRequest: async ({ sessionId, requestId, decision }) => {
      const open = store.pendingRequestsOf(sessionId).filter((request) => !request.async)
      const request = requestId ? open.find((entry) => entry.requestId === requestId) : decision.kind === "deny" ? open[0] : undefined
      if (!request) return { ok: false, message: "the task no longer waits for an approval" }
      if (request.kind !== "approval" || request.planReview) return { ok: false, message: "the task asks a question or a plan review: the user answers it in its session (/workflows, enter on the task)" }
      if (decision.kind === "approve" && request.tool === ADMIN_SHELL_TOOL) return { ok: false, message: "a command that runs as admin is approved only in a terminal on the machine that runs MendCode" }
      const actor = actorFor(sessionId)
      if (!actor) return { ok: false, message: "the task's session is not available" }
      const result = await actor.handle({ id: ids("command"), clientId: workflowClientId, type: "request.resolve", sessionId, requestId: request.requestId, decision })
      return result.ok ? { ok: true, answered: `${request.tool ? `${request.tool} · ` : ""}${request.title}` } : { ok: false, message: result.message }
    },
  })
  sessionObservers.push(workflows.observe)
  function workflowContext(sessionId: SessionId) {
    if (!workflows.loaded()) return undefined
    let owner: SessionId | undefined = sessionId
    for (let depth = 1; owner && depth <= 10; depth++) {
      const workflow = workflows.execution(owner)
      if (workflow) return { owner, depth, workflow }
      owner = (store.sessionInfo(owner)?.parentId ?? undefined) as SessionId | undefined
    }
    return undefined
  }
  sessionObservers.push((event) => {
    if (event.type !== "usage.recorded") return
    const context = workflowContext(event.sessionId)
    if (context && context.owner !== event.sessionId) workflows.recordUsage(context.owner, event)
  })

  /**
   * Compaction while idle, before the provider's prompt cache expires (docs/compaction.md). Any session this daemon holds that
   * meets the conditions, with or without a terminal attached. "Idle" is what eviction means by it (no turn, nothing queued, not
   * paused), plus nothing a turn is about to be started for: a pending request, a background task or a child task still running.
   */
  // The user's own tariff first (budgets.prices, by catalog id), then the public list price.
  const modelPrice = (provider: string, model: string) => {
    const prices = store.settings.get().budgets?.prices ?? {}
    return prices[`${provider}:${model}`] ?? prices[model] ?? options.listPrice?.(provider, model)
  }
  const providerType = (id: string) => options.providers?.list(true).find((provider) => provider.id === id)?.type
  /** A chat's figures read all its events and its sub-agents': a long one (140,000 events, 1.5 s) is read beside the daemon. */
  async function statsOf(sessionId: SessionId): Promise<SessionStats | undefined> {
    const long = (store.lastSeq(sessionId) ?? 0) > STATS_HERE_EVENTS || store.sessionChildIndex()(sessionId).length > 0
    if (!long || !hostsReports(store)) return store.sessionStats.get(sessionId, clock.now())
    return await hostedReport<SessionStats | null>({ kind: "stats", dir: options.dir, now: clock.now(), sessionId }) ?? undefined
  }
  const usageWaste = createUsageWaste({
    store,
    ...(options.defaultDirectory ? { defaultDirectory: options.defaultDirectory } : {}),
    now: () => clock.now(),
    settings: () => store.settings.get(),
    price: modelPrice,
    providerType,
    feature: (id) => featureOn(store.settings.get(), id, { safeMode: options.safeMode }),
  })
  const idleCompaction = createIdleCompaction({
    clock,
    enabled: () => featureOn(store.settings.get(), "idle_compact", { safeMode: options.safeMode }),
    settings: () => store.settings.get(),
    provider: (id) => options.providers?.list(true).find((provider) => provider.id === id),
    packs: (sessionId) => engineTakesSteer(sessionId),
    child: (sessionId) => store.tasks.get(sessionId) !== undefined || workflowContext(sessionId) !== undefined,
    // Read when a timer fires or the status is asked, after start has set sync up (it is declared further down).
    elsewhere: (sessionId) => syncHubOf?.(sessionId) !== undefined,
    idle: sessionIdle,
    history: ({ provider, ttl }) => store.usageCalls.cacheSamples({ provider, ttl: ttl === "1h" ? "1h" : null, since: clock.now() - CACHE_SAMPLE_WINDOW_MS, minPrompt: CACHE_SAMPLE_MIN_PROMPT_TOKENS, limit: CACHE_SAMPLES_MAX }),
    compact: async (sessionId) => (await actorFor(sessionId)?.compactIdle()) ?? false,
  })
  sessionObservers.push(idleCompaction.observe)
  /** No running turn, nothing queued, not paused, no pending approval or question, no running background or child task. */
  function sessionIdle(sessionId: SessionId) {
    const snapshot = actors.get(sessionId)?.snapshot()
    if (snapshot ? snapshot.turnId !== undefined || snapshot.queue.length > 0 || snapshot.paused : store.queueOf(sessionId).length > 0) return false
    if (live.has(sessionId) || store.pendingRequestsOf(sessionId).length > 0) return false
    if (background.listAll(sessionId).some((task) => task.status === "running")) return false
    return !tasks.list(sessionId).some((task) => task.state === "queued" || task.state === "running" || task.state === "needs_input")
  }
  /** Compaction ahead (`compaction-ahead-host.ts`): loaded when the engine first reports a summary written ahead. */
  let aheadHost: Promise<import("./compaction-ahead-host").AheadHost> | undefined
  let aheadHostReady: import("./compaction-ahead-host").AheadHost | undefined
  function aheadChanged(sessionId: SessionId, state: "writing" | "ready" | "none", reason?: import("@mendcode/protocol").AheadDiscardReason) {
    aheadHost ??= import("./compaction-ahead-host").then(({ createAheadHost }) => {
      const host = createAheadHost({
        now: () => clock.now(),
        settings: () => store.settings.get(),
        idle: sessionIdle,
        compact: async (id) => (await actorFor(id)?.compactIdle()) ?? false,
        // The local clients that show the session.
        announce: (event) => { for (const connection of connections) if (event.type === "compaction.ahead" && connection.subscriptions.has(event.sessionId) && !connection.remoteAddress && !connection.peer) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event }) },
      })
      sessionObservers.push(host.observe)
      return (aheadHostReady = host)
    })
    void aheadHost.then((host) => host.changed(sessionId, state, reason))
  }
  const runWorkflowTurn = engine.runTurn.bind(engine)
  const routedWorkflowInput = (input: Parameters<typeof engine.runTurn>[0]) => {
    const context = workflowContext(input.sessionId)
    if (!context) return input
    const { workflow, depth } = context
    const { execution } = workflow
    const restricted = { ...workflow, reserveChild: () => execution.budget?.maxDepth !== undefined && depth >= execution.budget.maxDepth ? false : workflow.reserveChild() }
    return { ...input, workflow: restricted, selection: { ...input.selection, ...(execution.model ? { model: execution.model } : {}), ...(execution.agent && depth === 1 ? { agent: execution.agent } : {}) }, permissionMode: () => execution.readOnly ? "plan" as const : capPermission(input.permissionMode(), execution.permission) }
  }
  /** An internal run in plan mode only to stay read-only (the engines then send it no plan note). */
  const readOnlyRun = (sessionId: SessionId) => reviewSessions.isReview(sessionId) && !reviewSessions.isEditor(sessionId) || loops.reportOnlySession(sessionId) || workflowContext(sessionId)?.workflow.execution.readOnly === true || asideReads(sessionId) || compoundCalls.get(sessionId)?.critic === true
  /** What the buttons and the tool of a draft work with; their code loads with the first of them (blueprint-commands.ts). */
  const blueprintDeps: import("./blueprint-commands").BlueprintDeps = {
    store, open: openBlueprint, on: blueprintsOn, allowed: blueprintChat, canSave: canSaveDraft, start: startBlueprint, setMode, permission: livePermission, actorFor: (sessionId) => actorFor(sessionId),
    mask: (sessionId, text) => secrets.mask(sessionId, text),
  }
  const markedRun = <T extends { sessionId: SessionId }>(input: T): T => readOnlyRun(input.sessionId) ? { ...input, readOnlyRun: true } : openBlueprint(input.sessionId) ? { ...input, readOnlyRun: true, strictReadOnly: true } : input
  /** What the user typed asks to think an idea through: the draft opens as the turn starts, so the first answer already only reads. */
  const asksBlueprint = (input: import("@mendcode/kernel").TurnInput) => input.authority?.synthetic !== true && blueprintRequest(input.authority?.text ?? input.text) && !openBlueprint(input.sessionId) && blueprintChat(input.sessionId) && canSaveDraft(input.sessionId, input.selection)
  /** A draft closed while an answer ran: its access comes back now, unless the mode was changed meanwhile (the record went with it). */
  const finishClose = async (sessionId: SessionId) => {
    const draft = readOpenDraft(store.meta.get(blueprintKey(sessionId)))
    if (!draft?.closing) return
    const previous = PermissionMode.safeParse(draft.previous)
    // The record goes after the mode: if the change fails, the next turn tries again instead of leaving the chat in plan mode.
    try {
      if (livePermission(sessionId) === "plan") await setMode(sessionId, previous.success ? previous.data : "ask")
      store.meta.delete(blueprintKey(sessionId))
    } catch (error) { logLine("warn", `[DAEMON]: session ${sessionId}: ${String(error).slice(0, 200)}`) }
  }
  engine.runTurn = async (input) => {
    await finishClose(input.sessionId)
    // A record left behind (settings changed while MendCode was not running) does not bring a draft back in the middle of a chat.
    const left = openBlueprint(input.sessionId) ? undefined : store.meta.get(blueprintKey(input.sessionId))
    if (left && !readOpenDraft(left)?.closing) store.meta.delete(blueprintKey(input.sessionId))
    if (asksBlueprint(input)) await startBlueprint(input.sessionId)
    return runWorkflowTurn(markedRun(routedWorkflowInput(input))).finally(() => { toolInheritance.endTurn(input.sessionId); return finishClose(input.sessionId) })
  }
  if (engine.runShell) {
    const runWorkflowShell = engine.runShell.bind(engine)
    engine.runShell = (input) => runWorkflowShell(markedRun(routedWorkflowInput(input))).finally(() => finishClose(input.sessionId))
  }

  const compoundClientId = ids("client")
  let compound: Promise<ReturnType<typeof createCompoundHost>> | undefined
  const getCompound = () => (compound ??= import("./compound").then(({ createCompoundHost }) => createCompoundHost({
    ...options.compoundHost,
    dir: options.dir, catalog, supported: options.info?.engine === "native",
    roles: (directory) => rolesFor(store.settings.get(), directory),
    createSession: (directory, title, origin) => {
      const id = ids("session")
      store.createSession({ id, directory, title, ...(origin ? { parentId: origin } : {}) })
      announceSession(id, directory, origin)
      return id
    },
    cancel: (sessionId) => { const turnId = actors.get(sessionId)?.snapshot().turnId; if (turnId) void actorFor(sessionId)?.handle({ id: ids("command"), clientId: compoundClientId, type: "turn.cancel", sessionId, turnId }) },
    execute: async ({ sessionId, prompt, permission, call, signal }) => {
      compoundCalls.set(sessionId, call)
      store.setSessionModel(sessionId, call.choice)
      const actor = actorFor(sessionId)!
      await actor.handle({ id: ids("command"), clientId: compoundClientId, type: "session.permission.set", sessionId, mode: call.critic ? "plan" : permission })
      const safe = captured(sessionId, prompt)
      if ("ok" in safe) return { state: "blocked", text: "", reason: safe.message }
      let answer = ""
      let denied = false
      const items = new Set<string>()
      let finish: (result: { state: "completed" | "failed" | "blocked"; text: string; reason?: string }) => void = () => {}
      const completion = new Promise<{ state: "completed" | "failed" | "blocked"; text: string; reason?: string }>((resolve) => { finish = resolve })
      const observe = (event: SessionEvent) => {
        if (event.sessionId !== sessionId) return
        if (event.type === "item.started" && event.kind === "agent_message") items.add(event.itemId)
        if (event.type === "item.completed" && items.has(event.itemId)) answer = event.text ?? ""
        if (event.type === "server.request.resolved" && event.resolution === "denied") denied = true
        if (event.type === "turn.completed") finish({ state: denied || signal.aborted ? "blocked" : "completed", text: answer, ...(denied ? { reason: "User denied a required tool" } : {}) })
        if (event.type === "turn.failed") finish({ state: "failed", text: answer, reason: event.error.message })
        if (event.type === "turn.cancelled" || event.type === "turn.interrupted") finish({ state: "blocked", text: answer, reason: "Turn cancelled or interrupted" })
      }
      const aborted = () => {
        const turnId = actors.get(sessionId)?.snapshot().turnId
        if (turnId) void actor.handle({ id: ids("command"), clientId: compoundClientId, type: "turn.cancel", sessionId, turnId })
        finish({ state: "blocked", text: answer, reason: "Compound runtime limit or cancellation" })
      }
      sessionObservers.push(observe)
      signal.addEventListener("abort", aborted, { once: true })
      try {
        if (signal.aborted) return { state: "blocked", text: "", reason: "Cancelled" }
        const reply = await actor.handle({ id: ids("command"), clientId: compoundClientId, type: "user.submit", sessionId, text: safe.text, attachments: [] })
        if (!reply.ok) return { state: "blocked", text: "", reason: reply.message }
        return await completion
      } finally {
        signal.removeEventListener("abort", aborted)
        sessionObservers.splice(sessionObservers.indexOf(observe), 1)
        compoundCalls.delete(sessionId)
      }
    },
  })))

  /** The tasks a stop of `sessionId` reaches. The agent gate asks for the same list before letting a session's shell stop it. */
  function stopTargets(sessionId: SessionId) {
    const branch = store.tasks.get(sessionId)
    return activeDescendants(sessionId, () => {
      const rows = store.tasks.unsettled(["queued", "running", "needs_input"])
      rows.push(...store.tasks.stopCandidates(removalPrefix, [...waitingTasks.keys()]))
      return rows
    }, undefined, branch ? { rootId: branch.rootId, read: (ids) => store.tasks.ancestors(ids, sessionId, branch.rootId) } : undefined)
  }

  /**
   * Agent control. pause/resume flip the actor's pause flag (the running turn is never cut); stop cancels the running
   * turn and every running child task, which also holds the queue like a user cancel. Authority is the caller's: this runs
   * for a local client or a full-access peer (as turn.cancel does) and, for session-to-session requests, only after the
   * target session approved the command.
   */
  async function controlSession(sessionId: SessionId, action: "pause" | "resume" | "stop") {
    const actor = actorFor(sessionId)
    if (!actor) throw new Error("Unknown session")
    if (action !== "stop") {
      if (action === "pause") restartDrain?.userPaused(sessionId)
      const paused = await actor.pause(action === "pause")
      if (!paused) goals.resumed(sessionId)
      return { paused, cancelledTurn: false, cancelledChildren: 0 }
    }
    const branch = store.tasks.get(sessionId)
    const descendants = stopTargets(sessionId)
      .map((task) => ({ task, actor: actors.get(task.taskId), turnId: actors.get(task.taskId)?.snapshot().turnId })).reverse()
    const turnId = actor.snapshot().turnId
    if (branch && (branch.state === "queued" || branch.state === "cancelled" || waitingTasks.get(sessionId)?.generation === branch.generation)) descendants.push({ task: branch, actor, turnId: undefined })
    let cancelledChildren = 0
    let cancelledTurn = false
    let failure: unknown
    const removals: Promise<void>[] = []
    const cancellations = descendants.map(async (child) => {
      try {
        const current = store.tasks.get(child.task.taskId)
        if (!current || current.generation !== child.task.generation) return
        const delivery = waitingTasks.get(current.taskId)
        const pending = delivery?.generation === current.generation ? delivery : undefined
        const mark = pending ? () => store.meta.set(removalKey(current.taskId, pending.queueId), pending.queueId) : undefined
        const cancelled = current.state === "queued" && tasks.cancelQueued(current.taskId, current.generation, mark)
        if (cancelled) cancelledChildren += current.taskId === sessionId ? 0 : 1
        const saved = ["queued", "running", "needs_input"].includes(current.state) ? [] : cancelledDeliveries(current.taskId).map((id) => QueueId.parse(id))
        if (pending && saved.includes(pending.queueId) === false) {
          if (cancelled === false) mark?.()
          saved.push(pending.queueId)
        }
        for (const queueId of saved) {
          if (child.actor && pending?.submitting && queueId === pending.queueId) continue
          removals.push(removeDelivery(child.actor, current.taskId, queueId).catch((error) => { failure ??= error }))
        }
        if (child.turnId && child.actor) {
          const result = await child.actor.handle({ id: ids("command"), clientId: taskClientId, type: "turn.cancel", sessionId: child.task.taskId, turnId: child.turnId })
          if (result.ok) {
            if (cancelled || result.result?.alreadyStopping) return
            cancelledChildren++
          } else if (result.code === "target_mismatch") return
          else {
            const latest = result.code === "unknown_session" ? store.tasks.get(child.task.taskId) : undefined
            if (!latest || latest.generation !== child.task.generation || ["queued", "running", "needs_input"].includes(latest.state)) throw new Error(result.message)
          }
        }
      } catch (error) { failure ??= error }
    })
    await Promise.all([...cancellations, ...removals])
    try {
      if (turnId) {
        const result = await actor.handle({ id: ids("command"), clientId: taskClientId, type: "turn.cancel", sessionId, turnId })
        if (result.ok) cancelledTurn = !result.result?.alreadyStopping
        else if (result.code !== "target_mismatch") throw new Error(result.message)
      }
    } catch (error) { failure ??= error }
    if (failure) throw failure
    return { paused: actor.snapshot().paused, cancelledTurn, cancelledChildren }
  }

  const agentCommands = createAgentCommands({
    read: (queueId) => threads.consumed(queueId),
    store, clock,
    unfinished: (target) => {
      void import("./needs-you").then(({ inbox }) => {
        if (!store.hasSession(target)) return
        inbox(store.meta, (sessionId) => { globalSink.append({ type: "session.background.changed", sessionId }) }, (id) => store.hasSession(id))
          .add(target, "This chat left its assigned work unfinished with a question. Open it to answer.", undefined, clock.now())
      }).catch(() => undefined)
    },
    control: controlSession,
    id: () => ids("command"),
    changed: (sourceSessionId, targetSessionId) => { globalSink.append({ type: "agent-commands.changed", sourceSessionId, targetSessionId }) },
    mask: (sessionId, text) => {
      const safe = captured(sessionId, text)
      if ("ok" in safe) throw new Error(safe.message)
      return safe.text
    },
    notify: noticeToOwner,
    submit: async (sessionId, text) => {
      const remote = await submitToOwner(sessionId, text)
      if (remote.held) return remote.queueId
      const result = await actorFor(sessionId)?.handle({ id: ids("command"), clientId: ids("client"), type: "user.submit", sessionId, text, attachments: [] })
      return result?.ok ? result.result?.queueId as QueueId : undefined
    },
  })
  /**
   * A chat another machine owns (session sync) takes a message only there: writing it here throws `SessionOwnedElsewhere`
   * outside any reply and stops the daemon. Such a message goes to the owner the way a prompt typed in that chat does.
   */
  async function submitToOwner(sessionId: SessionId, text: string): Promise<{ held: false } | { held: true; queueId: QueueId | undefined }> {
    const refusal = syncGuard?.(sessionId, "queue.added")
    if (!refusal) return { held: false }
    const command = { id: ids("command"), clientId: ids("client"), type: "user.submit" as const, sessionId, text, attachments: [] }
    const forward = syncRoute?.(command)
    if (!forward) throw new Error(refusal)
    const done = await forward(command)
    if (!done.ok) throw new Error(`${refusal} (${done.message.replace(/^\[SYNC\]: /, "")})`)
    return { held: true, queueId: done.result?.queueId as QueueId | undefined }
  }
  /**
   * A notice (a session's message, or the answer to one) for a session here, or for a chat another machine owns: there it is queued as a
   * notice too, so it neither ends a cancel the user made nor interrupts a running turn, as `notify` does here. Without `delivery` the
   * session's queue policy decides when it is read; a chat's assignment (`queueId`) always gets a turn of its own.
   */
  async function noticeToOwner(sessionId: SessionId, text: string, delivery?: "queue" | "steer", oneWay?: true, queueId?: QueueId): Promise<QueueId | undefined> {
    const refusal = syncGuard?.(sessionId, "queue.added")
    const when = delivery ?? (queueId ? "queue" : undefined)
    if (!refusal) return oneWay ? actorFor(sessionId)?.peerReply(text) : actorFor(sessionId)?.notify(text, queueId, false, when)
    const sent = syncNotice?.(sessionId, text, oneWay ? "queue" : when)
    if (!sent) throw new Error(refusal)
    try { return await sent } catch (error) { throw new Error(`${refusal} (${(error instanceof Error ? error.message : String(error)).replace(/^\[SYNC\]: /, "")})`) }
  }
  sessionObservers.push(agentCommands.observe)
  // A message to a chat the hub owns is answered there: its turn start and end come back as copied events, and the sender's notice and waiting count follow them.
  // The queue change is left out: a copied batch may cut between the removal of an entry and the turn it started.
  mirrorObservers.push((event) => { if (event.type !== "queue.changed") agentCommands.observe(event) })
  agentCommands.recover()

  /** A session opens another in a different project's folder (`threads start`, docs/peers.md): that folder's own mode, never above the opener's. */
  const sessionStarter = createSessionStarter({
    store,
    home: homedir(),
    safeMode: options.safeMode,
    id: () => ids("session"),
    permissionOf: (sessionId) => livePermission(sessionId),
    chooseModel: async ({ from, model, effort }) => {
      if (store.meta.get(`session.local-tools.restricted:${from}`) === "true") return { ok: false, message: "choosing a model for a new chat is local only" }
      const known = options.models
      if (!known) return { ok: false, message: "this engine chooses its own model" }
      const choice: ModelChoice = { model, ...(effort ? { effort: effort as ModelChoice["effort"] } : {}) }
      let problem = invalidChoice(choice, known)
      if (problem?.startsWith("unknown model") && known.discover) { await known.discover(); problem = invalidChoice(choice, known) }
      return problem ? { ok: false, message: problem } : { ok: true, choice: { ...choice, model: catalogModel(known, model)?.id ?? model } }
    },
    setModel: (sessionId, choice) => {
      store.setSessionModel(sessionId, choice)
      store.meta.set(pickedModelKey(sessionId), "1")
    },
    agentFor: (directory) => {
      const settings = store.settings.get()
      const configured = settings.projectConfig?.[canonicalDir(directory)]?.defaultAgent ?? settings.defaultAgent
      try { return configured && !agents.selectable(directory, configured) ? configured : agents.defaultName(directory) } catch { return undefined }
    },
    opened: async ({ sessionId, directory, mode, from }) => {
      sessionSharing.created(sessionId)
      await openedFrom(from, sessionId)
      announceSession(sessionId, directory)
      publishActivity(sessionId, "idle", true)
      const actor = actorFor(sessionId)
      if (actor && mode !== "ask") await actor.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId, mode })
    },
  })

  const assignments = threadAssignments({
    starter: sessionStarter, info: (id) => store.sessionInfo(id), mode: livePermission, now: () => clock.now(), queueId: () => ids("queue"),
    trusted: (directory) => (store.settings.get().trustedToolDirs ?? []).includes(canonicalDir(directory)),
  })
  sessionObservers.push((event) => {
    if (["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted", "session.permission"].includes(event.type)) assignments.end(event.sessionId)
  })
  /** Messages between the sessions of one project (`sessions`, `tell`); answers return to the sender as notices. */
  const peers = createPeers({
    clock,
    stats: async (sessionId) => { const stats = await statsOf(sessionId); return stats ? sessionStatsText(stats) : undefined },
    // Another session's conversation stays on this machine: a turn a remote or peer client started reads none, as with `threads`.
    read: (from, sessionId, cursor) => {
      if (store.meta.get(`session.local-tools.restricted:${from}`) === "true") return { ok: false, message: "reading another session is local only" }
      const page = history.read({ sessionId, cursor })
      return page.ok ? { ok: true, output: page.result.text, ...(page.result.next ? { next: page.result.next } : {}) } : { ok: false, message: page.message.replace(/^\[DAEMON\]: /, "") }
    },
    // Plan files follow the rules of reading a session: this project's by default, others by scope or exact id, and local only.
    plans: (from, where) => {
      if (store.meta.get(`session.local-tools.restricted:${from}`) === "true") return { ok: false, message: "reading plans is local only" }
      const own = store.sessionDirectory(from)
      const found = planFiles.list(where?.scope === "all" ? { all: true } : { directory: where?.directory ?? own })
      return { ok: true, output: found.length ? planListLines(found, clock.now(), planFiles.list({ all: true }).map((plan) => plan.id)).join("\n") : "No plan files.", count: found.length }
    },
    readPlan: (from, id) => {
      if (store.meta.get(`session.local-tools.restricted:${from}`) === "true") return { ok: false, message: "reading plans is local only" }
      const plan = planFiles.read(id, store.sessionDirectory(from))
      return plan.ok ? { ok: true, output: plan.text } : plan
    },
    waiting: (sessionId) => agentCommands.waiting(sessionId),
    // The newest one: the sender may already know of an older answer that still waits with it.
    unread: (from, to) => store.queueOf(from).findLast((entry) => entry.notice && answersFrom(entry.text, to)),
    openerOf: (sessionId) => store.sessionLauncher(sessionId),
    deliver: async (from, to, text, mode, elsewhere, initial = false) => {
      const waiting = actors.get(to)?.snapshot().foreground !== undefined && actors.get(to)?.snapshot().foreground !== "idle"
      try {
        const command = await agentCommands.create(from, to, { kind: "peer_message", text, ...(mode ? { mode } : {}) }, undefined, { elsewhere: elsewhere === true, deliveryId: initial ? assignments.delivery(to) : undefined })
        return command.queueId ? { ok: true, waiting, queueId: command.queueId } : { ok: false, message: command.error ?? "Target could not take the message" }
      } catch (error) { return { ok: false, message: String(error) } }
    },
    // Sessions of the devices connected to this hub (session sync): listed and written to through the connection each device holds open.
    remote: {
      sessions: () => syncRemote?.sessions() ?? [],
      send: (message) => {
        if (!syncRemote) return { ok: false, message: "no device is connected to this machine" }
        const safe = captured(message.from, message.text)
        if ("ok" in safe) return { ok: false, message: safe.message }
        return syncRemote.send({ ...message, text: replaceSecretMarkers(safe.text, () => "[redacted:peer-secret]") })
      },
      waiting: (from) => syncRemote?.waiting(from) ?? 0,
      pending: (to) => syncRemote?.pending(to) ?? false,
    },
    sessions: (directory, limit) => store.listSessions({ directory, limit }),
    everywhere: (limit) => store.listSessions({ limit, hideEmpty: true }),
    authority: (sessionId) => livePermission(sessionId),
    create: (request) => sessionStarter.start(request),
    info: (sessionId) => store.sessionInfo(sessionId),
    state: (sessionId) => foregroundOf(sessionId) ?? "idle",
    notify: noticeToOwner,
  })
  sessionObservers.push(peers.observe)
  sessionObservers.push(mflowHooks.observe)

  /** `threads` tool and `@thread` mentions: bounded, redacted views of the project's other local sessions (docs/sessions.md). */
  const threads = createThreads({
    clock,
    store,
    stats: statsOf,
    ...(options.foreignThreads ? { foreign: createForeignThreads({ ...options.foreignThreads, restoreClaude: restore, logs: store.cold.claudeLogs }) } : {}),
    startPlan: (from, directory) => sessionStarter.plan(from, directory),
    // Experimental bots: a bot reads its own chats and notes through the tool (bot-recall.ts, docs/agents.md); nothing here runs with the flag off.
    botOf: botNameOf,
    // The tier counts like the flag: a bot on balanced or full writes to sessions as the main agent does.
    threadToolsOn: () => featureOn(store.settings.get(), "threads"),
    botNotes: (bot, query) => botMemoryModule!.searchBotNotes({ dir: options.dir, name: bot, ...(query ? { query } : {}) }),
    peers: (sessionId) => peers.port(sessionId),
    state: (sessionId) => foregroundOf(sessionId) ?? "idle",
    busy: (sessionId) => {
      // A chat the hub runs has no actor here: its copied events say whether a turn runs or a message waits.
      if (syncHubOf?.(sessionId)) return mirrorForeground(sessionId) !== "idle" || store.queueOf(sessionId).length > 0
      const snapshot = actors.get(sessionId)?.snapshot()
      return snapshot !== undefined && (snapshot.foreground !== "idle" || snapshot.queue.length > 0)
    },
    interrupt: async (sessionId, from) => {
      const actor = actors.get(sessionId)
      const turnId = actor?.snapshot().turnId
      if (!actor || !turnId) return false
      const cancel = { id: ids("command"), clientId: taskClientId, type: "turn.cancel" as const, sessionId, turnId }
      // The same rule as `turn.cancel` from the session's shell: the tool must not stop what the shell may not.
      const refused = agentGate.check({ via: "declared", sessionId: from }, cancel)
      if (refused) return { refused }
      const result = await actor.cancelFrom(cancel, { sessionId: from, title: store.sessionInfo(from)?.title ?? from })
      if (!result.ok) return false
      // The cancel holds the queue (FC-13); the caller is told how much waits, so it does not expect the session to go on by itself.
      const after = actor.snapshot()
      return { held: after.held ? after.queue.length : 0 }
    },
    merge: ({ fork, into }) => {
      const merged = portable.merge({ fork, into })
      return merged.ok ? { ok: true, ...merged.result } : { ok: false, message: merged.message }
    },
  })
  sessionObservers.push(threads.observe)
  mirrorObservers.push(threads.observe)

  const lifecycle = createSessionLifecycle({
    store, now: () => clock.now(), gh: options.prWatch?.run ?? ghProcess,
    regenerate: metadata.regenerate,
    busy: (id) => !!actors.get(id)?.snapshot().turnId || store.sessionSummary(id)?.queued !== 0 || store.pendingRequestsOf(id).length > 0,
    changed: (id) => publishActivity(id, actors.get(id)?.snapshot().foreground ?? "idle", true),
    place: (id) => places?.fields(id) ?? {},
    settled: (id) => { places?.forget(id); void usageLimit.handle({ type: "usage.limit", id: ids("command"), clientId: taskClientId, sessionId: id, action: "dismiss" }) },
  })

  let placesLoad: Promise<import("./session-places").SessionPlaces> | undefined
  const loadPlaces = () => placesLoad ??= import("./session-places").then(({ createSessionPlaces }) => {
    const made = createSessionPlaces({
      store, clock,
      working: (id) => { const state = foregroundOf(id) ?? "idle"; return BUSY.has(state) && state !== "waiting_approval" },
      asking: (id) => foregroundOf(id) === "waiting_approval",
      ruled: (id) => lifecycleOf(store, id).rules !== undefined,
      reason: lifecycle.reason,
      // The service is in place before anyone is told: what came due while the daemon was off is announced with its new place.
      changed: (id) => queueMicrotask(() => publishActivity(id, foregroundOf(id) ?? "idle", true)),
      ended: (id) => {
        const cwd = store.sessionDirectory(id)
        if (cwd) void shellHooks.sessionEnd({ sessionId: id, cwd, reason: "archived" }).catch(() => {})
      },
    })
    root.onDispose(made.dispose)
    return places = made
  })
  /** This chat or one above it was tucked away or waits in Later. */
  const isAway = (id: SessionId) => {
    const seen = new Set<SessionId>()
    for (let up: SessionId | undefined = id; up && !seen.has(up) && seen.size < 32; up = store.sessionLauncher(up)) {
      if ((store.sessionInfo(up)?.archivedAt ?? null) !== null || places?.fields(up).later) return true
      seen.add(up)
    }
    return false
  }
  sessionObservers.push((event) => {
    places?.sweep()
    // A message the person typed brings the chat back; so does one of its family that waits for an answer.
    const wrote = event.type === "queue.added" && event.origin === "tui" && !event.compact && !event.notice
    if (!wrote && event.type !== "server.request" || !isAway(event.sessionId)) return
    void loadPlaces().then((service) => wrote ? service.wrote(event.sessionId) : service.needs(event.sessionId))
  })

  const fanout = createFanout({
    store, now: () => clock.now(), id: () => ids("session"),
    leases: createGitWorktrees({ root: path.join(options.dir, "fanout-worktrees") }),
    valid: (model) => invalidChoice({ model }, options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }),
    state: (id) => actors.get(id)?.snapshot().foreground ?? store.lastTurnStatus(id) ?? "idle",
    start: async (branch, prompt, owner) => {
      store.setSessionAgent(branch.sessionId, store.sessionAgent(owner))
      announceSession(branch.sessionId, branch.directory, owner)
      const actor = actorFor(branch.sessionId)
      if (!actor) return "Session unavailable"
      const mode = store.permissionModeOf(owner)
      await actor.handle({ type: "session.permission.set", id: ids("command"), clientId: taskClientId, sessionId: branch.sessionId, mode })
      const capturedPrompt = captured(branch.sessionId, prompt)
      if ("ok" in capturedPrompt) return capturedPrompt.message
      const result = await actor.handle({ type: "user.submit", id: ids("command"), clientId: taskClientId, sessionId: branch.sessionId, text: capturedPrompt.text, attachments: [] })
      return result.ok ? undefined : "Branch prompt was refused"
    },
  })
  function fanoutSummary(id: SessionId) {
    const group = fanout.compare(id)
    if (!("owner" in group) || !group.branches.length) return
    const text = ["Fan-out", ...group.branches.map((branch, index) => `${index + 1}. ${branch.model} · ${branch.state}${branch.error ? ` · ${branch.error}` : ""}\n   ${branch.branch}${branch.summary ? `\n   ${branch.summary}` : ""}`), "/fanout compare · /fanout open N · /fanout changes N"].join("\n")
    sessionSink.append({ type: "session.orchestration", sessionId: group.owner, groupId: group.branches[0]!.sessionId, text: redactSecrets(text).text.slice(0, 8000) })
  }
  sessionObservers.push((event) => {
    if (event.type === "foreground.state" && event.state === "idle") wakeSettledPrune?.()
    if (["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"].includes(event.type) && store.meta.get(`session.fanout.owner:${event.sessionId}`)) queueMicrotask(() => fanoutSummary(event.sessionId))
    if (event.type === "foreground.state" && event.state === "idle" && featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode })) queueMicrotask(() => lifecycle.evaluate(event.sessionId))
  })

  /** Linked pull requests polled through `gh`; wakes a session only on a change (docs/pr-watch.md). Off unless `experimental.pr_watch` is on. */
  const prWatch = await lazyPrWatch({
    dir: options.dir,
    ...(options.prWatch?.run ? { run: options.prWatch.run } : {}),
    ...(options.prWatch?.intervalMs ? { intervalMs: options.prWatch.intervalMs } : {}),
    enabled: () => !options.dev && effectiveSettings(store.settings.get(), { safeMode: options.safeMode }).experimental?.pr_watch === true,
    sessionExists: (sessionId) => store.hasSession(sessionId as SessionId),
    sessionDirectory: (sessionId) => store.sessionInfo(sessionId as SessionId)?.directory,
    notify: async (sessionId, text) => actorFor(sessionId as SessionId)?.notify(text, undefined, true),
    mask: (sessionId, text) => secrets.mask(sessionId as SessionId, text),
  })
  root.onDispose(prWatch.stop)
  root.onDispose(() => quickReplies?.then((replies) => replies.stop(), () => undefined))

  /** The PR reviewer (docs/pr-review.md): needs the tier's permit and `experimental.pr_review`; nothing loads until a watch exists or `/pr review` runs. */
  // A development daemon reviews on request (`/pr review`, the tool); only the watch is off there.
  const prReviewOn = () => featureOn(store.settings.get(), "pr_review", { safeMode: options.safeMode }) && effectiveSettings(store.settings.get(), { safeMode: options.safeMode }).experimental?.pr_review === true
  const reviewSessions = lazyReviewSessions(({ createReviewSessions, REVIEW_AGENT, REVIEW_EXCLUDED_TOOLS, reviewMessage }) => createReviewSessions({
    create({ owner, directory, title, model: chosen, editing, language }) {
      const id = ids("session")
      const parent = owner && store.hasSession(owner as SessionId) ? owner as SessionId : undefined
      store.createSession({ id, directory, title, ...(parent ? { parentId: parent } : {}) })
      const agent = editing ? agents.defaultName(directory) : REVIEW_AGENT
      if (agent !== "plan" && agent !== "build") store.setSessionAgent(id, agent)
      // The review prompt is the whole brief: no instruction files (the PR's own CLAUDE.md would steer its reviewer) and no skills.
      // No memory block either: the user's own memories must not reach the repository's reviewer; the review prompt carries what its scope allows.
      // The repository's review language overrides the user's own harness language (Claude Code's `language` setting), live e2e D3.
      if (!editing) runLimits.configure(id, { excludeTools: REVIEW_EXCLUDED_TOOLS, noContextFiles: true, noMemory: true, untrustedCheckout: true, ...(language ? { responseLanguage: language } : {}) })
      // A fix session edits the PR's head: the user's approvals still apply, but the checkout's own harness settings (hooks) never load.
      else runLimits.configure(id, { untrustedCheckout: true, ...(language ? { responseLanguage: language } : {}) })
      if (editing) announceSession(id, directory, parent)
      const model = chosen ?? (parent ? store.sessionModel(parent) : undefined)
      if (model) store.setSessionModel(id, model)
      return id
    },
    async submit(id, text, editing) {
      const actor = actorFor(id)
      if (!actor) throw new Error("[PR_REVIEW]: review session is gone")
      if (!editing) await actor.handle({ id: ids("command"), clientId: taskClientId, type: "session.permission.set", sessionId: id, mode: "plan" })
      const message = reviewMessage(text, (bytes) => store.putBlob(bytes, "text/plain"))
      const result = await actor.handle({ id: ids("command"), clientId: taskClientId, type: "user.submit", sessionId: id, ...message })
      if (!result.ok) throw new Error(`[PR_REVIEW]: ${result.message}`)
    },
    deny(id, requestId, reason) { void actorFor(id)?.handle({ id: ids("command"), clientId: taskClientId, type: "request.resolve", sessionId: id, requestId, decision: { kind: "deny", reason } }) },
    async cancel(id) {
      const turnId = actors.get(id)?.snapshot().turnId
      if (turnId) await actorFor(id)!.handle({ id: ids("command"), clientId: taskClientId, type: "turn.cancel", sessionId: id, turnId })
    },
    remove(id) {
      let tries = 0
      const attempt = () => { if (!stopped && removeSession(id) === "busy" && ++tries < 50) setTimeout(attempt, 100).unref?.() }
      setTimeout(attempt, 0).unref?.()
    },
  }))
  sessionObservers.push(reviewSessions.observe)
  /**
   * The memory a review may use (R05, pr-review/review-memory.ts), chosen by the reviewer's scope: the global reviewer reads only
   * project memories of the user's checkout (`directory`, not the review's throwaway worktree, which keys no memory) that project
   * sharing lets leave the machine; the personal reviewer reads the profile's memories as the user's own settings allow.
   */
  async function reviewMemory({ scope, directory, login, query, budgetTokens }: { scope: "global" | "personal"; directory: string; login?: string | undefined; query: string; budgetTokens: number }) {
    const settings = store.settings.get()
    const shared = scope === "global" && (await sharingMemory.status("project", directory).catch(() => undefined))?.enabled === true
    const { reviewMemoryContext } = await import("./pr-review/review-memory")
    return reviewMemoryContext({ reader: { memories: store.memories, projectShared: () => shared, profile: (area) => store.memoryProfiles.read(area) }, scope, profile: areaOf(settings, directory), directory, login, settings, query, budgetTokens, now: clock.now() })
  }
  /** The window of the model a review runs on (the watch session's model): the session's own, the model's setting, else the catalog's. */
  function reviewContextWindow(sessionId: string): number | undefined {
    const id = sessionId as SessionId
    if (!store.hasSession(id)) return undefined
    const own = readContextWindow(store.meta, id)
    if (own) return own
    const choice = options.models ? resolveModel({ role: "main", session: store.sessionModel(id), roles: rolesFor(store.settings.get(), store.sessionInfo(id)?.directory), catalog: options.models }) : undefined
    const info = options.models && choice ? catalogModel(options.models, choice.model) : undefined
    return modelContextOf(store.settings.get(), info)?.window ?? info?.contextWindow ?? store.settings.get().defaultContextWindow
  }
  let prReview: import("./pr-review/service").PrReviewService | undefined
  /** The running reviews as the wire event (`pr.review.activity`): the service keeps session ids as plain strings. */
  const reviewActivityEvent = (jobs: ReadonlyArray<import("./pr-review/activity").ReviewActivityJob>): GlobalEvent => ({ type: "pr.review.activity", gseq: 0, at: clock.now(), jobs: jobs.map((job) => ({ ...job, sessionId: job.sessionId as SessionId })) })
  async function prReviewService() {
    if (prReview) return prReview
    const { createPrReviewService } = await import("./pr-review/service")
    const { chooseReaderModel } = await import("./pr-review/reader-models")
    const { chooseFallbackModel } = await import("./pr-review/fallback")
    prReview ??= createPrReviewService({
      memory: reviewMemory,
      contextWindow: reviewContextWindow,
      dir: options.dir,
      ...(options.prReview?.run ? { run: options.prReview.run } : {}),
      ...(options.prReview?.call ? { call: options.prReview.call } : {}),
      ...(options.prReview?.git ? { git: options.prReview.git } : {}),
      ...(options.prReview?.intervalMs ? { intervalMs: options.prReview.intervalMs } : {}),
      enabled: prReviewOn,
      // This device's capacity, read again at every start: a changed setting applies to the next job (docs/pr-review.md "Concurrency").
      concurrency: () => store.settings.get().prReview?.concurrency,
      perfAttrib: () => store.settings.get().prReview?.perfAttrib,
      // The reviewer's own spend, per day, model and directory (the role `prReview`): its turns are in the usage totals already, under
      // whatever model the child ran on, and their per-call rows leave with the child session.
      reviewUsage: ({ directory, childSessionId, tokens }) => {
        const choice = childSessionId && store.hasSession(childSessionId as SessionId) ? store.sessionModel(childSessionId as SessionId) : undefined
        const [provider, model] = choice?.model.includes(":") ? [choice.model.split(":")[0]!, choice.model.slice(choice.model.indexOf(":") + 1)] : ["", choice?.model ?? ""]
        const cacheRead = tokens.cached ?? 0
        auxiliaryUsage.record({ role: "prReview", directory }, { provider, model, input: Math.max(0, tokens.input - cacheRead), output: tokens.output, cacheRead }, model)
      },
      // A review call a killed daemon left open: what its child session recorded, summed as the review sessions add usage.
      sessionUsage: (sessionId) => {
        const total = store.sessionStats.get(sessionId, clock.now())?.usage.total
        return total ? { input: total.input + total.cacheRead + total.cacheWrite, output: total.output, cached: total.cacheRead } : undefined
      },
      graphOn: () => !options.prReview?.noGraph && featureOn(store.settings.get(), "codegraph", { safeMode: options.safeMode }),
      sessionDirectory: (sessionId) => store.sessionInfo(sessionId as SessionId)?.directory,
      sessionExists: (sessionId) => store.hasSession(sessionId as SessionId),
      // A busy session refuses the notice (undefined): the reviewer's outbox holds it and offers it again when the session is idle.
      // Recorded, not answered: a model turn per notice cost a call each and asked for approvals nobody needed (live e2e O2). The
      // user's `experimental.pr_review_prompts` lets the session's model answer each one instead.
      notify: (sessionId, text) => {
        const actor = actorFor(sessionId as SessionId)
        const masked = secrets.mask(sessionId as SessionId, text)
        return effectiveSettings(store.settings.get(), { safeMode: options.safeMode }).experimental?.pr_review_prompts === true ? actor?.notify(masked, undefined, true) : actor?.record(masked, true)
      },
      // The reviews running now, whole on each change, to the local terminals: wire only, nothing stored.
      activity: (jobs) => {
        const event = reviewActivityEvent(jobs)
        for (const connection of connections) if (connection.clientId && isHumanTerminal(connection)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
      },
      sessions: (owner, directory) => options.prReview?.sessions?.(owner, directory) ?? reviewSessions.factory({ owner, directory }),
      editor: (owner, directory) => options.prReview?.sessions?.(owner, directory) ?? reviewSessions.factory({ owner, directory, editing: true }),
      // Readers run on the cheapest model of the owner's own provider and transport (reader-models.ts), as hidden review children.
      readers: (owner, directory) => ({
        tier: store.settings.get().tier,
        source(requested) {
          if (!options.models) return { ok: false, reason: "no model catalog" }
          const ownerModel = store.hasSession(owner as SessionId) ? store.sessionModel(owner as SessionId) : undefined
          const reviewer = ownerModel ?? resolveModel({ role: "main", roles: rolesFor(store.settings.get(), directory), catalog: options.models })
          const picked = chooseReaderModel({ owner: reviewer, catalog: options.models, requested })
          if (!picked.ok) return picked
          return { ok: true, model: picked.model, factory: options.prReview?.sessions?.(owner, directory) ?? reviewSessions.factory({ owner, directory, model: { model: picked.model } }) }
        },
      }),
      // Fallback models: same engine and provider as the reviewer's model, inside the allowed list (fallback.ts), as hidden review children.
      fallbacks: (owner, directory) => ({
        source(requested) {
          if (!options.models) return { ok: false, reason: "no model catalog" }
          const ownerModel = store.hasSession(owner as SessionId) ? store.sessionModel(owner as SessionId) : undefined
          const reviewer = ownerModel ?? resolveModel({ role: "main", roles: rolesFor(store.settings.get(), directory), catalog: options.models })
          const picked = chooseFallbackModel({ owner: reviewer, catalog: options.models, requested })
          if (!picked.ok) return picked
          return { ok: true, model: picked.model, factory: options.prReview?.sessions?.(owner, directory) ?? reviewSessions.factory({ owner, directory, model: { model: picked.model } }) }
        },
      }),
      schedule: (run) => new Promise<void>((resolve) => { scheduler.schedule({ jobType: "pr_review", priority: "P4", run: async () => { try { await run() } finally { resolve() } } }) }),
    })
    root.onDispose(prReview.stop)
    return prReview
  }
  /** Saved PR reviewer work found at start; the service that recovers it loads after listening (`afterListen`). */
  let prReviewDue = false
  // jobs.json too: a queued `/pr review` or audit with no watch is recovered after a restart, once the first clients are served
  // (its ledger is parsed and validated whole). A command that needs the reviewer before then loads it itself.
  if (([ ["watches.json", "watches"], ["outbox.json", "sessions"], ["jobs.json", "jobs"] ] as const).some(([file, key]) => hasSavedPrWork(path.join(options.dir, "pr-review", file), key))) {
    prReviewDue = true
    afterListen.push(prReviewService)
  }
  /**
   * The PR reviewer's standing work (`keepAliveReport`): a watch that has not ended (paused ones retry by themselves), notices held for
   * a session, and jobs this daemon still runs later (queued, waiting for a time, a claim or a slot, or checkpointed until a quota
   * reset). A job taken over, or checkpointed until someone retries it, waits for a person and keeps nothing up. Watches and held
   * notices are read from their files, which the service writes on every change.
   */
  function prReviewStanding(): string[] {
    if (!prReviewOn()) return []
    // Saved work the reviewer has not loaded yet (it loads after the first clients): it stands until it is read.
    if (!prReview) return prReviewDue ? ["PR review"] : []
    const stored = (file: string): Record<string, unknown> | undefined => { try { return JSON.parse(readFileSync(path.join(options.dir, "pr-review", file), "utf8")) as Record<string, unknown> } catch { return undefined } }
    const watches = stored("watches.json")?.watches
    const watching = Array.isArray(watches) && watches.some((watch) => !!watch && typeof watch === "object" && !("ended" in watch && (watch as { ended?: unknown }).ended))
    const sessions = stored("outbox.json")?.sessions
    const held = !!sessions && typeof sessions === "object" && Object.values(sessions).some((notices) => Array.isArray(notices) && notices.length > 0)
    const later = prReview.platform.jobs.list({ states: ["pending", "waiting", "running", "fixing", "validating", "checkpointed"] }).some((job) => job.state !== "checkpointed" || job.notBefore !== undefined)
    return [...(watching ? ["PR review watch"] : []), ...(held ? ["PR review notices"] : []), ...(later ? ["PR review jobs"] : [])]
  }
  sessionObservers.push((event) => {
    if (prReview && event.type === "foreground.state" && event.state === "idle") queueMicrotask(() => void prReview?.idle(event.sessionId))
  })

  /**
   * The quota refresh probe (docs/usage-limit.md). Gate, the `permit` pattern of `pr_watch`: only the user's own `quotaRefresh` entries
   * start anything (a tier never does), `--safe-mode` always turns it off, and `tui.change` from a remote peer cannot add entries.
   * One schedule for every client, running only while a client is connected.
   */
  const quotaRefreshEntries = () => {
    if (!featureOn(store.settings.get(), "quota_refresh", { safeMode: options.safeMode })) return []
    try { return normalizeQuotaRefresh(tuiControl.run({ operation: "profile" }).profile.quotaRefresh) } catch { return [] }
  }
  const quotaRefresh = createQuotaRefresh({
    clock,
    entries: quotaRefreshEntries,
    active: () => connections.size > 0,
    latest: (provider) => store.latestQuota().find((snapshot) => snapshot.provider === provider),
    limited: (provider) => {
      const snapshot = store.latestQuota().find((quota) => quota.provider === provider)
      return snapshot !== undefined && windowsSpent(snapshot, clock.now())
    },
    probes: options.quotaRefresh?.probes ?? {},
    report: (snapshot) => void globalSink.append(snapshot),
    // A one-line toast on this machine's terminals, like `api.toast`: never stored and never part of a model's context.
    notify: (text) => {
      const event: GlobalEvent = { type: "extension.feedback", gseq: 0, at: clock.now(), extension: "quota refresh", text: text.slice(0, 300), level: "warning" }
      for (const connection of connections) if (connection.clientId && !connection.remoteAddress && !connection.peer) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
    ...(options.quotaRefresh?.tickMs ? { tickMs: options.quotaRefresh.tickMs } : {}),
    ...(options.quotaRefresh?.random ? { random: options.quotaRefresh.random } : {}),
  })
  quotaRefresh.start()
  root.onDispose(quotaRefresh.stop)

  /** The code graph's counts to this machine's terminals when the index changes: on the wire only, never stored, never to a remote peer. */
  const codegraphEvent = (status: CodegraphStatus | { directory: string; state: "none" }): GlobalEvent => ({
    type: "codegraph.status", gseq: 0, at: clock.now(), directory: status.directory, state: status.state,
    files: "files" in status ? status.files : 0, symbols: "symbols" in status ? status.symbols : 0, edges: "edges" in status ? status.edges : 0, partial: "partial" in status ? status.partial : false,
    ...("reason" in status ? { reason: status.reason.slice(0, 40) } : {}),
    ...("percent" in status && status.percent !== undefined ? { percent: status.percent } : {}),
    ...("found" in status && status.found !== undefined ? { found: status.found, ...(status.foundMore ? { foundMore: true } : {}), ...(status.suggest ? { suggest: status.suggest.slice(0, 200) } : {}) } : {}),
  })
  /**
   * Whether the code graph indexes `directory` (index-gate.ts), told to the footer once: `skipped` with the reason, or `none` when a skip
   * no longer holds (after `/graph on`). Nothing is published for a folder it indexes; its counts come from the indexer.
   */
  const publishGraphGate = async (directory: string) => {
    if (!options.codeGate || !options.codegraphStatus || !featureOn(store.settings.get(), "codegraph", { safeMode: options.safeMode })) return
    const verdict = await options.codeGate.check({ cwd: directory, mode: graphIndexMode(store.settings.get(), directory) }).catch(() => undefined)
    if (!verdict) return
    const last = options.codegraphStatus.get(directory)
    if (!verdict.index) {
      if (last?.state !== "skipped" || last.reason !== verdict.reason) options.codegraphStatus.publish({ cwd: directory, state: "skipped", reason: verdict.reason })
    } else if (last?.state === "skipped") options.codegraphStatus.publish({ cwd: directory, state: "none", files: 0, symbols: 0, edges: 0, partial: false })
    // A terminal or session in a folder the graph indexes: the autopilot (when its feature is on) builds the graph in the background.
    if (verdict.index) options.graphAutopilot?.note({ cwd: directory, reason: "session" })
  }
  // A turn begins: a project with no graph gets its build, one with a stale graph its refresh (the autopilot looks at the disk at most every two minutes).
  if (options.graphAutopilot) sessionObservers.push((event) => {
    if (event.type !== "turn.started") return
    const directory = store.sessionInfo(event.sessionId)?.directory
    if (directory) options.graphAutopilot?.note({ cwd: directory, reason: "turn" })
  })
  /** After settings were saved (`settings.set`, an approved `mendcode_settings` proposal): every client hears, then each service that reads them follows. */
  async function settingsSaved(before: Settings, settings: Settings, patch: Record<string, unknown>) {
    globalSink.append({ type: "settings.changed", settings })
    // `/graph on|off|auto` or the global choice: the footers of the folders whose choice changed learn the new verdict.
    if ("projectConfig" in patch || "codegraph_index" in patch) {
      const touched = new Set([...Object.keys(before.projectConfig ?? {}), ...Object.keys(settings.projectConfig ?? {}), ...(options.codegraphStatus?.snapshot() ?? []).map((status) => status.directory)])
      for (const directory of touched) if (graphIndexMode(before, directory) !== graphIndexMode(settings, directory)) void publishGraphGate(directory)
    }
    // `/graph off`, `/tier graph_autopilot off`: a build or refresh the autopilot has running for a folder that no longer qualifies is cancelled.
    if ("projectConfig" in patch || "codegraph_index" in patch || "tier" in patch || "features" in patch) options.graphAutopilot?.reconsider()
    continuity.configure()
    await withdrawAsyncNotices()
    if ("trustedToolDirs" in patch || "disabledProfiles" in patch || "disabledProfileResources" in patch || "tier" in patch || "features" in patch) extensions.invalidateProject()
    if ("trustedToolDirs" in patch) uiReload.sync()
    if ("models" in patch || "areas" in patch || "experimental" in patch || "tier" in patch || "features" in patch) reasoning.port.invalidate()
    // MCP follows the tier, the profiles and the project trust: the cached config is dropped and servers that are no longer allowed stop.
    if ("tier" in patch || "features" in patch || "trustedToolDirs" in patch || "disabledProfiles" in patch || "disabledProfileResources" in patch) await options.mcp?.invalidate?.(undefined)
    armDreamSchedule("dreamAt" in patch || "tier" in patch || "features" in patch)
    armMemoryTidy()
    extraction.wake()
    armRetentionSchedule()
    if ("autoupdate" in patch) releases.wake()
  }
  /** The local owner's write: what a local `settings.set` does. Throws when the result is invalid, before anything is saved. */
  async function writeSettings(patch: Record<string, unknown>): Promise<Settings> {
    const before = store.settings.get()
    const settings = store.settings.set(patch)
    await settingsSaved(before, settings, patch)
    return settings
  }
  if (options.graphAutopilot) root.onDispose(() => options.graphAutopilot?.stop())
  if (options.codegraphStatus) root.onDispose(options.codegraphStatus.subscribe((status) => {
    const event = codegraphEvent(status)
    for (const connection of connections) if (connection.clientId && !connection.remoteAddress && !connection.peer) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
  }))

  /** The Git page's push, create pull request and PR tab run git and gh on the network: off unless `experimental.git_actions` is on (docs/git.md). */
  const gitActionsOn = () => effectiveSettings(store.settings.get(), { safeMode: options.safeMode }).experimental?.git_actions === true
  /** Bots (docs/agents.md) are a normal feature: off only in safe mode or with the old switch written as `experimental.bots: false`. */
  function botsOn() { return !options.safeMode && store.settings.get().experimental?.bots !== false }
  /** The model's draft of an agent from a description (`agent.create` and `bot.create` with `generate`); any failure is a `fallback` for the plain template. */
  async function generateAgentOutcome(command: { directory: string; model?: string | undefined; name?: string | undefined; description: string }, signal: AbortSignal | undefined) {
    const listed = agents.report({ directory: canonicalDir(command.directory) }).agents
    const model = command.model ? { model: command.model } : options.models?.selectable ? resolveModel({ role: "main", roles: rolesFor(store.settings.get(), command.directory), catalog: options.models }) : undefined
    const result = model && options.models?.allows?.(model.model) === false ? { fallback: `Model ${model.model} is not available`, calledProvider: false } : await generateAgentContent({ complete: completeBudgeted && ((request) => completeBudgeted({ ...request, auxiliary: { role: "agentGenerate", directory: canonicalDir(command.directory) } })), description: command.description, name: command.name, model, taken: new Set([...listed.map((agent) => agent.name), ...RESERVED_AGENTS]), signal })
    return { ...("content" in result && result.content ? { generated: result.content } : {}), ...(result.fallback ? { fallback: result.fallback } : {}), calledProvider: result.calledProvider }
  }
  /** A line in the session's transcript that says what the Git page did: an event of the log, never a model turn. */
  const gitNote = (sessionId: SessionId | undefined, groupId: string, text: string) => {
    if (sessionId && store.hasSession(sessionId)) sessionSink.append({ type: "session.orchestration", sessionId, groupId: `git:${groupId}`.slice(0, 64), text: redactSecrets(text).text.slice(0, 1000) })
  }

  /**
   * Session goals: counted and continued from the session events (docs/goals.md). A continuation is a steering turn the
   * session actor starts only when it is free, so queued messages, approvals and cancels keep their priority.
   */
  const goals = createGoals({
    store,
    clock,
    ids,
    dir: options.dir,
    emit: (event) => {
      sessionSink.append(event)
      // A goal set, paused or stopped with no turn around it still changes the chat's row in every list.
      if (event.type === "goal.changed" && event.change !== "progress") publishActivity(event.sessionId, actors.get(event.sessionId)?.snapshot().foreground ?? "idle", true)
    },
    steer: async (sessionId, steering) => (await actorFor(sessionId)?.steer(steering)) ?? false,
    prompts: createGoalPrompts({ layersFor, enabled: extensionsEnabled }),
    waiting: (sessionId) => background.listAll(sessionId).filter((task) => task.status === "running").length,
    waitMs: () => (store.settings.get().processLimits?.goalWaitMinutes ?? 30) * 60_000,
    log: logLine,
  })
  sessionObservers.push(goals.observe)
  goals.recover()

  /**
   * A turn that hit the provider's usage limit is paused, not failed (docs/usage-limit.md): the user picks Resume at
   * reset or Snooze, and a scheduled resume survives a restart. Resuming continues a usage-limited goal through the goal,
   * otherwise it starts a steering turn that tells the agent to carry on from where it stopped.
   */
  const usageLimit = createUsageLimit({
    store,
    clock,
    emit: (event) => void sessionSink.append(event),
    quotas: () => store.latestQuota(),
    log: logLine,
    // Armed by default in every tier (the `usage_resume` feature; `/tier usage_resume off` stops it).
    armed: () => featureOn(store.settings.get(), "usage_resume", { safeMode: options.safeMode }),
    provider: (sessionId) => {
      const choice = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
      return catalog.list().find((model) => model.id === choice.model)?.provider
    },
    model: (sessionId) => {
      const choice = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
      return [choice.model, choice.variant].filter(Boolean).join("#")
    },
    draftSince: (sessionId, since) => {
      const draft = store.drafts.get(sessionId)
      return draft !== undefined && draft.updatedAt > since && (draft.text.trim() !== "" || draft.attachments.length > 0)
    },
    resume: async (sessionId) => {
      if (store.goals.current(sessionId)?.goal.status === "usage_limited" && goals.handle({ id: ids("command"), clientId: taskClientId, type: "goal.update", sessionId, status: "active" }).ok) return true
      const actor = actorFor(sessionId)
      if (!actor) return false
      const text = "The provider's usage limit is lifted. Pick the work back up where it stopped."
      if (await actor.steer({ text, label: "usage limit · resumed", meta: { usageLimit: "resume" }, force: true })) return true
      return (await actor.notify(text)) !== undefined
    },
  })
  sessionObservers.push(usageLimit.observe)
  quotaObservers.push(usageLimit.quotaChanged)
  usageLimit.recover()
  workflows.boot()
  armDreamSchedule()
  armRetentionSchedule()
  armMemoryTidy()
  armWorktreeStartPass()
  // Images pasted and never sent leave a file no row owns; the idle steps after start remove week-old ones.
  // One of the 256 folders per step: a store of thousands of files read at once held every terminal for a third of a second.
  let strayShard = 0
  // Settled rows are all tidied until the next wake, so the sweep's steps do not ask the store about them again.
  let settledTidy = false
  // Each step does one small piece (a few milliseconds on a large store, docs/performance.md) and the next follows soon after:
  // the same work as fewer, larger steps, without holding a thread the terminal may share for 100 ms at a time.
  const idleSettledPrune = createIdleDeltaFold({ clock, delayMs: SETTLED_PRUNE_DELAY_MS, onWake: true, againMs: IDLE_STEP_AGAIN_MS, typing,
    watch: () => loopWatch.begin("idle.prune"),
    busy: () => [...actors.values()].some(actorWorking) || liveJobs() > 0 || engineJobs() > 0,
    step: () => {
      if (!settledTidy) {
        if (!store.pruneSettledEvents(5).complete) return { complete: false }
        if (!store.sealSettledTurns(5).complete) return { complete: false }
        // Global events from before each one was kept only until the next (a data folder from an older build).
        if (!store.pruneGlobalEvents(100).complete) return { complete: false }
        settledTidy = true
      }
      // Last: its 256 steps would hold back a session that settles soon after start.
      if (strayShard < 256) store.removeStrayBlobs(undefined, strayShard++)
      return { complete: strayShard >= 256 }
    },
    warn: error => logLine("warn", `[DAEMON]: pruning settled session snapshots failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  wakeSettledPrune = () => { settledTidy = false; idleSettledPrune.wake() }
  // Once at start too: history settled before this daemon ran (an upgrade, a crash mid-step) seals without waiting for a turn.
  idleSettledPrune.wake()
  idleGc.started(engine.warm ? (between) => engine.warm!(between) : undefined)
  const idleDeltaFold = createIdleDeltaFold({ clock, againMs: IDLE_STEP_AGAIN_MS, typing,
    watch: () => loopWatch.begin("idle.fold"),
    busy: () => [...actors.values()].some(actorWorking) || liveJobs() > 0 || engineJobs() > 0,
    step: () => store.foldStoredDeltas(20),
    warn: error => logLine("warn", `[DAEMON]: idle delta folding failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  function startColdStorage() {
    if (stopped) return
    void import("./cold-storage").then(({ createColdStorage }) => {
      coldStart = undefined
      if (stopped || coldStorage || (store.settings.get().coldAfterDays ?? 0) === 0) return
      coldStorage = createColdStorage({
        clock, store, dir: options.dir, projectsDir, typing,
        coldAfterDays: () => store.settings.get().coldAfterDays,
        busy: () => stopped || store.cold.unavailable() || [...actors.values()].some(actorWorking) || liveJobs() > 0 || engineJobs() > 0 || background.listAll().some(task => task.status === "running"),
        held: id => !sessionIdle(id as SessionId) || attachedToTerminal(id as SessionId) ||
          agentProcesses.running().some(entry => entry.sessionId === id && entry.runs === "engine"),
        warn: message => logLine("warn", message),
      })
    }).catch(error => logLine("warn", `[COLD]: ${String(error)}`))
  }

  /** Deletes a session and everything it holds; refused while a turn runs in it. */
  function removeSession(sessionId: SessionId): "removed" | "unknown" | "busy" {
    if (!store.hasSession(sessionId)) return "unknown"
    if (actors.get(sessionId)?.snapshot().turnId || sessionSharing.status(sessionId).url) return "busy"
    coldStorage?.opened(sessionId)
    // Its side chat goes with it.
    const side = asideSessions.sideOf(sessionId)
    if (side) removeSession(side)
    for (const other of connections) other.subscriptions.delete(sessionId)
    maybeEvict(sessionId)
    actors.delete(sessionId)
    sessionScopes.get(sessionId)?.dispose()
    sessionScopes.delete(sessionId)
    scheduler.setForegroundBusy(sessionId, false)
    activity.forget(sessionId)
    liveTokens.forget(sessionId)
    continuity.cancelSession(sessionId)
    background.killSession(sessionId)
    interactive.killSession(sessionId)
    void browser.forget(sessionId)
    goals.forget(sessionId)
    usageLimit.forget(sessionId)
    sideNotes.forget(sessionId)
    turnRuns.delete(sessionId)
    engine.forget?.(sessionId)
    overlapTracker?.forget(sessionId)
    options.onSessionRemoved?.(sessionId)
    store.deleteSession(sessionId)
    store.meta.delete(blueprintKey(sessionId))
    workingChildren.delete(sessionId)
    places?.removed(sessionId)
    // What this chat's prompts copied to this machine (a hub) goes with it.
    if (existsSync(path.join(options.dir, "uploads", sessionId))) void import("./sync/uploads").then(({ dropUploads }) => dropUploads(options.dir, sessionId))
    // The summary written ahead for its next Claude Code compaction, if one was waiting.
    const readySummary = path.join(options.dir, "claude-ahead", "ready", `${sessionId}.json`)
    if (existsSync(readySummary)) rmSync(readySummary, { force: true })
    // A blank chat no terminal heard of (`quietEmpties`) is not announced: no list holds it.
    if (!quietEmpties.has(sessionId)) globalSink.append({ type: "session.removed", sessionId })
    secrets.drop(sessionId)
    grants.revoke(sessionId, "all")
    runLimits.delete(sessionId)
    elevation?.forget(sessionId)
    childApprovals?.forget(sessionId)
    forgetSessionEntries(options.dir, sessionId)
    sessionPermissions.delete(sessionId)
    selfPackagePorts.delete(sessionId)
    quietEmpties.delete(sessionId)
    return "removed"
  }

  const attachedToTerminal = (sessionId: SessionId) => [...connections].some((connection) => connection.subscriptions.has(sessionId))

  /**
   * A terminal's "new chat" for one project: the empty chat it already has (a second terminal gets the same one), else none. Every
   * other empty chat of the project that no terminal is attached to goes, so blank sessions left by earlier versions disappear
   * the next time someone opens a new chat there.
   */
  function takeEmptySession(directory: string): SessionId | undefined {
    const spare = store.emptySessions.list({ directory })
    const keep = spare.find((entry) => attachedToTerminal(entry.sessionId)) ?? spare[0]
    if (!keep) return undefined
    for (const entry of spare) if (entry !== keep && !attachedToTerminal(entry.sessionId)) removeSession(entry.sessionId)
    quietEmpties.add(keep.sessionId)
    return keep.sessionId
  }

  /** Daemon start: the empty chats earlier runs left behind hold nothing, so they are removed (a draft, queue entry, goal, setting or turn keeps a chat). */
  for (const entry of store.emptySessions.list()) removeSession(entry.sessionId)

  /** `shorter`: what to answer instead when the result does not fit in a frame, for a list the caller goes on asking for. */
  function reply(connection: Connection, commandId: string, result: { ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }, shorter?: () => Record<string, unknown>) {
    let frame: Frame = result.ok
      ? { v: PROTOCOL_VERSION, kind: "ack", id: commandId as never, ...(result.result ? { result: result.result } : {}) }
      : { v: PROTOCOL_VERSION, kind: "error", id: commandId as never, error: { code: result.code, message: result.message } }
    // A reply the client would reject as oversized must become an explicit error, never a silent timeout.
    let encoded: string | undefined = encodeFrame(frame)
    let size = Buffer.byteLength(encoded)
    if (size > MAX_FRAME_BYTES && shorter) {
      frame = { v: PROTOCOL_VERSION, kind: "ack", id: commandId as never, result: shorter() }
      encoded = encodeFrame(frame)
      size = Buffer.byteLength(encoded)
    }
    if (size > MAX_FRAME_BYTES) {
      frame = { v: PROTOCOL_VERSION, kind: "error", id: commandId as never, error: { code: "internal", message: `[DAEMON]: reply of ${size} bytes exceeds the ${MAX_FRAME_BYTES}-byte frame limit` } }
      encoded = undefined
      size = 0
    }
    recentCommands.set(cacheKey(connection, commandId), frame, size)
    // The frame measured above is the one written: it is not encoded a second time.
    send(connection, frame, encoded)
  }

  function subscribe(connection: Connection, sessionId: SessionId, afterSeq: number) {
    coldStorage?.opened(sessionId)
    // Replay is synchronous and the store is the only writer in this process, so no event can slip
    // between the replay and the live stream: no gap, no duplicate (I4).
    connection.subscriptions.set(sessionId, afterSeq)
    for (let cursor = afterSeq; ; ) {
      const page = store.readExactAfter(sessionId, cursor, REPLAY_PAGE)
      for (const event of page) send(connection, { v: PROTOCOL_VERSION, kind: "event", body: withAgentTitle(store, event) })
      if (page.length === 0) break
      cursor = page[page.length - 1]!.seq
      connection.subscriptions.set(sessionId, cursor)
      if (cursor >= (store.lastSeq(sessionId) ?? 0)) break
    }
  }

  /** A retry that arrives while the original is still running waits for it and gets the same answer. */
  const inflight = new Map<string, Promise<void>>()
  /** The model answer being written for a `/whatsnew` cache key, shared by every terminal that asks the same key meanwhile. */
  const whatsNewInflight = new Map<string, Promise<string>>()
  /** The running `user.submit` of each `clientRequestId` (by session), so a concurrent retry waits for it. */
  const submitsInflight = new Map<string, Promise<void>>()
  const cacheKey = (connection: Connection, id: string) => `${connection.peer?.hash ?? "unix"}:${connection.clientId ?? connection.id}:${connection.directory ?? ""}:${id}`
  function rejectRemote(connection: Connection, code: "unauthorized" | "rate_limited", id?: CommandId) {
    connection.rejected = true
    tuiRequests.forget(connection)
    if (connection.peer) tuiRequests.forget(`http:${connection.peer.hash}`)
    clearTimeout(connection.authTimer)
    send(connection, { v: PROTOCOL_VERSION, kind: "error", ...(id ? { id } : {}), error: { code, message: code === "rate_limited" ? "remote auth rate limited" : "remote auth failed" } })
    connection.socket.end()
  }
  function activePeer(connection: Connection) {
    try { return connection.peer !== undefined && tokens.active(connection.peer) } catch { return false }
  }
  /** Everything that keeps a session from moving to another directory except its own running turn and queue. */
  function busyAside(id: SessionId) {
    return Boolean(
      options.info && !["native", "faux"].includes(options.info.engine) ||
      store.pendingRequestsOf(id).length ||
      background.forSession(id).list().some((task) => task.status === "running") ||
      interactive.running(id) > 0 ||
      ["active", "paused", "blocked"].includes(store.goals.current(id)?.goal.status ?? "") ||
      loops.list(store.sessionDirectory(id)).some((loop) => ["active", "running", "needs_input", "verifying"].includes(loop.state)) ||
      store.workflows.activeIn(store.sessionDirectory(id) ?? "")
    )
  }
  /** The `worktree` tool's view of one session: creating, entering and leaving a git worktree workspace. */
  function worktreePort(sessionId: SessionId) {
    return createWorktreePort({ sessionId, store, dataDir: options.dir, settings: () => store.settings.get(), host: { run: async (directory, request, signal) => (await projectRestService()).run(directory, request, signal), warpInTurn: async (input) => (await projectRestService()).warpInTurn(input) } })
  }
  let projectRest: ReturnType<typeof createProjectRest> | undefined
  async function projectRestService() {
    if (projectRest) return projectRest
    const { createProjectRest } = await import("./project-rest")
    // Check after the import so concurrent first requests share one service.
    return projectRest ??= createProjectRest({
      dir: options.dir, defaultDirectory: options.defaultDirectory ?? process.cwd(), store, workspaces: workspaceCatalog, manager: worktrees,
      occupied: (directory) => store.listSessions({ directory, roots: false, archived: true, limit: 1 }).length > 0 || loops.list(directory).length > 0 || store.workflows.all().some((run) => run.directory === directory || workflowWorktreeHeld({ dir: options.dir, run, directory })),
      active: (directory) => store.listSessions({ directory, roots: false, archived: true, limit: 100 }).some((session) => Boolean(actors.get(session.sessionId)?.snapshot().turnId || store.lastTurnStatus(session.sessionId) === "running" || store.queueOf(session.sessionId).length)) || loops.list(directory).length > 0 || store.workflows.all().some((run) => workflowWorktreeHeld({ dir: options.dir, run, directory })),
      repositories: () => [...new Set(store.workflows.all().map((run) => run.directory))],
      busy: (id) => Boolean(actors.get(id)?.snapshot().turnId || store.lastTurnStatus(id) === "running" || store.queueOf(id).length || busyAside(id)),
      busyAside,
      // A move during the session's own turn (the `worktree` tool) keeps the turn and drops only the approvals.
      settle: (id) => grants.revoke(id, "all"),
      release: (id) => {
        actors.delete(id)
        sessionScopes.get(id)?.dispose()
        sessionScopes.delete(id)
        scheduler.setForegroundBusy(id, false)
        continuity.cancelSession(id)
        secrets.drop(id)
        grants.revoke(id, "all")
      },
      publish: (event) => {
        publishServerEvent(event)
        for (const connection of connections) {
          const cursor = connection.subscriptions.get(event.sessionId)
          if (cursor === undefined || event.seq <= cursor) continue
          connection.subscriptions.set(event.sessionId, event.seq)
          send(connection, { v: PROTOCOL_VERSION, kind: "event", body: event })
        }
      },
      changed: (id) => publishActivity(id, "idle", true),
      updated: (project) => {
        const event = JSON.parse(redactSecrets(JSON.stringify({ directory: project.worktree, payload: { id: ids("command"), type: "project.updated", properties: project } })).text) as import("@mendcode/protocol").RestServerEvent
        for (const observe of serverEventObservers) observe(event)
      },
    })
  }
  /** Session sync (docs/sync.md): loaded at start only when this data dir has `sync.json` or `sync-hub.json`, else by the first `sync.*` command. */
  let sync: Promise<import("./sync").Sync> | undefined
  /** Set once sync has loaded: a prompt to a session another machine owns is refused before it is queued, with that machine's name. */
  let syncGuard: import("./sync").Sync["guard"] | undefined
  let syncRoute: import("./sync").Sync["route"] | undefined
  let syncRefusal: import("./sync").Sync["refusal"] | undefined
  /** Set with sync: a notice for a chat the hub owns, queued on the hub as a notice (never as the user's prompt). */
  let syncNotice: import("./sync").Sync["notice"] | undefined
  let syncFocus: import("./sync").Sync["focus"] | undefined
  /** Set with `syncRoute`: the hub's name and folder of a chat the hub owns, which lists and the footer show. */
  let syncHubOf: import("./sync").Sync["hubOf"] | undefined
  /**
   * What a chat the hub runs is doing, read from its copied events (this machine has no actor for it): an open approval or question
   * waits, a turn without its end is running. The same states a local chat shows, so lists and the footer treat both alike.
   */
  const mirrorForeground = (id: SessionId): ForegroundState => store.pendingRequestsOf(id).length ? "waiting_approval" : store.lastTurnStatus(id) === "running" ? "generating" : "idle"
  const foregroundOf = (id: SessionId): ForegroundState | undefined => syncHubOf?.(id) ? mirrorForeground(id) : actors.get(id)?.snapshot().foreground
  /** Set with sync, only on a device: the runs of the hub's chats (docs/sync.md, "Workflows and sub-agents of a hub chat"). */
  let syncHubWorkflows: import("./sync").Sync["workflows"] | undefined
  /** Set with sync, only on a device: copies a sub-agent or workflow task of a hub chat when someone first asks for it here. */
  let syncOpenChild: import("./sync").Sync["openChild"] | undefined
  /** Set with sync: the sessions of the devices connected to this hub and the way to message them (`threads`). */
  let syncRemote: import("./sync").Sync["remote"] | undefined
  const syncService = () => sync ??= import("./sync").then(({ createSync }) => {
    const service = createSync(syncPorts())
    syncRemote = service.remote
    syncAttended = service.attended
    syncGuard = service.guard
    syncHubOf = service.hubOf
    syncRoute = service.route
    syncRefusal = service.refusal
    syncNotice = service.notice
    syncFocus = service.focus
    syncHubWorkflows = service.workflows
    syncOpenChild = service.openChild
    return service
  })
  /** A chat a device may follow on this hub: a root chat that no device holds. */
  const deviceFollows = (sessionId: string | undefined) => {
    const info = sessionId === undefined ? undefined : store.sessionInfo(sessionId as SessionId)
    return info !== undefined && !info.parentId && syncGuard?.(sessionId as SessionId, "queue.added") === undefined
  }
  /** `workflow.list` for a device's run token shows only the runs its hub chats started; for a device daemon's own client it adds the runs of its hub. */
  async function syncWorkflowsOf(connection: Connection, command: Command, result: { ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }): Promise<{ ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }> {
    if (command.type !== "workflow.list" || !result.ok) return result
    if (connection.peer?.scope === "sync-run") return { ...result, result: { ...result.result, workflows: ((result.result?.workflows ?? []) as Array<{ originSessionId?: string }>).filter((run) => deviceFollows(run.originSessionId)) } }
    if (syncHubWorkflows && command.hubs === true && !connection.peer && !connection.remoteAddress) return syncHubWorkflows.merge(command, result)
    return result
  }
  const syncPorts = (): import("./sync").SyncPorts => ({
    dir: options.dir, store, now: () => clock.now(), ...(options.sync?.codeRoots ? { codeRoots: () => options.sync!.codeRoots! } : {}), ...(options.sync?.roundRequests ? { roundRequests: options.sync.roundRequests } : {}), tickMs: options.sync?.tickMs ?? 5_000, ...(options.sync?.awayMs !== undefined ? { awayMs: options.sync.awayMs } : {}), ...(options.sync?.diskFree ? { diskFree: options.sync.diskFree } : {}), leaseMs: options.sync?.leaseMs ?? 60_000, idleReleaseMs: options.sync?.idleReleaseMs ?? 10 * 60_000,
    pause: yieldToKeys, watch: (label) => loopWatch.begin(label),
    busy: (id) => Boolean(actors.get(id)?.snapshot().turnId || store.lastTurnStatus(id) === "running" || store.queueOf(id).length || busyAside(id)),
    watched: (id) => { for (const connection of connections) if (connection.subscriptions.has(id)) return true; return false },
    publish: (event) => {
      for (const observe of mirrorObservers) observe(event)
      for (const connection of connections) {
        const cursor = connection.subscriptions.get(event.sessionId)
        if (cursor === undefined || event.seq <= cursor) continue
        connection.subscriptions.set(event.sessionId, event.seq)
        send(connection, { v: PROTOCOL_VERSION, kind: "event", body: event })
      }
    },
    observe: (listener) => { sessionObservers.push(listener) },
    onActivity: (listener) => { activityListeners.push(listener) },
    changed: (id) => publishActivity(id, mirrorForeground(id), true),
    relay: (relayed) => {
      const event: GlobalEvent = relayed.type === "task.changed" ? { type: "task.changed", gseq: 0, at: clock.now(), sessionId: relayed.sessionId, parentId: relayed.parentId } : { type: "session.background.changed", gseq: 0, at: clock.now(), sessionId: relayed.sessionId }
      for (const connection of connections) if (connection.clientId && !connection.peer && !connection.remoteAddress) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
    workflowChanged: ({ workflow, deleted }) => {
      const event: GlobalEvent = { type: "workflow.changed", gseq: 0, at: clock.now(), workflow, ...(deleted ? { deleted: true } : {}) }
      for (const connection of connections) if (connection.clientId && !connection.peer && !connection.remoteAddress) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: event })
    },
    release: (id) => {
      if (actors.get(id)?.snapshot().turnId) return
      actors.delete(id)
      sessionScopes.get(id)?.dispose()
      sessionScopes.delete(id)
    },
    deleteSession: (id) => removeSession(id) !== "busy",
    applySettings: async (patch) => {
      const before = store.settings.get()
      await settingsSaved(before, store.settings.set(patch), patch)
    },
    log: (message) => logLine("warn", message),
    permissionOf: (id) => livePermission(id),
    // A device lists its own root sessions to the hub and takes the hub sessions' messages for them (`threads`, docs/sync.md).
    inbound: async (message, reply) => {
      // A session this machine does not write (a chat the hub owns, a taken one whose lease ran out) takes no message here.
      if (syncGuard?.(message.to, "queue.added")) return { ok: false, message: "that session is not on this machine" }
      return peers.receive(message, reply)
    },
    notice: async (sessionId, text, delivery) => {
      // Only a chat this machine writes takes it; one a device holds now is refused like its prompts.
      const refusal = syncGuard?.(sessionId, "queue.added")
      if (refusal) throw new Error(refusal)
      // A device is a remote client: its notice may start a turn only on an engine `remoteEngines` allows, and that turn has a remote client's tools.
      const model = agentModelOf(sessionId, catalog) ?? resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog })
      const engineRefusal = remoteEngineRefusal({ engine: modelEngine(model, catalog) ?? options.info?.engine, model: model.model, allowed: store.settings.get().remoteEngines, directLocal: false })
      if (engineRefusal) throw new Error(engineRefusal)
      return actorFor(sessionId)?.notify(text, undefined, false, delivery, false, undefined, remoteTurnOptions(undefined))
    },
    remoteReply: ({ from, session, title, device, answer, ended }) => {
      threads.noteAnswer(from, session, answer)
      const text = redactSecrets(peerReply({ to: session as SessionId, title, answer, ended, machine: device })).text
      void noticeToOwner(from, text, undefined, true).catch(() => undefined)
    },
    followMs: options.sync?.followMs ?? 10 * 60_000,
    // A hub never forwards its own MendCode listeners: a device reaches those with its token, not through a chat's link.
    refusePort: (port) => port === remoteListener?.port || port === httpListener?.port || port === sessionHttpListener?.port,
    parity: async ({ remote }) => {
      const { paritySummary } = await import("./parity")
      return { summary: paritySummary(await (await parityService()).run({ remote, apply: true })) }
    },
  })
  /** Configuration parity with a hub (docs/sync.md): loaded by the first `config.parity` command or the first following round. */
  let parity: Promise<import("./parity").Parity> | undefined
  const parityService = () => parity ??= import("./parity").then(({ createParity }) => {
    const directory = options.dir
    return createParity({
      dir: options.dir, now: () => clock.now(), version: options.runtimeInfo?.version ?? DEV_VERSION, buildId: options.buildId, log: (message) => logLine("warn", message),
      settings: async () => store.settings.get() as Record<string, unknown>,
      setSettings: async (patch) => { const before = store.settings.get(); await settingsSaved(before, store.settings.set(patch), patch) },
      installPackage: async ({ dir, replace }) => { await managePackages({ type: "profiles.install", directory, source: dir, scope: "user", ...(replace ? { replace: true } : {}) } as ManagedCommand) },
      enablePackage: async ({ key, enabled }) => { await managePackages({ type: "profiles.enable", directory, key, enabled } as ManagedCommand) },
      removePackage: async ({ name }) => { await managePackages({ type: "profiles.remove", directory, name, scope: "user" } as ManagedCommand) },
      setPackageResource: async ({ key, resource, enabled }) => { await packageCatalog({ type: "profiles.resource", directory, key, resource, enabled } as Parameters<typeof packageCatalog>[0]) },
    })
  })
  /** A sync refusal as a reply: a conflict travels as `target_mismatch` (the protocol has no conflict code). */
  function syncFailure(error: unknown) {
    const code = (error as { code?: unknown } | undefined)?.code
    const known: ErrorCode[] = ["forbidden", "busy", "invalid_command", "target_mismatch", "unsupported"]
    const mapped: ErrorCode = code === "conflict" ? "target_mismatch" : code === "invalid" ? "invalid_command" : known.includes(code as ErrorCode) ? code as ErrorCode : "internal"
    return { ok: false as const, code: mapped, message: (error instanceof Error ? error.message : String(error)).slice(0, 500) }
  }
  /** A turn that names an ACP bot makes it the session's model, so the session and its messages say who answered (a bot is not a per-turn flavour of the default model). */
  function keepBotModel(command: Extract<Command, { type: "user.submit" }>) {
    const picked = command.selection?.model
    if (!picked?.model.startsWith("acp:") || store.sessionModel(command.sessionId)?.model === picked.model) return
    store.setSessionModel(command.sessionId, { ...picked })
    store.meta.set(pickedModelKey(command.sessionId), "1")
  }
  /** An HTTP client with a full token that reached the loopback port directly (not through a tunnel): the machine's own user, who may run ACP agents. */
  const directLocalPeer = (connection: Connection) => connection.remoteAddress === "http" && connection.peer?.loopback === true && !connection.peer.readOnly && connection.peer.scope === undefined
  /**
   * Whether a message counts as a program's: an HTTP client's does, unless the user's own app says a person typed it (`x-mendcode-author`).
   * That word moves the chat in the lists and gets a quick answer; approvals keep asking `isProgram`, which it does not change.
   */
  const programWrote = (connection: Connection) => isProgram(connection) && !(directLocalPeer(connection) && connection.peer?.author)
  /** Hands a client's message or command to its chat, saying where it came from. */
  async function deliver(connection: Connection, actor: SessionActor, command: Parameters<SessionActor["handle"]>[0], authorityText: string | undefined, attended: boolean, request: string | undefined) {
    // Stop can empty the restored queue and evict the idle actor while input hooks run.
    if (command.type === "user.submit") actor = actorFor(command.sessionId) ?? actor
    const author = command.type === "user.submit" && command.messageId && !programWrote(connection) ? connection.peer?.author : undefined
    const key = author && command.type === "user.submit" && command.messageId ? authoredKey(command.sessionId, command.messageId) : undefined
    if (author && key) authored.set(key, author)
    const asks = request && command.type === "user.submit" && command.messageId ? authoredKey(command.sessionId, command.messageId) : undefined
    if (asks && request) requestOf.set(asks, request)
    try { return await actor.handle(command, authorityText, connectionOrigin(connection), attended, programWrote(connection)) } finally { if (key) authored.delete(key); if (asks) requestOf.delete(asks) }
  }
  function sessionTargetAllowed(workspace: string | undefined, directory: string, siblingRead: boolean) {
    if (workspace === undefined) return true
    const target = canonicalDir(directory)
    return target === workspace || siblingRead && usageProject(target).id === usageProject(workspace).id
  }

  /** Whether `directory` is, or lies inside, the folder of a session or the daemon's default folder (symlinks resolved, either spelling). */
  function knownProjectDirectory(directory: string): boolean {
    const known = (candidate: string) => store.listSessions({ directory: candidate, limit: 1, roots: false, archived: true }).length > 0
    const defaults = canonicalDir(options.defaultDirectory ?? process.cwd())
    for (let current = path.resolve(directory); ; current = path.dirname(current)) {
      if (canonicalDir(current) === defaults || known(current) || known(canonicalDir(current))) return true
      if (path.dirname(current) === current) return false
    }
  }

  const peerOrigin = createPeerOrigin({ descendants: options.agentOrigin?.descendants === true })
  /** The user at their own terminal now: what `hello` declared, and what the process on the socket shows. Only admin commands ask for both. */
  const atOwnTerminal = (connection: Connection) => isHumanTerminal(connection) && (options.agentOrigin?.atTerminal?.() ?? peerOrigin.atTerminal((connection.socket as { fd?: number }).fd))
  const agentGate = createAgentGate({
    modeOf: (sessionId) => (store.hasSession(sessionId) ? livePermission(sessionId) : undefined),
    launchers: store.launchers,
    startedBy: (id) => store.sessionLauncher(id),
    below: (id) => stopTargets(id),
  })
  // A sub-agent running in the background is "launched" by its parent: nobody watches it, so its approvals reach the parent and the user like a shell-started child's.
  launcherOf = (child) => agentGate.launcherOf(child) ?? (tasks.get(child)?.background ? tasks.get(child)!.parentId : undefined)

  /** Every command is noted while it runs, so a stall of the loop names the commands it happened under (loop-watch.ts). */
  async function handleOnce(connection: Connection, command: Command) {
    const ended = loopWatch.begin(command.type)
    try { return await admitted(connection, command) } finally { ended() }
  }

  async function admitted(connection: Connection, incoming: Command) {
    if (connection.rejected) return
    if (connection.remoteAddress && !activePeer(connection)) return rejectRemote(connection, "unauthorized", incoming.id)
    if (incoming.type.startsWith("huddle.") && (connection.peer && (connection.peer.scope !== undefined || connection.peer.readOnly) || incoming.type === "huddle.post" && (connection.agent || connection.client?.callerAgent))) return reply(connection, incoming.id, { ok: false, code: "forbidden", message: "Huddle access is not permitted" })
    // A device daemon's sync token syncs sessions and nothing else (docs/sync.md).
    // A run token also starts chats and runs turns, only in the folders this daemon already works in and only for the hub's own sessions.
    if ((connection.peer?.scope === "sync" || connection.peer?.scope === "sync-run") && incoming.type !== "hello" && incoming.type !== "sync.peer") {
      const command = incoming
      const { SYNC_TOKEN_REFUSAL, syncRunRefusal } = await import("./sync/run-peer")
      const refusal = connection.peer.scope === "sync" ? (command.type.startsWith("pty.") ? remoteRefusal("pty_requires_full_token") : SYNC_TOKEN_REFUSAL) : syncRunRefusal({ command, sessionDirectory: (id) => store.sessionDirectory(id as SessionId), isRoot: (id) => { const info = store.sessionInfo(id as SessionId); return info !== undefined && !info.parentId }, knownFolder: (directory) => existsSync(directory) && knownProjectDirectory(directory), blobStored: (sha256, bytes) => store.blobStored(sha256, bytes, true), workflowOrigin: (workflowId) => store.workflows.originOf(workflowId), rootOf: (id) => { let at = id as SessionId; for (let depth = 0; depth < 8; depth++) { const info = store.sessionInfo(at); if (!info) return undefined; if (!info.parentId) return at; at = info.parentId as SessionId } return undefined }, held: (id) => syncGuard?.(id as SessionId, "queue.added") !== undefined, taskParent: (taskId) => tasks.get(taskId as SessionId)?.parentId, forkedFrom: (id) => store.sessionTree.forkOf(id as SessionId)?.parentId })
      if (refusal) return reply(connection, command.id, { ok: false, code: "forbidden", message: refusal })
    }
    // A chat bot's token runs turns inside its own folder and nothing else (docs/remote.md, "Bot bridge").
    if (connection.peer?.scope === "bot") {
      const refusal = botPeerRefusal({ command: incoming, root: connection.peer.root ?? "/nonexistent", sessionDirectory: (id) => store.sessionDirectory(id), canonical: canonicalDir })
      if (refusal) return reply(connection, incoming.id, { ok: false, code: "forbidden", message: refusal })
    }
    let command: ResolvedCommand = incoming.type === "session.create" ? { ...incoming, directory: incoming.directory ?? connection.directory ?? options.defaultDirectory ?? process.cwd() } : incoming
    // A prompt for a chat the hub runs is forwarded (see `handle`), so the guard that keeps a mirror from running turns here does not apply to it.
    if (syncGuard && command.type === "user.submit" && !(syncRoute && !connection.peer && syncRoute(command))) {
      const refusal = syncGuard(command.sessionId, "queue.added")
      if (refusal) return reply(connection, command.id, { ok: false, code: "forbidden", message: refusal })
    }
    if ((connection.remoteAddress || connection.peer) && command.type.startsWith("memory."))return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("memory_local_only") })
    if (command.type.startsWith("bot.")) {
      if ((connection.remoteAddress || connection.peer) && command.type !== "bot.list") return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("bots_edit_local_only") })
      if (!botsOn()) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[BOT]: bots are off here: remove `experimental.bots: false` from the settings (or leave safe mode)" })
    }
    if (connection.peer?.readOnly && !isReadOnlyCommand(command.type)) {
      return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "forbidden", message: "read-only token" } })
    }
    if ((connection.remoteAddress || connection.peer) && remoteExecutionCommand(command.type)) {
      return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: execution resources are managed locally" })
    }
    let localHome = false
    if ((command.type === "session.create" || command.type === "session.dirs") && command.expectedDeviceId) {
      if (!connection.peer || connection.peer.scope || connection.peer.readOnly) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a bot chat needs full device access" })
      if ((await import("./pr-review/device")).deviceId(options.dir).id !== command.expectedDeviceId) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a different device answered; the bot's device is unavailable" })
    }
    if (command.type === "session.create" && incoming.type === "session.create" && (incoming.directory === undefined || command.expectedDeviceId)) {
      const name = command.agent
      const home = command.expectedDeviceId ? { directory: command.directory } : botsOn() && name && !command.parentId
        ? agents.report({ directory: options.dir }).agents.find((agent) => agent.name === name && agent.source === "user" && agent.trusted && !agent.disable)?.bot?.home : undefined
      if (home?.deviceId && home.deviceId !== (await import("./pr-review/device")).deviceId(options.dir).id) {
        if (!syncRoute || connection.peer || connection.directory) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: the bot's device is unavailable from here" })
        command = { ...command, directory: home.directory, hub: true, expectedDeviceId: home.deviceId }
      } else if (home) {
        const base = connection.directory ?? options.defaultDirectory ?? process.cwd()
        const directory = await (await import("./sync/run-folders")).resolveFolder({ base, requested: home.directory })
        const { access, constants } = await import("node:fs/promises")
        if (!directory || !await access(directory, constants.R_OK | constants.X_OK).then(() => true, () => false)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[BOT]: the usual folder is missing or inaccessible" })
        // A project layer may define an agent of the same name: it is not the bot that was chosen.
        const answers = name ? agents.report({ directory }).agents.find((agent) => agent.name === name && agent.trusted && !agent.disable) : undefined
        if (answers && answers.source !== "user") return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[BOT]: the usual folder has another agent named ${name}; rename one of them` })
        if (command.expectedDeviceId && name && !(answers?.source === "user" && answers.bot)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[BOT]: the bot's device has no bot named ${name}` })
        command = { ...command, directory }
        localHome = true
      }
    }
    // A client a session started from its own shell never changes permissions, settings or another session's authority.
    if (connection.agent && command.type !== "hello") {
      const refusal = agentGate.check(connection.agent, command)
      // A child above the caller's own mode, with the prompt it will run: the user may approve it on one card.
      if (refusal && command.type === "session.permission.set" && command.launch) {
        const origin = connection.agent
        const ceiling = agentGate.ceiling(origin)
        const why = await askChildElevation({ origin, child: command.sessionId, mode: command.mode, ceiling, text: command.launch.text, images: command.launch.images, startedByCaller: agentGate.startedHere(origin, command.sessionId), alive: () => connections.has(connection) })
        if (why) return reply(connection, command.id, { ok: false, code: "forbidden", message: `${refusal.replace(/\.(?= A session cannot)/, `; not approved: ${why}.`)}` })
        return reply(connection, command.id, { ok: true })
      }
      if (refusal) return reply(connection, command.id, { ok: false, code: "forbidden", message: refusal })
      const held = elevation?.check(connection.agent, command, agentGate.ceiling(connection.agent))
      if (held) return reply(connection, command.id, { ok: false, code: "forbidden", message: `[DAEMON]: ${agentRefusal({ what: held })}` })
    }
    // A read-only peer observes projects the daemon already knows; it cannot point a read at any other folder of the machine.
    if (connection.peer?.readOnly && command.type !== "hello" && command.type !== "session.list" && "directory" in command && typeof command.directory === "string" && !knownProjectDirectory(command.directory)) {
      return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "forbidden", message: "read-only token: directory is not a known project" } })
    }
    const targetSessionId = "sessionId" in command ? command.sessionId : undefined
    const targetDirectory = "directory" in command ? command.directory : targetSessionId ? store.sessionDirectory(targetSessionId) : connection.directory
    if (targetDirectory && projectRest?.locked(targetDirectory) && command.type !== "project.rest" && !isReadOnlyCommand(command.type)) return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "busy", message: "Project mutation in progress" } })
    // The folder is resolved only while some folder is being disposed: a resolve per command cost 10 ms for a hub session's folder.
    if ((disposingGlobal || targetDirectory && disposingDirectories.size > 0 && disposingDirectories.has(canonicalDir(targetDirectory))) && !isReadOnlyCommand(command.type) && !inflight.has(cacheKey(connection, command.id))) return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "busy", message: "Instance disposal in progress" } })
    if (connection.directory && command.type !== "hello") {
      const directory = "directory" in command ? command.directory : undefined
      const sessionId = "sessionId" in command ? command.sessionId : undefined
      const parentId = "parentId" in command ? command.parentId : undefined
      const sessionDirectory = sessionId ? store.sessionDirectory(sessionId) : undefined
      const parentDirectory = parentId ? store.sessionDirectory(parentId) : undefined
      const workflowId = "workflowId" in command ? command.workflowId : undefined
      const workflowDirectory = workflowId ? store.workflows.all().find((run) => run.workflowId === workflowId)?.directory : undefined
      if (workflowDirectory && canonicalDir(workflowDirectory) !== connection.directory) return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "target_mismatch", message: "workflow outside selected workspace" } })
      // A read of a session of the same project (its checkout or a worktree of it) passes; the error of any other says where the session is.
      const siblingRead = isReadOnlyCommand(command.type) && Boolean(directory || parentDirectory) === false
      const outsideSession = sessionDirectory && sessionTargetAllowed(connection.directory, sessionDirectory, siblingRead) === false
      const outsideDirectory = directory && (command.type === "workspace.create" || canonicalDir(directory) === connection.directory) === false
      if (outsideDirectory || outsideSession || parentDirectory && (canonicalDir(parentDirectory) === connection.directory) === false) {
        return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "target_mismatch", message: `session or directory outside selected workspace${sessionDirectory && canonicalDir(sessionDirectory) !== connection.directory ? `; the session is in ${sessionDirectory}` : ""}` } })
      }
      if (directory && "directory" in command && command.type !== "workspace.create") command = { ...command, directory: connection.directory }
      if (command.type === "session.list" && !command.directory) command = { ...command, directory: connection.directory }
    }
    if (command.type === "hello") return handle(connection, command)
    if (!connection.clientId || command.clientId !== connection.clientId) {
      return send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "invalid_command", message: "hello required with matching client id" } })
    }
    if (command.type === "trace.configure") return handle(connection, command)
    const key = cacheKey(connection, command.id)
    const running = inflight.get(key)
    if (running) {
      await running
      const cached = recentCommands.get(cacheKey(connection, command.id))
      if (cached) send(connection, cached)
      return
    }
    // Sends with the same `clientRequestId` run one after another: a retry that arrives while the first still runs waits for its
    // answer (`submitRequests`) instead of queueing the message a second time.
    const requestKey = command.type === "user.submit" && command.clientRequestId ? `${command.sessionId}:${command.clientRequestId}` : undefined
    const sameRequest = requestKey ? submitsInflight.get(requestKey) : undefined
    if (sameRequest) await sameRequest.catch(() => {})
    const span = command.type.startsWith("trace.") ? undefined : trace.start("daemon.command", { commandId: command.id, ...("sessionId" in command && command.sessionId ? { sessionId: command.sessionId } : {}), backlog: connection.backlog }, command.type)
    const task = handle(connection, command, localHome)
    inflight.set(key, task)
    if (requestKey) submitsInflight.set(requestKey, task)
    try {
      await task
      span?.end(recentCommands.get(key)?.kind === "error" ? "error" : "ok")
    } catch (error) {
      span?.end("error")
      throw error
    } finally {
      inflight.delete(key)
      if (requestKey && submitsInflight.get(requestKey) === task) submitsInflight.delete(requestKey)
    }
  }

  // Chats left for later before this start: their hours run again, and the first list already has them in place.
  if (store.meta.list("session.later:", 1).length) await loadPlaces()
  const sessionAutomation = createSessionAutomation({ store, foreground: foregroundOf, place: (id) => places?.fields(id) ?? {}, held: (id) => { const snapshot = actors.get(id)?.snapshot(); /* No actor yet: a stored queue is restored held (createSessionActor), so it waits for the user. */ return snapshot === undefined || snapshot.held && !snapshot.paused && snapshot.turnId === undefined }, loops: () => loops.list(), tasks: (id) => tasks.list(id) })
  const loopControl = async (command: Parameters<ReturnType<typeof import("./loop-control").createLoopControl>>[0], added?: ToolLimits, by?: string) => {
    const { createLoopControl } = await import("./loop-control")
    return createLoopControl({ service: await lazyLoops.load(), create: (input) => createLoop(input, added, by), now: clock.now, children: (id) => tasks.list(id).map((task) => ({ sessionId: task.taskId, title: task.description, state: task.state })) })(command)
  }
  const restArchives = readRestArchives(options.dir)
  let blobReads: import("./blob-reads").BlobReads | undefined
  let restSessions: ReturnType<typeof createRestSessions> | undefined
  async function restSessionService() {
    if (restSessions) return restSessions
    const { createRestSessions } = await import("./session-rest")
    return restSessions ??= createRestSessions({ dir: options.dir, archives: restArchives, store, permissions: sessionPermissions, now: () => clock.now(), detail: sessionAutomation.detail, actor: actorFor, mask: (id, text) => secrets.mask(id, text),
      changes: (id, itemId) => { const outcome = history.changes({ sessionId: id, ...(itemId ? { atItemId: itemId } : {}) }); return outcome.ok ? outcome.result : undefined },
      model: (id) => {
        if (!options.models?.selectable) return undefined
        const choice = resolveModel({ role: "main", session: store.sessionModel(id), roles: rolesFor(store.settings.get(), store.sessionDirectory(id)), catalog: options.models })
        const info = catalogModel(options.models, choice.model)
        if (!info) return undefined
        return { providerID: info.provider ?? (info.id.startsWith("acp:") ? "acp" : "openai"), modelID: info.provider && choice.model.startsWith(`${info.provider}:`) ? choice.model.slice(info.provider.length + 1) : choice.model, ...(choice.variant ? { variant: choice.variant } : {}) }
      },
    })
  }
  sessionObservers.push(() => restSessions?.observe())

  /** The harness that keeps this session's request itself (Claude Code, Codex), by the model it runs on; undefined for the daemon's own engine. */
  function harnessOf(sessionId: SessionId): { name: string; model: string } | undefined {
    if (!options.models) return undefined
    const choice = resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(sessionId)), catalog: options.models })
    const engineName = modelEngine(choice, options.models)
    return engineName === "claude" ? { name: "Claude Code", model: choice.model } : engineName === "codex" ? { name: "Codex", model: choice.model } : undefined
  }

  /** `/context` for a harness session: its last call's measured context and MendCode's transcript of the turns (`harness-context.ts`). */
  async function harnessReport(sessionId: SessionId, harness: { name: string; model: string }): Promise<ContextReport> {
    const live = harness.name === "Claude Code" ? await engine.liveContext?.(sessionId).catch(() => undefined) : undefined
    const lastUsage = store.recentUsage(sessionId, 1)[0]
    const info = catalogModel(options.models!, harness.model)
    const turns = store.turns.list(sessionId)
    const undone = new Set(turns.filter((turn) => turn.reverted).map((turn) => turn.turnId))
    // Nothing before the last compaction is in the context any more; one that failed changed nothing, so an earlier one counts.
    const starts = [...turns.filter((turn) => turn.compacted && !turn.reverted).map((turn) => turn.seq - 1).reverse(), 0]
    let held: ReturnType<ReturnType<typeof createHarnessHistory>["result"]> | undefined
    for (const start of starts) {
      const fold = createHarnessHistory(undone)
      for (let cursor = start; ; ) {
        const page = store.readAfter(sessionId, cursor, HARNESS_CONTEXT_PAGE)
        fold.add(store.messages.project(page))
        if (page.length < HARNESS_CONTEXT_PAGE) break
        cursor = page.at(-1)!.seq
        // A long session is many pages: other clients are served between them.
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      held = fold.result()
      if (held.compaction) break
    }
    // Claude Code's catalog window (200k) is not what it serves (1M on some plans): until a call reports it, the window is unknown.
    const contextWindow = readContextWindow(store.meta, sessionId) ?? lastUsage?.contextWindow ?? (harness.name === "Claude Code" ? undefined : info?.contextWindow)
    // Where the process compacts: what it was started with (its last call says), else what the next one will be given, else its window.
    const handed = harness.name === "Claude Code" ? claudeCompactPolicy({ model: harness.model, settings: store.settings.get(), on: featureOn(store.settings.get(), "claude_compact", { safeMode: options.safeMode === true }) })?.point : undefined
    return harnessContextReport({ harness: harness.name, model: harness.model, history: held!, live, lastUsage, contextWindow, compactAtTokens: lastUsage?.compactAt ?? handed ?? contextWindow ?? DEFAULT_COMPACT_AT_TOKENS })
  }
  let restMutations: ReturnType<typeof createRestMutations> | undefined
  async function restMutationService() {
    if (restMutations) return restMutations
    const { createRestMutations } = await import("./session-rest-mutate")
    const sessions = await restSessionService()
    return restMutations ??= createRestMutations({ store, messages: sessions.messages, apply: (command) => messageMutations.apply(command) })
  }

  const fileFrecency = createFileFrecency(options.dir)
  const serverConfigExtras = createServerConfigExtras({ dir: options.dir, changed: ({ mcp, plugin, directory }) => {
    extensions.invalidateAll()
    if (mcp) options.mcp?.invalidate?.(directory)
    if (plugin && directory) void uiReload.reload(directory).catch(() => {})
  } })
  const serverControl = createServerControl({ store, catalog, extras: serverConfigExtras,
    logLevel: () => options.logLevel ?? store.settings.get().logLevel ?? "INFO",
    log: options.log ?? stderrLog,
    changed: (settings, patch) => {
      globalSink.append({ type: "settings.changed", settings })
      extensions.invalidateAll()
      options.mcp?.invalidate?.()
      armDreamSchedule("dreamAt" in patch || "tier" in patch || "features" in patch)
    armMemoryTidy()
      extraction.wake()
      armRetentionSchedule()
    },
    upgraded: (version) => void globalSink.append({ type: "server.lifecycle", change: "upgraded", version }),
    ...(options.runtimeUpgrade ? { upgrade: options.runtimeUpgrade } : {}),
  })

  async function disposeInstances(directory?: string) {
    const matches = (value: string) => !directory || canonicalDir(value) === directory
    // An orchestrator would immediately recreate its actors. Require it to be stopped explicitly first.
    if (loops.list().some((loop) => matches(loop.directory) && ["active", "running", "needs_input", "verifying"].includes(loop.state)) || store.workflows.all().some((run) => matches(run.directory) && ["running", "needs_input", "verifying"].includes(run.state)) || store.dreamRuns.list(directory).some((run) => run.status === "running")) return false
    if (directory) disposingDirectories.add(directory)
    else disposingGlobal = true
    try {
      const selected = [...actors].filter(([id]) => matches(store.sessionDirectory(id) ?? ""))
      const sessions = new Set([...selected.map(([id]) => id), ...background.listAll().map((entry) => entry.sessionId as SessionId)])
      for (const id of sessions) if (matches(store.sessionDirectory(id) ?? "")) { background.killSession(id); interactive.killSession(id) }
      if (!directory) memoryAssistant.stop()
      else if (memoryAssistant.get(directory).busy) memoryAssistant.cancel(directory)
      await Promise.all(selected.map(([, actor]) => actor.interrupt("restart")))
      const deadline = Date.now() + (options.cancelGraceMs ?? 5_000) + 250
      while (selected.some(([, actor]) => actor.snapshot().turnId)) {
        if (Date.now() >= deadline) return false
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      for (const [id, actor] of selected) if (actors.get(id) === actor) {
        actors.delete(id)
        sessionScopes.get(id)?.dispose()
        sessionScopes.delete(id)
        scheduler.setForegroundBusy(id, false)
        activity.forget(id)
        liveTokens.forget(id)
      }
      extensions.invalidateAll()
      options.mcp?.invalidate?.(directory)
      pty.dispose(directory)
      globalSink.append({ type: "server.lifecycle", change: "disposed", ...(directory ? { directory } : {}) })
      return true
    } finally {
      if (directory) disposingDirectories.delete(directory)
      else disposingGlobal = false
    }
  }

  function legacyIdentity({ home: _home, ...identity }: BotIdentity) { return identity }

  function reportedAgent<T extends { bot?: BotIdentity | undefined }>(connection: Connection, agent: T) {
    return (!connection.client?.botHome || !botsOn()) && agent.bot?.home ? { ...agent, bot: legacyIdentity(agent.bot) } : agent
  }

  function reportedAgents(connection: Connection, report: AgentsReport) {
    return connection.client?.botHome && botsOn() ? report : { ...report, agents: report.agents.map((agent) => reportedAgent(connection, agent)) }
  }

  async function handle(connection: Connection, command: Command, localHome = false) {
    if (command.type === "hello") {
      if (!isCompatibleVersion(command.protocolVersion)) {
        send(connection, { v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "protocol_version", message: "[DAEMON]: unsupported protocol version", supported: [PROTOCOL_VERSION] } })
        return connection.socket.end()
      }
      connection.clientId = command.clientId
      connection.client = { name: command.client.name, callerAgent: command.capabilities.includes(AGENT_CALLER_CAPABILITY), botHome: command.capabilities.includes(BOT_HOME_CAPABILITY) }
      // What the client says of itself can add the agent-origin restriction, never lift the one the socket's peer earned.
      connection.agent ??= peerOrigin.declared(command.capabilities)
      connection.dialogs = !connection.remoteAddress && !connection.peer && command.capabilities.includes(DIALOGS_CAPABILITY)
      reply(connection, command.id, { ok: true, result: { protocolVersion: PROTOCOL_VERSION, buildId: options.buildId ?? "unknown", directory: connection.directory ?? options.defaultDirectory ?? process.cwd(), ...(connection.peer ? { remote: { address: connection.remoteAddress, tokenName: connection.peer.name, readOnly: connection.peer.readOnly } } : {}) } })
      // A new terminal shows the last known quota immediately instead of waiting for the next response.
      for (const quota of store.latestQuota()) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: quota })
      // The code graph's last counts per project (a local terminal's footer); none is computed here.
      if (!connection.remoteAddress && !connection.peer) for (const status of options.codegraphStatus?.snapshot() ?? []) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: codegraphEvent(status) })
      // Children that wait for approval now, for a terminal that opens while they do.
      if (isHumanTerminal(connection)) for (const waiting of childApprovals?.snapshot() ?? []) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: { type: "children.waiting", gseq: 0, at: clock.now(), ...waiting } })
      // Summaries written ahead that are being written or ready now.
      if (!connection.remoteAddress && !connection.peer) for (const ahead of aheadHostReady?.snapshot() ?? []) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: ahead })
      // Whether the graph indexes this terminal's folder, so its footer can say a skip before the first turn; measured once, in the background.
      if (!connection.remoteAddress && !connection.peer && connection.directory) void publishGraphGate(connection.directory)
      send(connection, { v: PROTOCOL_VERSION, kind: "global", body: usageToday.snapshot() })
      // The PR reviews running now, for a terminal that opens while one does.
      const reviewing = isHumanTerminal(connection) ? prReview?.activity() ?? [] : []
      if (reviewing.length) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: reviewActivityEvent(reviewing) })
      if (hostLoadShown && isHumanTerminal(connection)) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: hostLoadShown })
      const update = releases.notice()
      if (update) send(connection, { v: PROTOCOL_VERSION, kind: "global", body: { type: "release.available", gseq: 0, at: clock.now(), ...update } })
      return
    }
    const cached = recentCommands.get(cacheKey(connection, command.id))
    if (cached && command.type !== "trace.configure") return send(connection, cached)
    // A retry of a command that ran and whose large answer was let go: a read runs again, anything else could undo a newer change.
    if (!cached && recentCommands.dropped(cacheKey(connection, command.id)) && !isReadOnlyCommand(command.type) && !REREAD_SAFE.has(command.type)) {
      return reply(connection, command.id, { ok: false, code: "duplicate_command", message: "[DAEMON]: this command already ran and its answer was too large to keep; read the current state instead of sending it again" })
    }
    if (!connection.clientId) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: hello required first" })
    // A sub-agent or workflow task of a hub chat that is not here yet is copied (read-only) the first time a terminal asks for it.
    if (syncOpenChild && !connection.peer && !connection.remoteAddress && (command.type === "client.subscribe" || command.type === "session.get" || command.type === "session.inspect" || command.type === "session.events") && !store.hasSession(command.sessionId)) await syncOpenChild(command.sessionId)
    // A change to files or a terminal for a chat the hub owns would act on this machine's copy of the project, not the chat's: it is refused, naming where it would act.
    if (syncHubOf && !connection.peer && !connection.remoteAddress && (command.type === "git.commit" || command.type === "git.push" || command.type === "git.pr.create" || command.type === "git.publish" || command.type === "git.init" || command.type === "file.edit" || command.type === "pty.create") && command.sessionId) {
      const owner = syncHubOf(command.sessionId)
      if (owner) return reply(connection, command.id, { ok: false, code: "forbidden", message: `[SYNC]: this chat runs on ${owner.hub}, so ${command.type.replace(".", " ")} here would act on this machine's copy of the project (${command.type === "pty.create" ? "its terminal" : "its files"}), not on the chat's; do it on ${owner.hub}, or start a chat in this folder here` })
    }
    // What only the machine that runs a chat can do: stopping, pausing or ending its background work here would change nothing there, so it says so instead of answering ok.
    if (syncHubOf && !connection.peer && !connection.remoteAddress && (command.type === "background.stop" || command.type === "session.control") && !syncRoute?.(command)) {
      const owner = syncHubOf(command.sessionId)
      if (owner) return reply(connection, command.id, { ok: false, code: "forbidden", message: `[SYNC]: this chat runs on ${owner.hub}, so ${command.type === "session.control" ? command.action : "stopping its background work"} is done there; Esc still cancels its running turn from here` })
    }
    // A chat the hub owns runs on the hub: this daemon forwards the prompt, the cancel or the answer, and a new chat in the hub's folder, and the turn comes back through the mirror.
    // It happens here, after the admission checks and the command deduplication of handleOnce: an agent-origin client is held to its own rules, and a retry gets the first answer.
    // What a device is not trusted with, or would only change here, says so with the reason; the rest of a hub chat's commands are forwarded below.
    if (syncRefusal && !connection.peer && !connection.remoteAddress) {
      const refused = syncRefusal(command)
      if (refused) return reply(connection, command.id, { ok: false, code: "forbidden", message: refused })
    }
    if (syncRoute && !connection.peer && !localHome) {
      const forward = syncRoute(command)
      if (forward) {
        // A chat started from a session's shell is capped by that session's mode and registered as its child; the hub knows neither.
        if (command.type === "session.create" && (connection.agent || command.agent && connection.client?.callerAgent)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a session's shell cannot start a chat on the hub; start it from a terminal" })
        const done = await forward(command)
        if (done.ok && command.type === "session.agent.set" && done.result && !connection.client?.botHome) {
          const report = AgentsReport.safeParse(done.result)
          if (report.success) return reply(connection, command.id, { ok: true, result: reportedAgents(connection, report.data) })
        }
        if (done.ok) return reply(connection, command.id, { ok: true, ...(done.result ? { result: done.result } : {}) })
        // The model list of a hub chat is the hub's (its catalog, the model and effort in force there); a hub that cannot answer leaves the local list, which still serves the picker.
        if (command.type !== "models.list") {
          const refused = command.type === "user.submit" && syncGuard?.(command.sessionId, "queue.added")
          return reply(connection, command.id, { ok: false, code: "forbidden", message: refused ? `${refused} (${done.message.replace(/^\[SYNC\]: /, "")})` : done.message })
        }
      }
    }
    // A workflow run of the hub (listed here by `workflow.list`) is read and controlled on the hub; the answer comes back as the hub gave it.
    if (syncHubWorkflows && !connection.peer && !connection.remoteAddress && "workflowId" in command) {
      const done = await syncHubWorkflows.forward(command as Parameters<NonNullable<typeof syncHubWorkflows>["forward"]>[0])
      if (done) return reply(connection, command.id, done)
    }
    if (command.type.startsWith("loop.") && command.type !== "loop.list") await lazyLoops.load()
    // What a remote client's loop command limits (docs/remote.md, "What a peer's turn starts"): creating or editing content limits the loop until the
    // machine's own user edits or confirms it; firing limits that one run; pausing, resuming, stopping, accepting and deleting limit nothing.
    const added = peerLimits(connection)
    if (command.type === "loop.activate" && !added) { const loop = loops.get(command.loopId as Parameters<typeof loops.get>[0]); if (loop) { toolInheritance.clearLoop(loop.loopId, loop.sessionId); loops.mark(loop.loopId, undefined) } }
    const fired = command.type === "loop.fire" || command.type === "loop.control" && command.action === "run" ? loops.get(command.loopId as Parameters<typeof loops.get>[0]) : undefined
    if (added && fired) toolInheritance.limitRun(fired.loopId, added, fired.runs)
    return dispatchCommand(connection as AdmittedConnection, command)
  }

  /**
   * The commands are answered by a dozen functions of about 20 KB of source each instead of one of 280 KB. The runtime throws away
   * the compiled form of a function that has not been compiled to machine code a few seconds after compiling it, at its next full
   * collection, and compiles it again on its next call: one function held every command, so a command after a pause (a prompt, the
   * end of a turn, the status the terminal asks for) paid about 40 ms to compile all of them. Now it pays for its own slice.
   * A command goes to the slice whose source holds its `case` (`routesOf`); a slice answers `UNHANDLED` for a command it does not
   * hold, and a command the routes miss tries the slices in turn and the one that answered is remembered.
   */
  let commandSlices: CommandSlice[] | undefined
  let sliceOf: Map<string, CommandSlice> | undefined
  async function dispatchCommand(connection: AdmittedConnection, command: Command): Promise<void> {
    commandSlices ??= [commands1, commands2, commands3, commands4, commands5, commands6, commands7, commands8, commands9, commands10, commands11, commands12, commands13]
    sliceOf ??= routesOf(commandSlices)
    const routed = sliceOf.get(command.type)
    if (routed && await routed(connection, command) !== UNHANDLED) return
    for (const slice of commandSlices) {
      if (slice === routed) continue
      if (await slice(connection, command) === UNHANDLED) continue
      sliceOf.set(command.type, slice)
      return
    }
  }

  async function commands1(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "huddle.create": case "huddle.add": case "huddle.list": case "huddle.read": case "huddle.post": {
        const disabled = () => reply(connection, command.id, { ok: false, code: "forbidden", message: "Huddle is part of the full tier. Enable it with /tier huddle on." })
        if (!huddleOn()) return disabled()
        const ids = [command.sessionId, ...(command.type === "huddle.create" ? command.members : command.type === "huddle.add" ? [command.member] : [])]
        const base = connection.directory ?? (connection.remoteAddress ? options.defaultDirectory ?? process.cwd() : store.sessionDirectory(command.sessionId))
        for (const id of ids) {
          const directory = store.sessionDirectory(id)
          if (!directory) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
          if (sessionTargetAllowed(connection.directory, directory, isReadOnlyCommand(command.type)) === false) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Session outside selected workspace" })
          if (connection.remoteAddress && !knownProjectDirectory(directory) || !base || usageProject(canonicalDir(directory)).id !== usageProject(canonicalDir(base)).id) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Session outside selected workspace" })
        }
        try {
        const host = await huddles()
        if (!huddleOn()) return disabled()
        const view = host.forSession(command.sessionId)
        const result = command.type === "huddle.create" ? host.create(command.sessionId, command.members, command)
          : command.type === "huddle.add" ? host.add(command.sessionId, command.room, command.member)
          : command.type === "huddle.list" ? view.list()
          : command.type === "huddle.read" ? view.read(command.room, command.before, command.limit)
          : view.post(command.room, command.post, command)
        if (!result.ok) return reply(connection, command.id, { ok: false, code: result.reason === "not_found" ? "unknown_session" : result.reason === "invalid" || result.reason === "limit" ? "invalid_command" : "forbidden", message: result.message })
        if (command.type === "huddle.add") return reply(connection, command.id, { ok: true, result: { room: command.room } })
        const { ok: _ok, ...value } = result
        if (command.type === "huddle.read" && "messages" in result && Array.isArray(result.messages)) {
          const messages = result.messages.slice()
          let before = "before" in result ? result.before : undefined
          while (messages.length > 1 && Buffer.byteLength(JSON.stringify(messages)) > MAX_FRAME_BYTES - 8192) { messages.shift(); before = messages[0]!.number }
          return reply(connection, command.id, { ok: true, result: { messages, ...(before ? { before } : {}) } })
        }
        return reply(connection, command.id, { ok: true, result: value })
        } catch (error) {
          const busy = error instanceof Error && /SQLITE_BUSY|database is locked/i.test(error.message)
          return reply(connection, command.id, { ok: false, code: busy ? "busy" : "internal", message: busy ? "Huddle is busy" : "Huddle persistence failed" })
        }
      }
      case "tui.control.register":
      case "tui.control.send":
      case "tui.control.next":
      case "tui.control.response": {
        if (connection.remoteAddress && connection.remoteAddress !== "http" && !isLoopbackHost(connection.remoteAddress)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "TUI control is loopback only" })
        const directory = canonicalDir(command.directory)
        const key = connection.signal && connection.peer ? `http:${connection.peer.hash}` : connection
        if (command.type === "tui.control.register") {
          if (connection.signal) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "TUI registration requires a persistent client" })
          return reply(connection, command.id, tuiRequests.register(directory, connection, command.enabled, (request) => send(connection, { v: PROTOCOL_VERSION, kind: "global", body: { type: "tui.control.request", directory, ...request, gseq: 0, at: clock.now() } })))
        }
        if (command.type === "tui.control.next") return reply(connection, command.id, await tuiRequests.next(directory, key, command.timeoutMs, connection.signal, connection.peer ? () => activePeer(connection) : undefined))
        if (command.type === "tui.control.response") {
          if (!command.requestID && typeof key !== "string") return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Native TUI responses require requestID" })
          return reply(connection, command.id, tuiRequests.respond(directory, key, command.requestID, command.response))
        }
        const request = command.request
        const selected = request.path === "/tui/select-session" ? request.body.sessionID : request.path === "/tui/publish" && request.body.type === "tui.session.select" ? request.body.properties.sessionID : undefined
        if (selected) {
          const target = store.sessionDirectory(selected)
          if (!target) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
          if (canonicalDir(target) !== directory) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Session outside selected TUI project" })
        }
        return reply(connection, command.id, await tuiRequests.send(directory, command.id, request, connection.signal))
      }
      case "session.message.delete":
      case "session.part.delete":
      case "session.part.update":
        return reply(connection, command.id, messageMutations.apply(command))
      case "trace.configure":
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: trace configuration is local-only" })
        connection.trace = command.enabled
        return reply(connection, command.id, { ok: true, result: trace.report() })
      case "trace.query":
        return reply(connection, command.id, { ok: true, result: trace.report(command.sessionId, command.limit) })
      case "trace.record":
        if (connection.remoteAddress || !connection.trace) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: trace recording requires a local opted-in client" })
        trace.sample(command.sample)
        return reply(connection, command.id, { ok: true })
      case "mflow.query":
      case "mflow.change":
      case "mflow.lease": {
        try {
          const result = command.type === "mflow.query" ? await mflow.query(command.directory, command.query)
            : command.type === "mflow.change" ? await mflow.change(command.directory, command.change)
            : await mflow.lease(command.directory, `client:${connection.peer?.name ?? "unix"}:${command.clientId}`, command.lease)
          return reply(connection, command.id, { ok: true, result })
        } catch { return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Mflow request failed; check configuration, relay and lease ownership" }) }
      }
      case "prompt.status":
      case "prompt.sources":
      case "prompt.set":
      case "prompt.cycle":
      case "prompt.build":
        try {
          if (command.type === "prompt.status") return reply(connection, command.id, { ok: true, result: promptModes.status(command.directory, command.modelID) })
          if (command.type === "prompt.sources") return reply(connection, command.id, { ok: true, result: promptModes.sources(command.directory, command.modelID) })
          if (command.type === "prompt.set") return reply(connection, command.id, { ok: true, result: promptModes.set(command.directory, { ...(command.mode ? { mode: command.mode } : {}), ...(command.focusID ? { focusID: command.focusID } : {}) }) })
          if (command.type === "prompt.cycle") return reply(connection, command.id, { ok: true, result: promptModes.cycle(command.directory) })
          const packaged = await (promptPackaged ??= loadSystemPrompt())
          const directory = promptModes.status(command.directory).directory
          const mode = command.mode ?? "focus"
          const skillBlock = skills.block(directory)
          const parts = systemPartsWith({ root: directory, packaged, files: promptFilesFor(mode, extensions.prompts.read(directory)), rest: [{ id: "instructions", label: "project instructions", text: promptInstructions(directory) }, { id: "skills", label: "skills", text: skillBlock }] })
          const composed = composePromptParts(options.dir, directory, parts, { mode, fallbackModelID: promptModel(directory), ...(command.focusID ? { focusID: command.focusID } : {}), ...(command.modelID ? { modelID: command.modelID } : {}), ...(command.role ? { role: command.role } : {}), ...(command.workflow ? { workflow: command.workflow } : {}) })
          return reply(connection, command.id, { ok: true, result: promptBuildReport(composed, command) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) })
        }
      case "tui.query":
      case "tui.change":
        try {
          // The probe spends the user's quota: only a local terminal may add providers to `quotaRefresh` (a remote peer may still turn it off or leave it alone).
          if (command.type === "tui.change" && (connection.remoteAddress || connection.peer) && ["apply", "apply-preset", "rollback"].includes(command.input.operation)) {
            const planned = tuiControl.run({ ...command.input, dryRun: true }).profile.quotaRefresh
            const current = JSON.stringify(normalizeQuotaRefresh(tuiControl.run({ operation: "profile" }).profile.quotaRefresh))
            if (normalizeQuotaRefresh(planned).length && JSON.stringify(normalizeQuotaRefresh(planned)) !== current) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: quota refresh spends this machine's quota: turn it on from a local terminal" })
          }
          const result = tuiControl.run(command.type === "tui.query" ? { operation: command.operation } : command.input)
          if (result.backupId) globalSink.append({ type: "tui.changed", profile: result.profile as Record<string, never> })
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) })
        }
      case "session.create": {
        if (!command.directory) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[BOT]: no working folder" })
        // `hub: true` is taken off when the chat is sent to the hub: here it means no hub took it (sync off, or a client that is not this machine's own).
        if (command.hub === true) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a chat on the hub needs sync on this machine (`mendcode sync`); nothing was created here" })
        if (!connection.remoteAddress && !connection.peer) void publishGraphGate(command.directory)
        if ((connection.remoteAddress || connection.peer) && command.choice && ["opencode", "cursor"].includes(command.choice.model.split(":")[0]!)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: this engine runs local tools and is local only" })
        let selectedAgent = command.agent
        if (!selectedAgent) {
          const settings = store.settings.get()
          const agent = settings.projectConfig?.[canonicalDir(command.directory)]?.defaultAgent ?? settings.defaultAgent
          if (agent && !agents.selectable(command.directory, agent)) selectedAgent = agent
        }
        if (command.parentId && !store.hasSession(command.parentId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown parent session" })
        const problem = (command.choice ? invalidChoice(command.choice, options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }) : undefined) ?? (selectedAgent ? agents.selectable(command.directory, selectedAgent) : undefined)
        if (problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem}` })
        try { selectedAgent ??= agents.defaultName(command.directory) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${error instanceof Error ? error.message : String(error)}` }) }
        if (command.reuseEmpty && !command.parentId && !command.title && !command.choice && !command.agent) {
          const spare = takeEmptySession(command.directory)
          if (spare) return reply(connection, command.id, { ok: true, result: { sessionId: spare, reused: true } })
        }
        // A client that asks to reuse (`reuseEmpty`) and names a model gets the empty chat an earlier create of its own left behind (its first turn failed or was refused), set to that model.
        if (command.reuseEmpty && !command.parentId && !command.title && !command.agent && command.choice) {
          const spare = store.emptySessions.list({ directory: command.directory, explicit: true, anyModel: true })[0]
          if (spare) {
            store.setSessionModel(spare.sessionId, command.choice)
            store.meta.set(pickedModelKey(spare.sessionId), "1")
            return reply(connection, command.id, { ok: true, result: { sessionId: spare.sessionId, reused: true } })
          }
        }
        const id = ids("session")
        store.createSession({ id, directory: command.directory, title: command.title ?? "", origin: connectionOrigin(connection), ...(command.parentId ? { parentId: command.parentId } : {}) })
        // Made on purpose by an API client: never reused, hidden or removed as an empty chat.
        const explicit = !command.title && (!command.reuseEmpty || connection.remoteAddress === "http")
        if (explicit) store.emptySessions.markExplicit(id)
        if (command.reuseEmpty && !explicit && !command.title && !command.choice && !command.agent && !command.parentId) quietEmpties.add(id)
        sessionSharing.created(id)
        if (command.title) store.meta.set(`session.title.manual:${id}`, "true")
        if (command.choice) store.setSessionModel(id, command.choice)
        if (selectedAgent && selectedAgent !== "plan" && selectedAgent !== "build") store.setSessionAgent(id, selectedAgent)
        // Noted before the list hears of the chat, so its first row already stands under the one that started it.
        if (connection.agent) startedByAgent(connection.agent, id)
        if (!command.parentId) await openedFrom(connection.agent?.sessionId, id)
        announceSession(id, command.directory, command.parentId)
        const actor = actorFor(id)
        publishActivity(id, "idle", true)
        // New sessions start in the user's default permission mode, recorded as a normal event.
        const usual = connection.peer?.scope === "sync-run" ? (store.settings.get().syncRunPermission ?? "edits") : selectedAgent === "plan" ? "plan" : defaultPermissionFor(store.settings.get(), command.directory)
        // A session started from a session's shell never begins with more authority than the session that started it.
        const mode = connection.agent ? agentGate.cap(connection.agent, usual ?? "ask") : usual
        if (actor && mode && mode !== "ask") await actor.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: id, mode })
        return reply(connection, command.id, { ok: true, result: { sessionId: id } })
      }
      case "session.fork": {
        const source = store.sessionInfo(command.sessionId)
        if (!source) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (command.handoffGoal !== undefined) {
          if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Handoff context is local only" })
          if (!featureOn(store.settings.get(), "handoff")) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Enable handoff with /tier handoff on (balanced tier)" })
          if (command.atItemId || command.beforeItemId || command.transcript || command.readOnly) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Handoff cannot select a fork point or side chat" })
          if (actors.get(command.sessionId)?.snapshot().foreground !== undefined && actors.get(command.sessionId)?.snapshot().foreground !== "idle") return reply(connection, command.id, { ok: false, code: "busy", message: "Wait for the current turn before handing off" })
          const safeGoal = captured(command.sessionId, command.handoffGoal)
          if ("ok" in safeGoal) return reply(connection, command.id, safeGoal)
          const recent = history.portableTurns({ sessionId: command.sessionId, turns: store.turns.list(command.sessionId).filter((turn) => !turn.reverted), maxChars: 16_000, keepFirst: true })
          const context = planHandoff({ turns: recent.turns, skipped: recent.skipped, capTokens: 3000, fromStart: true, sessionId: command.sessionId }).body
          const first = store.engineMessages.first(command.sessionId, "native") as import("@mendcode/engine-native").ModelMessage | undefined
          const seed = focusedHandoff(first ? [first] : [], safeGoal.text, context, store.limitCheckpoints.get(command.sessionId)?.summary)
          const id = ids("session")
          store.createSession({ id, directory: source.directory, title: `handoff: ${safeGoal.text}`.slice(0, 200), origin: connectionOrigin(connection) })
          store.handoff.queueContext({ sessionId: id, fromSessionId: command.sessionId, title: "Focused handoff", text: seed })
          store.sessionTree.recordFork({ sessionId: id, parentId: command.sessionId })
          store.setSessionModel(id, store.sessionModel(command.sessionId))
          store.setSessionAgent(id, store.sessionAgent(command.sessionId))
          inheritPickedModel(command.sessionId, id)
          announceSession(id, source.directory)
          const actor = actorFor(id)
          const mode = store.permissionModeOf(command.sessionId)
          if (actor && mode !== "ask") await actor.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: id, mode })
          return reply(connection, command.id, { ok: true, result: { sessionId: id, tokens: estimateTokens(seed.length) } })
        }
        // A fork at a message is checked before anything is created: a refused one leaves no empty session behind.
        if (command.atItemId && command.beforeItemId) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: use atItemId or beforeItemId" })
        const entries = command.transcript ? history.timeline(command.sessionId) : undefined
        const target = command.atItemId ?? (command.transcript && entries?.ok ? entries.result.entries.filter((entry) => !entry.reverted).at(-1)?.itemId : undefined)
        const point = command.beforeItemId ? history.forkBefore({ sessionId: command.sessionId, itemId: command.beforeItemId }) : target ? history.forkPoint({ sessionId: command.sessionId, itemId: target }) : undefined
        if (point && !point.ok) return reply(connection, command.id, point)
        const id = ids("session")
        const title = command.title ?? (command.readOnly ? `side: ${source.title || "untitled"}` : `fork: ${source.title || "untitled"}`)
        store.createSession({ id, directory: source.directory, title: title.slice(0, 200), origin: connectionOrigin(connection) })
        // A fork of a limited session (a workflow agent, a loop run, a peer's sub-agent) holds the limits of the session it came from.
        toolInheritance.stamp(id, toolInheritance.stamped(command.sessionId))
        store.meta.set(`session.title.manual:${id}`, "true")
        let branch: ReturnType<typeof store.forkConversation> | undefined
        try {
          branch = point?.ok && point.result.turnId ? store.forkConversation(command.sessionId, id, { throughTurnId: point.result.turnId, cuts: point.result.cuts, ...("beforeSeq" in point.result && point.result.beforeSeq !== undefined ? { beforeSeq: point.result.beforeSeq } : {}) }) : undefined
        } catch (error) {
          // The point was checked above, so this is a store fault: leave no half-made session behind.
          store.deleteSession(id)
          return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: fork failed: ${error instanceof Error ? error.message : String(error)}` })
        }
        const copied = branch ? branch.messages : command.beforeItemId ? 0 : store.copyConversation(command.sessionId, id)
        store.sessionTree.recordFork({ sessionId: id, parentId: command.sessionId, ...(target ? { atItemId: target, atPreview: store.turns.byItem(command.sessionId, target)?.preview ?? "" } : {}) })
        const carried = history.timeline(id)
        if (carried.ok) store.sessionTree.copyLabels(command.sessionId, id, new Set(carried.result.entries.map((entry) => entry.itemId)))
        if (command.transcript || command.beforeItemId) {
          store.setSessionModel(id, store.sessionModel(command.sessionId))
          store.setSessionAgent(id, store.sessionAgent(command.sessionId))
          inheritPickedModel(command.sessionId, id)
        }
        // Claude Code and ACP agents keep their conversation themselves and it is not forked: the fork's first turn on one hands over the copied transcript, within the handoff cap.
        portable.inherit({ parent: command.sessionId, fork: id })
        if (connection.agent) startedByAgent(connection.agent, id)
        await openedFrom(connection.agent?.sessionId, id)
        announceSession(id, source.directory)
        const actor = actorFor(id)
        publishActivity(id, "idle", true)
        // A side chat reads and answers only; a plain fork keeps the source's permission mode.
        const kept = command.readOnly ? "plan" : store.permissionModeOf(command.sessionId)
        const mode = connection.agent ? agentGate.cap(connection.agent, kept) : kept
        if (actor && mode !== "ask") await actor.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: id, mode })
        return reply(connection, command.id, { ok: true, result: { sessionId: id, copied, ...(branch ? { events: branch.events } : {}) } })
      }
      case "session.undo": {
        if (command.cancelRunning) {
          const actor = actors.get(command.sessionId)
          const turnId = actor?.snapshot().turnId
          if (actor && turnId) {
            await actor.handle({ id: ids("command"), clientId: command.clientId, type: "turn.cancel", sessionId: command.sessionId, turnId })
            const deadline = Date.now() + (options.cancelGraceMs ?? 5000) + 250
            while (actor.snapshot().turnId === turnId && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
          }
        }
        const undone = history.undo({ sessionId: command.sessionId, force: command.force, clientId: command.clientId, atItemId: command.atItemId, atPartId: command.atPartId })
        // Claude Code keeps its own conversation: it is cut before the undone message too, so the model forgets it as MendCode does.
        if (undone.ok && !undone.result.history.tracked && store.engineBindings.get(command.sessionId, "claude") !== undefined && engine.rewind) {
          const first = undone.result.itemId ? store.turns.byItem(command.sessionId, undone.result.itemId)?.turnId : undone.result.turnIds.length === 1 ? undone.result.turnIds[0] : undefined
          if (first && await engine.rewind({ sessionId: command.sessionId, turnId: first as Parameters<NonNullable<typeof engine.rewind>>[0]["turnId"] }).catch(() => false)) {
            const notes = undone.result.notes.filter((note) => !note.startsWith("The model's history lives in an external engine"))
            if (store.engineBindings.get(command.sessionId, "codex") === undefined) return reply(connection, command.id, { ok: true, result: { ...undone.result, notes, history: { ...undone.result.history, tracked: true } } })
          }
        }
        return reply(connection, command.id, undone)
      }
      case "session.redo":
        return reply(connection, command.id, history.redo({ sessionId: command.sessionId, force: command.force, clientId: command.clientId, all: command.all }))
      case "session.history":
        return reply(connection, command.id, readSessionHistory(store, command))
      case "session.timeline":
        return reply(connection, command.id, history.timeline(command.sessionId))
      default: return UNHANDLED
    }
  }

  async function commands2(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "session.tree": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        // The tree of a sub-agent starts at the session that started it, so its siblings and parent show.
        let anchor: SessionId = command.sessionId
        for (let hops = 0; hops < 12; hops++) {
          const parent = store.sessionInfo(anchor)?.parentId as SessionId | undefined
          if (!parent || !store.hasSession(parent)) break
          anchor = parent
        }
        // One read of the settings and the sessions' parents for the whole tree: asked per node, a tree of a
        // project with a few hundred sub-agents held the daemon for a third of a second each time a chat was opened.
        const settings = store.settings.get()
        const modelOf = (id: SessionId) => resolveModel({ role: "main", session: store.sessionModel(id), roles: rolesFor(settings, store.sessionDirectory(id)), catalog }).model
        const childrenOf = store.sessionChildIndex()
        // A tree of hundreds of sub-agents is put together a few milliseconds at a time: the other terminals go on meanwhile.
        const rest = pacer()
        const stateOf = (id: SessionId) => ((actors.get(id)?.snapshot().foreground ?? "idle") === "idle" ? "idle" : "running")
        const family = store.sessionTree.family(anchor)
        const nodes: Array<Record<string, unknown>> = family.map((node, index) => ({
          ...node,
          current: node.sessionId === command.sessionId,
          labels: store.sessionTree.labels(node.sessionId).slice(0, 200).map((label) => ({ itemId: label.itemId, label: label.label, preview: store.turns.byItem(node.sessionId, label.itemId)?.preview ?? "" })),
          kind: "fork",
          model: modelOf(node.sessionId),
          state: stateOf(node.sessionId),
          ...(node.parentId && index < TREE_MERGE_COUNTS ? { unmerged: portable.unmerged(node.sessionId) } : {}),
        }))
        // Daemon-owned tasks and bridge-created sessions share one bounded lineage. A peer sees no result text.
        const known = new Set(family.map((node) => node.sessionId as string))
        const local = !connection.remoteAddress && !connection.peer
        const addTasks = async (parent: SessionId, depth: number): Promise<void> => {
          if (depth > TREE_TASK_DEPTH) return
          const children = childrenOf(parent)
          if (!children.length) return
          const childTasks = new Map(visibleTasks(store.tasks.list(parent)).map((task) => [task.taskId, task]))
          for (const id of children.slice(0, TREE_NODES)) {
            if (nodes.length >= TREE_NODES) break
            if (!known.has(id)) {
              known.add(id)
              await rest()
              const info = store.sessionSummary(id)
              if (!info) continue
              const task = childTasks.get(id)
              const bridgeChild = Boolean(store.meta.get(`orchestration.lineage:${id}`))
              const last = store.lastTurnStatus(id)
              const state = task?.state ?? (store.pendingRequestsOf(id).length ? "needs_input" : stateOf(id) === "running" ? "running" : last ?? "idle")
              let result = task?.result ?? ""
              if (local && bridgeChild && !task) {
                const events = store.readAfter(id, Math.max(0, (store.lastSeq(id) ?? 0) - 200), 200)
                const answer = events.findLast((event) => event.type === "item.completed" && store.itemStart(id, event.itemId)?.kind === "agent_message")
                if (answer?.type === "item.completed") result = answer.text ?? ""
              }
              const headline = local ? oneLine(secrets.mask(id, result).split("\n").find((line) => line.trim()) ?? "", 160) : ""
              nodes.push({
                sessionId: id, parentId: parent, title: task?.description ?? info.title, directory: info.directory, createdAt: info.createdAt, updatedAt: info.updatedAt, archived: info.archivedAt !== undefined,
                current: id === command.sessionId, labels: [], kind: task || bridgeChild ? "task" : "fork", model: modelOf(id), state,
                ...(task ? { agent: task.agent, description: task.description } : {}),
                ...(headline ? { headline } : {}),
              })
              await addTasks(id, depth + 1)
            }
          }
        }
        for (const node of family) await addTasks(node.sessionId, 1)
        return reply(connection, command.id, { ok: true, result: { current: command.sessionId, nodes } })
      }
      case "session.merge": {
        // Merge-back reads one session's transcript and writes context into another: this machine's user, or a device whose run token may follow both chats (`syncRunRefusal` checked them).
        if ((connection.remoteAddress || connection.peer) && connection.peer?.scope !== "sync-run") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: merge reads local sessions and is local only" })
        const merged = portable.merge({ fork: command.sessionId, ...(command.intoSessionId ? { into: command.intoSessionId } : {}) })
        return reply(connection, command.id, merged.ok ? { ok: true, result: merged.result } : merged)
      }
      case "session.label": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const turn = store.turns.byItem(command.sessionId, command.itemId)
        if (!turn || turn.notice) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: that item is not a user message of this session" })
        const label = store.sessionTree.setLabel(command.sessionId, command.itemId, redactSecrets(command.label ?? "").text)
        return reply(connection, command.id, { ok: true, result: { itemId: command.itemId, ...(label ? { label } : {}) } })
      }
      case "session.recap": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const last = store.lastSeq(command.sessionId) ?? 0
        const cached = command.refresh ? undefined : store.sessionTree.recap(command.sessionId, last)
        if (cached) return reply(connection, command.id, { ok: true, result: { text: cached.text, at: cached.updatedAt, cached: true } })
        if (!options.complete) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: recap needs the native engine" })
        const prompt = recapPrompt(visibleEvents(store.readAfter(command.sessionId, Math.max(0, last - 4_000), 4_000)))
        if (!prompt) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: nothing to recap yet" })
        const roles = rolesFor(store.settings.get(), store.sessionInfo(command.sessionId)?.directory)
        const model = options.models?.selectable ? resolveModel({ role: "aside", session: store.sessionModel(command.sessionId), roles, catalog: options.models }) : undefined
        try {
          const text = recapText(redactSecrets(await completeBudgeted!({ system: RECAP_SYSTEM, prompt, signal: AbortSignal.timeout(RECAP_TIMEOUT_MS), ...(model ? { model } : {}), auxiliary: { role: "recap", sessionId: command.sessionId } })).text)
          if (!text) return reply(connection, command.id, { ok: false, code: "internal", message: "[DAEMON]: the model returned an empty recap" })
          store.sessionTree.putRecap(command.sessionId, last, text)
          return reply(connection, command.id, { ok: true, result: { text, at: clock.now(), cached: false } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: ${(error instanceof Error ? error.message : String(error)).slice(0, 500)}` })
        }
      }
      case "whatsnew.ask": {
        // It reads this machine's memories, settings and session titles: a local terminal only (docs/whats-new.md).
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: /whatsnew reads local memories and settings and is local only" })
        const saved = store.settings.get()
        if (!featureOn(saved, "whats_new", { safeMode: options.safeMode })) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: /whatsnew is off in this tier (/tier whats_new on)" })
        if (!completeBudgeted) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: /whatsnew needs the native engine; /whatsnew all lists the changes" })
        const { checkSuggestions, parseWhatsNew, readWhatsNewCache, whatsNewContext, whatsNewRequest, writeWhatsNewCache, WHATS_NEW_TIMEOUT_MS } = await import("./whats-new")
        const directory = command.directory
        const memoryOn = memorySettings(saved, directory).memoryEnabled !== false
        const context = whatsNewContext({
          memories: memoryOn ? store.memories.list({ directory, status: "saved", profile: areaOf(saved, directory) }) : [],
          settings: effectiveSettings(saved, { safeMode: options.safeMode }),
          sessions: store.listSessions({ directory, limit: 30 }),
        })
        const request = whatsNewRequest({ version: command.version, changes: command.changes, context })
        const roles = rolesFor(saved, directory)
        const session = command.sessionId && store.hasSession(command.sessionId) ? store.sessionModel(command.sessionId) : undefined
        const model = resolveModel({ role: "aside", session, roles, catalog })
        const savedAnswer = command.cacheKey ? readWhatsNewCache(options.dir, command.cacheKey) : undefined
        const shown = { model: savedAnswer?.model ?? model.model, estimate: request.estimate, memories: context.memories.length, sessions: context.sessions.length, ...(savedAnswer ? { cached: true } : {}) }
        if (command.dryRun) return reply(connection, command.id, { ok: true, result: shown })
        // The same version and changelog content were summarized before: no model call (docs/whats-new.md).
        if (savedAnswer) return reply(connection, command.id, { ok: true, result: { ...shown, suggestions: checkSuggestions(parseWhatsNew(savedAnswer.text), { settings: saved, check: (patch) => store.settings.check(patch) }) } })
        let usage: BudgetUsage | undefined
        try {
          // A second terminal asking the same version and content while the first answer is being written waits for it: one model call per key.
          const waiting = command.cacheKey ? whatsNewInflight.get(command.cacheKey) : undefined
          const answer = waiting ?? (async () => {
            const text = redactSecrets(await completeBudgeted({ system: request.system, prompt: request.prompt, signal: AbortSignal.timeout(WHATS_NEW_TIMEOUT_MS), ...(options.models?.selectable ? { model } : {}), auxiliary: { role: "whatsNew", directory, ...(command.sessionId ? { sessionId: command.sessionId } : {}) }, onUsage: (value) => { usage = value } })).text
            if (command.cacheKey && text.trim()) writeWhatsNewCache(options.dir, { key: command.cacheKey, model: model.model, text })
            return text
          })()
          if (!waiting && command.cacheKey) {
            const key = command.cacheKey
            whatsNewInflight.set(key, answer)
            const clear = () => { whatsNewInflight.delete(key) }
            answer.then(clear, clear)
          }
          const text = await answer
          const suggestions = checkSuggestions(parseWhatsNew(text), { settings: saved, check: (patch) => store.settings.check(patch) })
          const cost = usage ? usage.costMicros ?? budgets.price(usage) : undefined
          return reply(connection, command.id, { ok: true, result: { ...shown, suggestions, ...(usage ? { usage: { input: usage.input, output: usage.output, ...(cost !== undefined ? { costMicros: cost } : {}) } } : {}) } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: ${(error instanceof Error ? error.message : String(error)).slice(0, 500)}` })
        }
      }
      default: return UNHANDLED
    }
  }

  async function commands3(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "session.export":
        return reply(connection, command.id, history.export(command))
      case "console.get": case "console.listOrgs": case "console.configure": case "console.login": case "console.poll": case "console.cancel": case "console.logout": case "console.switchOrg": case "console.open": case "console.accounts":
      case "session.share.get": case "session.share": case "session.share.sync": case "session.unshare": {
        const consoleHttp = connection.remoteAddress === "http" && ["console.get", "console.listOrgs", "console.switchOrg"].includes(command.type)
        if (connection.remoteAddress && command.type !== "session.share.get" && !consoleHttp) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Console and sharing control is local only" })
        try {
          let result: unknown
          switch (command.type) {
            case "console.get": result = await consoleService.get(); break
            case "console.accounts": result = await consoleService.snapshot(); break
            case "console.listOrgs": result = await consoleService.listOrgs(); break
            case "console.configure": result = await consoleService.configure({ enabled: command.enabled, ...(command.url ? { url: command.url } : {}), ...(command.tokenFile ? { tokenFile: command.tokenFile } : {}) }); break
            case "console.login": result = await consoleService.login(command.url); break
            case "console.poll": result = await consoleService.poll(command.loginID); break
            case "console.cancel": result = await consoleService.cancel(command.loginID); break
            case "console.logout": result = await consoleService.logout(command.accountID); break
            case "console.switchOrg": result = await consoleService.switchOrg(command.accountID, command.orgID); break
            case "console.open": result = await consoleService.open(command.target, command.loginID); break
            case "session.share.get": result = sessionSharing.status(command.sessionId); break
            case "session.share": result = await sessionSharing.create(command.sessionId); break
            case "session.share.sync": result = await sessionSharing.sync(command.sessionId); break
            case "session.unshare": result = await sessionSharing.remove(command.sessionId); break
          }
          return reply(connection, command.id, { ok: true, result: result as Record<string, unknown> })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error && !error.name.startsWith("Zod") ? error.message.slice(0, 500) : "Console operation failed" }) }
      }
      case "session.share.static": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Sharing control is local only" })
        try { return reply(connection, command.id, { ok: true, result: await staticShare.handle(command) as Record<string, unknown> }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[SHARE]: ${redactSecrets(error instanceof Error ? error.message : "Share operation failed").text.slice(0, 500)}` }) }
      }
      case "session.dirs": {
        // A directed bot creation checks the path, never lists a full peer's folder contents.
        if (command.expectedDeviceId || command.resolveOnly) {
          if (!connection.peer || connection.peer.scope || connection.peer.readOnly) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a bot chat needs full device access" })
          const directory = await (await import("./sync/run-folders")).resolveFolder({ base: options.defaultDirectory ?? process.cwd(), requested: command.path })
          if (!directory) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[BOT]: the usual folder is missing or inaccessible on this device" })
          return reply(connection, command.id, { ok: true, result: { directory } })
        }
        // Subfolder names of a folder, for `/cd` completion of a chat a device runs here (docs/sync.md): local clients and run tokens only, and a run token only inside the folders this machine already works in.
        const run = connection.peer?.scope === "sync-run"
        if (connection.remoteAddress && !run) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: listing folders is local only" })
        // Without a chat the folder is this machine's own as the hub: a device browsing it to start a chat here (a run token only).
        if (!command.sessionId && !run) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: folders are listed for a chat, or on the sync hub (mendcode sync enable REMOTE)" })
        const base = command.sessionId ? store.sessionDirectory(command.sessionId) : canonicalDir(options.defaultDirectory ?? process.cwd())
        if (!base) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const listed = await (await import("./sync/run-folders")).listFolders({ base, requested: command.path, allowed: (directory) => !run || knownProjectDirectory(directory) })
        if ("refusal" in listed) return reply(connection, command.id, { ok: false, code: run ? "forbidden" : "invalid_command", message: listed.refusal })
        return reply(connection, command.id, { ok: true, result: listed })
      }
      case "session.cd": {
        const run = connection.peer?.scope === "sync-run"
        if (connection.remoteAddress && !run) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: changing a session directory is local only" })
        if (run) {
          // A device moves a chat of this machine only inside the folders it already works in, and not while another machine writes it.
          const folders = await import("./sync/run-folders")
          const target = await folders.resolveFolder({ base: store.sessionDirectory(command.sessionId) ?? "/", requested: command.path })
          if (!target) return reply(connection, command.id, { ok: false, code: "invalid_command", message: folders.FOLDER_MISSING })
          if (!knownProjectDirectory(target)) return reply(connection, command.id, { ok: false, code: "forbidden", message: folders.FOLDER_OUTSIDE })
          const held = syncGuard?.(command.sessionId, "session.workspace.changed")
          if (held) return reply(connection, command.id, { ok: false, code: "forbidden", message: held })
        }
        try { return reply(connection, command.id, { ok: true, result: (await projectRestService()).cd(command.sessionId, command.path) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: error instanceof ProjectRestError ? error.code : "invalid_command", message: error instanceof ProjectRestError ? `[DAEMON]: ${error.message}` : "[DAEMON]: directory change failed" }) }
      }
      case "session.import": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[IMPORT]: import reads local files and is local only" })
        const imported = await transfers.import(command)
        if (imported.ok) announceSession(imported.result.sessionId, command.directory)
        return reply(connection, command.id, imported)
      }
      case "setup.import": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[IMPORT]: setup import reads local files and is local only" })
        try {
          const setupImport = (await import("./setup-import")).createSetupImport({ dir: options.dir })
          const report = await setupImport.run({ directory: command.directory, from: command.from ?? "auto", apply: command.apply === true, ...(command.only ? { only: command.only } : {}) })
          const servers = report.items.filter((item) => item.kind === "mcp" && item.status === "imported")
          if (servers.length) {
            options.mcp?.invalidate?.(undefined)
            options.mcp?.invalidate?.(command.directory)
            for (const server of servers.slice(0, 50)) globalSink.append({ type: "mcp.changed", directory: command.directory, server: server.name })
          }
          return reply(connection, command.id, { ok: true, result: report })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[IMPORT]: ${redactSecrets(error instanceof Error ? error.message : "setup import failed").text.slice(0, 300)}` }) }
      }
      case "client.subscribe": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        subscribe(connection, command.sessionId, command.afterSeq)
        reply(connection, command.id, { ok: true, result: { lastSeq: store.lastSeq(command.sessionId) ?? 0 } })
        // A goal that was active when the daemon stopped goes on once someone opens its session.
        goals.opened(command.sessionId)
        syncFocus?.(command.sessionId)
        return
      }
      case "client.unsubscribe":
        connection.subscriptions.delete(command.sessionId)
        maybeEvict(command.sessionId)
        return reply(connection, command.id, { ok: true })
      default: return UNHANDLED
    }
  }

  async function commands4(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "user.submit":
      case "user.shell":
      case "queue.promote":
      case "queue.remove":
      case "queue.reorder":
      case "queue.edit":
      case "queue.steer":
      case "queue.list":
      case "turn.cancel":
      case "request.resolve":
      case "session.permission.set":
      case "session.compaction.set":
      case "session.compact": {
        const peer = Boolean(connection.remoteAddress || connection.peer)
        // A device with a run token acts on the queue of the hub chats it runs (docs/sync.md); any other remote peer may not.
        // A full token or a run token acts on the queue; a remote peer without either (a read-only token never gets here) may not.
        if (peer && !runCapablePeer(connection.peer) && ["queue.list", "queue.edit", "queue.reorder", "queue.steer"].includes(command.type)) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("run_token_scope") })
        if (peer && (command.type === "user.submit" || command.type === "session.compact")) {
          const model = command.type === "user.submit" ? command.selection?.model : command.model
          const selected = model ?? resolveModel({ role: "main", session: store.sessionModel(command.sessionId), roles: rolesFor(store.settings.get(), store.sessionDirectory(command.sessionId)), catalog })
          const refusal = remoteEngineRefusal({ engine: modelEngine(selected, catalog), model: selected.model, allowed: store.settings.get().remoteEngines, directLocal: directLocalPeer(connection) })
          if (refusal) return reply(connection, command.id, { ok: false, code: "forbidden", message: refusal })
        }
        // A retry with the same `clientRequestId` (another command id, e.g. after a reconnect) gets the first answer, never a second queued message.
        const requestKey = command.type === "user.submit" && command.clientRequestId ? `${command.sessionId}:${command.clientRequestId}` : undefined
        const earlier = requestKey ? submitRequests.get(requestKey) : undefined
        if (earlier) return reply(connection, command.id, earlier)
        if (command.type === "request.resolve" && command.decision.kind === "plan_review" && command.decision.action === "apply") {
          const record = readPlanReviews(store, command.sessionId).find((review) => review.requestId === command.requestId)
          const destination = command.decision.destination ?? record?.destination
          const directory = store.sessionDirectory(command.sessionId) ?? ""
          const hidden = destination && agents.report({ directory }).agents.some((agent) => agent.name === destination && agent.trusted && agent.hidden)
          const problem = destination === "plan" ? "plan is not an implementation destination" : hidden ? `agent ${destination} is hidden` : destination ? agents.selectable(directory, destination) : undefined
          if (problem) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${problem}` })
        }
        if (command.type === "request.resolve") {
          if (command.decision.kind === "answer" && command.decision.attachments) {
            // The images of an answer become paths the asking agent can read, before anything else takes the answer.
            const privacy = store.privacy.status()
            const refusal = syncHubOf?.(command.sessionId) ? "images in an answer need a chat that runs on this machine" : privacy.enabled || privacy.target ? "images in an answer are off while chats are stored encrypted" : undefined
            const pictured = await (await import("./answer-images")).withImagePaths(command.decision, { attached: connection.attached, read: store.readBlob, refusal })
            if ("error" in pictured) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[ATTACHMENT]: ${pictured.error}` })
            command.decision = pictured.decision
          }
          const result = childApprovals?.resolve(command, isHumanTerminal(connection)) ?? elevation?.resolve(command, isHumanTerminal(connection)) ?? extensionDialogs.resolve(command) ?? continuity.resolve(command)
          if (result) return reply(connection, command.id, result)
        }
        const actor = actorFor(command.sessionId)
        if (!actor) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if ((command.type === "user.shell" || command.type === "user.submit") && command.messageId && (store.messages.has(command.sessionId, command.messageId) || store.queueOf(command.sessionId).some((entry) => entry.messageId === command.messageId))) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: message id already exists" })
        // What the user typed or pasted becomes markers before anything sees it: the queue, the log, history, extensions, the model.
        let safe: typeof command = command
        // A command that runs as admin is approved only in the user's own terminal on this machine: never remote, a peer, a bot channel or a script.
        if (command.type === "request.resolve" && command.decision.kind !== "deny" && interactions.get(command.requestId)?.tool === ADMIN_SHELL_TOOL && !atOwnTerminal(connection)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: a command that runs as admin is approved only in a terminal on the machine that runs MendCode" })
        if (command.type === "request.resolve" && command.decision.kind !== "deny") {
          const card = interactions.get(command.requestId)
          if (card?.tool === "threads" && card.itemId && assignments.awaiting(card.sessionId, card.itemId) &&
            (command.decision.kind !== "approve" || command.decision.scope !== "once" || command.decision.remember || !atOwnTerminal(connection))) {
            return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: confirm this assignment once in your local terminal" })
          }
        }
        if (command.type === "request.resolve" && command.decision.kind === "approve" && (command.decision.memoryText !== undefined || command.decision.memoryAlways !== undefined)) {
          const pending = interactions.get(command.requestId)
          if (connection.remoteAddress || connection.peer || pending?.sessionId !== command.sessionId || pending.title !== "Save to memory?" || !["memory", "memory_graph", "remember"].includes(pending.tool ?? "")) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: memory decisions require a local memory approval" })
          if (command.decision.memoryText !== undefined) {
            const swapped = captured(command.sessionId, command.decision.memoryText)
            if ("ok" in swapped) return reply(connection, command.id, swapped)
            safe = { ...command, decision: { ...command.decision, memoryText: swapped.text } }
          }
        }
        // A settings change the model proposed that names a key only a local terminal sets is answered there, as `settings.set` would be.
        if (command.type === "request.resolve" && command.decision.kind === "answer" && (connection.remoteAddress || connection.peer)) {
          const pending = interactions.get(command.requestId)
          if (pending?.kind === "question" && pending.title === SETTINGS_PROPOSAL_LOCAL) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: this settings change names a key only the machine that runs MendCode sets; answer it there" })
        }
        // "Always allow": the rule comes from the pending request itself and is saved only after this answer is accepted.
        let remembered: { level: "project" | "user"; offer: NonNullable<ReturnType<typeof offerFor>> } | undefined
        if (command.type === "request.resolve" && command.decision.kind === "approve" && command.decision.remember) {
          if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: permission rules are saved on the machine that runs the commands" })
          const pending = interactions.get(command.requestId)
          const offer = pending?.sessionId === command.sessionId ? offerFor(pending) : undefined
          if (!offer) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: this request cannot save a rule" })
          remembered = { level: command.decision.remember.level, offer }
          safe = { ...command, decision: { kind: "approve", scope: command.decision.scope } }
        }
        if (command.type === "request.resolve" && command.decision.kind === "deny" && command.decision.reason !== undefined) {
          const swapped = captured(command.sessionId, command.decision.reason)
          if ("ok" in swapped) return reply(connection, command.id, swapped)
          safe = { ...command, decision: { ...command.decision, reason: swapped.text } }
        }
        if (command.type === "request.resolve" && command.decision.kind === "answer") {
          const swapped = safeAnswer(command.sessionId, { text: command.decision.text, answers: command.decision.answers })
          if ("ok" in swapped) return reply(connection, command.id, swapped)
          safe = { ...command, decision: { ...command.decision, text: swapped.text, ...(swapped.answers ? { answers: swapped.answers } : {}) } }
        }
        if (command.type === "queue.edit") {
          // The new text is typed by the user like any prompt: pasted secrets become markers.
          const swapped = captured(command.sessionId, command.text)
          if ("ok" in swapped) return reply(connection, command.id, swapped)
          if (swapped.text !== command.text) safe = { ...command, text: swapped.text }
        }
        if (command.type === "request.resolve" && command.decision.kind === "plan_review") {
          const decision = { ...command.decision }
          for (const field of ["markdown", "comments", "reason"] as const) {
            const value = decision[field]
            if (value === undefined) continue
            const swapped = captured(command.sessionId, value)
            if ("ok" in swapped) return reply(connection, command.id, swapped)
            decision[field] = swapped.text
          }
          safe = { ...command, decision: remotePlanReply(decision, Boolean(connection.remoteAddress || connection.peer)) }
        }
        if (command.type === "user.submit" || command.type === "user.shell" || command.type === "session.compaction.set") {
          if (command.type === "user.submit") {
            const directory = store.sessionDirectory(command.sessionId)!
            const selected = command.selection?.agent ?? (livePermission(command.sessionId) === "plan" ? "plan" : store.sessionAgent(command.sessionId) ?? "build")
            if (agents.report({ directory }).agents.some((agent) => agent.name === selected && agent.trusted && agent.disable)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: agent ${selected} is disabled` })
            if (command.attachments?.some((attachment) => attachment.mime.startsWith("image/")) && options.models?.selectable) {
              const catalog = options.models
              const refusal = imageRefusal(modelOfTurn(command.sessionId, command.selection), catalog)
              if (refusal) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${refusal}` })
            }
            if (command.turnOptions && Object.keys(command.turnOptions).length) {
              // No model call, tool removal and a required answer shape are only honoured by the native engine: Claude Code, ACP and Codex turns would silently ignore them.
              const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }
              const model = modelOfTurn(command.sessionId, command.selection)
              if (options.info?.engine !== "native" || modelEngine(model, catalog) || model.model.startsWith("acp:")) return reply(connection, command.id, { ok: false, code: "unsupported", message: "[DAEMON]: per-prompt noReply, tool exclusions and output format need the native engine; this session's model runs on another engine" })
              if (command.turnOptions.format && !structuredValidator(command.turnOptions.format.schema).ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: output format is not a supported JSON Schema" })
            }
          }
          if (command.type === "user.submit" && command.selection) {
            const selection = command.selection
            const directory = store.sessionDirectory(command.sessionId)!
            const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }
            const problem = selection.model ? invalidChoice(selection.model, catalog) : undefined
            const agentProblem = selection.agent ? agents.selectable(directory, selection.agent, true) : undefined
            if (problem || agentProblem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem ?? agentProblem}` })
            // Claude Code and ACP sessions and models take per-turn selections too (see external-turn.ts); only an engine that fixes its own model refuses.
            if (options.info?.engine && options.info.engine !== "native") return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: per-turn selection requires the native engine; this engine chooses its own model" })
            if (selection.model) safe = { ...command, selection: { ...selection, model: usableEffort(selection.model, catalog) } }
          }
          const typed = command.type === "user.shell" ? command.command : command.text
          const swapped = captured(command.sessionId, typed)
          if ("ok" in swapped) return reply(connection, command.id, swapped)
          if (swapped.text !== typed) {
            if (safe.type === "user.submit") safe = { ...safe, text: swapped.text, attachments: followPlaced(safe.attachments, typed, swapped.text) }
            else if (safe.type === "session.compaction.set") safe = { ...safe, text: swapped.text }
            else if (safe.type === "user.shell") safe = { ...safe, command: swapped.text }
          }
          if (safe.type === "user.submit" && safe.displayText !== undefined) {
            const display = captured(safe.sessionId, safe.displayText)
            if ("ok" in display) return reply(connection, command.id, display)
            safe = { ...safe, displayText: display.text }
          }
        }
        if (safe.type === "session.compact" && (safe.instructions !== undefined || safe.model)) {
          if (options.info?.engine && options.info.engine !== "native") return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: compaction options require the native engine" })
          const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }
          const problem = safe.model ? invalidChoice(safe.model, catalog) : undefined
          if (problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem}` })
          if (safe.instructions !== undefined) {
            const swapped = captured(safe.sessionId, safe.instructions)
            if ("ok" in swapped) return reply(connection, command.id, swapped)
            safe = { ...safe, instructions: swapped.text }
          }
        }
        if (peer && safe.type === "user.submit") {
          const model = modelOfTurn(safe.sessionId, safe.selection)
          const key = modelEngine(model, catalog) ?? options.info?.engine
          // The agent's own model counts, not only the submitted one: an agent set to pi or an ACP agent must not start them for a peer.
          const engineRefusal = remoteEngineRefusal({ engine: key, model: model.model, allowed: store.settings.get().remoteEngines, directLocal: directLocalPeer(connection) })
          // Claude and Codex with the thread bridge on may run for a peer: the bridge is never opened for a session restricted to remote tools (`allowed()` at the turn), so the peer gets no sub-agent or other-session tools.
          if (engineRefusal) return reply(connection, command.id, { ok: false, code: "forbidden", message: engineRefusal })
          // The machine's own user at the loopback port (full token, this daemon's local key, no tunnel: the desktop or web app) types
          // like the terminal does: no remote limits, so the session is not marked restricted. Every other peer's prompt holds them.
          if (!directLocalPeer(connection)) safe = { ...safe, turnOptions: remoteTurnOptions(safe.turnOptions) }
          // A device's prompt: the chat's system text says it runs here for a user elsewhere (chat-place.ts).
          if (connection.peer?.scope === "sync-run") markDeviceChat(safe.sessionId)
        }
        // A prompt a session's own shell sends to a chat carries the exclusions of the turn that ran the shell: `mendcode send` is not a way past `tell`'s exclusion.
        if (connection.agent?.sessionId && safe.type === "user.submit") {
          const carried = toolInheritance.carried(connection.agent.sessionId as SessionId)
          // An allow-list or offline cannot ride on one prompt (a turn's options carry exclusions only): such a session's shell sends no prompt at all.
          if (carried?.tools !== undefined || carried?.offline) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: this session runs with a tool allow-list or offline, so its shell cannot send a prompt to a chat; use `threads` from the session instead" })
          const excluded = carried?.excludeTools
          if (excluded?.length) safe = { ...safe, turnOptions: { ...safe.turnOptions, excludeTools: [...new Set([...(safe.turnOptions?.excludeTools ?? []), ...excluded])] } }
        }
        // Only the submitted text grants resource reads; attached thread/PR/agent context does not.
        const mentionSource = safe.type === "user.submit" ? safe.text : ""
        if (safe.type === "user.submit" && safe.text.includes("@thread:") && threadMentions(safe.text).length) {
          // `@thread:<id>` attaches a bounded read-only snapshot of another local session of this project: local data, never for a remote or peer client.
          if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: @thread reads local sessions and is local only" })
          const attached = threads.expand(safe.sessionId, safe.text)
          if (!attached.ok) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${attached.message}` })
          if (attached.attached.length) safe = { ...safe, displayText: safe.displayText ?? attached.displayText, text: attached.text }
        }
        if (safe.type === "user.submit" && !peer && featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode })) {
          const attached = attachPrReference(safe.text, lifecycleOf(store, safe.sessionId).pr)
          if (attached !== safe.text) safe = { ...safe, displayText: safe.displayText ?? safe.text, text: attached }
        }
        if (safe.type === "user.submit" && safe.text.includes("@") && featureOn(store.settings.get(), "subagents", { safeMode: options.safeMode })) {
          // `@agent` names a sub-agent: the model is told to delegate to it. A broken agent file never blocks a prompt.
          const directory = store.sessionDirectory(safe.sessionId)
          const known = directory ? (() => { try { return agents.port().subagents(directory).map((agent) => agent.name) } catch { return [] } })() : []
          // A prompt that opens with `@name` speaks to the child of that agent this session already has, when there is one.
          const addressed = store.settings.get().agentMentions !== "delegate" ? leadingMention(safe.text, known) : undefined
          if (addressed) {
            try {
              const sent = await mentionRouting.send(safe.sessionId, addressed.name, addressed.message)
              if (sent) {
                const notice = sent.delivery === "delivered" ? `@${addressed.name} · delivered: its task resumes in the background and reports back` : `@${addressed.name} · queued: its task gets it when its current step ends`
                const answer = { ok: true as const, result: { handled: true, notice, mention: { agent: addressed.name, taskId: sent.task.taskId, delivery: sent.delivery } } }
                if (requestKey) rememberRequest(requestKey, answer)
                return reply(connection, command.id, answer)
              }
            } catch (error) {
              return reply(connection, command.id, { ok: false, code: "busy", message: `[DAEMON]: ${error instanceof Error ? error.message : String(error)}` })
            }
          }
          const expanded = expandAgentMentions({ text: safe.text, known })
          if (expanded !== safe.text) safe = { ...safe, displayText: safe.displayText ?? safe.text, text: expanded }
        }
        if (safe.type === "user.submit" && options.mcp) {
          try {
            const expanded = await expandMcpMentions(options.mcp, store.sessionDirectory(safe.sessionId) ?? "", safe.text, mentionSource)
            const swapped = captured(safe.sessionId, expanded)
            if ("ok" in swapped) return reply(connection, command.id, swapped)
            safe = { ...safe, text: swapped.text }
          } catch (error) {
            return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` })
          }
        }
        if (safe.type === "user.submit" && shellHooks.enabled) {
          // `UserPromptSubmit` shell hooks: exit 2 keeps the prompt from the model (the reason is shown to the user); stdout of the others is added to the prompt.
          const hooked = await shellHooks.prompt({ sessionId: safe.sessionId, cwd: store.sessionInfo(safe.sessionId)?.directory ?? process.cwd(), text: safe.text })
          if (hooked.blocked !== undefined) return reply(connection, command.id, { ok: true, result: { handled: true, notice: `blocked by a UserPromptSubmit hook: ${hooked.blocked}` } })
          if (hooked.text !== safe.text) safe = { ...safe, text: hooked.text }
        }
        if (safe.type === "user.submit" && extensionsEnabled) {
          // Extensions see the text first: `input` hooks rewrite or swallow it, `/name args` of an extension command runs here.
          const routed = await extensions.routeInput({ sessionId: safe.sessionId, cwd: store.sessionInfo(safe.sessionId)?.directory ?? process.cwd() }, safe.text)
          if (routed.kind === "handled") return reply(connection, command.id, { ok: true, result: { handled: true, ...(routed.notice ? { notice: routed.notice } : {}) } })
          // An extension may add text of its own (a file, an environment value): secrets in that are markers too.
          const rewritten = captured(safe.sessionId, routed.text)
          if ("ok" in rewritten) return reply(connection, command.id, rewritten)
          const result = await deliver(connection, actor, rewritten.text === safe.text ? safe : { ...safe, text: rewritten.text }, safe.displayText ?? safe.text, atOwnTerminal(connection),
            // One that replaced the text asks for something else than the person's words did; one that added to it does not.
            routed.text.includes(safe.text) ? connection.peer?.request : undefined)
          if (result.ok && safe.type === "user.submit") { keepBotModel(safe); if (!isProgram(connection) && connectionOrigin(connection) === "tui") typedIn.add(safe.sessionId) }
          const answer = result.ok && routed.notice ? { ok: true as const, result: { ...result.result, notice: routed.notice } } : result
          if (requestKey && answer.ok) rememberRequest(requestKey, answer)
          return reply(connection, command.id, answer)
        }
        // `attended`: typed in the user's own local terminal; only such a turn may ask to run a command as admin (shell_admin).
        const local = safe.type === "user.submit" || (safe.type === "request.resolve" && interactions.get(safe.requestId)?.tool === "threads")
        const result = await deliver(connection, actor, safe, safe.type === "user.submit" ? safe.displayText : undefined, local && atOwnTerminal(connection), connection.peer?.request)
        if (requestKey && result.ok) rememberRequest(requestKey, result)
        if (result.ok && safe.type === "user.submit") { keepBotModel(safe); if (!isProgram(connection) && connectionOrigin(connection) === "tui") typedIn.add(safe.sessionId) }
        if (result.ok && remembered) {
          const settings = store.settings.set(approvalRulePatch({ settings: store.settings.get(), level: remembered.level, directory: canonicalDir(store.sessionDirectory(command.sessionId) ?? process.cwd()), rules: remembered.offer.rules }))
          globalSink.append({ type: "settings.changed", settings })
          return reply(connection, command.id, { ok: true, result: { ...result.result, remembered: { level: remembered.level, label: remembered.offer.label } } })
        }
        if (result.ok && safe.type === "queue.remove") sideNotes.withdraw(safe.sessionId, safe.queueId)
        if (result.ok && safe.type === "turn.cancel") {
          continuity.cancelSession(safe.sessionId)
          await withdrawAsyncNotices(safe.sessionId)
        }
        return reply(connection, command.id, result)
      }
      case "goal.get":
      case "goal.set":
      case "goal.update":
      case "goal.clear": {
        // The objective is text the user typed: pasted secrets become markers before it is stored, shown or sent to the model.
        let safe: typeof command = command
        if ((command.type === "goal.set" || command.type === "goal.update") && command.objective !== undefined) {
          const swapped = captured(command.sessionId, command.objective)
          if ("ok" in swapped) return reply(connection, command.id, swapped)
          if (swapped.text !== command.objective) safe = { ...command, objective: swapped.text }
        }
        return reply(connection, command.id, goals.handle(safe))
      }
      case "usage.limit":
        if ((connection.remoteAddress || connection.peer) && (command.action === "resume" || command.action === "schedule")) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: usage-limit resumes are armed on the machine that runs the turn" })
        return reply(connection, command.id, await usageLimit.handle(command))
      case "needs-you.list":
      case "needs-you.dismiss": {
        if (connection.remoteAddress || connection.peer || connection.agent) return reply(connection, command.id, { ok: false, code: "forbidden", message: "The attention inbox is local only" })
        const { inbox } = await import("./needs-you")
        const notices = inbox(store.meta, (sessionId) => { globalSink.append({ type: "session.background.changed", sessionId }) })
        const result = command.type === "needs-you.list" ? { items: notices.list().filter((item) => store.hasSession(item.sessionId)) } : { dismissed: notices.dismiss(command.noticeId) }
        return reply(connection, command.id, { ok: true, result })
      }
      case "pr.watch": {
        // Runs gh here and reads this machine's checkout: never for a remote or peer client.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: PR watch runs gh on this machine and is local only" })
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const done = await prWatch.control({ sessionId: command.sessionId, action: command.action, pr: command.pr })
        return reply(connection, command.id, done.ok ? { ok: true, result: { text: done.text, watches: done.watches } } : { ok: false, code: "invalid_command", message: `[DAEMON]: ${done.message}` })
      }
      default: return UNHANDLED
    }
  }

  async function commands5(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "pr.review": {
        // Runs gh and git here and posts with the user's own login: never for a remote or peer client.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: the PR reviewer runs gh on this machine and is local only" })
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (command.action === "setup-preview" || command.action === "setup-apply") {
          const { previewQuickSetup } = await import("./pr-review/quick-setup")
          const directory = store.sessionDirectory(command.sessionId)!
          const setup = await previewQuickSetup({ directory, dataDir: options.dir, settings: store.settings.get(), safeMode: options.safeMode, dev: options.dev === true, role: command.role, git: options.prReview?.git, ...(options.prReview?.run ? { gh: (argv, cwd) => options.prReview!.run!({ argv, cwd }) } : {}) })
          if (command.action === "setup-preview") return reply(connection, command.id, { ok: true, result: { setup, text: setup.text } })
          if (setup.problems.length || command.reason !== setup.digest) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `${setup.text}\nPreview setup again before confirming.` })
          const before = store.settings.get()
          if (!prReviewOn()) {
            const settings = store.settings.set({ experimental: { ...before.experimental, pr_review: true }, ...(setup.unlock ? { features: { ...before.features, pr_review: true } } : {}) })
            globalSink.append({ type: "settings.changed", settings })
          }
          const service = await prReviewService()
          const watched = setup.watch
            ? await service.control({ sessionId: command.sessionId, action: "watch-repo", role: setup.role })
            : await service.control({ sessionId: command.sessionId, action: "list" })
          if (!watched.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `${watched.message}\nPR reviewer may now be enabled; publishing was not changed. Run /pr setup again to retry.` })
          const published = setup.publish
            ? await service.control({ sessionId: command.sessionId, action: "publish-on" }) : watched
          if (!published.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `${published.message}\nThe watch was started; run /pr setup again to retry publishing.` })
          return reply(connection, command.id, { ok: true, result: { text: `Setup complete.\n${setup.changes.map((line) => `Applied: ${line}`).join("\n")}${setup.dev && setup.watch ? "\nDevelopment daemon: the watch is recorded and does not run." : ""}\n${setup.skipped.join("\n")}\n\n${watched.text}\n${published === watched ? "" : published.text}`, watches: published.watches } })
        }
        if (!prReviewOn()) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: The PR reviewer is off: it reaches the network through gh and spends model calls, so turn it on with /experimental pr_review on (balanced tier or above)" })
        // The platform's fields (job actions, audit, config) go through as given; the service and control.ts validate them.
        const done = await (await prReviewService()).control({ sessionId: command.sessionId, action: command.action, directory: command.directory, pr: command.pr, full: command.full, role: command.role, jobId: command.jobId, reason: command.reason, scope: command.scope, patch: command.patch, version: command.version, pullRequests: command.pullRequests })
        if (!done.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${done.message}` })
        return reply(connection, command.id, { ok: true, result: { text: done.text, watches: done.watches, ...(done.dashboard ? { dashboard: done.dashboard } : {}), ...(done.config ? { config: done.config } : {}) } })
      }
      case "git.push":
      case "git.publish":
      case "git.pr.view":
      case "git.pr.create": {
        // Runs git and gh on this machine and reaches the network with the user's own logins: never for a remote or peer client, and only while the switch is on.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("git_push_local_only") })
        if (!gitActionsOn()) return reply(connection, command.id, { ok: false, code: "forbidden", message: GIT_ACTIONS_OFF })
        const denied = denyingRule({ settings: store.settings.get(), directory: command.directory, session: command.sessionId ? sessionPermissions.effective(command.sessionId) : undefined })
        try {
          if (command.type === "git.push") {
            const { gitPush } = await import("./git-push")
            const done = await gitPush({ directory: command.directory, denied, ...(command.confirm !== undefined ? { confirm: command.confirm } : {}), ...(command.preview ? { preview: true } : {}) })
            if (done.pushed) gitNote(command.sessionId, command.id, `Git page: pushed ${done.plan.branch} to ${done.plan.remote} (${done.plan.commitsTotal} ${done.plan.commitsTotal === 1 ? "commit" : "commits"}).`)
            return reply(connection, command.id, { ok: true, result: done })
          }
          if (command.type === "git.publish") {
            const { gitPublish } = await import("./git-publish")
            const done = await gitPublish({ directory: command.directory, denied, ...(command.name !== undefined ? { name: command.name } : {}), ...(command.owner !== undefined ? { owner: command.owner } : {}), ...(command.description !== undefined ? { description: command.description } : {}), ...(command.preview ? { preview: true } : {}) })
            if (done.published) gitNote(command.sessionId, command.id, `Git page: published ${done.plan.repo} as a private repository and added origin (nothing pushed).`)
            return reply(connection, command.id, { ok: true, result: done })
          }
          const { gitPrCreate, gitPrView } = await import("./git-pr")
          if (command.type === "git.pr.view") return reply(connection, command.id, { ok: true, result: await gitPrView({ directory: command.directory, denied }) })
          const done = await gitPrCreate({ directory: command.directory, denied, ...(command.title !== undefined ? { title: command.title } : {}), ...(command.body !== undefined ? { body: command.body } : {}), ...(command.base !== undefined ? { base: command.base } : {}), ...(command.draft ? { draft: true } : {}), ...(command.preview ? { preview: true } : {}) })
          if (done.created) gitNote(command.sessionId, command.id, `Git page: opened a pull request from ${done.plan.branch} into ${done.plan.base}${done.url ? `: ${done.url}` : ""}.`)
          return reply(connection, command.id, { ok: true, result: done })
        } catch (error) {
          if (error instanceof GitActionRefusal) return reply(connection, command.id, { ok: false, code: error.code, message: error.message })
          throw error
        }
      }
      case "git.init": {
        // Makes a repository on this machine: never for a remote or peer client, not a read-only command, and only in the project folder of the session.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("git_init_local_only") })
        const project = store.sessionDirectory(command.sessionId)
        if (!project) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[GIT]: unknown session" })
        try {
          const { gitInit } = await import("./git-init")
          const done = await gitInit({ directory: command.directory, project, ...(command.preview ? { preview: true } : {}) })
          if (done.initialized) gitNote(command.sessionId, command.id, `Git page: initialized a git repository in ${done.plan.directory} (branch ${done.plan.branch}, nothing committed).`)
          return reply(connection, command.id, { ok: true, result: done })
        } catch (error) {
          if (error instanceof GitActionRefusal) return reply(connection, command.id, { ok: false, code: error.code, message: error.message })
          throw error
        }
      }
      case "git.commit": {
        // Runs git and the repository's hooks on this machine: a remote client needs a full token (the authority to run commands here anyway) and a folder this daemon already works in; never a read-only, sync or run token.
        if (connection.remoteAddress || connection.peer) {
          if (!connection.peer || connection.peer.readOnly || connection.peer.scope !== undefined) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("git_commit_requires_full_token") })
          if (!knownProjectDirectory(command.directory)) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("git_folder_unknown") })
        }
        const { gitCommit, GitCommitRefusal } = await import("./git-commit")
        try {
          return reply(connection, command.id, { ok: true, result: await gitCommit({ directory: command.directory, message: command.message, paths: command.paths, ...(command.preview ? { preview: true } : {}) }) })
        } catch (error) {
          if (error instanceof GitCommitRefusal) return reply(connection, command.id, { ok: false, code: error.code, message: error.message })
          throw error
        }
      }
      case "privacy.get":
      case "privacy.set": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[PRIVACY]: local owner only" })
        try {
          // The opening file check a start leaves for after listening runs now when it has not yet: the status counts every file.
          await store.privacy.checkFiles()
          if (command.type === "privacy.set") {
            if ([...actors.values()].some(actorWorking) || liveJobs()) return reply(connection, command.id, { ok: false, code: "busy", message: "[PRIVACY]: wait for active turns and jobs to finish" })
            if (coldStorage?.active) return reply(connection, command.id, { ok: false, code: "busy", message: "[COLD]: wait for the storage pass to finish" })
            if (command.enabled && store.cold.hasClaudePackages()) return reply(connection, command.id, { ok: false, code: "busy", message: "[COLD]: stop the daemon and run mendcode storage --thaw before enabling privacy" })
            store.privacy.set(command.enabled)
          }
          return reply(connection, command.id, { ok: true, result: store.privacy.status() })
        } catch { return reply(connection, command.id, { ok: false, code: "internal", message: "[PRIVACY]: conversion failed; check disk space and restore the chats key if missing" }) }
      }
      case "env.list":
      case "env.set":
      case "env.remove":
      case "env.import": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[ENV]: local owner only" })
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[ENV]: unknown session" })
        try {
          const directory = store.sessionDirectory(command.sessionId) ?? ""
          if (command.type === "env.import" && command.content !== undefined) {
            if (command.path !== undefined) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[ENV]: give a path or pasted content, not both" })
            const owned = new Set(store.environment.list(command.sessionId, directory).filter((entry) => entry.scope === command.scope).map((entry) => entry.name))
            let pasted: ReturnType<typeof previewPastedEnvironment>
            try { pasted = previewPastedEnvironment(command.content, owned) } catch (error) {
              return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error && /^\[ENV\]: [a-zA-Z0-9 ]+$/.test(error.message) ? error.message : "[ENV]: unable to read pasted text" })
            }
            const importable = Object.keys(pasted.values).sort()
            if (!command.digest) return reply(connection, command.id, { ok: true, result: { names: importable, items: pasted.items, digest: pasted.digest } })
            if (command.digest !== pasted.digest) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[ENV]: pasted text changed; preview it again" })
            const chosen = command.names ?? importable
            if (!chosen.length || chosen.some((name) => !Object.hasOwn(pasted.values, name))) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[ENV]: choose names that were detected and can be saved" })
            store.environment.setMany(Object.fromEntries(chosen.map((name) => [name, pasted.values[name]!])), { ...command, directory })
          } else if (command.type === "env.import") {
            if (command.path === undefined) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[ENV]: give a path or pasted content" })
            const imported = readEnvironmentImport(directory, command.path)
            if (!command.digest) return reply(connection, command.id, { ok: true, result: { names: Object.keys(imported.values).sort(), digest: imported.digest } })
            if (command.digest !== imported.digest) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[ENV]: file changed; preview the import again" })
            store.environment.setMany(imported.values, { ...command, directory })
          }
          if (command.type === "env.set") store.environment.set({ ...command, directory })
          if (command.type === "env.remove") store.environment.remove(command.name, command.scope, command.sessionId, directory)
          return reply(connection, command.id, { ok: true, result: { entries: store.environment.list(command.sessionId, directory), native: options.info?.engine === "native", engines: store.settings.get().engineEnvironment !== false } })
        } catch { return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[ENV]: unable to save credentials; check the name, value, disk space and environment key" }) }
      }
      case "secrets.list":
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        return reply(connection, command.id, { ok: true, result: { secrets: store.secrets.list(command.sessionId) } })
      case "secrets.reveal": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const revealed = secrets.reveal(command.sessionId, command.n)
        if (!revealed) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: the session has no such secret" })
        if ("error" in revealed) return reply(connection, command.id, { ok: false, code: "internal", message: revealed.error })
        // Sent straight to the asking client; a retry is answered again from the store, never from the reply cache.
        return send(connection, { v: PROTOCOL_VERSION, kind: "ack", id: command.id, result: { value: revealed.value } })
      }
      case "secrets.forget":
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (!secrets.forget(command.sessionId, command.n)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: the session has no such secret" })
        return reply(connection, command.id, { ok: true })
      case "sidebar.get":
        return reply(connection, command.id, { ok: true, result: { widgets: readSidebar(options.dir, command.directory), scope: sidebarScope(options.dir, command.directory) } })
      case "sidebar.update": {
        try {
          const widgets = updateSidebar(options.dir, command.directory, command.change)
          globalSink.append({ type: "sidebar.changed", ...(command.change.scope === "project" ? { directory: command.directory } : {}), widgets })
          return reply(connection, command.id, { ok: true, result: { widgets } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) }) }
      }
      case "session.aside.get":
      case "session.aside.clear": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (command.type === "session.aside.clear") {
          // The side session goes with its history; the next question starts a new one.
          await asideSessions.clear(command.sessionId, true)
          asides.archive(command.sessionId, asides.get(command.sessionId), clock.now())
          asides.set(command.sessionId, { messages: [], busy: false })
          publishAside(command.sessionId, asides.get(command.sessionId))
        }
        return reply(connection, command.id, { ok: true, result: { thread: asides.get(command.sessionId), ...(command.type === "session.aside.get" && command.history ? { history: asides.history(command.sessionId) } : {}) } })
      }
      case "session.aside": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (!options.complete) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: side questions need the native engine" })
        // The question may carry a pasted secret; the model sees its marker, like in the transcript (which is marker text already).
        const question = captured(command.sessionId, command.text)
        if ("ok" in question) return reply(connection, command.id, question)
        if (asideSessions.busy(command.sessionId)) return reply(connection, command.id, { ok: false, code: "busy", message: "Side chat is answering" })
        try {
          const away = Boolean(connection.remoteAddress || connection.peer) && !directLocalPeer(connection)
          const thread = await asideSessions.ask(command.sessionId, question.text, atOwnTerminal(connection), away)
          if (thread.error) return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: ${thread.error}` })
          return reply(connection, command.id, { ok: true, result: { text: thread.messages.findLast((message) => message.role === "assistant")?.text ?? "", thread } })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: ${message.slice(0, 500)}` })
        }
      }
      case "dream.list": {
        if (command.runId !== undefined) {
          const run = store.dreamRuns.get(command.runId)
          return reply(connection, command.id, { ok: true, result: { runs: run && (!command.directory || run.directory === command.directory) ? [liveDream(run)] : [] } })
        }
        return reply(connection, command.id, { ok: true, result: { runs: store.dreamRuns.list(command.directory).map(liveDream) } })
      }
      case "dream.run": {
        const started = startDream(command.directory)
        if ("error" in started) return reply(connection, command.id, { ok: false, code: started.code, message: started.error })
        return reply(connection, command.id, { ok: true, result: { runId: started.runId } })
      }
      case "memory.control":
        try { return reply(connection, command.id, { ok: true, result: await cliMemory.run(command.directory, command.input) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 500) }) }
      case "memory.inspect": {
        // A session's shell reads its own project's memory, the same set its prompt block draws from; another folder is refused.
        const own = connection.agent?.sessionId && store.hasSession(connection.agent.sessionId as SessionId) ? store.sessionDirectory(connection.agent.sessionId as SessionId) : undefined
        const refused = inspectRefusal(own, command.directory)
        if (refused) return reply(connection, command.id, { ok: false, code: "forbidden", message: refused })
        const { operation, query, mode, provider, model } = command.input
        try {
          const result = await cliMemory.run(command.directory, { operation, ...(query !== undefined ? { query } : {}), ...(mode ? { mode } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {}) })
          const latest = operation === "status" && command.directory ? store.dreamRuns.list(command.directory)[0] : undefined
          if (!latest) return reply(connection, command.id, { ok: true, result })
          const { status, startedAt, endedAt, proposed, progress } = liveDream(latest)
          return reply(connection, command.id, { ok: true, result: { ...result, dream: { status, startedAt, endedAt, proposed, progress } } })
        }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 500) }) }
      }
      case "memory.recall": {
        const own = connection.agent?.sessionId && store.hasSession(connection.agent.sessionId as SessionId) ? store.sessionDirectory(connection.agent.sessionId as SessionId) : undefined
        const refused = inspectRefusal(own, command.directory)
        if (refused) return reply(connection, command.id, { ok: false, code: "forbidden", message: refused })
        const { recallMemory } = await import("./memory-package-api")
        return reply(connection, command.id, { ok: true, result: recallMemory(packageMemory(), command.directory, command.input) })
      }
      case "memory.contribute": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        // A session's shell proposes for its own session (and so its own project) only; the gate above allows lower-authority sessions, which are other projects' work.
        if (connection.agent?.sessionId && connection.agent.sessionId !== command.sessionId) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[MEMORY]: a session proposes memory for its own project only" })
        const { contributeMemory } = await import("./memory-package-api")
        return reply(connection, command.id, { ok: true, result: contributeMemory({ ...packageMemory(), id: () => ids("memory"), changed: (memoryId, change) => announceMemory(memoryId, change) }, { sessionId: command.sessionId, input: command.input }) })
      }
      case "dream.control": {
        if (command.input.operation === "status") {
          const at = dreamTime(store.settings.get())
          return reply(connection, command.id, { ok: true, result: { schedule: { enabled: Boolean(at), at: at ?? null, handled: store.meta.get(DREAM_WINDOW_KEY) ?? null, next: at ? windows(clock.now(), at).next : null }, runs: store.dreamRuns.list(command.directory).slice(0, 5), service: { kind: "integrated", configured: Boolean(options.dream) }, consolidator: { mode: options.models?.selectable && rolesFor(store.settings.get(), command.directory).memoryConsolidator ? "semantic" : "deterministic", model: rolesFor(store.settings.get(), command.directory).memoryConsolidator?.model ?? null }, callsProviders: false, readsSecrets: false } })
        }
        if (command.input.operation === "tick") return reply(connection, command.id, { ok: true, result: armDreamSchedule(false, true) })
        const started = startDream(command.directory, "manual", command.input.policy ?? memorySettings(store.settings.get(), command.directory).dreamConsolidationPolicy ?? "auto-consolidate", command.input.deterministic === true)
        if ("error" in started) return reply(connection, command.id, { ok: false, code: started.code, message: started.error })
        const run = await started.completion
        return reply(connection, command.id, { ok: true, result: { run, consolidation: run.report?.consolidation ?? null, callsProviders: (run.report?.model.calls ?? 0) + (run.report?.consolidation?.semantic?.calls ?? 0) > 0, readsSecrets: false } })
      }
      case "loop.create": {
        const { name, directory, objective, criteria, trigger, budget, runNow, checks, audit, template, reportOnly, workspace, costBudget, rubric, approvalPolicy, creatorSessionId, notify, permission, reads } = command
        if (creatorSessionId && !store.hasSession(creatorSessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown creator session" })
        const created = await createLoop({
          ...(creatorSessionId ? { creatorSessionId } : {}),
          ...(notify ? { notify } : {}),
          ...(permission ? { permission } : {}),
          ...(reads?.length ? { reads } : {}),
          name,
          directory,
          ...(objective ? { objective } : {}),
          ...(trigger ? { trigger } : {}),
          ...(budget ? { budget } : {}),
          ...(criteria ? { criteria } : {}),
          ...(runNow ? { runNow } : {}),
          ...(checks?.length ? { checks } : {}),
          ...(audit ? { audit } : {}),
          ...(template ? { template } : {}),
          ...(reportOnly !== undefined ? { reportOnly } : {}),
          ...(workspace ? { workspace } : {}),
          ...(costBudget ? { costBudget } : {}),
          ...(rubric ? { rubric } : {}),
          ...(approvalPolicy ? { approvalPolicy } : {}),
        }, peerLimits(connection), peerName(connection))
        if (!created.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${created.message}` })
        return reply(connection, command.id, { ok: true, result: { loop: created.loop } })
      }
      case "loop.update": {
        const { loopUpdateInput } = await import("@mendcode/loops")
        const { loopId, type: _type, id: _id, clientId: _client, ...patch } = command
        const before = loops.get(loopId)
        if (!before) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: unknown loop" })
        const problem = await loopProblem(loopUpdateInput(before, patch))
        if (problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem}` })
        // Validation can await git: re-read before changing anything, so a scheduled run is never edited mid-flight.
        const current = loops.get(loopId)
        if (!current) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: unknown loop" })
        if (current !== before) return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: the loop changed; retry the edit" })
        if (current.state === "running" || current.state === "needs_input" || current.state === "verifying") return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: the loop is running; edit it after the run" })
        // A loop never has more than its creator: lowering it is free, raising it is capped at the creator's mode.
        const creatorMode = before.creatorSessionId && store.hasSession(before.creatorSessionId) ? livePermission(before.creatorSessionId) : undefined
        if (patch.permission && creatorMode) patch.permission = capPermission(patch.permission, creatorMode)
        let loop = loops.update(loopId, patch)!
        // A remote client's edit limits the loop; the machine's own edit gives it back (and clears the mark).
        const editor = peerLimits(connection)
        if (editor) { toolInheritance.restrictLoop(loop.loopId, loop.sessionId, editor); loop = loops.mark(loop.loopId, `limited: edited from ${peerName(connection)}`) ?? loop }
        else { toolInheritance.clearLoop(loop.loopId, loop.sessionId); loop = loops.mark(loop.loopId, undefined) ?? loop }
        if (!!loop.reportOnly !== !!before.reportOnly || loop.permission !== before.permission) {
          const mode = loop.reportOnly ? "plan" : loop.permission ?? defaultPermissionFor(store.settings.get(), loop.directory) ?? "ask"
          await actorFor(loop.sessionId)?.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: loop.sessionId, mode })
        }
        return reply(connection, command.id, { ok: true, result: { loop } })
      }
      default: return UNHANDLED
    }
  }

  async function commands6(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "loop.interpret": {
        if (!completeBudgeted) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: reading a schedule phrase needs the native engine" })
        const directory = command.directory ?? options.defaultDirectory
        const model = options.models?.selectable ? resolveModel({ role: "small", roles: rolesFor(store.settings.get(), directory), catalog: options.models }) : undefined
        try {
          const answer = await completeBudgeted({ system: LOOP_INTERPRET_SYSTEM, prompt: loopInterpretRequest(redactSecrets(command.text).text), signal: AbortSignal.timeout(LOOP_INTERPRET_TIMEOUT_MS), ...(model ? { model } : {}), auxiliary: { role: "loopInterpret", ...(directory ? { directory } : {}) } })
          const read = readInterpretation(answer)
          return read ? reply(connection, command.id, { ok: true, result: read }) : reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: the model did not return a schedule; write it as /loop every 30m <what to do>" })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "internal", message: `[DAEMON]: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}` })
        }
      }
      case "blueprint.list":
      case "blueprint.act": {
        const away = Boolean(connection.remoteAddress || connection.peer) && !directLocalPeer(connection)
        const { runBlueprintCommand } = await import("./blueprint-commands")
        return reply(connection, command.id, await runBlueprintCommand(blueprintDeps, {
          folder: (directory) => canonicalDir(directory ?? connection.directory ?? process.cwd()),
          away,
          submit: async (actor, input) => {
            // The button's message starts a turn like a prompt does: a peer gets no engine here that its own prompt would be refused.
            if (connection.remoteAddress || connection.peer) {
              const model = modelOfTurn(input.sessionId, undefined)
              const refusal = remoteEngineRefusal({ engine: modelEngine(model, catalog) ?? options.info?.engine, model: model.model, allowed: store.settings.get().remoteEngines, directLocal: directLocalPeer(connection) })
              if (refusal) return { ok: false, code: "forbidden", message: refusal }
            }
            return actor.handle({ id: command.id, clientId: command.clientId, type: "user.submit", sessionId: input.sessionId, text: input.text, attachments: [], ...(away ? { turnOptions: remoteTurnOptions() } : {}) }, input.shown, connectionOrigin(connection), atOwnTerminal(connection), isProgram(connection))
          },
        }, command))
      }
      case "today.open": {
        // Today reads and decides memories, which are local only (as the `memory.*` commands).
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[TODAY]: Today is local only: it reads and decides memories" })
        try {
          await loadToday()
          // Every Today chat is made in Today's own folder (the home), whatever folder the terminal is in: `command.directory`, which
          // older terminals still send, does not move it. A chat of this day made in a project folder before is left there, and a
          // new one is made here.
          const directory = todayDirectory()
          // A plain session with no model and no agent of its own: its turns run on the default model of any new session (the main role).
          const { answerIn } = await import("./today")
          const opened = await todayService().open({
            alive: (sessionId) => store.hasSession(sessionId as SessionId) && !store.sessionInfo(sessionId as SessionId)?.archivedAt && store.sessionDirectory(sessionId as SessionId) === directory,
            turns: (sessionId) => {
              const rows = store.turns.list(sessionId as SessionId)
              // A turn cancelled before any answer leaves the brief still to be given, undone or not.
              const answered = (turn: (typeof rows)[number]) => {
                const answer = answerIn(turn.turnId)
                for (let after = turn.seq - 1; ;) {
                  const page = store.readAfter(sessionId as SessionId, after, REPLAY_PAGE)
                  if (page.some(answer)) return true
                  if (page.length < REPLAY_PAGE || page.some((event) => event.type === "turn.cancelled" && event.turnId === turn.turnId)) return false
                  after = page.at(-1)!.seq
                }
              }
              const unanswered = (turn: (typeof rows)[number]) => turn.status === "cancelled" && !answered(turn)
              return { hasLive: rows.some((turn) => !turn.reverted && !unanswered(turn)), total: rows.length }
            },
            create: async (title) => {
              const id = ids("session")
              store.createSession({ id, directory, title, origin: connectionOrigin(connection) })
              sessionSharing.created(id)
              store.meta.set(`session.title.manual:${id}`, "true")
              announceSession(id, directory)
              const actor = actorFor(id)
              publishActivity(id, "idle", true)
              // The user's default permission mode, as any new session (a session's own shell cannot send this command).
              const mode = defaultPermissionFor(store.settings.get(), directory)
              if (actor && mode && mode !== "ask") await actor.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: id, mode })
              return id
            },
          })
          return reply(connection, command.id, { ok: true, result: opened })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "internal", message: `[TODAY]: ${(error instanceof Error ? error.message : String(error)).replace(/^\[TODAY\]:\s*/, "").slice(0, 300)}` })
        }
      }
      case "loop.templates": {
        const { LOOP_TEMPLATES, describeTemplate } = await import("@mendcode/loops")
        return reply(connection, command.id, { ok: true, result: { templates: LOOP_TEMPLATES.map(describeTemplate) } })
      }
      case "loop.fire": {
        const fired = loops.fire(command.loopId, command.note)
        if (!fired.ok) toolInheritance.limitRun(command.loopId, undefined, 0)
        if (!fired.ok) return reply(connection, command.id, { ok: false, code: fired.reason === "unknown" ? "target_mismatch" : fired.reason === "inactive" ? "busy" : "invalid_command", message: `[DAEMON]: ${fired.message}` })
        return reply(connection, command.id, { ok: true, result: { loop: fired.loop, queued: fired.queued } })
      }
      case "permissions.status":
        return reply(connection, command.id, { ok: true, result: permissionsStatus(store.settings.get()) })
      case "permissions.set-default":
      case "permissions.set-reviewer-role": {
        const patch = command.type === "permissions.set-default"
          ? { defaultPermission: command.mode === "approval" ? "ask" : command.mode === "full_access" ? "full" : command.mode }
          : { permissionReviewerRole: command.role }
        const settings = store.settings.set(patch)
        globalSink.append({ type: "settings.changed", settings })
        return reply(connection, command.id, { ok: true, result: permissionsStatus(settings) })
      }
      case "session.run.configure": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (command.addDirs && connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: extra directories are set on the machine that runs the commands" })
        const { id: _id, clientId: _client, type: _type, sessionId: _session, ...patch } = command
        // Tool limits a client set are marked, so an engine that would ignore them never runs the session (run-limit-guard.ts).
        return reply(connection, command.id, { ok: true, result: { limits: configureRunLimits(runLimits, command.sessionId, patch) } })
      }
      case "permissions.list":
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        return reply(connection, command.id, { ok: true, result: { grants: grants.list(command.sessionId) } })
      case "permissions.history":
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        return reply(connection, command.id, { ok: true, result: grants.history(command.sessionId, command.limit) })
      case "permissions.revoke": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const revoked = grants.revoke(command.sessionId, command.grantId)
        if (revoked === 0 && command.grantId !== "all") return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: the session has no such grant" })
        return reply(connection, command.id, { ok: true, result: { revoked } })
      }
      case "permissions.retry": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: a retry is approved on the machine that runs the commands" })
        const denial = grants.approveRetry(command.sessionId)
        if (!denial) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: the permission reviewer has not denied a call in this session recently" })
        return reply(connection, command.id, { ok: true, result: { tool: denial.tool, summary: denial.summary, reason: denial.reason } })
      }
      case "loop.list":
        return reply(connection, command.id, { ok: true, result: { loops: loops.list(command.directory) } })
      case "loop.draft":
      case "loop.snapshot":
      case "loop.activate":
      case "loop.tick":
        return reply(connection, command.id, await loopControl(command, peerLimits(connection), peerName(connection)))
      case "loop.review": {
        const { loopId, type: _type, id: _id, clientId: _client, ...review } = command
        const result = loops.review(loopId, review)
        return result.ok ? reply(connection, command.id, { ok: true, result: { loop: result.loop } }) : reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${result.message}` })
      }
      case "loop.control": {
        const { loopId, action } = command
        if (!loops.get(loopId)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: unknown loop" })
        if (action === "delete") {
          const loop = loops.get(loopId)!
          if (!loops.remove(loopId)) return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: the loop is running; stop it first" })
          globalSink.append({ type: "loop.changed", loop, deleted: true })
          return reply(connection, command.id, { ok: true })
        }
        if (action === "run" && !loops.runNow(loopId)) {
          toolInheritance.limitRun(loopId, undefined, 0)
          return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: the loop is running or finished" })
        }
        if (action === "accept") {
          if (!command.reason?.trim()) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: accepting a loop needs a reason" })
          const accepted = loops.accept(loopId, command.reason.trim())
          if (accepted?.state !== "completed") return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: accept refused; configured gates need loop.review with the current run and checkpoint hash" })
          return reply(connection, command.id, { ok: true, result: { loop: accepted } })
        }
        const loop = action === "pause" ? loops.pause(loopId) : action === "resume" ? loops.resume(loopId) : action === "stop" ? loops.stop(loopId) : loops.get(loopId)
        return reply(connection, command.id, { ok: true, result: { loop } })
      }
      case "memory.model":
        try { return reply(connection, command.id, { ok: true, result: modelMemory.request(command.directory, command.input) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : String(error) }) }
      case "memory.assistant.get":
      case "memory.assistant.send":
      case "memory.assistant.clear":
      case "memory.assistant.cancel":
        try {
          const thread = command.type === "memory.assistant.send" ? await memoryAssistant.send(command.directory, command.text, command.selection)
            : command.type === "memory.assistant.clear" ? memoryAssistant.clear(command.directory)
            : command.type === "memory.assistant.cancel" ? memoryAssistant.cancel(command.directory)
            : memoryAssistant.get(command.directory)
          return reply(connection, command.id, { ok: true, result: { thread } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : String(error) }) }
      case "memory.assistant.archive":
        try {
          const { directory, action, archiveId } = command
          if (action === "delete") memoryAssistant.forget(directory, archiveId!)
          const thread = action === "archive" ? memoryAssistant.archive(directory) : action === "restore" ? memoryAssistant.restore(directory, archiveId!) : memoryAssistant.get(directory)
          return reply(connection, command.id, { ok: true, result: { thread, archives: memoryAssistant.archives(directory) } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : String(error) }) }
      case "memory.extraction.list": {
        const extractions = await loadExtraction()
        return reply(connection, command.id, { ok: true, result: { jobs: extractions.list(command.directory), reviews: extractions.reviews(), ineligible: extractions.ineligible(), status: extractions.status(command.directory), configured: extractions.configured, maintenance: memoryMaintenance(store.memories.list({ ...(command.directory ? { directory: command.directory } : {}), profile: areaOf(store.settings.get(), command.directory) }), memorySettings(store.settings.get(), command.directory).memoryMaintenance) } })
      }
      case "memory.extraction.retry":
        try { (await loadExtraction()).retry(command.jobId); return reply(connection, command.id, { ok: true }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error) }) }
      case "memory.workspaces":
        return reply(connection, command.id, { ok: true, result: workspaceMemory.list(command.directory) })
      case "memory.browse":
        try { return reply(connection, command.id, { ok: true, result: workspaceMemory.browse(command.directory, command.view, command.root) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) }) }
      case "memory.sharing.status":
      case "memory.sharing.configure":
      case "memory.sharing.export":
      case "memory.sharing.import":
        try {
          const result = command.type === "memory.sharing.status" ? await sharingMemory.status(command.scope, command.directory)
            : command.type === "memory.sharing.configure" ? await sharingMemory.configure(command.scope, command.directory, command.enabled, command.confirmation)
            : await sharingMemory.run(command.scope, command.directory, command.type === "memory.sharing.export" ? "export" : "import")
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "Sharing failed" }) }
      case "memory.list":
        return reply(connection, command.id, {
          ok: true,
          result: { memories: store.memories.list({ ...(command.directory ? { directory: command.directory, profile: areaOf(store.settings.get(), command.directory) } : {}), ...(command.status ? { status: command.status } : {}), ...(command.session ? { session: command.session } : {}) }) },
        })
      case "memory.search":
        return reply(connection, command.id, {
          ok: true,
          result: {
            memories: store.memories.search({
              query: command.query,
              ...(command.directory ? { directory: command.directory, profile: areaOf(store.settings.get(), command.directory) } : {}),
              ...(command.session ? { session: command.session } : {}),
              ...(command.limit ? { limit: command.limit } : {}),
            }),
          },
        })
      case "memory.categories":
        return reply(connection, command.id, { ok: true, result: { categories: categoriesReport() } })
      case "memory.policy": {
        const policies = { ...store.settings.get().memoryPolicies }
        const builtIn = MEMORY_CATEGORIES.find((category) => category.id === command.category)!.policy
        if (command.policy === builtIn) delete policies[command.category]
        else policies[command.category] = command.policy
        const settings = store.settings.set({ memoryPolicies: Object.keys(policies).length ? policies : null })
        globalSink.append({ type: "settings.changed", settings })
        return reply(connection, command.id, { ok: true, result: { categories: categoriesReport() } })
      }
      case "evolution.list": {
        const mode = store.settings.get().evolution ?? "off"
        const suggestions = store.evolution.suggestions(command.directory, command.status)
        return reply(connection, command.id, { ok: true, result: { mode, ...(mode !== "off" || suggestions.length ? { workflows: store.settings.get().evolutionWorkflows === true, policyRevision: store.evolution.policyRevision() } : {}), suggestions, observed: store.evolution.observed(command.directory) } })
      }
      case "evolution.resolve": {
        const suggestion = store.evolution.suggestion(command.suggestionId)
        if (!suggestion) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: unknown suggestion" })
        if (command.expectedHash && suggestion.hash !== command.expectedHash) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: candidate changed; review again" })
        if (suggestion.status !== "pending") return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: the suggestion was already ${suggestion.status}` })
        if (command.decision === "accept" && suggestion.kind !== "instruction") {
          try {
            const promoted = evolutionPromotions.promote(suggestion.suggestionId, suggestion.hash!, store.evolution.policyRevision())
            return reply(connection, command.id, { ok: true, result: promoted })
          } catch (error) {
            const message = error instanceof Error ? error.message.slice(0, 200) : "could not promote the candidate"
            return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${message}` })
          }
        }
        const resolved = store.evolution.resolve(command.suggestionId, command.decision === "accept" ? "accepted" : "rejected")
        return reply(connection, command.id, { ok: true, result: { suggestion: resolved } })
      }
      case "evolution.promote":
      case "evolution.rollback": {
        try {
          const result = command.type === "evolution.promote" ? evolutionPromotions.promote(command.suggestionId, command.expectedHash, command.policyRevision) : evolutionPromotions.rollback(command.suggestionId, command.expectedHash, command.expectedRevision)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${error instanceof Error ? error.message.slice(0, 200) : "promotion failed"}` })
        }
      }
      case "memory.graph":
        return reply(connection, command.id, { ok: true, result: graphFor(command.directory) })
      case "memory.link": {
        const link = linkMemories(command)
        if (!link) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: both memories must be saved and different, each with fewer than 16 links" })
        return reply(connection, command.id, { ok: true, result: { link } })
      }
      case "memory.unlink": {
        const removed = store.memories.unlink(command.from, command.to)
        if (removed) globalSink.append({ type: "memory.changed", memoryId: command.from, change: "linked" })
        return reply(connection, command.id, { ok: true, result: { removed } })
      }
      case "memory.add": {
        if (command.scope === "project" && !command.directory) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: project memory needs a directory" })
        if (command.scope === "session" && !(command.sessionId && store.hasSession(command.sessionId))) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: session memory needs the id of an existing session" })
        const directory = command.scope === "session" ? store.sessionInfo(command.sessionId!)?.directory : command.directory
        if (command.pinned && store.memories.pinnedIn({ scope: command.scope, ...(directory ? { directory } : {}), profile: areaOf(store.settings.get(), directory), ...(command.sessionId ? { sessionId: command.sessionId } : {}) }) >= MAX_PINNED_MEMORIES)
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: at most ${MAX_PINNED_MEMORIES} memories can be pinned for a profile, project or session` })
        const memoryId = addMemory({
          scope: command.scope,
          ...(command.directory ? { directory: command.directory } : {}),
          ...(command.sessionId ? { sessionId: command.sessionId } : {}),
          text: command.text,
          category: command.category ?? "",
          source: "user",
          status: "saved",
          ...(command.pinned ? { pinned: true } : {}),
        })
        return reply(connection, command.id, { ok: true, result: { memoryId } })
      }
      default: return UNHANDLED
    }
  }

  async function commands7(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "memory.update": {
        const draft = store.memories.get(command.memoryId)
        const details = draft?.details?.action ? { ...draft.details, action: { ...draft.details.action, ...(command.text ? { text: redactSecrets(command.text).text } : {}), ...(command.category !== undefined ? { categoryID: command.category, categoryIDs: command.category ? [command.category] : [] } : {}), ...(command.scope === "user" || command.scope === "project" ? { scope: command.scope } : {}) } } : undefined
        if (draft?.details?.action && (command.status === "saved" || command.status === "archived")) {
          try { return reply(connection, command.id, { ok: true, result: modelMemory.resolve({ ...draft, details }, command.status === "saved") ?? {} }) }
          catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : String(error) }) }
        }
        // A pending Dream revision (update/archive) is decided here: saved = apply to its target, archived = drop it.
        if (!command.text && !command.category && (command.status === "saved" || command.status === "archived")) {
          const resolved = store.memories.resolveRevision(command.memoryId, command.status === "saved")
          if (resolved.result !== "not_a_revision") {
            globalSink.append({ type: "memory.changed", memoryId: command.memoryId, change: "deleted" })
            if (resolved.result === "applied") globalSink.append({ type: "memory.changed", memoryId: resolved.targetId, change: "updated" })
            return resolved.result === "stale"
              ? reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: the memory changed since this proposal; it was dropped" })
              : reply(connection, command.id, { ok: true, result: { revision: resolved.result, targetId: resolved.targetId } })
          }
        }
        const { text, category, status, pinned } = command
        const current = store.memories.get(command.memoryId)
        if (!current) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: memory not found" })
        // A scope change keeps the memory (id, text, links); it is checked completely before anything is written.
        const destination = command.scope ? memoryDestination(command, current) : undefined
        if (destination && "error" in destination) return reply(connection, command.id, { ok: false, code: destination.code, message: `[DAEMON]: ${destination.error}` })
        const pinnedAfter = pinned === undefined ? current.pinned === true : pinned
        if (pinned === true) {
          if ((status ?? current.status) !== "saved" || current.kind === "update" || current.kind === "archive") return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: only saved memories can be pinned" })
          if (store.memories.pinnedIn(destination?.place ?? current, current.memoryId) >= MAX_PINNED_MEMORIES) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: at most ${MAX_PINNED_MEMORIES} memories can be pinned for a profile, project or session` })
        } else if (destination && pinnedAfter && (status ?? current.status) === "saved" && store.memories.pinnedIn(destination.place, current.memoryId) >= MAX_PINNED_MEMORIES)
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: the pinned memory does not fit: at most ${MAX_PINNED_MEMORIES} memories can be pinned for a profile, project or session` })
        if (destination && !store.memories.move(command.memoryId, destination.place)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: memory not found" })
        if (!store.memories.update(command.memoryId, { ...(text ? { text: details ? redactSecrets(text).text : text } : {}), ...(category !== undefined ? { category } : {}), ...(status ? { status } : {}), ...(command.reason ? { reason: command.reason } : {}), ...(pinned !== undefined ? { pinned } : {}), ...(details ? { details } : {}) }))
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: memory not found" })
        announceMemory(command.memoryId, "updated")
        return reply(connection, command.id, { ok: true })
      }
      case "memory.delete": {
        const removed = store.memories.get(command.memoryId)
        if (!store.memories.delete(command.memoryId)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: memory not found" })
        announceMemory(command.memoryId, "deleted", removed)
        return reply(connection, command.id, { ok: true })
      }
      case "git.status":
        return reply(connection, command.id, { ok: true, result: await readGitStatus(command.directory) })
      case "git.branch":
        return reply(connection, command.id, { ok: true, result: readGitBranch(command.directory) })
      case "codegraph.overview": {
        // The user's own switches win over the key: with the graph tools off, nothing is indexed for the panel either.
        const gate = options.codeOverview && featureOn(store.settings.get(), "codegraph") ? await options.codeGate?.check({ cwd: command.directory, mode: graphIndexMode(store.settings.get(), command.directory) }).catch(() => undefined) : undefined
        const result: import("@mendcode/protocol").CodegraphOverview = !options.codeOverview ? { state: "off", reason: "disabled by MENDCODE_CODEGRAPH=0" }
          : !featureOn(store.settings.get(), "codegraph") ? { state: "off", reason: "the codegraph feature is off" }
          : gate && !gate.index ? { state: "off", reason: gate.reason === "off" ? "/graph off" : gate.reason }
          : await options.codeOverview({ directory: command.directory, limit: command.limit, signal: connection.signal ?? new AbortController().signal })
        return reply(connection, command.id, { ok: true, result })
      }
      case "files.search":
        return reply(connection, command.id, { ok: true, result: await searchFiles({ directory: command.directory, ignore: store.settings.get().watcher?.ignore, query: command.query, ...(command.limit ? { limit: command.limit } : {}) }) })
      case "file.rest.read": {
        try {
          const result = await readFileApi({ directory: command.directory, input: command.input, signal: connection.signal, symbols: options.lsp?.workspaceSymbols?.bind(options.lsp), frecency: fileFrecency })
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: error instanceof FileApiError && error.code === "forbidden" ? "forbidden" : "invalid_command", message: error instanceof FileApiError ? error.message : "File request failed or cancelled" })
        }
      }
      case "file.view": {
        try {
          return reply(connection, command.id, { ok: true, result: await viewFile({ directory: command.directory, path: command.path, from: command.from, count: command.count, search: command.search, known: command.known, lang: command.lang }) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof FileApiError ? error.message : "File view failed" })
        }
      }
      case "file.edit": {
        if (!serverConfig.edit) return reply(connection, command.id, { ok: false, code: "unsupported", message: "File editing disabled; start the server with --edit" })
        try {
          return reply(connection, command.id, { ok: true, result: await editFile({ directory: command.directory, input: command.input }) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: error instanceof FileApiError && error.code === "forbidden" ? "forbidden" : "invalid_command", message: error instanceof FileApiError ? error.message : "File edit failed" })
        }
      }
      case "storage.report": {
        const cap = worktreeCapBytes(store.settings.get().worktreeCapGb)
        const cold = store.cold.report(store.settings.get().coldAfterDays ?? 0)
        const report = hostsReports(store) ? await hostedReport<ReturnType<typeof store.storageReport>>({ kind: "storage", dir: options.dir, now: clock.now() }) : store.storageReport()
        return reply(connection, command.id, { ok: true, result: { ...report, cold, trashBytes: await (await projectRestService()).storage.trashBytes("cached"), ...(cap ? { worktreeCapBytes: cap, worktreeBytes: await (await projectRestService()).storage.managedBytes(clientGone(connection)) } : {}) } })
      }
      case "storage.worktrees":
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: worktree storage is local only" })
        return reply(connection, command.id, { ok: true, result: await (await projectRestService()).storage.report(command.idleDays, clientGone(connection), {
          ...(command.measure ? { measure: command.measure } : {}),
          ...(command.artifacts ? { artifacts: true } : {}),
          ...(command.external ? { external: true } : {}),
          ...(worktreeCapBytes(store.settings.get().worktreeCapGb) ? { capBytes: worktreeCapBytes(store.settings.get().worktreeCapGb)! } : {}),
        }) })
      case "storage.clean":
        if ((command.worktrees || command.artifacts || command.external || command.worktreesOnly) && (connection.remoteAddress || connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: cleaning worktrees is local only" })
        return reply(connection, command.id, {
          ok: true,
          result: await cleanStorage({
            olderThanDays: command.olderThanDays ?? store.settings.get().retentionDays ?? DEFAULT_RETENTION_DAYS,
            ...(command.dryRun ? { dryRun: true } : {}),
            ...(command.vacuum ? { vacuum: true } : {}),
            ...(command.compact ? { compact: true } : {}),
            ...(command.deltaIdleDays === undefined ? {} : { deltaIdleDays: command.deltaIdleDays }),
            ...(command.worktrees ? { worktrees: true } : {}),
            ...(command.artifacts ? { artifacts: true } : {}),
            ...(command.external ? { external: true } : {}),
            ...(command.worktreesOnly ? { worktreesOnly: true } : {}),
            ...(clientGone(connection) ? { signal: clientGone(connection)! } : {}),
            ...(command.worktreeIdleDays === undefined ? {} : { worktreeIdleDays: command.worktreeIdleDays }),
          }),
        })
      case "scratchpad.get":
        return reply(connection, command.id, { ok: true, result: { text: readScratchpad(options.dir, command.directory) } })
      case "scratchpad.set":
        writeScratchpad(options.dir, command.directory, command.text)
        return reply(connection, command.id, { ok: true })
      case "backlog.get":
      case "backlog.change": {
        if (!featureOn(store.settings.get(), "backlog", { safeMode: options.safeMode })) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: the project backlog is off (/tier backlog on)" })
        try {
          const result = command.type === "backlog.get" ? readBacklog(options.dir, command.directory) : changeBacklog({ dir: options.dir, directory: command.directory, change: command.change, now: clock.now() })
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000)}` })
        }
      }
      case "continuity.list":
      case "continuity.get":
      case "continuity.cancel":
      case "continuity.wait": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
        try {
          const port = continuity.forSession(command.sessionId)
          const result = command.type === "continuity.list" ? { records: continuity.list(command.sessionId).filter((record) => !command.kind || record.kind === command.kind).map(({ output, answers, questions, error, ...record }) => record) }
            : command.type === "continuity.get" ? { record: port.get(command.recordId, command.offset, command.limit) }
            : command.type === "continuity.cancel" ? { record: port.cancel(command.recordId) }
            : { records: (await port.wait(command.recordIds, command.timeoutMs ?? 10000, new AbortController().signal)).map(({ id, status }) => ({ id, status })) }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: error instanceof Error ? error.message : "Continuity operation failed" }) }
      }
      case "settings.get":
        return reply(connection, command.id, { ok: true, result: { settings: store.settings.get() } })
      case "acp.chats": {
        // The agent process runs here with the user's authority: the local terminal, or a full token that reached the loopback port itself.
        if ((connection.remoteAddress || connection.peer) && !directLocalPeer(connection)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[ACP]: an agent's own chats are read on the machine it runs on; local only" })
        const chats = options.acpChats
        if (!chats?.known(command.agent)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[ACP]: ${command.agent} is not an ACP agent of this machine` })
        try {
          if (command.operation === "list") return reply(connection, command.id, { ok: true, result: await chats.list({ agent: command.agent, ...(command.cwd ? { cwd: command.cwd } : {}), ...(command.cursor ? { cursor: command.cursor } : {}) }) })
          if (command.operation === "read") return reply(connection, command.id, { ok: true, result: await chats.read({ agent: command.agent, chatId: command.chatId!, ...(command.cwd ? { cwd: command.cwd } : {}) }) })
          // Resume: a session of this machine on the agent, bound to its chat; the agent loads that chat when the next message starts the turn.
          const id = ids("session")
          store.createSession({ id, directory: command.directory!, title: "", origin: connectionOrigin(connection) })
          store.emptySessions.markExplicit(id)
          sessionSharing.created(id)
          store.setSessionModel(id, { model: `${ACP_MODEL_PREFIX}${command.agent}` })
          store.meta.set(pickedModelKey(id), "1")
          store.engineBindings.set(id, `acp:${command.agent}`, command.chatId!)
          announceSession(id, command.directory!)
          publishActivity(id, "idle", true)
          return reply(connection, command.id, { ok: true, result: { sessionId: id } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[ACP]: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
      case "acp.registry": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "ACP registry reads local configuration and PATH; local only" })
        if (!featureOn(store.settings.get(), "acp_registry", { safeMode: options.safeMode })) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Enable ACP registry with /tier acp_registry on (full tier)" })
        const { createAcpRegistry } = await import("./acp-registry")
        const registry = createAcpRegistry({ settings: () => store.settings.get(), save: (patch) => store.settings.set(patch) })
        try {
          const settings = command.operation === "add" ? registry.add(command.agentId!) : undefined
          if (settings) globalSink.append({ type: "settings.changed", settings })
          return reply(connection, command.id, { ok: true, result: { ...registry.list(), ...(settings ? { settings } : {}) } })
        } catch {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Cannot add ACP agent: unknown, already configured or config needs repair" })
        }
      }
      case "cache.status":
        return reply(connection, command.id, { ok: true, result: createCacheControl(store).status(command) })
      case "cache.set": {
        try {
          const { settings, report } = createCacheControl(store).set(command.input)
          globalSink.append({ type: "settings.changed", settings })
          return reply(connection, command.id, { ok: true, result: report })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${error instanceof Error ? error.message.slice(0, 500) : String(error)}` })
        }
      }
      case "ai.config": {
        const { AIConfigError } = await import("./ai-config")
        try {
          return reply(connection, command.id, { ok: true, result: (await getAIConfig()).run(command.directory, command.input) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: error instanceof AIConfigError ? error.code : "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 500)}` })
        }
      }
      case "settings.set": {
        if ("additionalDirectories" in command.patch && connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: extra directories are set on the machine that runs the commands" })
        if (("worktreeGcDays" in command.patch || "worktreeCapGb" in command.patch) && (connection.remoteAddress || connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: worktree cleanup is set on the machine that holds the worktrees" })
        if ("prReview" in command.patch && (connection.remoteAddress || connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: the PR reviewer's concurrency is set on the machine that runs the reviews" })
        if (connection.remoteAddress && REMOTE_HOST_SETTINGS.some((key) => key in command.patch)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: proxy, shell and web policy are set on the machine that runs the commands" })
        if ((connection.remoteAddress || connection.peer) && remoteExecutionSettings(command.patch)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: execution policy and feature switches are set on the machine that runs the commands" })
        if (connection.remoteAddress && ["sandbox", "trustedToolDirs", "allowedHttpHookUrls", "permission", "permissionAllow", "smartSandboxTrust", "engineSafetyPrompts", "engineEnvironment", "ownLogins", "projectConfig"].some((key) => key in command.patch)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: sandbox, trust and saved permission rules are set on the machine that runs the commands" })
        let settings: Settings
        const before = store.settings.get()
        try {
          settings = store.settings.set(command.patch)
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: invalid settings: ${error instanceof Error ? error.message.slice(0, 500) : String(error)}` })
        }
        await settingsSaved(before, settings, command.patch)
        if ("instructions" in command.patch) void remoteInstructions(options.dir).prefetch(settings.instructions ?? [])
        if ("prReview" in command.patch) prReview?.kick()
        // A device changes the model roles and is answered with those only: the rest of this machine's settings are not its to read.
        if (connection.peer?.scope === "sync-run") return reply(connection, command.id, { ok: true, result: { settings: settings.models ? { models: settings.models } : {} } })
        return reply(connection, command.id, { ok: true, result: { settings } })
      }
      case "tools.list":
      case "tools.trust": {
        const directory = canonicalDir(command.directory)
        if (command.type === "tools.trust") {
          if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: project trust is granted on the machine that runs the commands" })
          const current = store.settings.get().trustedToolDirs ?? []
          const next = command.trusted ? [...new Set([...current, directory])].slice(-200) : current.filter((dir) => dir !== directory)
          const settings = store.settings.set({ trustedToolDirs: next.length ? next : null })
          if (!command.trusted) assignments.clear()
          globalSink.append({ type: "settings.changed", settings })
          // Project extensions follow the same trust: they load (or stop applying) for the next use. So do project MCP servers.
          extensions.invalidateProject()
          await options.mcp?.invalidate?.(undefined)
          uiReload.sync()
        }
        const { tools, issues } = await customTools.list(directory)
        return reply(connection, command.id, { ok: true, result: { directory, tools, issues } })
      }
      case "profiles.list":
      case "profiles.install":
      case "profiles.capture":
      case "profiles.remove":
      case "profiles.restore":
      case "profiles.enable": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[PROFILES]: profile context reads local files; local only" })
        try { return reply(connection, command.id, { ok: true, result: await managePackages(command) }) }
        catch (error) {
          if (error instanceof PackageNotInstalledError) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: error.message })
          if (error instanceof PackageError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      }
      case "profiles.search":
      case "profiles.show":
      case "profiles.preview":
      case "profiles.sources":
      case "profiles.add-source":
      case "profiles.remove-source":
      case "profiles.refresh":
      case "profiles.config":
      case "profiles.resource":
      case "profiles.install-catalog":
      case "profiles.install-source":
      case "profiles.disable-all":
      case "profiles.assets": {
        try { return reply(connection, command.id, { ok: true, result: await packageCatalog(command) }) }
        catch (error) {
          if (error instanceof PackageError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      }
      case "profiles.create":
      case "profiles.update":
      case "profiles.delete-local": {
        try { return reply(connection, command.id, { ok: true, result: await packageAuthoring(command) }) }
        catch (error) {
          if (error instanceof PackageError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      }
      case "recipes.list":
      case "recipes.apply": {
        const recipes = readRecipes(layersFor(command.directory))
        if (command.type === "recipes.apply") {
          const recipe = recipes.find((entry) => entry.name === command.name)
          if (!recipe) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: no recipe named ${command.name}` })
          if (recipe.problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: recipe ${recipe.name}: ${recipe.problem}` })
          const catalog = options.models
          if (!catalog?.selectable) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: this engine chooses its own model" })
          for (const [role, choice] of Object.entries(recipe.roles)) {
            const problem = choice ? invalidChoice(choice, catalog, role as ModelRole) : undefined
            if (problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: recipe ${recipe.name}, ${role}: ${problem}` })
          }
          const settings = store.settings.set(rolesPatch(store.settings.get(), command.directory, recipe.roles) as never)
          globalSink.append({ type: "settings.changed", settings })
        }
        const active = activeRecipe(recipes, rolesFor(store.settings.get(), command.directory))
        return reply(connection, command.id, { ok: true, result: { recipes, ...(active ? { active } : {}) } })
      }
      default: return UNHANDLED
    }
  }

  async function commands8(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "compound.get":
      case "compound.configure":
      case "compound.start":
      case "compound.cancel": {
        if (connection.remoteAddress && !isLoopbackHost(connection.remoteAddress)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Compound control requires a local or authenticated loopback client" })
        try {
          const compound = await getCompound()
          if (command.type === "compound.start") {
            const origin = command.input.originSessionId
            if (origin && (!store.hasSession(origin) || canonicalDir(store.sessionDirectory(origin)!) !== canonicalDir(command.input.directory))) throw new Error("Origin session must belong to the compound project")
            return reply(connection, command.id, { ok: true, result: { run: compound.start({ ...command.input, directory: canonicalDir(command.input.directory) }, peerLimits(connection) ? ((limits, by) => (id: SessionId) => toolInheritance.restrict(id, limits, by))(peerLimits(connection), `limited: started from ${peerName(connection)}`) : undefined) } })
          }
          const result = command.type === "compound.configure" ? compound.configure(command.config, command.expectedHash) : command.type === "compound.cancel" ? compound.cancel(command.runId) : compound.report(command.directory ? canonicalDir(command.directory) : undefined, command.runId)
          return reply(connection, command.id, { ok: true, result: { report: result } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[COMPOUND]: ${error instanceof Error ? error.message : String(error)}` }) }
      }
      case "providers.list":
      case "providers.set":
      case "providers.remove":
      case "providers.test":
      case "providers.refresh": {
        const providers = options.providers
        if (!providers) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: API-key providers need the native engine" })
        // Keys only ever go in (providers.set); every reply carries ProviderInfo, which has no key field.
        if (command.type === "providers.list") {
          // A read-only peer neither changes the provider file's mode nor sees any part of a key.
          const readOnly = connection.peer?.readOnly === true
          const listed = providers.list(readOnly)
          return reply(connection, command.id, { ok: true, result: { providers: readOnly ? listed.map(({ keyTail: _keyTail, ...provider }) => provider) : listed } })
        }
        if (command.type === "providers.set") {
          const { id: _id, clientId: _clientId, type: _type, provider, providerType, ...fields } = command
          const done = providers.set({ id: provider, providerType, ...fields })
          return reply(connection, command.id, done.ok ? { ok: true, result: { provider: done.provider } } : done)
        }
        if (command.type === "providers.remove") {
          const done = providers.remove(command.provider)
          return reply(connection, command.id, done.ok ? { ok: true, result: { providers: done.providers } } : done)
        }
        if (command.type === "providers.test") {
          const result = await providers.test(command.provider, command.model)
          if (!result) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: no provider named ${command.provider}` })
          return reply(connection, command.id, { ok: true, result })
        }
        const refreshed = await providers.refresh(command.provider)
        return reply(connection, command.id, refreshed.ok ? { ok: true, result: { provider: refreshed.provider } } : refreshed)
      }
      case "providers.auth.methods":
      case "providers.auth.status":
      case "providers.auth.plan":
      case "providers.auth.authorize":
      case "providers.auth.action":
      case "providers.auth.metadata": {
        try {
          // A client paired with a full remote token already saves provider keys (`providers.set`) and runs sessions here, so it may also
          // sign this daemon in to a subscription (a ChatGPT login that has to finish on the machine the daemon runs on). Every other
          // remote connection, a read-only or sync token, and `providers.auth.metadata` (which fetches and runs a login command) stay local.
          if (connection.remoteAddress && ["providers.auth.authorize", "providers.auth.action", "providers.auth.metadata"].includes(command.type)) {
            const paired = command.type !== "providers.auth.metadata" && connection.remoteAddress !== "http" && connection.peer !== undefined && !connection.peer.readOnly && connection.peer.scope === undefined && activePeer(connection)
            if (!paired) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Provider credential changes need the machine that runs MendCode or a paired remote with a full token" })
            logLine("info", `[AUTH]: ${command.type}${"action" in command ? ` ${command.action}` : ""} ${"provider" in command ? command.provider : ""} by remote token ${connection.peer!.name} from ${connection.remoteAddress}`)
          }
          const result = command.type === "providers.auth.methods" ? { methods: providerAuth.methods(command.provider) }
            : command.type === "providers.auth.status" ? { statuses: providerAuth.status(command.provider) }
            : command.type === "providers.auth.plan" ? { plan: providerAuth.plan(command.provider, command.method) }
            : command.type === "providers.auth.authorize" ? { authorization: await providerAuth.authorize(command.provider, command.method, command.open) }
            : command.type === "providers.auth.metadata" ? { metadata: await providerAuth.metadata.login(command) }
            : { status: await providerAuth.action(command.provider, command.action, command.input) }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${error instanceof Error ? error.message : "Provider authentication failed"}` })
        }
      }
      case "models.config.get":
        return reply(connection, command.id, { ok: true, result: { ...catalogConfig(options.info?.engine ?? "unknown", catalog, rolesFor(store.settings.get(), command.directory)) } })
      case "models.default.set": {
        try {
          const preset = command.preset ? catalogPresets(catalog).find((preset) => preset.name === command.preset) : undefined
          if (command.preset && !preset) throw new Error(`unknown model preset ${command.preset}`)
          const asked = preset ?? { provider: command.provider!, model: command.model!, authMode: command.authMode }
          // A model the saved list lacks may be one the account gained since: the list is asked for again once before it is refused.
          let choice: ModelChoice
          try { choice = catalogChoice(asked, catalog) } catch (error) {
            if (!catalog.discover) throw error
            await catalog.discover()
            choice = catalogChoice(asked, catalog)
          }
          const roles = { ...rolesFor(store.settings.get(), command.directory), main: choice }
          if (!command.dryRun) {
            const settings = store.settings.set(rolesPatch(store.settings.get(), command.directory, roles) as never)
            globalSink.append({ type: "settings.changed", settings })
          }
          return reply(connection, command.id, { ok: true, result: { ...catalogConfig(options.info?.engine ?? "unknown", catalog, roles), mode: command.dryRun ? "dry-run" : "write", writesConfig: !command.dryRun, writesSecrets: false } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${(error as Error).message}` })
        }
      }
      case "providers.catalog": {
        const login = options.info?.login ? await options.info.login().catch(() => ({ ok: false })) : undefined
        const api = options.providers?.inventory?.() ?? []
        const ownAuth = providerAuth.chatgpt.status()
        return reply(connection, command.id, { ok: true, result: { providers: [...api, { id: "chatgpt", name: "ChatGPT", type: options.info?.engine ?? "unknown", configured: ownAuth.source === "v2" || Boolean(login), enabled: ["native", "codex"].includes(options.info?.engine ?? ""), authReady: ownAuth.source === "v2" ? ownAuth.state === "authorized" : login?.ok ?? null, authMode: "chatgpt-subscription-oauth", models: catalog.list().filter((entry) => !entry.provider && !entry.engine).length, requiredEnv: [], presentEnv: [], credentialStored: ownAuth.source === "v2" }], callsProviders: false, secretsPrinted: false } })
      }
      case "providers.logout": {
        if (command.provider === "chatgpt" || command.provider === "github-copilot") {
          if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "OAuth credential changes are local only" })
          const status = await providerAuth.action(command.provider, "logout")
          if (command.provider === "github-copilot") options.providers?.logout?.(command.provider)
          return reply(connection, command.id, { ok: true, result: { status } })
        }
        const done = options.providers?.logout?.(command.provider)
        if (!done) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: stored API credentials unavailable; subscription login is managed by its adapter" })
        return reply(connection, command.id, done.ok ? { ok: true, result: { provider: done.provider } } : done)
      }
      case "mcp.add": {
        try {
          const result = addMcpConfig({ ...command, dir: options.dir, pending: Boolean(connection.remoteAddress || connection.peer) })
          if (!command.dryRun) {
            options.mcp?.invalidate?.(command.scope === "project" ? command.directory : undefined)
            if (connection.remoteAddress || connection.peer) {
              try { await options.mcp?.suspend?.({ ...(command.scope === "project" ? { directory: command.directory } : {}), server: command.name }) }
              catch { throw new Error("MCP request saved as pending; could not suspend the previous client") }
            }
            globalSink.append({ type: "mcp.changed", directory: command.directory, server: command.name })
          }
          const { path: _path, ...publicResult } = result
          return reply(connection, command.id, { ok: true, result: connection.remoteAddress || connection.peer ? publicResult : result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${(error as Error).message}` })
        }
      }
      case "mcp.decide": {
        try {
          const result = decideMcpConfig({ ...command, dir: options.dir })
          options.mcp?.invalidate?.(command.scope === "project" ? command.directory : undefined)
          globalSink.append({ type: "mcp.changed", directory: command.directory, server: command.server })
          return reply(connection, command.id, { ok: true, result })
        } catch {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "MCP request expired or changed; refresh before approving" })
        }
      }
      case "mcp.debug": {
        if (!options.mcp?.debug) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: MCP debug unavailable" })
        try {
          return reply(connection, command.id, { ok: true, result: { ...await options.mcp.debug({ directory: command.directory, server: command.server }) } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` })
        }
      }
      case "status.watch": {
        const directory = path.resolve(command.directory)
        const current = connection.statusWatches.get(directory)
        if (command.watching && !current) connection.statusWatches.set(directory, statusLines.watch(directory))
        if (!command.watching && current) {
          current()
          connection.statusWatches.delete(directory)
        }
        return reply(connection, command.id, { ok: true })
      }
      case "themes.list": {
        const layers = layersFor(command.directory)
        return reply(connection, command.id, { ok: true, result: { themes: readLayerThemes(layers), toolDesigns: readLayerToolDesigns(layers), footerPacks: readLayerFooterPacks(layers) } })
      }
      case "theme.validate":
      case "theme.install":
      case "theme.select": {
        try {
          const themes = createThemes({ dir: options.dir, settings: store.settings, applyProfile: (theme) => {
            const result = tuiControl.run({ operation: "apply", profile: { theme } })
            globalSink.append({ type: "tui.changed", profile: result.profile as Record<string, never> })
          }, changed: (settings) => { globalSink.append({ type: "settings.changed", settings }) } })
          return reply(connection, command.id, { ok: true, result: themes.run(command) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[THEME]: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
      case "commands.list": {
        try {
          const { mcpCommands, mcpCatalogCommands } = await import("./custom-commands")
          const commands = await loadCustomCommands({ directory: command.directory, userDir: options.dir, layers: resourceLayersFor(command.directory), prompts: connection.peer?.readOnly ? [] : mcpCommands(options.mcp?.cachedPrompts?.(command.directory) ?? []), extra: connection.peer?.readOnly ? [] : await extensions.commandEntries(command.directory) })
          if (!connection.peer?.readOnly && options.mcp?.catalog) {
            const catalog = await options.mcp.catalog(command.directory)
            for (const prompt of catalog.prompts) {
              if (commands.some((entry) => entry.name.toLowerCase() === prompt.id.toLowerCase())) continue
              commands.push(mcpCatalogCommands([prompt])[0]!)
            }
          }
          return reply(connection, command.id, { ok: true, result: { commands: commands.map(({ body: _body, mcp: _mcp, ...summary }) => summary) } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) }) }
      }
      case "commands.discover": {
        const { mcpCommands } = await import("./custom-commands")
        const discovered = await options.mcp?.listPrompts?.(command.directory) ?? { prompts: [], issues: [] }
        const commands = mcpCommands(discovered.prompts).map(({ body: _body, mcp: _mcp, ...summary }) => summary)
        return reply(connection, command.id, { ok: true, result: { commands, issues: discovered.issues } })
      }
      case "commands.execute": {
        const directory = store.sessionDirectory(command.sessionId)
        if (!directory) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "unknown session" })
        const displayText = `/${command.name.toLowerCase()}${command.args.trim() ? ` ${command.args.trim()}` : ""}`
        try {
          if (await extensions.hasCommand(directory, command.name)) return handle(connection, { ...command, type: "user.submit", text: displayText, attachments: command.attachments ?? [] })
          const { mcpCommands, mcpCatalogCommands } = await import("./custom-commands")
          let definition = (await loadCustomCommands({ directory, userDir: options.dir, layers: resourceLayersFor(directory), prompts: mcpCommands(options.mcp?.cachedPrompts?.(directory) ?? []) })).find((entry) => entry.name === command.name.toLowerCase())
          if (!definition && command.name.includes(":")) definition = mcpCommands((await options.mcp?.listPrompts?.(directory))?.prompts ?? []).find((entry) => entry.name === command.name.toLowerCase())
          let fromCatalog = false
          if ((!definition || definition.source === "mcp") && command.name.includes(":") && options.mcp?.catalog) {
            const matches = (await options.mcp.catalog(directory)).prompts.filter((entry) => entry.id.toLowerCase() === command.name.toLowerCase())
            if (matches.length > 1) throw new Error(`ambiguous MCP prompt /${command.name}`)
            const prompt = matches[0]
            if (prompt) {
              definition = mcpCatalogCommands([prompt])[0]!
              fromCatalog = true
            }
          }
          if (!definition) throw new Error(`unknown command /${command.name}`)
          const ambiguous = (await import("./custom-commands")).ambiguousCommand(definition)
          if (ambiguous) throw new Error(ambiguous)
          const sessionModel = resolveModel({ role: "main", session: store.sessionModel(command.sessionId), roles: rolesFor(store.settings.get(), directory), catalog })
          let invocation = { command: definition, args: command.args }
          const skillText = await skillInvocation(directory, definition, command.args)
          if (skillText !== undefined) invocation = { command: { ...definition, body: "$ARGUMENTS" }, args: skillText }
          if (fromCatalog) {
            const prompt = await expandMcpPrompt(options.mcp!, directory, command.name, command.args)
            if (prompt === undefined) throw new Error(`unknown MCP prompt /${command.name}`)
            const { mcp: _mcp, ...summary } = definition
            // Insert MCP content as an argument so template syntax in its text stays inert.
            invocation = { command: { ...summary, body: "$ARGUMENTS" }, args: prompt }
          }
          const prepared = await commandExecution.prepare({
            ...invocation, directory,
            current: command.selection?.model ?? sessionModel, sessionModel, hasSelection: command.selection !== undefined,
            currentAgent: command.selection?.agent ?? (livePermission(command.sessionId) === "plan" ? "plan" : store.sessionAgent(command.sessionId) ?? "build"),
            agents: agents.report({ directory }).agents, permission: livePermission(command.sessionId),
            trusted: (store.settings.get().trustedToolDirs ?? []).some((entry) => canonicalDir(entry) === canonicalDir(directory)),
          })
          if (prepared.subtask) {
            const task = await tasks.start(command.sessionId, { description: `/${command.name}`, prompt: prepared.text + (command.contextText ?? ""), agent: prepared.agent }, { displayText, attachments: command.attachments ?? [], ...(prepared.model ? { model: prepared.model } : {}) }, peerLimits(connection))
            announceSession(task.taskId, directory, command.sessionId)
            const queued = store.readAfter(task.taskId, 0, 10).find((event) => event.type === "queue.added")
            return reply(connection, command.id, { ok: true, result: { task, ...(queued?.type === "queue.added" ? { queueId: queued.queueId } : {}) } })
          }
          return handle(connection, { id: command.id, clientId: command.clientId, type: "user.submit", sessionId: command.sessionId, text: prepared.text + (command.contextText ?? ""), displayText, attachments: command.attachments ?? [], ...(prepared.model || definition.agent || command.selection?.agent ? { selection: { ...(prepared.model ? { model: prepared.model } : {}), ...(definition.agent || command.selection?.agent ? { agent: prepared.agent } : {}) } } : {}) })
        } catch (error) {
          const message = captured(command.sessionId, error instanceof Error ? error.message : String(error))
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "ok" in message ? "command failed" : message.text })
        }
      }
      case "extensions.list":
        return reply(connection, command.id, { ok: true, result: await extensions.report(command.directory) })
      case "extensions.disable": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: extensions are turned on and off on the machine that runs them" })
        const current = store.settings.get().disabledExtensions ?? []
        const next = command.disabled ? [...new Set([...current, command.name])].slice(-200) : current.filter((name) => name !== command.name)
        globalSink.append({ type: "settings.changed", settings: store.settings.set({ disabledExtensions: next.length ? next : null }) })
        // Reloads the registrations (the extension's module is not run again) and tells every terminal to do the same.
        return reply(connection, command.id, { ok: true, result: await uiReload.reload(command.directory) })
      }
      case "extensions.flags": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: extension flags come from a command line on this machine" })
        const directory = store.hasSession(command.sessionId) ? store.sessionDirectory(command.sessionId) : undefined
        if (!directory) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const checked = await extensions.checkFlags(directory, command.flags)
        if (!checked.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: checked.error })
        const text = JSON.stringify(checked.values)
        // The meta store keeps 500 characters a value: a longer set would be cut into invalid JSON, so it is refused instead.
        if (text.length > 480) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "extension flag values are too long together (480 characters)" })
        store.meta.set(`session.extension-flags:${command.sessionId}`, text)
        return reply(connection, command.id, { ok: true, result: { flags: checked.values } })
      }
      case "hooks.list": {
        // Shell hooks, their recent runs, and everything project-local that still waits for `tools.trust` (what the startup trust prompt names).
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: hook status is local only" })
        const directory = canonicalDir(command.directory)
        const report = shellHooks.report(directory)
        const [tools, listed] = await Promise.all([customTools.list(directory), extensions.list(directory)])
        const mcpHeld = options.mcp ? (await options.mcp.status(directory).catch(() => ({ servers: [] }))).servers.filter((server) => server.needsTrust).length : 0
        const pending = { hooks: report.pending.hooks, tools: tools.tools.filter((tool) => tool.source === "project" && !tool.trusted).length, extensions: listed.filter((entry) => entry.source !== "user" && !entry.trusted).length, ...(mcpHeld ? { mcp: mcpHeld } : {}) }
        return reply(connection, command.id, { ok: true, result: { ...report, pending } })
      }
      default: return UNHANDLED
    }
  }

  async function commands9(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "plugins.install":
      case "plugins.auth-methods":
      case "plugins.auth-start":
      case "plugins.auth-complete": {
        try {
          const result = command.type === "plugins.install" ? await installPlugin({ dataDir: options.dir, directory: path.resolve(command.directory), spec: command.spec, ...(command.global !== undefined ? { global: command.global } : {}), ...(command.force !== undefined ? { force: command.force } : {}) })
            : command.type === "plugins.auth-methods" ? { providers: await extensions.authMethods(command.directory) }
            : command.type === "plugins.auth-start" ? await extensions.authStart(command.directory, command.provider, command.method, command.inputs ?? {})
            : await extensions.authComplete(command.directory, command.flowId, command.code)
          if (command.type === "plugins.install") await uiReload.reload(command.directory)
          return reply(connection, command.id, { ok: true, result })
        } catch {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: plugin operation failed; check selection, offline cache and /extensions" })
        }
      }
      case "plugins.metadata": {
        if (command.operation === "list") return reply(connection, command.id, { ok: true, result: { entries: pluginMetadata.list(command.plugin, store.listSessions({ directory: command.directory, limit: 500 }).map((session) => session.sessionId)) } })
        if (!command.sessionId || !store.hasSession(command.sessionId) || path.resolve(store.sessionDirectory(command.sessionId) ?? "") !== path.resolve(command.directory)) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: plugin metadata session does not belong to this directory" })
        try {
          const metadata = command.operation === "patch" ? pluginMetadata.patch(command.plugin, command.sessionId, command.patch ?? {}) : pluginMetadata.get(command.plugin, command.sessionId)
          return reply(connection, command.id, { ok: true, result: { metadata } })
        } catch {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: invalid plugin metadata patch" })
        }
      }
      case "extensions.report":
        uiReload.report(connection, command.revision, command.errors)
        return reply(connection, command.id, { ok: true })
      case "extensions.reload": {
        const report = await uiReload.reload(command.directory)
        const claude = command.sessionId && !connection.peer?.readOnly ? await engine.refresh?.(command.sessionId).catch(() => undefined) : undefined
        return reply(connection, command.id, { ok: true, result: claude ? { ...report, claude } : report })
      }
      case "extensions.export":
        return reply(connection, command.id, { ok: true, result: await uiReload.exportLook(command.directory) })
      case "commands.expand": {
        // An extension command runs in the daemon when its text is submitted: expanding keeps `/name args` so `user.submit` runs it.
        if (!connection.peer?.readOnly && await extensions.hasCommand(command.directory, command.name)) return reply(connection, command.id, { ok: true, result: { prompt: `/${command.name.toLowerCase()}${command.args.trim() ? ` ${command.args.trim()}` : ""}` } })
        const found = (await loadCustomCommands({ directory: command.directory, userDir: options.dir, layers: resourceLayersFor(command.directory) })).find((c) => c.name === command.name.toLowerCase())
        if (!found) {
          try {
            const prompt = !connection.peer?.readOnly && options.mcp ? await expandMcpPrompt(options.mcp, command.directory, command.name, command.args) : undefined
            if (prompt !== undefined) return reply(connection, command.id, { ok: true, result: { prompt } })
          } catch (error) {
            return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` })
          }
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: unknown command /${command.name}` })
        }
        const ambiguous = (await import("./custom-commands")).ambiguousCommand(found)
        if (ambiguous) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${ambiguous}` })
        let skillText: string | undefined
        try { skillText = await skillInvocation(command.directory, found, command.args) } catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` }) }
        return reply(connection, command.id, { ok: true, result: { prompt: skillText ?? (await import("./custom-commands")).expandCommand(found.body, command.args), ...(found.agent ? { agent: found.agent } : {}), ...(found.model ? { model: found.model } : {}), ...(found.subtask !== undefined ? { subtask: found.subtask } : {}) } })
      }
      case "mcp.catalog":
      case "mcp.resources.list":
      case "mcp.prompts.list": {
        if (!options.mcp?.catalog) return reply(connection, command.id, { ok: true, result: { resources: [], templates: [], prompts: [], issues: [] } })
        try {
          const catalog = await options.mcp.catalog(command.directory)
          const result = command.type === "mcp.resources.list" ? { resources: catalog.resources, templates: catalog.templates, issues: catalog.issues } : command.type === "mcp.prompts.list" ? { prompts: catalog.prompts, issues: catalog.issues } : { ...catalog }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` })
        }
      }
      case "mcp.resource.read":
      case "mcp.prompt.get": {
        try {
          if (command.type === "mcp.resource.read" && options.mcp?.readResource) return reply(connection, command.id, { ok: true, result: { contents: await options.mcp.readResource(command) } })
          if (command.type === "mcp.prompt.get" && (options.mcp?.getPromptResult || options.mcp?.getPrompt)) {
            const result = await (options.mcp.getPromptResult?.(command) ?? options.mcp.getPrompt!(command))
            return reply(connection, command.id, { ok: true, result: typeof result === "string" ? { messages: [{ role: "user", content: { type: "text", text: result } }] } : { ...result } })
          }
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: MCP content unavailable" })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${(error as Error).message}` })
        }
      }
      case "attachment.add":
        try {
          const { bytes, mime, name } = await readAttachment(command.path, { home: homedir() })
          return reply(connection, command.id, { ok: true, result: { attachment: store.putBlob(bytes, mime), name } })
        } catch (error) {
          if (error instanceof AttachmentError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      case "attachment.put":
        try {
          // A piece of a larger file: kept per connection until its last piece, which is checked and stored as a whole.
          let whole: string | Uint8Array = command.data
          if (command.part) {
            const owner = uploadOwner(connection)
            const key = `${owner}${command.part.upload}`
            const piece = new Uint8Array(Buffer.from(command.data, "base64"))
            const upload = command.part.index === 0 ? { pieces: [] as Uint8Array[], bytes: 0, at: 0 } : partialUploads.get(key)
            if (!upload || upload.pieces.length !== command.part.index) {
              partialUploads.delete(key)
              throw new AttachmentError("attachment pieces must arrive in order from index 0")
            }
            upload.pieces.push(piece)
            upload.bytes += piece.length
            upload.at = Date.now()
            if (upload.bytes > TEXT_PUT_MAX_BYTES) {
              partialUploads.delete(key)
              throw new AttachmentError(`${command.name} exceeds the ${TEXT_PUT_MAX_BYTES / 1_048_576} MiB text limit`)
            }
            if (!command.part.last) {
              partialUploads.delete(key)
              // At most a few uploads per connection are open at once; the oldest goes first.
              if ([...partialUploads.keys()].filter((each) => each.startsWith(owner)).length >= 4) partialUploads.delete([...partialUploads.keys()].find((each) => each.startsWith(owner))!)
              partialUploads.set(key, upload)
              return reply(connection, command.id, { ok: true, result: { received: upload.bytes } })
            }
            partialUploads.delete(key)
            whole = Buffer.concat(upload.pieces)
          }
          const { bytes, mime, name } = decodeAttachment(whole, command.name)
          return reply(connection, command.id, { ok: true, result: { attachment: store.putBlob(bytes, mime), name } })
        } catch (error) {
          if (error instanceof AttachmentError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      case "attachment.clipboard":
        // The clipboard belongs to the machine the daemon runs on, never to a remote or peer client.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: clipboard access is local only" })
        try {
          if (command.text && clipboard.readText) {
            const text = await clipboard.readText()
            if (text) return reply(connection, command.id, { ok: true, result: { kind: "text", text } })
          }
          const { bytes, mime } = await clipboard.read()
          return reply(connection, command.id, { ok: true, result: { attachment: attachedBy(connection, store.putBlob(bytes, mime)), name: "clipboard.png", ...imageDimensions(bytes) } })
        } catch (error) {
          if (error instanceof AttachmentError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      case "attachment.read": {
        // Session blobs are served by hash only (no path ever reaches the filesystem from the wire), to local clients and to a remote client with a full or run token, for a blob that belongs to the session it names.
        if ((connection.remoteAddress || connection.peer) && !runCapablePeer(connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("run_token_scope") })
        // An image still in the prompt belongs to no message yet: a local client reads the ones it attached itself and the ones in the session's saved draft.
        const local = !connection.remoteAddress && !connection.peer && !connection.agent
        const info = store.sessionBlob(command.sessionId, command.sha256) ?? (local ? connection.attached?.get(command.sha256) ?? store.drafts.get(command.sessionId)?.attachments.find((ref) => ref.sha256 === command.sha256) : undefined)
        if (!info) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: no such attachment in this session" })
        const offset = command.offset ?? 0
        blobReads ??= (await import("./blob-reads")).createBlobReads({ read: store.readBlob })
        const part = await blobReads.partAsync(command.sha256, offset, ATTACHMENT_READ_CHUNK, store.readBlobAsync)
        if (!part) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: offset is past the end of the attachment" })
        return reply(connection, command.id, { ok: true, result: { sha256: command.sha256, mime: info.mime, ...part } })
      }
      case "attachment.paste":
        try {
          const resolved = await resolvePastedPath(command.path, { home: homedir(), ...(command.directory ? { directory: command.directory } : {}), ...(command.allowDirectory ? { allowDirectory: true } : {}) })
          if (resolved.kind === "image" || resolved.kind === "document") return reply(connection, command.id, { ok: true, result: { kind: resolved.kind, attachment: attachedBy(connection, store.putBlob(resolved.bytes, resolved.mime)), name: resolved.name, ...(resolved.kind === "image" ? imageDimensions(resolved.bytes) : {}) } })
          if (resolved.kind === "mention") return reply(connection, command.id, { ok: true, result: { kind: "mention", path: resolved.path } })
          if (resolved.kind === "file") return reply(connection, command.id, { ok: true, result: { kind: "file", path: resolved.path, name: resolved.name, size: resolved.size, type: resolved.type } })
          return reply(connection, command.id, { ok: true, result: { kind: "text", name: resolved.name, content: resolved.content, ...(resolved.directory ? { directory: true } : {}) } })
        } catch (error) {
          if (error instanceof AttachmentError) return reply(connection, command.id, { ok: false, code: "invalid_command", message: error.message })
          throw error
        }
      case "attachment.upload": {
        // A file attached to a prompt becomes readable where its chat runs: here it stays put, on a hub it is copied into the chat's uploads folder.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[ATTACHMENT]: files are attached from this machine only" })
        const file = normalizeDroppedPath(command.path, homedir())
        const info = await stat(file).catch(() => undefined)
        if (!path.isAbsolute(file) || !info?.isFile()) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[ATTACHMENT]: not a file: ${file}` })
        if (!syncHubOf?.(command.sessionId)) return reply(connection, command.id, { ok: true, result: { path: file, size: info.size, copied: false } })
        try { return reply(connection, command.id, { ok: true, result: await (await syncService()).upload(command.sessionId, file) }) }
        catch (error) { return reply(connection, command.id, syncFailure(error)) }
      }
      case "attachment.stage": {
        // Best effort: the prompt copies whatever is still missing when it goes. Only blobs this machine holds, whole, are sent.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[ATTACHMENT]: files are attached from this machine only" })
        if (!syncHubOf?.(command.sessionId)) return reply(connection, command.id, { ok: true, result: { staged: false } })
        const held = store.blobStored(command.attachment.sha256, command.attachment.bytes, true)
        if (!held) return reply(connection, command.id, { ok: true, result: { staged: false } })
        const staged = await (await syncService()).stage(command.sessionId, command.attachment)
        return reply(connection, command.id, { ok: true, result: { staged } })
      }
      case "review.query":
      case "review.update":
        if (!store.sessionDirectory(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[REVIEW]: session not found" })
        try {
          const result = command.type === "review.query" ? await reviews.read(command.sessionId, command.query) : await reviews.update(command.sessionId, command.change)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: error instanceof NotGitError ? "not_git" : "invalid_command", message: error instanceof Error ? error.message : String(error) })
        }
      case "changes.query":
      case "changes.file":
        try {
          const loaded = await readChanges(command.directory, command.type === "changes.file" ? { only: command.path } : {})
          // A read-only peer sees which files changed and by how much, never their content (a diff can hold credentials).
          const report = connection.peer?.readOnly ? { ...loaded, files: loaded.files.map((file) => ({ ...file, diff: "", truncated: file.truncated || file.diff !== "" })) } : loaded
          if (command.type === "changes.file") return reply(connection, command.id, { ok: true, result: report.files[0] ?? {} })
          return reply(connection, command.id, { ok: true, result: report })
        } catch (error) {
          if (error instanceof NotGitError) return reply(connection, command.id, { ok: false, code: "not_git", message: error.message })
          throw error
        }
      case "ide.query":
      case "ide.configure":
      case "ide.open": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "IDE bridge is local only" })
        try {
          const result = command.type === "ide.query" ? await ide.query(command.directory)
            : command.type === "ide.configure" ? await ide.configure(command.directory, command.enabled, command.dbPath, command.editor)
            : await ide.open(command.directory, command.filePath, command.line, command.character)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "IDE bridge failed" }) }
      }
      case "url.open": {
        // A click on a link in a terminal: the browser opens on this machine, so a remote client never gets to do it.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Opening links is local only" })
        try {
          await (options.openUrl ?? (await import("./open-url")).openUrl)(command.url)
          return reply(connection, command.id, { ok: true, result: { opened: true } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "Could not open the browser" }) }
      }
      case "image.open": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Opening images is local only" })
        try {
          await (options.openImage ?? (await import("./open-url")).openImage)({ path: command.path, ...(command.reveal ? { reveal: true } : {}) })
          return reply(connection, command.id, { ok: true, result: { opened: true } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "Could not open the image" }) }
      }
      case "app.open": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Opening apps is local only" })
        try {
          await (options.openApp ?? (await import("./open-url")).openApp)(command.app)
          return reply(connection, command.id, { ok: true, result: { opened: true } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "Could not open the app" }) }
      }
      case "session.changes":
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Session file snapshots are local only" })
        return reply(connection, command.id, history.changes(command))
      case "session.savings":
        return reply(connection, command.id, sessionPanelSavings(store, command.sessionId, connection))
      case "mcp.status": {
        const report = options.mcp ? await options.mcp.status(command.directory) : { servers: [], issues: [] }
        const pending = pendingMcpServers({ dir: options.dir, directory: command.directory })
        report.servers = [...report.servers.filter((server) => !pending.some((entry) => entry.name === server.name)), ...pending]
        if (!connection.remoteAddress && !connection.peer) return reply(connection, command.id, { ok: true, result: report })
        // A server's command line, error and stderr tail can carry its credentials: a remote peer gets them masked.
        const mask = (text: string) => redactSecrets(text).text
        return reply(connection, command.id, { ok: true, result: { servers: report.servers.map((server) => ({ ...server, ...(server.pending ? { pending: { ...server.pending, details: [] } } : {}), command: mask(server.command), stderr: server.stderr.map(mask), ...(server.lastError !== undefined ? { lastError: mask(server.lastError) } : {}) })), issues: report.issues.map((issue) => ({ ...issue, message: mask(issue.message) })) } })
      }
      case "catalog.rest": {
        const { CatalogRestError } = await import("./catalog-rest")
        try { return reply(connection, command.id, { ok: true, result: await (await getCatalogRest()).run(command.directory, command.input, connection.signal ?? new AbortController().signal) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: error instanceof CatalogRestError ? error.code : "invalid_command", message: error instanceof CatalogRestError ? error.message : "Catalog operation failed" }) }
      }
      case "lsp.query": {
        if (!options.lsp) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: LSP is not available" })
        const { operation, filePath, line, character, query } = command
        const report = await options.lsp.query({ operation, filePath, line, character, query, cwd: command.directory })
        return reply(connection, command.id, { ok: true, result: report })
      }
      case "lsp.install": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: language servers are installed on the machine that runs them" })
        if (!options.lspInstall) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: LSP is not available" })
        const result = await options.lspInstall({ server: command.server, cwd: command.directory })
        if (result.reason) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[LSP]: ${command.server} was not installed: ${result.reason}` })
        return reply(connection, command.id, { ok: true, result })
      }
      case "formatter.status":
      case "formatter.file": {
        if (!options.formatter) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: Formatter is not available" })
        const report = command.type === "formatter.status" ? await options.formatter.status({ cwd: command.directory }) : await options.formatter.file({ cwd: command.directory, path: command.path })
        return reply(connection, command.id, { ok: true, result: report })
      }
      default: return UNHANDLED
    }
  }

  async function commands10(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "mcp.auth": {
        const action = command.action ?? "start"
        const mcp = options.mcp
        if (!mcp?.startAuth || !mcp.cancelAuth || !mcp.forgetAuth) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: MCP OAuth is not available" })
        const target = { directory: command.directory, server: command.server }
        const changed = () => {
          if (!stopped) globalSink.append({ type: "mcp.changed", ...target })
        }
        try {
          if (action === "cancel") {
            await mcp.cancelAuth(target)
            changed()
            return reply(connection, command.id, { ok: true })
          }
          if (action === "forget") {
            const server = await mcp.forgetAuth(target)
            changed()
            return reply(connection, command.id, { ok: true, result: { server } })
          }
          const started = await mcp.startAuth(target)
          // Both authorization and denial/cancellation change the status; never wait for the browser in the ack.
          void started.completion.then(changed, changed)
          changed()
          return reply(connection, command.id, { ok: true, result: { url: started.url } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
      case "mcp.restart":
        if (!options.mcp) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: MCP is not available" })
        try {
          return reply(connection, command.id, { ok: true, result: { server: await options.mcp.restart({ directory: command.directory, server: command.server }) } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${error instanceof Error ? error.message : String(error)}` })
        }
      case "prompt.history":
      case "prompt.record":
      case "prompt.history.delete": {
        // What the user typed on this machine (commands, shell lines, drafts) is not for peers or remote clients to read or change.
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: prompt history is local only" })
        if (command.type === "prompt.history") {
          // Each text goes out twice (`prompts` for older clients, `entries`): the newest entries that fit one frame are sent, and one
          // too big on its own (a long pasted message) is left out, so a long history never turns into an oversized, empty reply.
          let room = MAX_FRAME_BYTES - 8_192
          const entries = store.promptEntries(command.directory, command.limit).filter((entry) => {
            const size = 2 * Buffer.byteLength(JSON.stringify(entry))
            if (size > room) return false
            room -= size
            return true
          })
          return reply(connection, command.id, { ok: true, result: { prompts: entries.map((entry) => entry.text), entries } })
        }
        if (command.type === "prompt.history.delete") {
          const removed = command.entryId !== undefined ? Number(store.removePrompt(command.directory, command.entryId)) : store.clearPromptDrafts(command.directory)
          return reply(connection, command.id, { ok: true, result: { removed } })
        }
        // Typed text may hold a pasted secret: it is stored as its marker, like a draft.
        const typed = captured(command.sessionId, command.text)
        if ("ok" in typed) return reply(connection, command.id, typed)
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const kept = store.recordPrompt(command.sessionId, typed.text, command.kind)
        return reply(connection, command.id, { ok: true, ...(kept ? { result: { kept } } : {}) })
      }
      case "resource.mode.set":
        scheduler.setMode(command.mode)
        return reply(connection, command.id, { ok: true })
      case "diagnostics.resources":
        Bun.gc(true)
        return reply(connection, command.id, {
          ok: true,
          result: { ...registry.snapshot(), connections: connections.size, actors: actors.size, jobs: scheduler.snapshot().length, rssBytes: residentBytes(), memory: residentMemoryUsage(), pid: process.pid, uptime: process.uptime() },
        })
      case "diagnostics.snapshot":
        return reply(connection, command.id, { ok: true, result: { path: await (await import("./diagnostics")).writeDiagnosticsSnapshot(options.dir) } })
      case "job.schedule":
      case "job.cancel":
        return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: no job types are registered in F1" })
      case "session.list": {
        const rest = pacer()
        if (!connection.remoteAddress && !connection.peer && featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode })) {
          for (const session of store.listSessions({ directory: command.directory, limit: 500 })) { await rest(); if (store.hasSession(session.sessionId)) lifecycle.evaluate(session.sessionId) }
        }
        places?.sweep()
        const away = places?.later() ?? []
        if (command.ranked) {
          if (!command.find?.trim() || command.ids || command.state !== undefined || command.active !== undefined) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: ranked goes with find, and not with ids, state or active" })
          return reply(connection, command.id, { ok: true, result: { sessions: [], ranked: sessionAutomation.rank(command, away).slice(0, 5_000) } })
        }
        // Others are answered while the list is put together: the chats they touch meanwhile are read again before it goes.
        const touched = new Set<SessionId>()
        const touch = (id: SessionId) => { touched.add(id) }
        activityListeners.push(touch)
        let paced: Awaited<ReturnType<typeof sessionAutomation.listPaced>>
        try {
          paced = await sessionAutomation.listPaced(command, {
            away,
            // The sub-agents a list draws under their parents. The side chat of a session is not one.
            children: () => [...askingChildren, ...workingChildren, ...store.recentSubagents(clock.now() - 86_400_000, 200)].filter((id) => !asideSessions.isAside(id)),
          }, rest)
          await rest()
        } finally { activityListeners.splice(activityListeners.indexOf(touch), 1) }
        const listed = sessionAutomation.reread(paced, command, touched)
        // A full page that lost rows to those changes looks like the last one: it says there is more behind it.
        const more = listed.length < paced.length && (paced.length >= (command.limit ?? 100) || Buffer.byteLength(JSON.stringify(paced)) >= MAX_FRAME_BYTES / 2) ? { more: true } : {}
        const ofProject = (id: SessionId) => !command.directory || store.sessionDirectory(id) === command.directory
        const counts = command.counts ? { counts: { later: away.filter(ofProject).length, tucked: store.archivedCount(command.directory) } } : {}
        // The unsent drafts, in one query, so a list can label an untitled session; whoever may not call `draft.get` (a read-only token) does not get them here.
        const heads = connection.peer?.readOnly ? new Map() : store.drafts.heads(listed.map((summary) => summary.sessionId))
        if (command.includePr && !connection.peer && !connection.remoteAddress && !connection.agent) {
          const reviewer = prReview && prReviewOn() ? prReview : undefined
          let badgeBytes = 8_000 // Keep half of sessionAutomation's frame reserve for existing live fields.
          for (const summary of listed) {
            const link = summary.lifecycle?.pr
            const watched = prWatch.latest(summary.sessionId)
            const pr = link && (link.url !== watched?.url || link.checkedAt > watched.checkedAt)
              ? { number: link.number, state: link.state.toLowerCase() as "open" | "merged" | "closed", url: link.url, checkedAt: link.checkedAt }
              : watched
            if (!pr) continue
            const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(pr.url)?.[1]
            if (!repo) continue
            const newer = reviewer?.sessionPr(repo, summary.directory, pr.number)
            const badge = newer && newer.checkedAt > pr.checkedAt ? { ...pr, ...newer } : pr
            badgeBytes -= Buffer.byteLength(JSON.stringify(badge)) + 6
            if (badgeBytes < 0) break
            summary.pr = badge
          }
        }
        const sessions = listed.map((summary) => ({ ...summary, ...todayMark(summary.sessionId, summary.directory), ...liveInfo(summary.sessionId), ...(syncHubOf?.(summary.sessionId) ?? {}), ...(summary.state === "waiting_approval" && syncHubOf?.(summary.sessionId) ? mirrorPending(summary.sessionId) : {}), ...(heads.has(summary.sessionId) ? { draft: heads.get(summary.sessionId) } : {}) }))
        // The live fields and drafts came after the rows were counted: the rows that fit go, and the next page starts after them.
        return reply(connection, command.id, { ok: true, result: { sessions, ...counts, ...more } }, () => {
          let room = MAX_FRAME_BYTES - 16_000
          const past = sessions.findIndex((session) => (room -= Buffer.byteLength(JSON.stringify(session)) + 1) < 0)
          return { sessions: past < 0 ? sessions : sessions.slice(0, past), ...counts, ...more }
        })
      }
      case "session.get":
      case "session.inspect": {
        // The summary is written only when a local reader asks for it, never by a read a terminal or a script repeats.
        if (command.type === "session.inspect" && command.summary && !connection.remoteAddress && !connection.peer && featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode })) await metadata.summary(command.sessionId)
        if (command.type === "session.get") {
          const session = sessionAutomation.detail(command.sessionId)
          return reply(connection, command.id, session ? { ok: true, result: { session: { ...session, ...modelDetails(command.sessionId) } } } : { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        }
        const result = sessionAutomation.inspect(command.sessionId, command.limit)
        return reply(connection, command.id, result ? { ok: true, result: { ...result, session: { ...result.session, ...modelDetails(command.sessionId) } } } : { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
      }
      case "session.stats": {
        const stats = await statsOf(command.sessionId)
        return reply(connection, command.id, stats ? { ok: true, result: { stats, text: sessionStatsText(stats) } } : { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
      }
      case "session.detach": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
        store.detached.set(command.sessionId)
        const child = tasks.get(command.sessionId)
        if (child) tasks.detach(child.parentId, child.taskId)
        sessionBackground.register(command.sessionId, { state: store.pendingRequestsOf(command.sessionId).length ? "needs_input" : actors.get(command.sessionId)?.snapshot().turnId ? "working" : "completed" })
        return reply(connection, command.id, { ok: true })
      }
      case "session.control": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        try { return reply(connection, command.id, { ok: true, result: await controlSession(command.sessionId, command.action) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error).slice(0, 500) }) }
      }
      case "task.list": {
        const listed = tasks.list(command.sessionId).map(withContext)
        // Large answers can together exceed one frame. Keep all statuses and point to the full results, never change the stored task.
        const room = MAX_FRAME_BYTES - 8192
        if (listed.reduce((n, task) => n + task.result.length, 0) > room / 6 && Buffer.byteLength(JSON.stringify(listed)) > room) {
          const metadata = Buffer.byteLength(JSON.stringify(listed.map(task => ({ ...task, result: "" }))))
          const marker = "… [open task for full result]"
          const preview = Math.max(0, Math.floor(((room - metadata) / listed.length - Buffer.byteLength(marker)) / 6))
          for (const [i, task] of listed.entries()) if (task.result.length > preview) {
            const prefix = task.result.slice(0, preview).replace(/[\uD800-\uDBFF]$/, "")
            listed[i] = { ...task, result: prefix + marker }
          }
        }
        return reply(connection, command.id, { ok: true, result: { tasks: listed } })
      }
      case "task.run":
      case "task.status": {
        try {
          if (command.type === "task.run") {
            if (command.input.engine && (connection.remoteAddress || connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: cross-engine delegation is local only" })
            // A peer's `task.run` starts the sub-agent under the peer's limits, even in a chat whose own turn has none.
            const task = await tasks.port.run(command.sessionId, command.input, new AbortController().signal, undefined, peerLimits(connection))
            return reply(connection, command.id, { ok: true, result: { task } })
          }
          if (command.action === "detach") return reply(connection, command.id, { ok: true, result: { task: tasks.detach(command.sessionId, command.taskId) } })
          const text = await tasks.port.status(command.sessionId, { task_id: command.taskId, action: command.action ?? "get", timeout_ms: command.timeoutMs }, new AbortController().signal)
          return reply(connection, command.id, { ok: true, result: { task: tasks.get(command.taskId), text } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error) }) }
      }
      case "background.stop": {
        // The user stops what runs in the background of a session (`/ps`): one item by its listed id, or all of them.
        const shells = background.listAll(command.sessionId).filter((task) => task.status === "running" && (!command.taskId || task.id === command.taskId))
        const engine = (engineTasks.get(command.sessionId) ?? []).filter((task) => !command.taskId || `engine:${task.id}` === command.taskId)
        if (command.taskId && !shells.length && !engine.length) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: nothing with that id runs in the background of this session" })
        for (const task of shells) background.stopByUser(command.sessionId, task.id)
        const stop = engineTaskStops.get(command.sessionId)
        const failed: string[] = []
        for (const task of engine) {
          try {
            if (!stop) throw new Error("no stop")
            await stop(task.id)
          } catch { failed.push(secrets.mask(command.sessionId, task.description || task.kind)) }
        }
        if (shells.length) globalSink.append({ type: "session.background.changed", sessionId: command.sessionId })
        return reply(connection, command.id, { ok: true, result: { stopped: shells.length + engine.length - failed.length, failed } })
      }
      case "background.list":
        return reply(connection, command.id, { ok: true, result: { tasks: [
          ...[...engineTasks].filter(([sessionId]) => !command.sessionId || sessionId === command.sessionId).flatMap(([sessionId, tasks]) => tasks.map((task) => ({ id: `engine:${task.id}`, sessionId, command: secrets.mask(sessionId, task.description || task.kind), startedAt: task.startedAt, status: "running" as const, kind: /agent/i.test(task.kind) ? "agent" as const : "command" as const }))),
          ...background.listAll(command.sessionId).map((task) => ({ ...task, command: secrets.mask(task.sessionId as SessionId, task.command) })),
        ].slice(0, 40) } })
      case "draft.set": {
        // An unsent prompt is stored too: a pasted secret in it is kept as its marker, never as text.
        const draftText = captured(command.sessionId, command.text)
        if ("ok" in draftText) return reply(connection, command.id, draftText)
        const before = store.drafts.heads([command.sessionId]).get(command.sessionId)
        if (!store.drafts.set(command.sessionId, draftText.text, followPlaced(command.attachments ?? [], command.text, draftText.text))) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        // Other terminals label an untitled session by its draft: they hear when it appears, changes its first line or goes (not on every keystroke).
        const after = store.drafts.heads([command.sessionId]).get(command.sessionId)
        if (before?.preview !== after?.preview || before?.attachments !== after?.attachments || before?.images !== after?.images || (before === undefined) !== (after === undefined)) {
          publishActivity(command.sessionId, actors.get(command.sessionId)?.snapshot().foreground ?? "idle", true, after ?? null)
        }
        if (after && !connection.peer) prepareEngine(command.sessionId)
        return reply(connection, command.id, { ok: true })
      }
      case "draft.get": {
        const draft = store.drafts.get(command.sessionId)
        return reply(connection, command.id, { ok: true, result: draft ? { draft } : {} })
      }
      case "draft.list": {
        if (command.maxAgeDays !== undefined) store.drafts.prune(clock.now() - command.maxAgeDays * 86_400_000)
        return reply(connection, command.id, { ok: true, result: { drafts: store.drafts.list({ ...(command.directory ? { directory: command.directory } : {}), ...(command.excludeSessionId ? { excludeSessionId: command.excludeSessionId } : {}), ...(command.limit ? { limit: command.limit } : {}) }) } })
      }
      case "session.agent-command.policy":
        return reply(connection, command.id, { ok: true, result: agentCommands.policy() })
      case "session.agent-command.list":
      case "session.agent-command.list-by-session":
      case "session.agent-command.create":
      case "session.agent-command.update": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Peer command authority is local only; remote policy is pending" })
        if (command.type === "session.agent-command.update" && !connection.subscriptions.has(command.sessionId)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Subscribe to the target session before reviewing its command" })
        try {
          if (command.type !== "session.agent-command.create" && command.sessionId && !store.hasSession(command.sessionId)) throw new Error("Unknown session")
          const result = command.type === "session.agent-command.list" ? command.sessionId && !command.incoming ? agentCommands.list(command.sessionId) : { commands: store.agentCommands.all(command.directory, command.incoming ? command.sessionId : undefined, clock.now()), metadata: store.agentCommands.metadata(command.directory) }
            : command.type === "session.agent-command.list-by-session" ? { commands: store.agentCommands.all(undefined, command.sessionId, clock.now()), metadata: store.agentCommands.metadata(store.sessionDirectory(command.sessionId)) }
            : { command: command.type === "session.agent-command.create" ? await agentCommands.create(command.sessionId, command.targetSessionId, command.request, command.expiresAt) : await agentCommands.review(command.sessionId, command.commandId, command.state) }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error).slice(0, 4000) }) }
      }
      case "session.agent-command.patch": {
        if (connection.remoteAddress || !connection.subscriptions.has(command.sessionId)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Subscribe locally to the target session before updating its command" })
        try { return reply(connection, command.id, { ok: true, result: { command: await agentCommands.patch(command.sessionId, command.commandId, command) } }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error).slice(0, 4000) }) }
      }
      case "session.fanout": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Fan-out worktrees are local only" })
        if (!featureOn(store.settings.get(), "fanout", { safeMode: options.safeMode })) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Enable /tier fanout on (full)" })
        try {
          if (command.action === "start" && (!command.prompt || !command.models)) throw new Error("Fan-out needs prompt and models")
          // `/fanout compare` shows each branch's summary: written here, on that request, for the branches that moved on since theirs.
          if (command.action === "compare") await Promise.all((fanout.compare(command.sessionId).branches as Array<{ sessionId: SessionId }>).map((branch) => metadata.summary(branch.sessionId)))
          const result = command.action === "compare" ? fanout.compare(command.sessionId) : await fanout.start(command.sessionId, command.prompt!, command.models!)
          if (command.action === "start") fanoutSummary(command.sessionId)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : "Fan-out failed").text.slice(0, 400) }) }
      }
      case "session.meta": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Session metadata is local only" })
        if (!featureOn(store.settings.get(), "session_meta", { safeMode: options.safeMode })) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Enable /tier session_meta on (balanced)" })
        try { return reply(connection, command.id, { ok: true, result: await lifecycle.run(command.sessionId, command.input) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : "Metadata operation failed").text.slice(0, 400) }) }
      }
      case "session.rename": {
        const title = command.title.trim()
        if (!title) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: title is empty" })
        if (!store.renameSession(command.sessionId, title)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        sessionSharing.changed(command.sessionId)
        store.meta.set(`session.title.manual:${command.sessionId}`, "true")
        publishActivity(command.sessionId, actors.get(command.sessionId)?.snapshot().foreground ?? "idle", true)
        return reply(connection, command.id, { ok: true })
      }
      case "session.children": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
        return reply(connection, command.id, { ok: true, result: { sessions: store.sessionChildren(command.sessionId).slice(0, 100).map((id) => sessionAutomation.detail(id)) } })
      }
      case "session.background.list":
      case "session.background.register":
      case "session.background.remove":
      case "session.background.writer.acquire":
      case "session.background.writer.release":
      case "session.agent-view.metadata.list":
      case "session.agent-view.metadata.get":
      case "session.agent-view.metadata.patch": {
        if (connection.remoteAddress && command.type !== "session.background.list" && command.type !== "session.agent-view.metadata.list" && command.type !== "session.agent-view.metadata.get") return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Background and metadata control is local only" })
        try { return reply(connection, command.id, { ok: true, result: sessionBackground.handle(command)! }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "target_mismatch", message: String(error).slice(0, 4000) }) }
      }
      case "session.delete": {
        if (store.hasSession(command.sessionId) && !actors.get(command.sessionId)?.snapshot().turnId) {
          try { await sessionSharing.beforeDelete(command.sessionId) }
          catch { return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Could not unshare session; retry before deleting" }) }
        }
        const endedIn = store.sessionDirectory(command.sessionId)
        const removed = removeSession(command.sessionId)
        if (removed === "removed") staticShare.forget(command.sessionId)
        if (removed === "unknown") return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        if (removed === "busy") return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: a turn is running in that session" })
        if (endedIn) void shellHooks.sessionEnd({ sessionId: command.sessionId, cwd: endedIn, reason: "deleted" }).catch(() => {})
        return reply(connection, command.id, { ok: true })
      }
      case "session.archive": {
        if (!store.setSessionArchived(command.sessionId, !command.restore)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        places?.forget(command.sessionId)
        const archivedIn = store.sessionDirectory(command.sessionId)
        if (!command.restore && archivedIn) void shellHooks.sessionEnd({ sessionId: command.sessionId, cwd: archivedIn, reason: "archived" }).catch(() => {})
        publishActivity(command.sessionId, actors.get(command.sessionId)?.snapshot().foreground ?? "idle", true)
        return reply(connection, command.id, { ok: true, result: { session: sessionAutomation.detail(command.sessionId) } })
      }
      case "session.place": {
        // Whoever works in one folder moves only its chats, those of a family too.
        const within = connection.directory === undefined ? undefined : (id: SessionId) => canonicalDir(store.sessionDirectory(id) ?? "/") === connection.directory
        if (within && command.items.some((item) => store.hasSession(item.sessionId) && !within(item.sessionId))) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "session outside selected workspace" })
        const result = (await loadPlaces()).place(command.items, { family: command.family, reason: command.reason, ...(within ? { within } : {}) })
        return reply(connection, command.id, { ok: true, result })
      }
      case "session.search": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: searching message text is local only" })
        try {
          const hits = store.sessionSearch.search({ text: command.text, ...(command.regex ? { regex: true } : {}), ...(command.sessionIds ? { sessionIds: command.sessionIds } : {}), ...(command.directory ? { directory: command.directory } : {}), ...(command.limit ? { limit: command.limit } : {}) })
          return reply(connection, command.id, { ok: true, result: { hits: hits.map((hit) => ({ sessionId: hit.sessionId, snippet: redactSecrets(hit.snippet).text })) } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      default: return UNHANDLED
    }
  }

  async function commands11(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "session.context-window": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const choice = options.models ? resolveModel({ role: "main", session: store.sessionModel(command.sessionId), roles: rolesFor(store.settings.get(), store.sessionInfo(command.sessionId)?.directory), catalog: options.models }) : undefined
        const outcome = sessionContextWindow({ meta: store.meta, settings: store.settings, sessionId: command.sessionId, tokens: command.tokens, always: command.always === true, model: options.models && choice ? catalogModel(options.models, choice.model) : undefined, modelId: choice?.model })
        if (!outcome.ok) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${outcome.message}` })
        if (outcome.settings) globalSink.append({ type: "settings.changed", settings: outcome.settings })
        return reply(connection, command.id, { ok: true, result: outcome.result })
      }
      case "workflow.start":
      case "workflow.list":
      case "workflow.get":
      case "workflow.control":
      case "workflow.preview":
      case "workflow.save":
      case "workflow.definitions":
      case "workflow.saved":
      case "workflow.revision.get":
      case "workflow.permissions":
      case "workflow.retry-phase":
      case "workflow.script":
        // Script workflows run code: a remote address or an authenticated peer cannot start, save or change one.
        // A device's run token lists only what its hub chats started (docs/sync.md); a device daemon adds the runs of its hub to its own list.
        {
          const added = peerLimits(connection)
          const by = `limited: ${command.type === "workflow.start" ? "started" : "retried"} from ${peerName(connection)}`
          // A remote client's start limits the run for good, its retry or verify limits the run's sessions until the machine's own user does the same; every other control limits nothing.
          const limits = added ? { start: (root: SessionId) => toolInheritance.restrict(root, added, by), touch: (id: SessionId) => toolInheritance.touch(id, added, by) } : { untouch: (id: SessionId) => toolInheritance.untouch(id) }
          return reply(connection, command.id, await syncWorkflowsOf(connection, command, await workflows.handle(command, { local: !connection.remoteAddress && !connection.peer, limits })))
        }
      case "workflow.events":
      case "workflow.artifacts":
      case "workflow.receipt":
      case "workflow.export":
      case "loop.artifacts":
      case "loop.receipt":
      case "loop.export":
        return reply(connection, command.id, automationLedger.handle(command))
      case "loop.events": {
        const journal = await loopControl(command)
        const ledger = automationLedger.handle({ ...command, limit: Math.min(command.limit, 100) })
        return reply(connection, command.id, ledger.ok ? { ...ledger, result: { ...ledger.result, ...(journal.ok ? journal.result : {}) } } : journal)
      }
      case "context.query": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const harness = harnessOf(command.sessionId)
        if (harness) return reply(connection, command.id, { ok: true, result: { ...await harnessReport(command.sessionId, harness), sessionId: command.sessionId } })
        if (!engine.contextReport) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: context report is not available for this engine" })
        const baseReport = await engine.contextReport(command.sessionId)
        // Which extension owns how much of the tool schemas: already inside `tools`, shown beside it so a heavy one can be turned off.
        const owned = extensionsEnabled && store.sessionDirectory(command.sessionId) ? await extensions.costs(store.sessionDirectory(command.sessionId)!).catch(() => []) : []
        const withExtensions = owned.length ? { ...baseReport, extensions: owned.slice(0, 64).map((entry) => ({ id: `extension:${entry.name}`, label: entry.name, chars: entry.tokens * 4, tokens: entry.tokens, count: entry.tools })) } : baseReport
        // Extension tools are named in the rent table by their extension, so a heavy and unused one is easy to find.
        const toolOwners = owned.length && baseReport.rent ? await extensions.toolOwners(store.sessionDirectory(command.sessionId)!).catch(() => new Map<string, string>()) : undefined
        const report = toolOwners?.size ? { ...withExtensions, rent: baseReport.rent!.map((entry) => toolOwners.has(entry.tool) ? { ...entry, owner: `extension:${toolOwners.get(entry.tool)}` } : entry) } : withExtensions
        const info = options.models ? catalogModel(options.models, report.model) : undefined
        // The provider's count of the last call, derived from what usage already stores (the `context` column stays empty for most providers); not once a compaction packed the history since.
        const measured = report.measuredTokens === undefined ? lastMeasuredContext(store, command.sessionId) : undefined
        const measuredPart = measured !== undefined ? { measuredTokens: measured } : {}
        const override = windowOverride({ meta: store.meta, sessionId: command.sessionId, model: info, settings: store.settings.get() })
        if (override) return reply(connection, command.id, { ok: true, result: { ...report, ...measuredPart, sessionId: command.sessionId, contextWindow: override.tokens, ...(override.source === "session" ? { contextWindowOverride: true } : { contextWindowModelSetting: true }) } })
        return reply(connection, command.id, { ok: true, result: { ...report, ...measuredPart, sessionId: command.sessionId, ...(report.contextWindow === undefined && info?.contextWindow ? { contextWindow: info.contextWindow } : {}) } })
      }
      case "usage.recover": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Usage recovery is local only" })
        try { return reply(connection, command.id, { ok: true, result: await recoverUsage(store, command, restore) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error && error.message.startsWith("[COLD]:") ? error.message : "Recovery refused: check the idle session, harness binding, JSONL file (1 GiB max) and preview fingerprint." }) }
      }
      case "usage.query": {
        if (command.from > command.to) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: usage range is reversed" })
        const profile = options.usageProfile ? await options.usageProfile().catch(() => ({})) : {}
        const { type: _type, id: _id, clientId: _clientId, ...query } = command
        const asked = { kind: "usage" as const, dir: options.dir, now: clock.now(), ...(options.defaultDirectory ? { defaultDirectory: options.defaultDirectory } : {}), query, today: localDay(clock.now()) }
        const report = hostsReports(store) ? await hostedReport<Omit<UsageReport, "quotas">>(asked)
          : await (await import("./report-host")).buildReport(store, asked, async () => ({ prices: [], types: [] })) as Omit<UsageReport, "quotas">
        return reply(connection, command.id, {
          ok: true,
          result: {
            ...report,
            quotas: store.latestQuota(),
            ...(Object.keys(profile).length ? { profile } : {}),
          },
        })
      }
      case "usage.waste": {
        if (command.from > command.to) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: usage range is reversed" })
        if (hostsReports(store)) {
          const { type: _type, id: _id, clientId: _clientId, ...query } = command
          const settings = store.settings.get()
          const result = await hostedReport<UsageWasteReport>({
            kind: "waste", dir: options.dir, now: clock.now(), ...(options.defaultDirectory ? { defaultDirectory: options.defaultDirectory } : {}), query,
            features: { idle_compact: featureOn(settings, "idle_compact", { safeMode: options.safeMode }), wait_cache: featureOn(settings, "wait_cache", { safeMode: options.safeMode }) },
          }, (models) => ({
            prices: models.flatMap(([provider, model]) => { const price = modelPrice(provider, model); return price ? [[provider, model, price]] : [] }),
            types: [...new Set(models.map(([provider]) => provider))].flatMap((id) => { const type = providerType(id); return type ? [[id, type]] : [] }),
          }))
          return reply(connection, command.id, { ok: true, result })
        }
        return reply(connection, command.id, { ok: true, result: usageWaste(command) })
      }
      case "usage.weather.query":
        return reply(connection, command.id, { ok: true, result: await usageWeather(command) })
      case "session.events": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        return reply(connection, command.id, { ok: true, result: readEventsWindow({ store, sessionId: command.sessionId, before: command.before, after: command.after, limit: command.limit, includeReverted: command.includeReverted }) })
      }
      case "plan.review.list": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        return reply(connection, command.id, { ok: true, result: { reviews: readPlanReviews(store, command.sessionId) } })
      }
      case "interaction.list": {
        try { return reply(connection, command.id, { ok: true, result: interactions.list(canonicalDir(command.directory), command.kind) }) }
        catch { return reply(connection, command.id, { ok: false, code: "internal", message: "Pending requests exceed the response limit" }) }
      }
      case "memory.side-chat": {
        const directory = canonicalDir(command.directory)
        const payload = command.payload
        if (payload.root && canonicalDir(payload.root) !== directory) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "Memory root outside selected workspace" })
        return reply(connection, command.id, { ok: true, result: await memoryAssistant.sideChat(directory, payload, connection.signal) })
      }
      case "agent.create": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Agent creation is local only" })
        try {
          const outcome = command.generate ? await generateAgentOutcome(command, connection.signal) : undefined
          const created = await createAgentFile(options.dir, command, outcome)
          const loaded = agents.report({ directory: canonicalDir(command.directory) }).agents.find((agent) => agent.file === created.file)
          return reply(connection, command.id, { ok: true, result: { ...created, agent: reportedAgent(connection, loaded ?? created.agent) } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error) }) }
      }
      case "agent.debug": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Agent debug is local only" })
        const directory = canonicalDir(command.directory)
        const agent = agents.inspect(directory, command.name)
        if (!agent) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `Agent ${command.name} not found or untrusted; run agent list` })
        if (!engine.debugAgent) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Agent debug needs the native engine" })
        try {
          const sessionId = ids("session")
          const inspected = await engine.debugAgent({ directory, sessionId, agent })
          if (!command.tool) return reply(connection, command.id, { ok: true, result: { agent: reportedAgent(connection, agent), ...inspected, callsProviders: false } })
          if (!inspected.tools[command.tool]) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `Tool ${command.tool} is disabled or unavailable for agent ${agent.name}` })
          store.createSession({ id: sessionId, directory, title: `Debug tool run (${agent.name})` })
          if (agent.name !== "build" && agent.name !== "plan") store.setSessionAgent(sessionId, agent.name)
          if (agent.model) store.setSessionModel(sessionId, { model: agent.model })
          const turnId = ids("turn")
          const permission = defaultPermissionFor(store.settings.get(), directory) ?? "ask"
          const result = await engine.debugAgent({ directory, sessionId, agent, run: { tool: command.tool, params: command.params ?? {}, turn: {
            sessionId, turnId, text: `Debug ${command.tool}`, attachments: [], signal: new AbortController().signal,
            newItemId: () => ids("item"), emit: (event) => {
              if (event.type === "item.started") sessionSink.append({ ...event, sessionId, turnId })
              else if (event.type === "item.delta" || event.type === "item.completed") sessionSink.append({ ...event, sessionId })
            },
            // The explicit tool command supplies approval, while runCall still enforces tool/path denies and the agent's cap.
            ask: async (request) => request.kind === "approval" ? { kind: "approve", scope: "once" } : { kind: "deny", reason: "Debug tools cannot ask interactive questions" },
            permissionMode: () => permission, setPermissionMode: () => {},
          } } })
          return reply(connection, command.id, { ok: true, result: { agent: reportedAgent(connection, agent), ...result, sessionId, tool: command.tool, input: command.params ?? {}, callsProviders: command.tool === "task" } })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: String(error).slice(0, 4000) }) }
      }
      case "bot.list":
      case "bot.create":
      case "bot.duplicate":
      case "bot.file":
      case "bot.save":
      case "bot.draft":
      case "bot.delete":
      case "bot.activity":
      case "bot.memory": {
        const service = await import("./bot-service")
        // Only a session with a live actor in a turn is busy: found in memory, read from the store once per request, when the first external bot asks.
        let busy: NonNullable<ReturnType<typeof sessionAutomation.detail>>[] | undefined
        const busySessions = () => busy ??= [...actors.keys()].flatMap((id) => {
          const foreground = foregroundOf(id)
          const session = foreground && foreground !== "idle" && foreground !== "error" ? sessionAutomation.detail(id) : undefined
          return session?.model ? [session] : []
        })
        // The chats of every bot from one read of the table: a query for each bot scanned it whole, over a hundred times per list.
        let roster: ReturnType<typeof store.sessionRoster> | undefined
        const chatsWhere = (mine: (chat: ReturnType<typeof store.sessionRoster>[number]) => boolean) =>
          (roster ??= store.sessionRoster()).filter(mine).slice(0, 100).flatMap((chat) => sessionAutomation.detail(chat.sessionId) ?? [])
        const context: import("./bot-service").BotContext = {
          fromAgent: !!(connection.agent || connection.client?.callerAgent),
          dir: options.dir,
          agents: () => agents.report({ directory: options.dir }),
          sessions: (name) => chatsWhere((chat) => chat.agent === name),
          sessionsOfModel: (model) => chatsWhere((chat) => !chat.empty && chat.model?.startsWith(model) === true),
          rest: pacer(),
          // A prefix, as `sessionsOfModel` matches in the store.
          busySessionsOfModel: (model) => busySessions().filter((session) => session.model!.model.startsWith(model)),
          unusedChat: (sessionId) => store.emptySessions.has(sessionId as SessionId, { anyModel: true }),
          connectors: () => options.botConnectors ?? [],
          // Schedules are loops the bot owns; read only when loops already exist (nothing is loaded for this).
          schedules: (name) => loops.list().filter((loop) => loop.agent === name && loop.state !== "stopped" && loop.state !== "completed").map((loop) => ({ loopId: loop.loopId, name: loop.name, trigger: describeTrigger(loop.trigger), directory: loop.directory, state: loop.state, runs: loop.runs, ...(loop.nextWakeAt !== undefined ? { nextWakeAt: loop.nextWakeAt } : {}) })),
        }
        try {
          switch (command.type) {
            case "bot.list": {
              const report = await service.listBots(context, { fresh: command.fresh, bot: command.bot })
              if (!connection.client?.botHome) {
                report.bots = report.bots.map((bot) => bot.identity.home ? { ...bot, identity: legacyIdentity(bot.identity) } : bot)
                report.external = report.external.map((bot) => bot.identity?.home ? { ...bot, identity: legacyIdentity(bot.identity) } : bot)
              }
              if (!command.showModelFor) return reply(connection, command.id, { ok: true, result: report })
              const seen = new Map<SessionId, ReturnType<typeof modelDetails>>()
              const projects = (items: typeof report.bots[number]["projects"]) => items.map((project) => ({ ...project, sessions: project.sessions.map((session) => {
                const detail = sessionAutomation.detail(session.sessionId)
                if (!detail || detail.parentId || detail.later) return session
                let models = seen.get(session.sessionId)
                if (!models) { models = modelDetails(session.sessionId); seen.set(session.sessionId, models) }
                return { ...session, ...models }
              }) }))
              const own = report.bots.find((bot) => bot.name === command.showModelFor)
              if (own) report.bots = report.bots.map((bot) => bot === own ? { ...bot, projects: projects(bot.projects) } : bot)
              else report.external = report.external.map((bot) => bot.id === command.showModelFor && bot.projects ? { ...bot, projects: projects(bot.projects) } : bot)
              return reply(connection, command.id, { ok: true, result: report })
            }
            case "bot.create": {
              if (context.fromAgent && command.home?.deviceId) throw new service.RemoteHomeRefusal()
              const outcome = command.generate ? await generateAgentOutcome(command, connection.signal) : undefined
              const created = await service.createBot({ dir: options.dir, command, ...(outcome ? { outcome } : {}), exists: (name) => context.agents().agents.some((agent) => agent.name === name), write: createAgentFile })
              const loaded = agents.report({ directory: options.dir }).agents.find((agent) => agent.file === created.file)
              return reply(connection, command.id, { ok: true, result: { ...created, agent: reportedAgent(connection, loaded ?? created.agent) } })
            }
            case "bot.file": return reply(connection, command.id, { ok: true, result: await service.botFile(context, command) })
            case "bot.duplicate":
            case "bot.save": {
              if (command.type === "bot.save" && context.fromAgent && command.home && command.home.deviceId) throw new service.RemoteHomeRefusal()
              const report = command.type === "bot.save" ? await service.saveBot(context, command) : await service.duplicateBot(context, command)
              return reply(connection, command.id, { ok: true, result: { ...report, agent: reportedAgent(connection, report.agent) } })
            }
            case "bot.delete": return reply(connection, command.id, { ok: true, result: await service.deleteBot(context, command) })
            case "bot.draft": {
              const outcome = await generateAgentOutcome(command, connection.signal)
              return reply(connection, command.id, { ok: true, result: service.draftBot({ command, outcome, exists: (name) => context.agents().agents.some((agent) => agent.name === name) }) })
            }
            case "bot.memory": return reply(connection, command.id, { ok: true, result: service.botMemory(context, command) })
            case "bot.activity": return reply(connection, command.id, { ok: true, result: await service.botActivity(context, command) })
          }
        } catch (error) {
          const code = error instanceof service.RemoteHomeRefusal ? "forbidden" : command.type === "bot.list" && command.showModelFor ? "internal" : "invalid_command"
          return reply(connection, command.id, { ok: false, code, message: error instanceof Error ? error.message : String(error) })
        }
      }
      case "agents.list":
      case "session.agent.set": {
        const sessionId = command.sessionId
        if (sessionId && !store.hasSession(sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const directory = (command.type === "agents.list" ? command.directory : undefined) ?? (sessionId ? store.sessionDirectory(sessionId) : undefined)
        if (!directory) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: agents.list needs a directory or a session" })
        if (command.type === "session.agent.set") {
          const name = command.agent === null || command.agent === "build" ? undefined : command.agent
          const problem = agents.selectable(directory, name ?? "build")
          if (problem) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: `[DAEMON]: ${problem}` })
          // `plan` is plan mode itself; any other agent leaves it (like an approved plan does), so the picker never shows one while the session runs as another.
          const mode = livePermission(command.sessionId)
          const target = name === "plan" ? "plan" : mode === "plan" ? "ask" : undefined
          const previousAgent = store.sessionAgent(command.sessionId)
          const nextAgent = name === "plan" ? undefined : name
          store.setSessionAgent(command.sessionId, nextAgent)
          resetPickForAgentSwitch(command.sessionId, previousAgent, nextAgent)
          const actor = target && target !== mode ? actorFor(command.sessionId) : undefined
          if (actor && target) await actor.handle({ id: command.id, clientId: command.clientId, type: "session.permission.set", sessionId: command.sessionId, mode: target })
        }
        const report = agents.report({ directory, ...(sessionId ? { sessionId, permission: livePermission(sessionId) } : {}) })
        return reply(connection, command.id, { ok: true, result: reportedAgents(connection, report) })
      }
      case "skills.list":
      case "skills.set":
      case "skills.load": {
        const directory = canonicalDir(command.directory)
        const skill = command.type !== "skills.list" ? skills.list(directory).find((entry) => entry.name === command.name) : undefined
        if (command.type !== "skills.list" && !skill) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: unknown skill" })
        if (command.type === "skills.load") {
          const loaded = skills.load(directory, command.name, { user: true })
          return reply(connection, command.id, loaded ? { ok: true, result: { ...loaded, body: redactSecrets(loaded.body).text } } : { ok: false, code: "target_mismatch", message: "[DAEMON]: skill disabled for this project" })
        }
        if (command.type === "skills.set") {
          const disabledSkills = { ...store.settings.get().disabledSkills }
          const names = disabledSkills[directory] ?? []
          disabledSkills[directory] = command.enabled ? names.filter((name) => name !== command.name) : [...new Set([...names, command.name])]
          if (!disabledSkills[directory].length) delete disabledSkills[directory]
          store.settings.set({ disabledSkills })
        }
        const inspected = skills.inspect(directory)
        return reply(connection, command.id, { ok: true, result: { skills: inspected.skills.map((entry) => ({ ...entry, enabled: skills.enabled(directory, entry.name) })), findings: inspected.diagnostics } })
      }
      default: return UNHANDLED
    }
  }

  async function commands12(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "models.list":
      case "session.model.set": {
        const sessionId = command.sessionId
        if (sessionId && !store.hasSession(sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        const baseCatalog = options.models ?? { selectable: false, list: () => [], defaults: { model: options.info?.model ?? "engine default" } }
        // The list is whole or says so: a first request that arrives while the daemon still asks whether Claude Code is installed waits for the answer.
        try { await baseCatalog.refresh?.(command.type === "models.list" && command.refresh === true && !connection.remoteAddress && !connection.peer) } catch (error) {
          if (!(error instanceof CatalogRefreshError)) throw error
          return reply(connection, command.id, { ok: false, code: "internal", message: `[MODELS]: ${error.message.slice(0, 500)}` })
        }
        const extra = baseCatalog.selectable && !connection.peer?.readOnly ? await extensions.providerModels(sessionId ? store.sessionDirectory(sessionId)! : process.cwd()) : []
        const catalog = extra.length ? { ...baseCatalog, list: () => [...baseCatalog.list().filter((model) => !extra.some((item) => item.id === model.id)), ...extra] } : baseCatalog
        if (command.type === "session.model.set") {
          if ((connection.remoteAddress || connection.peer) && command.choice && ["opencode", "cursor"].includes(modelEngine(command.choice, catalog) ?? "") || (connection.remoteAddress || connection.peer) && command.choice && modelEngine(command.choice, catalog) === "pi" && !remoteEngineAllowed(store.settings.get().remoteEngines, "pi")) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: this engine runs local tools and is local only" })
          let problem = command.choice ? invalidChoice(command.choice, catalog) : undefined
          if (problem?.startsWith("unknown model") && baseCatalog.discover) { await baseCatalog.discover(); problem = invalidChoice(command.choice!, catalog) }
          if (problem) return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem}` })
          // A new model keeps the session's own `/fast` unless the choice says otherwise.
          const fast = store.sessionModel(command.sessionId)?.fast
          // Saved by its catalog id, also when it was named by the reference `mendcode models` prints (`claude/claude-opus`).
          const chosen = command.choice ? { ...command.choice, model: catalogModel(catalog, command.choice.model)?.id ?? command.choice.model } : undefined
          store.setSessionModel(command.sessionId, chosen && chosen.fast === undefined && fast !== undefined ? { ...chosen, fast } : chosen)
          // A pick of its own outranks the bot's model; going back to the default lets the bot's model run again.
          store.meta.set(pickedModelKey(command.sessionId), chosen ? "1" : "")
          // The user's own pick: back to the default, the session follows it wherever it runs.
          if (store.meta.get(followedKey(command.sessionId))) store.meta.set(followedKey(command.sessionId), "")
          usageLimit.revalidate(command.sessionId)
          reasoning.port.manual(command.sessionId)
        } else if (sessionId && !syncHubOf?.(sessionId)) keepSessionEngine(sessionId)
        const roles = rolesFor(store.settings.get(), sessionId ? store.sessionInfo(sessionId)?.directory : undefined)
        // A hub chat whose hub could not answer (it was never asked while reachable) shows the model it last answered with, never this machine's default.
        const hubUsed = sessionId && command.type === "models.list" && syncHubOf?.(sessionId) && !store.sessionModel(sessionId) ? lastUsedModel(sessionId, catalog) : undefined
        const session = sessionId ? store.sessionModel(sessionId) ?? hubUsed : undefined
        // A switch to another engine tells what will be handed over with the next message (the transcript's turns, within the cap); a remote client is not told.
        const switchedTo = command.type === "session.model.set" && !connection.remoteAddress && !connection.peer ? engineKeyOf(resolveModel({ role: "main", session, roles, catalog }), catalog) : undefined
        const idle = command.type === "session.model.set" && !store.turns.list(command.sessionId).some((turn) => turn.status === "running")
        const rebuilt = switchedTo === "native" && idle ? importForeign(command.sessionId!, resolveModel({ role: "main", session, roles, catalog })) : undefined
        const handoff = rebuilt ? { from: rebuilt.from, to: resolveModel({ role: "main", session, roles, catalog }).model, turns: rebuilt.turns, omitted: rebuilt.omitted, tokens: rebuilt.tokens, rebuilt: true as const } : switchedTo ? portable.preview({ sessionId: command.sessionId!, key: switchedTo }) : undefined
        // A session on an agent that names a model runs on that one (the engine gives the agent's model priority), so that is the model the report shows as in force.
        const agentChoice = sessionId && catalog.selectable ? agentModelOf(sessionId, catalog) : undefined
        const bound = agentChoice && usableEffort(agentChoice, catalog)
        const listed = modelsReport({ engine: options.info?.engine ?? "unknown", catalog, roles, session, sessionKnown: sessionId !== undefined, resolve: modelResolutions.apply })
        // Where the native engine packs a session on each model under the settings in force; a model another engine runs has none.
        const compactProviders = catalog.selectable ? options.providers?.list(true) ?? [] : []
        const compactSettings = store.settings.get()
        // A model's `modelContext` (a window or compaction point made permanent for it) is listed beside the catalog's window.
        const withSetting = (model: ModelInfo) => { const contextSetting = modelContextOf(compactSettings, model); return contextSetting ? { ...model, contextSetting } : model }
        const models = catalog.selectable ? listed.models.map((model) => { const compactAtTokens = model.engine === "claude" ? claudeCompactPolicy({ model: model.id, settings: compactSettings, on: featureOn(compactSettings, "claude_compact", { safeMode: options.safeMode === true }) })?.point : modelCompactAt({ model, providers: compactProviders, settings: compactSettings }); return withSetting(compactAtTokens ? { ...model, compactAtTokens } : model) }) : listed.models.map(withSetting)
        return reply(connection, command.id, { ok: true, result: { ...listed, ...(bound ? { effective: bound } : hubUsed ? { effective: hubUsed } : {}), models, ...(sessionId ? { reasoning: reasoning.report(store.sessionInfo(sessionId)!.directory, sessionId) } : {}), ...(handoff ? { handoff } : {}) } })
      }
      case "reasoning.status": {
        const directory = canonicalDir(command.directory)
        const sessionDirectory = command.sessionId ? store.sessionDirectory(command.sessionId) : undefined
        if (command.sessionId && (!sessionDirectory || canonicalDir(sessionDirectory) !== directory)) return reply(connection, command.id, { ok: false, code: "target_mismatch", message: "[DAEMON]: reasoning session belongs to another project" })
        return reply(connection, command.id, { ok: true, result: reasoning.report(directory, command.sessionId) })
      }
      case "reasoning.configure": {
        try { return reply(connection, command.id, { ok: true, result: reasoning.configure(canonicalDir(command.directory), command.config, command.expectedRevision) }) }
        catch { return reply(connection, command.id, { ok: false, code: "invalid_command", message: "[DAEMON]: reasoning policy invalid, unsafe or changed; reload before saving" }) }
      }
      case "session.recall.search":
      case "session.recall.read":
      case "session.notes": {
        if (command.type === "session.recall.search" && command.input.scope === "project" && (connection.remoteAddress || connection.peer)) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: searching other sessions is local only" })
        try {
          const port = recall.port(command.sessionId)
          const result = command.type === "session.recall.search" ? (command.input.scope === "project" ? port.find!(command.input) : port.search(command.input))
            : command.type === "session.recall.read" ? port.read(command.input) : port.notes(command.input)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: error instanceof SessionRecallError ? error.code : "invalid_command", message: error instanceof Error ? error.message : String(error) })
        }
      }
      case "computer.capture":
      case "computer.key":
      case "computer.session":
      case "computer.observe":
      case "computer.code": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Native computer operations are local only" })
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "Unknown session" })
        const port = computer.port(command.sessionId)
        const signal = AbortSignal.timeout(60_000)
        // Direct local commands are owner actions. Model tools use the engine's exact-target approval instead.
        const result = command.type === "computer.capture" ? await port.capture(command.input, signal)
          : command.type === "computer.key" ? await port.key(command.input, signal)
          : command.type === "computer.session" ? await port.session!(command.input, signal, { sourceId: command.id, text: "Local owner ComputerSession command", approve: async () => true })
          : command.type === "computer.observe" ? await port.observe!(command.input, signal)
          : await port.code!(command.input, signal)
        if (result.isError && command.type !== "computer.code") return reply(connection, command.id, { ok: false, code: "invalid_command", message: result.output })
        if (result.isError && command.type === "computer.code" && !result.output.startsWith("{")) return reply(connection, command.id, { ok: false, code: "invalid_command", message: result.output })
        const data = JSON.parse(result.output)
        const image = result.images?.[0]
        if (image) {
          const ref = store.putBlob(image.bytes, image.mime)
          store.refBlob(ref, command.sessionId)
          data.image = ref
        }
        return reply(connection, command.id, { ok: true, result: data })
      }
      case "sandbox.status":
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SANDBOX]: sandbox status is local only" })
        return reply(connection, command.id, { ok: true, result: sandboxStatus({ settings: store.settings.get() }) })
      case "channels.status":
      case "channels.change": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[CHANNELS]: chat bridge control is local only" })
        try {
          if (command.type === "channels.status") return reply(connection, command.id, { ok: true, result: channels.status() })
          const changed = await channels.change(command.change)
          return reply(connection, command.id, { ok: true, result: { ...changed.report, ...(changed.pairing ? { pairing: changed.pairing } : {}) } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "[CHANNELS]: failed" })
        }
      }
      case "daemon.info": {
        const info = options.info
        const [login, harnesses] = await Promise.all([
          info?.login ? info.login().catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : String(error) })) : undefined,
          // Run on this machine: a remote terminal is told nothing about the host's other tools.
          info?.harnesses && !connection.remoteAddress ? info.harnesses().catch(() => undefined) : undefined,
        ])
        const ownLogins = store.settings.get().ownLogins === true
        return reply(connection, command.id, {
          ok: true,
          result: {
            engine: info?.engine ?? "unknown",
            ...(info?.model ? { model: info.model } : {}),
            ...(info?.effort ? { effort: info.effort } : {}),
            dataDir: options.dir,
            ...(!extensionsEnabled ? { extensionsEnabled: false } : {}),
            ...(options.safeMode ? { safeMode: true } : {}),
            pid: process.pid,
            ...(options.buildId ? { buildId: options.buildId } : {}),
            ...(login ? { login: { ok: login.ok, ...(login.message ? { message: login.message.slice(0, 300) } : {}) } } : {}),
            ...(harnesses?.length ? { harnesses } : {}),
            ...(ownLogins ? { ownLogins: true } : {}),
            // Only when the user listed a provider: the `usage` card's live lines show it. Absent means off and nothing was ever sent.
            ...(quotaRefresh.status().length ? { quotaRefresh: quotaRefresh.status() } : {}),
          },
        })
      }
      case "audio.play": {
        if (connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Activity sound is local only" })
        return reply(connection, command.id, { ok: true, result: await audio.control(connection, command.action, command.scale) })
      }
      case "voice.control": {
        if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[VOICE]: dictation is local only" })
        const result = command.action === "start" ? await voice.start(connection, command.held === true) : command.action === "stop" ? await voice.stop(connection) : command.action === "cancel" ? voice.cancel(connection) : voice.status()
        return reply(connection, command.id, result.ok ? { ok: true, result: result.value } : { ok: false, code: result.code, message: result.message })
      }
      case "pet.manage": {
        if (connection.remoteAddress || connection.peer || options.safeMode) return reply(connection, command.id, { ok: false, code: "forbidden", message: "Pet management is local only and unavailable in safe mode" })
        try {
          if (!petGenerator) {
            const { createPetGenerator } = await import("./pet-generator")
            const { createPetImageApi, validatePetImageModel } = await import("./image-generation")
            petGenerator = createPetGenerator({ dir: options.dir, settings: () => store.settings.get(), budgets, now: () => clock.now(), validateModel: () => validatePetImageModel(store.settings.get(), options.providers?.imageTransport?.bind(options.providers)), image: () => options.petImages ?? createPetImageApi({ settings: store.settings.get(), ...(options.providers?.imageTransport ? { credentials: (provider) => options.providers!.imageTransport!(provider) } : {}) }) })
          }
          return reply(connection, command.id, { ok: true, result: await petGenerator.manage(command.clientId, command.input) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: error instanceof Error ? error.message : "Pet operation failed" })
        }
      }
      case "daemon.shutdown": {
        // A forced restart's wait: the sessions are held, what still runs is waited for, then the daemon stops (restart-drain.ts).
        // A socket client that leaves before that lets it go; the client that asked starts the next daemon.
        if (command.drainMs !== undefined) {
          if (stopped) return reply(connection, command.id, { ok: true, result: { waiting: [] } })
          const drain = await loadRestartDrain()
          const waiting = await drain.begin(command.drainMs, { except: connection.agent?.sessionId, gone: connection.ended?.signal })
          const asking = drain.status()?.asking
          return reply(connection, command.id, { ok: true, result: { waiting, ...(asking ? { asking } : {}) } })
        }
        const busy =() => [...actors.values()].some(actorWorking) || liveJobs() > 0 || engineJobs() > 0 || loops.list().some((loop) => loop.state === "verifying")
        if (busy() && !command.force && command.whenIdle) {
          restartWhenIdle ??= setInterval(() => {
            if (stopped || busy()) return
            clearInterval(restartWhenIdle)
            logLine("info", "[DAEMON]: the running work ended; stopping for the restart that waited for it")
            void stop().then(() => options.onShutdown?.())
          }, 1000)
          restartWhenIdle.unref?.()
          return reply(connection, command.id, { ok: true, result: { pending: true } })
        }
        if (busy() && !command.force) return reply(connection, command.id, { ok: false, code: "busy", message: "[DAEMON]: work is active; retry with force" })
        logLine("info", `[DAEMON]: stopping: a client asked${command.force ? " (forced)" : ""}${busy() ? "; running turns end as interrupted" : ""}`)
        reply(connection, command.id, { ok: true })
        setTimeout(() => void stop().then(() => options.onShutdown?.()), 10)
        return
      }
      case "daemon.status": {
        // The standing work is named from the reviewer's own records: one still waiting to load after start is loaded now.
        if (prReviewDue && !prReview && prReviewOn()) await prReviewService()
        const entries = loops.list()
        const at = dreamTime(store.settings.get())
        return reply(connection, command.id, { ok: true, result: {
          running: true, pid: process.pid, dataDir: options.dir, engine: options.info?.engine ?? "unknown",
          ...(options.buildId ? { buildId: options.buildId } : {}),
          clients: [...connections].filter((peer) => peer.clientId).length,
          ...(options.priority ? { priority: options.priority } : {}),
          activeTurns: [...actors.values()].filter(actorWorking).length,
          work: workingSessions(),
          backgroundJobs: liveJobs() + engineJobs(),
          loops: { total: entries.length, active: entries.filter((loop) => loop.state === "active").length, running: entries.filter((loop) => ["running", "needs_input", "verifying"].includes(loop.state)).length },
          dream: { configured: Boolean(options.dream), enabled: Boolean(at), at: at ?? null, handled: store.meta.get(DREAM_WINDOW_KEY) ?? null },
          /** What a process hosting this daemon must not drop when its terminal closes (apps/cli/src/solo.ts). `standing` features restart from durable state in a separate daemon; `running` work would lose its in-flight step. */
          keepAlive: keepAliveReport(),
          ...(options.listen && !connection.remoteAddress ? { listener: { listen: options.listen, ...(options.tlsCert ? { tlsCert: path.resolve(options.tlsCert) } : {}), ...(options.tlsKey ? { tlsKey: path.resolve(options.tlsKey) } : {}) } } : {}),
          ...(restartWhenIdle ? { restartPending: true } : {}),
          ...(restartDrain?.status() ? { drain: restartDrain.status()! } : {}),
        } })
      }
      case "daemon.logs": {
        try { return reply(connection, command.id, { ok: true, result: await daemonLogs(options.dir, command.lines) }) }
        catch { return reply(connection, command.id, { ok: false, code: "internal", message: "Cannot read daemon logs" }) }
      }
      case "daemon.tick": {
        if (command.scheduler === "dream") {
          if (!command.execute) return reply(connection, command.id, { ok: true, result: { scheduler: "dream", execute: false, enabled: Boolean(dreamTime(store.settings.get())), handled: store.meta.get(DREAM_WINDOW_KEY) ?? null } })
          return reply(connection, command.id, { ok: true, result: armDreamSchedule(false, true) })
        }
        const due = loops.list().filter((loop) => loop.state === "active" && loop.nextWakeAt !== undefined && loop.nextWakeAt <= clock.now()).slice(0, command.limit ?? 10)
        const started = command.execute ? due.filter((loop) => loops.runNow(loop.loopId)).map((loop) => loop.loopId) : []
        return reply(connection, command.id, { ok: true, result: { scheduler: "loops", execute: command.execute ?? false, due: due.map((loop) => loop.loopId), started } })
      }
      case "system.query": {
        if (command.operation === "config-layers" && connection.remoteAddress) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: the config layer view reads local files and is local only" })
        if (command.operation === "precedence") {
          if (connection.remoteAddress || connection.peer) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[DAEMON]: the precedence report reads local files and is local only" })
          const directory = canonicalDir(command.directory)
          const facts = await fileClaims({ layers: resourceLayersFor(directory), directory, userDir: options.dir, projectTrusted: (store.settings.get().trustedToolDirs ?? []).includes(directory) })
          return reply(connection, command.id, { ok: true, result: { operation: "precedence", ok: true, checks: [], failures: [], facts } })
        }
        let login: { ok: boolean; message?: string } | undefined
        if (command.operation === "ai-env" || command.operation === "ai-status" || command.operation === "doctor") {
          const checked = options.info?.login ? await options.info.login().catch(() => ({ ok: false, message: "login check failed" })) : undefined
          login = checked ? { ok: checked.ok, ...(checked.message ? { message: redactSecrets(checked.message).text.slice(0, 300) } : {}) } : undefined
        }
        const reportInput: Parameters<typeof systemReport>[1] = { entry: command.entry, page: command.page, index: command.index, dir: options.dir, directory: canonicalDir(command.directory), socketPath: options.socketPath, transport: localSecret ? "tcp" : "unix", buildId: options.buildId, engine: options.info?.engine ?? "unknown", settings: { ...store.settings.get(), ...(options.logLevel ? { logLevel: options.logLevel } : {}) }, catalog, providers: options.providers, login, ...(command.operation === "config-layers" ? { invalidSettings: store.settings.invalid() } : {}) }
        const report = systemReport(command.operation, reportInput)
        if (command.operation === "ai-env" || command.operation === "ai-status") report.facts.login = login ?? null
        if (command.operation === "doctor") {
          // A failure only when the main model cannot run (ai-status's readiness: its provider or the subscription it needs); a
          // subscription that model does not use is information.
          const ai = systemReport("ai-status", reportInput).facts as { ready?: boolean | null; blockers?: string[]; roles?: { main?: { model?: string | null } } }
          const model = ai.roles?.main?.model ?? "the main model"
          if (ai.ready === false || (ai.blockers ?? []).length > 0) report.checks.push({ name: "login", ok: false, detail: redactSecrets(`${model} cannot run: ${(ai.blockers ?? []).join("; ") || "not signed in"}`).text.slice(0, 300) })
          else if (login) report.checks.push(login.ok ? { name: "login", ok: true, detail: "signed in" } : { name: "login", ok: true, level: "info", detail: redactSecrets(`${login.message ?? "not signed in"} (${model} does not need it)`).text.slice(0, 300) })
          report.checks.push(...await resourceChecks(canonicalDir(command.directory)))
          report.failures = report.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`)
          report.ok = report.failures.length === 0
        }
        return reply(connection, command.id, { ok: true, result: report })
      }
      case "worktree.query":
      case "worktree.change": {
        try {
          const directory = canonicalDir(command.directory)
          const result = command.type === "worktree.query" ? await worktrees.query(directory, command.query) : await worktrees.change(directory, command.change)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000)}` })
        }
      }
      case "tsm.query":
      case "tsm.change": {
        try {
          const directory = canonicalDir(command.directory)
          const result = command.type === "tsm.query" ? await tsm.query(directory, command.query) : await tsm.change(directory, command.change)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000)}` })
        }
      }
      case "context.recent": {
        if (!store.hasSession(command.sessionId)) return reply(connection, command.id, { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" })
        // The engine answers where it will pack (current settings, model and window override); one that runs the whole session itself has no report.
        const report = engine.contextReport ? await engine.contextReport(command.sessionId).catch(() => undefined) : undefined
        const lastUsage = store.recentUsage(command.sessionId, 1)[0]
        const limits = contextLimits({
          report,
          override: readContextWindow(store.meta, command.sessionId),
          catalog: options.models?.list() ?? [],
          providers: options.providers?.list(true) ?? [],
          settings: store.settings.get(),
          lastUsage,
          packedSince: lastUsage ? store.readAfter(command.sessionId, lastUsage.seq, 500).some((event) => event.type === "compaction.updated" && event.state === "packed") : false,
          fallbackModel: store.sessionModel(command.sessionId)?.model,
          recentUsage: store.recentUsage(command.sessionId, 101),
          notice: store.settings.get(),
        })
        return reply(connection, command.id, { ok: true, result: { ...recentContext(store, command.sessionId, command.limit), limits: { ...limits, idleCompaction: idleCompaction.status(command.sessionId) } } })
      }
      default: return UNHANDLED
    }
  }

  async function commands13(connection: AdmittedConnection, command: Command): Promise<void | typeof UNHANDLED> {
    switch (command.type) {
      case "debug.query":
      case "db.query": {
        try {
          const result = command.type === "debug.query" ? await debug(canonicalDir(command.directory), command.input) : await (await import("./debug-db")).queryDatabase(options.dir, command.operation, command.sql)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000)}` })
        }
      }
      case "files.query": {
        try {
          return reply(connection, command.id, { ok: true, result: await queryFiles({ ...command, ignore: store.settings.get().watcher?.ignore, directory: canonicalDir(command.directory) }) })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000)}` })
        }
      }
      case "project.control": {
        try { return reply(connection, command.id, { ok: true, result: await projectControl.run(command.directory, command.input) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000) }) }
      }
      case "sync.peer": {
        // Another daemon syncing with this one: only over the remote listener, with a sync or full token, never read-only.
        if (!connection.peer || connection.peer.readOnly || connection.agent) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: session sync needs a remote sync or full token" })
        // Writing a file into this machine's folders is more than syncing sessions: it takes a run or full token.
        if (command.input.op === "file-put" && connection.peer.scope === "sync") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: copying a file to this machine needs a token made with `remote token create --sync --run`" })
        // A notice starts a turn on a chat here, like a prompt: a run or full token.
        if (command.input.op === "notice" && connection.peer.scope === "sync") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: a message to a chat on this machine needs a token made with `remote token create --sync --run`" })
        // A forwarded port is a stream into this machine's loopback: only the run token a device holds for chats it may drive, never a plain sync or full one.
        if (command.input.op.startsWith("port-") && connection.peer.scope !== "sync-run") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: forwarding a port needs a token made with `remote token create --sync --run`" })
        // Cloning and checking out a project here runs git with this machine's access: the same run or full token.
        if (command.input.op === "code" && connection.peer.scope === "sync") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: getting a project's code ready on this machine needs a token made with `remote token create --sync --run`" })
        try {
          const result = await (await syncService()).peer(connection.peer.name, command.input, clientGone(connection), (body) => send(connection, { v: PROTOCOL_VERSION, kind: "global", body: body as unknown as GlobalEvent }), connection.peer.scope === "sync-run")
          if (command.input.op === "hello") Object.assign(result, {
            ...(command.input.botHome && !connection.peer.scope ? { deviceId: (await import("./pr-review/device")).deviceId(options.dir).id } : {}),
            version: options.runtimeInfo?.version ?? DEV_VERSION, protocolVersion: PROTOCOL_VERSION,
            features: connection.peer.scope === "sync" ? [] : ["chat", "prompt", "notice", "code"],
          })
          return reply(connection, command.id, { ok: true, result })
        }
        catch (error) { return reply(connection, command.id, syncFailure(error)) }
      }
      case "sync.control": {
        if (connection.remoteAddress || connection.peer || connection.agent) return reply(connection, command.id, { ok: false, code: "forbidden", message: "[SYNC]: sync is managed on this machine only" })
        try { return reply(connection, command.id, { ok: true, result: await (await syncService()).control(command.input, clientGone(connection)) }) }
        catch (error) { return reply(connection, command.id, syncFailure(error)) }
      }
      case "config.parity": {
        // The hub side takes a bundle from a full token (never a sync, run, bot or read-only one: those are refused before this point) or a local client; `run` is this machine's own.
        const input = command.input
        const local = !connection.remoteAddress && !connection.peer
        if (connection.agent && input.op !== "manifest") return reply(connection, command.id, { ok: false, code: "forbidden", message: "[PARITY]: a session cannot change configuration: run it yourself in a terminal" })
        if (input.op === "run" ? !local : !local && (!connection.peer || connection.peer.readOnly || connection.peer.scope !== undefined)) return reply(connection, command.id, { ok: false, code: "forbidden", message: input.op === "run" ? "[PARITY]: parity is run on the machine whose configuration is the reference" : "[PARITY]: configuration parity needs a full token" })
        try {
          const service = await parityService()
          const result = input.op === "manifest" ? { manifest: await service.manifest(input.tools === true) }
            : input.op === "stage" ? service.stage(input)
              : input.op === "apply" ? await service.apply(input)
                : { ...await service.run({ ...(input.remote ? { remote: input.remote } : {}), apply: input.apply === true, allowFlagged: input.allowFlagged ?? [], allowCode: input.allowCode === true }) }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000) }) }
      }
      case "project.rest": {
        try { return reply(connection, command.id, { ok: true, result: await (await projectRestService()).run(command.directory, command.input, connection.signal ?? new AbortController().signal) }) }
        catch (error) { return reply(connection, command.id, { ok: false, code: error instanceof ProjectRestError ? error.code : "invalid_command", message: error instanceof ProjectRestError ? error.message : "Project operation failed" }) }
      }
      case "workspace.query": {
        const workspaces = workspaceCatalog()
        return reply(connection, command.id, { ok: true, result: command.operation === "adapters" ? { adapters: workspaces.adapters() } : command.operation === "status" ? { statuses: workspaces.status() } : { workspaces: workspaces.list() } })
      }
      case "workspace.create":
      case "workspace.remove": {
        try {
          const workspaces = workspaceCatalog()
          const workspace = command.type === "workspace.create" ? workspaces.create(command.name, command.directory) : workspaces.remove(command.workspaceId)
          return reply(connection, command.id, { ok: true, result: { workspace } })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `workspace ${command.type === "workspace.create" ? "registration" : "removal"} failed${error instanceof WorkspaceError ? `: ${error.message}` : ""}` })
        }
      }
      case "session.rest.read":
        return reply(connection, command.id, (await restSessionService()).read(command.directory, command.input))
      case "session.rest.update": {
        const result = (await restSessionService()).update(command)
        if (result.ok) publishActivity(command.sessionId, actors.get(command.sessionId)?.snapshot().foreground ?? "idle", true)
        return reply(connection, command.id, result)
      }
      case "session.rest.control":
        return reply(connection, command.id, await (await restSessionService()).control(command, connection.signal))
      case "session.rest.mutate":
        return reply(connection, command.id, (await restMutationService()).mutate(command))
      case "server.health":
        return reply(connection, command.id, { ok: true, result: { healthy: true, version: options.runtimeInfo?.version ?? DEV_VERSION, channel: options.runtimeInfo?.channel ?? "dev", protocolVersion: PROTOCOL_VERSION, buildId: options.buildId ?? "unknown", mdns: { requested: serverConfig.mdns, published: false, domain: serverConfig.mdnsDomain, reason: "loopback listener" } } })
      case "server.memory":
        return reply(connection, command.id, { ok: true, result: processMemory(options.memoryUsage?.()) })
      case "server.config.get":
        return reply(connection, command.id, { ok: true, result: { config: serverControl.get(command.directory ? canonicalDir(command.directory) : undefined) } })
      case "server.config.update":
        try {
          const remote = Boolean(connection.remoteAddress || connection.peer)
          const directory = command.directory ? canonicalDir(command.directory) : undefined
          let config
          try { config = await serverControl.update(command.patch, directory, remote) }
          finally { if (remote && command.patch.mcp) for (const server of Object.keys(command.patch.mcp)) await options.mcp?.suspend?.({ ...(directory ? { directory } : {}), server }) }
          return reply(connection, command.id, { ok: true, result: { config } })
        }
        catch { return reply(connection, command.id, { ok: false, code: "invalid_command", message: "Invalid or unsupported configuration" }) }
      case "app.log":
        serverControl.log(command.input)
        return reply(connection, command.id, { ok: true })
      case "server.dispose":
        return reply(connection, command.id, await disposeInstances(command.directory ? canonicalDir(command.directory) : undefined) ? { ok: true, result: { disposed: true } } : { ok: false, code: "busy", message: "Stop active loops/workflows or wait for Dream/turns before disposal" })
      case "server.upgrade":
        return reply(connection, command.id, { ok: true, result: { upgrade: await serverControl.upgrade(command.input, connection.signal ?? new AbortController().signal) } })
      case "budget.status":
      case "budget.doctor": {
        const model = resolveModel({ role: "main", roles: rolesFor(store.settings.get(), command.directory), catalog }).model
        return reply(connection, command.id, { ok: true, result: command.type === "budget.doctor" ? budgets.doctor(model) : { ...budgets.report(model) } })
      }
      case "budget.set": {
        const settings = store.settings.set({ budgets: command.policy })
        globalSink.append({ type: "settings.changed", settings })
        return reply(connection, command.id, { ok: true, result: { settings } })
      }
      case "setup.status":
      case "setup.plan":
      case "setup.doctor": {
        const result = command.type === "setup.plan" ? await setup.plan(command.directory) : command.type === "setup.doctor" ? await setup.doctor(command.directory) : await setup.readiness(command.directory)
        return reply(connection, command.id, { ok: true, result: { ...result } })
      }
      case "setup.preset": {
        const patch = setup.presetPatch(command.preset)
        const full = command.preset === "full"
        const profile = command.preset === "minimal" || full ? tuiControl.run({ operation: "apply", profile: { density: full ? "spacious" : "compact", presentation: full ? "full" : "minimal", messageRenderer: full ? "full" : "markdown", sidebar: full ? "auto" : "hidden", promptChrome: full ? "box" : "minimal" } }).profile : undefined
        const settings = store.settings.set(patch)
        const prompt = command.preset === "minimal" || full ? promptModes.set(command.directory, { mode: full ? "full" : "minimal" }) : promptModes.status(command.directory)
        globalSink.append({ type: "settings.changed", settings })
        extraction.wake()
        return reply(connection, command.id, { ok: true, result: { settings, prompt, ...(profile ? { profile } : {}) } })
      }
      case "setup.ask": {
        const status = await setup.readiness(command.directory)
        if (!status.helper.ready) return reply(connection, command.id, { ok: false, code: "invalid_command", message: status.helper.reason ?? "Setup helper unavailable" })
        const model = resolveModel({ role: "small", roles: rolesFor(store.settings.get(), command.directory), catalog })
        const controller = new AbortController()
        setupCalls.add(controller)
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.setupTimeoutMs ?? 30_000)])
        let attempted = false
        try {
          await budgets.guard({ model: model.model, signal })
          const request = { model, signal, system: "You are the MendCode setup helper. Explain the observed setup state and suggest exact commands. You have no tools. Do not claim to change settings, run commands or connect providers. Never request or print credentials.", prompt: redactSecrets(JSON.stringify({ setup: status, history: command.history, question: command.text })).text }
          attempted = true
          const completion = options.setupComplete ? options.setupComplete(request) : options.complete!(request).then((text) => ({ text }))
          const answer = await new Promise<{ text: string; usage?: BudgetUsage | undefined }>((resolve, reject) => {
            const abort = () => reject(new Error("Setup helper interrupted or timed out"))
            signal.addEventListener("abort", abort, { once: true })
            if (signal.aborted) abort()
            completion.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
          })
          budgets.record(answer.usage)
          auxiliaryUsage.record({ role: "setup", directory: canonicalDir(command.directory) }, answer.usage, model.model)
          attempted = false
          return reply(connection, command.id, { ok: true, result: { text: redactSecrets(answer.text).text.slice(0, 8000), model: model.model, callsProviders: true, writesConfig: false } })
        } catch (error) {
          if (attempted) {
            budgets.record()
            auxiliaryUsage.record({ role: "setup", directory: canonicalDir(command.directory) }, undefined, model.model)
          }
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets((error as Error).message).text.slice(0, 500) })
        } finally { setupCalls.delete(controller) }
      }

      case "release.inspect":
      case "release.set":
      case "release.check": {
        try {
          const report = command.type === "release.set" ? await releases.set(command.channel) : command.type === "release.check" ? await releases.check() : await releases.inspect()
          return reply(connection, command.id, { ok: true, result: report })
        } catch (error) {
          return reply(connection, command.id, { ok: false, code: "invalid_command", message: `[DAEMON]: ${redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 500)}` })
        }
      }
      case "github.install":
      case "github.run":
      case "github.finish":
      case "pr.checkout": {
        if (connection.remoteAddress !== undefined) return reply(connection, command.id, { ok: false, code: "forbidden", message: "GitHub commands require the local Unix socket" })
        try {
          const { createGithub, githubToolSummary } = await import("./github")
          github ??= createGithub(options.githubProcess ? { process: options.githubProcess } : {})
          if (command.type === "github.install") {
            // A hosted runner runs exactly the model the workflow names: an id the catalog does not know fails there, so it fails here with the near ones.
            const catalog = options.models
            if (command.input.hosted && catalog?.selectable && !catalogModel(catalog, command.input.model) && !catalogModel(catalog, command.input.model.replace("/", ":"))) {
              const near = nearModels(catalog, command.input.model)
              throw new Error(`unknown model ${command.input.model}${near.length ? `; did you mean ${near.join(", ")}` : ""}`)
            }
            return reply(connection, command.id, { ok: true, result: await github.install(command.directory, command.input) })
          }
          if (command.type === "pr.checkout") return reply(connection, command.id, { ok: true, result: await github.checkout(command.directory, command.number, command.token) })
          if (command.type === "github.run" && command.input.review) {
            const problem = command.choice ? invalidChoice(command.choice, options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }) : undefined
            if (problem) throw new Error(problem)
            const { hostedReview } = await import("./pr-review/hosted")
            const execute = options.prReview?.hosted ?? options.githubProcess ?? githubProcess
            const token = command.input.token
            const gh: import("./pr-review/publish").GhCall = async ({ argv, stdin }) => {
              try { return await execute({ argv: ["gh", ...argv], cwd: command.directory, token, ...(stdin === undefined ? {} : { stdin }) }) } catch (error) { return { code: 1, out: "", err: error instanceof Error ? error.message : String(error) } }
            }
            const report = await hostedReview({
              directory: command.directory, event: command.input.event, gh, publish: command.input.publish ?? false, mentions: command.input.mentions,
              sessionFactory: options.prReview?.sessions?.(connection.clientId, command.directory) ?? reviewSessions.factory({ directory: command.directory, model: command.choice }),
              ...(!options.prReview?.noGraph && featureOn(store.settings.get(), "codegraph", { safeMode: options.safeMode }) ? { graph: async () => (await import("@mendcode/codegraph")).createIndexer({ cacheDir: path.join(options.dir, "pr-review", "graph"), now: Date.now }).graph({ cwd: command.directory, signal: AbortSignal.timeout(120_000) }) } : {}),
            })
            return reply(connection, command.id, { ok: true, result: { ...report, text: redactSecrets(report.text).text } })
          }
          if (command.type === "github.run") {
            const problem = command.choice ? invalidChoice(command.choice, options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }) : undefined
            if (problem) throw new Error(problem)
            const agent = agents.defaultName(command.directory)
            const prepared = await github.prepare(command.directory, command.input, connection.clientId)
            try {
              const sessionId = ids("session")
              store.createSession({ id: sessionId, directory: prepared.directory, title: `GitHub ${prepared.eventName}${prepared.number ? ` #${prepared.number}` : ""}` })
              if (command.choice) store.setSessionModel(sessionId, command.choice)
              if (agent !== "plan" && agent !== "build") store.setSessionAgent(sessionId, agent)
              github.bind(prepared.runId, connection.clientId, sessionId)
              announceSession(sessionId, prepared.directory)
              await actorFor(sessionId)?.handle({ id: ids("command"), clientId: command.clientId, type: "session.permission.set", sessionId, mode: agent === "plan" ? "plan" : "ask" })
              const prompt = captured(sessionId, prepared.prompt)
              if ("ok" in prompt) throw new Error(prompt.message)
              return reply(connection, command.id, { ok: true, result: { ...prepared, sessionId, prompt: prompt.text } })
            } catch (error) { await github.finish(prepared.runId, connection.clientId, "failed", "").catch(() => undefined); throw error }
          }
          const sessionId = github.session(command.runId, connection.clientId) as SessionId | undefined
          if (sessionId && actors.get(sessionId)?.snapshot().turnId) throw new Error("GitHub turn is still active; cancel it before finishing the run")
          const events = sessionId ? store.readAfter(sessionId, 0, 100_000) : []
          const start = events.findLastIndex((event) => event.type === "turn.started")
          const current = events.slice(Math.max(0, start))
          const terminal = current.findLast((event) => event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.cancelled" || event.type === "turn.interrupted")
          if (command.status === "completed" && terminal?.type !== "turn.completed") throw new Error("GitHub publication requires a completed agent turn")
          const answer = current.findLast((event) => event.type === "item.completed" && event.status === "ok" && current.some((begin) => begin.type === "item.started" && begin.itemId === event.itemId && begin.kind === "agent_message"))
          const response = answer?.type === "item.completed" ? answer.text ?? "" : ""
          const result = await github.finish(command.runId, connection.clientId, command.status, redactSecrets(response || githubToolSummary(current)).text)
          return reply(connection, command.id, { ok: true, result })
        } catch (error) { return reply(connection, command.id, { ok: false, code: "invalid_command", message: redactSecrets(error instanceof Error ? error.message : String(error)).text.slice(0, 1000) }) }
      }
      case "pty.shells":
      case "pty.list":
      case "pty.create":
      case "pty.get":
      case "pty.update":
      case "pty.remove":
      case "pty.connect-token": {
        try {
          // A terminal opens in a registered workspace or in a project folder this daemon already works in (a run token only in the latter), never in another folder of the machine.
          const known = (() => { try { return canonicalDir(command.directory) } catch { return undefined } })()
          const directory = connection.peer?.scope !== "sync-run" && (() => { try { return workspaceCatalog().resolve({ directory: command.directory }) } catch { return undefined } })() || known !== undefined && knownProjectDirectory(known) && known || undefined
          if (!directory) return reply(connection, command.id, { ok: false, code: "forbidden", message: remoteRefusal("pty_folder_unknown") })
          const scope = { directory, peer: connection.peer }
          const result = command.type === "pty.shells" ? { shells: pty.shells(scope) }
            : command.type === "pty.list" ? { ptys: pty.list(scope) }
            : command.type === "pty.create" ? { pty: await pty.createWithEnvironment(scope, command.input, async ({ id, cwd }) => {
              await extensions.ensure(directory)
              return extensions.bus.transform(extensions.syncScope(directory)?.records ?? [], "shell.env", { sessionId: id, cwd, env: {} }, {}, (value) => !!value && typeof value === "object" && Object.entries(value).every(([key, text]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof text === "string" && !text.includes("\0")))
            }, connection.signal) }
            : command.type === "pty.get" ? { pty: pty.get(scope, command.ptyId) }
            : command.type === "pty.update" ? { pty: pty.update(scope, command.ptyId, command.input) }
            : command.type === "pty.remove" ? { removed: pty.remove(scope, command.ptyId) }
            : { token: pty.ticket(scope, command.ptyId) }
          return reply(connection, command.id, { ok: true, result })
        } catch (error) {
          return reply(connection, command.id, error instanceof PtyError ? { ok: false, code: error.code, message: error.message } : { ok: false, code: "internal", message: "[DAEMON]: terminal operation failed" })
        }
      }
      default: return UNHANDLED
    }
  }

  const releases = createReleaseControl({ dir: options.dir, settings: () => store.settings.get(), idle: () => ![...actors.values()].some(actorWorking), notify: (version, channel, installed) => globalSink.append({ type: "release.available", version, channel, installed }), ...(options.release ? { options: options.release } : {}) })
  if (existsSync(options.socketPath)) rmSync(options.socketPath)
  /** Local loopback TCP: only the process that read the secret from `<dir>/mendd.endpoint` is served, and it is local (no peer, no remote address). */
  const localSecret = (options.localTransport ?? defaultLocalTransport()) === "tcp" ? randomBytes(32).toString("base64url") : undefined
  const localAuthenticates = (token: string) => {
    const given = Buffer.from(token)
    const wanted = Buffer.from(localSecret ?? "")
    return localSecret !== undefined && given.length === wanted.length && timingSafeEqual(given, wanted)
  }
  function socketHandlers(remote: boolean, local = false): Bun.SocketHandler<Connection> {
    function open(socket: Bun.Socket<Connection>) {
      if (socket.data) return
      const connection: Connection = { id: nextConnection++, socket, pending: [], backlog: 0, decoder: new TextDecoder(), buffer: "", subscriptions: new Map(), statusWatches: new Map(), ended: new AbortController() }
      socket.data = connection
      connections.add(connection)
      // Unix socket: the kernel says which process connected. Loopback TCP carries no such fact; there only the client's own word is left.
      if (!remote && !local) connection.agent = peerOrigin.resolve((socket as { fd?: number }).fd)
      if (local) {
        connection.authTimer = setTimeout(() => {
          connection.rejected = true
          socket.end()
        }, 5_000)
      }
      if (remote) {
        connection.remoteAddress = socket.remoteAddress ?? "unknown"
        if (options.mode === "tailscale" && !tailscaleAddress(connection.remoteAddress)) return rejectRemote(connection, "unauthorized")
        if (backoff.blocked(connection.remoteAddress)) return rejectRemote(connection, "rate_limited")
        connection.authTimer = setTimeout(() => {
          backoff.fail(connection.remoteAddress!)
          rejectRemote(connection, "unauthorized")
        }, 5_000)
      }
    }
    return {
      open,
      data(socket, data) {
        // Bun TLS can deliver data before open; initialize once for either callback order.
        if (!socket.data) open(socket)
        const connection = socket.data
        if (connection.rejected) return
        connection.buffer += connection.decoder.decode(data, { stream: true })
        if (connection.buffer.length > MAX_FRAME_BYTES && !connection.buffer.includes("\n")) {
          socket.end()
          return
        }
        let newline = connection.buffer.indexOf("\n")
        while (newline >= 0) {
          const line = connection.buffer.slice(0, newline)
          connection.buffer = connection.buffer.slice(newline + 1)
          const decoded = decodeFrame(line)
          if (remote && !connection.peer) {
            // Never echo validation details for an auth frame: they may contain the supplied token.
            if (backoff.blocked(connection.remoteAddress!)) return rejectRemote(connection, "rate_limited")
            if (!decoded.ok || decoded.frame.kind !== "auth") {
              backoff.fail(connection.remoteAddress!)
              return rejectRemote(connection, "unauthorized")
            }
            let peer: Connection["peer"]
            try { peer = tokens.authenticate(decoded.frame.token) } catch {}
            if (!peer) {
              backoff.fail(connection.remoteAddress!)
              return rejectRemote(connection, "unauthorized", decoded.frame.id)
            }
            connection.peer = peer
            clearTimeout(connection.authTimer)
            send(connection, { v: PROTOCOL_VERSION, kind: "ack", id: decoded.frame.id, result: { readOnly: peer.readOnly, tokenName: peer.name } })
          } else if (local && !connection.localAuthed) {
            if (!decoded.ok || decoded.frame.kind !== "auth" || !localAuthenticates(decoded.frame.token)) {
              // Never echo the frame: it may carry the supplied secret.
              connection.rejected = true
              clearTimeout(connection.authTimer)
              send(connection, { v: PROTOCOL_VERSION, kind: "error", error: { code: "unauthorized", message: "local auth failed" } })
              socket.end()
              return
            }
            connection.localAuthed = true
            clearTimeout(connection.authTimer)
            send(connection, { v: PROTOCOL_VERSION, kind: "ack", id: decoded.frame.id, result: { local: true } })
          } else if (!decoded.ok || decoded.frame.kind !== "command") {
            // The command's own id, when it can be read, lets the client fail that request now instead of timing out.
            const id = decoded.ok ? undefined : rawCommandId(line)
            send(connection, { v: PROTOCOL_VERSION, kind: "error", ...(id ? { id: id as CommandId } : {}), error: { code: "invalid_command", message: connection.remoteAddress ? "invalid remote command frame" : decoded.ok ? "[DAEMON]: expected a command frame" : decoded.error.slice(0, 4000) } })
          } else {
            // A command that throws is that command's error, never an unhandled rejection that ends the daemon for every client.
            const command = decoded.frame.body
            void handleOnce(connection, command).catch((error) => reply(connection, command.id, { ok: false, code: error instanceof Error && error.name === "SessionOwnedElsewhere" ? "forbidden" : "internal", message: (error instanceof Error ? error.message : String(error)).slice(0, 500) }))
          }
          newline = connection.buffer.indexOf("\n")
        }
      },
      drain(socket) {
        if (socket.data) flush(socket.data)
      },
      close(socket) {
        if (!socket.data) return
        clearTimeout(socket.data.authTimer)
        socket.data.ended?.abort()
        audio.forget(socket.data)
        voice.forget(socket.data)
        connections.delete(socket.data)
        forgetUploads(socket.data)
        uiReload.forget(socket.data)
        tuiRequests.forget(socket.data)
        for (const sessionId of socket.data.subscriptions.keys()) maybeEvict(sessionId)
        for (const unwatch of socket.data.statusWatches.values()) unwatch()
      },
    }
  }
  function executeHttp(command: Command, peer: NonNullable<Connection["peer"]>): Promise<import("./session-history").Outcome<Record<string, unknown>>> {
    return new Promise((resolve) => {
      const connection: Connection = {
        id: nextConnection++, clientId: command.clientId, peer, remoteAddress: "127.0.0.1",
        socket: { write: () => 0, end() {} }, pending: [], backlog: 0, decoder: new TextDecoder(), buffer: "", subscriptions: new Map(), statusWatches: new Map(),
        response(frame) {
          if (frame.kind === "ack" && frame.id === command.id) resolve({ ok: true, result: frame.result ?? {} })
          else if (frame.kind === "error") resolve({ ok: false, code: frame.error.code, message: frame.error.message })
        },
      }
      void handleOnce(connection, command).catch(() => resolve({ ok: false, code: "internal", message: "[DAEMON]: session command failed" }))
    })
  }
  const sessionHttp = createSessionHttpApi({
    authenticate: (token) => tokens.authenticate(token),
    execute: executeHttp,
    async shell(sessionId, payload, peer, signal) {
      if (!store.hasSession(sessionId)) return { ok: false, code: "unknown_session", message: "[DAEMON]: unknown session" }
      if (signal.aborted) return { ok: false, code: "target_mismatch", message: "[DAEMON]: request aborted" }
      if (live.has(sessionId) || actors.get(sessionId)?.snapshot().turnId || store.queueOf(sessionId).length) return { ok: false, code: "busy", message: "[DAEMON]: session is busy" }
      const problem = agents.selectable(store.sessionDirectory(sessionId)!, payload.agent)
      if (problem) return { ok: false, code: "invalid_command", message: `[DAEMON]: ${problem}` }
      if (payload.model) {
        const model = `${payload.model.providerID}:${payload.model.modelID}`
        const catalog = options.models ?? { selectable: false, list: () => [], defaults: { model: "engine default" } }
        const error = invalidChoice({ model }, catalog)
        if (error) return { ok: false, code: "invalid_command", message: `[DAEMON]: ${error}` }
      }
      const clientId = ids("client")
      let turnId: import("@mendcode/protocol").TurnId | undefined
      const parts = new Map<string, { id: string; type: "text"; text: string }>()
      let settle!: (result: import("./session-history").Outcome<Record<string, unknown>>) => void
      const done = new Promise<import("./session-history").Outcome<Record<string, unknown>>>((resolve) => { settle = resolve })
      const observer = (event: SessionEvent) => {
        if (event.sessionId !== sessionId) return
        if (event.type === "turn.started" && !turnId) turnId = event.turnId
        if (event.type === "item.started" && event.turnId === turnId && event.kind !== "user_message" && parts.size < 32) parts.set(event.itemId, { id: event.itemId, type: "text", text: "" })
        if ((event.type === "item.delta" || event.type === "item.completed") && parts.has(event.itemId)) {
          const part = parts.get(event.itemId)!
          part.text = secrets.mask(sessionId, (event.type === "item.delta" ? part.text + event.text : event.text ?? part.text).slice(0, 16000))
        }
        if ("turnId" in event && event.turnId === turnId && ["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"].includes(event.type)) {
          settle({ ok: true, result: { info: { id: turnId, sessionID: sessionId, role: "assistant", agent: payload.agent, ...(payload.model ? { model: payload.model } : {}) }, parts: [...parts.values()].map((part) => ({ ...part, sessionID: sessionId, messageID: turnId })) } })
        }
      }
      const cancel = () => {
        if (turnId) void executeHttp({ type: "turn.cancel", sessionId, turnId, id: ids("command"), clientId }, peer)
        settle({ ok: false, code: "target_mismatch", message: "[DAEMON]: shell request aborted or timed out" })
      }
      sessionObservers.push(observer)
      signal.addEventListener("abort", cancel, { once: true })
      const timer = setTimeout(cancel, 120000)
      timer.unref()
      try {
        const accepted = await executeHttp({ type: "user.shell", sessionId, command: payload.command, id: ids("command"), clientId, ...(payload.messageID ? { messageId: payload.messageID } : {}) }, peer)
        return accepted.ok ? await done : accepted
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
        const index = sessionObservers.indexOf(observer)
        if (index >= 0) sessionObservers.splice(index, 1)
      }
    },
  })
  // A synced data dir starts sync before any client can write, so a hub's leases and a device's copies are guarded from the first command.
  const syncHub = existsSync(path.join(options.dir, "sync-hub.json"))
  if (syncHub || existsSync(path.join(options.dir, "sync.json"))) {
    try { (await syncService()).boot(syncHub) } catch (error) { logLine("warn", `[SYNC]: not started: ${error instanceof Error ? error.message : String(error)}`) }
  }
  const tcpListener = localSecret ? Bun.listen<Connection>({ hostname: "127.0.0.1", port: 0, socket: socketHandlers(false, true) }) : undefined
  const listener = tcpListener ??Bun.listen<Connection>({ unix: options.socketPath, socket: socketHandlers(false) })
  // The store's writer lock makes this the only daemon of the directory: an endpoint file from an earlier tcp run is stale.
  if (!localSecret) rmSync(localEndpointPath(options.dir), { force: true })
  if (localSecret && tcpListener) writeLocalEndpoint(options.dir, { transport: "tcp", hostname: "127.0.0.1", port: tcpListener.port, token: localSecret, pid: process.pid })
  if (extensionsEnabled) uiReload.start()
  void channels.start().catch((error: unknown) => logLine("warn", `[CHANNELS]: ${error instanceof Error ? error.message : "start failed"}`))
  let remoteListener: Bun.TCPSocketListener<Connection> | undefined
  let sessionHttpListener: ReturnType<typeof Bun.serve> | undefined
  let httpListener: ReturnType<typeof Bun.serve> | undefined
  let httpAdapter: ReturnType<typeof createHttpAdapter> | undefined
  let workspaces: ReturnType<typeof createWorkspaces> | undefined
  function workspaceCatalog() { return workspaces ??= createWorkspaces(options.dir, options.defaultDirectory ?? process.cwd()) }
  function httpConnection(peer: HttpPeer, directory: string, write: (data: Uint8Array) => number, end: () => void): Connection {
    const connection: Connection = { id: nextConnection++, directory, remoteAddress: "http", peer, socket: { write, end }, pending: [], backlog: 0, decoder: new TextDecoder(), buffer: "", subscriptions: new Map(), statusWatches: new Map() }
    connections.add(connection)
    return connection
  }
  /** A connection that goes away takes its unfinished uploads with it, whatever its transport. */
  function forgetUploads(connection: Connection) {
    for (const key of [...partialUploads.keys()]) if (key.startsWith(`${connection.id}:`)) partialUploads.delete(key)
  }
  function closeHttp(connection: Connection) {
    connection.ended?.abort()
    connections.delete(connection)
    forgetUploads(connection)
    uiReload.forget(connection)
    tuiRequests.forget(connection)
    for (const sessionId of connection.subscriptions.keys()) maybeEvict(sessionId)
    for (const unwatch of connection.statusWatches.values()) unwatch()
  }
  /**
   * An in-process client (the terminal that hosts this daemon: solo mode). Same frames, same handlers and same
   * connection bookkeeping as a socket client, minus the kernel: `write` carries the daemon's frames to the client
   * and the returned `receive` takes the client's. The caller delivers asynchronously, so a command never runs
   * inside the event append that triggered it.
   */
  function attachLoopback(write: (data: Uint8Array) => number, end: () => void) {
    const connection: Connection = { id: nextConnection++, socket: { write, end }, pending: [], backlog: 0, decoder: new TextDecoder(), buffer: "", subscriptions: new Map(), statusWatches: new Map() }
    connections.add(connection)
    const socket = { data: connection, end } as Bun.Socket<Connection>
    const handlers = socketHandlers(false)
    return { receive: (data: Uint8Array) => void handlers.data?.(socket, Buffer.from(data)), close: () => void handlers.close?.(socket, undefined) }
  }
  let remoteWatch: ReturnType<typeof setInterval> | undefined
  let tlsWatch: { close(): void } | undefined
  // The listeners (a port in use throws here): a throw releases the start in `startDaemon`.
  {
    if (remoteConfig) {
      remoteListener = Bun.listen<Connection>({ ...remoteConfig, socket: socketHandlers(true) })
      // A renewed certificate takes effect without a restart: the listener is reopened on its port with the new files, and open connections stay.
      if (remoteConfig.tls && options.tlsCert && options.tlsKey) {
        const { readTlsFiles, watchTlsFiles } = await import("./tls-reload")
        const [certFile, keyFile] = [options.tlsCert, options.tlsKey]
        type TlsPair = NonNullable<typeof remoteConfig.tls>
        let current: TlsPair = remoteConfig.tls
        tlsWatch = watchTlsFiles({ files: [certFile, keyFile], changed() {
          const read = readTlsFiles(certFile, keyFile)
          if (!read || !remoteListener || read.cert.equals(current.cert) && read.key.equals(current.key)) return
          const next = read as TlsPair
          const previous = remoteListener
          const reopen = (tls: TlsPair) => Bun.listen<Connection>({ ...remoteConfig, port: previous.port, tls, socket: socketHandlers(true) })
          previous.stop()
          try { remoteListener = reopen(next); current = next; logLine("info", "[REMOTE]: TLS certificate reloaded") } catch {
            try { remoteListener = reopen(current) } catch { logLine("error", "[REMOTE]: TLS reload failed and the listener could not reopen; restart the daemon") }
            logLine("warn", "[REMOTE]: new TLS certificate or key rejected; keeping the previous one")
          }
        } })
      }
    }
    if (sessionHttpConfig) sessionHttpListener = Bun.serve({ ...sessionHttpConfig, fetch: sessionHttp, maxRequestBodySize: 80 * 1024, idleTimeout: 0 })
    if (serverConfig.enabled) {
      const { createHttpAdapter } = await import("./http")
      httpAdapter = createHttpAdapter({ dir: options.dir, directory: options.defaultDirectory ?? process.cwd(), config: serverConfig, workspaces: workspaceCatalog(), buildId: options.buildId, web: options.web, bridge: {
        knownProject: knownProjectDirectory,
        pty: { consume: pty.consume, connect: (peer, directory, id, socket, cursor) => pty.connect({ peer, directory }, id, socket, cursor) },
        events: (_peer, directory, write) => {
          const observe = (event: import("@mendcode/protocol").RestServerEvent) => { if (!directory || event.directory === directory || event.directory === "global") write(event) }
          serverEventObservers.add(observe)
          return () => { serverEventObservers.delete(observe) }
        },
        request: (command, peer, directory, signal) => new Promise<Frame>((resolve) => {
          let done = false
          const finish = (frame: Frame) => {
            if (done) return
            done = true
            clearTimeout(timer)
            signal.removeEventListener("abort", abort)
            closeHttp(connection)
            resolve(frame)
          }
          const abort = () => finish({ v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "internal", message: "HTTP request ended" } })
          const timer = setTimeout(abort, 60_000)
          const connection = httpConnection(peer, directory, (data) => {
            for (const line of new TextDecoder().decode(data).split("\n").filter(Boolean)) {
              const frame = JSON.parse(line) as Frame
              if ((frame.kind === "ack" || frame.kind === "error") && frame.id === command.id) finish(frame)
            }
            return data.byteLength
          }, abort)
          connection.signal = signal
          connection.clientId = command.clientId
          if (signal.aborted) return abort()
          signal.addEventListener("abort", abort, { once: true })
          void handleOnce(connection, command).catch(() => finish({ v: PROTOCOL_VERSION, kind: "error", id: command.id, error: { code: "internal", message: "HTTP command failed" } }))
        }),
        stream: (peer, directory, write, end) => {
          const connection = httpConnection(peer, directory, write, end)
          const socket = { data: connection, end } as Bun.Socket<Connection>
          const handlers = socketHandlers(false)
          return { receive: (data) => handlers.data?.(socket, Buffer.from(data)), close: () => closeHttp(connection) }
        },
      } })
      if (options.httpListen !== false && serverConfig.socket) {
        // A gateway's per-account daemon (docs/gateway.md): a Unix socket in a folder whose group is the gateway's; only a stale socket is replaced.
        const { bindHttpSocket } = await import("./http-socket")
        httpListener = bindHttpSocket(serverConfig.socket, (unix) => Bun.serve({ unix, maxRequestBodySize: PROMPT_BODY_MAX_BYTES, fetch: httpAdapter!.fetch, websocket: httpAdapter!.websocket }))
      } else if (options.httpListen !== false) httpListener = Bun.serve({ hostname: serverConfig.hostname, port: serverConfig.port, idleTimeout: 60, maxRequestBodySize: PROMPT_BODY_MAX_BYTES, fetch: httpAdapter.fetch, websocket: httpAdapter.websocket })
    }
    if (options.mflowListen) {
      const address = mflowListenerAddress(options.mflowListen)
      const backoff = remoteBackoff()
      const handle = createMflowHttp({ service: mflow, directory: options.defaultDirectory ?? process.cwd(), authenticate: (token) => { const peer = tokens.authenticate(token); return peer?.scope === "bot" ? undefined : peer }, allowed: () => !backoff.blocked("loopback"), failed: () => backoff.fail("loopback") })
      mflowListener = Bun.serve({ ...address, maxRequestBodySize: 32_768, fetch: handle })
    }
  }
  remoteWatch = remoteListener || httpAdapter ? setInterval(() => {
    tuiRequests.sweep()
    httpAdapter?.sweep()
    // An HTTP request that stopped halfway leaves no connection to close: its pieces go after a minute.
    for (const [key, upload] of partialUploads) if (key.startsWith("http-") && Date.now() - upload.at > 60_000) partialUploads.delete(key)
    pty.sweep()
    for (const connection of connections) if (connection.peer && !activePeer(connection)) rejectRemote(connection, "unauthorized")
  }, 1_000) : undefined
  remoteWatch?.unref()
  releases.wake()
  const settle = setTimeout(() => {
    for (const run of afterListen.splice(0)) {
      if (stopped) return
      try { void Promise.resolve(run()).catch((error: unknown) => logLine("warn", `[DAEMON]: start-up work after listening failed: ${error instanceof Error ? error.message : String(error)}`)) }
      catch (error) { logLine("warn", `[DAEMON]: start-up work after listening failed: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }, AFTER_LISTEN_MS)
  settle.unref?.()

  /**
   * What a process hosting this daemon must not drop when its terminal closes (apps/cli/src/solo.ts), and what keeps a detached
   * daemon from stopping itself (`idleExitMs`). `standing` features restart from durable state in a separate daemon; `running`
   * work would lose its in-flight step. The loopback HTTP listener is not standing: the web client reaches a daemon while a
   * terminal runs one, and nobody pays a resident process for a listener nobody is using.
   */
  function keepAliveReport() {
    const entries = loops.list()
    return {
      running: [
        ...([...actors.values()].some(actorWorking) ? ["turns"] : []),
        ...(liveJobs() > 0 ? ["jobs"] : []),
        ...(engineJobs() > 0 ? ["background agents"] : []),
        ...(entries.some((loop) => loop.state === "verifying") ? ["loops"] : []),
        // Programs the model started (a dev server, a long test run) are children of this process: they cannot move to another one.
        ...(background.listAll().some((task) => task.status === "running") ? ["background processes"] : []),
        ...(interactive.runningCount() > 0 ? ["terminals"] : []),
      ],
      standing: [
        ...(entries.some((loop) => loop.state === "active" || loop.state === "running" || loop.state === "needs_input") ? ["loops"] : []),
        ...(store.workflows.hasLive() ? ["workflows"] : []),
        // A time the user set keeps the daemon up for it; the one full brings is caught up at the next start instead.
        ...(store.settings.get().dreamAt && dreamTime(store.settings.get()) ? ["dream"] : []),
        ...(usageLimit.scheduled() > 0 ? ["usage resume"] : []),
        ...(channels.enabled() ? ["channels"] : []),
        ...(remoteConfig ? ["remote"] : []),
        ...prReviewStanding(),
      ],
    }
  }
  /** The sessions with a turn running, newest 20, with who started each from its shell: what `daemon restart --force` would interrupt. */
  function workingSessions() {
    const label = (sessionId: SessionId) => secrets.mask(sessionId, store.sessionInfo(sessionId)?.title ?? "").slice(0, 100)
    return [...actors].filter(([, actor]) => actorWorking(actor)).slice(0, 20).map(([sessionId]) => {
      const launcher = agentGate.launcherOf(sessionId)
      return { sessionId, title: label(sessionId), ...(launcher && store.hasSession(launcher as SessionId) ? { launcher, launcherTitle: label(launcher as SessionId) } : {}) }
    })
  }
  idleWatch = options.idleExitMs ? setInterval(() => {
    const keep = keepAliveReport()
    if (stopped || connections.size > 0 || keep.running.length > 0 || keep.standing.length > 0) { unneededSince = undefined; return }
    unneededSince ??= Date.now()
    if (Date.now() - unneededSince < options.idleExitMs!) return
    logLine("info", `[DAEMON]: nothing needed this daemon for ${Math.round((Date.now() - unneededSince) / 60_000)} min; stopping`)
    void stop().then(() => options.onShutdown?.())
  }, Math.min(options.idleExitMs, 30_000)) : undefined
  idleWatch?.unref()

  /**
   * Graceful stop: running turns end as interrupted(restart), resources are released, the lock is freed. Each step is guarded, so
   * one that throws never keeps the rest from being released; a start that failed part-way runs this too, and a part it never made
   * has nothing to release.
   */
  async function stop() {
    release(() => restartResume.stop())
    release(() => clearTimeout(resumeTimer))
    release(() => threadBridge?.stop())
    release(() => hostBridge.stop())
    release(() => idleGc.stop())
    if (stopped) return
    stopped = true
    let except: string | undefined
    let drainHeld: SessionId[] = []
    release(() => {
      // Before anything is stopped: what still runs (a command, a background task) is about to be killed; the next start tells each session.
      except = restartDrain?.except()
      // The queues the drain held are restored held by the next start; it lets go of these (not the ones a user pause or cancel holds).
      drainHeld = restartDrain?.held().filter((sessionId) => { const now = actors.get(sessionId)?.snapshot(); return now?.paused === true && !now.held }) ?? []
      restartDrain?.dispose()
    })
    if (drainHeld.length) {
      try { (await import("./restart-drain")).recordHeld(store.meta, drainHeld) }
      catch (error) { logLine("warn", `[DAEMON]: could not record the sessions the restart held: ${error instanceof Error ? error.message : String(error)}`) }
    }
    let working = false
    release(() => { working = [...actors.values()].some(actorWorking) || engineJobs() > 0 || liveJobs() > 0 || background.listAll().some((task) => task.status === "running") })
    if (working) {
      try {
        const { collectHeld, recordLost, openToolCalls, heldText } = await import("./restart-drain")
        const held = collectHeld({ sessions: actors.keys(), running: (sessionId) => runningWork(sessionId, openToolCalls), title: sessionTitle, except })
        const dropped = recordLost(store.meta, held)
        if (dropped.length) logLine("warn", `[DAEMON]: too many sessions wait to be told what a stop killed; ${dropped.length} will not be told: ${dropped.join(" ")}`)
        if (held.length) logLine("warn", `[DAEMON]: stopping kills work still running:\n${heldText(held)}`)
      } catch (error) { logLine("warn", `[DAEMON]: could not record the work a stop kills: ${error instanceof Error ? error.message : String(error)}`) }
    }
    release(() => audio.dispose())
    release(() => voice.dispose())
    await release(() => releases.stop())
    await release(() => github?.dispose())
    release(() => computer.stop())
    await release(() => browser.stop())
    release(() => uiReload.stop())
    release(() => tuiRequests.stop())
    release(() => reasoning.port.dispose())
    await release(() => sessionSharing.stop())
    // Before the turns are interrupted: their time is counted now, and the interruptions are not read as failures.
    release(() => goals.dispose())
    release(() => usageLimit.dispose())
    release(() => loops.dispose())
    release(() => providerAuth.stop())
    release(() => workflows.dispose())
    await release(async () => { if (compound) await (await compound).dispose() })
    release(() => dreamTimer?.cancel())
    release(() => retentionTimer?.cancel())
    release(() => memoryTidyTimer?.cancel())
    release(() => worktreeStartTimer?.cancel())
    release(() => storagePasses.abort.abort())
    await release(() => Promise.all(storagePasses.running))
    release(() => coldStart?.cancel())
    await release(() => coldStorage?.dispose())
    release(() => idleDeltaFold.dispose())
    release(() => idleSettledPrune.dispose())
    release(() => idleCompaction.dispose())
    release(() => memoryAssistant.stop())
    release(() => metadata.stop())
    release(() => cliMemory.stop())
    release(() => { for (const controller of setupCalls) controller.abort() })
    release(() => usageToday.stop())
    release(() => ownerWake.stop())
    await release(() => extraction.stop())
    release(() => continuity.stop())
    release(() => extensionDialogs.stop())
    release(() => elevation?.stop())
    release(() => childApprovals?.stop())
    release(() => unattended?.stop())
    release(() => quietCommands.stop())
    release(() => hostLoad?.stop())
    release(() => background.stop())
    release(() => interactive.stop())
    release(() => statusLines.stop())
    release(() => shellHooks.halt())
    release(() => mflowListener?.stop(true))
    await release(() => channels.stop())
    release(() => clearInterval(remoteWatch))
    release(() => tlsWatch?.close())
    release(() => clearInterval(idleWatch))
    release(() => loopWatch.stop())
    release(() => httpAdapter?.close())
    release(() => pty.dispose())
    release(() => serverEventObservers.clear())
    release(() => restSessions?.close())
    await release(() => httpListener?.stop(true))
    release(() => remoteListener?.stop(true))
    await release(() => sessionHttpListener?.stop(true))
    release(() => listener.stop(true))
    release(() => { for (const connection of connections) connection.socket.end() })
    // The turns this orderly stop ends are kept for the next start to resume.
    release(() => {
      for (const [sessionId, actor] of actors) {
        const now = actor.snapshot()
        if (now.turnId && !now.stopping && now.foreground !== "compacting") restartResume.record(sessionId, now.turnId)
      }
    })
    await release(() => Promise.all([...actors.values()].map((actor) => actor.interrupt("restart", "daemon_shutdown"))))
    await release(async () => { for (let i = 0; i < 20 && [...actors.values()].some((actor) => actor.snapshot().turnId); i++) await new Promise((r) => setTimeout(r, 10)) })
    release(() => engine.stop?.())
    release(() => {
      for (const active of tracedTurns.values()) active.span.end("cancelled")
      tracedTurns.clear()
    })
    await release(() => trace.stop())
    await release(() => mflowHooks.stop())
    release(() => mflow.stop())
    release(() => root.dispose())
    await release(() => projectRest?.close())
    await release(() => sync?.then((service) => service.stop(), () => {}))
    release(() => store.close())
    release(() => rmSync(options.socketPath, { force: true }))
    release(() => { if (localSecret) removeLocalEndpoint(options.dir, localSecret) })
  }
  /** One step of `stop()`: what it throws (or its promise rejects with) is logged, and the stop goes on. */
  function release(step: () => unknown): Promise<void> | undefined {
    try {
      const result = step()
      return result instanceof Promise ? result.then(() => {}, releaseProblem) : undefined
    } catch (error) { releaseProblem(error) }
  }
  function releaseProblem(error: unknown) {
    // A start that failed part-way stops before every part was made: one not made yet has nothing to release.
    if (error instanceof ReferenceError && error.message.includes("before initialization")) return
    const message = `[DAEMON]: stopping: ${error instanceof Error ? error.message : String(error)}`
    try { logLine("warn", message) } catch { process.stderr.write(`WARN ${message}\n`) }
  }

  setupDone = true
  for (const [sessionId, state] of earlyForeground) applyForeground(sessionId, state)
  earlyForeground.clear()

  // After start has finished (the listener is up, the engine is ready): a bounded page of the table, then one steering turn per session.
  resumeTimer = setTimeout(() => void restartResume.start()
    .catch((error) => logLine("warn", `[DAEMON]: resuming interrupted turns failed: ${error instanceof Error ? error.message : String(error)}`))
    .then(releaseDrainHolds)
    .catch((error) => logLine("warn", `[DAEMON]: releasing the queues a restart held failed: ${error instanceof Error ? error.message : String(error)}`)), 0)
  resumeTimer.unref?.()

  /** No turn running or finishing in this session. */
  const writerIdle = (sessionId: SessionId) => {
    const actor = actors.get(sessionId)?.snapshot()
    return actor === undefined || (actor.turnId === undefined && !BUSY.has(actor.foreground))
  }
  return {
    socketPath: options.socketPath,
    /** Set when the local transport is loopback TCP: where and with which secret a local client connects. */
    localEndpoint: localSecret && tcpListener ? { hostname: "127.0.0.1" as const, port: tcpListener.port, token: localSecret } : undefined,
    sessionHttp,
    httpPort: httpListener?.port ?? sessionHttpListener?.port,
    sessionHttpPort: sessionHttpListener?.port,
    store,
    registry,
    /** The `worktree` tool's port for one session (what the native engine hands the tool); exposed for tests. */
    worktreePort,
    /** The PR watch service (docs/pr-watch.md); exposed for tests, which drive `tick()` with a fake `gh`. */
    prWatch,
    /** The quota refresh schedule (docs/usage-limit.md); exposed for tests, which drive `tick()` with fake probes. */
    quotaRefresh,
    remotePort: remoteListener?.port,
    httpUrl: httpListener?.url.toString(),
    httpAdapter,
    mflowPort: mflowListener?.port,
    remotePeers: () => [...connections].filter((c) => c.peer).map((c) => ({ address: c.remoteAddress, tokenName: c.peer!.name, readOnly: c.peer!.readOnly })),
    connections: () => connections.size,
    /** Connections that said who they are: `daemon.status`'s `clients`, without building the rest of the status. */
    clients: () => { let n = 0; for (const peer of connections) if (peer.clientId) n++; return n },
    attachLoopback,
    serverEventSubscriptions: () => serverEventObservers.size,
    /** Whether the workflow service was built (P6: false on a daemon that never saw a workflow). */
    workflowsLoaded: workflows.loaded,
    /**
     * Whether `reader` is a later step of the same workflow run as `writer`, and `writer`'s turn ended: its writes are handed
     * to that step, never "another session's work" (one-tree.ts). Any other reader (a session of the user, another run) and a
     * step still working are still told.
     */
    /** The line about an overloaded machine a session's agent gets with a tool result, once in a while. */
    loadNote: (sessionId: string) => loadWatchOn() ? hostLoad?.note(sessionId) : undefined,
    workflowStepFinished: (sessionId: SessionId, reader: SessionId) => {
      const run = workflows.execution(sessionId)?.workflowId
      return run !== undefined && workflows.execution(reader)?.workflowId === run && !live.has(sessionId) && writerIdle(sessionId)
    },
    stop,
  }
}
export type Daemon = Awaited<ReturnType<typeof startDaemon>>
