/**
 * The zod-free half of the protocol for thin clients ("@mendcode/protocol/wire").
 *
 * Loading zod and every schema costs a terminal client ~35 MB of RSS for validating frames that come
 * from its own local daemon, which already validates everything it accepts (commands are checked with
 * the full schemas there). Clients therefore decode with structural checks only; the daemon keeps the
 * strict schemas. Types still come from the schema modules (type-only imports are erased).
 */
import { MAX_FRAME_BYTES, PROTOCOL_VERSION } from "./constants"
export { BOT_HOME_CAPABILITY, OPENAI_LIMIT_NEAR, OPENAI_SHORT_PAUSE, providerWait } from "./constants"
export { DEFAULT_WORKFLOW_SIZE, estimateTokens, IMAGE_TOKENS, sameFolder, WORKFLOW_SESSION_PREFIX, WORKFLOW_SIZE_GUIDE, WORKFLOW_SIZES, type WorkflowSize } from "./constants"
export { usageContext, type UsageContextInput } from "./usage-context"
export { usageTokens, type UsageTokenCounts } from "./usage-tokens"
export * from "./context-forecast"
export { fileSignature, sameFileVersion, type FileStat } from "./file-signature"
export * from "./backlog-data"
export * from "./todo-list-data"
export * from "./sidebar-buttons-data"
export { claudeFastModel, findModel, fastFor, taskMode } from "./model-lookup"
export { clampWindow, modelContextOf, modelRef, MODEL_CONTEXT_LIMIT, MODEL_CONTEXT_RANGE, type ModelContextEntry } from "./model-context"
import type { Frame } from "./frames"
export { bareText, foldText } from "./fold"
export { folderWords, matchScore, packed, scatteredScore, spaced, TIER_WORDS, wordStart } from "./match"
export type { ComputerCaptureInput, ComputerKeyInput, ComputerCaptureMetadata, ComputerCaptureReport, ComputerKeyReport } from "./computer"
export type { ComputerSessionInput, ComputerObserveInput, ComputerCodeInput, ComputerTarget, ComputerNode, ComputerSessionReport, ComputerObservation, ComputerObserveReport, ComputerCodeReport } from "./computer-session"
export { layoutAttachments, followPlaced, shiftPlaced, placedInShown, attachmentOrder, attachmentPlacementProblem, pastedText, splitLongText, inlineTexts, MAX_ATTACHMENT_LABEL, type LayoutPart, type PlacedRef } from "./attachment-layout"
export { setupImportKey, type SetupImportKeyParts } from "./setup-import-data"
export { QUOTA_REFRESH_PROVIDERS, QUOTA_REFRESH_MIN_MINUTES, QUOTA_REFRESH_DEFAULT_MINUTES, QUOTA_REFRESH_COST, QUOTA_REFRESH_CLAUDE, normalizeQuotaRefresh, quotaRefreshIntervalMs, quotaRefreshProblems, quotaRefreshText, type QuotaRefreshEntry, type QuotaRefreshProvider } from "./quota-refresh-data"
export { FOOTER_PACK_BUILTINS, FOOTER_PACK_CHIPS, FOOTER_PACK_CONTEXT, FOOTER_PACK_DEFAULT, FOOTER_PACK_GLYPH_SETS, FOOTER_PACK_NAME, FOOTER_PACK_OFF, FOOTER_PACK_QUOTA, FOOTER_PACK_ROWS_MAX, FOOTER_PACK_SEGMENTS, FOOTER_PACK_STYLES, FOOTER_PACK_SYMBOLS, footerPackProblems, type FooterPackFile, type FooterPackGlyphSet, type FooterPackLook, type FooterPackRow, type FooterPackSegment, type FooterPackSymbols } from "./footer-pack-data"
export { FOOTER_DEFAULT_PRESET, FOOTER_ROWS_MAX, FOOTER_ROW_SEGMENTS_MAX, FOOTER_HEIGHT_FRACTION, FOOTER_ICON_MODES, FOOTER_PRESETS, FOOTER_PRESET_NAMES, FOOTER_TEXT_MAX_ENTRIES, FOOTER_TEXT_MAX_CHARS, footerRowsProblems, footerSegmentProblem, footerTextLine, footerTextProblems, parseRowSegment, type FooterIconMode, type FooterPreset } from "./footer-rows-data"
export { PROMPT_MODES, PROMPT_FAMILIES, PROMPT_FOCUS_CHOICES, promptFocusLabel, promptCostLine, promptCostWarning, promptCostOf, type PromptModeCost, type PromptMode, type PromptFamily, type PromptFocusChoice, type PromptFocus, type PromptStatus, type PromptBuildReport } from "./prompt-data"
export { PLAN_APPLY_PERMISSIONS, PLAN_APPLY_DEFAULT, PLAN_APPLY_LABELS, PLAN_TURN_NOTES, PLAN_TURN_OFF_NOTE, createPlanTurnNotes, type PlanApplyPermission } from "./plan-review-data"
export { TOOL_RAIL_DEFAULT, parseToolRail, toolRailProblems, toolRailShown, type ToolRailEntry, DEFAULT_TOOL_DESIGN_NAME, TOOL_DESIGN_NAME, TOOL_DESIGNS_DIR, TIMESTAMP_PLACES } from "./tool-rail-data"
export { TUI_DEFAULTS, TUI_ENUMS, TUI_OPERATIONS, ACTIVITY_PARTS, ACTIVITY_PARTS_DEFAULT, ACTIVITY_STYLES, ACTIVITY_TOKEN_PARTS, unknownActivityTokens, unknownActivityParts, SIDEBAR_SECTION_IDS, unknownSidebarSections, isSidebarSection, SIDEBAR_EXTENSION_SECTION, SIDEBAR_SECTIONS_MAX, STAT_PART_IDS, unknownStatParts, isStatPartName, EXTENSION_PART, type StatPartId, tuiProblems, type ActivityPart, type TuiOperation, type TuiControlInput, type TuiControlReport } from "./tui-data"
export { TIERS, TIER_BUNDLES, TIER_BASELINE_TOKENS, MINIMALIST_SLASH, slashTier, FEATURES, FEATURE_IDS, tierIncludes, featureState, featureOn, effectiveSettings, tierRows, tierDiff, isTier, isFeatureId, setBuildChannel, buildChannel, type BuildChannel, type Tier, type TierBundle, type FeatureId, type FeatureSpec, type FeatureState, type TierRow, type TierSettings } from "./tier-data"

export { assembleSchema, createSchemaCatalog, SCHEMA_PAGE_BYTES, SCHEMA_MAX_PAGES, type SchemaCatalog, type SchemaIndex, type SchemaIndexEntry, type SchemaPage } from "./schema-catalog"
export { isLoopbackHost,parseRemoteAddress, isReadOnlyCommand, READ_ONLY_COMMANDS } from "./remote"
export { AGENT_OPEN_COMMANDS, AGENT_CAPPED_COMMANDS, AGENT_ORIGIN_CAPABILITY, AGENT_CALLER_CAPABILITY, AGENT_LIMIT_CAPABILITY, AGENT_SHELL_ENV, AGENT_SHELL_FILE_BLOCKS, agentCommandClass, agentRefusal, agentRefusalFor, PROFILES_ASK, PROFILES_INSTEAD, capPermission, permissionRank, type AgentCommandClass } from "./agent-origin"
export { approvalRuleOffer, withApprovalRules, type ApprovalRule, type ApprovalRuleOffer, type ApprovalRuleLevel } from "./approval-rule"

export { createIdFactory, ID_PREFIXES, isSessionId } from "./id-factory"
export { DEFAULT_AREA, AREA_NAME, areaFor, type AreaRule } from "./areas"
export { findSecrets, redactEventText, redactSecrets, redactSecretsSliced, secretChunks, replaceSecretMarkers, replaceSecrets, secretMarker, type Redaction, type SecretFinding } from "./redact"
export { DEFAULT_IDLE_COMPACT_AT_TOKENS, IDLE_COMPACT_MARGIN_MS, ANTHROPIC_CACHE_LIFETIME_MS, OPENAI_CACHE_LIFETIME_MS, OPENAI_CACHE_LIFETIME_30M_MS, CHATGPT_CACHE_LIFETIME_MS, CHATGPT_CACHE_LIFETIME_30M_MS, thirtyMinuteCacheModel, ANTHROPIC_CACHE_LIFETIME_1H_MS, CACHE_TTLS, CACHE_TTL_PROVIDER_TYPES, WAIT_CACHE_AFTER, nextWaitCache, type CacheTtl, type WaitCacheState, CACHE_LIFETIME_MINUTES_RANGE, IDLE_COMPACT_OFF_REASONS, IDLE_COMPACT_NOTE, cacheLifetime, observedCacheLifetime, CACHE_HIT_SHARE, CACHE_SAMPLES_MAX, CACHE_SAMPLE_MIN_GAP_MS, CACHE_SAMPLE_WINDOW_MS, CACHE_SAMPLE_MIN_PROMPT_TOKENS, type CacheSample, type ObservedCacheLifetime, type CacheLifetime, type CacheLifetimeSource, type IdleCompactOffReason } from "./idle-compaction-data"
export { COMPACTION_MODES, DEFAULT_AHEAD_START_PERCENT, DEFAULT_AHEAD_SWAP_PERCENT, DEFAULT_AHEAD_MAX_TURNS, AHEAD_STARTS_PER_GENERATION, AHEAD_START_RANGE, AHEAD_SWAP_RANGE, AHEAD_MAX_TURNS_RANGE, AHEAD_DISCARD_REASONS, DEFAULT_CLAUDE_AHEAD_START_PERCENT, CLAUDE_COMPACT_RESERVE, stepCeiling, compactionMode, autoCompactionOn, aheadPolicy, claudeAheadPolicy, type CompactionMode, type AheadDiscardReason, type AheadConfig, type AheadPolicy, type ClaudeAheadPolicy } from "./compaction-ahead-data"
export {
  BOT_COLORS,
  BOT_SHAPES,
  DEFAULT_COMPACT_AT_TOKENS,
  DEFAULT_FOOTER,
  EXPERIMENTAL_FLAGS,
  FOOTER_OPT_IN,
  FOOTER_SEGMENTS,
  FOOTER_SEGMENT_TIER,
  FOOTER_STATS,
  tierFooter,
  type FooterSegmentTier,
  GOAL_INLINE_OBJECTIVE_CHARS,
  GOAL_MAX_OBJECTIVE_CHARS,
  GOAL_MAX_TOKEN_BUDGET,
  GOAL_STATUSES,
  GOAL_TERMINAL_STATUSES,
  MAX_DRAFT_CHARS,
  TEXT_PUT_MAX_BYTES,
  PROMPT_BODY_MAX_BYTES,
  ATTACHMENT_PART_BYTES,
  MAX_FRAME_BYTES,
  MODEL_ROLES,
  ADVISOR_CHECKPOINTS,
  ADVISOR_DEFAULTS,
  type AdvisorCheckpoint,
  OUTPUT_STYLES,
  PROTOCOL_VERSION,
  REASONING_EFFORTS,
  SERVICE_TIERS,
  SESSION_COLORS,
  type SessionColor,
  type ExperimentalFlag,
  type FooterSegment,
  type GoalStatus,
  type ModelRole,
  type OutputStyle,
  type ReasoningEffort,
  type ServiceTier,
} from "./constants"

export { PACKAGE_SELECTIONS, type PackageSelection } from "./package-authoring-data"
export { PACKAGE_KINDS, PACKAGE_META_ENTRIES, PACKAGE_READ_PATHS, EXECUTABLE_PACKAGE_PATHS, SWITCHABLE_KINDS, exportPathsFor, unknownPackageEntries, type PackageKindId, type PackageKindSpec } from "./package-kinds"
export { versionSatisfies, versionRangeProblem, compatibilityProblem, parseVersion } from "./version-range"
export {
  ACTIVATION_KEYS, ACTIVATION_PROMPT_FILES, ACTIVATION_PANEL_PRESETS, ACTIVATION_DENIED_PROFILE_KEYS, ACTIVATION_ADDITIVE_PROFILE_KEYS, ACTIVATION_FORBIDDEN_MESSAGE, ACTIVATION_STATE_FILE, ACTIVATION_MAX_BYTES, EMPTY_ACTIVATION_STATE,
  activationProblems, activationProfile, activationStateJson, describeChanges, hasLook, keptKey, lookOwner, moduleStem, parseActivationState, resolveActivation, saveLook,
  type Activation, type ActivationPackage, type ActivationResult, type ActivationScope, type ActivationState, type OverrideRow, type ProfileOrigin, type SavedLook, type WaitingLook,
} from "./activation-data"

export {
  PRECEDENCE_SURFACES, PRECEDENCE_MODE, PRECEDENCE_LABELS, conflictRows, describePrecedence, resolvePrecedence,
  type PrecedenceClaim, type PrecedenceEntry, type PrecedenceFacts, type PrecedenceRow, type PrecedenceSurface,
} from "./precedence-data"

export type TrustedDecode = { ok: true; frame: Frame } | { ok: false; error: string }

const KINDS = new Set(["auth", "command", "event", "global", "ack", "error"])

/** Size, JSON, version and envelope-shape checks; the body is trusted to match its kind. */
export function decodeTrustedFrame(line: string): TrustedDecode {
  if (line.length > MAX_FRAME_BYTES || Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) return { ok: false, error: "[PROTOCOL]: frame exceeds MAX_FRAME_BYTES" }
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    return { ok: false, error: "[PROTOCOL]: frame is not valid JSON" }
  }
  if (typeof json !== "object" || json === null) return { ok: false, error: "[PROTOCOL]: frame is not an object" }
  const frame = json as { v?: unknown; kind?: unknown; body?: unknown; id?: unknown }
  if (frame.v !== PROTOCOL_VERSION) return { ok: false, error: "[PROTOCOL]: unsupported frame version" }
  if (typeof frame.kind !== "string" || !KINDS.has(frame.kind)) return { ok: false, error: "[PROTOCOL]: unknown frame kind" }
  if ((frame.kind === "event" || frame.kind === "global" || frame.kind === "command") && (typeof frame.body !== "object" || frame.body === null))
    return { ok: false, error: "[PROTOCOL]: frame without body" }
  if (frame.kind === "auth" && (typeof frame.id !== "string" || typeof (json as { token?: unknown }).token !== "string")) return { ok: false, error: "[PROTOCOL]: invalid auth frame" }
  if (frame.kind === "ack" && typeof frame.id !== "string") return { ok: false, error: "[PROTOCOL]: ack without id" }
  return { ok: true, frame: json as Frame }
}

export function encodeFrame(frame: Frame) {
  return `${JSON.stringify(frame)}\n`
}

export * from "./app-server"
export type { LspInput, LspOperation, LspReport } from "./lsp"
export * from "./review-data"
export type { FormatterFileReport, FormatterStatusReport } from "./formatter"
export { THEME_NAME, MAX_THEME_BYTES, THEME_REQUIRED_ROLES, V1_THEME_ROLES, MARKDOWN_COLOR_ROLES, MARKDOWN_BORDER_ROLES, OVERRIDABLE_COLOR_ROLES, parseMarkdownColors, themeDocument, type ThemeDocument } from "./theme-data"
export { AGENT_CREATE_PERMISSIONS, AGENT_CREATE_NAME, agentName } from "./agent-data"

export * from "./project-data"
export { adaptiveBounds } from "./loop-wire"
export { RENAMED_SETTINGS, RENAMED_FEATURES, RENAMED_TOOLS, currentSettingKeys } from "./settings-renames"
export { projectMessageEvent, revisedEvents } from "./message-projection"

export type { BudgetPolicy, BudgetPrice, BudgetReport, SetupReport, SetupPreset } from "./setup"
export { RELEASE_CHANNELS, type ReleaseChannel, type ReleaseReport } from "./release-data"
export { USAGE_WIDGET_IDS, normalizeUsageWidgets, type UsageWidgetId } from "./usage-widget-data"
export * from "./github-data"
export * from "./git-commit-data"
export * from "./git-actions-data"
export * from "./git-init-data"
export * from "./codegraph-overview-data"
export * from "./quota-data"

export { FILE_VIEW_MAX_BYTES, FILE_VIEW_MAX_ROWS, FILE_VIEW_MAX_LINE, FILE_VIEW_MAX_HITS, FILE_VIEW_MAX_REPLY_BYTES, FILE_VIEW_MAX_ENTRIES, FILE_VIEW_MAX_SCAN, type FileView, type FileViewKind, type FileViewHits, type FileViewEntry } from "./file-view-data"
export { highlight, isHighlighted, HIGHLIGHT_LANGUAGES, lexEntry, sanitizeState, isFreshState, type HighlightState } from "./syntax"
export { ideContext, ideSelectionKey, type IdePosition, type IdeEditorName, type IdeSelection, type IdeReport, type IdeOpenReport } from "./ide-data"
export { SLASH_LAYOUTS, SLASH_GROUPS, slashProfileProblems, type SlashLayout, type SlashGroupId, type SlashGroup, type SlashPreference } from "./slash-menu-data"
export { DEFAULT_WORKTREE_GC_DAYS, effectiveWorktreeGcDays, worktreeCapBytes } from "./worktree-gc-data"
