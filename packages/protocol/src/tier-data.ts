/**
 * The feature manifest and the `tier` setting (docs/tiers.md). Data and pure functions only, no imports, so the
 * daemon, the thin terminal client and tests share one declaration.
 *
 * One `tier` (minimalist, balanced, full) selects a bundle of switches that already exist; it gives them no new meaning.
 * Setup presets (`minimal`, `full`), TUI density and prompt modes keep their own names and values. A tier only picks
 * which of them to set (TIER_BUNDLES, applied once by `/tier`) and which feature modules are on (FEATURES, live).
 * Every feature stays individually switchable: `features.<id>` beats the tier.
 */

export const TIERS = ["minimalist", "balanced", "full"] as const
export type Tier = (typeof TIERS)[number]
const RANK: Readonly<Record<Tier, number>> = { minimalist: 0, balanced: 1, full: 2 }

/** True when `tier` includes something that belongs to `needs`. No tier set means no gating: everything behaves as before tiers existed. */
export const tierIncludes = (tier: Tier | undefined, needs: Tier) => tier === undefined || RANK[tier] >= RANK[needs]

export const FEATURE_IDS = ["slash_menu", "extensions", "profiles", "profile_tools", "hooks", "mcp", "codegraph", "subagents", "script_workflows", "jev", "pets", "pet_generator", "voice", "computer", "browser", "browser_extension", "huddle", "code_mode", "snip", "worktree_tool", "usage_resume", "threads", "pr_watch", "pr_review", "output_filters", "forecast", "pi", "thread_mcp", "codex_engine", "acp_registry", "storage_compact", "review_order", "session_meta", "fanout", "limit_checkpoint", "graph_context", "handoff", "instruction_includes", "profile_capabilities", "caveman", "webfetch_modes", "tool_discovery", "official_profiles", "orchestration_receipts", "autoresearch", "web_routing", "panel", "panel_orbit", "panel_models", "file_viewer", "memory_ux", "single_process", "lean_tools", "aux_tools", "harness_tools", "plan_tools", "find_tools", "ui_tool", "orientation", "git_hub", "git_actions", "quota_refresh", "idle_compact", "wait_cache", "compact_notice", "backlog", "task_worktree", "task_fork", "task_bare", "cheap_subagents", "claude_compact", "cache_countdown", "one_tree", "overlap_notes", "load_watch", "syntax_check", "advisor", "visible_plan", "graph_autopilot", "memory_auto", "resume_context", "plan_files", "message_threads", "whats_new", "image_default", "emoji_shortcodes", "custom_emoji", "quick_replies", "blueprints"] as const
export type FeatureId = (typeof FEATURE_IDS)[number]

/** The release channel of the running binary (`channelOfVersion` in @mendcode/upgrade/releases; `local` is a build with no release tag). */
export type BuildChannel = "stable" | "beta" | "nightly" | "dev" | "local"
let builtChannel: BuildChannel | undefined
/**
 * Told once at startup by the program that knows its own version (the terminal, the daemon). Features with `channels` are on by default
 * only in those channels; a process that never said (a library user, a test) is in no channel, so they stay off there.
 */
export function setBuildChannel(channel: BuildChannel | undefined): void { builtChannel = channel }
export const buildChannel = (): BuildChannel | undefined => builtChannel

/** Where a feature costs the user: tokens on every request (tools, prompt), screen chrome, or a model call of its own. */
export type FeatureCost = "tools" | "prompt" | "chrome" | "calls"
export type FeatureSpec = {
  label: string
  /** The lowest tier that includes it. */
  tier: Tier
  /**
   * `tier`: on when the tier includes it. `permit`: the tier only allows it, its own switch (named in `own`) must also be on,
   * so nothing risky turns itself on. `kernel`: not tier-gated, only safe mode turns it off.
   */
  mode: "tier" | "permit" | "kernel"
  cost: readonly FeatureCost[]
  /** State when no tier is set (today's default); for `permit` it is "allowed". */
  legacy: boolean
  /** On only when the user switched it on (`/tier <id> on`, i.e. `features.<id>: true`): no tier turns it on. Without a tier it keeps `legacy`. */
  optIn?: true
  /** The existing switch that also controls it. */
  own: string
  /** The release channels where the tier turns it on by default; in the others it is off until `features.<id>: true`. Absent: every channel. */
  channels?: readonly BuildChannel[]
  /** Built-in tool names (`*` globs) that stay out of the model's tool list while the feature is off. */
  tools?: readonly string[]
  /** The `experimental` flag that carries it. */
  flag?: string
  /**
   * For a `permit` feature with a `flag`: the lowest tier whose default turns that flag on, when the user has not set it. What the user wrote
   * (`/experimental <flag> on|off`) always wins, and the feature must be allowed by the tier too. Seen through `effectiveSettings`.
   */
  flagOnFrom?: Tier
  experimental?: true
  /** Safe mode (`--safe-mode`) turns it off. */
  safe?: true
  /** Settings forced while it is off, only where the setting exists: `undefined` removes the key, an object merges. */
  off?: Readonly<Record<string, unknown>>
  doc: string
}

export const FEATURES: Readonly<Record<FeatureId, FeatureSpec>> = {
  slash_menu: { label: "Slash menu layouts", tier: "minimalist", mode: "kernel", cost: ["chrome"], legacy: true, own: "/customize · slashMenu · slashCommands (minimalist lists 21 commands, flat)", safe: true, doc: "docs/customize.md" },
  panel: { label: "Session panel cards", tier: "balanced", mode: "permit", cost: ["chrome"], legacy: true, own: "/panel", doc: "docs/sidebar.md" },
  panel_orbit: { label: "Session galaxy", tier: "full", mode: "permit", cost: ["chrome"], legacy: true, own: "/panel galaxy", doc: "docs/sidebar.md" },
  panel_models: { label: "Panel model tokens", tier: "balanced", mode: "permit", cost: ["chrome"], legacy: true, own: "/panel ledger", doc: "docs/sidebar.md" },
  // A click on a path opens the file in the right slot (a page on a narrow terminal). Off with no tier and in minimalist, where a click leaves the path to the terminal's own link; `pathClick: panel` turns it on anywhere.
  file_viewer: { label: "File viewer (click a path)", tier: "balanced", mode: "tier", cost: ["chrome"], legacy: false, own: "/customize · pathClick · /open", doc: "docs/file-viewer.md" },
  // /git: tabs for Changes, Commit and Worktrees, and a local commit of the files you tick. Nothing leaves the machine. Off with no tier and in minimalist, where /changes and /worktrees are the pages they were.
  git_hub: { label: "Git page (review, commit, worktrees)", tier: "balanced", mode: "tier", cost: ["chrome"], legacy: false, own: "/git · git.defaultTab", doc: "docs/git.md" },
  // Push, "publish to GitHub (private)" and "create pull request" from the Git page, and its PR tab: they reach the network through the user's own git and gh logins. Allowed from balanced, where `experimental.git_actions` must also be on; full turns that switch on by default (`flagOnFrom`), since every push and pull request still shows its exact command on a card and waits for Enter. No tool, no prompt text, no tokens.
  git_actions: { label: "Git page push and pull request", tier: "balanced", mode: "permit", cost: [], legacy: true, own: "experimental.git_actions", flag: "git_actions", flagOnFrom: "full", doc: "docs/git.md" },
  memory_ux: { label: "Memory consent and management", tier: "minimalist", mode: "kernel", cost: [], legacy: true, own: "memoryEnabled · memoryRequireApproval · /memory", safe: true, doc: "docs/memory.md" },
  // Not a feature that turns on or off: the setting every tier has, with the value the minimalist bundle picks.
  single_process: { label: "One process per terminal (solo)", tier: "minimalist", mode: "kernel", cost: [], legacy: true, own: "/customize · processMode · --process (auto in every tier: one process while one terminal is open, less RAM; a second client moves the daemon to its own process; solo keeps it in the terminal; daemon keeps the separate process)", safe: true, doc: "docs/design/memory-single-process.md" },
  official_profiles: { label: "Official profile kit", tier: "balanced", mode: "permit", cost: [], legacy: true, own: "Explicit local catalog install", doc: "docs/profiles.md" },
  orchestration_receipts: { label: "Durable orchestration receipts", tier: "minimalist", mode: "kernel", cost: [], legacy: true, own: "clientRequestId on thread mutations", safe: true, doc: "docs/thread-mcp.md" },
  autoresearch: { label: "Metric experiments", tier: "full", mode: "permit", cost: [], legacy: true, own: "On-demand metric-experiment skill", doc: "docs/loops.md" },
  web_routing: { label: "Explicit web routes", tier: "balanced", mode: "permit", cost: [], legacy: true, own: "On-demand explicit-web skill", doc: "docs/tools-web.md" },
  review_order: { label: "Suggested review order", tier: "balanced", mode: "tier", cost: [], legacy: true, own: "/changes · o preview · O apply", doc: "docs/changes.md" },
  // Calls: a session summary, only for `session.inspect` with `summary: true` from a local terminal, once per change of the session.
  session_meta: { label: "Session lifecycle", tier: "balanced", mode: "tier", cost: ["tools", "calls"], legacy: false, own: "/tier session_meta on", tools: ["session_meta"], safe: true, doc: "docs/sessions.md" },
  // Calls: `/fanout compare` writes the summary of each branch that moved on since its last one.
  fanout: { label: "Fan-out comparison", tier: "full", mode: "tier", cost: ["calls"], legacy: false, own: "/tier fanout on", safe: true, doc: "docs/agents.md" },
  // Permit: no paid probe runs until the user lists a provider in `quotaRefresh`; the free usage reads (no model call) run while it is on. Safe mode always turns it off.
  quota_refresh: { label: "Quota refresh probe", tier: "minimalist", mode: "permit", cost: ["calls"], legacy: true, own: "/customize · quotaRefresh (paid probes off until a provider is listed; free usage reads of ChatGPT and Claude Code run by themselves; /tier quota_refresh off stops both)", safe: true, doc: "docs/usage-limit.md" },
  limit_checkpoint: { label: "Pre-limit checkpoint", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "/tier limit_checkpoint off", doc: "docs/usage-limit.md" },
  graph_context: { label: "Graph orientation and impact", tier: "balanced", mode: "permit", cost: ["prompt"], legacy: false, optIn: true, own: "/tier graph_context on (off until then: the model calls the graph tools itself)", doc: "docs/code-graph.md" },
  // MendCode builds the code graph of a real project by itself, keeps it fresh and tells the model in one prompt line to use it first (docs/code-graph.md, "Autopilot"). Nightly, dev and local builds only by default while it is tested; elsewhere `/tier graph_autopilot on`.
  graph_autopilot: { label: "Code graph autopilot", tier: "full", mode: "tier", cost: ["prompt"], legacy: false, channels: ["nightly", "dev", "local"], own: "/tier graph_autopilot on|off (on by default in nightly, dev and local builds only)", doc: "docs/code-graph.md" },
  // Balanced and full: memory works by itself. Unset memory switches default on (use in prompts, a selective review per session instead of one call per turn); balanced has smaller caps and no Dream change, full also gets wider caps, scores and nightly auto-consolidation. Minimalist: nothing until a switch is set. A switch the user set keeps its value.
  memory_auto: { label: "Automatic memory (use, selective review; nightly consolidation in full)", tier: "balanced", mode: "tier", cost: ["prompt", "calls"], legacy: false, own: "/tier memory_auto off · memoryUse · memoryGenerate · memoryRequireApproval · memoryReviewEveryTurns · memoryReviewDailyCap · dreamConsolidationPolicy in full (a switch you set wins)", doc: "docs/memory.md" },
  // Full: the system prompt of a new chat carries a bounded note of what this project's and other projects' latest sessions were doing.
  resume_context: { label: "Resume note in a new chat", tier: "full", mode: "tier", cost: ["prompt"], legacy: false, own: "/tier resume_context off", doc: "docs/memory.md" },
  // A plan the user accepted or applied is kept as a Markdown file; a session without a plan writes and sends nothing (docs/plan-review.md).
  plan_files: { label: "Plans kept as Markdown files", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "/tier plan_files off · plan_files_location", doc: "docs/plan-review.md" },
  // Sessions sharing one checkout: a line on a tool result only when it names a file another live session is changing; nothing while a session works alone.
  one_tree: { label: "One tree: sessions sharing a checkout", tier: "balanced", mode: "tier", cost: ["prompt"], legacy: false, own: "/tier one_tree off", doc: "docs/one-tree.md" },
  // Calls that ran at the same time in one repository: a line on a result only when the overlap can show in it; same-file edit races refused. Nothing while calls do not overlap.
  overlap_notes: { label: "Overlap notes: calls at the same time in one repository", tier: "balanced", mode: "tier", cost: ["prompt"], legacy: false, own: "/tier overlap_notes off", doc: "docs/overlap.md" },
  // While chats work and the machine cannot keep up: heavy commands get a lower priority and each chat one line on a tool result. Nothing on a machine that copes.
  load_watch: { label: "Load watch: an overloaded computer", tier: "minimalist", mode: "tier", cost: ["prompt"], legacy: true, own: "/tier load_watch off", doc: "docs/host-load.md" },
  // Parses each file an edit tool wrote with the runtime's own parsers; a clean file adds nothing to the result, a broken one a few lines.
  syntax_check: { label: "Syntax check after every edit", tier: "minimalist", mode: "tier", cost: [], legacy: true, own: "/tier syntax_check off", doc: "docs/syntax-check.md" },
  // Calls: one, only when the user confirms `p` in `/whatsnew` (opening it, `/whatsnew all` and `/changelog` call nothing). No tool, no prompt text. Minimalist keeps only the copyable prompt of the release notes.
  // image_gen found by tool_search with no `image_generation` setting, while a ChatGPT login or an OpenAI key exists. In every tier: deferred, it adds nothing to a request.
  image_default: { label: "image_gen without configuration", tier: "minimalist", mode: "tier", cost: ["tools"], legacy: true, own: "/tier image_default off · image_generation.enabled", doc: "docs/attachments.md" },
  whats_new: { label: "What's new for you", tier: "balanced", mode: "tier", cost: ["calls"], legacy: true, own: "/whatsnew · /whatsnew all · /tier whats_new off", doc: "docs/whats-new.md" },
  handoff: { label: "Focused session handoff", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "/handoff <goal>", doc: "docs/sessions.md" },
  instruction_includes: { label: "Instruction includes", tier: "balanced", mode: "tier", cost: ["prompt"], legacy: false, own: "@relative/path in AGENTS.md", doc: "docs/prompt-modes.md" },
  profile_capabilities: { label: "Profile capability preview", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "/marketplace preview", doc: "docs/profiles.md" },
  caveman: { label: "Caveman prose style", tier: "balanced", mode: "permit", cost: [], legacy: false, own: "/output-style caveman", doc: "docs/prompt-modes.md" },
  webfetch_modes: { label: "PDF and repository fetch", tier: "balanced", mode: "permit", cost: [], legacy: false, own: "webfetch mode", doc: "docs/tools-web.md" },
  tool_discovery: { label: "Deferred MCP tools", tier: "full", mode: "tier", cost: [], legacy: false, own: "experimental.tool_discovery", doc: "docs/tool-discovery.md" },
  // Request size (docs/tool-discovery.md, "Lean catalogue"): on with any tier, off with none, so an unconfigured install is unchanged.
  lean_tools: { label: "Lean tool catalogue", tier: "minimalist", mode: "tier", cost: ["tools"], legacy: false, own: "/tier lean_tools off", doc: "docs/tool-discovery.md" },
  // On without a tier, as the code graph is for native sessions: an external harness gets the same tools. Minimalist keeps it off.
  harness_tools: { label: "MendCode tools inside Claude Code", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, own: "/tier harness_tools on|off", doc: "docs/claude-code.md" },
  // Off in every tier: these join the request when their situation arises, or with tool_search, instead of riding along in every first request (docs/tool-discovery.md).
  aux_tools: { label: "Auxiliary tools in every request", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, optIn: true, own: "/tier aux_tools on", doc: "docs/tool-discovery.md" },
  plan_tools: { label: "Plan and goal tools in every request", tier: "full", mode: "tier", cost: ["tools"], legacy: true, optIn: true, own: "/tier plan_tools on", doc: "docs/tool-discovery.md" },
  // The model keeps a list the user can follow in the transcript and Todos dock (an engine's own TodoWrite or plan too).
  // Minimalist has none of it: the `todo` tool itself belongs to balanced (`Tool.tier`), so it is not even found by tool_search there.
  visible_plan: { label: "Visible plan (todo and its guidance)", tier: "balanced", mode: "tier", cost: ["tools", "prompt"], legacy: true, own: "/tier visible_plan off", doc: "docs/layout.md" },
  // On from minimalist: without them its first request fell under the provider's 1,024-token cacheable minimum and the second request was always paid in full (docs/tool-discovery.md).
  find_tools: { label: "glob and grep in every request", tier: "minimalist", mode: "tier", cost: ["tools"], legacy: true, own: "/tier find_tools off", doc: "docs/tool-discovery.md" },
  // customize_ui listed: a model asked to hide a bar used it 20 times of 20; deferred, 14 of 20 (docs/tool-discovery.md).
  ui_tool: { label: "Screen settings tool in every request", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, own: "/tier ui_tool on", doc: "docs/tool-discovery.md" },
  // On from minimalist: without it the model spent its first step listing files in 23 of 30 tasks, which costs more than the block.
  orientation: { label: "Orientation block in the first message", tier: "minimalist", mode: "tier", cost: ["prompt"], legacy: false, own: "/tier orientation off", doc: "docs/tool-discovery.md" },
  acp_registry: { label: "ACP registry", tier: "full", mode: "tier", cost: [], legacy: false, own: "/tier acp_registry on", safe: true, doc: "docs/acp-engine.md" },
  storage_compact: { label: "Lossless storage compaction", tier: "minimalist", mode: "permit", cost: [], legacy: true, own: "storage --compact --offline --dir DATA", doc: "docs/storage.md" },
  extensions: { label: "Extensions", tier: "minimalist", mode: "kernel", cost: [], legacy: true, own: "MENDCODE_EXTENSIONS=0 · --pure", safe: true, doc: "docs/extensions.md" },
  profiles: { label: "Installed profiles", tier: "minimalist", mode: "kernel", cost: ["prompt", "tools"], legacy: true, own: "disabledProfiles · /marketplace", safe: true, doc: "docs/profiles.md" },
  profile_tools: { label: "Profile chat tools", tier: "balanced", mode: "tier", cost: ["tools"], legacy: false, own: "features.profile_tools", tools: ["profiles"], safe: true, doc: "docs/profiles.md" },
  usage_resume: { label: "Auto-resume at usage limit", tier: "minimalist", mode: "tier", cost: [], legacy: true, own: "/limit cancel", doc: "docs/usage-limit.md" },
  hooks: { label: "Shell hooks", tier: "minimalist", mode: "kernel", cost: [], legacy: true, own: "MENDCODE_HOOKS=0", safe: true, doc: "docs/hooks.md" },
  mcp: { label: "MCP servers", tier: "full", mode: "tier", cost: ["tools"], legacy: true, own: "mcp.json", tools: ["mcp__*", "mcp_resource_*"], safe: true, doc: "docs/mcp-oauth.md" },
  // REST pending approval belongs to MCP's full tier; its security gate is mandatory even with a feature override.
  thread_mcp: { label: "Thread MCP bridge", tier: "full", mode: "permit", cost: ["tools"], legacy: false, own: "/tier thread_mcp on claude|codex|acp:<name>", safe: true, doc: "docs/thread-mcp.md" },
  // Codex as its own harness (`codex:` models, on the Codex CLI's login) in any tier: nothing runs at rest, the engine loads with the first turn on one.
  codex_engine: { label: "Codex as its own harness", tier: "minimalist", mode: "tier", cost: [], legacy: false, optIn: true, own: "/tier codex_engine on · /setup's Codex row", safe: true, doc: "docs/setup.md" },
  codegraph: { label: "Code graph tools", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, own: "MENDCODE_CODEGRAPH=0", tools: ["graph_*", "code_search"], doc: "docs/code-graph.md" },
  subagents: { label: "Sub-agents (task)", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, own: "tools.task", tools: ["task"], doc: "docs/agents.md" },
  claude_compact: { label: "Claude Code compacts at MendCode's point", tier: "balanced", mode: "tier", cost: ["calls"], legacy: false, own: "/tier claude_compact off · compactAtTokens", doc: "docs/claude-code.md" },
  cheap_subagents: { label: "Sub-agents on a cheaper model", tier: "balanced", mode: "tier", cost: ["calls"], legacy: false, own: "/tier cheap_subagents off · /model roles · subagent", doc: "docs/agents.md" },
  // One optional `isolation` argument on `task`: the child gets a git worktree of HEAD and its changes end on a branch of their own, never merged. Off with no tier, so the argument costs nothing there.
  task_worktree: { label: "Sub-agent worktrees", tier: "full", mode: "tier", cost: ["tools"], legacy: false, own: "/tier task_worktree off · task isolation: \"worktree\"", doc: "docs/agents.md" },
  // One optional `fork` argument on `task`: a new child starts from the parent's latest request (same model, so its cached prefix is read) instead of a fresh context. Opt-in: a fork reads the parent's whole context on every call, cached or not (docs/agents.md#forked-sub-agents).
  task_fork: { label: "Sub-agent forks (parent's cached context)", tier: "full", mode: "permit", cost: ["tools", "calls"], legacy: false, optIn: true, experimental: true, own: "/tier task_fork on · task fork: true", doc: "docs/agents.md" },
  task_bare: { label: "Bare sub-agents (no instructions, memories or skills)", tier: "balanced", mode: "permit", cost: ["tools"], legacy: false, optIn: true, own: "/tier task_bare on · task bare: true", doc: "docs/agents.md" },
  script_workflows: { label: "Script workflows", tier: "balanced", mode: "tier", cost: ["tools"], legacy: true, own: "tools.workflow_script", tools: ["workflow_script"], doc: "docs/workflows.md" },
  jev: { label: "Adaptive reasoning (JEV)", tier: "full", mode: "tier", cost: ["calls"], legacy: false, own: "experimental.reasoning_auto", flag: "reasoning_auto", doc: "docs/reasoning.md" },
  // Permit: the tier only allows it; nothing is consulted until the user picks the advisor model (`/advisor <model>`).
  advisor: { label: "Advisor model", tier: "balanced", mode: "permit", cost: ["tools", "calls"], legacy: true, own: "/advisor <model>", tools: ["advisor"], doc: "docs/advisor.md" },
  // Calls: one small call of the cheap model per message typed while a turn runs, only when the agent did not answer it within a moment. Nothing enters the chat's history.
  // Thinking an idea through in a chat: asked for in words, the chat only reads and keeps a document until it is planned or built. A chat that did not ask sends nothing more.
  blueprints: { label: "Blueprints: think an idea through", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "/tier blueprints off · /blueprints", tools: ["blueprint"], doc: "docs/blueprints.md" },
  quick_replies: { label: "Answers while it works", tier: "balanced", mode: "tier", cost: ["calls"], legacy: false, own: "/tier quick_replies on|off", doc: "docs/sessions.md" },
  // `:fire:` typed in the prompt becomes the fire emoji and `:` plus two letters lists names; the table loads on the first `:` typed. Terminal only: no tool, no prompt text. The `emojiShortcodes` setting still turns it off where the tier has it.
  emoji_shortcodes: { label: "Emoji shortcodes in the prompt", tier: "balanced", mode: "tier", cost: ["chrome"], legacy: true, own: "/tier emoji_shortcodes on|off · emojiShortcodes", doc: "docs/emoji.md" },
  // Your own `:name:` pictures and packs (`mendcode emoji`): the transcript draws them, the prompt lists them, `/emoji` shows them. Off, the terminal never looks at the emoji folder.
  custom_emoji: { label: "Custom emoji and packs", tier: "full", mode: "tier", cost: ["chrome"], legacy: true, own: "/tier custom_emoji on|off · mendcode emoji", doc: "docs/emoji.md" },
  pets: { label: "Pet companion", tier: "full", mode: "tier", cost: ["chrome"], legacy: true, own: "pet", off: { pet: undefined }, doc: "docs/customize.md" },
  pet_generator: { label: "Experimental pet generator", tier: "full", mode: "permit", cost: ["calls"], legacy: false, own: "/pet new (explicit confirmation)", experimental: true, safe: true, doc: "docs/customize.md" },
  voice: { label: "Voice dictation", tier: "full", mode: "permit", cost: ["calls"], legacy: true, own: "voice.enabled", off: { voice: { enabled: false } }, doc: "docs/voice.md" },
  computer: { label: "Computer control", tier: "balanced", mode: "permit", cost: ["tools"], legacy: false, optIn: true, own: "/tier computer on (macOS; off until then)", tools: ["computer_*"], doc: "docs/computer.md" },
  browser: { label: "Headless browser", tier: "full", mode: "permit", cost: ["tools"], legacy: true, own: "MENDCODE_BROWSER=1", tools: ["browser"], doc: "docs/browser.md" },
  browser_extension: { label: "Your own browser (MendCode extension)", tier: "full", mode: "tier", cost: ["tools"], legacy: false, own: "/tier browser_extension on|off (macOS, Linux)", tools: ["user_browser"], doc: "docs/browser.md" },
  huddle: { label: "Huddle", tier: "full", mode: "tier", cost: ["tools"], legacy: false, own: "/tier huddle on|off", tools: ["huddle"], doc: "docs/tiers.md" },
  code_mode: { label: "Code Mode", tier: "full", mode: "permit", cost: ["tools"], legacy: true, own: "experimental.code_mode", flag: "code_mode", doc: "docs/code-mode.md" },
  // One compaction call of its own, in an idle session of at least `idleCompactAtTokens`, just before the provider's prompt cache expires: the history is read at the cached price one last time instead of at the full price on the next message. Off with no tier.
  idle_compact: { label: "Compact while idle", tier: "full", mode: "tier", cost: ["calls"], legacy: false, own: "/tier idle_compact off · /settings · idle compact", doc: "docs/compaction.md" },
  // No call of its own: a native session on Anthropic whose calls were twice 5 to 60 minutes apart writes its cache at the 1-hour lifetime from then on (writes at 2x the input price instead of 1.25x; each later wait reads the prefix instead of rewriting it). Ignored while `promptCacheTtl` is `1h`. Off with no tier.
  // A footer segment, never placed by a tier: full allows it, `/footer +warm` shows it. How long the prompt cache of the last call lasts, from the lifetime the idle compaction uses.
  cache_countdown: { label: "Cache countdown (footer)", tier: "full", mode: "permit", cost: ["chrome"], legacy: false, own: "/footer +warm", doc: "docs/layout.md" },
  wait_cache: { label: "1h cache after long waits", tier: "full", mode: "tier", cost: [], legacy: false, own: "/tier wait_cache off · /settings · cache ttl", doc: "docs/prompt-cache.md" },
  // No call, tool or prompt text of its own: a native session on Anthropic's API (API key) sends only its new messages in a message thread (beta), the same price with a shorter wait for the first token. Not ZDR eligible: `zeroDataRetention: true` turns it off. Safe mode turns it off.
  message_threads: { label: "Claude message threads", tier: "minimalist", mode: "tier", cost: [], legacy: true, own: "/tier message_threads off · zeroDataRetention", safe: true, doc: "docs/message-threads.md" },
  snip: { label: "Snip stale output", tier: "full", mode: "permit", cost: ["tools"], legacy: true, own: "experimental.snip", flag: "snip", doc: "docs/compaction.md" },
  worktree_tool: { label: "Worktree tool", tier: "full", mode: "permit", cost: ["tools"], legacy: true, own: "experimental.worktree_tool", flag: "worktree_tool", doc: "docs/worktrees.md" },
  threads: { label: "Thread tools", tier: "balanced", mode: "tier", cost: ["tools"], legacy: false, own: "experimental.thread_tools", tools: ["threads"], flag: "thread_tools", doc: "docs/sessions.md" },
  // Allowed from balanced, but it reaches the network through `gh`: the user's own switch must also be on, so it is never on by itself.
  pr_watch: { label: "PR watch", tier: "balanced", mode: "permit", cost: ["tools"], legacy: true, own: "experimental.pr_watch", tools: ["pr_watch"], flag: "pr_watch", doc: "docs/pr-watch.md" },
  // Model calls and GitHub posts with the user's own gh login: the tier only allows it, experimental.pr_review turns it on, and the repo's own config turns publishing on.
  pr_review: { label: "PR reviewer", tier: "balanced", mode: "permit", cost: ["calls", "tools"], legacy: false, own: "experimental.pr_review", tools: ["review_config", "pr_review"], flag: "pr_review", doc: "docs/pr-review.md" },
  // Both are savings aids, not costs: the filters add a one-line header only when they shorten a result, the forecast is one footer segment.
  output_filters: { label: "Command output filters", tier: "balanced", mode: "tier", cost: [], legacy: false, own: "tool_output.filters", doc: "docs/advanced-config.md" },
  forecast: { label: "Context forecast", tier: "balanced", mode: "tier", cost: ["chrome"], legacy: false, own: "/footer +forecast", doc: "docs/layout.md" },
  // One muted transcript line, once per crossing, when the context reaches `compactNoticePercent` (80) of the compaction point: tokens left, turns left when the session has three turns of growth, and `/compact`. No call, no prompt text. Off with no tier.
  compact_notice: { label: "Notice before a compaction", tier: "balanced", mode: "tier", cost: ["chrome"], legacy: false, own: "/tier compact_notice off · /settings · compact notice", doc: "docs/compaction.md" },
  // The user's own list of pending things for a project, kept by the daemon across sessions. No tool and no prompt text: the model reads it with `mendcode backlog list` and never writes it. Off with no tier.
  backlog: { label: "Project backlog", tier: "full", mode: "tier", cost: [], legacy: false, own: "/tier backlog off · /backlog · /panel widget backlog", doc: "docs/sidebar.md" },
  // An outside program with its own login and tools: the tier only allows it, `pi.json` (or `/tier pi on`) opts in, and nothing starts until a session picks a pi model.
  pi: { label: "pi engine (RPC)", tier: "full", mode: "permit", cost: [], legacy: true, own: "pi.json · /tier pi on", safe: true, doc: "docs/pi-engine.md" },
}

/**
 * What `/tier <name>` writes to the existing switches, once, like a setup preset (it does not touch the preset or its
 * memory and approval choices). Later changes to a single switch stay as they are.
 */
export type TierBundle = {
  /** Settings `view`: the chat presentation (transcript detail). */
  view: "minimal" | "balanced" | "full"
  /** Project prompt mode (`/prompt-mode`). */
  promptMode: "minimal" | "focus" | "full"
  /** Terminal profile `density`. */
  density: "compact" | "comfortable"
  /** Terminal profile `rightSidebar`: hidden for minimalist, the user's choice otherwise. */
  hideRightSidebar: boolean
  /** Terminal profile `processMode`: every tier hosts the daemon in the terminal's own process while one terminal is open (`auto`: less RAM; a hard-killed terminal interrupts its running turn; slower first frame); `daemon` keeps the separate one. */
  processMode: "auto" | "daemon"
  summary: string
}
export const TIER_BUNDLES: Readonly<Record<Tier, TierBundle>> = {
  minimalist: { view: "minimal", promptMode: "minimal", density: "compact", hideRightSidebar: true, processMode: "auto", summary: "Almost no chrome and a small prompt that still carries your AGENTS.md. No MCP, code graph, sub-agents, JEV, pets or voice. Essentials stay." },
  balanced: { view: "balanced", promptMode: "focus", density: "comfortable", hideRightSidebar: false, processMode: "auto", summary: "The normal experience: your AGENTS.md and the skill catalog in the prompt, and the savings tools (code graph, sub-agents), and hold-space dictation where it runs on the machine. No MCP, JEV, pets or other extras." },
  full: { view: "full", promptMode: "full", density: "comfortable", hideRightSidebar: false, processMode: "auto", summary: "Everything: MCP, JEV when configured, pets, voice and Code Mode where their own switches allow." },
}

/**
 * The slash commands the minimalist tier lists in its menu, `/help` and palette (docs/tiers.md, "Slash commands"): twenty-one, three
 * fewer than pi's twenty-four. `tier` and `settings` stay in it so every other command is one step away. Every other built-in
 * command is listed from balanced (`slashTier`); a command of a feature also keeps that feature's own gate. Order is the menu's own.
 */
export const MINIMALIST_SLASH = ["new", "sessions", "model", "connect", "compact", "settings", "fork", "export", "copy", "rename", "usage", "tree", "undo", "redo", "plan", "permissions", "tier", "trust", "help", "shortcuts", "quit"] as const

/** The lowest tier that lists a built-in slash command. */
export const slashTier = (name: string): Tier => (MINIMALIST_SLASH as readonly string[]).includes(name) ? "minimalist" : "balanced"

/**
 * Estimated tokens of system prompt plus tool definitions on every request, per tier, for the test pool of tools
 * (packages/daemon/test/tier.test.ts holds each tier to it). Setup and the tutorial quote it as "what it costs in context".
 */
export const TIER_BASELINE_TOKENS: Readonly<Record<Tier, number>> = { minimalist: 3_000, balanced: 4_000, full: 5_600 }

/** The slice of Settings the manifest reads; a real Settings object fits. */
export type TierSettings = {
  tier?: Tier | undefined
  features?: Partial<Record<FeatureId, boolean>> | undefined
  experimental?: Record<string, unknown> | undefined
  tools?: Record<string, boolean> | undefined
}
export type FeatureWhy = "safe-mode" | "override" | "setting" | "tier" | "legacy"
export type FeatureState = { on: boolean; why: FeatureWhy }
export type TierOptions = { safeMode?: boolean | undefined; /** The channel to judge `channels` features by; default: the one the program told (`setBuildChannel`). */ channel?: BuildChannel | undefined }

export const isFeatureId = (value: string): value is FeatureId => (FEATURE_IDS as readonly string[]).includes(value)
export const isTier = (value: unknown): value is Tier => typeof value === "string" && (TIERS as readonly string[]).includes(value)

/** Precedence: safe mode, then `features.<id>`, then the feature's own flag, then the tier, then today's default. */
export function featureState(settings: TierSettings, id: FeatureId, options: TierOptions = {}): FeatureState {
  const spec = FEATURES[id]
  if (options.safeMode && spec.safe) return { on: false, why: "safe-mode" }
  const forced = settings.features?.[id]
  if (forced !== undefined && spec.mode !== "kernel") return { on: forced, why: "override" }
  if (spec.optIn) return settings.tier === undefined && spec.legacy ? { on: true, why: "legacy" } : { on: false, why: "tier" }
  if (spec.mode === "tier" && spec.flag) {
    const flag = settings.experimental?.[spec.flag]
    if (typeof flag === "boolean") return { on: flag, why: "setting" }
  }
  if (settings.tier === undefined) return { on: spec.legacy, why: "legacy" }
  if (spec.channels) {
    const channel = options.channel ?? builtChannel
    return { on: tierIncludes(settings.tier, spec.tier) && channel !== undefined && spec.channels.includes(channel), why: "tier" }
  }
  return { on: spec.mode === "kernel" || tierIncludes(settings.tier, spec.tier), why: "tier" }
}
export const featureOn = (settings: TierSettings, id: FeatureId, options: TierOptions = {}) => featureState(settings, id, options).on

/**
 * The settings the daemon acts on: the stored ones with the tier's effects applied as defaults. Tools of a feature that is
 * off are denied unless the user's own `tools` entry says otherwise; a flag carried by a feature follows it. Nothing is
 * written back. Without a tier, safe mode or an override the same object comes back.
 */
export function effectiveSettings<S extends object>(settings: S, options: TierOptions = {}): S {
  const input = settings as S & TierSettings & Record<string, unknown>
  const denied: Record<string, boolean> = {}
  const experimental: Record<string, unknown> = { ...(input.experimental ?? {}) }
  const rest: Record<string, unknown> = {}
  let changed = false
  for (const id of FEATURE_IDS) {
    const spec = FEATURES[id]
    const state = featureState(input, id, options)
    if (state.why === "legacy" || state.why === "setting") continue
    if (spec.flag) {
      if (state.on && spec.mode === "tier" && experimental[spec.flag] !== true) { experimental[spec.flag] = true; changed = true }
      if (state.on && spec.mode === "permit" && spec.flagOnFrom && typeof experimental[spec.flag] !== "boolean" && input.tier !== undefined && tierIncludes(input.tier, spec.flagOnFrom)) { experimental[spec.flag] = true; changed = true }
      if (!state.on && experimental[spec.flag] !== false) { experimental[spec.flag] = false; changed = true }
    }
    if (state.on) continue
    for (const pattern of spec.tools ?? []) { denied[pattern] = false; changed = true }
    for (const [key, value] of Object.entries(spec.off ?? {})) {
      const current = (input as Record<string, unknown>)[key]
      if (current === undefined) continue
      rest[key] = value === undefined ? undefined : typeof value === "object" && value !== null && typeof current === "object" && current !== null ? { ...current, ...value } : value
      changed = true
    }
  }
  // Full-tier MCP defaults to discovery, but an explicit false remains authoritative.
  if (input.experimental?.tool_discovery === undefined && featureOn(input, "tool_discovery", options) && featureOn(input, "mcp", options)) {
    experimental.tool_discovery = true
    changed = true
  }
  // The full tier offers the browser extension's tool behind tool discovery, where it costs a name until the model looks for it.
  // With discovery off its whole schema would ride every request: it then waits for the user's own `/tier browser_extension on`.
  const extension = featureState(input, "browser_extension", options)
  if ((extension.on || extension.why === "legacy") && extension.why !== "override" && experimental.tool_discovery !== true) { denied.user_browser = false; changed = true }
  if (!changed) return settings
  const result: Record<string, unknown> = { ...input, ...rest, tools: { ...denied, ...(input.tools ?? {}) } }
  for (const [key, value] of Object.entries(rest)) if (value === undefined) delete result[key]
  if (Object.keys(experimental).length) result.experimental = experimental
  return result as S
}

export type TierRow = {
  id: FeatureId
  label: string
  tier: Tier
  mode: FeatureSpec["mode"]
  cost: readonly FeatureCost[]
  /** Included by each tier, in TIERS order. */
  perTier: readonly [boolean, boolean, boolean]
  now: FeatureState
  /** True when `features.<id>` or its own flag decides, not the tier. */
  overridden: boolean
}
/** One row per feature: what each tier includes, what is on now and why. The data of `/tier` and `/experimental`. */
export function tierRows(settings: TierSettings, options: TierOptions = {}): TierRow[] {
  return FEATURE_IDS.map((id) => {
    const spec = FEATURES[id]
    const now = featureState(settings, id, options)
    return {
      id, label: spec.label, tier: spec.tier, mode: spec.mode, cost: spec.cost,
      perTier: [tierIncludes("minimalist", spec.tier), tierIncludes("balanced", spec.tier), tierIncludes("full", spec.tier)],
      now,
      overridden: now.why === "override" || now.why === "setting",
    }
  })
}

/** The features that differ between two tiers, so a tier change shows what it adds and removes. */
export function tierDiff(from: Tier, to: Tier): { added: FeatureId[]; removed: FeatureId[] } {
  const added: FeatureId[] = [], removed: FeatureId[] = []
  for (const id of FEATURE_IDS) {
    // A feature that is on only in some channels adds and removes nothing in the others.
    const channels = FEATURES[id].channels
    if (channels && (builtChannel === undefined || !channels.includes(builtChannel))) continue
    const was = tierIncludes(from, FEATURES[id].tier), now = tierIncludes(to, FEATURES[id].tier)
    if (now && !was) added.push(id)
    if (was && !now) removed.push(id)
  }
  return { added, removed }
}
