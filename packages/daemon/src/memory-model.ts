import { MEMORY_CATEGORY_IDS, MemoryAssistantAction, checkMemoryCategory, MemoryModelInput, redactSecrets } from "@mendcode/protocol"
import type { MemoryAssistantSettings, MemoryCategoryId, MemoryDetails, MemoryEntry, MemoryId, MemoryModelInput as ModelInput, MemoryPolicyValue, MemoryScope, SessionId } from "@mendcode/protocol"
import { saysItLasts } from "@mendcode/engine-native"
import type { Store } from "@mendcode/store"
import { memoryGraph } from "./memory-graph"
import { findNearDuplicate } from "./memory-duplicates"
import { effectiveMemoryFigures, memorySettings } from "./memory-config"
import { memoryPreview } from "./memory-preview"
import { dreamAlertField } from "./dream-retry"

/** Where a memory came from (stored in its details): the session and the engine that ran it. */
export type MemoryOrigin = { originSessionId?: string; originEngine?: string }

/** What an approved policy/category/Dream draft may change; the daemon owns each effect (settings, schedule, Dream run). */
export type MemoryAssistantControl = {
  /** `undefined` resets the category to its built-in policy. */
  categoryPolicy(category: MemoryCategoryId, policy: MemoryPolicyValue | undefined): void
  settings(patch: MemoryAssistantSettings): void
  dreamAt(at: string): void
  /** One Dream pass whose proposals all wait in Pending. */
  dryRun(directory: string): { runId: number } | { error: string }
}

const WRITE_ACTIONS = new Set(["propose", "add", "update", "upsert_fact"])
/** A write's category must be a known one (a near miss such as `category conventions` becomes its id); otherwise the call fails with the list. */
function knownCategories(args: ModelInput): ModelInput {
  if (!WRITE_ACTIONS.has(args.action)) return args
  const check = (category: string) => {
    const checked = checkMemoryCategory(category)
    if ("error" in checked) throw new RangeError(checked.error)
    return checked.category
  }
  return { ...args, ...(args.category !== undefined ? { category: check(args.category) } : {}), ...(args.categoryIDs !== undefined ? { categoryIDs: args.categoryIDs.map(check).filter(Boolean) } : {}) }
}
/** What the agent is told when a memory it meant for every project stays in the chat. */
const CHAT_ONLY = "Kept for this chat only: the user did not say it holds beyond it. Do not save it again; if they say it always applies, then save it for all projects."
/** A message this short ("ok, go on") adds nothing of its own: the one before it is what the user said. */
const GO_AHEAD_WORDS = 4
/** Whether the user's latest message says it lasts, or the one before when the latest only gives the go-ahead. */
export function lastsBeyond(messages: readonly string[]): boolean {
  const [before, latest] = messages.length > 1 ? [messages.at(-2)!, messages.at(-1)!] : [undefined, messages[0] ?? ""]
  if (saysItLasts(latest)) return true
  return before !== undefined && latest.trim().split(/\s+/).length <= GO_AHEAD_WORDS && saysItLasts(`${before}\n${latest}`)
}
const CONTROL_KINDS = new Set(["propose-policy", "edit-category", "delete-category", "create-category", "dream-dry-run", "dream-service-start"])
const FIXED_CATEGORIES = "v2 keeps a fixed category list; change a category's policy with edit-category instead"

/** The first local time in free text as `HH:MM` (a window such as 18:00-23:00 gives its start). */
export function firstClockTime(text: string) {
  const match = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/.exec(text)
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : undefined
}

export function createMemoryModel(input: {
  store: Store
  profile(directory: string): string
  now?(): number
  id(): MemoryId
  categories(): unknown
  /** `entry` is the memory as it was, for a deletion (the store no longer has it). */
  changed(memoryId: MemoryId, change: "added" | "updated" | "deleted" | "linked", entry?: MemoryEntry): void
  /** The user's last messages that a turn took, oldest first; unset trusts the scope the agent asks for. */
  asked?(sessionId: SessionId): string[]
  propose(entry: { scope: MemoryScope; directory: string; sessionId?: SessionId; text: string; category: string; origin?: MemoryOrigin }): { memoryId?: string; outcome: string }
  control?: MemoryAssistantControl
}) {
  const { store } = input
  const scopeOf = (scope?: string) => scope === "user" || scope === "global" ? "user" as const : scope === "session" ? "session" as const : "project" as const
  const entries = (directory: string, session?: SessionId) => store.memories.list({ directory, profile: input.profile(directory), ...(session ? { session } : {}) })
  const sessionOf = (origin?: MemoryOrigin) => origin?.originSessionId as SessionId | undefined
  /** Where a memory of `scope` is stored. */
  function placeOf(directory: string, scope: MemoryScope, session?: SessionId) {
    if (scope === "user") return { scope, profile: input.profile(directory) }
    if (scope === "project") return { scope, directory }
    if (!session) throw new Error("scope session needs a chat")
    return { scope, directory, sessionId: session }
  }
  /** A new memory for every project that the user never said lasts belongs to the chat it came from. */
  function chatOnly(args: ModelInput, session?: SessionId) {
    return !!session && !!input.asked && scopeOf(args.scope) === "user" && ["add", "propose", "upsert_fact"].includes(args.action) && !lastsBeyond(input.asked(session))
  }
  function target(directory: string, id: MemoryId | undefined, session?: SessionId) {
    const found = entries(directory, session).find((entry) => entry.memoryId === id && !entry.details?.action)
    if (!found) throw new Error("Unknown memory in this project/area")
    return found
  }
  function details(args: ModelInput, current?: MemoryDetails): MemoryDetails {
    const patch = Object.fromEntries(["tags", "categoryIDs", "evidence", "confidence", "sensitivity"].flatMap((key) => {
      const value = args[key as keyof ModelInput]
      return value === undefined ? [] : [[key, value]]
    }))
    return JSON.parse(redactSecrets(JSON.stringify({ ...current, ...patch, ...(args.scope === "workspace" || args.scope === "group-view" ? { graphScope: args.scope } : {}) })).text) as MemoryDetails
  }
  function add(directory: string, args: ModelInput, pending = false, action?: MemoryAssistantAction, origin?: MemoryOrigin) {
    if (!args.text?.trim()) throw new Error("text is required")
    const memoryId = args.id ?? input.id()
    if (store.memories.get(memoryId)) throw new Error("Memory id already exists")
    store.memories.add({ memoryId, ...placeOf(directory, scopeOf(args.scope), sessionOf(origin)), text: redactSecrets(args.text).text, category: args.category ?? args.categoryIDs?.[0] ?? "", details: { confidence: .8, sensitivity: "low", ...details(args), ...origin, ...(action ? { action, originDirectory: directory } : {}) }, source: "agent", status: pending ? "pending" : "saved" })
    input.changed(memoryId, "added")
    return store.memories.get(memoryId)!
  }
  function graph(directory: string) {
    const saved = entries(directory).filter((entry) => entry.status === "saved" && !entry.details?.action)
    return memoryGraph(saved, store.memories.links(saved.map((entry) => entry.memoryId)))
  }
  function request(directory: string, value: ModelInput, origin?: MemoryOrigin, approved = false): Record<string, unknown> {
    const session = sessionOf(origin)
    const parsed = knownCategories(MemoryModelInput.parse(value))
    const held = !approved && chatOnly(parsed, session)
    // An existing memory keeps the scope it has; a new one starts in the chat.
    const { scope: _wanted, ...rest } = parsed
    const args: ModelInput = !held ? parsed : parsed.id && store.memories.get(parsed.id) ? rest : { ...rest, scope: "session" }
    const result = run(directory, args, session, origin)
    return held && args.scope && (result.written === true || result.outcome === "saved" || result.outcome === "pending") ? { ...result, note: CHAT_ONLY } : result
  }
  function run(directory: string, args: ModelInput, session: SessionId | undefined, origin?: MemoryOrigin): Record<string, unknown> {
    const visible = entries(directory, session).filter((entry) => !entry.details?.action)
    const saved = visible.filter((entry) => entry.status === "saved")
    const scoped = args.scope ? saved.filter((entry) => entry.scope === scopeOf(args.scope)) : saved
    const limit = args.maxEntries ?? args.maxFacts ?? 20
    if (args.action === "status") {
      const raw = store.settings.get()
      const settings = memorySettings(raw, directory)
      return { enabled: settings.memoryEnabled !== false, use: settings.memoryUse === true, generate: settings.memoryGenerate === true, tier: raw.tier, maxEntries: settings.memoryMaxEntries ?? 50, projectMaxEntries: settings.memoryProjectMaxEntries ?? 3, effective: effectiveMemoryFigures(raw, directory), user: saved.filter((entry) => entry.scope === "user").length, project: saved.filter((entry) => entry.scope === "project").length, pending: visible.filter((entry) => entry.status === "pending").length, ...dreamAlertField(store.dreamRuns.list(directory)) }
    }
    if (args.action === "preview") return memoryPreview({ store, profile: input.profile, now: input.now ?? Date.now }, directory, { query: args.query })
    if (args.action === "categories") return { categories: input.categories() }
    if (args.action === "list") return { memories: (args.scope ? scoped : saved.filter((entry) => entry.scope === "project")).slice(0, limit) }
    if (args.action === "search" || args.action === "context") {
      const query = args.query?.trim()
      const words = query?.toLowerCase().split(/[^\p{L}\p{N}_.@/-]+/u).filter(Boolean) ?? []
      const ranked = query ? store.memories.related({ text: query, directory, profile: input.profile(directory), limit: 100, ...(session ? { session } : {}) }).map((hit) => hit.memory) : scoped
      const seen = new Set(ranked.map((entry) => entry.memoryId))
      const metadata = saved.filter((entry) => !seen.has(entry.memoryId) && words.some((word) => `${entry.details?.tags?.join(" ") ?? ""} ${entry.details?.categoryIDs?.join(" ") ?? ""}`.toLowerCase().includes(word)))
      const hits = [...ranked, ...metadata]
      return { memories: hits.filter((entry) => !entry.details?.action && (!args.scope || entry.scope === scopeOf(args.scope))).slice(0, limit) }
    }
    if (args.action === "overview" || args.action === "validate") {
      const report = graph(directory)
      const issues = report.links.filter((link) => !report.nodes.some((entry) => entry.memoryId === link.from) || !report.nodes.some((entry) => entry.memoryId === link.to))
      return { ...report, ...(args.action === "validate" ? { ok: issues.length === 0, issues } : {}) }
    }
    if (args.action === "propose") {
      if (!args.text) throw new Error("text is required")
      const proposed = input.propose({ ...(scopeOf(args.scope) === "session" ? { scope: "session" as const, ...(session ? { sessionId: session } : {}) } : { scope: scopeOf(args.scope) }), directory, text: args.text, category: args.category ?? args.categoryIDs?.[0] ?? "", ...(origin ? { origin } : {}) })
      if (proposed.memoryId) {
        store.memories.update(proposed.memoryId as MemoryId, { details: { ...details(args), ...origin } })
        input.changed(proposed.memoryId as MemoryId, "updated")
      }
      return proposed
    }
    if (args.action === "add" || args.action === "upsert_fact" && (!args.id || !store.memories.get(args.id))) {
      const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()
      const scope = scopeOf(args.scope)
      const same = visible.filter((entry) => entry.status === "saved" && normalize(entry.text) === normalize(redactSecrets(args.text ?? "").text))
      // A chat needs no copy of what it already sees from its project or from every project.
      const existing = same.find((entry) => entry.scope === scope) ?? (scope === "session" ? same[0] : undefined)
      if (existing) return { memory: existing, written: false }
      // Kept for the chat until now, and the user just said it lasts: the same memory moves instead of being there twice.
      const promoted = same.find((entry) => entry.scope === "session")
      if (promoted) {
        const place = placeOf(directory, scope, session)
        if (promoted.pinned && store.memories.pinnedIn(place, promoted.memoryId) >= 20) throw new Error("The destination already has 20 pinned memories")
        store.memories.move(promoted.memoryId, place)
        input.changed(promoted.memoryId, "updated")
        return { memory: store.memories.get(promoted.memoryId), written: true, change: "updated" }
      }
      // Said again in other words: the one already there stays the only one.
      const near = args.text ? findNearDuplicate(visible.filter((entry) => entry.status === "saved"), args.text, scope) : undefined
      if (near) return { memory: near, written: false, note: "Almost the same is already saved. If this one says something new, update that id instead of adding another." }
      return { memory: add(directory, args, false, undefined, origin), written: true, change: "added" }
    }
    if (args.action === "update" || args.action === "upsert_fact") {
      const current = target(directory, args.id, session)
      if (args.text === current.text && (args.category === undefined || args.category === current.category) && (args.scope === undefined || scopeOf(args.scope) === current.scope) && JSON.stringify(details(args, current.details)) === JSON.stringify(current.details)) return { memory: current, written: false }
      if (args.action === "upsert_fact" && !args.text) throw new Error("text is required")
      if (args.action === "upsert_fact" && args.scope) {
        const place = placeOf(directory, scopeOf(args.scope), session)
        if (current.pinned && store.memories.pinnedIn(place, current.memoryId) >= 20) throw new Error("The destination already has 20 pinned memories")
        store.memories.move(current.memoryId, place)
      }
      store.memories.update(current.memoryId, { ...(args.text ? { text: redactSecrets(args.text).text } : {}), ...(args.category !== undefined || args.categoryIDs !== undefined ? { category: args.category ?? args.categoryIDs?.[0] ?? "" } : {}), details: details(args, current.details) })
      input.changed(current.memoryId, "updated")
      return { memory: store.memories.get(current.memoryId), written: true, change: "updated" }
    }
    if (args.action === "delete") {
      const current = target(directory, args.id, session)
      store.memories.delete(current.memoryId)
      input.changed(current.memoryId, "deleted", current)
      return { deleted: current.memoryId, memory: current, change: "deleted" }
    }
    if (args.action === "link") {
      const from = target(directory, args.from)
      const to = target(directory, args.to)
      if (from.status !== "saved" || to.status !== "saved") throw new Error("Both memories must be saved")
      const link = store.memories.link({ from: from.memoryId, to: to.memoryId, kind: args.kind ?? "related" })
      if (!link) throw new Error("Link refused: different saved memories with fewer than 16 links required")
      input.changed(from.memoryId, "linked")
      return { link }
    }
    throw new Error("Unknown memory action")
  }
  function draft(directory: string, value: MemoryAssistantAction): MemoryId | undefined {
    const action = MemoryAssistantAction.parse(JSON.parse(redactSecrets(JSON.stringify(value)).text))
    if (action.kind === "explain-state") return undefined
    if (action.kind === "create-category") throw new Error(FIXED_CATEGORIES)
    if (action.targetID) target(directory, action.targetID)
    if (action.kind === "graph-link") {
      target(directory, action.fromFactID)
      target(directory, action.toFactID)
    }
    return add(directory, { action: "add", text: action.text, ...(action.scope ? { scope: action.scope } : {}), ...(action.categoryIDs ? { categoryIDs: action.categoryIDs } : {}) }, true, action).memoryId
  }
  /** Applies an approved policy/category/Dream draft. Everything is checked before anything changes; a draft that cannot be applied stays pending with the reason. */
  function control(directory: string, action: MemoryAssistantAction): Record<string, unknown> {
    const owner = input.control
    if (!owner) throw new Error("Control draft: apply this change in Policies, Extraction or Dream")
    const category = (id: string | undefined) => {
      const key = (id ?? "").trim().toLowerCase().replace(/^(?:project|user)\./, "")
      const found = MEMORY_CATEGORY_IDS.find((known) => known === key)
      if (!found) throw new Error(`Unknown category "${redactSecrets(id ?? "").text.slice(0, 40)}"; use one of ${MEMORY_CATEGORY_IDS.join(", ")}`)
      return found
    }
    if (action.kind === "create-category") throw new Error(FIXED_CATEGORIES)
    if (action.kind === "edit-category") {
      if (!action.policy) throw new Error("edit-category needs a policy (auto, review or never); category labels are fixed")
      const id = category(action.categoryID ?? action.categoryIDs?.[0])
      owner.categoryPolicy(id, action.policy)
      return { category: id, policy: action.policy }
    }
    if (action.kind === "delete-category") {
      const id = category(action.categoryID ?? action.categoryIDs?.[0])
      owner.categoryPolicy(id, undefined)
      return { category: id, policy: "default" }
    }
    if (action.kind === "propose-policy") {
      const settings = action.settings && Object.keys(action.settings).length ? action.settings : undefined
      if (!settings && !(action.categoryID && action.policy)) throw new Error("propose-policy needs categoryID with policy, or settings; edit the draft or reject it")
      const id = action.categoryID && action.policy ? category(action.categoryID) : undefined
      if (id && action.policy) owner.categoryPolicy(id, action.policy)
      if (settings) owner.settings(settings)
      return { ...(id ? { category: id, policy: action.policy } : {}), ...(settings ? { settings: Object.keys(settings) } : {}) }
    }
    if (action.kind === "dream-dry-run") {
      if (!directory) throw new Error("dream-dry-run needs a project")
      const started = owner.dryRun(directory)
      if ("error" in started) throw new Error(started.error.replace(/^\[DAEMON\]: /, ""))
      return { runId: started.runId, dryRun: true }
    }
    const at = action.dreamAt ?? firstClockTime(action.text)
    if (!at) throw new Error("dream-service-start needs dreamAt as HH:MM; edit the draft or reject it")
    owner.dreamAt(at)
    return { dreamAt: at }
  }
  function resolve(memory: MemoryEntry, accept: boolean) {
    const action = memory.details?.action
    if (!action || memory.status !== "pending") return undefined
    const directory = memory.details?.originDirectory ?? memory.directory ?? ""
    if (!accept) {
      store.memories.delete(memory.memoryId)
      input.changed(memory.memoryId, "deleted", memory)
      return { action: "rejected" }
    }
    const scope = scopeOf(action.scope)
    if (CONTROL_KINDS.has(action.kind)) {
      const effect = control(directory, action)
      store.memories.delete(memory.memoryId)
      input.changed(memory.memoryId, "deleted")
      return { action: "applied", ...effect }
    }
    const args = { text: action.text, scope, ...(action.categoryIDs ? { categoryIDs: action.categoryIDs } : {}), ...(action.targetID ? { id: action.targetID } : {}) }
    if (action.kind === "graph-link") request(directory, { action: "link", from: action.fromFactID, to: action.toFactID, kind: action.linkKind ?? "related" })
    else if (action.kind === "delete-memory") request(directory, { action: "delete", id: action.targetID })
    else if (action.kind === "move-memory") {
      const current = target(directory, action.targetID)
      const place = { scope: scopeOf(action.targetScope ?? action.scope), ...(scopeOf(action.targetScope ?? action.scope) === "user" ? { profile: memory.profile ?? input.profile(directory) } : { directory }) }
      if (current.pinned && store.memories.pinnedIn(place, current.memoryId) >= 20) throw new Error("The destination already has 20 pinned memories")
      store.memories.move(current.memoryId, place)
      if (action.categoryID) store.memories.update(current.memoryId, { category: action.categoryID })
      input.changed(current.memoryId, "updated")
    } else request(directory, { ...args, action: action.kind === "edit-memory" ? "update" : action.kind === "graph-upsert" ? "upsert_fact" : "add" })
    store.memories.delete(memory.memoryId)
    input.changed(memory.memoryId, "deleted")
    return { action: "applied" }
  }
  return { request, draft, resolve }
}
