import type { EngineEvent } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import { AHEAD_STARTS_PER_GENERATION, type AheadDiscardReason } from "@mendcode/protocol/wire"
import type { ModelMessage } from "./provider"
import { historyFingerprint } from "./slices"

/**
 * Compaction ahead (docs/compaction.md, "Compaction ahead"). Loaded the first time a session's context passes the start point
 * (`aheadPolicy`), never at start-up. It keeps, per session, the one summary being written in the background or ready, and drops it
 * when it can no longer be used. Nothing here writes the history: the engine's compaction installs a summary, after checking that the
 * history still starts with the messages it covers. Memory only: after a daemon restart nothing is ahead and the next compaction
 * writes its own summary, as in `classic`.
 */

/** A summary written over the first `length` messages of a session's history (the snapshot). */
export type AheadSummary = {
  summary: string
  length: number
  /** `prefixFingerprint` of those messages: the history must still start with them when it is installed. */
  fingerprint: string
  /** Where the verbatim tail starts in the snapshot (`splitCompaction`): from there on everything stays as it is, newer messages too. */
  boundary: number
  generation: number
  /** The card's item meta. */
  meta: Record<string, string | number | boolean>
}
/** The engine's summary call over a snapshot; a reason when it gives up. `record` keeps the call's usage events for later. */
export type AheadWrite = (signal: AbortSignal, record: (event: EngineEvent) => void) => Promise<AheadSummary | AheadDiscardReason>
/** What `take` checks before it hands a summary over: what the session uses now. */
export type AheadKey = { generation: number; model: string; prompt: string }
export type AheadState = { state: "writing" | "ready"; startedAt: number; readyAt?: number; turns: number }

type Entry = AheadKey & { state: "writing" | "ready"; abort: AbortController; done: Promise<AheadSummary | AheadDiscardReason>; result?: AheadSummary; turns: number; startedAt: number; readyAt?: number }

export type AheadPorts = {
  now(): number
  /** Told when a session's summary starts, is ready, or is gone (`compaction.ahead`). */
  changed?(sessionId: SessionId, state: "writing" | "ready" | "none", reason?: AheadDiscardReason): void
}

/**
 * The digest the prefix check compares: the messages' JSON with each assistant message's `reasoning` left out, since a new turn
 * drops the earlier turns' reasoning from the stored history (`appendUser`) without changing what was said.
 */
export function prefixFingerprint(messages: readonly ModelMessage[], pause?: () => Promise<void>): Promise<string> {
  return historyFingerprint(messages.map((message) => {
    if (message.role !== "assistant" || message.reasoning === undefined) return message
    const { reasoning: _reasoning, ...rest } = message
    return rest
  }), pause)
}

export function createAheadCompactions(ports: AheadPorts) {
  const entries = new Map<SessionId, Entry>()
  /** Summaries started per compaction generation: one dropped may be written again, a bounded number of times. */
  const starts = new Map<SessionId, { generation: number; count: number }>()
  /** Usage of background calls not reported yet: a call outside any turn is reported with the session's next turn or compaction. */
  const pending = new Map<SessionId, EngineEvent[]>()

  function drop(sessionId: SessionId, entry: Entry, reason: AheadDiscardReason) {
    if (entries.get(sessionId) !== entry) return
    entries.delete(sessionId)
    entry.abort.abort()
    ports.changed?.(sessionId, "none", reason)
  }

  return {
    has: (sessionId: SessionId) => entries.has(sessionId),
    ready: (sessionId: SessionId) => entries.get(sessionId)?.state === "ready",
    state(sessionId: SessionId): AheadState | undefined {
      const entry = entries.get(sessionId)
      return entry ? { state: entry.state, startedAt: entry.startedAt, turns: entry.turns, ...(entry.readyAt !== undefined ? { readyAt: entry.readyAt } : {}) } : undefined
    },
    /** Starts a background summary; false when one is already there or this generation started its share of them. */
    start(sessionId: SessionId, key: AheadKey, write: AheadWrite): boolean {
      if (entries.has(sessionId)) return false
      const started = starts.get(sessionId)
      const count = started?.generation === key.generation ? started.count : 0
      if (count >= AHEAD_STARTS_PER_GENERATION) return false
      starts.set(sessionId, { generation: key.generation, count: count + 1 })
      const entry = { ...key, state: "writing", abort: new AbortController(), turns: 0, startedAt: ports.now() } as Entry
      entries.set(sessionId, entry)
      const record = (event: EngineEvent) => {
        const list = pending.get(sessionId) ?? []
        list.push(event)
        pending.set(sessionId, list.slice(-8))
      }
      entry.done = Promise.resolve().then(() => write(entry.abort.signal, record)).catch((): AheadDiscardReason => "failed").then((result) => {
        if (entries.get(sessionId) !== entry) return result
        if (typeof result === "string") drop(sessionId, entry, result)
        else {
          entry.result = result
          entry.state = "ready"
          entry.readyAt = ports.now()
          ports.changed?.(sessionId, "ready")
        }
        return result
      })
      ports.changed?.(sessionId, "writing")
      return true
    },
    /** A turn of the session ended: a summary older than `maxTurns` turns is dropped. */
    turnEnded(sessionId: SessionId, maxTurns: number) {
      const entry = entries.get(sessionId)
      if (entry && ++entry.turns > maxTurns) drop(sessionId, entry, "too_many_turns")
    },
    /**
     * The summary for a compaction that starts now: the ready one, or the one being written once it is. Undefined when there is none,
     * or when `signal` ends the wait first (the summary goes on being written). A reason when it was dropped.
     */
    async take(sessionId: SessionId, key: AheadKey, signal: AbortSignal): Promise<AheadSummary | AheadDiscardReason | undefined> {
      const entry = entries.get(sessionId)
      if (!entry) return undefined
      const stale: AheadDiscardReason | undefined = entry.generation !== key.generation ? "compacted" : entry.model !== key.model ? "model_changed" : entry.prompt !== key.prompt ? "prompt_changed" : undefined
      if (stale) {
        drop(sessionId, entry, stale)
        return stale
      }
      if (signal.aborted) return undefined
      let stop: (() => void) | undefined
      const stopped = new Promise<undefined>((resolve) => { stop = () => resolve(undefined); signal.addEventListener("abort", stop, { once: true }) })
      try {
        const result = entry.result ?? await Promise.race([entry.done, stopped])
        if (result === undefined || signal.aborted) return undefined
        if (typeof result === "string") return result
        return entries.get(sessionId) === entry ? result : "compacted"
      } finally {
        signal.removeEventListener("abort", stop!)
      }
    },
    /** The summary was installed: the next generation may write its own. */
    used(sessionId: SessionId) {
      if (!entries.delete(sessionId)) return
      ports.changed?.(sessionId, "none")
    },
    discard(sessionId: SessionId, reason: AheadDiscardReason) {
      const entry = entries.get(sessionId)
      if (entry) drop(sessionId, entry, reason)
    },
    /** The usage events of background calls not reported yet, once. */
    takeUsage(sessionId: SessionId): EngineEvent[] {
      const list = pending.get(sessionId) ?? []
      pending.delete(sessionId)
      return list
    },
    forget(sessionId: SessionId) {
      const entry = entries.get(sessionId)
      if (entry) drop(sessionId, entry, "forgotten")
      starts.delete(sessionId)
      pending.delete(sessionId)
    },
    /** Writes in progress, for tests. */
    writing: () => [...entries.values()].filter((entry) => entry.state === "writing").length,
  }
}
export type AheadCompactions = ReturnType<typeof createAheadCompactions>
