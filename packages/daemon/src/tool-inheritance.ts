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

  /** A value longer than the meta column's 500 characters goes over several keys. */
  function write(key: string, value: ToolLimits | string[] | undefined) {
    const old = Number(store.meta.get(`${key}#`) ?? 0)
    const text = value === undefined || Array.isArray(value) && !value.length || !Array.isArray(value) && noToolLimits(value) ? "" : JSON.stringify(value)
    const parts = Math.ceil(text.length / MAX_VALUE)
    for (let index = 0; index < parts; index++) store.meta.set(`${key}#${index}`, text.slice(index * MAX_VALUE, (index + 1) * MAX_VALUE))
    for (let index = parts; index < old; index++) store.meta.delete(`${key}#${index}`)
    if (parts || old) store.meta.set(`${key}#`, String(parts))
    if (!parts && old) store.meta.delete(`${key}#`)
  }
  function read<T>(key: string): T | undefined {
    const parts = Number(store.meta.get(`${key}#`) ?? 0)
    if (!parts) return undefined
    let text = ""
    for (let index = 0; index < parts; index++) text += store.meta.get(`${key}#${index}`) ?? ""
    try { return JSON.parse(text) as T } catch { return undefined }
  }

  const turnExcluded = (id: SessionId): string[] => read<string[]>(turnKey(id)) ?? []
  const own = (id: SessionId): ToolLimits | undefined => {
    const limits = runLimits.get(id)
    return limits ? mergeToolLimits({ ...(limits.tools ? { tools: [...limits.tools] } : {}), ...(limits.excludeTools ? { excludeTools: [...limits.excludeTools] } : {}), ...(limits.offline ? { offline: true as const } : {}) }) : undefined
  }
  /** The limits the session's running turn has: its run limits and the exclusions of the prompt that started the turn. */
  const effective = (id: SessionId): ToolLimits | undefined => mergeToolLimits(own(id), { excludeTools: turnExcluded(id) })
  const stamped = (id: SessionId): ToolLimits | undefined => read<ToolLimits>(stampKey(id))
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
    /** Narrows a session that already exists (a workflow's root, a loop's chat) with limits a client's command adds: it never lifts one. */
    restrict(id: SessionId, limits: ToolLimits | undefined) {
      if (!noToolLimits(limits)) write(stampKey(id), mergeToolLimits(stamped(id), limits))
    },
    /** The same for a loop: its sessions made from now on, and its own chat, carry what a peer's command added. */
    restrictLoop(loopId: string, sessionId: SessionId, limits: ToolLimits | undefined) {
      if (noToolLimits(limits)) return
      write(loopKey(loopId), mergeToolLimits(read<ToolLimits>(loopKey(loopId)), limits))
      write(stampKey(sessionId), mergeToolLimits(stamped(sessionId), limits))
    },
    /** A session a loop makes (a run, an audit) gets the limits its loop was created under. */
    stampFromLoop(id: SessionId, loopId: string) {
      const limits = read<ToolLimits>(loopKey(loopId))
      if (limits) write(stampKey(id), limits)
    },
    /** Before each turn of a stamped session: its run limits hold the stamp, which marks them as client-limits for the engine guard. */
    apply(id: SessionId) {
      const limits = stamped(id)
      if (!limits) return
      const current = runLimits.get(id)
      const patch = { ...(limits.tools ? { tools: union(limits.tools) } : {}), excludeTools: union(current?.excludeTools, limits.excludeTools), ...(limits.offline ? { offline: true as const } : {}) }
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
