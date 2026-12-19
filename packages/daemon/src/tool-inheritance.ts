import type { SessionId } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { configureRunLimits } from "./run-limit-guard"
import type { RunLimitsStore } from "./run-limits"

/** What a turn may not use, and what it may use at most: the three tool limits a session can carry (`RunLimits`). */
export type ToolLimits = { tools?: string[]; excludeTools?: string[]; offline?: true }

const MAX_VALUE = 450
const union = (...lists: ReadonlyArray<readonly string[] | undefined>) => [...new Set(lists.flatMap((list) => list ?? []))]

export const noToolLimits = (limits: ToolLimits | undefined): boolean => !limits || limits.tools === undefined && !limits.excludeTools?.length && !limits.offline

/** Narrowing only: allow-lists intersect, exclusions and `offline` add up. */
export function mergeToolLimits(...all: ReadonlyArray<ToolLimits | undefined>): ToolLimits | undefined {
  let merged: ToolLimits = {}
  for (const limits of all) {
    if (noToolLimits(limits)) continue
    const tools = limits!.tools === undefined ? merged.tools : merged.tools === undefined ? limits!.tools : merged.tools.filter((name) => limits!.tools!.includes(name))
    const excludeTools = union(merged.excludeTools, limits!.excludeTools)
    merged = { ...(tools !== undefined ? { tools } : {}), ...(excludeTools.length ? { excludeTools } : {}), ...(merged.offline || limits!.offline ? { offline: true as const } : {}) }
  }
  return noToolLimits(merged) ? undefined : merged
}

/**
 * Tool limits that follow work from the turn that started it to every session it starts (docs/remote.md, "What a peer's turn starts").
 * A peer's turn carries `excludeTools` for that turn only, and a scripted run's limits live in memory, so what a launcher (a sub-agent,
 * a workflow agent, a loop) starts has to inherit them explicitly and keep them across a retry, a resume and a daemon restart:
 * - a `task` child gets the limits of its parent's current turn each time it starts or resumes (a later turn without limits lifts them,
 *   a later restricted turn applies its own);
 * - a workflow's or loop's sessions are stamped once, when they are made, in the store, and each of their turns applies the stamp.
 */
export function createToolInheritance(input: { store: Pick<Store, "meta">; runLimits: RunLimitsStore }) {
  const { store, runLimits } = input
  /** The exclusions of the turn running now, and those of the last prompt, which a paused turn's automatic continuation restores. */
  const turnKey = (id: SessionId) => `session.turn-excluded:${id}`
  const pausedKey = (id: SessionId) => `session.paused-excluded:${id}`
  const stampKey = (id: SessionId) => `session.inherited-limits:${id}`
  const loopKey = (loopId: string) => `loop.inherited-limits:${loopId}`
  /** Limits a peer's command added to a session that already existed (a retry, a verify): cleared when the machine's own user does the same. */
  const touchKey = (id: SessionId) => `session.touched-limits:${id}`
  /** Who limited a session, for the mark `/workflows` shows. */
  const byKey = (id: SessionId) => `session.limited-by:${id}`
  /** The limits for the next run of a loop only (a peer's fire): `after` is the run count when it was asked, `run` the run it took. */
  const pendingKey = (loopId: string) => `loop.run-limits:${loopId}`

  /**
   * What each key holds, in memory: a turn reads several of these and almost every session has none of them, so a session with no stamp costs no
   * query at all. Only this module writes the keys, so a write updates the entry and nothing else needs to invalidate it. `parts` is how many
   * meta rows the value takes (0: none).
   */
  const cache = new Map<string, { value: unknown; parts: number }>()
  const MAX_CACHED = 4096
  const entry = (key: string): { value: unknown; parts: number } => {
    const known = cache.get(key)
    if (known) return known
    const parts = Number(store.meta.get(`${key}#`) ?? 0)
    let value: unknown
    if (parts) {
      let text = ""
      for (let index = 0; index < parts; index++) text += store.meta.get(`${key}#${index}`) ?? ""
      try { value = JSON.parse(text) } catch { value = undefined }
    }
    if (cache.size >= MAX_CACHED) cache.clear()
    const created = { value, parts }
    cache.set(key, created)
    return created
  }

  /** A value longer than the meta column's 500 characters goes over several keys. */
  function write(key: string, value: ToolLimits | string[] | { limits: ToolLimits; after: number; run?: number } | undefined) {
    const known = entry(key)
    const empty = value === undefined || Array.isArray(value) && !value.length || !Array.isArray(value) && !("limits" in value) && noToolLimits(value)
    // Nothing there and nothing to write: no query.
    if (empty && !known.parts) return
    const old = known.parts
    const text = empty ? "" : JSON.stringify(value)
    const parts = Math.ceil(text.length / MAX_VALUE)
    for (let index = 0; index < parts; index++) store.meta.set(`${key}#${index}`, text.slice(index * MAX_VALUE, (index + 1) * MAX_VALUE))
    for (let index = parts; index < old; index++) store.meta.delete(`${key}#${index}`)
    if (parts || old) store.meta.set(`${key}#`, String(parts))
    if (!parts && old) store.meta.delete(`${key}#`)
    cache.set(key, { value: parts ? JSON.parse(text) : undefined, parts })
  }
  const read = <T>(key: string): T | undefined => entry(key).value as T | undefined

  const turnExcluded = (id: SessionId): string[] => read<string[]>(turnKey(id)) ?? []
  const own = (id: SessionId): ToolLimits | undefined => {
    const limits = runLimits.get(id)
    return limits ? mergeToolLimits({ ...(limits.tools ? { tools: [...limits.tools] } : {}), ...(limits.excludeTools ? { excludeTools: [...limits.excludeTools] } : {}), ...(limits.offline ? { offline: true as const } : {}) }) : undefined
  }
  /** The limits the session's running turn has: its run limits and the exclusions of the prompt that started the turn. */
  const effective = (id: SessionId): ToolLimits | undefined => mergeToolLimits(own(id), { excludeTools: turnExcluded(id) })
  const stamped = (id: SessionId): ToolLimits | undefined => mergeToolLimits(read<ToolLimits>(stampKey(id)), read<ToolLimits>(touchKey(id)))
  /** What a session starts its sessions with: its own limits and the ones it was stamped with. */
  const carried = (id: SessionId): ToolLimits | undefined => mergeToolLimits(stamped(id), effective(id))

  return {
    /** The exclusions of the prompt that starts a turn of this session (none clears them): read by the sub-agents the turn launches. */
    recordTurn(id: SessionId, excluded: readonly string[]) {
      write(turnKey(id), [...excluded])
      write(pausedKey(id), [...excluded])
    },
    /** The turn ended: what a sub-agent started outside a turn (a slash command, a client's `task.run`) is given no longer includes its limits. */
    endTurn: (id: SessionId) => write(turnKey(id), undefined),
    /** The exclusions of the session's last prompt: an automatic continuation of that turn (after a pause or a restart) has them again. */
    pausedExcluded: (id: SessionId): string[] => read<string[]>(pausedKey(id)) ?? [],
    turnExcluded,
    effective,
    carried,
    stamped,
    /** Fixes the limits of a session a launcher made, until it is deleted. Undefined removes an old stamp. */
    stamp: (id: SessionId, limits: ToolLimits | undefined) => write(stampKey(id), noToolLimits(limits) ? undefined : limits),
    stampLoop: (loopId: string, limits: ToolLimits | undefined) => write(loopKey(loopId), noToolLimits(limits) ? undefined : limits),
    /** Narrows a session that already exists (a workflow's root, a chat a session's shell made) for good: it never lifts a limit. `by` names who. */
    restrict(id: SessionId, limits: ToolLimits | undefined, by?: string) {
      if (noToolLimits(limits)) return
      write(stampKey(id), mergeToolLimits(read<ToolLimits>(stampKey(id)), limits))
      if (by) store.meta.set(byKey(id), by.slice(0, 120))
    },
    /** What a peer's retry or verify adds to a run's sessions: those sessions only, and the machine's own `untouch` takes it away again. */
    touch(id: SessionId, limits: ToolLimits | undefined, by: string) {
      if (noToolLimits(limits)) return
      write(touchKey(id), mergeToolLimits(read<ToolLimits>(touchKey(id)), limits))
      store.meta.set(byKey(id), by.slice(0, 120))
    },
    untouch(id: SessionId) {
      if (!entry(touchKey(id)).parts) return
      write(touchKey(id), undefined)
      const left = stamped(id)
      if (!left) store.meta.delete(byKey(id))
      // The run limits held what the touch added: leave only what is still stamped.
      runLimits.configure(id, { tools: left?.tools ? [...left.tools] : null, excludeTools: left?.excludeTools?.length ? [...left.excludeTools] : null, offline: left?.offline ? true : null, requestedTools: left ? true : null })
    },
    limitedBy: (id: SessionId): string | undefined => store.meta.get(byKey(id)),
    /** A peer's edit of a loop: the loop and its chat hold the limits until the machine's own user edits or confirms it. */
    restrictLoop(loopId: string, sessionId: SessionId, limits: ToolLimits | undefined) {
      if (noToolLimits(limits)) return
      write(loopKey(loopId), mergeToolLimits(read<ToolLimits>(loopKey(loopId)), limits))
      write(stampKey(sessionId), mergeToolLimits(read<ToolLimits>(stampKey(sessionId)), limits))
    },
    /** The machine's own user edited or confirmed the loop: it is theirs again. */
    clearLoop(loopId: string, sessionId: SessionId) {
      write(loopKey(loopId), undefined)
      write(pendingKey(loopId), undefined)
      write(stampKey(sessionId), undefined)
      const left = stamped(sessionId)
      runLimits.configure(sessionId, { tools: left?.tools ? [...left.tools] : null, excludeTools: left?.excludeTools?.length ? [...left.excludeTools] : null, offline: left?.offline ? true : null, requestedTools: left ? true : null })
    },
    /** A peer fired the loop: the next run (all its sessions) holds the limits, the loop itself does not. */
    limitRun(loopId: string, limits: ToolLimits | undefined, runsNow: number) {
      write(pendingKey(loopId), limits && !noToolLimits(limits) ? { limits, after: runsNow } : undefined)
    },
    /** The limits of run number `run` of this loop that a peer's fire asked for (none for any other run). A later run clears them. */
    runLimits(loopId: string, run: number | undefined): ToolLimits | undefined {
      let pending = read<{ limits: ToolLimits; after: number; run?: number }>(pendingKey(loopId))
      if (!pending || run === undefined) return undefined
      if (pending.run === undefined && run > pending.after) { pending = { ...pending, run }; write(pendingKey(loopId), pending) }
      if (pending.run !== undefined && run > pending.run) { write(pendingKey(loopId), undefined); return undefined }
      return pending.run === run ? pending.limits : undefined
    },
    /** A session a loop makes (a run, an audit) gets the limits its loop was created under, and those of the run a peer fired. */
    stampFromLoop(id: SessionId, loopId: string, run?: number) {
      const limits = mergeToolLimits(read<ToolLimits>(loopKey(loopId)), this.runLimits(loopId, run))
      if (limits) write(stampKey(id), limits)
    },
    /** Before each turn of a stamped session: its run limits hold the stamp, which marks them as client-limits for the engine guard. */
    apply(id: SessionId) {
      const limits = stamped(id)
      if (!limits) return
      const current = runLimits.get(id)
      // The stamp only narrows: an allow-list the session was given since (narrower) stays, intersected with the stamp's.
      const tools = limits.tools ? current?.tools ? current.tools.filter((name) => limits.tools!.includes(name)) : union(limits.tools) : undefined
      const patch = { ...(tools ? { tools } : {}), excludeTools: union(current?.excludeTools, limits.excludeTools), ...(limits.offline ? { offline: true as const } : {}) }
      configureRunLimits(runLimits, id, { ...patch, excludeTools: patch.excludeTools.length ? patch.excludeTools : null })
    },
    /**
     * A `task` child's limits for this generation: the ones its parent's turn has (plus the daemon's own, `base`). Replaces what an earlier
     * generation had, so a resumed child never keeps a restriction its new parent turn does not have, nor loses one it does.
     * `extra` is what the command that starts or resumes it carries (a peer's `task.run`): a child is freed only by the machine's own user.
     */
    forChild(child: SessionId, parent: SessionId, base: readonly string[], extra?: ToolLimits): ToolLimits | undefined {
      const limits = mergeToolLimits(carried(parent), extra)
      // Stamped too, so a client clearing the child's run limits (`session.run.configure`) never frees it: every turn applies the stamp.
      write(stampKey(child), noToolLimits(limits) ? undefined : limits)
      const excluded = union(base, limits?.excludeTools)
      runLimits.configure(child, {
        tools: limits?.tools ? [...limits.tools] : null,
        excludeTools: excluded.length ? excluded : null,
        offline: limits?.offline ? true : null,
        // A limit that came from the parent, not the daemon's own (`base`), is a limit a client asked for: an engine that cannot hold it refuses.
        requestedTools: limits ? true : null,
      })
      return limits
    },
  }
}

export type ToolInheritance = ReturnType<typeof createToolInheritance>
