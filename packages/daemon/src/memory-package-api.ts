import { MEMORY_CONTRIBUTIONS_PER_SESSION, MEMORY_PENDING_PER_PACKAGE, estimateTokens, memoryCategoryId, redactSecrets, type MemoryContributeInput, type MemoryContributeResult, type MemoryEntry, type MemoryId, type MemoryRecallInput, type MemoryRecallResult, type RecalledMemory, type SessionId } from "@mendcode/protocol"
import { selectMemories } from "@mendcode/engine-native"
import type { Store } from "@mendcode/store"
import { memorySettings } from "./memory-config"
import { findDuplicate, findNearDuplicate } from "./memory-duplicates"

/**
 * The memory API for packages (docs/memory.md, "Memory for packages"): `recall` reads what applies to a task and `contribute` proposes a
 * learning. Neither starts anything at boot; the daemon imports this file on the first call.
 *
 * `recall` is read-only. It ranks the project's saved memories and the profile's user memories with the native retrieval
 * (`selectMemories`) and names why each was picked. `contribute` never saves: the learning enters Pending with its provenance, through
 * the same duplicate check the other proposal paths use, and a session may add only a few.
 */

const DEFAULT_BUDGET_TOKENS = 1_500
const MAX_HITS = 50
/** What a recalled memory's fields add around its text in the answer, so the budget counts what the caller receives. */
const ENTRY_OVERHEAD_CHARS = 24

type Deps = {
  store: Store
  profile(directory: string): string
  now(): number
}

type ContributeDeps = Deps & {
  id(): MemoryId
  changed(memoryId: MemoryId, change: "added"): void
}

/** The memories a package may read: saved facts of this project and of the user's profile, never session scope, never an assistant draft or a revision. */
function readable(deps: Deps, directory: string): MemoryEntry[] {
  return deps.store.memories.list({ directory, profile: deps.profile(directory), status: "saved" })
    .filter((entry) => entry.scope !== "session" && !entry.details?.action && (entry.kind === undefined || entry.kind === "new"))
}

function reasonFor({ entry, rank, total, linked, task }: { entry: MemoryEntry; rank: number | undefined; total: number; linked: boolean; task: boolean }) {
  if (entry.pinned) return "pinned by the user"
  if (rank !== undefined) return `matches the task (${rank + 1} of ${total})`
  if (linked) return "linked to a memory that matches the task"
  if (entry.scope === "user" && memoryCategoryId(entry.category) === "constraints") return "standing rule of the user"
  return task ? "recent, no direct match with the task" : "recent (no task given)"
}

/** The memories that apply to `task` for `directory`, best first, each with the reason it was picked, within the budget. */
export function recallMemory(deps: Deps, directory: string, input: MemoryRecallInput): MemoryRecallResult {
  const settings = memorySettings(deps.store.settings.get(), directory)
  const budgetTokens = Math.min(input.budgetTokens ?? DEFAULT_BUDGET_TOKENS, settings.memoryMaxPromptTokens ?? 10_000)
  if (settings.memoryEnabled === false) return { memories: [], budgetTokens, tokens: 0, omitted: 0, disabled: true }
  const task = input.task?.trim() ?? ""
  const budgetChars = budgetTokens * 4
  const memories: RecalledMemory[] = []
  let used = 0
  // The user's profile stands for the memories it folds, as in a chat's prompt: its rules come first and those are not listed again. A
  // rule the budget has no room for stands for none.
  const profile = deps.store.memoryProfiles.read(deps.profile(directory))
  const folded = new Set<string>()
  const left = (profile?.rules ?? []).filter((rule) => {
    const text = redactSecrets(rule.text).text
    const reason = `standing rule of the user's profile (${rule.sources.length} ${rule.sources.length === 1 ? "memory" : "memories"})`
    const size = text.length + reason.length + ENTRY_OVERHEAD_CHARS
    if (used + size > budgetChars) return true
    used += size
    for (const id of rule.sources) folded.add(id)
    memories.push({ memoryId: rule.sources[0]!, scope: "user", category: "preferences", text, pinned: false, reason })
    return false
  })
  const rules = memories.length
  const eligible = readable(deps, directory).filter((entry) => entry.pinned || !folded.has(entry.memoryId))
  const ids = new Set(eligible.map((entry) => entry.memoryId as string))
  const hits = task ? deps.store.memories.related({ text: task, directory, profile: deps.profile(directory), limit: MAX_HITS }).filter((hit) => ids.has(hit.memory.memoryId)) : []
  const links = eligible.length > 1 ? deps.store.memories.links(eligible.map((entry) => entry.memoryId)) : []
  const rankOf = new Map(hits.map((hit, index) => [hit.memory.memoryId as string, index]))
  const linked = new Set<string>()
  for (const link of links) {
    if (link.kind !== "related" && link.kind !== "supports") continue
    if (rankOf.has(link.from)) linked.add(link.to)
    if (rankOf.has(link.to)) linked.add(link.from)
  }
  const ranked = selectMemories({ entries: eligible, hits, links, now: deps.now(), maxChars: budgetChars, ambient: !task })

  for (const entry of ranked) {
    const text = redactSecrets(entry.text).text
    const reason = reasonFor({ entry, rank: rankOf.get(entry.memoryId), total: hits.length, linked: linked.has(entry.memoryId), task: task.length > 0 })
    const size = text.length + reason.length + ENTRY_OVERHEAD_CHARS
    if (used + size > budgetChars) continue
    used += size
    memories.push({ memoryId: entry.memoryId, scope: entry.scope === "user" ? "user" : "project", category: memoryCategoryId(entry.category), text, pinned: entry.pinned === true, reason })
  }
  return { memories, budgetTokens, tokens: estimateTokens(used), omitted: eligible.length - (memories.length - rules) + left.filter((rule) => !rule.sources.some((id) => ids.has(id))).length }
}

const fromPackage = (entry: MemoryEntry) => entry.details?.originSource === "package"

/**
 * Proposes one learning for a session's project. It is written Pending, with the package, the session, the evidence and the confidence
 * on the entry, and nothing it returns means "saved": approval stays the user's. A repeat of any memory (saved, pending or archived, so a
 * rejected one does not come back) is a `duplicate`; a session past its limit, or a package with too many waiting, is `refused`.
 */
export function contributeMemory(deps: ContributeDeps, args: { sessionId: SessionId; input: MemoryContributeInput }): MemoryContributeResult {
  const { sessionId, input } = args
  const directory = deps.store.sessionDirectory(sessionId)
  if (!directory) throw new RangeError("[MEMORY]: memory.contribute needs an existing session")
  const settings = memorySettings(deps.store.settings.get(), directory)
  if (settings.memoryEnabled === false) return { outcome: "refused", reason: "disabled", message: "[MEMORY]: memory is disabled (memoryEnabled off)" }
  const scope = input.scope ?? "project"
  const all = deps.store.memories.list({ directory, profile: deps.profile(directory) })
  const text = redactSecrets(input.text)
  const same = findDuplicate(all, text.text) ?? findNearDuplicate(all, text.text, scope)
  if (same) return { outcome: "duplicate", existing: { id: same.memoryId, status: same.status } }
  const mine = all.filter((entry) => fromPackage(entry) && entry.details?.originSessionId === sessionId)
  if (mine.length >= MEMORY_CONTRIBUTIONS_PER_SESSION) return { outcome: "refused", reason: "session-limit", message: `[MEMORY]: a session may propose ${MEMORY_CONTRIBUTIONS_PER_SESSION} learnings through packages; the user reviews them first` }
  const waiting = all.filter((entry) => fromPackage(entry) && entry.status === "pending" && entry.details?.originPackage === input.package).length
  if (waiting >= MEMORY_PENDING_PER_PACKAGE) return { outcome: "refused", reason: "package-limit", message: `[MEMORY]: ${input.package} already has ${MEMORY_PENDING_PER_PACKAGE} proposals waiting for review` }
  const memoryId = deps.id()
  deps.store.memories.add({
    memoryId,
    scope,
    ...(scope === "user" ? { profile: deps.profile(directory) } : { directory }),
    text: text.text,
    category: input.category ?? "other",
    source: "agent",
    status: "pending",
    details: { confidence: input.confidence, sensitivity: "low", evidence: redactSecrets(input.evidence).text, originSource: "package", originPackage: input.package, originSessionId: sessionId, tags: [`package:${input.package}`.slice(0, 64)] },
  })
  deps.changed(memoryId, "added")
  return { outcome: "pending", memoryId, redacted: text.count, remaining: MEMORY_CONTRIBUTIONS_PER_SESSION - mine.length - 1 }
}
