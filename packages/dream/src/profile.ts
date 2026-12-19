import { MEMORY_PROFILE_REASON, type MemoryEntry, type MemoryProfile } from "@mendcode/protocol"

/**
 * The user profile Dream keeps: at most `rules` standing rules of `ruleChars` each and `chars` in all (about 400 tokens in the block),
 * built from at most `inputChars` of user memories. Below `minMemories` saved user memories there is nothing to fold.
 */
export const PROFILE_LIMITS = { rules: 16, ruleChars: 240, chars: 1_300, inputChars: 16_000, sources: 150, minMemories: 6 } as const
/** Why a memory folded into the profile is archived (its archive waits for review like any Dream revision). */
export const PROFILE_REASON = MEMORY_PROFILE_REASON

/** What one Dream run gives the model to (re)write the profile: the current profile, if any, and the user memories it is built from. */
export type ProfileTask = { current?: MemoryProfile; memories: MemoryEntry[] }

/** Saved user memories a profile may fold: pinned ones are always in the prompt on their own, so they stay out. Newest first, within `inputChars`. */
export function profileMemories(memories: MemoryEntry[]): MemoryEntry[] {
  const out: MemoryEntry[] = []
  let used = 0
  for (const memory of memories) {
    if (memory.scope !== "user" || memory.status !== "saved" || memory.pinned || (memory.kind && memory.kind !== "new")) continue
    used += memory.text.length
    if (used > PROFILE_LIMITS.inputChars) break
    out.push(memory)
  }
  return out
}

/** Every memory id the profile folds, once. */
export function profileSources(profile: MemoryProfile | undefined): string[] {
  return [...new Set(profile?.rules.flatMap((rule) => rule.sources) ?? [])]
}

/**
 * Whether this run should rewrite the profile: there is none yet and enough user memories to fold, or a saved user memory
 * was added or changed after it was written. Sources archived since (the profile's own archives) do not count as a change.
 */
export function profileDue(profile: MemoryProfile | undefined, memories: MemoryEntry[]): boolean {
  const candidates = profileMemories(memories)
  if (!profile) return candidates.length >= PROFILE_LIMITS.minMemories
  return candidates.some((memory) => memory.updatedAt > profile.at)
}

/** The prompt section that asks for the profile, and the JSON field it is answered in. */
export function profileSection(task: ProfileTask): string[] {
  const line = (m: MemoryEntry) => `- ${m.memoryId} [user${m.category ? `/${m.category}` : ""}] ${m.text.replace(/\s+/g, " ")}`
  return [
    "## User profile (rewrite it)",
    `Also write the user's profile: at most ${PROFILE_LIMITS.rules} standing rules that hold in every project, built from the current profile and the user memories below. One rule per topic; merge memories that say the same thing into one rule; keep exact values, names and commands; write in the language the memories use; each rule one short sentence of about 80 characters (never over ${PROFILE_LIMITS.ruleChars}) and the whole profile under ${PROFILE_LIMITS.chars} characters, the most important rules first. Keep the current rules unless a memory below changes them. Leave out facts about one project, one-off details and anything that is not a rule for how to work. Each rule lists in "sources" EVERY id it covers: all the memories that say the same thing or a narrower case of it (often many), plus the ids of a current rule it keeps. A listed memory is archived and no longer shown, so list an id only when the rule's own words still carry each instruction of that memory, exact formats, file names and required lines included; a memory with an instruction the rule leaves out is NOT listed and stays in the prompt on its own, which is fine. Fold the many repeats; leave the detailed ones.`,
    "Answer it in the same JSON as `\"profile\":[{\"text\":\"…\",\"sources\":[\"memory id\"]}]`.",
    "Current profile:",
    ...(task.current?.rules.length ? task.current.rules.map((rule) => `- ${rule.text.replace(/\s+/g, " ")} (ids: ${rule.sources.join(", ")})`) : ["(none yet)"]),
    "User memories:",
    ...(task.memories.length ? task.memories.map(line) : ["(none)"]),
  ]
}

/** `rules` in order, as many as the limits hold; a repeated rule is dropped. */
function fit(rules: MemoryProfile["rules"]): MemoryProfile["rules"] {
  const out: MemoryProfile["rules"] = []
  const seen = new Set<string>()
  let used = 0
  let sourceCount = 0
  for (const rule of rules) {
    if (out.length >= PROFILE_LIMITS.rules) break
    const name = rule.text.toLowerCase()
    if (seen.has(name) || used + rule.text.length + 1 > PROFILE_LIMITS.chars || sourceCount + rule.sources.length > PROFILE_LIMITS.sources) continue
    seen.add(name)
    used += rule.text.length + 1
    sourceCount += rule.sources.length
    out.push(rule)
  }
  return out
}

/**
 * The model's profile, bounded: only rules with a source that was shown (a listed memory or a current rule's source) and at most
 * `ruleChars` long, at most `rules` of them, until `chars` in all. A current rule with a source that no new rule covers stays, first:
 * its memories are archived, so it is all that is left of them. Undefined when the answer holds no usable rule.
 */
export function parseProfile(raw: unknown, task: ProfileTask, at: number): MemoryProfile | undefined {
  if (!Array.isArray(raw)) return undefined
  const known = new Set([...task.memories.map((memory) => memory.memoryId as string), ...profileSources(task.current)])
  const written = raw.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const { text, sources } = item as { text?: unknown; sources?: unknown }
    if (typeof text !== "string" || !Array.isArray(sources)) return []
    // A rule over the limit is left out whole, never cut: a cut rule would drop instructions of the memories it folds.
    const rule = text.replace(/\s+/g, " ").trim()
    const ids = [...new Set(sources.filter((id): id is string => typeof id === "string" && known.has(id)))]
    return rule.length < 8 || rule.length > PROFILE_LIMITS.ruleChars || !ids.length ? [] : [{ text: rule, sources: ids }]
  })
  if (!written.length) return undefined
  const staying = new Set<MemoryProfile["rules"][number]>()
  for (;;) {
    const rules = fit([...staying, ...written])
    const covered = new Set(rules.flatMap((rule) => rule.sources))
    const lost = (task.current?.rules ?? []).filter((rule) => !staying.has(rule) && rule.sources.some((id) => !covered.has(id)))
    if (!lost.length) return { rules, at }
    for (const rule of lost) staying.add(rule)
  }
}
