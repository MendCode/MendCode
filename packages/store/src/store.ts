import { createProjectSyncRecords } from "./project-sync"
import { SessionOwnedElsewhere } from "./session-owned"
import type { createSyncState } from "./sync-state"
import { ITEM_ROWS } from "./item-rows"
import { createLimitCheckpoints } from "./limit-checkpoints"
import { createContinuityRecords } from "./continuity"
import { createMemoryProfiles } from "./memory-profiles"
import { createMemorySharingRecords, sharedMemoryRevision } from "./memory-sharing"
import { createMessageRevisions } from "./message-revisions"
import { createTranscriptPrefix } from "./transcript-prefix"
import { createDeltaFold } from "./delta-fold"
import { Database } from "bun:sqlite"
import { createSettingsHistory } from "./settings-history"
import { openPrivateDatabase } from "./private-database"
import { openReaderDatabase } from "./reader-database"
import { createPrivateFiles } from "./private-files"
import { createEnvironment } from "./environment"
import { createHash, randomUUID } from "node:crypto"
import { createAgentCommandRecords } from "./agent-commands"
import { createSessionBackgroundRecords } from "./session-background"
import { createUsageWidgets } from "./usage-widgets"
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs"
import path from "node:path"
import {
  DEFAULT_AREA,
  MEMORY_PROFILE_REASON,
  RENAMED_SETTINGS,
  createIdFactory,
  currentSettingKeys,
  type MemoryLink,
  type MemoryLinkKind,
  GlobalEvent,
  GoalId,
  Loop,
  MAX_WORKFLOW_RUN_BYTES,
  ModelChoice,
  DreamReport,
  DreamTrigger,
  type DreamRun,
  type EvolutionSuggestion,
  EvolutionReceipt,
  SessionEvent,
  Settings,
  CompactionPatch,
  WorkflowRun,
  type BlobRef,
  type ItemId,
  type MemoryEntry,
  type MemoryId,
  type MemoryProfile,
  type MemoryStatus,
  type PermissionMode,
  type ClientId,
  type QueueId,
  type SessionId,
  type SessionOrigin,
  type TurnId,
} from "@mendcode/protocol"
import { bareText, folderWords, foldText, matchScore, scatteredScore } from "@mendcode/protocol/wire"
import type { GlobalEventDraft, SessionEventDraft } from "@mendcode/kernel"
import { createBlobFiles } from "./blobs"
import { createCodec, parseEvent, unpackEvent, eventFromRow, eventFromColumns, eventPayload, compactEnvelope, compactProfile, INHERITED_PAYLOAD, type EventRow, type OwnEventRow } from "./compress"
import { createEngineHistory } from "./engine-history"
import { createEventEnvelopes } from "./event-envelopes"
import { createTransientEvents } from "./transient-events"
import { createSealedTurns } from "./sealed-turns"
import { createEventObjects, SHARED_MESSAGE_INDEXES } from "./event-objects"
import { createStorageUpkeep, type CompactResult, type StorageExtras } from "./storage-upkeep"
import { createParityRecords } from "./parity-records"
import { createRestartResume } from "./restart-resume"
import { createSessionRecallRecords } from "./session-recall"
import { createSessionStatsRecords } from "./session-stats"
import { createAutomationLedger } from "./automation-ledger"
import { createPermissionRecords } from "./permission-records"
import { createDrafts, draftBlobsSql } from "./drafts"
import { createEmptySessions, EXPLICIT_SESSION_KEY } from "./empty-sessions"
import { createSessionSearch } from "./session-search"
import { createSessionTree } from "./session-tree"
import { createSessionHandoff } from "./session-handoff"
import { createGoals } from "./goals"
import { createUsagePauses } from "./usage-pauses"
import { createAcpSettings } from "./acp-settings"
import { DDL, DEFAULT_PAGE_SIZE, PRAGMAS, SCHEMA_VERSION } from "./schema"
import { createSecrets } from "./secrets"
import { createPromptHistory, type PromptKind } from "./prompt-history"
import { createTurns, type PartialRevert } from "./turns"
import { createUsageInsights } from "./usage-insights"
import { createUsageScopes } from "./usage-scopes"
import { createUsageRecovery } from "./usage-recovery"
import { createUsageCalls } from "./usage-calls"
import { createUsageAuxiliary } from "./usage-auxiliary"
import { createWorkflowDefinitionRecords } from "./workflow-definitions"
import { createWorkflowJournal } from "./workflow-journal"
import { acquireWriterLock } from "./writer-lock"

/** Upper bound for one stored event row. Big content belongs in blobs (A9, FC-36). */
export const MAX_EVENT_BYTES = 80 * 1024

/**
 * Retired switches never invalidate unrelated saved feature overrides. New patches still reject them. `claude_lean` became the
 * `claudeContext` setting, whose unset default is the same lean level, so dropping the switch keeps an opted-in user where they were.
 */
const RETIRED_FEATURES = new Set(["opencode", "cursor", "claude_lean"])
function savedSetting(key: string, value: unknown): unknown {
  if (key !== "features" || !value || typeof value !== "object" || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([id]) => !RETIRED_FEATURES.has(id)))
}

/** The saved entries of a settings payload that still validate, one key at a time; corrupt JSON reads as no settings. */
function validSettings(payload: string | undefined): Record<string, unknown> {
  let raw: Record<string, unknown> = {}
  try {
    const parsed: unknown = payload ? JSON.parse(payload) : {}
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>
  } catch { /* The history keeps the original; a normal write will refuse to replace corrupt JSON. */ }
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(currentSettingKeys(raw))) {
    const kept = savedSetting(key, value)
    if (Settings.safeParse({ [key]: kept }).success) clean[key] = kept
  }
  return clean
}

type MemoryRow = {
  id: string
  scope: string
  directory: string | null
  text: string
  category: string
  status: string
  source: string
  created_at: number
  updated_at: number
  kind: string
  target_id: string | null
  reason: string
  profile: string
  session_id: string | null
  pinned: number
  model_data: string | null
}

function memoryColumns(prefix = "") {
  return ["id", "scope", "directory", "text", "category", "status", "source", "created_at", "updated_at", "kind", "target_id", "reason", "profile", "session_id", "pinned", "model_data"].map((column) => `${prefix}${column} AS ${column}`).join(", ")
}

/**
 * Which memories a listing or search sees: the profile's user scope, the project scope of `directory`, and session
 * scope only when asked for (one session, or `all` for management views). Parameters: ?1 directory, ?2 status, ?3 profile, ?4 session.
 */
const MEMORY_VISIBLE = `((scope = 'user' AND (?3 IS NULL OR profile = ?3)) OR (scope = 'project' AND (?1 IS NULL OR directory = ?1)) OR (scope = 'session' AND ?4 IS NOT NULL AND (?4 = 'all' OR session_id = ?4) AND (?1 IS NULL OR directory = ?1)))`
const MEMORY_SELECT = `SELECT ${memoryColumns()} FROM memories`
/** Links one memory may have, so the graph (and its payload) stays bounded (P11). */
export const MAX_MEMORY_LINKS = 16
/** The stored profile of a memory: '' for personal, so rows from before profiles belong to personal. */
const profileKey = (profile: string | undefined) => (profile === undefined ? null : profile === DEFAULT_AREA ? "" : profile)

/** Why a memory was archived: required, one short line. Rows archived before this stay without one. */
export const MEMORY_ARCHIVE_REASON_MAX = 200
function archiveReason(reason: string | undefined): string {
  const text = reason?.replace(/\s+/g, " ").trim() ?? ""
  if (!text) throw new TypeError("[STORE]: archiving a memory needs a reason")
  return text.slice(0, MEMORY_ARCHIVE_REASON_MAX)
}
const archiveIds = createIdFactory()

function toMemory(row: MemoryRow): MemoryEntry {
  return {
    memoryId: row.id as MemoryId,
    scope: row.scope === "project" || row.scope === "session" ? row.scope : "user",
    ...(row.directory ? { directory: row.directory } : {}),
    ...(row.session_id ? { sessionId: row.session_id as SessionId } : {}),
    ...(row.model_data ? { details: JSON.parse(row.model_data) as MemoryEntry["details"] } : {}),
    text: row.text,
    category: row.category,
    status: row.status === "pending" || row.status === "archived" ? row.status : "saved",
    source: row.source === "agent" ? "agent" : "user",
    ...(row.pinned ? { pinned: true } : {}),
    ...(row.kind === "update" || row.kind === "archive" ? { kind: row.kind } : {}),
    ...(row.target_id ? { targetId: row.target_id as MemoryId } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.profile ? { profile: row.profile } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** User text → FTS5 query: each word quoted (no operator injection) and prefix-matched, all required. */
export function ftsQuery(text: string) {
  const words = text.match(/[\p{L}\p{N}_-]+/gu) ?? []
  return words
    .slice(0, 12)
    .map((word) => `"${word.replaceAll('"', '""')}"*`)
    .join(" ")
}

const STOP_WORDS = new Set(
  "the and for with that this from have has had not but you your are was were will would can could should how what when where why who which into about just also then than them they their there here use using need want make like please para con que los las del una uno por como esto esta pero mas muy sus hay puede quiero necesito favor".split(" "),
)

/**
 * A prompt → FTS5 query where any of its distinctive words may match (OR, prefix-matched, at most 16; stop words and
 * words under 3 letters dropped). `ftsQuery` needs every word, which a whole prompt never satisfies.
 */
export function ftsAnyQuery(text: string) {
  const words = new Set((text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []).filter((word) => word.length >= 3 && !STOP_WORDS.has(word)))
  return [...words]
    .slice(0, 16)
    .map((word) => `"${word.replaceAll('"', '""')}"*`)
    .join(" OR ")
}

const DREAM_RUNS_KEPT = 50
/** `dream.list` sends the report of this many newest runs; older ones are fetched one by one. */
const DREAM_REPORTS_SHOWN = 5
/** A stored digest is a few KB by design (packages/dream); anything bigger is a bug, not data. */
const MAX_DIGEST_PAYLOAD = 16_000
const EVOLUTION_EVIDENCE_DAYS = 30
const EVOLUTION_EVIDENCE_KEPT = 500
const EVOLUTION_PENDING_MAX = 100

type DreamRunRow = { id: number; directory: string; status: string; started_at: number; ended_at: number | null; proposed: number; notes: string | null; error: string | null; started_by: string | null; report: string | null }

function toDreamRun(row: DreamRunRow, withReport: boolean): DreamRun {
  const trigger = DreamTrigger.safeParse(row.started_by)
  const report = withReport && row.report ? DreamReport.safeParse(safeJson(row.report)) : undefined
  return {
    runId: row.id,
    directory: row.directory,
    status: row.status as DreamRun["status"],
    ...(trigger.success ? { trigger: trigger.data } : {}),
    startedAt: row.started_at,
    ...(row.ended_at !== null ? { endedAt: row.ended_at } : {}),
    proposed: row.proposed,
    ...(row.notes ? { notes: row.notes } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(report?.success ? { report: report.data } : {}),
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

type EvolutionSuggestionRow = { id: number; directory: string; kind: string; name: string; description: string; content: string; evidence: number; status: string; created_at: number; resolved_at: number | null; run_id: number | null; policy_revision: string | null; receipt: string | null }

function toSuggestion(row: EvolutionSuggestionRow): EvolutionSuggestion {
  const receipt = EvolutionReceipt.safeParse(row.receipt ? safeJson(row.receipt) : undefined)
  return {
    suggestionId: row.id,
    directory: row.directory,
    kind: row.kind === "instruction" || row.kind === "workflow" ? row.kind : "skill",
    name: row.name,
    description: row.description,
    content: row.content,
    evidence: row.evidence,
    status: row.status === "accepted" || row.status === "rejected" || row.status === "blocked" || row.status === "rolled_back" ? row.status : "pending",
    createdAt: row.created_at,
    ...(row.resolved_at !== null ? { resolvedAt: row.resolved_at } : {}),
    ...(row.run_id !== null ? { runId: row.run_id } : {}),
    hash: createHash("sha256").update(JSON.stringify([row.directory, row.kind, row.name, row.description, row.content, row.evidence, row.policy_revision])).digest("hex"),
    ...(row.policy_revision ? { policyRevision: row.policy_revision } : {}),
    ...(receipt.success ? { receipt: receipt.data } : {}),
  }
}
export { cappedPromptHistoryEntry, PROMPT_HISTORY_LIMIT, PROMPT_HISTORY_MAX_CHARS, type PromptEntry, type PromptKind } from "./prompt-history"

export type UsageDay = {
  day: string
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  costMicros: number
  costUnknownCalls: number
  calls: number
  sessions: number
}

export type UsageActivityDay = { day: string; prompts: number; words: number; aiMs: number; toolMs: number; longestAiMs?: number }
export type UsageTool = { tool: string; calls: number; ms: number; errors: number }

export type StorageSession = { sessionId: string; title: string; directory: string; updatedAt: number; bytes: number }
export type StorageReport = {
  dbBytes: number
  walBytes: number
  blobBytes: number
  blobs: number
  orphanBlobs: number
  orphanBytes: number
  goalFiles: number
  goalBytes: number
  orphanGoalFiles: number
  orphanGoalBytes: number
  sessions: number
  events: number
  eventBytes: number
  engineBytes: number
  otherBytes: number
  freeBytes: number
  autoVacuum: "none" | "full" | "incremental"
  topSessions: StorageSession[]
  /** Fork histories that point at a parent, the messages and bytes they read through it (stored once, in the parent's rows). */
  forkRefs: number
  sharedMessages: number
  sharedBytes: number
  /** Tool output shared between a session and its forks: objects stored once, and the references to them. */
  eventObjects: number
  eventObjectBytes: number
  eventObjectRefs: number
} & StorageExtras
export type StorageCleanResult = {
  dryRun: boolean
  olderThanDays: number
  sessionsRemoved: number
  eventsRemoved: number
  blobsRemoved: number
  goalFilesRemoved: number
  bytesReclaimed: number
  protectedSessions: number
  vacuumed: boolean
}
const DAY_MS = 86_400_000
const CLEAN_BATCH = 25
/** A blob file no row knows about is an abandoned upload only after this long (an attachment may be about to be sent). */
const STRAY_GRACE_MS = 3_600_000
/** The daemon's own sweep of pasted-and-never-sent images waits longer than a manual clean: a draft may sit for days. */
const STRAY_SWEEP_GRACE_MS = 7 * DAY_MS
const TOP_SESSIONS = 10
/** The rows of the `events_requests` index: a question to the user and every event that can settle one. The queries repeat it word for word, or SQLite reads the whole chat instead. */
const settlesRequests = (type: string) => `${type} IN ('server.request', 'server.request.resolved', 'turn.completed', 'turn.failed', 'turn.cancelled', 'turn.interrupted')`
/** Loops in these states are done; every other loop keeps its root session. */
const FINISHED_LOOP_STATES = new Set(["stopped", "completed"])
/** Workflow runs in these states are done: they are kept only up to MAX_FINISHED_WORKFLOWS and their sessions are not protected. */
const FINISHED_WORKFLOW_STATES = ["completed", "failed", "stopped"] as const
const FINISHED_WORKFLOW_SQL = FINISHED_WORKFLOW_STATES.map((state) => `'${state}'`).join(", ")
const MAX_FINISHED_WORKFLOWS = 50

/** The root, task and auditor sessions a workflow run owns. */
function workflowSessionIds(run: WorkflowRun): string[] {
  return [run.rootSessionId, ...run.tasks.flatMap((task) => (task.sessionId ? [task.sessionId] : [])), ...run.verifications.flatMap((verification) => (verification.audit ? [verification.audit.sessionId] : []))]
}

function localDay(at: number) {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

const TRACKED_ITEM_KINDS = new Set(["agent_message", "reasoning", "tool_call"])
const MAX_TOOL_NAME = 64

/** "shell: bun test" → "shell"; raw commands and unnamed titles → "shell"; "editar a, b" → "edit". */
export function toolBucket(tool: string | undefined) {
  const head = (tool ?? "").split(":")[0]!.trim()
  if (/^editar\b/.test(head)) return "edit"
  return /^[A-Za-z][\w.-]*$/.test(head) ? head.slice(0, MAX_TOOL_NAME) : "shell"
}

const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0)

/** The events of a turn a fork at a message takes along: what a transcript draws. */
/** Free pages one idle settled step returns to the file system (8 MB of 4 KB pages). */
const RECLAIM_PAGES_PER_STEP = 2048
const COPIED_EVENT_TYPES = ["turn.started", "turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed", "item.started", "item.delta", "item.completed", "server.request", "server.request.resolved"].map((type) => `'${type}'`).join(", ")

/**
 * The events that are conversation: a session's `updated_at` (its age in the sidebar, its rank in every list) moves only with these.
 * Bookkeeping appended to a session (limit checkpoints, foreground state, permission, goal, usage, compaction and continuity
 * records, revisions) never makes a chat look recently used. `turn.interrupted` is the daemon ending a turn at a restart, not activity.
 */
const ACTIVITY_EVENT_TYPES: ReadonlySet<string> = new Set(["session.created", "queue.added", "turn.started", "turn.completed", "turn.cancelled", "turn.failed", "turn.retrying", "turn.reverted", "turn.restored", "item.started", "item.delta", "item.completed", "server.request", "server.request.resolved"])

const TERMINAL_TURN_EVENTS =new Set(["turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed"])

/** Which sessions a list holds. */
type SessionQuery = { /** All but these. */ except?: readonly SessionId[] | undefined; /** Only these (at most 500). */ ids?: readonly SessionId[] | undefined; limit?: number | undefined; offset?: number | undefined; directory?: string | undefined; roots?: boolean | undefined; since?: number | undefined; search?: string | undefined; find?: string | undefined; typed?: boolean | undefined; agent?: string | undefined; model?: string | undefined; archived?: boolean | undefined; /** Only the archived ones, the one put away last first. */ onlyArchived?: boolean | undefined; hideEmpty?: boolean | undefined }
type FindRow = { id: string; title: string; directory: string; /** The folder on the hub of a copy, the one a list names it by. */ hub: string }
/**
 * The ids of the rows that hold every word in the title, the folder or the id, whatever the capitals and accents (SQLite's `lower`
 * knows neither). The words together, with the spaces they were typed with, come first: a title that is them, one that starts with them, one that holds them, the folder's own
 * name, which a list shows, the rest of its path and the id. Then the words apart, in the same places. Rows of one kind keep their order.
 */
function findRows(rows: readonly FindRow[], phrase: string, words: readonly string[]): string[] {
  const kinds: string[][] = [[], [], [], [], [], [], [], []]
  for (const row of rows) {
    const title = foldText(row.title)
    const at = title.indexOf(phrase)
    if (at >= 0) { kinds[title === phrase ? 0 : at === 0 ? 1 : 2]!.push(row.id); continue }
    const folder = foldText(row.hub || row.directory)
    const name = /[^\\/]*(?=[\\/]*$)/.exec(folder)![0]
    if (name.includes(phrase)) { kinds[3]!.push(row.id); continue }
    const rest = `${folder}\n${row.hub ? `${foldText(row.directory)}\n` : ""}${row.id.toLowerCase()}`
    if (rest.includes(phrase)) { kinds[4]!.push(row.id); continue }
    if (phrase === words[0]) continue
    const apart = words.filter((word) => !title.includes(word))
    if (!apart.length) kinds[5]!.push(row.id)
    else if (apart.every((word) => name.includes(word))) kinds[6]!.push(row.id)
    else if (apart.every((word) => rest.includes(word))) kinds[7]!.push(row.id)
  }
  return kinds.flat()
}
/** The ids of the rows a list finds by what it shows, the title and the folder's own name, in the order the terminal draws them (`matchScore`); when none holds the words, the ones whose title has their letters in order. A chat with no title is not listed. */
function shownRows(rows: readonly FindRow[], query: string, words: readonly string[]): string[] {
  const more = words.length > 1 ? words : []
  const found: Array<{ id: string; score: number }> = []
  const loose: typeof found = []
  for (const row of rows) {
    const title = row.title.trim()
    if (!title) continue
    const folder = folderWords(row.hub || row.directory)
    const lower = foldText(title)
    const score = matchScore(lower, bareText(title), foldText(folder), bareText(folder), query, more)
    if (score) found.push({ id: row.id, score })
    else if (!found.length) {
      const letters = scatteredScore(lower, bareText(title), query)
      if (letters) loose.push({ id: row.id, score: letters })
    }
  }
  return (found.length ? found : loose).sort((a, b) => b.score - a.score).map((row) => row.id)
}
type SessionRow = { id: SessionId; title: string; directory: string; created_at: number; updated_at: number; last_seq: number; parent_id: string | null; archived_at: number | null; origin: SessionOrigin | null; last_human_at: number | null; launched_by: string | null }

/**
 * Who started a session, read in the same statement as its row: the parent of a sub-agent, the session whose shell ran `run --bg`, or
 * the one that opened it with the `threads` tool. A fork is not one (see `session_forks`).
 */
const LAUNCHED_BY = "COALESCE(parent_id, (SELECT l.launcher FROM session_launchers l WHERE l.id = sessions.id), (SELECT m.value FROM meta m WHERE m.key = 'session.started-by:' || sessions.id)) AS launched_by"

/** The summary fields for who created a session and when a person last typed in it; none for a row that predates them. */
const originFields = (row: Pick<SessionRow, "origin" | "last_human_at">) => ({
  ...(row.origin ? { origin: row.origin } : {}),
  ...(row.last_human_at !== null ? { lastHumanAt: row.last_human_at } : {}),
})

/** First line of the first message, trimmed to a readable title. */
export function titleFrom(text: string) {
  const line = text.trim().split("\n")[0]!.replace(/\s+/g, " ")
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line
}

/** Additive, idempotent migrations for databases created by earlier builds. */
function migrate(db: Database) {
  const columns = (table: string) => new Set(db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name))
  const sessions = columns("sessions")
  if (!sessions.has("active_turn")) db.run("ALTER TABLE sessions ADD COLUMN active_turn TEXT")
  if (!sessions.has("updated_at")) {
    db.run("ALTER TABLE sessions ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
    db.run("UPDATE sessions SET updated_at = created_at")
  }
  if (!sessions.has("permission_mode")) db.run("ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'ask'")
  if (!sessions.has("model")) db.run("ALTER TABLE sessions ADD COLUMN model TEXT")
  if (!sessions.has("effort")) db.run("ALTER TABLE sessions ADD COLUMN effort TEXT")
  if (!sessions.has("model_options")) db.run("ALTER TABLE sessions ADD COLUMN model_options TEXT")
  if (!sessions.has("agent")) db.run("ALTER TABLE sessions ADD COLUMN agent TEXT")
  if (!sessions.has("archived_at")) db.run("ALTER TABLE sessions ADD COLUMN archived_at INTEGER")
  if (!sessions.has("pinned_at")) db.run("ALTER TABLE sessions ADD COLUMN pinned_at INTEGER")
  if (!sessions.has("lifecycle")) db.run("ALTER TABLE sessions ADD COLUMN lifecycle TEXT")
  if (!sessions.has("fanout")) db.run("ALTER TABLE sessions ADD COLUMN fanout TEXT")
  // Who created the session and when a person last typed in it; null on rows made before they were recorded (docs/sessions.md).
  if (!sessions.has("origin")) db.run("ALTER TABLE sessions ADD COLUMN origin TEXT")
  if (!sessions.has("last_human_at")) db.run("ALTER TABLE sessions ADD COLUMN last_human_at INTEGER")
  if (!columns("queue_items").has("kind")) db.run("ALTER TABLE queue_items ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'")
  const memories = columns("memories")
  if (!memories.has("kind")) db.run("ALTER TABLE memories ADD COLUMN kind TEXT NOT NULL DEFAULT 'new'")
  if (!memories.has("target_id")) db.run("ALTER TABLE memories ADD COLUMN target_id TEXT")
  if (!memories.has("reason")) db.run("ALTER TABLE memories ADD COLUMN reason TEXT NOT NULL DEFAULT ''")
  if (!memories.has("profile")) db.run("ALTER TABLE memories ADD COLUMN profile TEXT NOT NULL DEFAULT ''")
  if (!memories.has("session_id")) db.run("ALTER TABLE memories ADD COLUMN session_id TEXT")
  if (!memories.has("pinned")) db.run("ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
  if (!memories.has("model_data")) db.run("ALTER TABLE memories ADD COLUMN model_data TEXT")
  db.run("CREATE INDEX IF NOT EXISTS memories_session ON memories(session_id) WHERE session_id IS NOT NULL")
  const dreamRuns = columns("dream_runs")
  if (!dreamRuns.has("started_by")) db.run("ALTER TABLE dream_runs ADD COLUMN started_by TEXT")
  if (!dreamRuns.has("report")) db.run("ALTER TABLE dream_runs ADD COLUMN report TEXT")
  if (!columns("evolution_evidence").has("fingerprint")) db.run("ALTER TABLE evolution_evidence ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''")
  if (!columns("evolution_suggestions").has("policy_revision")) db.run("ALTER TABLE evolution_suggestions ADD COLUMN policy_revision TEXT")
  if (!columns("evolution_suggestions").has("receipt")) db.run("ALTER TABLE evolution_suggestions ADD COLUMN receipt TEXT")
  db.run("CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(updated_at DESC)")
  for (const index of SHARED_MESSAGE_INDEXES) db.run(index)
  // A start reads the turns and dream runs the previous daemon left open: a handful each, found without reading every row.
  db.run("CREATE INDEX IF NOT EXISTS sessions_active_turn ON sessions(id) WHERE active_turn IS NOT NULL")
  db.run("CREATE INDEX IF NOT EXISTS dream_runs_running ON dream_runs(id) WHERE status = 'running'")
  // A chat's sub-agents: every tree, count and cleanup asks for them, and each read the whole table of sessions.
  db.run("CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_id, id) WHERE parent_id IS NOT NULL")
  // What a chat still asks the user is read for every row of every list: found among its requests and what settles them, not by
  // reading the chat's events (one chat of 140,000 took 1.6 s from a cold disk, with every terminal waiting).
  db.run(`CREATE INDEX IF NOT EXISTS events_requests ON events(session_id, seq, type) WHERE ${settlesRequests("type")}`)
  // The empty-chat check (empty-sessions.ts) starts from the untitled root chats: a few ids, so the start's cleanup and a listing that hides them never read every session.
  db.run("CREATE INDEX IF NOT EXISTS sessions_blank ON sessions(id) WHERE parent_id IS NULL AND title = ''")
  if (!columns("queue_items").has("authority_text")) db.run("ALTER TABLE queue_items ADD COLUMN authority_text TEXT")
  if (!columns("turn_files").has("after_mode")) db.run("ALTER TABLE turn_files ADD COLUMN after_mode INTEGER")
  if (!columns("turn_files").has("after_skip_reason")) db.run("ALTER TABLE turn_files ADD COLUMN after_skip_reason TEXT")
  if (!columns("prompt_history").has("kind")) db.run("ALTER TABLE prompt_history ADD COLUMN kind TEXT NOT NULL DEFAULT 'sent'")
  if (!columns("undo_stack").has("partial")) db.run("ALTER TABLE undo_stack ADD COLUMN partial TEXT")
  if (!columns("goals").has("plan")) db.run("ALTER TABLE goals ADD COLUMN plan TEXT")
  clearRecipeCompactionRole(db)
  restoreSessionAges(db)
  return sessions.has("huddle_member")
}

/**
 * Until bookkeeping events stopped moving `updated_at`, a bulk append (a limit checkpoint written to every session at once) gave
 * hundreds of chats the same recent age. Once: each session's age goes back to the time of its latest conversation event still in its
 * log. A session whose conversation events are gone from the log keeps what it has; an age is only ever lowered.
 */
function restoreSessionAges(db: Database) {
  const types = [...ACTIVITY_EVENT_TYPES].map((type) => `'${type}'`).join(", ")
  const latest = `(SELECT e.at FROM events e WHERE e.session_id = sessions.id AND e.type IN (${types}) ORDER BY e.seq DESC LIMIT 1)`
  if (!db.query("SELECT 1 FROM meta WHERE key = 'session-age-restored'").get()) db.transaction(() => {
    db.run(`UPDATE sessions SET updated_at = ${latest} WHERE ${latest} < updated_at`)
    db.run("INSERT OR IGNORE INTO meta(key, value) VALUES ('session-age-restored', '1')")
  })()
  // A session whose old events were compacted away still has its turns: its age is the newest of its last conversation event and
  // its last turn, never older than its creation. Only a bumped age goes down; one with neither keeps what it has.
  if (db.query("SELECT 1 FROM meta WHERE key = 'session-age-restored-turns'").get()) return
  const turn = "(SELECT MAX(t.at) FROM turns t WHERE t.session_id = sessions.id)"
  const real = `MAX(COALESCE(${latest}, 0), COALESCE(${turn}, 0), created_at)`
  db.transaction(() => {
    db.run(`UPDATE sessions SET updated_at = ${real} WHERE (${latest} IS NOT NULL OR ${turn} IS NOT NULL) AND ${real} < updated_at`)
    db.run("INSERT OR IGNORE INTO meta(key, value) VALUES ('session-age-restored-turns', '1')")
  })()
}

/**
 * The built-in recipes used to bind `compaction` to gpt-6-luna on low or medium effort, which gave that role a request of its own
 * and no prompt cache to reuse. A saved role that equals one of those bindings came from applying a recipe, not from a choice:
 * it is removed once, so the role follows the session's model again. Any other saved value is the user's own and stays.
 */
const RECIPE_COMPACTION_BINDINGS = [{ model: "gpt-6-luna", effort: "low" }, { model: "gpt-6-luna", effort: "medium" }]
function clearRecipeCompactionRole(db: Database) {
  const done = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'recipe-compaction-role-cleared'").get()
  if (done) return
  const row = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()
  db.transaction(() => {
    if (row) {
      try {
        const saved = JSON.parse(row.payload) as { models?: Record<string, unknown> }
        const role = saved.models?.compaction as Record<string, unknown> | undefined
        const fromRecipe = role && typeof role === "object" && RECIPE_COMPACTION_BINDINGS.some((binding) => Object.keys(role).length === 2 && role.model === binding.model && role.effort === binding.effort)
        if (fromRecipe && saved.models) {
          delete saved.models.compaction
          if (Object.keys(saved.models).length === 0) delete saved.models
          db.query("UPDATE settings SET payload = ? WHERE id = 1").run(JSON.stringify(saved))
        }
      } catch { /* unreadable settings are reported by `invalid()`, not rewritten here */ }
    }
    db.query("INSERT OR IGNORE INTO meta(key, value) VALUES ('recipe-compaction-role-cleared', '1')").run()
  })()
}

function blobRefsOf(event: SessionEvent): BlobRef[] {
  if (event.type === "message.revised") return [...(event.snapshot.blob ? [event.snapshot.blob] : []), ...(event.snapshot.attachments ?? [])]
  if (event.type !== "item.completed") return []
  return [...(event.blob ? [event.blob] : []), ...(event.attachments ?? [])]
}

const MODEL_IMAGE_CACHE_BYTES = 512 * 1024 * 1024
// Reserve decoder memory before reading the original, never for cache hits or uploads.
let availableDecoders = 2
const decoderWaiters: Array<() => void> = []
async function decodeImage<T>(run: () => Promise<T>) {
  if (availableDecoders) availableDecoders--
  else await new Promise<void>(resolve => decoderWaiters.push(resolve))
  try { return await run() } finally {
    const next = decoderWaiters.shift()
    if (next) next(); else availableDecoders++
  }
}

function completeWebp(bytes: Buffer) {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString("ascii", 8, 12) !== "WEBP") return false
  let image = false, at = 12
  while (at + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(at + 4), kind = bytes.toString("ascii", at, at + 4)
    if ((kind === "VP8 " && size >= 10) || (kind === "VP8L" && size >= 5)) image = true
    at += 8 + size + (size % 2)
  }
  return image && at === bytes.length
}

/**
 * The single writer of MendCode state (P1). Implements the kernel's event sinks: every append
 * assigns `seq`, validates, persists and updates projections in one transaction, so pages read
 * precomputed rows instead of scanning history (A8).
 */
export function openStore(options: { dir: string; /** Only to read, beside the process that writes: no lock, and nothing it does while opening is written (reader-database.ts). */ reader?: boolean; unpackImage?: (bytes: Uint8Array) => Promise<Uint8Array>; warn?: (message: string) => void; now?: () => number; dayOf?: (at: number) => string; /** Streamed deltas share commits (private-database.ts, `group`): the daemon, the only writer of its data directory while it runs. */ groupCommits?: boolean; /** false writes the uncompressed legacy forms (how the "before" size is measured); reading handles both. */ compress?: boolean; /** Page size of a database created now (an existing file keeps its own); 4096 was the size before 16384. */ pageSize?: number; /** The opening header check of blobs and private files waits for `privacy.checkFiles()` (the daemon runs it once it listens); an interrupted conversion still resumes at open. */ deferFileCheck?: boolean }) {
  if (!options.reader) mkdirSync(options.dir, { recursive: true })
  const now = options.now ?? Date.now
  const dayOf = options.dayOf ?? localDay
  const lock = options.reader ? { release() {} } : acquireWriterLock(path.join(options.dir, "mendd.lock"))
  let privateDb: ReturnType<typeof openPrivateDatabase> | undefined
  try {
  const dbPath = path.join(options.dir, "mendd.db")
  privateDb = options.reader ? openReaderDatabase(options.dir, dbPath) : openPrivateDatabase(options.dir, dbPath)
  const privacyDatabase = privateDb
  const privacyFiles = { beforeConvert: () => beginConversion(privacyDatabase.enabled()), enabled: privacyDatabase.enabled, sealed: privacyDatabase.sealed, warn: (message: string) => options.warn?.(message) }
  const blobs = createBlobFiles(path.join(options.dir, "blobs"), { ...privacyFiles, materialized: (sha, bytes) => {
    if (typeof bytes === "number") restoredImage(sha, bytes)
    forgetCold("image", sha)
  } })
  const privateFiles = createPrivateFiles(options.dir, privacyFiles)
  const imageDir = path.join(options.dir, "model-images")
  let imageBytes: number | undefined
  function trimModelImages(limit = MODEL_IMAGE_CACHE_BYTES) {
    if (!existsSync(imageDir) || !lstatSync(imageDir).isDirectory()) return
    const files: { file: string; size: number; used: number }[] = []
    let total = 0
    for (const hash of readdirSync(imageDir)) {
      if (!/^[a-f0-9]{64}$/.test(hash)) continue
      const file = path.join(imageDir, hash), stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1) continue
      if (!blobs.has(hash)) { rmSync(file, { force: true }); continue }
      files.push({ file, size: stat.size, used: stat.mtimeMs })
      total += stat.size
    }
    if (total > limit) for (const entry of files.sort((a, b) => a.used - b.used)) {
      rmSync(entry.file, { force: true })
      total -= entry.size
      if (total <= limit) break
    }
    imageBytes = total
  }
  type Picture = { bytes: Uint8Array; mime: string }
  // Share only in-flight work for identical originals. No decoded or encoded image stays resident.
  const converting = new Map<string, Promise<Picture>>()
  async function modelImage(ref: BlobRef, convert: (bytes: Uint8Array) => Promise<Uint8Array | undefined>): Promise<Picture> {
    const hash = ref.sha256
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid image reference")
    const original = async () => ({ bytes: await blobs.readAsync(hash, options.unpackImage), mime: ref.mime })
    if (ref.mime !== "image/png" && ref.mime !== "image/jpeg") return original()
    const active = converting.get(hash)
    if (active) return active
    const file = path.join(imageDir, hash)
    const work = async () => {
      if (existsSync(file)) {
        try {
          const bytes = privateFiles.read(file)
          if (bytes && ((bytes.length === 1 && bytes[0] === 0) || completeWebp(bytes))) {
            const time = new Date()
            try { utimesSync(file, time, time) } catch { /* read-only cache */ }
            return bytes.length === 1 ? original() : { bytes, mime: "image/webp" }
          }
        } catch { /* A damaged copy can be regenerated from the original. */ }
      }
      return decodeImage(async () => {
        const source = await original()
        let bytes: Uint8Array | undefined
        try { bytes = await convert(source.bytes) } catch { return source }
        if (!bytes?.length) return source
        const smaller = bytes.length < source.bytes.length
        try {
          if (blobs.has(hash)) {
            mkdirSync(imageDir, { recursive: true, mode: 0o700 })
            if (!lstatSync(imageDir).isDirectory()) return source
            privateFiles.write(file, smaller ? bytes : Uint8Array.of(0))
            if (imageBytes === undefined || (imageBytes += statSync(file).size) > MODEL_IMAGE_CACHE_BYTES) trimModelImages(MODEL_IMAGE_CACHE_BYTES * 0.9)
          }
        } catch { /* A read-only cache must not block a request. */ }
        return smaller ? { bytes, mime: "image/webp" } : source
      })
    }
    const pending = work().finally(() => converting.delete(hash))
    converting.set(hash, pending)
    return pending
  }
  function removeBlob(hash: string) {
    const freed = blobs.remove(hash)
    if (/^[a-f0-9]{64}$/.test(hash)) rmSync(path.join(imageDir, hash), { force: true })
    return freed
  }
  const environment = createEnvironment(options.dir, now)
  const db = privateDb.db
  function packingEnabled() {
    const days = validSettings(db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id=1").get()?.payload).coldAfterDays
    return typeof days === "number" && days > 0
  }
  // Older attachment readers stop at blobs.bytes. Keep the original SHA and event references.
  function restoredImage(sha: string, bytes: number) {
    db.query("UPDATE blobs SET bytes=? WHERE sha256=? AND bytes<>?").run(bytes, sha, bytes)
  }
  /** The counted savings described replaced history. The packing cursor and thaw markers stay. */
  function forgetColdSizes(sessionId: string) {
    db.query("DELETE FROM meta WHERE key=?").run(`cold.part:text:${sessionId}`)
  }
  function forgetCold(kind: "text" | "image" | "claude", id: string) {
    db.query("DELETE FROM meta WHERE key=?").run(`cold.part:${kind}:${id}`)
    if (kind === "text") db.query("DELETE FROM meta WHERE key IN (?,?)").run(`cold.text.v1:${id}`, `cold.group:${id}`)
  }
  // Only a database that has no tables yet takes a new page size. A table whose rows are keyed by text (events) keeps a
  // payload over about a quarter of a page in overflow pages, so 4 KB pages turned every 1.2 KB event into 8 KB on disk
  // (measured: 16 KB pages hold the same synthetic sessions in two thirds of the space, at the same write speed).
  db.run(`PRAGMA page_size = ${options.pageSize ?? DEFAULT_PAGE_SIZE}`)
  for (const pragma of PRAGMAS) db.run(pragma)
  db.run(DDL)
  const settingsHistory = createSettingsHistory(db, now)
  let hasHuddleColumn = migrate(db)
  // NULL never joined, 0 left the last room, 1 still belongs to a room.
  const huddleMembers = new Map<string, 0 | 1 | null>()
  /** Which room a session's next delivery starts at, so busy rooms never keep another one waiting for good. */
  const huddleTurn = new Map<SessionId, number>()
  function dropHuddleMemberships(id: string) {
    if (hasHuddleColumn) {
      db.query("DELETE FROM huddle_reservations WHERE holder = ? AND huddle_id IN (SELECT huddle_id FROM huddle_members WHERE session_id = ?)").run(id, id)
      db.query("DELETE FROM huddle_members WHERE session_id = ?").run(id)
    }
  }
  const transcript = createTranscriptPrefix(db)
  const eventObjects = createEventObjects(db)
  const sealedTurns = createSealedTurns(db)
  const messages = createMessageRevisions(db, eventObjects.load, transcript.parentsOf, (sessionId, itemId) => sealedTurns.item(sessionId, itemId))
  const deltaFold = createDeltaFold(db, eventObjects.load, (sessionId, seq) => sealedTurns.rowAt(sessionId, seq))
  const transientEvents = createTransientEvents(db)
  const eventEnvelopes = createEventEnvelopes(db)
  db.run("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?)", [String(SCHEMA_VERSION)])

  function matchMemories(match: string, options: { directory?: string; limit?: number; profile?: string; session?: SessionId | "all" }): Array<{ memory: MemoryEntry; rank: number }> {
    return db
      .query<MemoryRow & { rank: number }, [string, string | null, number, string | null, string | null]>(
        `SELECT ${memoryColumns("m.")}, memories_fts.rank AS rank FROM memories_fts JOIN memories m ON m.id = memories_fts.memory_id
         WHERE memories_fts MATCH ?1 AND m.status = 'saved' AND ((m.scope = 'user' AND (?4 IS NULL OR m.profile = ?4)) OR (m.scope = 'project' AND (?2 IS NULL OR m.directory = ?2)) OR (m.scope = 'session' AND ?5 IS NOT NULL AND (?5 = 'all' OR m.session_id = ?5) AND (?2 IS NULL OR m.directory = ?2))) ORDER BY rank LIMIT ?3`,
      )
      .all(match, options.directory ?? null, options.limit ?? 20, profileKey(options.profile), options.session ?? null)
      .map((row) => ({ memory: toMemory(row), rank: row.rank }))
  }

  /** A deleted session takes its session-scope memories (and their FTS rows and links) with it. */
  function dropSessionMemories(sessionId: string) {
    const ids = db.query<{ id: string }, [string]>("SELECT id FROM memories WHERE session_id = ?").all(sessionId)
    for (const { id } of ids) {
      db.query("DELETE FROM memories_fts WHERE memory_id = ?").run(id)
      db.query("DELETE FROM memory_links WHERE from_id = ?1 OR to_id = ?1").run(id)
      db.query("DELETE FROM memories WHERE id = ?").run(id)
    }
  }

  const memorySharing = createMemorySharingRecords(db)
  const memoryProfiles = createMemoryProfiles(db, now)
  db.run("CREATE TABLE IF NOT EXISTS memory_revision_bases (proposal_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE, revision TEXT NOT NULL) WITHOUT ROWID")

  /**
   * One page of a session's log, newest or oldest first. `events_read` (own events UNION ALL the forked prefix) cannot
   * be paged through directly: SQLite builds the whole view for the session and sorts it before applying LIMIT (30,000
   * rows and about 20 ms for a 10,000-message session, in whichever process runs the query). Each branch is cut to the
   * page on its own index first and only those rows are merged; the rows are the same as the view's.
   */
  const eventsPage = (order: "ASC" | "DESC", bound: ">" | "<" | undefined) => {
    const where = bound ? `session_id = ?1 AND seq ${bound} ?2` : "session_id = ?1"
    const prefixWhere = bound ? `p.session_id = ?1 AND p.seq ${bound} ?2` : "p.session_id = ?1"
    const limit = bound ? "?3" : "?2"
    return `SELECT session_id, seq, type, at, payload FROM (
      SELECT session_id, seq, type, at, payload FROM (SELECT session_id, seq, type, at, payload FROM events WHERE ${where} ORDER BY seq ${order} LIMIT ${limit})
      UNION ALL
      SELECT session_id, seq, type, at, payload FROM (SELECT p.session_id, p.seq, e.type, e.at, ${INHERITED_PAYLOAD} AS payload FROM transcript_prefix p JOIN events e ON e.session_id = p.parent_id AND e.seq = p.parent_seq WHERE ${prefixWhere} ORDER BY p.seq ${order} LIMIT ${limit})
    ) ORDER BY seq ${order} LIMIT ${limit}`
  }
  /** The same page for a session without an inherited transcript: one primary-key range, no merge sort. */
  const ownEventsPage = (order: "ASC" | "DESC", bound: ">" | "<" | undefined) =>
    `SELECT seq, type, at, payload FROM events WHERE ${bound ? `session_id = ?1 AND seq ${bound} ?2` : "session_id = ?1"} ORDER BY seq ${order} LIMIT ${bound ? "?3" : "?2"}`
  const ownEvent = (sessionId: string) => (row: OwnEventRow) => eventFromColumns(sessionId, row.seq, row.at, row.type, row.payload, eventObjects.load)
  /** A session's own rows after `afterSeq`: its sealed prefix (sealed-turns.ts) first, then `events`. */
  function ownAfter(sessionId: string, afterSeq: number, limit: number): OwnEventRow[] {
    const sealed = sealedTurns.sealedThrough(sessionId)
    if (afterSeq >= sealed) return q.readOwnAfter.all(sessionId, afterSeq, limit)
    const rows = sealedTurns.after(sessionId, afterSeq, limit)
    return rows.length < limit ? rows.concat(q.readOwnAfter.all(sessionId, sealed, limit - rows.length)) : rows
  }
  function ownRange(sessionId: string, afterSeq: number, through: number): OwnEventRow[] {
    const sealed = sealedTurns.sealedThrough(sessionId)
    if (afterSeq >= sealed) return q.readOwnRange.all(sessionId, afterSeq, through)
    return sealedTurns.rows(sessionId, afterSeq, Math.min(through, sealed)).concat(through > sealed ? q.readOwnRange.all(sessionId, sealed, through) : [])
  }
  /** The newest `limit` own rows before `beforeSeq` (or overall), ascending. */
  function ownBefore(sessionId: string, beforeSeq: number | undefined, limit: number): OwnEventRow[] {
    const rows = (beforeSeq === undefined ? q.readOwnNewest.all(sessionId, limit) : q.readOwnBefore.all(sessionId, beforeSeq, limit)).reverse()
    const sealed = sealedTurns.sealedThrough(sessionId)
    if (!sealed || rows.length >= limit) return rows
    const below = Math.min(beforeSeq ?? Number.MAX_SAFE_INTEGER, rows[0]?.seq ?? Number.MAX_SAFE_INTEGER, sealed + 1)
    return sealedTurns.before(sessionId, below, limit - rows.length).concat(rows)
  }

  const q = {
    lastSeq: db.query<{ last_seq: number }, [string]>("SELECT last_seq FROM sessions WHERE id = ?"),
    setSeq: db.query("UPDATE sessions SET last_seq = ?1, updated_at = CASE WHEN ?4 THEN ?2 ELSE updated_at END WHERE id = ?3"),
    autoTitle: db.query("UPDATE sessions SET title = ? WHERE id = ? AND title = ''"),
    queuedCount: db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM queue_items WHERE session_id = ?"),
    queueInsert: db.query("INSERT OR REPLACE INTO queue_items(session_id, queue_id, position, text, attachments, kind, authority_text) VALUES (?, ?, 1000000, ?, ?, ?, ?)"),
    queueKeep: db.query("UPDATE queue_items SET position = ? WHERE session_id = ? AND queue_id = ?"),
    setActiveTurn: db.query("UPDATE sessions SET active_turn = ? WHERE id = ?"),
    insertSession: db.query("INSERT INTO sessions(id, directory, title, parent_id, created_at, origin) VALUES (?, ?, ?, ?, ?, ?)"),
    markHuman: db.query("UPDATE sessions SET last_human_at = ? WHERE id = ?"),
    insertEvent: db.query("INSERT INTO events(session_id, seq, type, at, payload) VALUES (?, ?, ?, ?, ?)"),
    readAfter: db.query<EventRow, [string, number, number]>(eventsPage("ASC", ">")),
    readBefore: db.query<EventRow, [string, number, number]>(eventsPage("DESC", "<")),
    readNewest: db.query<EventRow, [string, number]>(eventsPage("DESC", undefined)),
    hasTranscriptPrefix: db.query<{ one: number }, [string]>("SELECT 1 AS one FROM transcript_prefix WHERE session_id = ? LIMIT 1"),
    readOwnAfter: db.query<OwnEventRow, [string, number, number]>(ownEventsPage("ASC", ">")),
    readOwnBefore: db.query<OwnEventRow, [string, number, number]>(ownEventsPage("DESC", "<")),
    readOwnNewest: db.query<OwnEventRow, [string, number]>(ownEventsPage("DESC", undefined)),
    readOwnRange: db.query<OwnEventRow, [string, number, number]>("SELECT seq, type, at, payload FROM events WHERE session_id = ? AND seq > ? AND seq <= ? ORDER BY seq"),
    recentUsage: db.query<OwnEventRow, [string, number]>(
      "SELECT e.seq, e.type, e.at, e.payload FROM events e WHERE e.session_id = ? AND e.type = 'usage.recorded' AND NOT EXISTS (SELECT 1 FROM turns_read t WHERE t.session_id = e.session_id AND t.turn_id = json_extract(e.payload, '$.turnId') AND t.reverted = 1) ORDER BY e.seq DESC LIMIT ?",
    ),
    revertedTurn: db.query<{ one: number }, [string, string]>("SELECT 1 AS one FROM turns_read WHERE session_id = ? AND turn_id = ? AND reverted = 1"),
    newestGlobal: db.query<{ gseq: number; type: string }, []>("SELECT gseq, type FROM global_events ORDER BY gseq DESC LIMIT 1"),
    insertGlobal: db.query("INSERT INTO global_events(gseq, type, at, payload) VALUES (?, ?, ?, ?)"),
    dropGlobal: db.query("DELETE FROM global_events WHERE gseq = ?"),
    upsertUsage: db.query(`
      INSERT INTO usage_daily(day, provider, model, input, output, reasoning, cache_read, cache_write, cost_micros, cost_unknown_calls, calls)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(day, provider, model) DO UPDATE SET
        input = input + excluded.input, output = output + excluded.output, reasoning = reasoning + excluded.reasoning,
        cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
        cost_micros = cost_micros + excluded.cost_micros, cost_unknown_calls = cost_unknown_calls + excluded.cost_unknown_calls,
        calls = calls + 1`),
    bumpPrompt: db.query(`
      INSERT INTO usage_activity(day, prompts, words) VALUES (?, 1, ?)
      ON CONFLICT(day) DO UPDATE SET prompts = prompts + 1, words = words + excluded.words`),
    bumpAi: db.query("INSERT INTO usage_activity(day, ai_ms) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET ai_ms = ai_ms + excluded.ai_ms"),
    bumpResponsePeak: db.query("INSERT INTO usage_response_peaks(day, longest_ms) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET longest_ms = MAX(longest_ms, excluded.longest_ms)"),
    bumpToolTime: db.query("INSERT INTO usage_activity(day, tool_ms) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET tool_ms = tool_ms + excluded.tool_ms"),
    bumpTool: db.query(`
      INSERT INTO usage_tools(day, tool, calls, ms, errors) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(day, tool) DO UPDATE SET calls = calls + 1, ms = ms + excluded.ms, errors = errors + excluded.errors`),
    sessionDay: db.query("INSERT OR IGNORE INTO usage_session_days(day, session_id) VALUES (?, ?)"),
    bumpDaySessions: db.query("INSERT INTO usage_days(day, sessions) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET sessions = sessions + 1"),
    upsertQuota: db.query(
      "INSERT INTO quota_latest(provider, fetched_at, payload) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload WHERE excluded.fetched_at >= quota_latest.fetched_at",
    ),
    insertBlob: db.query("INSERT OR IGNORE INTO blobs(sha256, bytes, mime, created_at) VALUES (?, ?, ?, ?)"),
    insertBlobRef: db.query("INSERT OR IGNORE INTO blob_refs(sha256, session_id) VALUES (?, ?)"),
  }

  const insights = createUsageInsights({ db, dayOf })
  insights.backfill()
  const usageScopes = createUsageScopes({ db, dayOf, toolBucket })
  insights.recountTokens()
  const usageCalls = createUsageCalls({ db, dayOf })
  usageCalls.backfill()
  const usageAuxiliary = createUsageAuxiliary({ db, dayOf })
  const codec = createCodec({ enabled: options.compress ?? true, objects: eventObjects })
  const engineHistory = createEngineHistory(db)
  function appendNativeRows(sessionId: SessionId, from: number, messages: unknown[]) {
    for (let i = 0; i < messages.length; i++) engineHistory.insert(sessionId, "native", from + i, codec.packText(JSON.stringify(messages[i])))
  }
  const turns = createTurns({ db, codec, history: engineHistory, load: eventObjects.load, writeTurn: transcript.writeTurn })
  const upkeep = createStorageUpkeep({ db, codec, turns, now, objects: eventObjects })
  // The per-turn projection is built once from the log written before it existed; afterwards every append keeps it current.
  if (!db.query("SELECT 1 FROM meta WHERE key = 'turns_backfill'").get()) {
    db.transaction(() => {
      turns.backfill()
      db.run("INSERT OR IGNORE INTO meta(key, value) VALUES ('turns_backfill', '1')")
    })()
  }
  const agentCommands = createAgentCommandRecords(db, now)
  const continuity = createContinuityRecords(db)
  const parity = createParityRecords(db)
  const restartResume = createRestartResume(db)
  const sessionBackground = createSessionBackgroundRecords(db, now, sealedTurns)
  const recall = createSessionRecallRecords(db, eventObjects.load, transcript.parentsOf, (sessionId, filter) => sealedTurns.thaw(sessionId, filter ? { filter } : {}))
  const sessionStats = createSessionStatsRecords(db, (sessionId, filter) => sealedTurns.thawOwn(sessionId, { filter }), (sessionId) => sealedTurns.summary(sessionId))
  const sessionSearch = createSessionSearch(db, eventObjects.load, sealedTurns)
  const automationLedger = createAutomationLedger(db)
  const workflowJournal = createWorkflowJournal(db)
  // Existing projections can seed available evidence, never reconstruct their missing event history.
  // Only the ids are read at open (their primary key index): a payload is read and parsed for a run the ledger does not know yet.
  db.transaction(() => {
    for (const row of db.query<{ payload: string }, []>("SELECT payload FROM workflows WHERE id IN (SELECT id FROM workflows WHERE id NOT IN (SELECT owner FROM automation_ledger_heads WHERE scope = 'workflow'))").all()) {
      const parsed = WorkflowRun.safeParse(JSON.parse(row.payload))
      if (parsed.success && !automationLedger.known("workflow", parsed.data.workflowId)) automationLedger.workflow(parsed.data, undefined, false)
    }
    for (const row of db.query<{ payload: string }, []>("SELECT payload FROM loops WHERE id IN (SELECT id FROM loops WHERE id NOT IN (SELECT owner FROM automation_ledger_heads WHERE scope = 'loop'))").all()) {
      const parsed = Loop.safeParse(JSON.parse(row.payload))
      if (parsed.success && !automationLedger.known("loop", parsed.data.loopId)) automationLedger.loop(parsed.data, undefined, false)
    }
  })()
  const drafts = createDrafts({ db, now })
  /** The agents a new chat starts as by default (global and per project): a session on one of them has no setting of its own. */
  const defaultAgents = () => {
    const payload = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()?.payload
    if (!payload) return []
    try {
      const settings = JSON.parse(payload) as { defaultAgent?: unknown; projectConfig?: Record<string, { defaultAgent?: unknown } | undefined> }
      return [...new Set([settings.defaultAgent, ...Object.values(settings.projectConfig ?? {}).map((project) => project?.defaultAgent)].filter((name): name is string => typeof name === "string" && name.length > 0))]
    } catch {
      return []
    }
  }
  const emptySessions = createEmptySessions({ db, agents: defaultAgents })
  function sessionFilter(options: SessionQuery) {
    const where: string[] = []
    const values: Array<string | number> = []
    if (options.hideEmpty) {
      const empty = emptySessions.condition("sessions", { many: true })
      where.push(`NOT (${empty.sql})`)
      values.push(...empty.params)
    }
    if (options.ids) { where.push("id IN (SELECT value FROM json_each(?))"); values.push(JSON.stringify(options.ids)) }
    if (options.except?.length) { where.push("id NOT IN (SELECT value FROM json_each(?))"); values.push(JSON.stringify(options.except)) }
    if (options.onlyArchived) where.push("archived_at IS NOT NULL")
    else if (!options.archived) where.push("archived_at IS NULL")
    if (options.roots !== false) where.push("parent_id IS NULL")
    if (options.directory) { where.push("directory = ?"); values.push(options.directory) }
    if (options.since !== undefined) { where.push("MAX(updated_at, created_at) >= ?"); values.push(options.since) }
    if (options.search !== undefined) { where.push("instr(lower(title), lower(?)) > 0"); values.push(options.search) }
    // The copy of a hub's chat made before copies kept who wrote has no date: it counts as a person's.
    if (options.typed) {
      // Only a machine that ever synced has the table of copies.
      const copies = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_sessions'").get()
      where.push(copies ? "(last_human_at IS NOT NULL OR id IN (SELECT session_id FROM sync_sessions WHERE role = 'mirror'))" : "last_human_at IS NOT NULL")
    }
    if (options.agent !== undefined) { where.push("COALESCE(agent, CASE WHEN permission_mode = 'plan' THEN 'plan' ELSE 'build' END) = ?"); values.push(options.agent) }
    if (options.model !== undefined) { where.push("substr(model, 1, length(?)) = ?"); values.push(options.model, options.model) }
    const filter = where.length ? ` WHERE ${where.join(" AND ")}` : ""
    const order = `ORDER BY ${options.onlyArchived ? "archived_at" : "updated_at"} DESC, id DESC`
    return { filter, values, order }
  }
  const findWords = (options: SessionQuery) => foldText(options.find ?? "").split(/\s+/).filter(Boolean)
  function ranked(options: SessionQuery, shownOnly = false): string[] {
    const words = findWords(options)
    if (!words.length) return []
    const { filter, values, order } = sessionFilter(options)
    // Only a machine that syncs has the table of copies, and only since they keep their folder the column.
    const copies = db.query("SELECT 1 FROM pragma_table_info('sync_sessions') WHERE name = 'hub_dir'").get()
    const hub = copies ? "COALESCE((SELECT hub_dir FROM sync_sessions WHERE session_id = sessions.id AND role = 'mirror'), '')" : "''"
    const rows = db.query<FindRow, Array<string | number>>(`SELECT id, title, directory, ${hub} AS hub FROM sessions${filter} ${order}`).all(...values)
    return shownOnly ? shownRows(rows, foldText(options.find!).trim(), words) : findRows(rows, foldText(options.find!), words)
  }
  const sessionTree = createSessionTree({ db, now })
  const handoff = createSessionHandoff({ db, now })
  const goals = createGoals({ db, now })
  const usagePauses = createUsagePauses(db)
  const acpSettings = createAcpSettings(options.dir)
  /**
   * The validated view of the saved settings text. The daemon reads settings over a thousand times between start and the
   * end of a first turn, and parsing and validating every key each time made tens of MB of garbage per turn. The row is
   * still read on every call, so a write from any process is seen at once. Each caller gets its own copy, made from the clean
   * view's JSON text: the values are plain JSON, and parsing the text is a third of the cost of `structuredClone`.
   */
  let settingsView: { payload: string | undefined; json: string } | undefined
  /** `current` with `patch` merged (`null` removes a key) and validated; `saveAcp` writes the ACP part, which lives in its own file. */
  const mergedSettings = (current: Settings, patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...current }
    patch = currentSettingKeys(patch)
    if ("compaction" in patch) CompactionPatch.parse(patch)
    delete next.acpAgents
    const saveAcp = "acpAgents" in patch ? acpSettings.prepare(patch.acpAgents) : undefined
    for (const [key, value] of Object.entries(patch)) {
      if (key === "acpAgents") continue
      if (value === null) delete next[key]
      else next[key] = value
    }
    return { valid: Settings.parse(next), saveAcp }
  }
  const secrets = createSecrets({ db, dir: options.dir, now })

  const newestGlobal = q.newestGlobal.get()
  let gseq = newestGlobal?.gseq ?? 0
  /**
   * The global event this store kept last, other than a settings change. Global events are read back only as the newest gseq and
   * the settings history (`usageCalls.settingsHistory`): each one is kept until the next arrives, so a workflow's or a quota's
   * updates through a night do not pile up rows nobody reads. Rows from before are removed while idle (`pruneGlobalEvents`).
   */
  let keptGlobal = newestGlobal && newestGlobal.type !== "settings.changed" ? newestGlobal.gseq : undefined

  /** Items started but not completed, per session. Bounded: a session's entry is dropped when its turn ends or it is deleted. */
  const openItems = new Map<string, Map<string, { kind: string; at: number; tool?: string }>>()

  /** Prompt recall (↑) per project, bounded to PROMPT_HISTORY_LIMIT entries per directory (P11). */
  const promptHistory = createPromptHistory({ db })
  /** A queued entry as the user typed it: a shell line keeps its `!` of `!!command`, an expanded command its `/name args`. */
  function recordQueued(event: Extract<SessionEvent, { type: "queue.added" }>) {
    const typed = event.displayText ?? event.text
    const kind: PromptKind = event.shell ? "shell" : event.displayText !== undefined && /^\/[a-z0-9]/i.test(typed) ? "command" : "sent"
    promptHistory.record(event.sessionId, event.shell && event.local ? `!${typed}` : typed, event.at, kind)
  }

  /** Session sync (sync-state.ts): refuses a write to a session another machine owns. Unset unless sync is on. */
  let writeGuard: ((sessionId: SessionId, type: string) => string | undefined) | undefined
  /**
   * `ingest`: an event copied from the machine that owns the session, stored at its own `seq` (gaps allowed, never at or below
   * the stored end) and kept out of this machine's usage statistics.
   */
  const appendSession = db.transaction((draft: SessionEventDraft, importedAt?: number, ingest?: { seq: number }) => {
    const row = q.lastSeq.get(draft.sessionId)
    if (!row) throw new RangeError(`[STORE]: unknown session ${draft.sessionId}`)
    if (writeGuard && !ingest) {
      const refusal = writeGuard(draft.sessionId, draft.type)
      if (refusal) throw new SessionOwnedElsewhere(refusal)
    }
    if (ingest && ingest.seq <= row.last_seq) throw new RangeError(`[STORE]: synced event ${ingest.seq} is not after the stored end ${row.last_seq}`)
    const event = SessionEvent.parse({ ...draft, seq: ingest?.seq ?? row.last_seq + 1, at: importedAt ?? now() })
    if (event.type === "item.completed" && event.meta?.firstDeltaAt === undefined && Object.keys(event.meta ?? {}).length < 16) {
      const firstDeltaAt = deltaFold.firstAt(event.sessionId, event.itemId)
      if (firstDeltaAt !== undefined) event.meta = { ...event.meta, firstDeltaAt }
    }
    const payload = JSON.stringify(event)
    if (payload.length > MAX_EVENT_BYTES) throw new RangeError(`[STORE]: event ${event.type} is ${payload.length} bytes; use the blob store`)
    const open = event.type === "item.completed" || event.type === "item.delta" ? openItems.get(event.sessionId)?.get(event.itemId) : undefined
    const packed = codec.packEvent(event, payload, open?.kind === "tool_call")
    const ref = packed === payload ? undefined : JSON.parse(packed).zref as string | undefined
    if (ref) eventObjects.refer(ref, event.sessionId)
    q.insertEvent.run(event.sessionId, event.seq, event.type, event.at, compactProfile(compactEnvelope(packed, event), event.type))
    deltaFold.fold(event)
    transientEvents.record(event)
    if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.cancelled" || event.type === "turn.interrupted") sealedTurns.noteEnd(event.sessionId)
    q.setSeq.run(event.seq, event.at, event.sessionId, ACTIVITY_EVENT_TYPES.has(event.type) ? 1 : 0)
    if (event.type === "item.started" && TRACKED_ITEM_KINDS.has(event.kind)) {
      let items = openItems.get(event.sessionId)
      if (!items) openItems.set(event.sessionId, (items = new Map()))
      const tool = event.meta?.tool
      items.set(event.itemId, { kind: event.kind, at: event.at, ...(typeof tool === "string" ? { tool } : {}) })
    }
    if (event.type === "item.completed") {
      const items = openItems.get(event.sessionId)
      const started = items?.get(event.itemId)
      if (started && ingest) items!.delete(event.itemId)
      else if (started) {
        items!.delete(event.itemId)
        const ms = Math.max(0, event.at - started.at)
        const day = dayOf(event.at)
        if (started.kind === "tool_call") {
          q.bumpToolTime.run(day, ms)
          q.bumpTool.run(day, toolBucket(started.tool), ms, event.status === "error" ? 1 : 0)
        } else {
          q.bumpAi.run(day, ms)
          q.bumpResponsePeak.run(day, ms)
        }
      }
    }
    if (event.type === "queue.added") {
      q.queueInsert.run(event.sessionId, event.queueId, event.text, JSON.stringify(event.attachments), event.compact ? "compact" : event.notice ? "notice" : event.shell ? "shell" : "message", event.authorityText ?? null)
      // A queued /compact or system notice is not a prompt: it neither counts as usage nor titles the session.
      if (!event.compact && !event.notice && ingest) {
        q.autoTitle.run(titleFrom(event.text), event.sessionId)
        if (event.origin === "tui" && !event.program) q.markHuman.run(event.at, event.sessionId)
      }
      else if (!event.compact && !event.notice) {
        q.bumpPrompt.run(dayOf(event.at), wordCount(event.text))
        q.autoTitle.run(titleFrom(event.text), event.sessionId)
        if (event.origin === "tui" && !event.program) q.markHuman.run(event.at, event.sessionId)
        recordQueued(event)
      }
    }
    if (event.type === "queue.edited") db.query("UPDATE queue_items SET text = ? WHERE session_id = ? AND queue_id = ?").run(event.text, event.sessionId, event.queueId)
    if (event.type === "queue.changed") {
      const keep = new Set(event.queue.map((entry) => entry.queueId))
      const rows = db.query<{ queue_id: string }, [string]>("SELECT queue_id FROM queue_items WHERE session_id = ?").all(event.sessionId)
      for (const row of rows) if (!keep.has(row.queue_id as never)) db.query("DELETE FROM queue_items WHERE session_id = ? AND queue_id = ?").run(event.sessionId, row.queue_id)
      event.queue.forEach((entry, position) => q.queueKeep.run(position, event.sessionId, entry.queueId))
    }
    if (event.type === "session.workspace.changed") db.query("UPDATE sessions SET directory = ? WHERE id = ?").run(event.directory, event.sessionId)
    // A copied session keeps this machine's permission mode: the other machine's choice is authority this one never granted.
    if (event.type === "session.permission" && !ingest) db.query("UPDATE sessions SET permission_mode = ? WHERE id = ?").run(event.mode, event.sessionId)
    if (event.type === "turn.started") q.setActiveTurn.run(event.turnId, event.sessionId)
    else if (TERMINAL_TURN_EVENTS.has(event.type)) {
      q.setActiveTurn.run(null, event.sessionId)
      openItems.delete(event.sessionId)
    }
    if (event.type === "usage.recorded" && !ingest) {
      const day = dayOf(event.at)
      q.upsertUsage.run(day, event.provider, event.model, event.input, event.output, event.reasoning, event.cacheRead, event.cacheWrite, event.costMicros ?? 0, event.costMicros === undefined ? 1 : 0)
      if (q.sessionDay.run(day, event.sessionId).changes === 1) q.bumpDaySessions.run(day)
    }
    if (!ingest) {
      insights.record(event)
      usageScopes.record(event)
      usageCalls.record(event)
    }
    turns.record(event)
    messages.record(event)
    for (const ref of blobRefsOf(event)) {
      q.insertBlob.run(ref.sha256, ref.bytes, ref.mime, event.at)
      q.insertBlobRef.run(ref.sha256, event.sessionId)
    }
    return event
  })

  const appendGlobal = db.transaction((draft: GlobalEventDraft) => {
    const event = GlobalEvent.parse({ ...draft, gseq: gseq + 1, at: now() })
    q.insertGlobal.run(event.gseq, event.type, event.at, JSON.stringify(event))
    gseq = event.gseq
    if (event.type !== "settings.changed") {
      if (keptGlobal !== undefined) q.dropGlobal.run(keptGlobal)
      keptGlobal = event.gseq
    }
    if (event.type === "quota.snapshot") q.upsertQuota.run(event.provider, event.fetchedAt, JSON.stringify(event))
    return event
  })

  /** `origin` is who created the session; a caller that names none is the daemon's own work (`auto`), and `null` records none (an import of older data). */
  const createSession = db.transaction((input: { id: SessionId; directory: string; title: string; parentId?: SessionId; origin?: SessionOrigin | null }) => {
    const origin = input.origin === undefined ? "auto" : input.origin
    q.insertSession.run(input.id, input.directory, input.title, input.parentId ?? null, now(), origin)
    return appendSession({
      type: "session.created",
      sessionId: input.id,
      directory: input.directory,
      title: input.title,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(origin ? { origin } : {}),
    })
  })

  const num1 = (sql: string) => Number(Object.values(db.query<Record<string, number>, []>(sql).get() ?? { n: 0 })[0] ?? 0)

  const unsent = `${draftBlobsSql} UNION SELECT json_extract(value, '$.sha256') FROM queue_items, json_each(queue_items.attachments)`
  /** Files in the blob store that no `blobs` row owns (abandoned uploads, partial writes), old enough to be safe. */
  function strayFiles(graceMs = STRAY_GRACE_MS, files = blobs.scan()) {
    const cutoff = Date.now() - graceMs
    const owned = db.query<{ n: number }, [string]>("SELECT 1 AS n FROM blobs WHERE sha256 = ?")
    const loose = files.filter((file) => file.mtimeMs <= cutoff && !owned.get(file.name))
    if (!loose.length) return []
    // An image attached to an unsent draft or to a message still waiting in the queue has no `blobs` row yet; it is kept like an owned one.
    const known = new Set(db.query<{ sha256: string }, []>(`WITH unsent(sha256) AS (${unsent}) SELECT sha256 FROM unsent`).all().map((row) => row.sha256))
    return loose.filter((file) => !known.has(file.name))
  }

  function removeOrphanBlobs(graceMs?: number) {
    const orphans = db.query<{ sha256: string; bytes: number }, []>(`SELECT sha256, bytes FROM blobs WHERE sha256 NOT IN (SELECT sha256 FROM blob_refs) AND sha256 NOT IN (${unsent})`).all()
    let freedBytes = 0
    for (const blob of orphans) {
      db.query("DELETE FROM blobs WHERE sha256 = ?").run(blob.sha256)
      freedBytes += removeBlob(blob.sha256)
    }
    // Strays are decided after the rows above are gone, so a just-orphaned blob is not counted twice.
    const strays = strayFiles(graceMs)
    for (const file of strays) {
      removeBlob(file.name)
      freedBytes += file.bytes
    }
    return { removed: orphans.length + strays.length, freedBytes }
  }

  function fileSize(file: string) {
    return existsSync(file) ? statSync(file).size : 0
  }

  /** Only regular objective files in our goals folder; keep every live session's current and historical goals. */
  function goalFiles(removing: ReadonlySet<string> = new Set()) {
    const root = path.join(options.dir, "goals")
    if (!existsSync(root) || !lstatSync(root).isDirectory()) return []
    const files = readdirSync(root).flatMap((name) => {
      if (!name.endsWith(".md") || !GoalId.safeParse(name.slice(0, -3)).success) return []
      const file = path.join(root, name)
      const stat = lstatSync(file)
      return stat.isFile() ? [{ file, bytes: stat.size }] : []
    })
    if (!files.length) return []
    const liveFiles = new Set<string>()
    const keep = (sessionId: string, goalId: string, file: string | null) => {
      if (removing.has(sessionId)) return
      liveFiles.add(path.join(root, `${goalId}.md`))
      if (file) liveFiles.add(path.resolve(file))
    }
    for (const row of db.query<{ session_id: string; id: string; objective_file: string | null }, []>("SELECT g.session_id, g.id, g.objective_file FROM goals g JOIN sessions s ON s.id = g.session_id").all()) keep(row.session_id, row.id, row.objective_file)
    // History is capped in the goals table; its session events still own older objective files.
    for (const row of db.query<{ session_id: string; id: string; file: string | null }, []>("SELECT e.session_id, json_extract(e.payload, '$.goal.goalId') AS id, json_extract(e.payload, '$.goal.objectiveFile') AS file FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.type = 'goal.changed'").all()) keep(row.session_id, row.id, row.file)
    for (const row of sealedTurns.everyRow(["goal.changed"])) {
      const goal = (JSON.parse(row.payload) as { goal?: { goalId?: string; objectiveFile?: string } }).goal
      keep(row.session_id, goal?.goalId as string, goal?.objectiveFile ?? null)
    }
    return files.map((file) => ({ ...file, orphan: !liveFiles.has(file.file) }))
  }

  type Conversion = { target: boolean; scanned: boolean; blobs: string[]; files: string[] }
  const savedConversion = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'privacy_conversion'").get()
  let conversion: Conversion | undefined = savedConversion ? JSON.parse(savedConversion.value) : undefined
  function saveConversion(next?: Conversion) {
    // FULL commits the intent before any file changes, including when SQLite uses WAL.
    const synchronous = db.query<{ synchronous: number }, []>("PRAGMA synchronous").get()!.synchronous
    db.run("PRAGMA synchronous = FULL")
    try {
      if (next) db.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('privacy_conversion', ?)", [JSON.stringify(next)])
      else db.run("DELETE FROM meta WHERE key = 'privacy_conversion'")
      conversion = next
    } finally { db.run(`PRAGMA synchronous = ${synchronous}`) }
  }
  function beginConversion(target: boolean) {
    if (!conversion || conversion.target !== target) saveConversion({ target, scanned: false, blobs: [], files: [] })
  }
  function convertFiles(opening = false) {
    const thorough = !!conversion || !opening
    if (conversion) privacyDatabase.set(conversion.target)
    const selected = conversion?.scanned ? conversion : undefined
    blobs.convert(opening && !conversion, selected?.blobs)
    privateFiles.convert(selected?.files, opening && !thorough)
    // A cheap header scan may discover an old interrupted conversion. Cover earlier files too.
    if (!thorough && (conversion || blobs.pending.size || privateFiles.pending.size)) {
      beginConversion(privacyDatabase.enabled())
      blobs.convert()
      privateFiles.convert()
    }
    if (blobs.pending.size || privateFiles.pending.size) {
      saveConversion({ target: privacyDatabase.enabled(), scanned: true,
        blobs: [...blobs.pending].map((file) => path.basename(file)),
        files: [...privateFiles.pending].map((file) => path.relative(path.resolve(options.dir), file)) })
    } else if (conversion) saveConversion()
  }
  privateDb.start()
  // The header check reads every blob's first bytes: thousands of files in a long-used data directory, seconds on a busy disk.
  // Deferred, reads already accept either form (blobs.ts `read`); an interrupted conversion has its list and resumes here.
  let fileCheck: "due" | "running" | "done" = options.reader || options.deferFileCheck && !conversion ? "due" : "done"
  let fileChecking: Promise<void> | undefined
  let closed = false
  if (fileCheck === "done") convertFiles(true)
  return {
    openHuddleStore(factory: typeof import("./huddles").createHuddleStore) {
      return factory(db, { hasColumn: () => hasHuddleColumn, addedColumn: () => { hasHuddleColumn = true }, changed: (id, member) => { huddleMembers.set(id, member ? 1 : 0) } })
    },
    huddleMember(sessionId: SessionId) { return huddleMembers.get(sessionId) === 1 },
    huddleToolSeen(sessionId: SessionId) { return huddleMembers.get(sessionId) != null },
    commitHuddleTail(sessionId: SessionId, expectedLength: number, view: Pick<ReturnType<typeof import("./huddles").createHuddleStore>, "ensureSchema" | "list" | "pending" | "confirm">, format: (pages: { room: string; text: string }[]) => unknown[]) {
      view.ensureSchema()
      return db.transaction(() => {
        if (engineHistory.count(sessionId, "native") !== expectedLength) throw new Error("Huddle history length changed")
        const rooms = view.list(sessionId)
        if (!rooms.ok) throw new Error(rooms.message)
        // One page's size for all the rooms together: what does not fit stays unconfirmed for the next call.
        let left = 32768
        const first = (huddleTurn.get(sessionId) ?? 0) % (rooms.rooms.length || 1)
        huddleTurn.set(sessionId, first + 1)
        const pages = [...rooms.rooms.slice(first), ...rooms.rooms.slice(0, first)].flatMap((room) => {
          if (left <= 0) return []
          let page = view.pending(sessionId, room, left)
          if (!page.ok) throw new Error(page.message)
          if (page.requiredBytes) {
            if (left < 32768) return []
            page = view.pending(sessionId, room, page.requiredBytes)
          }
          if (!page.ok || page.requiredBytes) throw new Error(page.ok ? "Huddle page too large" : page.message)
          left -= Buffer.byteLength(page.text, "utf8")
          return [{ room, ...page }]
        })
        const visible = pages.filter((page) => page.text).map(({ room, text }) => ({ room, text }))
        const tail = visible.length ? format(visible) : []
        appendNativeRows(sessionId, expectedLength, tail)
        for (const page of pages) { const result = view.confirm(sessionId, page.room, page.receipt); if (!result.ok) throw new Error(result.message) }
        return tail
      }).immediate()
    },
    sessionSink: {
      append: (draft: SessionEventDraft) => {
        // A streamed delta shares its commit with the rest of this turn of the event loop (private-database.ts, `group`).
        if (options.groupCommits && draft.type === "item.delta") return privacyDatabase.groupWrite(() => appendSession(draft))
        return appendSession(draft)
      },
    },
    projectSync: createProjectSyncRecords(db, appendSession, engineHistory, eventObjects.load, deltaFold, sealedTurns),
    /**
     * Session sync's own tables, opened only by the lazily loaded sync module (it passes the factory, so nothing of it loads with
     * the store). Installs the write guard that keeps one writer per session.
     */
    openSyncState(factory: typeof createSyncState, guard: (sessionId: SessionId, type: string) => string | undefined) {
      writeGuard = guard
      return factory(db, now)
    },
    closeSyncState() { writeGuard = undefined },
    /**
     * A device's daemon start, before session sync has loaded: the copies of the hub's chats refuse every local write from the
     * first one (a restart's own repairs included) until sync installs its guard. A data dir that never synced reads nothing.
     */
    guardMirrors() {
      if (writeGuard) return
      // Read once at start: prepared here and finalized, never kept in the statement cache.
      const once = <T>(sql: string) => { const statement = db.prepare<T, []>(sql); try { return statement.all() } finally { statement.finalize() } }
      if (!once("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_sessions'").length) return
      const mirrors = new Set(once<{ session_id: string }>("SELECT session_id FROM sync_sessions WHERE role = 'mirror'").map((row) => row.session_id))
      if (mirrors.size) writeGuard = (sessionId) => mirrors.has(sessionId) ? "[SYNC]: this session is a copy of the sync hub's chat; nothing is written to it here" : undefined
    },
    /** Why a local write of `type` to the session would be refused now (session sync), or undefined. */
    writeRefusal: (sessionId: SessionId, type: string) => writeGuard?.(sessionId, type),
    automationLedger,
    messages,
    /** Revision, model history and history marks commit together; no half-edited conversation. */
    reviseMessage(draft: Extract<SessionEventDraft, { type: "message.revised" }>, history?: { messages: unknown[]; removed: number[] }) {
      return db.transaction(() => {
        if (history) {
          engineHistory.cut(draft.sessionId, "native", 0)
          forgetColdSizes(draft.sessionId)
          history.messages.forEach((message, i) => engineHistory.insert(draft.sessionId, "native", i, codec.packText(JSON.stringify(message))))
          for (const turn of turns.list(draft.sessionId)) {
            const mark = turn.history?.native
            if (typeof mark === "number") turns.setHistory(draft.sessionId, turn.turnId, { ...turn.history, native: mark - history.removed.filter((i) => i < mark).length })
          }
        }
        db.query("DELETE FROM undo_stack WHERE session_id = ?").run(draft.sessionId)
        db.query("DELETE FROM undone_messages WHERE session_id = ?").run(draft.sessionId)
        return appendSession(draft) as import("@mendcode/protocol").MessageRevision
      })()
    },
    permissionRecords: createPermissionRecords(db, now, eventObjects.load, sealedTurns),
    globalSink: { append: (draft: GlobalEventDraft) => appendGlobal(draft) },
    createSession,
    /** A validated transcript enters atomically, with fresh IDs and its original event times. */
    importTranscript(input: { id: SessionId; directory: string; title: string; createdAt: number; events: Array<SessionEventDraft & { at: number }>; messages: unknown[]; origin: { sourceSessionId: string; truncated: boolean; sanitized: boolean } }) {
      try {
        db.transaction(() => {
          q.insertSession.run(input.id, input.directory, input.title, null, input.createdAt, null)
          appendSession({ type: "session.created", sessionId: input.id, directory: input.directory, title: input.title, imported: input.origin }, input.createdAt)
          for (const { at, ...event } of input.events) appendSession(event as SessionEventDraft, at)
          const insert = db.query("INSERT INTO engine_messages(session_id, engine, idx, payload) VALUES (?, 'native', ?, ?)")
          input.messages.forEach((message, i) => insert.run(input.id, i, codec.packText(JSON.stringify(message))))
        })()
      } finally { openItems.delete(input.id) }
    },
    hasSession(sessionId: SessionId) {
      return q.lastSeq.get(sessionId) !== null
    },
    /** Sessions whose last turn never reached a terminal event (daemon crash/kill). */
    /** Session summaries for the picker, newest activity first (indexed; no event scan). */
    memorySharing,
    memories: {
      get(memoryId: MemoryId) {
        const row = db.query<MemoryRow, [string]>(`${MEMORY_SELECT} WHERE id = ?`).get(memoryId)
        return row ? toMemory(row) : undefined
      },
      /**
       * User scope plus the project scope of `directory` (all projects when omitted), newest first. With `profile`, only
       * that profile's user memories (profiles keep their memory apart); without it, every profile's. Session-scope
       * memories appear only with `session` (one session's, or `all`).
       */
      list(options: { directory?: string; status?: MemoryStatus; profile?: string; session?: SessionId | "all" } = {}): MemoryEntry[] {
        return db
          .query<MemoryRow, [string | null, string | null, string | null, string | null]>(`${MEMORY_SELECT} WHERE ${MEMORY_VISIBLE} AND (?2 IS NULL OR status = ?2) ORDER BY updated_at DESC, id DESC`)
          .all(options.directory ?? null, options.status ?? null, profileKey(options.profile), options.session ?? null)
          .map(toMemory)
      },
      add(entry: Omit<MemoryEntry, "createdAt" | "updatedAt">) {
        const at = now()
        if (entry.status === "archived") archiveReason(entry.reason)
        db.transaction(() => {
          db.query("INSERT INTO memories(id, scope, directory, text, category, status, source, created_at, updated_at, kind, target_id, reason, profile, session_id, pinned, model_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            entry.memoryId,
            entry.scope,
            entry.directory ?? null,
            entry.text,
            entry.category,
            entry.status,
            entry.source,
            at,
            at,
            entry.kind ?? "new",
            entry.targetId ?? null,
            entry.reason ?? "",
            profileKey(entry.profile) ?? "",
            entry.sessionId ?? null,
            entry.pinned ? 1 : 0,
            entry.details ? JSON.stringify(entry.details) : null,
          )
          db.query("INSERT INTO memories_fts(memory_id, text, category) VALUES (?, ?, ?)").run(entry.memoryId, entry.text, entry.category)
          if (entry.status === "pending" && entry.targetId && (entry.kind === "update" || entry.kind === "archive")) {
            const target = db.query<MemoryRow, [string]>(`${MEMORY_SELECT} WHERE id = ?`).get(entry.targetId)
            db.query("INSERT INTO memory_revision_bases VALUES (?, ?)").run(entry.memoryId, target ? sharedMemoryRevision(toMemory(target)) : "missing")
          }
        })()
      },
      update(memoryId: MemoryId, patch: { text?: string; category?: string; status?: MemoryStatus; pinned?: boolean; details?: MemoryEntry["details"]; reason?: string }) {
        const current = db.query<MemoryRow, [string]>(`${MEMORY_SELECT} WHERE id = ?`).get(memoryId)
        if (!current) return false
        // Archiving records why; the reason of a memory that is already archived stays as it was.
        const reason = patch.status === "archived" && current.status !== "archived" ? archiveReason(patch.reason) : current.reason
        const next = { text: patch.text ?? current.text, category: patch.category ?? current.category, status: patch.status ?? current.status, pinned: patch.pinned === undefined ? current.pinned : patch.pinned ? 1 : 0 }
        // Only a saved memory stays pinned: archiving it or returning it to review unpins it.
        if (next.status !== "saved") next.pinned = 0
        db.transaction(() => {
          db.query("UPDATE memories SET text = ?, category = ?, status = ?, pinned = ?, reason = ?, model_data = ?, updated_at = ? WHERE id = ?").run(next.text, next.category, next.status, next.pinned, reason, patch.details ? JSON.stringify(patch.details) : current.model_data, now(), memoryId)
          db.query("UPDATE memories_fts SET text = ?, category = ? WHERE memory_id = ?").run(next.text, next.category, memoryId)
          if (next.text !== current.text || next.status !== current.status && next.status !== "saved" && reason !== MEMORY_PROFILE_REASON) memoryProfiles.forget(memoryId)
        })()
        return true
      },
      /**
       * Moves a memory to another place (scope, directory, session, profile) in one statement. Its id, text, status, pin
       * and links stay, so the graph around it is untouched. Returns false when the memory does not exist.
       */
      move(memoryId: MemoryId, place: { scope: MemoryEntry["scope"]; directory?: string | undefined; sessionId?: SessionId | undefined; profile?: string | undefined }) {
        const scoped = {
          directory: place.scope === "user" ? null : (place.directory ?? null),
          sessionId: place.scope === "session" ? (place.sessionId ?? null) : null,
          profile: place.scope === "user" ? (profileKey(place.profile) ?? "") : "",
        }
        return db.transaction(() => {
          memoryProfiles.forget(memoryId)
          return db.query("UPDATE memories SET scope = ?, directory = ?, session_id = ?, profile = ?, updated_at = ? WHERE id = ?").run(place.scope, scoped.directory, scoped.sessionId, scoped.profile, now(), memoryId).changes > 0
        })()
      },
      /**
       * Saved memories pinned in one place: a profile (user scope), a directory (project) or a session, not counting
       * `exceptId`. Pins are capped per place, so what is always injected stays bounded.
       */
      pinnedIn(place: { scope: MemoryEntry["scope"]; directory?: string | undefined; profile?: string | undefined; sessionId?: SessionId | undefined }, exceptId?: MemoryId): number {
        const where = place.scope === "user" ? "scope = 'user' AND profile = ?2" : place.scope === "project" ? "scope = 'project' AND directory = ?2" : "scope = 'session' AND session_id = ?2"
        const key = place.scope === "user" ? (profileKey(place.profile) ?? "") : place.scope === "project" ? (place.directory ?? null) : (place.sessionId ?? null)
        return db.query<{ n: number }, [string, string | null]>(`SELECT COUNT(*) AS n FROM memories WHERE ${where} AND status = 'saved' AND pinned = 1 AND id <> ?1`).get(exceptId ?? "", key)?.n ?? 0
      },
      delete(memoryId: MemoryId) {
        return db.transaction(() => {
          memoryProfiles.forget(memoryId)
          db.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memoryId)
          db.query("DELETE FROM memory_links WHERE from_id = ?1 OR to_id = ?1").run(memoryId)
          return db.query("DELETE FROM memories WHERE id = ?").run(memoryId).changes > 0
        })()
      },
      /** Links touching any of `memoryIds` (both ends must be among them). */
      links(memoryIds: readonly MemoryId[]): MemoryLink[] {
        if (!memoryIds.length) return []
        const wanted = new Set<string>(memoryIds)
        return db
          .query<{ from_id: string; to_id: string; kind: string; created_at: number }, []>("SELECT from_id, to_id, kind, created_at FROM memory_links ORDER BY created_at, from_id")
          .all()
          .filter((row) => wanted.has(row.from_id) && wanted.has(row.to_id))
          .map((row) => ({ from: row.from_id as MemoryId, to: row.to_id as MemoryId, kind: row.kind as MemoryLinkKind, createdAt: row.created_at }))
      },
      /**
       * Links two memories, replacing any link between them (either direction). Symmetric kinds are stored lowest id
       * first. Refused (undefined) for a self link, an unknown memory, or a memory already at MAX_MEMORY_LINKS.
       */
      link(input: { from: MemoryId; to: MemoryId; kind: MemoryLinkKind }): MemoryLink | undefined {
        if (input.from === input.to) return undefined
        const symmetric = input.kind === "related" || input.kind === "conflicts"
        const [from, to] = symmetric && input.to < input.from ? [input.to, input.from] : [input.from, input.to]
        return db.transaction(() => {
          const known = db.query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM memories WHERE id IN (?, ?)").get(from, to)?.n ?? 0
          if (known < 2) return undefined
          db.query("DELETE FROM memory_links WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)").run(from, to)
          const degree = (id: string) => db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM memory_links WHERE from_id = ?1 OR to_id = ?1").get(id)?.n ?? 0
          if (degree(from) >= MAX_MEMORY_LINKS || degree(to) >= MAX_MEMORY_LINKS) return undefined
          const createdAt = now()
          db.query("INSERT INTO memory_links(from_id, to_id, kind, created_at) VALUES (?, ?, ?, ?)").run(from, to, input.kind, createdAt)
          return { from, to, kind: input.kind, createdAt }
        })()
      },
      unlink(a: MemoryId, b: MemoryId): boolean {
        return db.query("DELETE FROM memory_links WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)").run(a, b).changes > 0
      },
      /**
       * Accepts or rejects a pending Dream revision (kind update/archive) in one transaction. The proposal row is
       * always removed; accepting applies it to the target if that memory is still saved, otherwise nothing changes.
       */
      resolveRevision(memoryId: MemoryId, accept: boolean): { result: "not_a_revision" } | { result: "rejected" | "applied" | "stale"; targetId: MemoryId; kind: "update" | "archive" } {
        return db.transaction(() => {
          const proposal = db.query<MemoryRow, [string]>(`${MEMORY_SELECT} WHERE id = ?`).get(memoryId)
          if (!proposal || proposal.status !== "pending" || !proposal.target_id || (proposal.kind !== "update" && proposal.kind !== "archive")) return { result: "not_a_revision" as const }
          const targetId = proposal.target_id as MemoryId
          const kind = proposal.kind as "update" | "archive"
          const sharedRevision = memorySharing.revision(memoryId)
          const baseRevision = db.query<{ revision: string }, [string]>("SELECT revision FROM memory_revision_bases WHERE proposal_id = ?").get(memoryId)?.revision
          db.query("DELETE FROM memories_fts WHERE memory_id = ?").run(memoryId)
          db.query("DELETE FROM memories WHERE id = ?").run(memoryId)
          if (!accept) return { result: "rejected" as const, targetId, kind }
          const target = db.query<MemoryRow, [string]>(`${MEMORY_SELECT} WHERE id = ?`).get(targetId)
          if (!target || target.status !== "saved" || (sharedRevision && sharedMemoryRevision(toMemory(target)) !== sharedRevision) || (baseRevision && sharedMemoryRevision(toMemory(target)) !== baseRevision)) return { result: "stale" as const, targetId, kind }
          // An archive Dream proposed because a rule carries this memory: without that rule it would only be lost.
          if (kind === "archive" && proposal.reason === MEMORY_PROFILE_REASON && !memoryProfiles.folds(targetId)) return { result: "stale" as const, targetId, kind }
          if (kind === "update" || proposal.reason !== MEMORY_PROFILE_REASON) memoryProfiles.forget(targetId)
          const why = archiveReason(proposal.reason || (kind === "update" ? "Replaced by an accepted update" : "Archive proposal accepted"))
          if (kind === "update") {
            // The replaced text stays as an archived memory the kept one supersedes, so the change is traceable in the graph.
            const at = now()
            const replacedId = archiveIds("memory")
            db.query("INSERT INTO memories(id, scope, directory, text, category, status, source, created_at, updated_at, kind, target_id, reason, profile, session_id, pinned, model_data) VALUES (?, ?, ?, ?, ?, 'archived', ?, ?, ?, 'new', NULL, ?, ?, ?, 0, NULL)")
              .run(replacedId, target.scope, target.directory, target.text, target.category, target.source, target.created_at, at, why, target.profile, target.session_id)
            db.query("INSERT INTO memories_fts(memory_id, text, category) VALUES (?, ?, ?)").run(replacedId, target.text, target.category)
            if ((db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM memory_links WHERE from_id = ?1 OR to_id = ?1").get(targetId)?.n ?? 0) < MAX_MEMORY_LINKS)
              db.query("INSERT INTO memory_links(from_id, to_id, kind, created_at) VALUES (?, ?, 'supersedes', ?)").run(targetId, replacedId, at)
            db.query("UPDATE memories SET text = ?, updated_at = ? WHERE id = ?").run(proposal.text, at, targetId)
            db.query("UPDATE memories_fts SET text = ? WHERE memory_id = ?").run(proposal.text, targetId)
          } else db.query("UPDATE memories SET status = 'archived', pinned = 0, reason = ?, updated_at = ? WHERE id = ?").run(why, now(), targetId)
          return { result: "applied" as const, targetId, kind }
        })()
      },
      /** Ranked full-text search (every word must match) over saved memories visible from `directory`. */
      reindex() {
        return db.transaction(() => {
          db.query("DELETE FROM memories_fts").run()
          db.query("INSERT INTO memories_fts(memory_id, text, category) SELECT id, text, category FROM memories").run()
          return Number(db.query<{ count: number }, []>("SELECT count(*) AS count FROM memories").get()?.count ?? 0)
        })()
      },
      search(options: { query: string; directory?: string; limit?: number; profile?: string; session?: SessionId | "all" }): MemoryEntry[] {
        const match = ftsQuery(options.query)
        return match ? matchMemories(match, options).map((hit) => hit.memory) : []
      },
      /**
       * Saved memories visible from `directory` (and `session`) that match any distinctive word of `text`, best first,
       * with FTS5's bm25 `rank` (lower = better). What relevance retrieval starts from.
       */
      related(options: { text: string; directory?: string; limit?: number; profile?: string; session?: SessionId | "all" }): Array<{ memory: MemoryEntry; rank: number }> {
        const match = ftsAnyQuery(options.text)
        return match ? matchMemories(match, options) : []
      },
    },
    /**
     * Dream ledger: one row per run, no files (v1 accumulated ~150k run files, FC-29). Only the latest
     * DREAM_RUNS_KEPT rows per directory are kept.
     */
    dreamRuns: {
      start(directory: string, trigger?: DreamTrigger): DreamRun {
        const at = now()
        const id = Number(db.query("INSERT INTO dream_runs(directory, status, started_at, started_by) VALUES (?, 'running', ?, ?)").run(directory, at, trigger ?? null).lastInsertRowid)
        db.query("DELETE FROM dream_runs WHERE directory = ?1 AND id <= (SELECT id FROM dream_runs WHERE directory = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)").run(directory, DREAM_RUNS_KEPT)
        return { runId: id, directory, status: "running", ...(trigger ? { trigger } : {}), startedAt: at, proposed: 0 }
      },
      /** Closes a run; its safety report (already bounded by the protocol schema) is stored with it. */
      finish(runId: number, result: { status: "done" | "skipped" | "failed"; proposed?: number; notes?: string; error?: string; report?: DreamReport }): DreamRun | undefined {
        db.query("UPDATE dream_runs SET status = ?, ended_at = ?, proposed = ?, notes = ?, error = ?, report = ? WHERE id = ?").run(
          result.status,
          now(),
          result.proposed ?? 0,
          result.notes?.slice(0, 2_000) ?? null,
          result.error?.slice(0, 500) ?? null,
          result.report ? JSON.stringify(result.report) : null,
          runId,
        )
        return this.get(runId)
      },
      /**
       * Closes runs a stopped daemon left `running` (a crash or kill never reached `finish`), which would refuse every later run of
       * the project. Returns the directories and the ids closed.
       */
      abandonRunning(error: string): Array<{ runId: number; directory: string }> {
        const rows = db.query<{ id: number; directory: string }, []>("SELECT id, directory FROM dream_runs WHERE status = 'running'").all()
        if (rows.length) db.query("UPDATE dream_runs SET status = 'failed', ended_at = ?, error = ? WHERE status = 'running'").run(now(), error.slice(0, 500))
        return rows.map((row) => ({ runId: row.id, directory: row.directory }))
      },
      /**
       * Directories whose newest run was cut short (its error starts with `errorPrefix`) since `since`, newest first, at most `limit`.
       * A project with a later run, finished or not, is not listed. Unlike `list` it is not bounded by the last 20 runs overall.
       */
      interrupted(input: { since: number; errorPrefix: string; limit?: number }): string[] {
        return db
          .query<{ directory: string }, [number, string, number]>(
            "SELECT directory FROM dream_runs r WHERE status = 'failed' AND started_at >= ?1 AND substr(error, 1, length(?2)) = ?2 AND id = (SELECT MAX(id) FROM dream_runs WHERE directory = r.directory) ORDER BY id DESC LIMIT ?3",
          )
          .all(input.since, input.errorPrefix, Math.min(Math.max(input.limit ?? 50, 1), 200))
          .map((row) => row.directory)
      },
      /** The newest run of a project that ended normally (done or skipped), for "is there anything new since". */
      lastFinished(directory: string): { startedAt: number; endedAt: number } | undefined {
        const row = db.query<{ started_at: number; ended_at: number | null }, [string]>("SELECT started_at, ended_at FROM dream_runs WHERE directory = ? AND status IN ('done', 'skipped') ORDER BY id DESC LIMIT 1").get(directory)
        return row ? { startedAt: row.started_at, endedAt: row.ended_at ?? row.started_at } : undefined
      },
      /** When the project's newest completed run (status done: the model read its conversations) started; undefined before the first one. */
      lastRead(directory: string): number | undefined {
        return db.query<{ started_at: number }, [string]>("SELECT started_at FROM dream_runs WHERE directory = ? AND status = 'done' ORDER BY id DESC LIMIT 1").get(directory)?.started_at
      },
      /** One run with its report. */
      get(runId: number): DreamRun | undefined {
        const row = db.query<DreamRunRow, [number]>("SELECT * FROM dream_runs WHERE id = ?").get(runId)
        return row ? toDreamRun(row, true) : undefined
      },
      /** The last 20 runs, newest first; only the newest DREAM_REPORTS_SHOWN carry their report (ask for one with `get`). */
      list(directory?: string): DreamRun[] {
        return db
          .query<DreamRunRow, [string | null]>("SELECT * FROM dream_runs WHERE ?1 IS NULL OR directory = ?1 ORDER BY id DESC LIMIT 20")
          .all(directory ?? null)
          .map((row, index) => toDreamRun(row, index < DREAM_REPORTS_SHOWN))
      },
    },
    /** Free-form small facts of the daemon (for example the last Dream window it handled). Values are short strings. */
    meta: {
      get(key: string): string | undefined {
        return db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value
      },
      set(key: string, value: string) {
        db.query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value.slice(0, 500))
      },
      delete(key: string) {
        db.query("DELETE FROM meta WHERE key = ?").run(key)
      },
      /** Keys starting with `prefix`, at most `limit` of them (the key is the primary key, so this is an index range). `after`: the last key of the page before. */
      list(prefix: string, limit = 1_000, after?: string): Array<{ key: string; value: string }> {
        return db.query<{ key: string; value: string }, [string, string, number]>(`SELECT key, value FROM meta WHERE key ${after === undefined ? ">=" : ">"} ? AND key < ? ORDER BY key LIMIT ?`).all(after ?? prefix, `${prefix}￿`, limit)
      },
    },
    memoryProfiles,
    limitCheckpoints: createLimitCheckpoints(db, codec),
    /**
     * Per-session digests Dream reads instead of transcripts. `get` returns one only while the session has not changed
     * since it was built (same `sourceSeq`) and its format is `version`; otherwise Dream builds it again and `put`s it.
     */
    digests: {
      get(sessionId: SessionId, input: { sourceSeq: number; version: number }): string | undefined {
        return db.query<{ payload: string }, [string, number, number]>("SELECT payload FROM session_digests WHERE session_id = ? AND source_seq = ? AND version = ?").get(sessionId, input.sourceSeq, input.version)?.payload
      },
      put(sessionId: SessionId, input: { sourceSeq: number; version: number; payload: string }) {
        if (input.payload.length > MAX_DIGEST_PAYLOAD) throw new RangeError(`[STORE]: digest of ${sessionId} is ${input.payload.length} characters; the limit is ${MAX_DIGEST_PAYLOAD}`)
        db.query("INSERT INTO session_digests(session_id, source_seq, version, payload, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET source_seq = excluded.source_seq, version = excluded.version, payload = excluded.payload, updated_at = excluded.updated_at").run(
          sessionId,
          input.sourceSeq,
          input.version,
          input.payload,
          now(),
        )
      },
    },
    /**
     * Evolution's ledger. Evidence is one row per correction or preference seen in a session (its `fingerprint` tells the
     * same idea apart across sessions; `text` is kept only from suggest mode up). Kept 30 days, at most
     * EVOLUTION_EVIDENCE_KEPT rows per directory. Suggestions are skill/instruction proposals awaiting the user.
     */
    evolution: {
      policyRevision(): string {
        return db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'evolution-policy-revision'").get()?.value ?? "legacy"
      },
      record(entries: Array<{ directory: string; sessionId: string; source: "correction" | "preference"; fingerprint: string; text?: string }>) {
        const at = now()
        db.transaction(() => {
          const insert = db.query("INSERT INTO evolution_evidence(id, directory, session_id, source, fingerprint, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET text = COALESCE(excluded.text, evolution_evidence.text)")
          for (const entry of entries) insert.run(`${entry.sessionId}:${entry.source}:${entry.fingerprint}`, entry.directory, entry.sessionId, entry.source, entry.fingerprint, entry.text ?? null, at)
          const directories = new Set(entries.map((entry) => entry.directory))
          db.query("DELETE FROM evolution_evidence WHERE created_at < ?").run(at - EVOLUTION_EVIDENCE_DAYS * DAY_MS)
          for (const directory of directories)
            db.query("DELETE FROM evolution_evidence WHERE directory = ?1 AND id NOT IN (SELECT id FROM evolution_evidence WHERE directory = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2)").run(directory, EVOLUTION_EVIDENCE_KEPT)
        })()
      },
      /** Ideas seen in at least two different sessions of `directory`, most recurrent first. `text` is the newest wording kept (absent in observe mode). */
      recurring(directory: string, limit = 20): Array<{ fingerprint: string; source: "correction" | "preference"; sessions: number; text?: string; evidenceId: string }> {
        return db
          .query<{ fingerprint: string; source: string; sessions: number; text: string | null; id: string }, [string, number]>(
            `SELECT fingerprint, source, COUNT(DISTINCT session_id) AS sessions, (SELECT e2.text FROM evolution_evidence e2 WHERE e2.directory = e.directory AND e2.fingerprint = e.fingerprint AND e2.text IS NOT NULL ORDER BY e2.created_at DESC LIMIT 1) AS text, MAX(id) AS id
             FROM evolution_evidence e WHERE directory = ?1 AND fingerprint <> '' GROUP BY fingerprint HAVING sessions >= 2 ORDER BY sessions DESC, MAX(created_at) DESC LIMIT ?2`,
          )
          .all(directory, limit)
          .map((row) => ({ fingerprint: row.fingerprint, source: row.source === "preference" ? "preference" : "correction", sessions: row.sessions, evidenceId: row.id, ...(row.text ? { text: row.text } : {}) }))
      },
      /** What Evolution has seen in `directory`: distinct ideas per source and how many recur across sessions. */
      observed(directory: string): { corrections: number; preferences: number; recurring: number } {
        const count = (source: string) => db.query<{ n: number }, [string, string]>("SELECT COUNT(DISTINCT fingerprint) AS n FROM evolution_evidence WHERE directory = ? AND source = ?").get(directory, source)?.n ?? 0
        const recurring = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM (SELECT fingerprint FROM evolution_evidence WHERE directory = ? AND fingerprint <> '' GROUP BY fingerprint HAVING COUNT(DISTINCT session_id) >= 2)").get(directory)?.n ?? 0
        return { corrections: count("correction"), preferences: count("preference"), recurring }
      },
      /** Adds a pending suggestion unless a pending or accepted one of the same kind and name exists; false when it was not added or pending ones are full. */
      suggest(input: { directory: string; kind: "skill" | "instruction" | "workflow"; name: string; description: string; content: string; evidence: number; runId?: number; policyRevision?: string }): EvolutionSuggestion | undefined {
        return db.transaction(() => {
          const same = db.query("SELECT 1 FROM evolution_suggestions WHERE directory = ? AND kind = ? AND name = ? AND status NOT IN ('rejected', 'rolled_back')").get(input.directory, input.kind, input.name)
          const pending = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM evolution_suggestions WHERE directory = ? AND status = 'pending'").get(input.directory)?.n ?? 0
          const total = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM evolution_suggestions WHERE directory = ?").get(input.directory)?.n ?? 0
          if (same || pending >= EVOLUTION_PENDING_MAX || total >= 200) return undefined
          const id = Number(
            db
              .query("INSERT INTO evolution_suggestions(directory, kind, name, description, content, evidence, status, created_at, run_id, policy_revision) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
              .run(input.directory, input.kind, input.name, input.description, input.content, input.evidence, now(), input.runId ?? null, input.policyRevision ?? this.policyRevision()).lastInsertRowid,
          )
          return this.suggestion(id)
        })()
      },
      suggestion(suggestionId: number): EvolutionSuggestion | undefined {
        const row = db.query<EvolutionSuggestionRow, [number]>("SELECT * FROM evolution_suggestions WHERE id = ?").get(suggestionId)
        return row ? toSuggestion(row) : undefined
      },
      /** Newest first, at most 50. */
      suggestions(directory: string, status?: EvolutionSuggestion["status"]): EvolutionSuggestion[] {
        return db
          .query<EvolutionSuggestionRow, [string, string | null]>("SELECT * FROM evolution_suggestions WHERE directory = ?1 AND (?2 IS NULL OR status = ?2) ORDER BY id DESC LIMIT 50")
          .all(directory, status ?? null)
          .map(toSuggestion)
      },
      resolve(suggestionId: number, status: "accepted" | "rejected"): EvolutionSuggestion | undefined {
        db.query("UPDATE evolution_suggestions SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'").run(status, now(), suggestionId)
        return this.suggestion(suggestionId)
      },
      promotion(suggestionId: number, status: "accepted" | "blocked" | "rolled_back", receipt: EvolutionReceipt): EvolutionSuggestion | undefined {
        const valid = EvolutionReceipt.parse(receipt)
        db.query("UPDATE evolution_suggestions SET status = ?, receipt = ?, resolved_at = ? WHERE id = ?").run(status, JSON.stringify(valid), now(), suggestionId)
        return this.suggestion(suggestionId)
      },
    },
    /** Loop records (bounded: 20 runs of history each). Invalid rows are skipped, never fatal. */
    loops: {
      all(): Loop[] {
        return db
          .query<{ payload: string }, []>("SELECT payload FROM loops ORDER BY updated_at DESC")
          .all()
          .flatMap((row) => {
            const parsed = Loop.safeParse(JSON.parse(row.payload))
            return parsed.success ? [parsed.data] : []
          })
      },
      save(loop: Loop) {
        db.transaction(() => {
          const previous = db.query<{ payload: string }, [string]>("SELECT payload FROM loops WHERE id = ?").get(loop.loopId)
          automationLedger.loop(loop, previous ? JSON.parse(previous.payload) as Loop : undefined)
          db.query("INSERT INTO loops(id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at").run(
            loop.loopId,
            JSON.stringify(loop),
            loop.updatedAt,
          )
        })()
      },
      remove(loopId: string) {
        db.transaction(() => {
          db.query("DELETE FROM loops WHERE id = ?").run(loopId)
          automationLedger.remove("loop", loopId)
        })()
      },
    },
    /**
     * Workflow runs: one bounded JSON row each (at most MAX_WORKFLOW_RUN_BYTES) and at most MAX_FINISHED_WORKFLOWS finished
     * ones. `state` is a copy for the liveness index; readers use the payload. Invalid rows are skipped, never fatal.
     */
    workflowDefinitions: createWorkflowDefinitionRecords(db),
    /** Script workflows' event-sourced journal (calls, specs, results, memo and timer values), per run. */
    workflowJournal,
    workflows: {
      all(): WorkflowRun[] {
        return db
          .query<{ payload: string }, []>("SELECT payload FROM workflows ORDER BY updated_at DESC, id DESC")
          .all()
          .flatMap((row) => {
            const parsed = WorkflowRun.safeParse(JSON.parse(row.payload))
            return parsed.success ? [parsed.data] : []
          })
      },
      /** Throws a RangeError for a run over the size bound. A finished run evicts the oldest finished ones beyond the cap, never itself. */
      save(run: WorkflowRun) {
        const payload = JSON.stringify(run)
        const bytes = Buffer.byteLength(payload)
        if (bytes > MAX_WORKFLOW_RUN_BYTES) throw new RangeError(`[STORE]: workflow ${run.workflowId} is ${bytes} bytes; the limit is ${MAX_WORKFLOW_RUN_BYTES}`)
        db.transaction(() => {
          const previous = db.query<{ payload: string }, [string]>("SELECT payload FROM workflows WHERE id = ?").get(run.workflowId)
          automationLedger.workflow(run, previous ? JSON.parse(previous.payload) as WorkflowRun : undefined)
          db.query("INSERT INTO workflows(id, directory, state, payload, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET directory = excluded.directory, state = excluded.state, payload = excluded.payload, updated_at = excluded.updated_at").run(
            run.workflowId,
            run.directory,
            run.state,
            payload,
            run.updatedAt,
          )
          if (!(FINISHED_WORKFLOW_STATES as readonly string[]).includes(run.state)) return
          db.query(
            `DELETE FROM workflows WHERE id IN (SELECT id FROM workflows WHERE state IN (${FINISHED_WORKFLOW_SQL}) AND id <> ? ORDER BY updated_at DESC, id DESC LIMIT -1 OFFSET ?)`,
          ).run(run.workflowId, MAX_FINISHED_WORKFLOWS - 1)
          automationLedger.cleanWorkflows()
          workflowJournal.removeOrphans()
        })()
      },
      remove(workflowId: string) {
        db.transaction(() => {
          db.query("DELETE FROM workflows WHERE id = ?").run(workflowId)
          workflowJournal.removeRun(workflowId)
          automationLedger.remove("workflow", workflowId)
        })()
      },
      /** The chat that started a run, read without parsing the run (a device's question about a hub run; undefined for an unknown run or one started by hand). */
      originOf(workflowId: string): string | undefined {
        return db.query<{ origin: string | null }, [string]>("SELECT json_extract(payload, '$.originSessionId') AS origin FROM workflows WHERE id = ?").get(workflowId)?.origin ?? undefined
      },
      /** Whether a run of this folder is still working, from the row's own columns: no run is parsed (busy checks call it per chat, per sync round). */
      activeIn(directory: string): boolean {
        return db.query("SELECT 1 FROM workflows WHERE directory = ? AND state IN ('running', 'needs_input', 'verifying') LIMIT 1").get(directory) !== null
      },
      /** Whether any run is not finished: one indexed lookup, so a daemon with no live workflow never loads the service (P6). */
      hasLive(): boolean {
        return db.query(`SELECT 1 FROM workflows WHERE state NOT IN (${FINISHED_WORKFLOW_SQL}) LIMIT 1`).get() !== null
      },
    },
    agentCommands,
    sessionBackground,
    detached: parity.detached,
    /** Which session started a child from its shell, and the turns a shutdown interrupted that the next start resumes. */
    launchers: restartResume.launchers,
    resumes: restartResume.resumes,
    tasks: parity.tasks,
    continuity,
    extraction: parity.extraction,
    memoryReviews: parity.reviews,
    recall,
    /** How a session spent its time and tokens: turns, days, hours, models, tools, sub-agents, approvals. */
    sessionStats,
    /** A bounded search over the messages of sessions. */
    sessionSearch,
    settings: {
      history() { return settingsHistory.list().map(({ id, at }) => ({ id, at })) },
      restore(id: string): Settings {
        db.transaction(() => {
          const saved = settingsHistory.list().find((row) => row.id === id)
          if (!saved) throw new Error("Unknown settings backup")
          const current = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()
          settingsHistory.snapshot(current?.payload ?? "{}")
          db.query("INSERT INTO settings(id, payload) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload").run(saved.payload)
        })()
        return this.get()
      },
      /** Runtime view only; unsupported entries remain in storage for a compatible version. */
      get(): Settings {
        const payload = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()?.payload
        if (!settingsView || settingsView.payload !== payload) settingsView = { payload, json: JSON.stringify(validSettings(payload)) }
        const clean = JSON.parse(settingsView.json) as Record<string, unknown>
        const acpAgents = acpSettings.get()
        delete clean.acpAgents
        if (Object.keys(acpAgents).length) clean.acpAgents = acpAgents
        return clean as Settings
      },
      /** Saved entries `get` leaves out because they no longer validate (or are unknown): one line each, with the first reason and never the value. */
      invalid(): string[] {
        const row = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()
        let raw: Record<string, unknown> = {}
        try { raw = row ? JSON.parse(row.payload) as Record<string, unknown> : {} } catch { return ["saved settings are not valid JSON"] }
        const lines: string[] = []
        for (const [key, value] of Object.entries(currentSettingKeys(raw))) {
          if (key === "features" && value && typeof value === "object" && !Array.isArray(value)) {
            for (const id of ["opencode", "cursor"]) if (Object.hasOwn(value, id)) lines.push(`unknown feature ${id}: ignored`)
          }
          const checked = Settings.safeParse({ [key]: savedSetting(key, value) })
          if (checked.success) continue
          const issue = checked.error.issues[0]
          const unknown = issue?.code === "unrecognized_keys"
          lines.push(unknown ? `unknown setting ${key.slice(0, 60)}: ignored` : `setting ${key.slice(0, 60)}: ${issue?.path.slice(1).join(".") ? `${issue.path.slice(1).join(".")} ` : ""}${(issue?.message ?? "invalid").slice(0, 120)}; ignored`)
        }
        return lines
      },
      /** What `set` would save for `patch`, validated the same way, without writing anything. Throws a ZodError when the result is invalid. */
      check(patch: Record<string, unknown>): Settings {
        return mergedSettings(this.get(), patch).valid
      },
      /** Merges a patch; `null` removes a key. Throws a ZodError when the result is invalid. */
      set(patch: Record<string, unknown>): Settings {
        const current = this.get()
        patch = currentSettingKeys(patch)
        const { valid, saveAcp } = mergedSettings(current, patch)
        saveAcp?.()
        db.transaction(() => {
          const row = db.query<{ payload: string }, []>("SELECT payload FROM settings WHERE id = 1").get()
          const raw = row ? JSON.parse(row.payload) as Record<string, unknown> : {}
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid stored settings; restore a backup before saving")
          for (const [old, now] of Object.entries(RENAMED_SETTINGS)) if (now in patch) delete raw[old]
          for (const [key, value] of Object.entries(patch)) {
            if (key === "acpAgents") continue
            if (value === null) delete raw[key]
            else raw[key] = (valid as Record<string, unknown>)[key]
          }
          const payload = JSON.stringify(raw)
          if (payload !== row?.payload) {
            settingsHistory.snapshot(row?.payload ?? "{}")
            db.query("INSERT INTO settings(id, payload) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload").run(payload)
          }
          if ((current.evolution ?? "off") !== (valid.evolution ?? "off") || (current.evolutionWorkflows ?? false) !== (valid.evolutionWorkflows ?? false)) {
            db.query("INSERT INTO meta(key, value) VALUES ('evolution-policy-revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(randomUUID())
          }
        })()
        return this.get()
      },
    },
    /** Recent distinct prompts for a directory, newest first. */
    promptHistory(directory: string, limit = 100): string[] {
      return promptHistory.list(directory, limit).map((entry) => entry.text)
    },
    /** The same list with each entry's id and kind (sent, command, shell, draft). */
    promptEntries: promptHistory.list,
    /** Adds an entry typed on a client (a slash command, a discarded draft); the kind that was kept, or undefined when nothing was stored. */
    recordPrompt(sessionId: SessionId, text: string, kind: PromptKind): PromptKind | undefined {
      return promptHistory.record(sessionId, text, now(), kind)
    },
    removePrompt: promptHistory.remove,
    clearPromptDrafts: promptHistory.clearDrafts,
    permissionModeOf(sessionId: SessionId): PermissionMode {
      const mode = db.query<{ permission_mode: string }, [string]>("SELECT permission_mode FROM sessions WHERE id = ?").get(sessionId)?.permission_mode
      return mode === "edits" || mode === "full" || mode === "smart" || mode === "plan" ? mode : "ask"
    },
    /**
     * A fork: `to` starts from the engine conversation of `from` (every engine's stored history, shared by reference
     * until either side rewrites it) and gets the blob references of `from`, so the fork keeps its images after the
     * original is deleted. Returns the messages it starts with.
     */
    copyConversation(from: SessionId, to: SessionId) {
      return db.transaction(() => {
        let copied = 0
        for (const engine of engineHistory.engines(from)) copied += engineHistory.share(from, to, engine, engineHistory.count(from, engine))
        db.query("INSERT OR IGNORE INTO blob_refs(sha256, session_id) SELECT sha256, ? FROM blob_refs WHERE session_id = ?").run(to, from)
        // The copied history holds the same ‹secret:N› markers, so they must resolve in the fork too.
        secrets.copy(from, to)
        return copied
      })()
    },
    /**
     * A fork at a message: like `copyConversation`, but the new session gets the transcript and the model history only up
     * to the end of `throughTurnId`. Transcript events of turns before it are shared (renumbered from the new session's
     * `session.created`), except turns that are undone; queue, usage, permission and foreground events stay behind. The
     * engine history is cut per engine at `cuts` (the caller checked every engine that holds messages has one).
     * Returns how many model messages and transcript events came along.
     */
    forkConversation(from: SessionId, to: SessionId, options: { throughTurnId: string; cuts: Record<string, number>; beforeSeq?: number }) {
      return db.transaction(() => {
        // A fork's transcript points at its parent's rows; sealed turns go back to rows first (and never seal again while shared).
        sealedTurns.unseal(from)
        let messages = 0
        for (const engine of engineHistory.engines(from)) {
          const cut = options.cuts[engine]
          if (cut === undefined) throw new RangeError(`[STORE]: no cut for the ${engine} history`)
          messages += engineHistory.share(from, to, engine, cut)
        }
        db.query("INSERT OR IGNORE INTO blob_refs(sha256, session_id) SELECT sha256, ? FROM blob_refs WHERE session_id = ?").run(to, from)
        secrets.copy(from, to)
        const all = turns.list(from)
        const through = all.findIndex((turn) => turn.turnId === options.throughTurnId)
        if (through < 0) throw new RangeError(`[STORE]: unknown turn ${options.throughTurnId}`)
        const lastSeq = q.lastSeq.get(from)?.last_seq ?? 0
        let offset = q.lastSeq.get(to)?.last_seq ?? 0
        let events = 0
        const selectCopied = db.query<EventRow & { source_id: string; source_seq: number }, [string, number, number]>(
          `SELECT session_id, seq, type, at, payload, source_id, source_seq FROM events_read e WHERE session_id = ?1 AND seq >= ?2 AND seq < ?3 AND type IN (${COPIED_EVENT_TYPES})
           AND NOT (type = 'item.delta' AND EXISTS (SELECT 1 FROM events_read c WHERE c.session_id = ?1 AND c.type = 'item.completed' AND c.seq < ?3
             AND json_extract(c.payload, '$.itemId') = json_extract(e.payload, '$.itemId') AND json_extract(c.payload, '$.text') IS NOT NULL AND json_extract(c.payload, '$.blob') IS NULL))
           ORDER BY seq`,
        )
        const shareEvent = db.query("INSERT INTO transcript_prefix VALUES (?, ?, ?, ?)")
        const shareTurn = db.query("INSERT INTO turn_prefix SELECT ?, turn_id, ?, source_id FROM turns_read WHERE session_id = ? AND turn_id = ?")
        for (let i = 0; i <= through; i++) {
          const turn = all[i]!
          if (turn.reverted) continue
          const end = i === through && options.beforeSeq !== undefined ? options.beforeSeq : all[i + 1]?.seq ?? lastSeq + 1
          const rows: Array<EventRow & { source_id?: string; source_seq?: number }> = selectCopied.all(from, turn.seq, end)
          if (i === through && options.beforeSeq !== undefined) {
            const present = new Set(rows.map(row => row.seq))
            for (const delta of deltaFold.range(from, turn.seq, end)) if (!present.has(delta.seq)) rows.push({ session_id: from, type: delta.type, at: delta.at, seq: delta.seq, payload: JSON.stringify(delta) })
            rows.sort((a, b) => a.seq - b.seq)
          }
          shareTurn.run(to, offset + 1, from, turn.turnId)
          for (const row of rows) {
            // An address keeps reading the owner's row, whose own reference keeps the shared output; only a physical copy refers to it.
            if (row.source_id !== undefined && row.source_seq !== undefined) shareEvent.run(to, ++offset, row.source_id, row.source_seq)
            else {
              const event = JSON.parse(row.payload) as { zref?: string }
              if (event.zref) eventObjects.refer(event.zref, to)
              const restored = { ...JSON.parse(eventPayload(row)), sessionId: to, seq: ++offset }
              q.insertEvent.run(to, offset, row.type, row.at, compactEnvelope(JSON.stringify(restored), { sessionId: to, seq: offset, type: row.type, at: row.at }))
            }
          }
          events += rows.length
        }
        transcript.prefixed(to)
        q.setSeq.run(offset, now(), to, 1)
        // Revisions can be appended long after their turn. Carry the latest snapshot of each copied item.
        const revisions = db.query<{ payload: string }, [string, string]>("SELECT r.payload FROM message_revisions r WHERE r.session_id = ?1 AND EXISTS (SELECT 1 FROM events_read e WHERE e.session_id = ?2 AND e.type = 'item.started' AND json_extract(e.payload, '$.itemId') = r.item_id)").all(from, to)
        for (const row of revisions) {
          const revision = JSON.parse(row.payload) as import("@mendcode/protocol").MessageRevision
          const { seq, at, ...draft } = revision
          appendSession({ ...draft, sessionId: to })
          events++
        }
        if (options.beforeSeq !== undefined) {
          const open = db.query<{ itemId: ItemId }, [string]>("SELECT json_extract(payload, '$.itemId') AS itemId FROM events_read AS start WHERE session_id = ? AND type = 'item.started' AND NOT EXISTS (SELECT 1 FROM events_read AS finish WHERE finish.session_id = start.session_id AND finish.type = 'item.completed' AND json_extract(finish.payload, '$.itemId') = json_extract(start.payload, '$.itemId'))").all(to)
          for (const { itemId } of open) appendSession({ type: "item.completed", sessionId: to, itemId, status: "interrupted" })
          appendSession({ type: "turn.completed", sessionId: to, turnId: options.throughTurnId as TurnId })
          events += open.length + 1
        }
        return { messages, events }
      })()
    },
    /**
     * Undo at the store level, atomically: takes the model messages from `cuts[engine]` on out of every engine's history
     * (kept for redo), and appends a `turn.reverted` for each turn. Returns the appended events (the caller publishes
     * them) and how many messages left.
     */
    rewindTurns(input: { sessionId: SessionId; turnIds: string[]; cuts: Record<string, number>; byClientId?: ClientId }) {
      return db.transaction(() => {
        const messages = turns.undo.push(input.sessionId, input.turnIds, input.cuts)
        const events = input.turnIds.map((turnId) => appendSession({ type: "turn.reverted", sessionId: input.sessionId, turnId: turnId as TurnId, ...(input.byClientId ? { byClientId: input.byClientId } : {}) }))
        return { events, messages }
      })()
    },
    /** Records a part-level revert (files only, no turn leaves the transcript) so redo can bring its files back. */
    rewindPartial(input: { sessionId: SessionId; partial: PartialRevert }) {
      return db.transaction(() => turns.undo.push(input.sessionId, [], {}, input.partial))()
    },
    /** Redo at the store level: the top undo entry's messages go back and each of its turns gets a `turn.restored`. Undefined when nothing was undone (or a turn started since). */
    restoreTurns(input: { sessionId: SessionId; byClientId?: ClientId }) {
      return db.transaction(() => {
        const top = turns.undo.top(input.sessionId)
        if (!top) return undefined
        const messages = turns.undo.pop(input.sessionId, top.n)
        const events = top.turnIds.map((turnId) => appendSession({ type: "turn.restored", sessionId: input.sessionId, turnId: turnId as TurnId, ...(input.byClientId ? { byClientId: input.byClientId } : {}) }))
        return { events, messages, turnIds: top.turnIds }
      })()
    },
    /** Per-turn projection (timeline, undo targets, fork points), snapshots of the files a turn changed and the undo stack. */
    turns: {
      list: turns.list,
      after: turns.after,
      answeredCount: turns.answeredCount,
      answeredLast: turns.answeredLast,
      covering: turns.covering,
      get: turns.get,
      byItem: turns.byItem,
      setHistory: turns.setHistory,
      messageCounts: turns.messageCounts,
      undoTop: turns.undo.top,
      undoDepth: turns.undo.depth,
      files: turns.files,
      calls: turns.calls,
      snapshots: turns.snapshots,
    },
    /** Title, directory, last activity and parent of one session; undefined when it does not exist. */
    sessionInfo(sessionId: SessionId) {
      return db
        .query<{ title: string; directory: string; updatedAt: number; parentId: string | null; archivedAt: number | null }, [string]>("SELECT title, directory, updated_at AS updatedAt, parent_id AS parentId, archived_at AS archivedAt FROM sessions WHERE id = ?")
        .get(sessionId) ?? undefined
    },
    sessionDirectory(sessionId: SessionId) {
      return db.query<{ directory: string }, [string]>("SELECT directory FROM sessions WHERE id = ?").get(sessionId)?.directory
    },
    sessionDirectoryHuddle(sessionId: SessionId) {
      const row = db.query<{ directory: string; huddleMember: number | null }, [string]>(`SELECT directory, ${hasHuddleColumn ? "huddle_member" : "NULL"} AS huddleMember FROM sessions WHERE id = ?`).get(sessionId)
      if (row) {
        const marker = row.huddleMember
        huddleMembers.set(sessionId, marker === 1 || marker === 0 ? marker : null)
        // The directory lookup reports current membership, not past tool exposure.
        if (marker === 0) row.huddleMember = null
      }
      return row ?? undefined
    },
    sessionChildren(sessionId: SessionId): SessionId[] {
      return db.query<{ id: SessionId }, [string]>("SELECT id FROM sessions WHERE parent_id = ? ORDER BY updated_at DESC").all(sessionId).map((row) => row.id)
    },
    /**
     * `sessionChildren` of every session from one read, for a walk over a whole lineage: each `sessionChildren` scans the sessions
     * (there is no index on the parent), so a sub-agent tree that asked once per node scanned them hundreds of times.
     */
    sessionChildIndex(): (sessionId: SessionId) => SessionId[] {
      const children = new Map<string, SessionId[]>()
      for (const row of db.query<{ id: SessionId; parent: string }, []>("SELECT id, parent_id AS parent FROM sessions WHERE parent_id IS NOT NULL ORDER BY updated_at DESC").all()) {
        const list = children.get(row.parent)
        if (list) list.push(row.id)
        else children.set(row.parent, [row.id])
      }
      return (sessionId) => children.get(sessionId) ?? []
    },
    itemStart(sessionId: SessionId, itemId: string): Extract<SessionEvent, { type: "item.started" }> | undefined {
      const row = sealedTurns.withId(sessionId, "itemId", itemId, ["item.started"])[0]
        ?? db.query<OwnEventRow, [string, string, string]>(`SELECT seq, type, at, payload FROM (${ITEM_ROWS}) WHERE type = 'item.started' ORDER BY seq LIMIT 1`).get(sessionId, itemId, transcript.parentsOf(sessionId))
      return row ? eventFromColumns<Extract<SessionEvent, { type: "item.started" }>>(sessionId, row.seq, row.at, row.type, row.payload) : undefined
    },
    /** The assistant message items that started in event numbers `fromSeq` up to (not including) `toSeq`, oldest first. */
    agentMessageIds(sessionId: SessionId, fromSeq: number, toSeq?: number): string[] {
      const sealed = sealedTurns.rows(sessionId, fromSeq - 1, Math.min((toSeq ?? Number.MAX_SAFE_INTEGER) - 1, sealedTurns.sealedThrough(sessionId)))
        .flatMap((row) => {
          if (row.type !== "item.started") return []
          const fields = JSON.parse(row.payload) as { itemId?: string; kind?: string }
          return fields.kind === "agent_message" && fields.itemId ? [fields.itemId] : []
        })
      return sealed.concat(db
        .query<{ itemId: string }, [string, number, number]>("SELECT json_extract(payload, '$.itemId') AS itemId FROM events_read WHERE session_id = ? AND type = 'item.started' AND json_extract(payload, '$.kind') = 'agent_message' AND seq >= ? AND seq < ? ORDER BY seq")
        .all(sessionId, fromSeq, toSeq ?? Number.MAX_SAFE_INTEGER)
        .map((row) => row.itemId))
    },
    /**
     * What a person typed in a session, oldest first (the newest `limit`, at most 200, default 50): the `queue.added` rows the
     * daemon recorded with origin `tui` (docs/sessions.md). Text an agent, a script, an extension, a workflow or the daemon
     * queued has another origin or none and never appears; a notice, a compaction and a `!command` are not messages.
     * `since` is a time (only later messages) or a message id (only the ones after it; an unknown id filters nothing).
     * Later edits to a queued text are not applied: the text is what was submitted. `origin` `cli` reads the prompts of a
     * headless run instead.
     */
    userMessages(sessionId: SessionId, options: { since?: number | string | undefined; limit?: number | undefined; origin?: "tui" | "cli"; /** Only what a turn took, in the words it took: not what still waits, nor what was taken back. */ read?: boolean } = {}): Array<{ id: string; text: string; at: number }> {
      const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)))
      const sinceAt = typeof options.since === "number" ? options.since : undefined
      const rows = db.query<OwnEventRow, [string, number]>("SELECT seq, type, at, payload FROM events WHERE session_id = ? AND type = 'queue.added' AND at > ? ORDER BY seq").all(sessionId, sinceAt ?? -1)
      const older = sealedTurns.sealedThrough(sessionId) > 0 && (sinceAt === undefined || (sealedTurns.summary(sessionId).lastAt ?? 0) > sinceAt)
        ? sealedTurns.all(sessionId).filter((row) => row.type === "queue.added" && (sinceAt === undefined || row.at > sinceAt))
        : []
      const decode = ownEvent(sessionId)
      const read = options.read ? this.readMessages(sessionId, sinceAt) : undefined
      const typed = older.concat(rows).flatMap((row) => {
        const event = decode(row)
        if (event.type !== "queue.added" || event.origin !== (options.origin ?? "tui") || event.notice || event.compact || event.shell) return []
        const edited = read?.edited.get(event.queueId)
        // A turn began with it, or a running one showed it as read. The same words sent twice are two messages.
        if (read && !read.taken.has(event.queueId) && !(event.messageId && read.taken.has(event.messageId))) return []
        return [{ id: event.messageId ?? event.queueId, text: edited ?? event.displayText ?? event.authorityText ?? event.text, at: event.at }]
      })
      const after = typeof options.since === "string" ? typed.findIndex((entry) => entry.id === options.since) : -1
      return (after >= 0 ? typed.slice(after + 1) : typed).slice(-limit)
    },
    /** The whole text a message had when it entered the queue, read or not. */
    queuedText(sessionId: SessionId, queueId: QueueId): string | undefined {
      const row = db.query<OwnEventRow, [string, string]>("SELECT seq, type, at, payload FROM events WHERE session_id = ? AND type = 'queue.added' AND json_extract(payload, '$.queueId') = ? ORDER BY seq DESC LIMIT 1").get(sessionId, queueId)
        ?? sealedTurns.withId(sessionId, "queueId", queueId, ["queue.added"]).at(-1)
      const event = row && ownEvent(sessionId)(row)
      return event?.type === "queue.added" ? event.text : undefined
    },
    /** What the turns of a session took: the queue and item ids of the messages, and the last wording of the edited ones. */
    readMessages(sessionId: SessionId, sinceAt = -1) {
      const rows = db.query<OwnEventRow, [string, number]>("SELECT seq, type, at, payload FROM events WHERE session_id = ? AND at > ? AND (type IN ('turn.started', 'queue.edited') OR (type = 'item.started' AND json_extract(payload, '$.kind') = 'user_message')) ORDER BY seq").all(sessionId, sinceAt)
      const older = sealedTurns.sealedThrough(sessionId) > 0 ? sealedTurns.all(sessionId).filter((row) => row.at > sinceAt && (row.type === "turn.started" || row.type === "queue.edited" || row.type === "item.started")) : []
      const decode = ownEvent(sessionId)
      const [taken, edited] = [new Set<string>(), new Map<string, string>()]
      for (const row of older.concat(rows)) {
        const event = decode(row)
        if (event.type === "turn.started") for (const id of [event.queueId, ...(event.joinedQueueIds ?? [])]) taken.add(id)
        else if (event.type === "queue.edited") edited.set(event.queueId, event.text)
        else if (event.type === "item.started" && event.kind === "user_message") taken.add(event.itemId).add(String(event.meta?.queueId ?? event.itemId))
      }
      return { taken, edited }
    },
    lastTurnStatus(sessionId: SessionId) {
      return db.query<{ status: string }, [string]>("SELECT status FROM turns_read WHERE session_id = ? AND reverted = 0 ORDER BY seq DESC LIMIT 1").get(sessionId)?.status
    },
    pendingRequestsOf(sessionId: SessionId): Array<Extract<SessionEvent, { type: "server.request" }>> {
      // The index alone says which rows matter; only the requests still in doubt, and the answers after them, are read.
      const rows = db.query<{ seq: number; type: string }, [string]>(`SELECT seq, type FROM events INDEXED BY events_requests WHERE session_id = ? AND ${settlesRequests("type")} ORDER BY seq DESC`).all(sessionId)
      const asked = rows.filter((row) => row.type === "server.request")
      if (!asked.length) return []
      const read = (seqs: number[]) => db.query<OwnEventRow, [string, string]>("SELECT seq, type, at, payload FROM events WHERE session_id = ? AND seq IN (SELECT value FROM json_each(?)) ORDER BY seq DESC").all(sessionId, JSON.stringify(seqs)).map(ownEvent(sessionId))
      const turnEnd = rows.find((row) => row.type.startsWith("turn."))?.seq ?? 0
      // A turn that ended took its questions with it, except the ones asked without waiting for the answer.
      const open = (read(asked.map((row) => row.seq)) as Array<Extract<SessionEvent, { type: "server.request" }>>).filter((event) => event.seq > turnEnd || event.async)
      if (!open.length) return []
      const answered = new Map<string, number>()
      for (const event of read(rows.filter((row) => row.type === "server.request.resolved" && row.seq > open.at(-1)!.seq).map((row) => row.seq))) {
        if (event.type === "server.request.resolved" && !answered.has(event.requestId)) answered.set(event.requestId, event.seq)
      }
      return open.filter((event) => (answered.get(event.requestId) ?? 0) < event.seq).slice(0, 100)
    },
    sessionSummary(sessionId: SessionId) {
      const row = db.query<SessionRow, [string]>(`SELECT id, title, directory, created_at, updated_at, last_seq, parent_id, archived_at, origin, last_human_at, ${LAUNCHED_BY} FROM sessions WHERE id = ?`).get(sessionId)
      return row ? { ...originFields(row), sessionId: row.id, title: row.title, directory: row.directory, createdAt: row.created_at, updatedAt: row.updated_at || row.created_at, lastSeq: row.last_seq, queued: q.queuedCount.get(row.id)?.n ?? 0, ...(row.parent_id ? { parentId: row.parent_id as SessionId } : {}), ...(row.launched_by ? { launchedBy: row.launched_by as SessionId } : {}), ...(row.archived_at !== null ? { archivedAt: row.archived_at } : {}) } : undefined
    },
    /** The session that started this one (see `LAUNCHED_BY`); undefined for one a person opened, and for a fork. */
    sessionLauncher(sessionId: SessionId): SessionId | undefined {
      return (db.query<{ launched_by: string | null }, [string]>(`SELECT ${LAUNCHED_BY} FROM sessions WHERE id = ?`).get(sessionId)?.launched_by ?? undefined) as SessionId | undefined
    },
    /** Every session another one started, from one read: for a walk over a whole family (`subagent`: it is a sub-agent, not a chat of its own). */
    launchedSessions(): Array<{ id: SessionId; by: SessionId; subagent: boolean }> {
      return db.query<{ id: SessionId; launched_by: SessionId; sub: number }, []>(`SELECT id, parent_id IS NOT NULL AS sub, ${LAUNCHED_BY} FROM sessions WHERE parent_id IS NOT NULL OR id IN (SELECT id FROM session_launchers) OR id IN (SELECT substr(key, 20) FROM meta WHERE key >= 'session.started-by:' AND key < 'session.started-by;')`).all()
        .map((row) => ({ id: row.id, by: row.launched_by, subagent: row.sub === 1 }))
    },
    /** The sub-agents with activity since `since`, newest first: the ones a chat list draws under their parents. */
    recentSubagents(since: number, limit: number): SessionId[] {
      return db.query<{ id: SessionId }, [number, number]>("SELECT id FROM sessions WHERE parent_id IS NOT NULL AND archived_at IS NULL AND MAX(updated_at, created_at) >= ? ORDER BY updated_at DESC, id DESC LIMIT ?").all(since, limit).map((row) => row.id)
    },
    /** How many chats are archived, of one project or of all (sub-agents are not chats). */
    archivedCount(directory?: string): number {
      return db.query<{ n: number }, [string | null]>("SELECT COUNT(*) AS n FROM sessions WHERE archived_at IS NOT NULL AND parent_id IS NULL AND directory = COALESCE(?, directory)").get(directory ?? null)?.n ?? 0
    },
    /** The ids of every session that holds the words of `find`, the closest titles first: one read of all the titles, for as many pages as wanted. `shownOnly`: only those that hold them in what a list shows, the title and the folder's own name, in the order it draws them. */
    findSessions(options: SessionQuery, shownOnly = false): SessionId[] {
      return ranked(options, shownOnly) as SessionId[]
    },
    /**
     * Every chat of the list with the agent and the model it runs on, the last used first: one read of the table for whoever asks
     * about many agents or models at once (the bot list), where a query for each would scan it as many times. `empty`: nobody used it.
     */
    sessionRoster(): Array<{ sessionId: SessionId; agent: string; model?: string; empty: boolean }> {
      const blank = new Set<string>(emptySessions.list().map((session) => session.sessionId))
      return db.query<{ id: SessionId; agent: string; model: string | null }, []>("SELECT id, COALESCE(agent, CASE WHEN permission_mode = 'plan' THEN 'plan' ELSE 'build' END) AS agent, model FROM sessions WHERE archived_at IS NULL AND parent_id IS NULL ORDER BY updated_at DESC, id DESC").all()
        .map((row) => ({ sessionId: row.id, agent: row.agent, ...(row.model !== null ? { model: row.model } : {}), empty: blank.has(row.id) }))
    },
    /** Every session `listSessions` would page through, in its order, as ids alone. */
    sessionIds(options: SessionQuery = {}): SessionId[] {
      const { filter, values, order } = sessionFilter(options)
      return db.query<{ id: SessionId }, Array<string | number>>(`SELECT id FROM sessions${filter} ${order}`).all(...values).map((row) => row.id)
    },
    listSessions(options: SessionQuery = {}) {
      const limit = Math.min(options.limit ?? 100, 500)
      const { filter, values, order } = sessionFilter(options)
      const columns = `SELECT id, title, directory, created_at, updated_at, last_seq, parent_id, archived_at, origin, last_human_at, ${LAUNCHED_BY} FROM sessions`
      let rows: SessionRow[]
      if (findWords(options).length) {
        const ids = ranked(options).slice(options.offset ?? 0, (options.offset ?? 0) + limit)
        const byId = new Map(db.query<SessionRow, [string]>(`${columns} WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)).map((row) => [row.id as string, row]))
        rows = ids.flatMap((id) => byId.get(id) ?? [])
      } else rows = db.query<SessionRow, Array<string | number>>(`${columns}${filter} ${order} LIMIT ? OFFSET ?`).all(...values, limit, options.offset ?? 0)
      return rows.map((row) => ({
        sessionId: row.id,
        title: row.title,
        directory: row.directory,
        createdAt: row.created_at,
        updatedAt: row.updated_at || row.created_at,
        lastSeq: row.last_seq,
        queued: q.queuedCount.get(row.id)?.n ?? 0,
        ...(row.parent_id ? { parentId: row.parent_id as SessionId } : {}),
        ...(row.launched_by ? { launchedBy: row.launched_by as SessionId } : {}),
        ...(row.archived_at !== null ? { archivedAt: row.archived_at } : {}),
        ...originFields(row),
      }))
    },
    sessionsWithActiveTurn() {
      return db
        .query<{ id: SessionId; active_turn: string }, []>("SELECT id, active_turn FROM sessions WHERE active_turn IS NOT NULL")
        .all()
        .map((row) => ({ sessionId: row.id, turnId: row.active_turn }))
    },
    /** Which external conversation (e.g. a Codex thread) backs a session, so restarts resume it. */
    engineBindings: {
      owners(engine: string, externalId: string): SessionId[] {
        return db.query<{ session_id: SessionId }, [string, string]>("SELECT session_id FROM engine_bindings WHERE engine = ? AND external_id = ?").all(engine, externalId).map((row) => row.session_id)
      },
      list(sessionId: SessionId): string[] {
        return db.query<{ engine: string }, [string]>("SELECT engine FROM engine_bindings WHERE session_id = ?").all(sessionId).map((row) => row.engine)
      },
      get(sessionId: SessionId, engine: string) {
        return (
          db
            .query<{ external_id: string }, [string, string]>("SELECT external_id FROM engine_bindings WHERE session_id = ? AND engine = ?")
            .get(sessionId, engine)?.external_id ?? undefined
        )
      },
      set(sessionId: SessionId, engine: string, externalId: string) {
        db.query("INSERT INTO engine_bindings(session_id, engine, external_id) VALUES (?, ?, ?) ON CONFLICT(session_id, engine) DO UPDATE SET external_id = excluded.external_id").run(sessionId, engine, externalId)
      },
    },
    /**
     * An engine's own conversation (native engine model history), append-only: saving writes only
     * messages past what is stored, so a long session costs one row per new message, not a rewrite.
     */
    engineMessages: {
      count(sessionId: SessionId, engine: string) { return engineHistory.count(sessionId, engine) },
      /** Bounded tail projection for offline recovery snapshots. */
      tail(sessionId: SessionId, engine: string, limit = 12): unknown[] {
        const from = Math.max(0, engineHistory.count(sessionId, engine) - Math.max(1, Math.min(24, limit)))
        return engineHistory.rows(sessionId, engine, from).map((row) => JSON.parse(codec.unpackText(row.payload)) as unknown)
      },
      load(sessionId: SessionId, engine: string): unknown[] {
        return engineHistory.rows(sessionId, engine).map((row) => JSON.parse(codec.unpackText(row.payload)) as unknown)
      },
      /**
       * `load`, decoding the rows a slice of about `sliceMs` at a time and awaiting `pause` between slices: a history of several MB
       * takes tens of milliseconds to decode, which a terminal hosting the daemon would otherwise spend frozen.
       */
      async loadSliced(sessionId: SessionId, engine: string, pause: () => Promise<void>, sliceMs = 8): Promise<unknown[]> {
        const rows = engineHistory.rows(sessionId, engine)
        const out: unknown[] = []
        let started = performance.now()
        for (const row of rows) {
          out.push(JSON.parse(codec.unpackText(row.payload)) as unknown)
          if (performance.now() - started < sliceMs) continue
          await pause()
          started = performance.now()
        }
        return out
      },
      save(sessionId: SessionId, engine: string, messages: unknown[]) {
        db.transaction(() => {
          const from = engineHistory.count(sessionId, engine)
          if (engine === "native") appendNativeRows(sessionId, from, messages.slice(from))
          else for (let i = from; i < messages.length; i++) engineHistory.insert(sessionId, engine, i, codec.packText(JSON.stringify(messages[i])))
        })()
      },
      /** The first stored message alone (after a compaction, the summary), without loading the whole history. */
      first(sessionId: SessionId, engine: string): unknown | undefined {
        const row = engineHistory.first(sessionId, engine)
        return row ? JSON.parse(codec.unpackText(row.payload)) as unknown : undefined
      },
      /** Atomic swap used by compaction: readers see the old history or the new one, never a mix. */
      replace(sessionId: SessionId, engine: string, messages: unknown[]) {
        db.transaction(() => {
          engineHistory.cut(sessionId, engine, 0)
          forgetColdSizes(sessionId)
          messages.forEach((message, i) => engineHistory.insert(sessionId, engine, i, codec.packText(JSON.stringify(message))))
          // The numbering changed: the counts older turns marked for this engine point nowhere now.
          turns.dropMarks(sessionId, engine)
        })()
      },
    },
    /** The persisted queue in order, for restoring an actor after a restart. */
    queueOf(sessionId: SessionId) {
      return db
        .query<{ queue_id: string; text: string; attachments: string; kind: string; authority_text: string | null }, [string]>(
          "SELECT queue_id, text, attachments, kind, authority_text FROM queue_items WHERE session_id = ? ORDER BY position, queue_id",
        )
        .all(sessionId)
        .map((row) => ({
          queueId: row.queue_id as QueueId,
          text: row.text,
          ...(row.authority_text !== null ? { authorityText: row.authority_text } : {}),
          attachments: JSON.parse(row.attachments) as BlobRef[],
          ...(row.kind === "compact" ? { compact: true as const } : {}),
          ...(row.kind === "notice" ? { notice: true as const } : {}),
          ...(row.kind === "shell" ? { shell: true as const } : {}),
          ...(() => {
            const payload = db.query<{ payload: string }, [string, string]>("SELECT payload FROM events WHERE session_id = ? AND type = 'queue.added' AND json_extract(payload, '$.queueId') = ? ORDER BY seq DESC LIMIT 1").get(sessionId, row.queue_id)?.payload
              ?? sealedTurns.withId(sessionId, "queueId", row.queue_id, ["queue.added"]).at(-1)?.payload
            const event = payload ? JSON.parse(payload) as Extract<SessionEvent, { type: "queue.added" }> : undefined
            return { ...(event?.selection ? { selection: event.selection } : {}), ...(event?.turnOptions ? { turnOptions: event.turnOptions } : {}),...(event?.displayText !== undefined ? { displayText: event.displayText } : {}), ...(event?.messageId ? { messageId: event.messageId } : {}), ...(row.kind === "compact" && event?.instructions ? { instructions: event.instructions } : {}), ...(row.kind === "shell" && event?.local ? { local: true as const } : {}) }
          })(),
        }))
    },
    lastSeq(sessionId: SessionId) {
      return q.lastSeq.get(sessionId)?.last_seq
    },
    /** Replay for reconnect: exactly the events after `afterSeq`, in order (I4). */
    readAfter(sessionId: SessionId, afterSeq: number, limit = 1000): SessionEvent[] {
      if (q.hasTranscriptPrefix.get(sessionId)) return q.readAfter.all(sessionId, afterSeq, limit).map((row) => eventFromRow(row, eventObjects.load))
      return ownAfter(sessionId, afterSeq, limit).map(ownEvent(sessionId))
    },
    readExactAfter(sessionId: SessionId, afterSeq: number, limit = 1000): SessionEvent[] {
      const through = afterSeq + Math.max(1, Math.min(limit, 1000))
      const physical = q.hasTranscriptPrefix.get(sessionId)
        ? db.query<EventRow, [string, number, number]>("SELECT session_id, seq, type, at, payload FROM events_read WHERE session_id = ? AND seq > ? AND seq <= ? ORDER BY seq").all(sessionId, afterSeq, through).map(row => eventFromRow(row, eventObjects.load))
        : ownRange(sessionId, afterSeq, through).map(ownEvent(sessionId))
      const present = new Set(physical.map(event => event.seq))
      for (const event of deltaFold.archived(sessionId, afterSeq, through)) if (!present.has(event.seq)) physical.push(unpackEvent(event as unknown as Record<string, unknown>, eventObjects.load) as SessionEvent)
      if (!physical.length) {
        const next = db.query<{ seq: number | null }, [string, number]>(`SELECT min(seq) AS seq FROM (
          SELECT min(seq) AS seq FROM events_read WHERE session_id = ?1 AND seq > ?2
          UNION ALL SELECT min(first_seq) AS seq FROM folded_deltas WHERE session_id = ?1 AND first_seq > ?2
        )`).get(sessionId, through)?.seq
        const sealedNext = sealedTurns.after(sessionId, through, 1)[0]?.seq
        const first = [next, sealedNext].filter((seq): seq is number => typeof seq === "number").sort((a, b) => a - b)[0]
        if (first !== undefined) return this.readExactAfter(sessionId, first - 1, limit)
      }
      return physical.sort((a, b) => a.seq - b.seq)
    },
    /** Paging for clients that load the newest events first: the newest `limit` events, or the `limit` just older than `beforeSeq`, in ascending order. */
    readBefore(sessionId: SessionId, beforeSeq: number | undefined, limit: number): SessionEvent[] {
      if (q.hasTranscriptPrefix.get(sessionId) !== null) {
        const rows = beforeSeq === undefined ? q.readNewest.all(sessionId, limit) : q.readBefore.all(sessionId, beforeSeq, limit)
        return rows.reverse().map((row) => eventFromRow(row, eventObjects.load))
      }
      return ownBefore(sessionId, beforeSeq, limit).map(ownEvent(sessionId))
    },
    /** Context inspection reads only usage payloads: large tool outputs never enter this report. */
    recentUsage(sessionId: SessionId, limit: number): Extract<SessionEvent, { type: "usage.recorded" }>[] {
      const wanted = Math.min(101, Math.max(1, limit))
      const rows = q.recentUsage.all(sessionId, wanted)
      // Older usage of sealed turns (sealed-turns.ts), with the same reverted-turn exclusion.
      if (rows.length < wanted) rows.push(...sealedTurns.newest(sessionId, (row) => {
        if (row.type !== "usage.recorded") return false
        const turnId = (JSON.parse(row.payload) as { turnId?: string }).turnId
        return !turnId || !q.revertedTurn.get(sessionId, turnId)
      }, wanted - rows.length))
      return rows.reverse().map(ownEvent(sessionId)) as Extract<SessionEvent, { type: "usage.recorded" }>[]
    },
    putBlob(bytes: Uint8Array, mime: string) {
      return blobs.write(bytes, mime)
    },
    /** Registers a stored blob with a session (tool images kept in engine history) so blob cleaning keeps it while the session exists. */
    refBlob(ref: BlobRef, sessionId: SessionId) {
      q.insertBlob.run(ref.sha256, ref.bytes, ref.mime, Date.now())
      q.insertBlobRef.run(ref.sha256, sessionId)
    },
    privacyFiles,
    cold: {
      hasClaudePackages() {
        const dir = path.join(options.dir, "claude-cold")
        return existsSync(dir) && readdirSync(dir).some(name => /\.mzc(?:\.pending|\.lock)?$|^\.[\w-]+\.tmp$/.test(name))
      },
      unavailable: () => privacyFiles.enabled() || !!conversion || fileCheck !== "done" || !!(blobs.pending.size || privateFiles.pending.size),
      recentlyUsed: blobs.recentlyUsed,
      retirePack: blobs.retirePack,
      syncActive: () => writeGuard !== undefined,
      forget: forgetCold,
      asleep(id: string, cutoff: number) {
        return !!db.query(`SELECT 1 FROM sessions s LEFT JOIN drafts d ON d.session_id=s.id WHERE s.id=? AND
          max(s.updated_at,s.created_at,coalesce(d.updated_at,0))<=? AND s.active_turn IS NULL
          AND NOT EXISTS (SELECT 1 FROM queue_items WHERE session_id=s.id)`).get(id, cutoff)
      },
      checkpoint(value: string) {
        // General meta.set truncates at 500 characters. The rolling budget is longer.
        db.query("INSERT OR REPLACE INTO meta(key,value) VALUES('cold.progress.v1',?)").run(value)
      },
      claudeLogs(project: string) {
        return db.query<{ externalId: string; mtime: number }, [string]>(`SELECT substr(m.key,length('cold.part:claude:')+1) AS externalId, json_extract(j.value,'$.mtime') AS mtime
          FROM meta m, json_each(m.value,'$.logs') j WHERE m.key GLOB 'cold.part:claude:*' AND json_extract(j.value,'$.project')=?
          ORDER BY mtime DESC LIMIT 12`).all(project)
      },
      record(kind: "image" | "claude" | "text", key: string, id: string, sizes: { before: number; after: number; logs?: { project: string; mtime: number }[] }) {
        const name = `cold.part:${kind}:${key}`
        const saved = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key=?").get(name)
        const prior = saved && kind === "text" ? JSON.parse(saved.value) as { before: number; after: number } : undefined
        const data = { kind, id, before: sizes.before + (prior?.before ?? 0), after: sizes.after + (prior?.after ?? 0), ...(sizes.logs ? { logs: sizes.logs } : {}) }
        db.query("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)").run(name, JSON.stringify(data))
      },
      report(afterDays: number) {
        const stats = db.query<{ sessions: number; beforeBytes: number; afterBytes: number; packedImages: number; packedClaudeSessions: number }, []>(`SELECT
          count(DISTINCT json_extract(value,'$.id')) AS sessions, coalesce(sum(json_extract(value,'$.before')),0) AS beforeBytes,
          coalesce(sum(json_extract(value,'$.after')),0) AS afterBytes, count(*) FILTER (WHERE key GLOB 'cold.part:image:*') AS packedImages,
          count(*) FILTER (WHERE key GLOB 'cold.part:claude:*') AS packedClaudeSessions FROM meta WHERE key GLOB 'cold.part:*'`).get()!
        // The packer's own rule: every chat that holds the transcript is asleep, drafts included.
        const pending = db.query<{ n: number }, [number]>(`SELECT count(*) AS n FROM (SELECT b.external_id FROM engine_bindings b JOIN sessions s ON s.id=b.session_id
          LEFT JOIN drafts d ON d.session_id=s.id
          WHERE b.engine='claude' AND NOT EXISTS (SELECT 1 FROM meta WHERE key='cold.part:claude:'||b.external_id)
          GROUP BY b.external_id HAVING max(max(s.updated_at,s.created_at,coalesce(d.updated_at,0)))<=? AND count(s.active_turn)=0
          AND sum(EXISTS (SELECT 1 FROM queue_items WHERE session_id=s.id))=0)`).get(now() - afterDays * 86400000)
        return { afterDays, ...stats, pendingClaudeSessions: afterDays ? pending?.n ?? 0 : 0 }
      },
      async pack(id: string, options: NonNullable<Parameters<typeof import("./cold-text").packColdSession>[2]>) {
        if (packingEnabled() === false) return { rows: 0, before: 0, after: 0 }
        return (await import("./cold-text")).packColdSession(db, id, options)
      },
      restoredImage,
      async thaw(id: string) {
        if (!db.query("SELECT 1 FROM meta WHERE key IN (?,?,?)").get(`cold.part:text:${id}`, `cold.text.v1:${id}`, `cold.group:${id}`)) return
        await (await import("./cold-text")).thawColdSession(db, id)
        forgetCold("text", id)
      },
      async textBytes() { return (await import("./cold-text")).coldTextBytes(db) },
      async thawAll() {
        const count = await (await import("./cold-text")).thawAllText(db)
        db.query("DELETE FROM meta WHERE key GLOB 'cold.part:*' OR key GLOB 'cold.group:*' OR key GLOB 'cold.text.v1:*' OR key='cold.progress.v1'").run()
        return count
      },
    },
    blobPath: blobs.materialize,
    hasBlob: blobs.has,
    packBlob: (sha: string) => {
      if (writeGuard || privacyFiles.enabled() || conversion) return
      if (fileCheck === "done" && packingEnabled()) return blobs.pack(sha)
    },
    originalBlobBytes: blobs.originalBytes,
    blobStored: blobs.stored,
    blobReadSize: blobs.readSize,
    readBlob: blobs.read,
    modelImage,
    trimModelImages,
    readBlobAsync: (sha: string) => blobs.readAsync(sha, options.unpackImage),
    readStoredFileAsync(file: string) {
      const hash = path.basename(file)
      if (/^[a-f0-9]{64}$/.test(hash) && blobs.matchesPath(hash, file)) return blobs.readAsync(hash, options.unpackImage)
      return privateFiles.read(file)
    },
    readStoredFile(file: string) {
      const hash = path.basename(file)
      if (/^[a-f0-9]{64}$/.test(hash) && blobs.matchesPath(hash, file)) return blobs.read(hash)
      return privateFiles.read(file)
    },
    writeStoredFile: privateFiles.write,
    environment,
    privacy: {
      enabled: () => privacyDatabase.enabled() && blobs.pending.size + privateFiles.pending.size === 0,
      status() {
        const pending = blobs.pending.size + privateFiles.pending.size
        const target = privacyDatabase.enabled()
        return { enabled: target && pending === 0, target, pending, unreadable: [...blobs.unreadable.keys(), ...privateFiles.unreadable.keys()] }
      },
      set(enabled: boolean) { fileCheck = "done"; beginConversion(enabled); privacyDatabase.set(enabled); convertFiles(); trimModelImages() },
      /** The opening check `deferFileCheck` left for later, a shard directory per turn of the event loop; the full opening conversion runs only when it finds something to act on. */
      checkFiles(): Promise<void> {
        if (fileCheck === "running") return fileChecking ?? Promise.resolve()
        if (fileCheck !== "due") return Promise.resolve()
        fileCheck = "running"
        const pass = () => closed || fileCheck !== "running"
        return fileChecking = (async () => {
          const found = privateFiles.needsOpeningConversion() || await blobs.needsOpeningConversion(pass)
          if (pass()) return
          fileCheck = "done"
          if (found) convertFiles(true)
        })()
      },
    },
    /** A blob the session references (its events carry it): its size and type; undefined for any other hash. */
    sessionBlob(sessionId: SessionId, sha256: string): { bytes: number; mime: string } | undefined {
      return db.query<{ bytes: number; mime: string }, [string, string]>("SELECT b.bytes, b.mime FROM blobs b JOIN blob_refs r ON r.sha256 = b.sha256 WHERE b.sha256 = ? AND r.session_id = ? LIMIT 1").get(sha256, sessionId) ?? undefined
    },
    /** Complete, indexed read for a date range: no per-session caps, no history scan (FC-24). */
    usageDaily(range: { from: string; to: string }): UsageDay[] {
      return db
        .query<UsageDay, [string, string]>(`
          SELECT u.day AS day, SUM(input) AS input, SUM(output) AS output, SUM(reasoning) AS reasoning,
            SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite, SUM(cost_micros) AS costMicros,
            SUM(cost_unknown_calls) AS costUnknownCalls, SUM(calls) AS calls,
            COALESCE(MAX(d.sessions), 0) AS sessions
          FROM usage_daily u
          LEFT JOIN usage_days d ON d.day = u.day
          WHERE u.day BETWEEN ? AND ?
          GROUP BY u.day ORDER BY u.day`)
        .all(range.from, range.to)
    },
    usageSessions(range: { from: string; to: string }) {
      return db
        .query<{ n: number }, [string, string]>("SELECT COUNT(DISTINCT session_id) AS n FROM usage_session_days WHERE day BETWEEN ? AND ?")
        .get(range.from, range.to)?.n ?? 0
    },
    /** Sparse per-day prompts, words, AI time and tool time (indexed range read). */
    usageActivity(range: { from: string; to: string }): UsageActivityDay[] {
      return db
        .query<Omit<UsageActivityDay, "longestAiMs"> & { longestAiMs: number | null }, [string, string]>("SELECT a.day, prompts, words, ai_ms AS aiMs, tool_ms AS toolMs, p.longest_ms AS longestAiMs FROM usage_activity a LEFT JOIN usage_response_peaks p ON p.day = a.day WHERE a.day BETWEEN ? AND ? ORDER BY a.day")
        .all(range.from, range.to)
        .map(({ longestAiMs, ...row }) => longestAiMs === null ? row : { ...row, longestAiMs })
    },
    /** Top tools by completed calls in the range. */
    usageTools(range: { from: string; to: string }, limit = 10): UsageTool[] {
      return db
        .query<UsageTool, [string, string, number]>(`
          SELECT tool, SUM(calls) AS calls, SUM(ms) AS ms, SUM(errors) AS errors
          FROM usage_tools WHERE day BETWEEN ? AND ? GROUP BY tool ORDER BY calls DESC, ms DESC, tool LIMIT ?`)
        .all(range.from, range.to, limit)
    },
    usageByModel(range: { from: string; to: string }) {
      return db
        .query<{ provider: string; model: string; input: number; output: number; calls: number; costMicros: number; costUnknownCalls: number; reasoning: number; cacheRead: number; cacheWrite: number }, [string, string]>(`
          SELECT provider, model, SUM(input) AS input, SUM(output) AS output, SUM(calls) AS calls, SUM(cost_micros) AS costMicros, SUM(cost_unknown_calls) AS costUnknownCalls,
            SUM(reasoning) AS reasoning, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite
          FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY provider, model ORDER BY SUM(input) + SUM(output) + SUM(cache_read) + SUM(cache_write) DESC`)
        .all(range.from, range.to)
    },
    /** Lifetime, peak day, streaks and longest session (all time), with efforts, skills and top sessions for the range. */
    usageInsights: insights.read,
    usageScopes,
    /** What was opened in a range (chats, sub-agents, deleted sessions); its module loads with the first report that asks. */
    usageLaunched: async () => (await import("./usage-launched")).createUsageLaunched(db),
    /** Usage recovered from an external harness's log: separate and reversible, never written into the projections above. */
    usageRecovery: createUsageRecovery(db),
    /** Every model call and finished compaction in order, for the waste report. */
    usageCalls,
    /** Model calls outside turns (title, summary, memory, hooks...), by role and model; never part of the turn sums above. */
    usageAuxiliary,
    usageWidgets: createUsageWidgets(db),
    /** Unsent prompts per session (survive a closed terminal). */
    drafts,
    /** Chats nobody typed in (see `empty-sessions.ts`): listed for reuse and removal, hidden from people's lists with `hideEmpty`. */
    emptySessions: {
      list: emptySessions.list,
      has: emptySessions.has,
      /** Marks a session an API client created on purpose: it is never reused, hidden or removed as an empty chat. */
      markExplicit(sessionId: SessionId) {
        db.query("INSERT INTO meta(key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING").run(`${EXPLICIT_SESSION_KEY}${sessionId}`)
      },
    },
    /** Fork lineage, message labels and cached recaps (session-tree.ts); deleting a session deletes its labels and recap. */
    sessionTree,
    /** Engines that ran a session, a fork's branch point and merged contexts waiting for a turn (session-handoff.ts); they go with the session. */
    handoff,
    /** Session goals and their history (goals.ts); deleting a session deletes its goals. */
    goals,
    /** Turns paused by the provider's usage limit, so Resume at reset survives a restart (usage-pauses.ts). */
    usagePauses,
    /** Secrets pasted into sessions, encrypted at rest (secrets.ts). Deleting a session deletes its secrets. */
    secrets,
    latestQuota() {
      return db
        .query<{ payload: string }, []>("SELECT payload FROM quota_latest ORDER BY provider")
        .all()
        .map((row) => JSON.parse(row.payload) as Extract<GlobalEvent, { type: "quota.snapshot" }>)
    },
    /** Sets the picker title; false when the session does not exist. */
    renameSession(sessionId: SessionId, title: string) {
      return db.query("UPDATE sessions SET title = ? WHERE id = ?").run(title, sessionId).changes > 0
    },
    setSessionPinned(sessionId: SessionId, pinned: boolean) {
      return db.query("UPDATE sessions SET pinned_at = CASE WHEN ? THEN COALESCE(pinned_at, ?) ELSE NULL END WHERE id = ?").run(pinned ? 1 : 0, now(), sessionId).changes > 0
    },
    /** Bounded lifecycle/fan-out state. The generic daemon meta store only allows 500-character facts. */
    sessionData: {
      get(sessionId: SessionId, kind: "lifecycle" | "fanout"): string | undefined {
        const row = db.query<{ lifecycle: string | null; fanout: string | null }, [string]>("SELECT lifecycle, fanout FROM sessions WHERE id = ?").get(sessionId)
        return row?.[kind] ?? undefined
      },
      set(sessionId: SessionId, kind: "lifecycle" | "fanout", value: string) {
        if (Buffer.byteLength(value) > 32_000) throw new RangeError("Session metadata exceeds 32 KB")
        return db.query(kind === "lifecycle" ? "UPDATE sessions SET lifecycle = ? WHERE id = ?" : "UPDATE sessions SET fanout = ? WHERE id = ?").run(value, sessionId).changes > 0
      },
    },
    sessionPinnedAt(sessionId: SessionId) {
      return db.query<{ pinned_at: number | null }, [string]>("SELECT pinned_at FROM sessions WHERE id = ?").get(sessionId)?.pinned_at ?? undefined
    },
    /** Archive only changes visibility. Events, model history, drafts and bindings stay intact. */
    setSessionArchived(sessionId: SessionId, archived: boolean) {
      return db.query("UPDATE sessions SET archived_at = CASE WHEN ? THEN COALESCE(archived_at, ?) ELSE NULL END WHERE id = ?").run(archived ? 1 : 0, now(), sessionId).changes > 0
    },
    /** A session's own model (`/model`); undefined when it follows the settings. Values that no longer parse are ignored. */
    sessionModel(sessionId: SessionId): ModelChoice | undefined {
      const row = db.query<{ model: string | null; effort: string | null; model_options: string | null }, [string]>("SELECT model, effort, model_options FROM sessions WHERE id = ?").get(sessionId)
      if (!row?.model) return undefined
      try {
        const parsed = ModelChoice.safeParse({ ...(row.model_options ? JSON.parse(row.model_options) : {}), model: row.model, ...(row.effort ? { effort: row.effort } : {}) })
        return parsed.success ? parsed.data : undefined
      } catch { return undefined }
    },
    /** Sets or (with undefined) clears a session's own model. False when the session does not exist. */
    setSessionModel(sessionId: SessionId, choice: ModelChoice | undefined) {
      const options = choice ? { ...(choice.variant ? { variant: choice.variant } : {}), ...(choice.parameters ? { parameters: choice.parameters } : {}), ...(choice.fast !== undefined ? { fast: choice.fast } : {}) } : undefined
      return db.query("UPDATE sessions SET model = ?, effort = ?, model_options = ? WHERE id = ?").run(choice?.model ?? null, choice?.effort ?? null, options && Object.keys(options).length ? JSON.stringify(options) : null, sessionId).changes > 0
    },
    /** The custom primary agent a session runs as (`session.agent.set`); undefined = the default (`build`). */
    sessionAgent(sessionId: SessionId): string | undefined {
      return db.query<{ agent: string | null }, [string]>("SELECT agent FROM sessions WHERE id = ?").get(sessionId)?.agent || undefined
    },
    /** Sets or (with undefined) clears a session's agent. False when the session does not exist. */
    setSessionAgent(sessionId: SessionId, agent: string | undefined) {
      return db.query("UPDATE sessions SET agent = ? WHERE id = ?").run(agent ?? null, sessionId).changes > 0
    },
    /** Deletes a session's events and blob references. Usage history is kept (it is an aggregate). */
    deleteSession(sessionId: SessionId) {
      openItems.delete(sessionId)
      transientEvents.forget(sessionId)
      sealedTurns.forget(sessionId)
      const deleted = db.transaction(() => {
        dropHuddleMemberships(sessionId)
        dropSessionMemories(sessionId)
        db.query("DELETE FROM evolution_evidence WHERE session_id = ?").run(sessionId)
        engineHistory.release(sessionId)
        transcript.release(sessionId)
        const shared = eventObjects.referencedBy(sessionId)
        const removed = db.query("DELETE FROM sessions WHERE id = ?").run(sessionId).changes > 0
        forgetCold("text", sessionId)
        db.query("DELETE FROM meta WHERE key IN (?, ?, ?)").run(`${EXPLICIT_SESSION_KEY}${sessionId}`, `session.started-by:${sessionId}`, `session.later:${sessionId}`)
        eventObjects.drop(shared)
        return removed
      })()
      huddleMembers.delete(sessionId)
      return deleted
    },
    /** Removes blobs no session references any more and returns the bytes freed. */
    collectBlobs() {
      const result = removeOrphanBlobs()
      turns.storage.sweep()
      eventObjects.sweep()
      db.run("PRAGMA incremental_vacuum")
      return result
    },
    /**
     * Deletes blob files no row owns and no draft holds that are older than `graceMs` (a week by default): images pasted
     * and never sent. Only files go; rows and sessions are untouched, so it is safe whenever the daemon is idle.
     */
    removeStrayBlobs(graceMs = STRAY_SWEEP_GRACE_MS, shard?: number) {
      if (!shard) trimModelImages()
      let freedBytes = 0
      const strays = strayFiles(graceMs, blobs.scan(shard?.toString(16).padStart(2, "0")))
      for (const file of strays) {
        removeBlob(file.name)
        freedBytes += file.bytes
      }
      return { removed: strays.length, freedBytes }
    },
    /**
     * Where the disk goes. Aggregates only: one pass over events for per-session bytes (octet_length
     * reads the record header, not the payload). Charge references their actual on-disk size.
     */
    /** What the database takes on disk now. */
    databaseBytes: () => fileSize(dbPath),
    storageReport(): StorageReport {
      const one = <T>(sql: string) => db.query<T, []>(sql).get()
      const num = (sql: string) => Number(one<{ n: number | null }>(sql)?.n ?? 0)
      const dbBytes = fileSize(dbPath)
      const perSession = db
        .query<{ id: string; bytes: number }, []>(`SELECT id, SUM(bytes) AS bytes FROM (
          SELECT session_id AS id, SUM(octet_length(payload)) AS bytes FROM events GROUP BY session_id
          UNION ALL SELECT session_id AS id, SUM(length(data)) AS bytes FROM turn_blocks GROUP BY session_id
          UNION ALL SELECT session_id AS id, SUM(length(data)) AS bytes FROM folded_deltas GROUP BY session_id
        ) GROUP BY id`)
        .all()
      const eventBytes = perSession.reduce((sum, row) => sum + row.bytes, 0)
      const files = blobs.scan()
      const sizes = new Map(files.map((file) => [file.name, file.bytes] as const))
      const blobBytesBySession = new Map<string, number>()
      for (const row of db.query<{ id: string; sha256: string }, []>("SELECT session_id AS id, sha256 FROM blob_refs").iterate()) {
        blobBytesBySession.set(row.id, (blobBytesBySession.get(row.id) ?? 0) + (sizes.get(row.sha256) ?? 0))
      }
      const ranked = perSession
        .map((row) => ({ id: row.id, bytes: row.bytes + (blobBytesBySession.get(row.id) ?? 0) }))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, TOP_SESSIONS)
      const info = db.query<{ title: string; directory: string; updated_at: number }, [string]>("SELECT title, directory, updated_at FROM sessions WHERE id = ?")
      const orphan = db.query<{ sha256: string }, []>(`SELECT sha256 FROM blobs WHERE sha256 NOT IN (SELECT sha256 FROM blob_refs) AND sha256 NOT IN (${unsent})`).all()
      const strays = strayFiles(undefined, files)
      const objectives = goalFiles()
      const orphanObjectives = objectives.filter((file) => file.orphan)
      const engineBytes = num("SELECT SUM(octet_length(payload)) AS n FROM engine_messages")
      const forkExtras = () => {
        const sharedHistory = engineHistory.shared()
        const objects = eventObjects.stats()
        return {
          forkRefs: sharedHistory.forks,
          sharedMessages: sharedHistory.messages,
          sharedBytes: sharedHistory.bytes,
          eventObjects: objects.objects,
          eventObjectBytes: objects.objectBytes,
          eventObjectRefs: objects.refs,
        }
      }
      const mode = num1("PRAGMA auto_vacuum")
      const autoVacuum = mode === 2 ? "incremental" : mode === 1 ? "full" : "none"
      return {
        dbBytes,
        walBytes: fileSize(`${dbPath}-wal`),
        blobBytes: files.reduce((sum, file) => sum + file.bytes, 0),
        blobs: num("SELECT COUNT(*) AS n FROM blobs"),
        orphanBlobs: orphan.length + strays.length,
        orphanBytes: orphan.reduce((sum, row) => sum + (sizes.get(row.sha256) ?? 0), 0) + strays.reduce((sum, file) => sum + file.bytes, 0),
        goalFiles: objectives.length,
        goalBytes: objectives.reduce((sum, file) => sum + file.bytes, 0),
        orphanGoalFiles: orphanObjectives.length,
        orphanGoalBytes: orphanObjectives.reduce((sum, file) => sum + file.bytes, 0),
        sessions: num("SELECT COUNT(*) AS n FROM sessions"),
        events: num("SELECT SUM(last_seq) AS n FROM sessions"),
        eventBytes,
        engineBytes,
        otherBytes: Math.max(0, dbBytes - eventBytes - engineBytes),
        freeBytes: num1("PRAGMA freelist_count") * num1("PRAGMA page_size"),
        autoVacuum,
        ...upkeep.extras(),
        ...forkExtras(),
        topSessions: ranked.flatMap((row) => {
          const found = info.get(row.id)
          return found ? [{ sessionId: row.id, title: found.title, directory: found.directory, updatedAt: found.updated_at, bytes: row.bytes }] : []
        }),
      }
    },
    /**
     * Retention: removes sessions idle for `olderThanDays` (0 = none) except those with an active turn,
     * a queued message, a draft saved since the cutoff, a live loop's root session, the sessions of an unfinished workflow or an id in `protect`; then orphan blobs; then
     * shrinks the files (incremental vacuum, WAL truncate, and a full VACUUM only when `vacuum`).
     * `dryRun` measures what would go and changes nothing.
     */
    cleanStorage(options: { olderThanDays: number; dryRun?: boolean; vacuum?: boolean; protect?: ReadonlySet<string>; strayGraceMs?: number }): StorageCleanResult & { sessionIds: string[] } {
      const dryRun = options.dryRun === true
      const cutoff = now() - options.olderThanDays * DAY_MS
      const live = new Set([...(options.protect ?? [])])
      for (const loop of this.loops.all()) if (!FINISHED_LOOP_STATES.has(loop.state)) live.add(loop.sessionId)
      for (const run of this.workflows.all()) if (!(FINISHED_WORKFLOW_STATES as readonly string[]).includes(run.state)) for (const sessionId of workflowSessionIds(run)) live.add(sessionId)
      const old = options.olderThanDays > 0
        ? db
            .query<{ id: string; last_seq: number; active: number; queued: number; drafted: number }, [number, number]>(
              // A draft saved since the cutoff is recent work in an old session (its events are older): the session stays.
              "SELECT id, last_seq, active_turn IS NOT NULL AS active, EXISTS(SELECT 1 FROM queue_items q WHERE q.session_id = s.id) AS queued, EXISTS(SELECT 1 FROM drafts d WHERE d.session_id = s.id AND d.updated_at >= ?) AS drafted FROM sessions s WHERE updated_at < ?",
            )
            .all(cutoff, cutoff)
        : []
      const eligible = old.filter((row) => !row.active && !row.queued && !row.drafted && !live.has(row.id))
      const ids = eligible.map((row) => row.id)
      const sizeOnDisk = () => fileSize(dbPath) + fileSize(`${dbPath}-wal`) + blobs.totalBytes() + goalFiles().reduce((sum, file) => sum + file.bytes, 0)
      const before = sizeOnDisk()
      const orphanObjectives = goalFiles(new Set(ids)).filter((file) => file.orphan)

      // The doomed set lives in a temp table so blob ownership can be decided in SQL.
      db.run("CREATE TEMP TABLE IF NOT EXISTS clean_ids(id TEXT PRIMARY KEY)")
      db.run("DELETE FROM clean_ids")
      const mark = db.query("INSERT OR IGNORE INTO clean_ids(id) VALUES (?)")
      for (const id of ids) mark.run(id)
      const sum = (sql: string) => Number(db.query<{ n: number | null }, []>(sql).get()?.n ?? 0)
      const eventsRemoved = eligible.reduce((total, row) => total + row.last_seq, 0)
      const base = { dryRun, olderThanDays: options.olderThanDays, sessionsRemoved: ids.length, eventsRemoved, protectedSessions: old.length - eligible.length, goalFilesRemoved: orphanObjectives.length }
      if (dryRun) {
        const files = blobs.scan()
        const strays = strayFiles(options.strayGraceMs, files)
        const removable = new Set(db.query<{ sha256: string }, []>(`SELECT b.sha256 FROM blobs b WHERE NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.sha256 = b.sha256 AND r.session_id NOT IN (SELECT id FROM clean_ids)) AND b.sha256 NOT IN (${unsent})`).all().map((row) => row.sha256))
        const freed = { n: removable.size, bytes: files.reduce((total, file) => total + (removable.has(file.name) ? file.bytes : 0), 0) }
        const estimate = sum("SELECT SUM(octet_length(payload)) AS n FROM events WHERE session_id IN (SELECT id FROM clean_ids)") + sum("SELECT SUM(length(data)) AS n FROM turn_blocks WHERE session_id IN (SELECT id FROM clean_ids)") + sum("SELECT SUM(octet_length(payload)) AS n FROM engine_messages WHERE session_id IN (SELECT id FROM clean_ids)") + Number(freed?.bytes ?? 0) + strays.reduce((total, file) => total + file.bytes, 0) + orphanObjectives.reduce((total, file) => total + file.bytes, 0)
        db.run("DELETE FROM clean_ids")
        return { ...base, blobsRemoved: (freed?.n ?? 0) + strays.length, bytesReclaimed: estimate, vacuumed: false, sessionIds: ids }
      }
      db.run("DELETE FROM clean_ids")

      const remove = db.transaction((batch: string[]) => {
        const stmt = db.query("DELETE FROM sessions WHERE id = ?")
        for (const id of batch) {
          dropHuddleMemberships(id)
          dropSessionMemories(id)
          db.query("DELETE FROM evolution_evidence WHERE session_id = ?").run(id)
          engineHistory.release(id)
          transcript.release(id)
          stmt.run(id)
          forgetCold("text", id)
          openItems.delete(id)
        }
      })
      for (let i = 0; i < ids.length; i += CLEAN_BATCH) {
        const batch = ids.slice(i, i + CLEAN_BATCH)
        remove(batch)
        for (const id of batch) huddleMembers.delete(id)
      }
      // Global events are read back only as the newest gseq and the settings history: older quota snapshots, job states and the like
      // go with the same cutoff. The newest row stays, so the next gseq keeps counting up.
      if (options.olderThanDays > 0) db.query("DELETE FROM global_events WHERE at < ? AND type != 'settings.changed' AND gseq < (SELECT MAX(gseq) FROM global_events)").run(cutoff)
      for (const file of orphanObjectives) rmSync(file.file, { force: true })
      const orphans = removeOrphanBlobs(options.strayGraceMs)
      turns.storage.sweep()
      eventObjects.sweep()
      if (num1("PRAGMA auto_vacuum") === 2) db.run("PRAGMA incremental_vacuum")
      db.run("PRAGMA wal_checkpoint(TRUNCATE)")
      if (options.vacuum) {
        db.run("VACUUM")
        db.run("PRAGMA wal_checkpoint(TRUNCATE)")
      }
      return { ...base, blobsRemoved: orphans.removed, bytesReclaimed: Math.max(0, before - sizeOnDisk()), vacuumed: options.vacuum === true, sessionIds: ids }
    },
    /**
     * Moves data written before compression existed into the compact forms (model history, large tool results, file
     * snapshots) and, with `deltaIdleDays`, drops the streaming deltas of finished messages in sessions idle that long.
     * Never touches a session with an active turn or one in `protect`. Bytes are measured from the files, like cleaning.
     */
    compactStorage(options: { dryRun?: boolean; deltaIdleDays?: number; protect?: ReadonlySet<string>; rowLimit?: number; vacuum?: boolean }): CompactResult & { bytesReclaimed: number; vacuumed: boolean } {
      const sizeOnDisk = () => fileSize(dbPath) + fileSize(`${dbPath}-wal`)
      const before = sizeOnDisk()
      const result = upkeep.compact(options)
      if (options.dryRun) return { ...result, bytesReclaimed: 0, vacuumed: false }
      if (num1("PRAGMA auto_vacuum") === 2) db.run("PRAGMA incremental_vacuum")
      db.run("PRAGMA wal_checkpoint(TRUNCATE)")
      if (options.vacuum) {
        db.run("VACUUM")
        db.run("PRAGMA wal_checkpoint(TRUNCATE)")
      }
      return { ...result, bytesReclaimed: Math.max(0, before - sizeOnDisk()), vacuumed: options.vacuum === true }
    },
    /**
     * Removes one `session.orchestration` row a newer row of the same card replaced (a loop's unread notice). The card is keyed by
     * its group id, so clients that saw the old row update it in place; readers of the log see only the newer one. A row another
     * session's transcript points at stays.
     */
    dropSupersededCard(sessionId: SessionId, seq: number): boolean {
      return db.query(`DELETE FROM events WHERE session_id = ?1 AND seq = ?2 AND type = 'session.orchestration'
        AND NOT EXISTS (SELECT 1 FROM transcript_prefix p WHERE p.parent_id = ?1 AND p.parent_seq = ?2)`).run(sessionId, seq).changes > 0
    },
    /** Deletes the foreground and queue snapshots a settled session superseded (transient-events.ts); the daemon calls it when idle. */
    pruneSettledEvents(limit = 20) {
      return transientEvents.prune(limit)
    },
    /** Deletes up to `limit` global events no reader needs (all but the settings history and the newest); the daemon calls it when idle. */
    pruneGlobalEvents(limit = 500): { removed: number; complete: boolean } {
      // Idle upkeep only: the statement is declared here, not with the store's per-event queries.
      const removed = db.query("DELETE FROM global_events WHERE gseq IN (SELECT gseq FROM global_events WHERE type != 'settings.changed' AND gseq < ? ORDER BY gseq LIMIT ?)").run(gseq, limit).changes
      return { removed, complete: removed < limit }
    },
    /** Moves settled turns into blocks (sealed-turns.ts), after the snapshot pruning; the daemon calls it when idle. */
    sealSettledTurns(limit = 50) {
      // A completion folds its deltas when it is written; this retries the turn's items before their rows move into a block.
      const result = sealedTurns.seal(limit, (sessionId, rows) => {
        let removed = 0
        for (const row of rows) if (row.type === "item.completed") removed += deltaFold.fold(eventFromColumns(sessionId, row.seq, row.at, row.type, row.payload, eventObjects.load))
        return removed
      })
      // Sealing a backlog frees most of the events table: hand it back to the file system a bounded step at a time (about
      // 50 ms per step on a laptop) until no free page is left, instead of keeping the file at its old size.
      if (num1("PRAGMA auto_vacuum") !== 2 || !num1("PRAGMA freelist_count")) return result
      db.run(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`)
      return { ...result, complete: result.complete && !num1("PRAGMA freelist_count") }
    },
    foldStoredDeltas(limit = 100) {
      const result = deltaFold.migrate(limit)
      if (result.removed && num1("PRAGMA auto_vacuum") === 2) db.run("PRAGMA incremental_vacuum(32)")
      if (!result.complete) return result
      // Then rows written with their envelope inside the payload, in batches as small as the folding ones.
      const envelopes = eventEnvelopes.migrate(limit)
      return { visited: envelopes.visited, removed: 0, complete: envelopes.complete }
    },
    close() {
      closed = true
      try { db.run("PRAGMA wal_checkpoint(TRUNCATE)") } finally { try { db.close() } finally { lock.release() } }
    },
  }
  } catch (error) {
    try { privateDb?.db.close() } finally { lock.release() }
    throw error
  }
}
export type Store = ReturnType<typeof openStore>
