import type { MemoryEntry, MemoryId } from "@mendcode/protocol"
import { memoryStems } from "./memory-duplicates"

/** Links a memory gets on its own; the agent, Dream and the user may add more. */
const CLOSEST = 2
/** How alike two memories must be (0 to 1). Two of one project already share their subject; any others share ordinary words more easily. */
const CLOSE_ENOUGH = { sameProject: 0.11, otherwise: 0.18 }

/**
 * The links that tie memories without any to the ones about the same topic, with no model call: topic words in common, where a word
 * few memories use counts more than one they all use. A memory close to none stays alone, since a made-up link would mislead recall.
 * `linked` are the memories that already have a link; `only` looks at one memory (the one just saved).
 */
export function closestLinks(entries: readonly MemoryEntry[], linked: ReadonlySet<string>, only?: MemoryId): Array<{ from: MemoryId; to: MemoryId }> {
  const saved = entries.filter((entry) => entry.status === "saved" && entry.scope !== "session" && !entry.details?.action)
  const lonely = saved.filter((entry) => !linked.has(entry.memoryId) && (!only || entry.memoryId === only))
  if (!lonely.length || saved.length < 2) return []
  const stems = new Map(saved.map((entry) => [entry.memoryId, memoryStems(entry.text)]))
  const uses = new Map<string, number>()
  for (const words of stems.values()) for (const word of words) uses.set(word, (uses.get(word) ?? 0) + 1)
  const weight = (word: string) => Math.log(1 + saved.length / uses.get(word)!)
  const size = new Map([...stems].map(([id, words]) => [id, Math.sqrt([...words].reduce((total, word) => total + weight(word) ** 2, 0))]))
  const out = new Map<string, { from: MemoryId; to: MemoryId }>()
  for (const entry of lonely) {
    const words = stems.get(entry.memoryId)!
    const near: Array<{ id: MemoryId; score: number }> = []
    for (const other of saved) {
      // Two projects never see each other's memories, so a link between them would show nowhere.
      if (other === entry || entry.directory && other.directory && entry.directory !== other.directory) continue
      const theirs = stems.get(other.memoryId)!
      let common = 0, shared = 0
      for (const word of words) if (theirs.has(word)) { common++; shared += weight(word) ** 2 }
      if (common < 2) continue
      const score = shared / (size.get(entry.memoryId)! * size.get(other.memoryId)!)
      if (score >= (entry.directory && entry.directory === other.directory ? CLOSE_ENOUGH.sameProject : CLOSE_ENOUGH.otherwise)) near.push({ id: other.memoryId, score })
    }
    near.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    for (const { id } of near.slice(0, CLOSEST)) out.set([entry.memoryId, id].sort().join(" "), { from: entry.memoryId, to: id })
  }
  return [...out.values()]
}
