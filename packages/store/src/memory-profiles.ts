import type { Database } from "bun:sqlite"
import { DEFAULT_AREA, MEMORY_PROFILE_REASON, type MemoryProfile } from "@mendcode/protocol"

const KEY = "memory-profile:user:"
/** A stored profile is at most this long (rules plus their source ids); Dream's own limits keep it well under. */
const MAX_CHARS = 12_000

/** A stored memory profile, or undefined when the row is not one (it is then ignored, never thrown). */
function parse(raw: string): MemoryProfile | undefined {
  try {
    const value = JSON.parse(raw) as { rules?: unknown; at?: unknown }
    if (!Array.isArray(value.rules) || typeof value.at !== "number") return undefined
    const rules = value.rules.flatMap((rule: { text?: unknown; sources?: unknown }) =>
      typeof rule?.text === "string" && Array.isArray(rule.sources) ? [{ text: rule.text, sources: rule.sources.filter((id): id is string => typeof id === "string") }] : [])
    return { rules, at: value.at }
  } catch {
    return undefined
  }
}

/**
 * The consolidated user profile of each area (Dream writes it, the memory block carries it first): one `meta` row per area,
 * key `memory-profile:user:<area>`, no table of its own. A rule stands for the memories it folds only while they are what it was
 * written from: when the user deletes, moves, edits or archives one, the rule goes and the others it had folded away are saved again.
 */
export function createMemoryProfiles(db: Database, now: () => number) {
  const put = (key: string, profile: MemoryProfile) => {
    if (!profile.rules.length) return void db.query("DELETE FROM meta WHERE key = ?").run(key)
    const value = JSON.stringify({ rules: profile.rules.map((rule) => ({ text: rule.text, sources: rule.sources })), at: profile.at })
    if (value.length > MAX_CHARS) throw new RangeError(`[STORE]: a memory profile holds at most ${MAX_CHARS} characters`)
    db.query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value)
  }
  const stored = () => db.query<{ key: string; value: string }, [string, string]>("SELECT key, value FROM meta WHERE key >= ? AND key < ?").all(KEY, `${KEY}\u{10ffff}`)
    .flatMap(({ key, value }) => { const profile = parse(value); return profile ? [{ key, profile }] : [] })
  /** The memories only these rules stood for come back as saved ones. */
  const release = (dropped: MemoryProfile["rules"], kept: MemoryProfile["rules"]) => {
    const covered = new Set(kept.flatMap((rule) => rule.sources))
    const back = db.query("UPDATE memories SET status = 'saved', updated_at = ? WHERE id = ? AND status = 'archived' AND reason = ?")
    for (const id of new Set(dropped.flatMap((rule) => rule.sources))) if (!covered.has(id)) back.run(now(), id, MEMORY_PROFILE_REASON)
  }

  return {
    /** Undefined for a missing or malformed row. */
    read(area: string): MemoryProfile | undefined {
      const raw = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(`${KEY}${area}`)?.value
      return raw ? parse(raw) : undefined
    },
    /**
     * Keeps the rules whose memories are still what they were at `profile.at`: the user may have changed one while the profile was being
     * written. An archive that landed meanwhile changes no text, so a memory a stored rule still folds counts too (an edit drops that rule).
     * What the previous profile folded and no kept rule carries is saved again; with no rule left to keep, the previous profile stays.
     */
    write(area: string, profile: MemoryProfile) {
      const standing = db.query<{ id: string }, [string, string, string, number, number]>("SELECT id FROM memories WHERE id = ? AND scope = 'user' AND profile = ? AND (status = 'saved' OR status = 'archived' AND reason = ?) AND (updated_at <= ? OR status = 'archived' AND ?)")
      const owner = area === DEFAULT_AREA ? "" : area
      db.transaction(() => {
        const previous = this.read(area)?.rules ?? []
        const folded = new Set(previous.flatMap((rule) => rule.sources))
        const rules = profile.rules.filter((rule) => rule.sources.every((id) => standing.get(id, owner, MEMORY_PROFILE_REASON, profile.at, folded.has(id) ? 1 : 0)))
        const replaced = rules.length > 0 || !profile.rules.length
        if (replaced) put(`${KEY}${area}`, { ...profile, rules })
        release([...previous, ...profile.rules], replaced ? rules : previous)
      })()
    },
    /** Whether a rule stands for this memory. */
    folds: (memoryId: string) => stored().some(({ profile }) => profile.rules.some((rule) => rule.sources.includes(memoryId))),
    /** The user changed or removed this memory: no rule speaks for it any more. */
    forget(memoryId: string) {
      for (const { key, profile } of stored()) {
        const kept = profile.rules.filter((rule) => !rule.sources.includes(memoryId))
        if (kept.length === profile.rules.length) continue
        put(key, { ...profile, rules: kept })
        release(profile.rules.filter((rule) => !kept.includes(rule)).map((rule) => ({ ...rule, sources: rule.sources.filter((id) => id !== memoryId) })), kept)
      }
    },
  }
}
