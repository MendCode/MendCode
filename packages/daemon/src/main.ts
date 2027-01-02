#!/usr/bin/env bun
import "@mendcode/protocol/zod-config"
import { dataDirFromEnv, defaultDataDirNow, isDefaultDataDir, mendEnv, recordStartFailure, sameDir } from "@mendcode/program/data-dir"
import { engineEnvironment } from "./engine-environment"
import { createNeedsYouTool } from "./needs-you-tool"
import { instructionControls, projectSources } from "./project-control"
import { remoteInstructions } from "./remote-instructions"
import { createWebfetchResources } from "./webfetch-resources"
import { installNetworkPolicy } from "./network-policy"
import { sweepHostMcpDirs } from "./host-mcp-sweep"
import { createMemoryAppender, systemWithLimits } from "./run-limits"
import { placeLine } from "./chat-place"
import { fullMemoryTier, memorySettings } from "./memory-config"
import packageJson from "../../../apps/cli/package.json"
import { otlpFromEnvironment } from "./tracing"
import { PROGRAM_NAME } from "@mendcode/program"
import { appendFileSync, existsSync } from "node:fs"
import { logLevel, stderrLog } from "./logging"
import { dropHostSessionEnv, droppedEnvLog, parseDroppedEnv, restartWithoutHostSessionEnv } from "@mendcode/client/inherited-env"
import { completeToolPath } from "./tool-path"
import { claudeStatus, codexStatus } from "./harness-status"
import { createProviderMetadataAuth } from "./provider-metadata-auth"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import {
  CHATGPT_CODEX_BASE_URL,
  CHATGPT_PLAN_ROUTE,
  chatgptQuota,
  codexSubscriptionHeaders,
  importedChatgptLogin,
  createChatgptModelCatalog,
  latestCodexRelease,
  createInstructionLoader,
  createNativeEngine,
  createLoopbackJevEvaluator,
  createRememberTool,
  createMemoryTool,
  createMemoryGraphTool,
  createSkillLoader,
  createSkillTool,
  createMemorySelector,
  joinSystemParts,
  capabilityIndex,
  type SystemPart,
  type ToolCatalog,
  questionTool,
  todoTool,
  createPermissionReviewer,
  createProviderRouter,
  cacheConfigFor,
  declaredRoots,
  classifySmart,
  createResponsesProvider,
  loadCompactionPrompt,
  loadContinuationPrompt,
  loadSystemPrompt,
  NATIVE_DEFAULTS,
  policyRules,
  toolDisabled,
  type ModelMessage,
  type SystemContext,
  catalogEfforts,
} from "@mendcode/engine-native"
import { createModelsDev } from "./models-dev"
import { acpAgentName } from "./acp-registry"
import { BUILTIN_TOOLS, sandboxPolicy, canonicalDir, shellSession, createToolDefine, createWebSearchTool, loopTool, worktreeTool, prWatchTool, createComputerTools, browserTool, createUserBrowserTool, type Tool, aiConfigTool, agentProcesses, imageSetupProblem } from "@mendcode/tools"
import { createDaemonImageGenTool, hostedImageNeeded, imageGenImplicit, imageGenSearchHint } from "./image-generation"
import { ptyAvailable } from "./pty-native"
import { createAcpAgents } from "../../engine-acp/src/agents"
import { connectorAgents, connectorBot, lazyHermesConnector } from "./bot-connector-agents"
import { withAcpEngine } from "../../engine-acp/src/router"
import { createPiConfig, piCapabilities, probePi } from "../../engine-pi/src/config"
import { withPiEngine } from "../../engine-pi/src/router"
import { createSidebarTool } from "./sidebar"
import { createCustomizeUiTool } from "./customize-ui"
import { createExtendTool, extensionToolCheck } from "./extend-tool"
import { createSettingsTool } from "./settings-tool"
import { createReviewConfigTool, type ReviewSetupPort } from "./review-config-tool"
import { createPrReviewTool } from "./pr-review-tool-definition"
import type { ConfigControl } from "./pr-review/config-control"
import type { ReviewSetup, SetupMemory } from "./pr-review/setup"
import { savedScriptSource } from "./user-approval"
import { noteFanout, setUserApprovalSource, workflowScriptTool, workflowStartTool, workflowStatusTool, workflowSaveTool, workflowControlTool, workflowEventsTool, workflowArtifactsTool } from "./workflow-tools"
import { sessionsTool, tellTool } from "./peer-tools"
import { threadsTool } from "./thread-tool"
import { BOT_TOOLS } from "./bot-tools"
import { packagesTool } from "./packages-tool"
import { sessionMetaTool } from "./session-meta-tool"
import { todayTool } from "./today-tool"
import { blueprintTool } from "./blueprint-tool"
import { createLazyCodegraph } from "./lazy-codegraph"
import { graphIndexMode, graphScope, hiddenGraphTools } from "./graph-gate"
import { CatalogRefreshError, filteredCatalog, modelAllowed, oncePerTurn } from "./models"
import { createToolOutputs, toolOutputSettings } from "./tool-output"
import { createOneTree } from "./one-tree"
import { createSessionTranscripts } from "./session-transcripts"
import { rolesFor, shellFor } from "./areas"
import { advisorStatus, claudeAdvisorAlias, createAdvisorHost } from "./advisor-host"
import { runClaudeAdvisor } from "./advisor-claude"
import type { McpServerConfig } from "@mendcode/mcp"
import { createLazyMcp } from "./lazy-mcp"
import { createMcpConfigLoader } from "./mcp-loader"
import { HOST_MCP_SERVER } from "./host-mcp"
import { defaultLayers, type ExtensionLayer } from "@mendcode/packages"
import { createLazyLsp } from "./lazy-lsp"
import { realClock } from "@mendcode/kernel"
import { computeBuildId } from "@mendcode/build-id"
import { remoteListenerConfig, validateRemoteListener } from "./remote"
import { startDaemon } from "./daemon"
import { claudeCodeProbe, codexAppServerProbe, freeProbe, nativeCodexProbe, quotaProbeDir } from "./quota-probes"
import { createCodegraphStatus } from "./codegraph-status"
import { systemPartsWith, type PromptFiles } from "./extensions"
import { promptContextParts, promptFileOverrides } from "./prompt-context"
import { outputStyleText } from "./output-styles"
import { createPromptModes, graphAutopilotPart, graphLocatePart, visiblePlanPart } from "./prompt-modes"
import { renderingFor, renderingText, selfKnowledgeText, visiblePlanText } from "./prompt-guidance"
import { foreignEngine, imageRefusal, invalidChoice, modelEngine, resolveModel, unusableRoles, usableEffort, type ModelCatalog } from "./models"
import { withRunLimitGuard } from "./run-limit-guard"
import { claudeAlias, claudeCompactPolicy, claudeSubagentEnv, createClaudeDetection, createClaudeModelCatalog, probeClaude } from "./claude-models"
import { createEngineRouter } from "./engine-router"
import { withCodexEngine } from "./codex-router"
import { threadMcpEnabled } from "./thread-mcp-policy"
import { createProviderService } from "./providers"
import { createProviderAuth } from "./provider-auth"
import { createCacheTtl } from "./cache-ttl"
import { readUsageProfile } from "./usage-profile"
import { lastMeasuredContext, readContextWindow, windowOverride } from "./session-context-window"
import { memoryExtractionPrompt } from "./memory-extract-prompt"
import { wellFormed } from "./well-formed"
import { createResumeSource } from "./memory-resume"
import type { ModelChoice, ModelInfo } from "@mendcode/protocol"
import { effectiveSettings, featureOn, findModel, modelContextOf, setBuildChannel } from "@mendcode/protocol"
import { buildChannelOf } from "../../upgrade/src/releases"
import { fastFor } from "@mendcode/protocol/wire"
import { globalTrigger } from "./context-limits"
import { breathe, hosting } from "./hosting"
import { createLocalDictation } from "./voice-local"
import { DETACHED_IDLE_EXIT_MS, runsAsUserService } from "./user-service"
import { retryingCompletion } from "./completion-retry"

/** Data lives in ~/.mendcode (moved from ~/.mendcode-v2 by the CLI, apps/cli/src/data-dir-move.ts); ~/.local/share/mendcode is never touched. */
export const DEFAULT_DIR = defaultDataDirNow()

/** The daemon's flags: this process's own, or the host's when the terminal runs the daemon in-process (./hosting). */
const argv = hosting.argv ?? process.argv
// The channel of this binary, for features that are on by default only in some (graph_autopilot).
setBuildChannel(buildChannelOf(packageJson.version))
/** A log line: the daemon's log file when a terminal hosts it (its screen is the TUI), stderr otherwise. */
const logLine = (message: string) => (hosting.log ? hosting.log("info", message) : stderrLog("info", message))
// Before anything is started: what a Claude Code shell left in the environment must not reach the sessions' commands and programs
// (docs/claude-code.md, "Started from Claude Code"). The daemon program itself (`mendcode __daemon`, `bun main.ts`, not a command or
// terminal that hosts it in its own process) restarts in place without them; a launcher that dropped them already names them in `--dropped-env`.
if (!hosting.active && (process.argv[2] === "__daemon" || Bun.main === import.meta.path)) await restartWithoutHostSessionEnv({ log: logLine })
// A terminal hosting the daemon is a tuios pane and keeps that pane's variables (inherited-env.ts).
const droppedEnv = droppedEnvLog([...parseDroppedEnv(arg("dropped-env")), ...dropHostSessionEnv(process.env, { pane: !hosting.active })])
if (droppedEnv) logLine(droppedEnv)
// Before gh, git or an engine runs: a daemon started by `env -i`, launchd or systemd has a PATH without the user's install folders.
void completeToolPath(process.env)

function arg(name: string) {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : undefined
}

// Started lean (apps/cli/src/launcher.ts LEAN_JIT): JSC has read its options, so the user's commands run by this daemon get the environment the user had.
if (process.env.MENDCODE_V2_LEAN_JIT === "1") for (const key of ["BUN_JSC_useDFGJIT", "BUN_JSC_useFTLJIT", "BUN_JSC_thresholdForJITAfterWarmUp", "BUN_JSC_thresholdForJITSoon", "MENDCODE_V2_LEAN_JIT"]) delete process.env[key]
const dir = arg("dir") ?? dataDirFromEnv(process.env) ?? DEFAULT_DIR
/** The default directory under either name: a user service still started with `--dir ~/.mendcode-v2` reads the same home layers. */
const atDefaultDir = isDefaultDataDir(dir)
/** `mendcode dev` (docs/dev-mode.md): a development daemon, never on the user's own data directory. */
const devDaemon = Boolean(process.env.MENDCODE_DEV) && !atDefaultDir && sameDir(process.env.MENDCODE_DEV!, dir)

/**
 * The PR reviewer's config control for `review_config`, loaded on the tool's first call (config layers, profiles and YAML stay out
 * of a daemon that never configures a reviewer). The repository and login come from the user's own `gh`, as the reviewer's do.
 */
function lazyReviewConfigControl(dataDir: string): ConfigControl {
  let control: Promise<ConfigControl> | undefined
  const load = () => control ??= Promise.all([import("./pr-review/config-control"), import("./pr-watch")]).then(([{ createConfigControl }, { ghProcess }]) => {
    const gh = async (argv: string[], cwd: string) => { const done = await ghProcess({ argv, cwd }); return done.code === 0 && done.out.trim() ? done.out.trim() : undefined }
    return createConfigControl({ dataDir, repo: (directory) => gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], directory), login: (directory) => gh(["api", "user", "--jq", ".login"], directory) })
  })
  return { run: async (request) => (await load()).run(request) }
}
/**
 * `review_config setup`: the guided setup's read-only report (pr-review/setup.ts), loaded on its first call. It reads the user's own
 * `gh` and the saved memories the session may see, unless memory is off for that directory.
 */
function lazyReviewSetup(dataDir: string, memory: SetupMemory, memoryEnabled: (directory: string) => boolean): ReviewSetupPort {
  let setup: Promise<ReviewSetup> | undefined
  const load = () => setup ??= Promise.all([import("./pr-review/setup"), import("./pr-watch")]).then(([{ createReviewSetup }, { ghProcess }]) =>
    createReviewSetup({ dataDir, memory, memoryEnabled, gh: (argv, cwd) => ghProcess({ argv, cwd }) }))
  return { run: async (directory) => (await load()).run(directory) }
}
/** `--safe-mode` (or MENDCODE_SAFE_MODE=1): no extensions, profiles, shell hooks, MCP or project tools, whatever the settings say (docs/tiers.md). */
const safeMode = argv.includes("--safe-mode") || process.env.MENDCODE_SAFE_MODE === "1"
// Settings `proxy` (docs/resources-config.md): every outbound request of this process goes through one policy-aware fetch.
installNetworkPolicy({ settings: () => { try { return extractionSettings() } catch { return {} } } })
for (const name of ["listen", "tls-cert", "tls-key", "log-level", "http-listen", "mflow-listen", "local-transport"]) {
  if (argv.includes(`--${name}`) && (!arg(name) || arg(name)!.startsWith("--"))) throw new Error(`--${name} needs a value`)
}
if (arg("local-transport") && arg("local-transport") !== "tcp" && arg("local-transport") !== "unix") throw new Error("--local-transport must be tcp or unix")
const remoteOptions = argv.includes("--local-only") ? {} : remoteListenerConfig(dir, { ...(arg("listen") ? { listen: arg("listen")! } : {}), ...(arg("tls-cert") ? { tlsCert: arg("tls-cert")! } : {}), ...(arg("tls-key") ? { tlsKey: arg("tls-key")! } : {}) })
validateRemoteListener(remoteOptions)
// Code graph tools index lazily on first use; `MENDCODE_CODEGRAPH=0` leaves them out entirely.
const codegraphStatus = createCodegraphStatus()
// One indexer for the tools and for the Galaxy panel's code mode (`codegraph.overview`), so both read the same graph of a project.
const graph = process.env.MENDCODE_CODEGRAPH === "0" ? undefined : createLazyCodegraph({ cacheDir: path.join(dir, "codegraph"), publish: codegraphStatus.publish, mode: (cwd) => graphIndexMode(extractionSettings(), cwd), scope: (cwd) => graphScope(extractionSettings(), cwd), enabled: () => featureOn(extractionSettings(), "graph_autopilot", { safeMode }) && featureOn(extractionSettings(), "codegraph", { safeMode }), searchOn: () => featureOn(extractionSettings(), "codegraph", { safeMode }), overviewHost: true, log: logLine })
/** The graph's answer for a text search (docs/code-graph.md, "Graph answers in a text search"); absent with `MENDCODE_CODEGRAPH=0`. */
const searchHint = graph?.searchHint
// Which folders are indexed (docs/code-graph.md): `auto` a git repository under the size limit, or the project's `/graph on|off`.
const codeGate = graph?.gate
// Builds the graph of a real project by itself and keeps it fresh (feature `graph_autopilot`, nightly/dev/local by default); the same gate decides where.
const graphAutopilot = graph?.autopilot
const codeGraphTools = graph?.tools ?? []
/** The graph tools leave the model's list only in a folder the gate skips (graph-gate.ts); a large or still indexing project keeps them. */
const graphToolsHidden = (directory: string): readonly string[] =>
  !codeGate || !featureOn(extractionSettings(), "codegraph", { safeMode }) ? [] : hiddenGraphTools({ gate: codeGate, mode: graphIndexMode(extractionSettings(), directory), status: codegraphStatus, directory })
const socketPath = arg("socket") ?? path.join(dir, "mendd.sock")
/** native = MendCode's own loop on the user's ChatGPT subscription; codex = Codex app-server; faux = offline test engine. */
const engineName = arg("engine") ?? mendEnv(process.env, "ENGINE") ?? "native"
const cwd = arg("cwd") ?? process.cwd()

const systemPrompt = engineName === "native" ? await loadSystemPrompt() : () => ""
const compactionPrompt = engineName === "native" ? await loadCompactionPrompt() : ""
const continuationPrompt = engineName === "native" ? await loadContinuationPrompt() : ""
/** Project AGENTS.md / CLAUDE.md plus the user's global ~/.mendcode-v2/AGENTS.md. */
const instructionsFor = createInstructionLoader({ globalFile: path.join(dir, "AGENTS.md"), paths: (root) => projectSources(root, extractionSettings(), remoteInstructions(dir).pathFor).instructions, ...instructionControls(() => extractionSettings()) })
/**
 * Extension layers (enabled profiles, the user's and the project's own folders). The daemon's version reads
 * the disabled profiles from settings; it replaces this default when the daemon builds the engine, before any turn.
 */
let layersFor = (directory: string): ExtensionLayer[] => defaultLayers({ userDir: dir, directory })
/** Skills of every layer: profiles, ~/.mendcode-v2/skills, project .mendcode/skills. */
let skills = createSkillLoader({ userDir: dir, layers: (cwd) => layersFor(cwd) })
/**
 * MCP servers from every layer's mcp.json. Nothing runs until a turn in a project with servers configured;
 * idle servers stop after 10 minutes (P6).
 */
// Remote (url) servers that answer 401 are authorized with OAuth; their tokens live in <dir>/mcp-auth.json (mode 0600).
// A tier below `full`, `features.mcp: false` and safe mode leave it with no servers at all: tools, prompts, mentions and the debug view see an empty config.
const mcpAllowed = () => featureOn(extractionSettings(), "mcp", { safeMode })
/** Servers extensions register (`api.registerMcpServer`); bound once the daemon built its extensions. */
let extensionMcpServers: (directory: string) => Promise<Record<string, McpServerConfig>> = async () => ({})
// The user's own browser through the MendCode extension (feature `browser_extension`, opt-in). The bridge loads on the tool's first call,
// or at start when the feature is on and the extension is installed; nothing is loaded, opened or listened on otherwise.
const browserExtensionOn = () => featureOn(extractionSettings(), "browser_extension", { safeMode })
let userBrowser: ReturnType<typeof import("./browser-bridge").createUserBrowserBridge> | undefined
let userBrowserLoading: Promise<NonNullable<typeof userBrowser>> | undefined
const loadUserBrowser = () => (userBrowserLoading ??= import("./browser-bridge").then(({ createUserBrowserBridge }) => {
  userBrowser = createUserBrowserBridge({ enabled: true, dataDir: dir, home: homedir() })
  userBrowser.start()
  return userBrowser
}))
const userBrowserPort: import("@mendcode/tools").UserBrowserPort = {
  async run(input, signal) {
    if (!browserExtensionOn()) return { ok: false, error: "the browser extension is off; the user turns it on with /tier browser_extension on" }
    return (await loadUserBrowser()).port().run(input, signal)
  },
}
/** The `/env` credentials an MCP server's `env` and `headers` may use; set once the store is open (the engine is built). */
let mcpCredentials: ((directory: string) => Record<string, string>) | undefined
const mcp = createLazyMcp({ configLoader: createMcpConfigLoader({ userDir: dir, layers: (directory) => layersFor(directory), allowed: mcpAllowed, trustedDirs: () => extractionSettings().trustedToolDirs, extensionServers: (directory) => extensionMcpServers(directory), credentials: (directory) => mcpCredentials?.(directory) ?? {} }), load: async (configLoader) => { const { createMcpManager, createMcpAuth } = await import("@mendcode/mcp"); return createMcpManager({ configLoader, auth: createMcpAuth({ dir }) }) } })
/** Language servers are lazy, provisioned only from offline caches, and stopped after 5 idle minutes. */
/**
 * After a write: a configured formatter finishes first (4 s limit per file). Diagnostics come only from a language server that is already
 * running, waited for 300 ms; what it reports later (within 4 s) goes on the session's next tool result. A write never starts a server
 * itself: after its result is returned, a server that is installed locally for the written file is started in the background (never
 * provisioned), so later writes get diagnostics. There is no LSP feature id: language servers are on unless the user's settings (with
 * the tier and safe mode applied) deny both the `lsp` and the `diagnostics` tool. The minimalist tier never warms up, and
 * MENDCODE_LSP_WARMUP=0 turns the warm-up alone off.
 */
const lspWarmUp = () => {
  if (process.env.MENDCODE_LSP_WARMUP === "0") return false
  // The minimalist tier promises the least memory: a language server there runs only when the model or the user asks for one.
  if (extractionSettings().tier === "minimalist") return false
  const rules = policyRules(effectiveSettings(extractionSettings(), { safeMode }))
  return !(toolDisabled("lsp", rules) && toolDisabled("diagnostics", rules))
}
const { lsp, formatter, afterWrite, lspTool, diagnosticsTool } = createLazyLsp({ cacheDir: path.join(dir, "lsp"), warmUp: lspWarmUp })
/**
 * Claude Code's models when the user's own `claude` is installed (MENDCODE_CLAUDE=0 hides them; MENDCODE_CLAUDE_BIN points at a
 * `claude` outside PATH). The subscription's own models are `chatgptModels` below. Only the native engine lets the user choose.
 */
const claudeBin = process.env.MENDCODE_CLAUDE_BIN || "claude"
const claudeDetection = createClaudeDetection({ probe: () => probeClaude(claudeBin) })
const claudeModels = createClaudeModelCatalog()
const claudeProbed = engineName === "native" && process.env.MENDCODE_CLAUDE !== "0"
if (claudeProbed) void claudeDetection.refresh()
/** API-key providers from `<dir>/providers.json` and the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY, ...); their models join the catalog namespaced `<provider>:<model>`. */
const providerMetadata = createProviderMetadataAuth({ dir })
/** Providers user extensions register (`api.registerProvider` with a baseUrl); bound once the daemon built its extensions. */
let extensionProviders: () => Record<string, unknown> = () => ({})
/** The models.dev provider whose API prices a subscription engine's calls. */
const LIST_PRICE_VENDOR: Readonly<Record<string, string>> = { chatgpt: "openai", codex: "openai", claude: "anthropic" }
/** models.dev's reasoning levels and prices for the models providers and ACP agents list; fetched in the background, never awaited. */
const modelsDev = createModelsDev({ dir, log: (message) => logLine(`[MODELS]: ${message}`) })
const providerService = createProviderService({ dir, settings: () => extractionSettings(), keyForEnv: providerMetadata.keyForEnv, extensions: () => extensionProviders(), modelsDev })
const providerAuth = createProviderAuth({ dir, providers: providerService, metadata: providerMetadata, importedLogin: () => (ownLoginsOnly() ? undefined : importedChatgptLogin()) })
/** `ownLogins`: only MendCode's own ChatGPT login (/connect chatgpt) is used; the Codex CLI's login file is never read. */
const NO_OWN_CHATGPT = "[AUTH]: sign in to ChatGPT for MendCode with /connect chatgpt (MendCode does not use the Codex CLI's login)"
const subscriptionHeaders = async () => {
  const owned = providerAuth.chatgpt.status()
  if (owned.error) throw new Error("[AUTH]: v2 ChatGPT login failed; use /connect chatgpt")
  if (owned.source === "v2") return providerAuth.chatgpt.headers()
  if (ownLoginsOnly()) throw new Error(NO_OWN_CHATGPT)
  return codexSubscriptionHeaders()()
}
/**
 * Only MendCode's own ChatGPT login may be used: `ownLogins`, or a new install (never set up, no model chosen, no session with a
 * message), so its first start, before the setup saves `ownLogins`, never reads the Codex CLI's login either. An install already in
 * use keeps the login it had.
 */
function ownLoginsOnly() {
  const settings = extractionSettings()
  if (settings.ownLogins !== undefined) return settings.ownLogins
  return !settings.onboarded && !settings.models?.main?.model && !sessionsUsed()
}
/** A login `subscriptionHeaders` can use: MendCode's own (/connect chatgpt) or, without `ownLogins`, the Codex CLI's. Only whether it exists; nothing is read. */
const codexCliLogin = () => !ownLoginsOnly() && existsSync(path.join(process.env.CODEX_HOME ?? path.join(homedir(), ".codex"), "auth.json"))
const subscriptionLogin = () => providerAuth.chatgpt.status().source === "v2" || codexCliLogin()
/**
 * A login the subscription backend's own endpoints (search, images) take. A Sign in with ChatGPT login only reaches api.openai.com's
 * Responses, so under it those endpoints use the Codex CLI's login when `ownLogins` allows it.
 */
const planRoute = () => providerAuth.chatgpt.route() === "plan"
const subscriptionBackend = () => (planRoute() ? codexCliLogin() : subscriptionLogin())
const backendHeaders = async () => {
  if (!planRoute()) return subscriptionHeaders()
  // Asked at every request: `ownLogins` may have been turned on since the tool was made.
  if (ownLoginsOnly()) throw new Error("[AUTH]: search and images need MendCode's own ChatGPT login with /connect chatgpt or an API key: a Sign in with ChatGPT login does not reach them (MendCode does not use the Codex CLI's login)")
  return codexSubscriptionHeaders()()
}
/** The models the ChatGPT account can use, asked of the subscription backend with that same login and kept in `<dir>/chatgpt-models.json` (docs/connect.md#where-each-list-comes-from). */
const chatgptModels = createChatgptModelCatalog({ dir, headers: subscriptionHeaders, signedIn: subscriptionLogin, planAccount: () => providerAuth.chatgpt.planAccount(), latestClientVersion: () => latestCodexRelease(), log: (message) => logLine(`[MODELS]: ${message}`) })
const codexModels = () => chatgptModels.list(planRoute())
/** External agents that speak the Agent Client Protocol, from `<dir>/acp-agents.json`; each is a model `acp:<name>`. */
const acpAgents = createAcpAgents({
  dir,
  extra: connectorAgents,
  displayName: (agent) => acpAgentName(agent) ?? connectorBot(agent)?.name,
  catalogEfforts: (model) => {
    const slash = model.indexOf("/")
    const facts = slash > 0 ? modelsDev.facts(model.slice(0, slash), model.slice(slash + 1)) : undefined
    return facts ? catalogEfforts(facts) : undefined
  },
})
// The directories of daemons that died without stopping are removed once, a while after start, a few at a time.
setTimeout(() => void sweepHostMcpDirs().catch(() => undefined), 10_000).unref?.()
// The catalog is only fetched for a daemon with somewhere to use it, and well after the first frame.
/** Set once the daemon stops: a terminal that hosted it lives on, and no timer of this module may read the closed store. */
let stopping = false
if (engineName === "native") setTimeout(() => { if (!stopping && (providerService.models(true).length > 0 || acpAgents.models().length > 0)) void modelsDev.refresh() }, 5_000).unref?.()
/**
 * The user's own pi over its RPC mode (docs/pi-engine.md). Opt-in twice: the tier must allow it (`full`, or no tier) and the user
 * must ask for it with `<dir>/pi.json` or `/tier pi on`. Its models are listed then; pi itself starts on the first turn of a session that picks one.
 */
const piConfig = createPiConfig({ dir, optedIn: () => extractionSettings().features?.pi === true })
const piEnabled = () => engineName === "native" && featureOn(extractionSettings(), "pi", { safeMode })
let stopPi: (() => void) | undefined
/** Virtual models user extensions register (`api.registerVirtualModel`), listed over the real models they route to; bound with the extensions. */
let extensionVirtualModels: (real: readonly ModelInfo[]) => ModelInfo[] = () => []
let virtualModelFallback: (model: string) => string = (model) => model
/** Codex as its own harness on MendCode's engine: the per-user `codex_engine` feature (any tier), or its thread bridge (full tier). */
const codexHarnessOn = () => engineName === "native" && (featureOn(extractionSettings(), "codex_engine", { safeMode }) || threadMcpEnabled(extractionSettings(), "codex", safeMode))
const realModels = (readOnly?: boolean): ModelInfo[] => [...codexModels(), ...(engineName === "native" ? providerService.models(readOnly) : []), ...(claudeProbed && claudeDetection.installed() ? claudeModels() : []), ...(engineName === "native" ? acpAgents.models() : []), ...(piEnabled() ? piConfig.models() : []), ...(codexHarnessOn() ? codexModels().map((model) => ({ ...model, id: `codex:${model.id}`, name: `${model.name} · Codex`, engine: "codex" as const })) : [])]
/** The subscription among the sources of new models, by the name the log and an error give it. */
const CHATGPT_SOURCE = "ChatGPT"
const modelCatalog: ModelCatalog = filteredCatalog({
  selectable: engineName === "native",
  list: oncePerTurn((readOnly) => { const real = realModels(readOnly); return engineName === "native" ? [...real, ...extensionVirtualModels(real)] : real }),
  refresh: async (fresh) => {
    // Asked for by name (`mendcode models --refresh`): a list that could not be refreshed is an error, not the kept one called fresh.
    const failed = fresh ? await (await loadModelDiscovery()).refresh() : []
    if (fresh && stopping) throw new CatalogRefreshError("model lists not refreshed: MendCode is stopping")
    if (failed.includes(CHATGPT_SOURCE)) throw new CatalogRefreshError(`${CHATGPT_SOURCE} model list not refreshed: ${chatgptModels.status().error ?? "no answer"}`)
    await Promise.all([claudeProbed ? claudeDetection.refresh() : undefined, chatgptModels.settle()])
    // A terminal asks for the list at start and on /model: the new models no terminal was told of yet are said now.
    modelDiscovery?.flush()
  },
  discover: chatgptModels.discover,
  defaults: { model: NATIVE_DEFAULTS.model, effort: NATIVE_DEFAULTS.effort },
}, () => extractionSettings())
/** How often the free usage reads run by themselves while a terminal is open (docs/usage-limit.md, "Free usage reads"). */
const FREE_CODEX_READ_MINUTES = 5
const FREE_CLAUDE_READ_MINUTES = 15
/** The free reads follow the `quota_refresh` feature: `/tier quota_refresh off` and `--safe-mode` stop them too. */
const quotaReadsOn = () => featureOn(extractionSettings(), "quota_refresh", { safeMode })
/** Whether a Claude reading was ever stored here (a Claude turn ran through MendCode); bound to the store once the engine is built. */
let claudeQuotaSeen: () => boolean = () => false
/** Says one line in the open terminals; bound to the daemon's broadcast once the engine is built. */
let announceModels: (text: string) => void = () => undefined
/**
 * New models show by themselves (docs/connect.md#new-models): a sweep a minute after start, then hourly, asks the ChatGPT subscription
 * and each API provider whose list is its own. Loaded by its first sweep, never at start.
 */
let modelDiscovery: import("./model-discovery").ModelDiscovery | undefined
let discoveryLoading: Promise<import("./model-discovery").ModelDiscovery> | undefined
const loadModelDiscovery = () => (discoveryLoading ??= import("./model-discovery").then(({ createModelDiscovery, PROVIDER_TTL_MS }) => modelDiscovery = createModelDiscovery({
  dir,
  sources: () => engineName !== "native" ? [] : [
    ...(subscriptionLogin() ? [{ name: CHATGPT_SOURCE, refresh: async () => { await chatgptModels.discover(); return chatgptModels.status().error === undefined } }] : []),
    ...(providerService.autoRefreshable?.() ?? []).filter((provider) => (provider.refreshedAt ?? 0) + PROVIDER_TTL_MS <= Date.now()).map((provider) => ({
      name: provider.id,
      refresh: async () => {
        const done = await providerService.refresh(provider.id)
        if (!done.ok) throw new Error(done.message)
        return true
      },
    })),
  ],
  models: () => modelCatalog.list(true),
  notify: (text) => announceModels(text),
  stopping: () => stopping,
  log: (message) => logLine(`[MODELS]: ${message}`),
})))
// The first sweep a minute after start, well after the first frame; it arms the next one itself.
setTimeout(() => stopping ? undefined : void loadModelDiscovery().then((discovery) => { if (!stopping) discovery.start(0) }), 60_000).unref?.()
const stopModels = () => { stopping = true; modelDiscovery?.stop() }
let stopClaude: (() => void) | undefined
let stopAcp: (() => void) | undefined

/** The model provider of the native engine: ids without a namespace use the ChatGPT subscription, `<provider>:<model>` ids go to that API-key provider. */
/**
 * A request the subscription backend has not answered at all after this long is retried at once. It answers in about a second; the slowest
 * first call of the official client in 36 runs took 7.1 s, and both requests that hit the earlier 30 s limit were answered in under 2 s when retried.
 */
const CHATGPT_HEADER_TIMEOUT_MS = 10_000
/** After the headers the backend sends `response.created` in the same second; a body with no byte for this long is retried at once. Later silence keeps the stream's own 120 s limit. */
const CHATGPT_FIRST_EVENT_TIMEOUT_MS = 20_000
/** The ChatGPT login's provider: a Sign in with ChatGPT login is spent on api.openai.com, a Codex-style one on the subscription backend; chosen per call. */
function chatgptProvider(input: { onResponseHeaders?: (headers: Headers) => void; pace?: false }): import("@mendcode/engine-native").ModelProvider {
  const common = { id: NATIVE_DEFAULTS.providerId, model: NATIVE_DEFAULTS.model, effort: NATIVE_DEFAULTS.effort, headers: subscriptionHeaders, headerTimeoutMs: CHATGPT_HEADER_TIMEOUT_MS, firstEventTimeoutMs: CHATGPT_FIRST_EVENT_TIMEOUT_MS, ...(input.pace === false ? {} : { pace: { log: logLine } }), ...(input.onResponseHeaders ? { onResponseHeaders: input.onResponseHeaders } : {}) }
  const priority = {
    fastSettings: () => extractionSettings(),
    allowsPriority: chatgptModels.allowsPriority,
    tierRejected(model: string) {
      if (chatgptModels.refusePriority(model)) announceModels(`OpenAI refused the priority tier for ${model}. MendCode retries without it and keeps this model on standard speed until it restarts.`)
    },
  }
  const codex = createResponsesProvider({ ...common, ...priority, baseUrl: CHATGPT_CODEX_BASE_URL, systemAsDeveloper: true })
  // The route's own limits and its cache routing header: CHATGPT_PLAN_ROUTE (chatgpt-auth.ts).
  const plan = createResponsesProvider({ ...common, ...priority, ...CHATGPT_PLAN_ROUTE,
    ...(input.pace === false ? {} : { pace: { log: logLine, account: () => providerAuth.chatgpt.planAccount() } }) })
  const pick = () => providerAuth.chatgpt.route() === "plan" ? plan : codex
  return {
    id: common.id,
    model: common.model,
    cacheBinding: (model) => pick().cacheBinding?.(model) ?? Promise.resolve(undefined),
    stream: (request) => pick().stream(request),
    probe: (model) => pick().probe?.(model) ?? Promise.resolve(false),
    nativeBinding: (model) => pick().nativeBinding?.(model) ?? Promise.resolve(undefined),
    compact: (request) => { const chosen = pick(); if (!chosen.compact) throw new Error("[PROVIDER]: no native compaction on this route"); return chosen.compact(request) },
  }
}
function routedProvider(input: { onResponseHeaders?: (headers: Headers) => void; pace?: false } = {}) {
  const router = createProviderRouter({
    fallback: chatgptProvider(input),
    providers: () => providerService.runtime(),
  })
  return { ...router, async *stream(request: import("@mendcode/engine-native").ModelRequest) {
    // A virtual model that reached a request without a session (a per-turn pick, an auxiliary call) goes to its first real model, never to the network as is.
    if (request.model?.startsWith("virtual:")) request = { ...request, model: virtualModelFallback(request.model) }
    if (request.model?.startsWith("virtual:")) throw new Error("[PROVIDER]: virtual model has no real model available")
    if (!modelAllowed(request.model ?? router.model, extractionSettings())) throw new Error("[PROVIDER]: model is excluded from the catalog")
    // A model another engine runs (Claude Code, an ACP agent) is never sent here: the fallback provider would answer that it does not know it.
    const elsewhere = request.model ? foreignEngine(request.model, modelCatalog) : undefined
    if (elsewhere) throw new Error(`[PROVIDER]: ${request.model} runs on ${elsewhere}, not on a provider of MendCode's own engine`)
    const events = router.stream(request)
    // Kept by this frame, the history would live as long as the answer streams.
    request = { system: "", messages: [], tools: [], signal: request.signal }
    yield* events
  } }
}

/** One tool-less completion (Dream, `/btw`), with the given model or the default one; a namespaced model uses its API-key provider. */
let completionTrace: import("@mendcode/protocol").TracePort | undefined
/** One Tree's memory of a session (set where it is built), dropped when the session is deleted. */
/** The daemon once started; one tree asks it whether a writer was a finished workflow step. */
let daemonReady: { loadNote(sessionId: string): string | undefined; workflowStepFinished(writer: import("@mendcode/protocol").SessionId, reader: import("@mendcode/protocol").SessionId): boolean } | undefined
let forgetOneTree: ((sessionId: import("@mendcode/protocol").SessionId) => void) | undefined
async function completeWithUsage(input: { system: string; prompt: string; images?: import("@mendcode/engine-native").RequestImage[]; signal: AbortSignal; model?: ModelChoice | undefined; onText?(text: string): void }) {
  const span = completionTrace?.start("session.llm")
  let status: "ok" | "error" = "ok"
  let text = ""
  let usage: import("./budgets").BudgetUsage | undefined
  try {
    const provider = routedProvider()
    // An ACP agent runs whole sessions, not single completions: a session on one falls back to the default model here.
    const model = input.model && acpAgents.agentOf(input.model.model) === undefined ? usableEffort(input.model, modelCatalog) : undefined
    const request = { badRequestRetry: { used: false }, system: input.system, messages: [{ role: "user" as const, content: input.prompt, ...(input.images?.length ? { images: input.images } : {}) }], tools: [], ...(model ? { model: model.model, effort: model.effort, parameters: model.parameters, fast: model.fast } : {}), signal: input.signal }
    for await (const event of retryingCompletion({ attempt: () => provider.stream(request), signal: input.signal })) {
      if (event.type === "text") {
        text += event.delta
        input.onText?.(event.delta)
      }
      // A call may report usage more than once (cumulative); the last report is the total.
      if (event.type === "usage") usage = { provider: provider.idFor?.(model?.model) ?? provider.id, model: model?.model ?? provider.model, ...event.usage }
    }
    return { text, usage }
  } catch (error) { status = "error"; throw error }
  finally { span?.end(input.signal.aborted ? "cancelled" : status, usage ? { inputTokens: usage.input, outputTokens: usage.output } : {}) }
}
const complete = async (input: { system: string; prompt: string; signal: AbortSignal; model?: ModelChoice | undefined; onText?(text: string): void }) => (await completeWithUsage(input)).text

/** Dream's completion, with the dream role's model (the default one when unset) and the token counts its budget needs. */
let extractionSettings: () => import("@mendcode/protocol").Settings = () => ({})
/** Whether any session has a message; bound with the store, and once true it stays true. */
let sessionsUsed = () => false
const dreamComplete = (prompt: string, signal: AbortSignal, model?: ModelChoice) => completeWithUsage({ system: "You curate long-term memory for a coding assistant. Reply with JSON only.", prompt, signal, model })

/**
 * The system prompt as named parts, so the engine can both join them and report each one's size. `memory` is the memory block for this
 * prompt; `tools` is the call's catalogue, named in one line (`capabilities-index`) where the prompt mode carries it.
 */
function systemParts(root: string, memory: string, prompts: PromptFiles, modelID?: string, contextFiles = true, skillsListed = true, tools?: ToolCatalog, sessionId?: import("@mendcode/protocol").SessionId): SystemPart[] {
  // A session without the skill tool (a PR review child) is not shown skills it cannot load.
  const skillBlock = skillsListed ? skills.block(root) : ""
  // SYSTEM.md replaces the packaged prompt, APPEND_SYSTEM.md follows as a part of its own; the project's files win over the user's.
  const parts = promptContextParts(dir, root, systemPartsWith({
    files: promptFileOverrides(dir, root, prompts),
    contextFiles,
    root,
    packaged: systemPrompt,
    rest: [
      { id: "instructions", label: "project instructions", text: contextFiles ? instructionsFor(root) : "" },
      { id: "skills", label: "skills", text: skillBlock, count: (skillBlock.match(/^- /gm) ?? []).length },
      // One line while `todo` is listed (balanced and full, feature `visible_plan`): the user follows the list in the progress row.
      visiblePlanPart(tools),
      // One line while `graph_find` is listed: a symbol is looked up in the graph first, and what the `[code graph]` block above a search is.
      graphLocatePart(tools),
      // One line while the feature is on and `graph_find` is listed: the graph is built and kept fresh for the model, which locates code with it first.
      graphAutopilotPart({ tools, on: featureOn(extractionSettings(), "graph_autopilot", { safeMode }) }),
      { id: "capabilities-index", label: "MendCode capabilities", text: tools ? capabilityIndex(tools) : "" },
      { id: "memory", label: "memory", text: memory, count: (memory.match(/^- \[/gm) ?? []).length },
    ],
  }), { ...(modelID ? { modelID } : {}) })
  // `/output-style` is the user's explicit tone choice, so it applies in every prompt mode; `default` adds nothing.
  const chosenStyle = extractionSettings().outputStyle
  const style = outputStyleText(chosenStyle === "caveman" && !featureOn(extractionSettings(), "caveman") ? undefined : chosenStyle)
  const withStyle = style ? [...parts, { id: "style", label: "output style", text: style }] : parts
  // One line, only for a chat a device prompted (chat-place.ts): whose localhost its answers mean.
  const where = placeLine(sessionId)
  return where ? [...withStyle, { id: "place", label: "where it runs", text: where }] : withStyle
}

// Only the selected engine's package is loaded (P5): codex and faux are not needed by a native daemon.
const codex = engineName === "codex" ? await import("@mendcode/engine-codex") : undefined
const createFauxEngine = engineName !== "native" && engineName !== "codex" ? (await import("@mendcode/engine-faux")).createFauxEngine : undefined

const otlp = otlpFromEnvironment(process.env)
/** The home whose other programs this daemon may read: the user's for the default data directory, a given one for tests, none for a private `--dir`. */
const foreignRoot = process.env.MENDCODE_FOREIGN_HOME || (atDefaultDir ? homedir() : undefined)
// `--after-pid N`: a terminal on a newer build asked daemon N to stop and started this one at the same time. Everything above
// (the runtime, the modules, the prompts) loaded while N stopped; the store is opened the moment N lets go of the data directory.
const afterPid = Number(arg("after-pid"))
if (Number.isSafeInteger(afterPid) && afterPid > 1 && !hosting.active) await (await import("@mendcode/program/handover")).waitForHandover(dir, afterPid)
// A script run with `nice` that starts the daemon must not leave it slow for every terminal (priority.ts). A terminal hosting it keeps its own.
const lowered = hosting.active ? undefined : (await import("./priority")).restorePriority()
if (lowered) process.stderr.write(`${new Date().toISOString()} WARN [DAEMON]: running below the normal priority (${(await import("./priority")).priorityText(lowered)}), taken from the process that started it: everything will be slow. Run mendcode daemon restart from a normal shell\n`)
export const daemon = await startDaemon({
  ...(lowered ? { priority: lowered } : {}),
  acpChats: {
    known: (agent) => acpAgents.get(agent) !== undefined,
    list: async (input) => (await import("../../engine-acp/src/history")).createAcpHistory({ agents: acpAgents }).list(input),
    read: async (input) => (await import("../../engine-acp/src/history")).createAcpHistory({ agents: acpAgents }).read(input),
  },
  ...(arg("http-listen") ? { httpListen: arg("http-listen")! } : {}),
  runtimeInfo: { version: packageJson.version, channel: packageJson.version.includes("beta") ? "beta" : packageJson.version.includes("dev") ? "dev" : "stable" },
  ...(arg("http-server") ? { http: JSON.parse(arg("http-server")!) } : {}),
  ...(argv.includes("--web") ? { web: (await import("./http-web")).HTTP_WEB } : {}),
  ...(hosting.log ? { log: hosting.log } : {}),
  release: { version: packageJson.version },
  // Experimental bots: the Hermes connector loads with the first `bot.list` that runs with the flag on, never at start.
  botConnectors: [lazyHermesConnector({ dir, agents: () => acpAgents.load().agents })],
  trace: argv.includes("--trace") || process.env.MENDCODE_TRACE === "1",
  ...(otlp ? { otlp } : {}),
  ...(arg("mflow-listen") ? { mflowListen: arg("mflow-listen")! } : {}),
  ...(arg("log-level") ? { logLevel: logLevel(arg("log-level"))! } : {}),
  ...remoteOptions,
  defaultDirectory: cwd,
  dir,
  socketPath,
  // On-device dictation (macOS): `/voice` listens through Apple's speech model, free and without a key (docs/voice.md).
  voice: { local: createLocalDictation({ dir }) },
  // Everything this process starts (engines, MCP servers, hooks) is not the user at a terminal (docs/permissions.md).
  agentOrigin: { descendants: true },
  ...(arg("local-transport") ? { localTransport: arg("local-transport") as "tcp" | "unix" } : {}),
  ...(devDaemon ? { dev: true } : {}),
  ...(argv.includes("--pure") || safeMode ? { extensionsEnabled: false } : {}),
  ...(safeMode ? { safeMode: true, shellHooksEnabled: false } : {}),
  // ~/.agents and ~/.claude are read only by a daemon on the default data directory (or one told where home is), so a private --dir stays self-contained.
  // The same rule for the chats other programs keep (`threads`): only the daemon on the default data directory reads them.
  ...(foreignRoot ? { foreignThreads: { homes: { claude: process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(foreignRoot, ".claude"), codex: process.env.CODEX_HOME?.trim() || path.join(foreignRoot, ".codex") }, v1Db: path.join(process.env.MENDCODE_FOREIGN_HOME ? path.join(foreignRoot, ".local", "share") : process.env.XDG_DATA_HOME?.trim() || path.join(foreignRoot, ".local", "share"), "mendcode", "mendcode-local.db") } } : {}),
  ...(process.env.MENDCODE_FOREIGN_HOME ? { foreignHome: process.env.MENDCODE_FOREIGN_HOME } : atDefaultDir ? { foreignHome: homedir() } : {}),
  ...(process.env.MENDCODE_REASONING_ENDPOINT && process.env.MENDCODE_REASONING_TOKEN ? { reasoningEvaluator: createLoopbackJevEvaluator({ endpoint: process.env.MENDCODE_REASONING_ENDPOINT, token: process.env.MENDCODE_REASONING_TOKEN }) } : {}),
  codegraphStatus,
  ...(graphAutopilot ? { graphAutopilot } : {}),
  ...(graph ? { codeOverview: graph.overview } : {}),
  ...(codeGate ? { codeGate } : {}),
  // Quota refresh (docs/usage-limit.md): how each provider's windows can be asked for. A paid probe runs only for a provider the user's
  // `quotaRefresh` lists; the free reads (ChatGPT's usage page, Claude Code's `/usage`) run by themselves while a terminal is open.
  quotaRefresh: {
    probes: engineName === "native"
      ? {
          codex: freeProbe({
            read: async (signal) => (await import("@mendcode/engine-native/chatgpt-usage")).readChatgptUsage({ headers: subscriptionHeaders, signal }),
            // The usage page belongs to the subscription backend: a Sign in with ChatGPT login has none.
            everyMinutes: () => quotaReadsOn() && subscriptionLogin() && !planRoute() ? FREE_CODEX_READ_MINUTES : undefined,
            paid: nativeCodexProbe({ provider: (onHeaders) => routedProvider({ onResponseHeaders: onHeaders, pace: false }), models: () => codexModels(), now: Date.now }),
          }),
          claude: freeProbe({
            read: async (signal) => {
              await claudeDetection.refresh()
              if (!claudeDetection.installed()) throw new Error("[PROBE]: Claude Code is not installed")
              const [{ readClaudeUsage }, { claudeUsageQuota }] = await Promise.all([import("@mendcode/engine-claude"), import("./claude-usage")])
              const quota = claudeUsageQuota(await readClaudeUsage({ bin: claudeBin, cwd: quotaProbeDir(dir), signal }), Date.now())
              if (!quota) throw new Error("[PROBE]: Claude Code's /usage named no window")
              return quota
            },
            // Only for someone who uses Claude here: a Claude Code that is installed but never used through MendCode is not started.
            everyMinutes: () => quotaReadsOn() && claudeDetection.installed() && claudeQuotaSeen() ? FREE_CLAUDE_READ_MINUTES : undefined,
            paid: async (input) => {
              await claudeDetection.refresh()
              if (!claudeDetection.installed()) throw new Error("[PROBE]: Claude Code is not installed")
              await claudeCodeProbe({ bin: claudeBin, dataDir: dir })(input)
            },
          }),
        }
      : engineName === "codex" ? { codex: codexAppServerProbe({ bin: process.env.MENDCODE_CODEX_BIN || "codex", dataDir: dir }) } : {},
  },
  // `/tier computer on` (features.computer) switches it on while the daemon runs; the environment variable still does at start.
  computer: { enabled: process.env.MENDCODE_COMPUTER === "1" ? true : () => extractionSettings().features?.computer === true },
  browser: { enabled: process.env.MENDCODE_BROWSER === "1", ...(process.env.MENDCODE_BROWSER_PATH ? { executable: process.env.MENDCODE_BROWSER_PATH } : {}) },
  engine: ({ notify, compactionAhead, engineBackground, engineAgentEvent, trace, continuity, tasks, clock, store, grants, runLimits, sessionRules, emitGlobal, secrets, memory, background, interactive, workflows, peers, huddle, threads, packages, sessionMeta, loops, bot, today, blueprint, loopRun, worktrees, prWatch, prReview, goals, review, customTools, extensionLayers, agents, plans, extensions, skills: skillLoader, recall, computer, browser, harness, compound, budget, auxiliary, aiConfig, inlineShell, reasoning, settingsWrite, overlap }) => {
    claudeQuotaSeen = () => store.latestQuota().some((quota) => quota.provider === "claude")
    announceModels = (text) => emitGlobal({ type: "extension.feedback", extension: "models", text: text.slice(0, 300), level: "info", action: { label: "/model", command: "/model" } })
    extensionProviders = () => extensions.transportProviders()
    extensionMcpServers = (directory) => extensions.mcpServers(directory)
    extensionVirtualModels = (real) => extensions.virtualModels(real)
    virtualModelFallback = (model) => extensions.routeModel({ model }, { sessionId: "", cwd: "", role: "main" }, modelCatalog.list()).model
    // `promptCacheTtl` and the `wait_cache` feature (docs/prompt-cache.md): the lifetime a native call asks Anthropic for.
    const cacheTtl = createCacheTtl({
      clock,
      settings: () => store.settings.get(),
      learns: () => featureOn(store.settings.get(), "wait_cache", { safeMode }),
      provider: (id) => providerService.list(true).find((provider) => provider.id === id),
    })
    const sessionSandbox = ({ sessionId, cwd: root }: { sessionId: Parameters<typeof store.sessionDirectory>[0]; cwd: string }) => {
      const settings = store.settings.get()
      const writableRoots = [...(settings.sandbox?.writableRoots ?? []), ...declaredRoots(settings.additionalDirectories, runLimits.get(sessionId)?.addDirs)]
      return sandboxPolicy({ config: { ...settings.sandbox, writableRoots }, cwd: root })
    }
    // Sessions sharing one checkout (docs/one-tree.md): every engine reports what its calls wrote and read, one shared memory.
    const oneTree = createOneTree({ now: () => clock.now(), enabled: () => featureOn(store.settings.get(), "one_tree", { safeMode }), handedOver: (writer, reader) => !writer.includes("#") && daemonReady?.workflowStepFinished(writer, reader) === true, title: (writer) => {
      // `<session>#<agent>`: one of Claude Code's sub-agents in that session.
      const [sessionId, agent] = writer.split("#") as [typeof writer, string | undefined]
      const title = store.sessionInfo(sessionId)?.title?.trim()
      return agent ? `a sub-agent${title ? ` of «${title.slice(0, 30)}»` : ""}` : title
    } })
    // The line under a tool result: files another session is changing, and an overloaded machine (docs/host-load.md).
    const resultNote = (input: Parameters<typeof oneTree.note>[0]) => [oneTree.note(input), daemonReady?.loadNote(input.sessionId)].filter(Boolean).join("\n") || undefined
    completionTrace = trace
    forgetOneTree = oneTree.forget
    extractionSettings = () => store.settings.get()
    let used = false
    sessionsUsed = () => used ||= store.listSessions({ limit: 1, hideEmpty: true }).length > 0
    layersFor = extensionLayers
    // A `workflow_script` that opts in (`meta.userApproval`) starts without a card when the person's own latest message approves it in plain words.
    setUserApprovalSource({
      latest: (sessionId) => store.userMessages(sessionId as Parameters<typeof store.userMessages>[0], { limit: 1 }).at(-1),
      saved: (sessionId, name) => {
        const directory = store.sessionDirectory(sessionId as Parameters<typeof store.sessionDirectory>[0])
        return directory ? savedScriptSource(extensionLayers(directory), name) : undefined
      },
    })
    skills = skillLoader
    // Memories are ranked for the session's latest prompt (full-text matches, recency, links; pinned always in) instead of all being injected.
    const memorySelector = createMemorySelector(memory, { settings: (directory) => memorySettings(store.settings.get(), directory) })
    // Feature `resume_context`: the note rides in the system prompt part with the memory block, frozen per session in memory, so it adds nothing to the stored history.
    const resumeFor = createResumeSource({ store, now: Date.now, enabled: () => featureOn(store.settings.get(), "resume_context", { safeMode }) })
    // `language` (docs/prompt-modes.md): the line every engine adds to a user message, out of the transcript. A PR review's own language
    // wins over the user's. The module loads with the first message.
    let replyLanguageLine: Promise<ReturnType<typeof import("./reply-language").createReplyLanguage>> | undefined
    const replyLanguage = async (sessionId: import("@mendcode/protocol").SessionId, text: string) => {
      const line = await (replyLanguageLine ??= import("./reply-language").then(({ createReplyLanguage }) => createReplyLanguage()))
      const spoken = line(sessionId, runLimits.get(sessionId)?.responseLanguage ?? store.settings.get().language, text)
      // Bots of another app, once listed, and a message that names them: how to reach them, on that message only (bot-mention.ts). An ACP
      // agent has no shell of ours to run it from.
      const botIds = Object.keys(connectorAgents()).map((agent) => agent.slice(agent.indexOf("-") + 1))
      const aboutBots = botIds.length > 0 && store.sessionModel(sessionId)?.model.startsWith("acp:") !== true ? await import("./bot-mention").then((module) => module.mentionsBots(text, botIds) ? module.BOTS_NOTE : "") : ""
      const language = aboutBots ? [spoken, aboutBots].filter(Boolean).join(" ") : spoken
      // `fanout` in the message, or automatic workflows: the model is told to write a workflow script, and it starts without a prompt.
      // Only where the tier offers `workflow_script` (`fanoutOffered`): minimalist is never told to use a tool it lacks.
      const settings = store.settings.get()
      const workflows = settings.workflows
      if (!workflows?.auto && !/fanout|ultracode/i.test(text)) {
        noteFanout(sessionId, false)
        return language
      }
      const trigger = await import("./workflow-trigger").then((module) => ({ module, why: module.fanoutOffered(settings, { safeMode }) ? module.fanoutTrigger(text, workflows) : undefined }))
      noteFanout(sessionId, trigger.why !== undefined)
      return trigger.why ? `${language} ${trigger.module.fanoutNote({ trigger: trigger.why, size: workflows?.size })}` : language
    }
    const memoryFor = (root: string, context: SystemContext | undefined) => {
      const block = memorySelector.block({ directory: root, prompt: context?.prompt ?? "", ...(context ? { sessionId: context.sessionId, ...(context.turn === undefined ? {} : { turn: context.turn }) } : {}) })
      const resume = context ? resumeFor(context.sessionId, root) : ""
      return resume ? (block ? `${block}\n\n${resume}` : resume) : block
    }
    // No search key: the subscription's own search endpoint answers with the login the engine already uses (MENDCODE_WEB_SEARCH=0 turns it off).
    const subscriptionSearch = process.env.MENDCODE_WEB_SEARCH === "0" ? undefined : {
      baseUrl: CHATGPT_CODEX_BASE_URL,
      headers: backendHeaders,
      model: () => NATIVE_DEFAULTS.model,
      available: subscriptionBackend,
    }
    const keyedTools = [createWebSearchTool(subscriptionSearch ? { subscription: subscriptionSearch } : {})].filter((tool): tool is Tool => tool !== undefined)
    // A Claude Code session (`host`) has no image tool of its own: the ChatGPT login or an OpenAI key makes image_gen work there unconfigured,
    // as the hosted `image_generation` does for a native session. MENDCODE_IMAGE_GEN=0 turns both off.
    const imageCredential = () => subscriptionBackend() || providerService.imageTransport?.("openai") !== undefined
    const imageTierAllows = () => featureOn(store.settings.get(), "image_default", { safeMode })
    // Native sessions get it where the tier includes `image_default`; a Claude Code session (`host`) always does. Either way only with a credential.
    const imageGenTool = (host = false) => createDaemonImageGenTool({ dir, settings: () => store.settings.get(), provider: routedProvider(), models: () => modelCatalog.list(), credentials: (id) => providerService.imageTransport?.(id), subscriptionHeaders: backendHeaders, subscription: subscriptionBackend, implicit: () => imageGenImplicit({ settings: store.settings.get(), host, safeMode, credential: imageCredential() }) })
    const imageProblem = (cfg: Parameters<typeof imageSetupProblem>[0]["settings"]) => imageSetupProblem({ settings: cfg, credentials: (id) => providerService.imageTransport?.(id), subscription: subscriptionBackend() })
    const imageSearchHint = (query: string) => {
      const settings = store.settings.get()
      const cfg = settings.image_generation
      const problem = cfg?.enabled === true ? imageProblem(cfg) : undefined
      return imageGenSearchHint({ query, settings, tierAllows: imageTierAllows(), credential: imageCredential(), ...(problem ? { problem } : {}) })
    }
    const builtinTools = [...BUILTIN_TOOLS, ...keyedTools, diagnosticsTool, questionTool, todoTool, createSkillTool(skills, { docs: `${PROGRAM_NAME} docs skills` }), createRememberTool(memory.propose, memory), createMemoryGraphTool(memory), createToolDefine({ userDir: dir }), workflowStartTool, workflowScriptTool, workflowStatusTool, createSidebarTool(dir, (directory, widgets) => emitGlobal({ type: "sidebar.changed", ...(directory ? { directory } : {}), widgets })), sessionsTool, tellTool, threadsTool, ...BOT_TOOLS, packagesTool, sessionMetaTool, todayTool, blueprintTool, loopTool, worktreeTool, prWatchTool, ...codeGraphTools, lspTool, workflowSaveTool, workflowControlTool, workflowEventsTool, workflowArtifactsTool, aiConfigTool]
    // Extensions tell an override from a clash, and `api.builtinTool` wraps, by these.
    builtinTools.push(createCustomizeUiTool(dir, extensions.reload, emitGlobal))
    builtinTools.push(createExtendTool({ dir, extensions: { reload: extensions.reload, report: extensions.report, routeInput: extensions.routeInput, checkTool: extensionToolCheck(extensions) } }))
    builtinTools.push(createSettingsTool({ settings: () => store.settings.get(), check: (patch) => store.settings.check(patch), models: (patch) => unusableRoles(patch, store.settings.get().models, modelCatalog), imageProblem: (cfg) => imageProblem(cfg), write: settingsWrite }))
    builtinTools.push(createMemoryTool(memory))
    if (!safeMode) builtinTools.push(createNeedsYouTool({ store, mask: (id, text) => secrets.mask(id, text), now: () => clock.now(), changed: (sessionId) => emitGlobal({ type: "session.background.changed", sessionId }) }))
    // `review_config` (pr_review): the PR reviewer's config, `global` or `personal`, never guessed; its modules load on its first call.
    // Listed only while the reviewer is on (the tier permits it and `experimental.pr_review` is set), like the daemon's `pr.review`.
    const prReviewOn = () => featureOn(store.settings.get(), "pr_review", { safeMode }) && effectiveSettings(store.settings.get(), { safeMode }).experimental?.pr_review === true
    builtinTools.push(createReviewConfigTool({ control: lazyReviewConfigControl(dir), enabled: prReviewOn, setup: lazyReviewSetup(dir, memory, (directory) => memorySettings(store.settings.get(), directory).memoryEnabled !== false) }))
    // `pr_review` (pr_review): one PR reviewed now by the daemon's own reviewer (the session's `prReview` port), never by a comment.
    builtinTools.push(createPrReviewTool({ enabled: prReviewOn }))
    // Interactive sessions need a pseudo-terminal: macOS and Linux under Bun, Windows only with MENDCODE_CONPTY=1. Elsewhere the model only sees `shell`.
    if (ptyAvailable()) builtinTools.push(shellSession)
    // Registered wherever they can work; the feature `computer` (off until `/tier computer on`) keeps them out of the model's tool list.
    if (process.platform === "darwin" || process.platform === "linux" || process.platform === "win32" || process.env.MENDCODE_COMPUTER === "1") builtinTools.push(...createComputerTools())
    if (process.env.MENDCODE_BROWSER === "1") builtinTools.push(browserTool)
    if (process.platform !== "win32") builtinTools.push(createUserBrowserTool({ port: userBrowserPort }))
    // An installed extension reconnects as soon as the browser runs: the bridge listens from the start then.
    if (process.platform !== "win32" && browserExtensionOn() && existsSync(path.join(dir, "browser", "installed.json"))) void loadUserBrowser()
    extensions.setBuiltinTools(builtinTools)
    const mainModel = (sessionId: Parameters<typeof store.sessionModel>[0]) => resolveModel({ role: "main", session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionInfo(sessionId)?.directory), catalog: modelCatalog })
    /** The model one turn runs on: its per-turn override (already validated at submit) or the session's. */
    const turnModel = (sessionId: Parameters<typeof store.sessionModel>[0], override?: ModelChoice) => override ? usableEffort(override, modelCatalog) : mainModel(sessionId)
    /** The advisor for a session's main model (docs/advisor.md): undefined without the advisor role, otherwise applied or why not. */
    const advisorFor = (sessionId: Parameters<typeof store.sessionModel>[0]) => advisorStatus({ settings: store.settings.get(), roles: rolesFor(store.settings.get(), store.sessionInfo(sessionId)?.directory), main: mainModel(sessionId), catalog: modelCatalog, safeMode })
    const toolOutputs = createToolOutputs(dir, Date.now, store.writeStoredFile)
    // `/env` credentials for the engines that run their own tools; `engineEnvironment: false` keeps them native-only.
    const credentialsFor = (sessionId: Parameters<typeof store.sessionModel>[0]) => engineEnvironment({ enabled: store.settings.get().engineEnvironment !== false, values: () => secrets.environment?.(sessionId) ?? {} })
    // MCP servers read `${NAME}` from `/env` when they start; a save drops the read configs, so the next start (and a running server whose
    // values changed, at its next use) gets the current ones. Nothing is loaded for it: a manager not yet started only forgets configs.
    mcpCredentials = (directory) => store.environment.directoryValues(directory)
    store.environment.subscribe(() => void mcp.invalidate(undefined).catch(() => undefined))
    // What an engine with its own system prompt (Claude Code, Codex, pi, ACP) is told after it: what MendCode draws and where its
    // docs are. Read on the first such engine's start only (P5). The minimal prompt mode adds nothing to any engine's prompt.
    // An engine with a todo or plan tool of its own (all but pi) is told that its list is pinned too, while `visible_plan` is on.
    const harnessSystem = async (ownPlan = true) => {
      return (root: string) => {
        const mode = createPromptModes(dir).status(root).mode
        if (mode === "minimal") return undefined
        // A custom prompt keeps the short note it always had; the modes that send a rendering text to a native model send the same to an engine.
        const text = `${renderingFor(mode) || renderingText().short}\n\n${selfKnowledgeText()}`
        return ownPlan && featureOn(store.settings.get(), "visible_plan", { safeMode }) ? `${text}\n${visiblePlanText().harness}` : text
      }
    }
    // Claude Code, Codex, pi and ACP agents take the same `<mendcode_memory>` block as a native session, appended once to the system text their process
    // starts with (no prompt, so the choice and its order stay put and their cached prefix holds). Their `memory` tool still searches by prompt.
    const memoryAppender = createMemoryAppender({ block: (input) => memorySelector.block(input), noMemory: (sessionId) => runLimits.get(sessionId)?.noMemory === true, place: placeLine })
    const withMemory = memoryAppender.forSession
    /** The engines that start one process per session and ask for its appended text with the session id (Claude Code, pi, ACP agents). */
    const withMemoryFor = memoryAppender.perSession
    const transcripts = createSessionTranscripts(dir, Date.now, store.writeStoredFile)
    const configured = engineName === "native"
      ? withAcpEngine({
          usesAcp: (sessionId, override) => acpAgents.agentOf(turnModel(sessionId, override).model) !== undefined,
          // Created on the first ACP turn only (P5). The agent's session id is kept per (session, agent) so a restart can resume it.
          acp: async () => {
            const { createAcpEngine } = await import("@mendcode/engine-acp")
            const engine = createAcpEngine({
              agents: acpAgents,
              agentFor: (sessionId, override) => acpAgents.agentOf(turnModel(sessionId, override).model),
              modelFor: (sessionId, override) => acpAgents.modelOf(turnModel(sessionId, override).model),
              onModels: acpAgents.learn,
              effortFor: (sessionId, override) => turnModel(sessionId, override).effort,
              onEfforts: acpAgents.learnEfforts,
              cwdFor: (sessionId) => store.sessionDirectory(sessionId) || cwd,
              environment: credentialsFor,
              appendSystem: withMemoryFor(await harnessSystem()),
              hostServers: (sessionId) => harness.servers(sessionId),
              waitingForMcp: harness.waiting,
              bindings: {
                get: (sessionId, agent) => store.engineBindings.get(sessionId, `acp:${agent}`),
                set: (sessionId, agent, acpSessionId) => store.engineBindings.set(sessionId, `acp:${agent}`, acpSessionId),
              },
              clock,
              readBlob: ref => store.readBlobAsync(ref.sha256),
              ...(process.env.MENDCODE_ACP_TRACE
                ? { trace: (direction: "in" | "out", line: string) => appendFileSync(process.env.MENDCODE_ACP_TRACE!, `${direction} ${line.trimEnd().slice(0, 2000)}\n`) }
                : {}),
            })
            stopAcp = () => engine.stop()
            return engine
          },
          base: createEngineRouter({
          usesClaude: (sessionId, override) => modelEngine(turnModel(sessionId, override), modelCatalog) === "claude",
          // Loaded on the first Claude Code turn only (P5).
          claude: async () => {
            const { createClaudeEngine, claudeCacheEnv, claudeBackgroundEnv, claudeRunLimits, claudeContextArgs } = await import("@mendcode/engine-claude")
            // `claudeContext` (lean when unset): read when each process starts, so a change takes effect with the session's next Claude Code process.
            const lean = () => claudeContextArgs(store.settings.get().claudeContext ?? "lean")
            const harnessText = await harnessSystem()
            const appendSystem = withMemoryFor(harnessText)
            const { claudeBeforeResume, claudeRestore } = await import("./session-import-source")
            const projectsDir = foreignRoot ? path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(foreignRoot, ".claude"), "projects") : ""
            const restore = claudeRestore(store, dir, projectsDir)
            const engine = createClaudeEngine({
              beforeResume: claudeBeforeResume(restore),
              bin: claudeBin,
              // A Read of a picture: its image goes to the blob store, owned by the session, so the call's card shows it.
              storeImage: (bytes, mime, sessionId) => {
                const ref = store.putBlob(bytes, mime)
                store.refBlob(ref, sessionId)
                return ref
              },
              clock,
              cwdFor: (sessionId) => store.sessionDirectory(sessionId) || cwd,
              // MendCode's native tools (code graph, computer use, memory, settings) through the daemon's loopback bridge.
              // A session's run limits reach Claude Code too: no CLAUDE.md, no auto memory, and for a PR review child not the PR checkout's settings.
              sessionArgs: (sessionId) => [...harness.args(sessionId), ...claudeRunLimits(runLimits.get(sessionId)).args, ...lean().args],
              waitingForMcp: harness.waiting,
              subagentContext: (sessionId) => harness.instructions(sessionId),
              oneTree: resultNote,
              overlap,
              // A Grep or a Bash grep/rg for identifiers the code graph knows gets its answer as the call's context (its sub-agents' calls too).
              ...(searchHint ? { searchHint } : {}),
              replyLanguage,
              // Compaction ahead (`compaction.mode`): Claude Code's summary is written in the background and swapped in when it compacts,
              // with the same prompt as a native compaction (COMPACTION.md over the packaged one).
              ahead: { dir: path.join(dir, "claude-ahead"), config: () => store.settings.get().compaction, prompt: (root) => extensions.prompts.read(root).compaction ?? compactionPrompt },
              // Smart mode decides as it does natively: Claude's tool names become the native ones the rules know.
              smart: ({ sessionId, tool, permission, args, cwd: root }) => {
                const record = (args ?? {}) as Record<string, unknown>
                const native = tool === "Edit" || tool === "MultiEdit" ? { name: "edit", args: { path: record.file_path } }
                  : tool === "Write" ? { name: "write", args: { path: record.file_path } }
                  : tool === "NotebookEdit" ? { name: "notebook_edit", args: { path: record.notebook_path } }
                  : tool === "Bash" ? { name: "shell", args: { command: record.command } }
                  : undefined
                if (!native) return undefined
                const settings = store.settings.get()
                const extraRoots = declaredRoots(settings.additionalDirectories, runLimits.get(sessionId)?.addDirs)
                const { decision, reason } = classifySmart({ tool: { name: native.name, permission }, args: native.args, cwd: root, ...(extraRoots.length ? { extraRoots } : {}), ...(settings.permissionAllow ? { allowCommands: settings.permissionAllow } : {}) })
                return { decision, reason }
              },
              ownTools: `mcp__${HOST_MCP_SERVER}__`,
              // The Claude Code process is the session's own: a `mendcode` client run by its tools is agent-origin with this session's mode.
              onProcess: (sessionId, pid) => { const tracked = agentProcesses.agent(pid, sessionId, "engine"); return () => tracked.exited() },
              planApplied: (sessionId, destination) => { const target = agents.planExit?.(sessionId, destination); if (target?.capped && target.profile?.permission === "plan") return false; if (target) agents.select?.(sessionId, target.name) },
              // The same MendCode docs pointer a native session carries: slash commands, the PR reviewer and other MendCode features
              // are found with `mendcode docs --search`, not guessed from the harness's own tools.
              appendSystem,
              // `/fast` reaches Claude Code on the models that have its fast mode; the process starts with it.
              modelFor: (sessionId, override) => {
                const turn = turnModel(sessionId, override)
                const choice = claudeAlias(turn)
                const advisor = claudeAdvisorAlias(advisorFor(sessionId))
                return { ...(fastFor(store.settings.get(), { engine: "claude", id: choice.model }, turn.fast) ? { ...choice, fast: true } : choice), ...(advisor ? { advisor } : {}) }
              },
              bindings: {
                get: (sessionId) => store.engineBindings.get(sessionId, "claude"),
                set: (sessionId, claudeSessionId) => store.engineBindings.set(sessionId, "claude", claudeSessionId),
              },
              onQuota: emitGlobal,
              notify,
              onBackground: engineBackground,
              // Why a session's Claude Code process ended: the trail for a background agent that stopped with it.
              onClose: (sessionId, reason, background) => logLine(`[CLAUDE]: ${sessionId} process ended: ${reason}${background ? `; ${background} background task${background === 1 ? "" : "s"} ended with it` : ""}`),
              onAgentEvent: engineAgentEvent,
              safetyPrompts: () => store.settings.get().engineSafetyPrompts,
              // `claudeCacheTtl` (opt-in): a `promptCacheTtl` of 1h is handed to the next Claude Code process as its documented variables.
              // The Agent tool's sub-agents: the `subagent` role when it is a Claude model, else Sonnet under Opus (`cheap_subagents`).
              env: (sessionId, model) => {
                const settings = store.settings.get()
                const subagent = claudeSubagentEnv({ model: model.model, subagent: rolesFor(settings, store.sessionDirectory(sessionId) || cwd).subagent, cheap: featureOn(settings, "cheap_subagents", { safeMode }), inherited: process.env.CLAUDE_CODE_SUBAGENT_MODEL })
                const cache = claudeCacheEnv(settings)
                const limited = claudeRunLimits(runLimits.get(sessionId)).env
                const leanEnv = lean().env
                // Claude Code's background Bash is not cut by default: its cap follows `processLimits.lifetimeMinutes` (none unset), unless the user's own environment sets one.
                const background = claudeBackgroundEnv({ lifetimeMinutes: settings.processLimits?.lifetimeMinutes, inherited: process.env.BASH_MAX_TIMEOUT_MS })
                return { ...cache, ...subagent, ...limited, ...leanEnv, ...background }
              },
              compactPolicy: (sessionId, model, reportedWindow, context) => {
                const settings = store.settings.get()
                return claudeCompactPolicy({ model: model.model, settings, on: featureOn(settings, "claude_compact", { safeMode }), sessionWindow: readContextWindow(store.meta, sessionId), reportedWindow, context })
              },
              lastContext: (sessionId) => lastMeasuredContext(store, sessionId),
              environment: credentialsFor,
              // An `/env` save reaches a running Claude Code's next Bash command. Its private updates folder is in the user's temporary
              // folder, one per data directory (never in a copy of the data directory); the next daemon empties what a crash left there.
              onEnvironmentChange: (listener) => store.environment.subscribe(listener),
              environmentDir: path.join(tmpdir(), `mendcode-claude-env-${Bun.hash(dir).toString(36)}`),
              readBlob: ref => store.readBlobAsync(ref.sha256),
              ...(process.env.MENDCODE_CLAUDE_TRACE
                ? { trace: (direction: "in" | "out", line: string) => appendFileSync(process.env.MENDCODE_CLAUDE_TRACE!, `${direction} ${line.trimEnd().slice(0, 2000)}\n`) }
                : {}),
            })
            stopClaude = () => engine.stop()
            return engine
          },
          primary: createNativeEngine({
          compound,
          ...(process.env.MENDCODE_DEBUG_PROMPT_PREFIX === "1" ? { promptPrefixTrace: logLine } : {}),
          reasoning,
          beforeModel: (request) => budget.guard(request),
          onMissingUsage: () => budget.record(),
          trace,
          provider: routedProvider({
            onResponseHeaders: (headers) => {
              const quota = chatgptQuota(headers, clock.now())
              if (quota) emitGlobal(quota)
            },
          }),
          tools: builtinTools.map((tool) => tool.name !== "webfetch" ? tool : { ...tool, execute: (args, context) => tool.execute(args, { ...context, ...(featureOn(extractionSettings(), "webfetch_modes", { safeMode }) ? { webfetchResources: createWebfetchResources(path.join(dir, "fetch")) } : {}) }) }),
          hooks: extensions.hooks,
          // The model sees ‹secret:N› markers only; tools get the value just before they run (docs/secrets.md).
          secrets,
          history: {
            // Decoded in slices: a history of several MB is tens of milliseconds of parsing, and the terminal may share this thread.
            load: async (sessionId) => {
              const messages = await store.engineMessages.loadSliced(sessionId, "native", breathe) as ModelMessage[]
              return messages.length ? messages : undefined
            },
            save: async (sessionId, messages) => store.engineMessages.save(sessionId, "native", messages),
            replace: async (sessionId, messages) => store.engineMessages.replace(sessionId, "native", messages),
          },
          // COMPACTION.md (project over user) replaces the packaged compaction prompt.
          compactionPrompt: (root) => extensions.prompts.read(root).compaction ?? compactionPrompt,
          continuationPrompt,
          background,
          interactive,
          continuity,
          workflows,
          peers,
          huddle,
          threads,
          packages,
          sessionMeta,
          recall,
          computer,
          browser,
          loops,
          bot,
          today,
          blueprint,
          loopRun,
          // Smart-mode reads of what this session's prompt was built from: the folders of the skills it may load and its instruction files, as the system prompt finds them.
          instructionRoots: (sessionId, root) => {
            const limits = runLimits.get(sessionId)
            return {
              dirs: limits?.excludeTools?.includes("skill") ? [] : skills.modelSkills(root).map((skill) => skill.dir),
              files: limits?.noContextFiles === true ? [] : instructionsFor.files(root),
            }
          },
          worktrees,
          prWatch,
          prReview,
          review,
          aiConfig,
          inlineShell,
          goals,
          // "Approve for this session" grants are shared with the daemon (permissions.list / permissions.revoke).
          grants,
          authorityAnchors: (sessionId) => store.permissionRecords.authorityAnchors(sessionId),
          // `smart` mode: extra allow-listed commands from settings; the reviewer runs only when the permissionReviewer role is set (off by default).
          permissionAllow: () => store.settings.get().permissionAllow,
          smartSandboxTrust: () => store.settings.get().smartSandboxTrust,
          // The tier's effects (tools of a feature that is off, flags a feature carries) are applied here, never stored.
          permissionPolicy: () => effectiveSettings(store.settings.get(), { safeMode }),
          memoryAlways: () => emitGlobal({ type: "settings.changed", settings: store.settings.set({ memoryRequireApproval: false }) }),
          memorySettings: (sessionId) => memorySettings(store.settings.get(), store.sessionDirectory(sessionId)),
          permissionReviewer: createPermissionReviewer({
            complete: async ({ sessionId, ...request }) => {
              const model = request.model?.model ?? modelCatalog.defaults.model
              await budget.guard({ model, signal: request.signal })
              let usage: import("./budgets").BudgetUsage | undefined
              try {
                const answer = await completeWithUsage(request)
                usage = answer.usage
                budget.record(answer.usage)
                return answer.text
              } catch (error) { budget.record(); throw error }
              finally { auxiliary.record({ role: "permissionReviewer", sessionId }, usage, model) }
            },
            modelFor: (sessionId) => {
              const settings = store.settings.get()
              const choice = rolesFor(settings, store.sessionInfo(sessionId)?.directory)[settings.permissionReviewerRole ?? "permissionReviewer"]
              return choice && !invalidChoice(choice, modelCatalog, "permissionReviewer") ? choice : undefined
            },
          }),
          // A virtual model (`api.registerVirtualModel`) is answered here with the real model its route picks for this call.
          modelFor: (sessionId, role) => {
            const choice = tasks.isChild(sessionId) && store.sessionModel(sessionId) ? usableEffort(store.sessionModel(sessionId)!, modelCatalog) : resolveModel({ role, session: store.sessionModel(sessionId), roles: rolesFor(store.settings.get(), store.sessionInfo(sessionId)?.directory), catalog: modelCatalog })
            return choice.model.startsWith("virtual:") ? usableEffort(extensions.routeModel(choice, { sessionId, cwd: store.sessionDirectory(sessionId) ?? "", role }, modelCatalog.list()), modelCatalog) : choice
          },
          // A session moved to Claude Code or an ACP agent mid-turn (`/model`, a new default) finishes the turn here on its model.
          foreignModel: (model) => foreignEngine(model, modelCatalog),
          // The advisor role's model behind the `advisor` tool and checkpoints; its usage arrives as the turn's usage events.
          advisor: createAdvisorHost({
            status: advisorFor,
            settings: () => store.settings.get(),
            guard: (request) => budget.guard(request),
            acceptsImages: (model) => imageRefusal(model, modelCatalog) === undefined,
            // A Claude Code advisor answers through one headless `claude -p` on the user's Claude login (advisor-claude.ts).
            claude: {
              isClaude: (model) => modelEngine(model, modelCatalog) === "claude",
              complete: async (request) => {
                try {
                  const answer = await runClaudeAdvisor({ bin: claudeBin, cwd: quotaProbeDir(dir), ...request })
                  budget.record(answer.usage)
                  return answer
                } catch (error) { budget.record(); throw error }
              },
            },
            complete: async (request) => {
              try {
                const answer = await completeWithUsage(request)
                budget.record(answer.usage)
                return { text: answer.text, ...(answer.usage ? { usage: answer.usage } : {}) }
              } catch (error) { budget.record(); throw error }
            },
          }),
          subagents: true,
          tasks,
          // Custom agents (`agents/*.md`): the session's selected one and the sub-agents `task` can name; their model is checked against the catalog's efforts.
          agents,
          plans,
          agentModel: (choice) => usableEffort(choice, modelCatalog),
          // `promptCache` setting: legacy (unset), off or smart (docs/prompt-cache.md).
          promptCache: () => store.settings.get().promptCache,
          // Feature `message_threads` (docs/message-threads.md): not ZDR eligible, so `zeroDataRetention` keeps it off.
          messageThreads: () => { const settings = store.settings.get(); return !settings.zeroDataRetention && featureOn(settings, "message_threads", { safeMode }) },
          cacheTtl: cacheTtl.ttlFor,
          shell: (sessionId) => shellFor(store.settings.get(), sessionId ? store.sessionDirectory(sessionId) : undefined),
          // `shellEnvironment`, `shellCommandPrefix`, `loginShell` and `web` settings (docs/resources-config.md): read per call, so a change applies to the next command.
          shellSettings: () => {
            const settings = store.settings.get()
            return { environment: settings.shellEnvironment, policy: { prefix: settings.shellCommandPrefix, login: settings.loginShell }, dataDir: path.resolve(dir) }
          },
          web: () => store.settings.get().web,
          sessionRules,
          // OS sandbox (`sandbox` setting): off unless the user turned it on with /sandbox.
          // Declared extra directories (`additionalDirectories`, `--add-dir`) are writable too, so approving a command there is not defeated by the sandbox.
          sandbox: sessionSandbox,
          toolOutput: () => toolOutputSettings(store.settings.get(), safeMode),
          saveToolOutput: toolOutputs.save,
          cacheConfig: (sessionId) => cacheConfigFor(store.settings.get(), store.sessionDirectory(sessionId) ?? process.cwd()),
          toolSearchHint: imageSearchHint,
          projectTools: async (root, sessionId, scope) => {
            const image = imageGenTool(scope?.host === true)
            const mcpOn = mcpAllowed()
            return [...(image ? [image] : []), ...(mcpOn ? await import("../../mcp/src/tools").then(({ mcpTools }) => mcpTools(mcp, root)).catch(() => []) : []), ...(mcpOn ? await import("../../mcp/src/resource-tools").then(({ mcpResourceTools }) => mcpResourceTools({ manager: mcp, directory: root })).catch(() => []) : []), ...(safeMode ? [] : await customTools.tools(root).catch(() => [])), ...(await extensions.tools(root, sessionId).catch(() => []))]
          },
          afterWrite,
          lateWriteNotes: afterWrite.late,
          // Feature `syntax_check` (docs/syntax-check.md): on in every tier; `/tier syntax_check off` turns it off.
          syntaxCheck: () => featureOn(store.settings.get(), "syntax_check", { safeMode }),
          oneTree: resultNote,
          overlap,
          // A `grep` or a shell grep/rg for identifiers the code graph knows carries its answer above the search's own output.
          ...(searchHint ? { searchHint } : {}),
          // The subscription backend runs web search itself: no API key, no local process. MENDCODE_WEB_SEARCH=0 turns it off.
          // Pictures go through `image_gen`, found with `tool_search`, in every tier: the provider-run tool added about 300 tokens to each request.
          // The provider-run web search is offered only when no `websearch` tool is registered: the model needs one way to search, and the hosted one has been failing.
          hostedTools: () => [...(process.env.MENDCODE_WEB_SEARCH === "0" || keyedTools.length ? [] : (["web_search"] as const)), ...(hostedImageNeeded({ settings: store.settings.get(), credential: imageCredential(), problem: imageProblem }) ? (["image_generation"] as const) : [])],
          blobPath: (ref) => store.blobPath(ref.sha256),
          // Env wins for testing; then the model's `modelContext.compactAt`; then the user's setting; otherwise the engine default.
          compactAtTokens: (_sessionId, model) => {
            const settings = store.settings.get()
            return globalTrigger(settings, process.env, modelContextOf(settings, model ? findModel(modelCatalog.list(), model) : undefined)?.compactAt).tokens
          },
          compaction: () => store.settings.get().compaction,
          compactionAhead,
          transcript: (input) => transcripts.save(input),
          pause: breathe,
          readStoredFile: store.readStoredFileAsync,
          contextWindowFor: (sessionId) => modelCatalog.list().find((model) => model.id === mainModel(sessionId).model)?.contextWindow,
          defaultContextWindow: () => store.settings.get().defaultContextWindow,
          contextWindowOverrideFor: (sessionId, model) => windowOverride({ meta: store.meta, sessionId, model: model ? findModel(modelCatalog.list(), model) : undefined, settings: store.settings.get() })?.tokens,
          cwdFor: (sessionId) => store.sessionDirectoryHuddle(sessionId)?.directory || cwd,
          // `read` and `@file` load nearby instructions by the same rules (names, root markers, includes) as the system prompt.
          instructions: instructionControls(() => store.settings.get()),
          modelImage: (ref) => store.modelImage(ref, async bytes => (await import("@mendcode/tools/image-downscale")).modelWebp(bytes)),
          blobReadSize: store.blobReadSize,
          readBlob: ref => store.readBlobAsync(ref.sha256),
          // Tool images (screenshots): bytes go to the blob store, history keeps the ref, and the session owns it so cleaning keeps it.
          storeBlob: async (bytes, mime, sessionId) => {
            const ref = store.putBlob(bytes, mime)
            store.refBlob(ref, sessionId)
            return ref
          },
          runLimits: (sessionId) => runLimits.get(sessionId),
          replyLanguage,
          hiddenTools: (directory) => (prReviewOn() ? graphToolsHidden(directory) : [...graphToolsHidden(directory), "review_config", "pr_review"]),
          system: (root, context) => {
            const limits = context ? runLimits.get(context.sessionId) : undefined
            return systemWithLimits(joinSystemParts(systemParts(root, limits?.noMemory ? "" : memoryFor(root, context), extensions.prompts, context ? mainModel(context.sessionId).model : undefined, limits?.noContextFiles !== true, !limits?.excludeTools?.includes("skill"), context?.tools, context?.sessionId)), limits)
          },
          systemParts: (root, context) => {
            const limits = context ? runLimits.get(context.sessionId) : undefined
            const parts = systemParts(root, limits?.noMemory ? "" : memoryFor(root, context), extensions.prompts, context ? mainModel(context.sessionId).model : undefined, limits?.noContextFiles !== true, !limits?.excludeTools?.includes("skill"), context?.tools, context?.sessionId)
            return limits?.systemPrompt !== undefined || limits?.appendSystemPrompt ? [{ id: "run", label: "scripted run prompt", text: systemWithLimits(joinSystemParts(parts), limits) }] : parts
          },
        }),
        }),
        })
      : engineName === "codex"
      ? codex!.createCodexEngine({
          get fast() { return fastFor(store.settings.get(), { engine: "codex", id: codex!.CODEX_MODEL }) },
          cwd,
          clock,
          replyLanguage,
          bindings: {
            get: (sessionId) => store.engineBindings.get(sessionId, "codex"),
            set: (sessionId, threadId) => store.engineBindings.set(sessionId, "codex", threadId),
          },
          onQuota: emitGlobal,
          ...(process.env.MENDCODE_CODEX_TRACE
            ? { trace: (direction, line) => appendFileSync(process.env.MENDCODE_CODEX_TRACE!, `${direction} ${line.trimEnd().slice(0, 2000)}\n`) }
            : {}),
        })
      : createFauxEngine!({ clock })
    if (engineName !== "native") return configured
    // pi is created on the first turn of a session on a pi model (P5); its version, read then, decides which of its events to rely on.
    let piCapabilitiesNow = piCapabilities(undefined)
    const withCodex = withCodexEngine({
      base: configured,
      usesCodex: (sessionId, override) => modelEngine(turnModel(sessionId, override), modelCatalog) === "codex",
      create: async (turn) => {
        const { createCodexEngine } = await import("@mendcode/engine-codex")
        const model = turnModel(turn.sessionId, turn.selection?.model)
        // MendCode's native tools (code graph, computer use, image_gen, memory, settings) through the daemon's loopback bridge, as
        // Claude Code gets them (`harness_tools`); the process is this turn's, so the bridge's port and bearer are always current.
        // Their instructions come in every prompt mode, as Claude Code's server instructions do; minimal still drops `appendSystem`.
        const hostServers = harness.servers(turn.sessionId)
        const hostInstructions = hostServers.length ? await harness.instructions(turn.sessionId, "codex") : undefined
        return createCodexEngine({
          cwd: store.sessionDirectory(turn.sessionId) || cwd, clock, model: model.model.slice("codex:".length), ...(model.effort ? { effort: model.effort } : {}), ...(fastFor(store.settings.get(), { engine: "codex", id: model.model }, model.fast) ? { fast: true } : {}),
          bindings: { get: (id) => store.engineBindings.get(id, "codex"), set: (id, thread) => store.engineBindings.set(id, "codex", thread) },
          onQuota: emitGlobal,
          environment: credentialsFor(turn.sessionId),
          // A PR review child or fix session: none of the checkout's AGENTS.md, `.codex/` config, hooks, rules or skills; a review child neither memories nor skills.
          runLimits: runLimits.get(turn.sessionId),
          replyLanguage,
          appendSystem: withMemory(await harnessSystem(), turn.sessionId),
          ...(hostServers.length ? { hostServers, hostInstructions, waitingForMcp: harness.waiting } : {}),
          storeImage: async (bytes, mime, sessionId) => {
            const ref = store.putBlob(bytes, mime)
            store.refBlob(ref, sessionId)
            return ref
          },
        })
      },
    })
    // A run that limits the model's tools (`--tools`, `--exclude-tools`, `--offline`) fails on an engine that would ignore them.
    return withRunLimitGuard({ limits: (sessionId) => runLimits.get(sessionId), route: (sessionId, override) => {
      const model = turnModel(sessionId, override).model
      return { model, engine: foreignEngine(model, modelCatalog) }
    }, base: withPiEngine({
      base: withCodex,
      usesPi: (sessionId, override) => piEnabled() && modelEngine(turnModel(sessionId, override), modelCatalog) === "pi",
      pi: async (sessionId) => {
        const { createPiEngine } = await import("@mendcode/engine-pi")
        const resolved = piConfig.resolved()
        const sandbox = sessionSandbox({ sessionId, cwd: store.sessionDirectory(sessionId) || cwd })
        const probe = await probePi({ command: resolved.command, env: resolved.env, ...(sandbox ? { sandbox } : {}) })
        if (!probe.ok) throw new Error(`pi --version did not answer; check the sandbox, install pi or set "command" in pi.json`)
        piCapabilitiesNow = probe.capabilities
        const engine = createPiEngine({
          config: piConfig,
          modelFor: (sessionId, override) => turnModel(sessionId, override),
          cwdFor: (sessionId) => store.sessionDirectory(sessionId) || cwd,
          environment: credentialsFor,
          // pi has no todo or plan tool of its own: it is not told of a pinned list.
          appendSystem: withMemoryFor(await harnessSystem(false)),
          // MendCode's native tools (code graph, memory, settings...) as Claude Code and Codex get them (`harness_tools`): pi has no MCP client,
          // so a bridge extension registers them from the same loopback server; their instructions join the appended prompt.
          host: async (sessionId) => {
            const [server] = harness.servers(sessionId)
            const token = /^Bearer (.+)$/.exec(server?.headers.find((header) => header.name === "Authorization")?.value ?? "")?.[1]
            return server && token ? { url: server.url, token, instructions: await harness.instructions(sessionId, "pi") } : undefined
          },
          replyLanguage,
          projectTrusted: (root) => (store.settings.get().trustedToolDirs ?? []).some((entry) => canonicalDir(entry) === canonicalDir(root)),
          sandbox: sessionSandbox,
          permissionFor: (sessionId) => store.permissionModeOf(sessionId),
          smartBash: ({ sessionId, cwd: root, args }) => {
            const settings = store.settings.get()
            return classifySmart({ tool: { name: "shell", permission: "execute" }, args, cwd: root, extraRoots: declaredRoots(settings.additionalDirectories, runLimits.get(sessionId)?.addDirs), ...(settings.permissionAllow ? { allowCommands: settings.permissionAllow } : {}) }).decision
          },
          capabilities: () => {
            const current = piConfig.resolved()
            // Capability evidence belongs to the probed executable/environment, never a replacement from pi.json.
            return current.command === resolved.command && JSON.stringify(current.env) === JSON.stringify(resolved.env) ? piCapabilitiesNow : piCapabilities(undefined)
          },
          bindings: {
            get: (sessionId) => store.engineBindings.get(sessionId, "pi"),
            set: (sessionId, sessionFile) => store.engineBindings.set(sessionId, "pi", sessionFile),
          },
          clock,
          readBlob: ref => store.readBlobAsync(ref.sha256),
          ...(process.env.MENDCODE_PI_TRACE
            ? { trace: (direction: "in" | "out", line: string) => appendFileSync(process.env.MENDCODE_PI_TRACE!, `${direction} ${line.trimEnd().slice(0, 2000)}\n`) }
            : {}),
        })
        stopPi = () => engine.stop()
        return engine
      },
    }) })
  },
  clock: realClock,
  buildId: computeBuildId(),
  info: {
    engine: engineName,
    ...(engineName === "native" ? { model: NATIVE_DEFAULTS.model, effort: NATIVE_DEFAULTS.effort } : {}),
    ...(engineName === "native"
      ? {
          login: async () => {
            try {
              const owned = providerAuth.chatgpt.status()
              if (owned.error) return { ok: false, message: owned.error }
              // An expired access token is renewed on the next request with the refresh token, so the login still counts.
              const usable = owned.state === "authorized" || owned.state === "expired" && owned.refreshTokenPresent
              if (owned.source === "v2") return { ok: usable, ...(!usable ? { message: `ChatGPT login ${owned.state}` } : {}) }
              if (ownLoginsOnly()) return { ok: false, message: NO_OWN_CHATGPT }
              await codexSubscriptionHeaders()()
              return { ok: true }
            } catch (error) {
              return { ok: false, message: error instanceof Error ? error.message : String(error) }
            }
          },
        }
      : {}),
    // What the setup says about Claude Code and Codex; their own status commands, never their credential files.
    harnesses: async () => Promise.all([
      claudeStatus({ bin: claudeBin }),
      codexStatus({ bin: process.env.MENDCODE_CODEX_BIN || "codex" }),
    ]),
  },
  mcp,
  lsp,
  lspInstall: async ({ server, cwd }) => (await import("../../lsp/src/bootstrap")).installLspServer({ id: server, cwd, cacheDir: path.join(dir, "lsp") }),
  formatter,
  models: modelCatalog,
  ...(engineName === "native" ? { providers: providerService, providerAuth } : {}),
  ...(engineName === "native" ? { claudeComplete: (request: { system: string; prompt: string; signal: AbortSignal; model: import("@mendcode/protocol").ModelChoice }) => runClaudeAdvisor({ bin: claudeBin, cwd: quotaProbeDir(dir), ...request }) } : {}),
  ...(engineName === "native" ? { dream: { complete: dreamComplete }, complete, setupComplete: completeWithUsage,
    extractMemory: async (job, signal, onUsage, saved) => {
      const fullMemory = fullMemoryTier(extractionSettings())
      const result = await dreamComplete(memoryExtractionPrompt(wellFormed(job.text), fullMemory, saved), signal, resolveModel({ role: "memoryExtractor", roles: rolesFor(extractionSettings(), job.directory), catalog: modelCatalog }))
      if (typeof result !== "string" && result.usage) onUsage?.(result.usage)
      const text = typeof result === "string" ? result : result.text
      const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""))
      if (!Array.isArray(parsed.memories) || parsed.memories.length > 20) throw new Error("Invalid extraction result")
      return parsed.memories.map((entry: unknown) => {
        if (typeof entry !== "object" || !entry) throw new Error("Invalid extracted memory")
        const memory = entry as Record<string, unknown>
        if (!["project", "user"].includes(String(memory.scope)) || typeof memory.text !== "string" || !memory.text.trim() || memory.text.length > 2_000 || typeof memory.category !== "string") throw new Error("Invalid extracted memory")
        // Scores (full tier prompt) only tighten what nightly consolidation does; an unreadable one is left out and the gates' defaults apply.
        const score = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1 ? value : undefined
        const [confidence, durability, changeRisk] = [score(memory.confidence), score(memory.durability), score(memory.changeRisk)]
        const sensitivity = memory.sensitivity === "low" || memory.sensitivity === "medium" || memory.sensitivity === "high" ? memory.sensitivity : undefined
        const details = { ...(confidence !== undefined ? { confidence } : {}), ...(durability !== undefined ? { durability } : {}), ...(changeRisk !== undefined ? { changeRisk } : {}), ...(sensitivity ? { sensitivity } : {}) }
        return { scope: memory.scope as "project" | "user", text: memory.text, category: memory.category, ...(typeof memory.quote === "string" ? { quote: memory.quote } : {}), ...(Object.keys(details).length ? { details } : {}) }
      })
    },
  } : {}),
  usageProfile: () => readUsageProfile(),
  listPrice: (provider, model) => {
    // A subscription's work is priced at its vendor's API price: models.dev lists the API, not the plan.
    const cost = modelsDev.facts(LIST_PRICE_VENDOR[provider] ?? provider, model)?.cost
    return cost ? { input: cost.input, output: cost.output, cacheRead: cost.cache_read, cacheWrite: cost.cache_write } : undefined
  },
  // A daemon a terminal started detached leaves once nothing needs it; the user service and a foreground `daemon run` stay.
  ...(hosting.active || process.stdout.isTTY || runsAsUserService(process.env) ? {} : { idleExitMs: DETACHED_IDLE_EXIT_MS }),
  onSessionRemoved: (sessionId) => forgetOneTree?.(sessionId),
  onShutdown: () => {
    stopClaude?.()
    stopAcp?.()
    stopPi?.()
    userBrowser?.stop()
    stopModels()
    void Promise.allSettled([mcp.stop(), lsp.stop(), formatter.stop()]).finally(() => hosting.active ? hosting.onStopped?.() : process.exit(0))
  },
}).catch((error: unknown) => {
  // The store may be closed already, and a terminal that hosted this start lives on.
  stopModels()
  // A detached daemon's stderr goes nowhere: why it could not start (the data directory held by another process, a broken
  // store) is left where the terminal that started it reads it (launcher.ts `startFailureDetail`).
  if (!hosting.active) recordStartFailure(dir, error)
  throw error
})
daemonReady = daemon
// A host owns the terminal and the signals; only a process that is the daemon prints the ready line and exits on SIGINT/SIGTERM.
if (!hosting.active) process.stdout.write(`${JSON.stringify({ ready: true, pid: process.pid, socketPath, transport: daemon.localEndpoint ? "tcp" : "unix", engine: engineName })}\n`)

for (const signal of hosting.active ? [] : ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // MCP children (and their process groups), Claude Code, ACP agent and pi processes never outlive the daemon.
    stopClaude?.()
    stopAcp?.()
    stopPi?.()
    userBrowser?.stop()
    stopModels()
    void Promise.allSettled([daemon.stop(), mcp.stop(), lsp.stop(), formatter.stop()]).then(() => process.exit(0))
  })
}

/** Stops the daemon and every child it started: MCP servers and their process groups, language servers, formatters, Claude Code, ACP agent and pi engines. */
export async function stopDaemon() {
  stopClaude?.()
  stopAcp?.()
  stopPi?.()
  userBrowser?.stop()
  stopModels()
  await Promise.allSettled([daemon.stop(), mcp.stop(), lsp.stop(), formatter.stop()])
}
