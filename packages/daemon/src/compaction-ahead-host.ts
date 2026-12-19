import { aheadPolicy, type AheadDiscardReason } from "@mendcode/protocol/wire"
import type { GlobalEvent, SessionEvent, SessionId, Settings } from "@mendcode/protocol"

/**
 * The daemon's side of compaction ahead (docs/compaction.md, "Compaction ahead"): it tells the local terminals whether a session's
 * summary is being written or is ready (`compaction.ahead`, wire only), and installs a ready one as soon as the session is idle
 * (`compaction.ahead_idle`, on by default) through the same compaction turn a compaction while idle uses. Loaded when the engine
 * first reports a summary ahead.
 */
export type AheadHostPorts = {
  now(): number
  settings(): Pick<Settings, "compaction">
  /** No running turn, nothing queued, no pending request or background work (the idle compaction's own test). */
  idle(sessionId: SessionId): boolean
  /** Starts the compaction turn when the session is still free; false when something got there first. */
  compact(sessionId: SessionId): Promise<boolean>
  announce(event: GlobalEvent): void
}

const TURN_ENDS = new Set(["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"])
/** Sessions whose state is kept for a terminal that connects later; the oldest go first. */
const MAX_STATES = 256

export function createAheadHost(ports: AheadHostPorts) {
  const states = new Map<SessionId, "writing" | "ready">()
  /** Ready summaries waiting for their session to be idle. */
  const waiting = new Set<SessionId>()
  const event = (sessionId: SessionId, state: "writing" | "ready" | "none", reason?: AheadDiscardReason): GlobalEvent => ({ type: "compaction.ahead", gseq: 0, at: ports.now(), sessionId, state, ...(reason ? { reason } : {}) })

  function apply(sessionId: SessionId) {
    if (!waiting.has(sessionId)) return
    const config = ports.settings().compaction
    // The mode may have changed while the summary was written: with `off` or `classic` there is nothing to install.
    if (config?.ahead_idle === false || !aheadPolicy(config, 100) || !ports.idle(sessionId)) return
    waiting.delete(sessionId)
    void ports.compact(sessionId).then((started) => { if (!started && states.get(sessionId) === "ready") waiting.add(sessionId) }, () => {})
  }

  return {
    changed(sessionId: SessionId, state: "writing" | "ready" | "none", reason?: AheadDiscardReason) {
      states.delete(sessionId)
      waiting.delete(sessionId)
      if (state !== "none") {
        states.set(sessionId, state)
        if (states.size > MAX_STATES) states.delete(states.keys().next().value!)
      }
      ports.announce(event(sessionId, state, reason))
      if (state !== "ready") return
      waiting.add(sessionId)
      queueMicrotask(() => apply(sessionId))
    },
    /** A turn that ends leaves the session idle a moment later: a ready summary is installed then. */
    observe(session: SessionEvent) {
      if (TURN_ENDS.has(session.type) && waiting.has(session.sessionId)) queueMicrotask(() => apply(session.sessionId))
    },
    /** What a terminal that connects now should know. */
    snapshot: (): GlobalEvent[] => [...states].map(([sessionId, state]) => event(sessionId, state)),
  }
}
export type AheadHost = ReturnType<typeof createAheadHost>
