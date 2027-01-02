import { redactSecrets, type SessionId, type SessionPlaceItem, type SessionPlaceResult } from "@mendcode/protocol"
import type { Clock, TimerHandle } from "@mendcode/kernel"
import type { Store } from "@mendcode/store"

/** One key of the store's `meta` per chat that waits in Later, went away with another chat, or came back by itself. Most chats have none. */
export const PLACE_KEY = "session.later:"
const DAY = 86_400_000
/** How long a chat that came back by itself keeps the hour of it. */
const BACK_KEPT_MS = 7 * DAY
/** The longest delay a timer takes; a later hour is reached in more than one. */
const MAX_TIMER_MS = 2 ** 31 - 1
/** Most sessions one command moves: the undo of it goes back in one command. */
const MAX_MOVED = 2_000
const MAX_DEPTH = 32
/** The kept places are read this many at a time. */
const PAGE = 5_000

type Entry = {
  /** Present while it waits in Later: when it comes back, null for no hour. */
  until?: number | null
  /** The chat it went away with: they come back together. */
  by?: SessionId
  /** When it last came back. */
  back?: number
}

const parse = (value: string): Entry => {
  try {
    const raw = JSON.parse(value) as Record<string, unknown>
    return {
      ...(raw.until === null || typeof raw.until === "number" ? { until: raw.until } : {}),
      ...(typeof raw.by === "string" ? { by: raw.by as SessionId } : {}),
      ...(typeof raw.back === "number" ? { back: raw.back } : {}),
    }
  } catch { return {} }
}

/**
 * Where each chat stands: in the list, waiting in Later, or tucked away (archived). Loaded by the first command that moves a chat,
 * or at start when one was left away. Nothing here stops work, deletes anything or touches a chat's automatic rules.
 */
export function createSessionPlaces(input: {
  store: Store
  clock: Clock
  /** Its turn runs now: it goes on while the chat is away. */
  working(id: SessionId): boolean
  /** It waits for an answer from the person now. */
  asking(id: SessionId): boolean
  /** The chat has automatic settle rules: they must hear that it came back. */
  ruled(id: SessionId): boolean
  /** Keeps (or, with undefined, forgets) why the chat was tucked away. */
  reason(id: SessionId, text: string | undefined): void
  changed(id: SessionId): void
  /** A chat with no turn open was tucked away. */
  ended(id: SessionId): void
}) {
  const { store, clock } = input
  const entries = new Map<SessionId, Entry>()
  let timer: TimerHandle | undefined
  let next = Infinity

  const write = (id: SessionId, entry: Entry | undefined) => {
    if (entry && Object.keys(entry).length) {
      entries.set(id, entry)
      store.meta.set(`${PLACE_KEY}${id}`, JSON.stringify(entry))
    } else if (entries.delete(id)) store.meta.delete(`${PLACE_KEY}${id}`)
  }
  const archived = (id: SessionId) => (store.sessionInfo(id)?.archivedAt ?? null) !== null
  const waiting = (id: SessionId) => entries.get(id)?.until !== undefined && !archived(id)
  const placeOf = (id: SessionId): SessionPlaceItem["place"] => archived(id) ? "tucked" : entries.get(id)?.until !== undefined ? "later" : "list"
  const was = (id: SessionId): SessionPlaceItem => {
    const place = placeOf(id)
    return { sessionId: id, place, ...(place === "later" ? { until: entries.get(id)!.until ?? null } : {}), ...(place !== "list" && entries.get(id)?.by ? { by: entries.get(id)!.by! } : {}) }
  }

  /** One timer, for the chat due first; none while no chat has an hour. */
  function arm() {
    const due = Math.min(Infinity, ...[...entries.values()].map((entry) => entry.until ?? Infinity))
    if (due === next && timer) return
    timer?.cancel()
    timer = undefined
    next = due
    if (due === Infinity) return
    timer = clock.setTimer(Math.min(MAX_TIMER_MS, Math.max(0, due - clock.now())), () => { timer = undefined; next = Infinity; sweep(); arm() })
    timer.unref?.()
  }

  /** `alone`: it came back by itself, so the lists put it where it is seen. */
  function bring(id: SessionId, alone: boolean) {
    if (placeOf(id) === "list") return false
    if (archived(id)) {
      store.setSessionArchived(id, false)
      input.reason(id, undefined)
      if (store.meta.get(`session.settle.pending:${id}`)) store.meta.delete(`session.settle.pending:${id}`)
    }
    write(id, alone || input.ruled(id) ? { back: clock.now() } : undefined)
    return true
  }
  /** Brings these back with the chats that went away with them. */
  function bringAll(ids: Iterable<SessionId>, alone: boolean) {
    const roots = new Set(ids)
    const moved = [...roots, ...[...entries].flatMap(([id, entry]) => entry.by && roots.has(entry.by) && !roots.has(id) ? [id] : [])].filter((id) => bring(id, alone))
    if (moved.length) arm()
    for (const id of moved) input.changed(id)
    return moved
  }
  /** The chats whose hour came. A sleeping computer stops timers, so whoever reads the lists asks too. */
  function sweep() {
    const now = clock.now()
    const due = [...entries].flatMap(([id, entry]) => typeof entry.until === "number" && entry.until <= now ? [id] : [])
    if (due.length) bringAll(due, true)
  }

  /** `ids` first, then every session started from them, a level at a time. */
  function family(ids: SessionId[]): Array<{ id: SessionId; root: SessionId; subagent: boolean }> {
    const children = new Map<SessionId, Array<{ id: SessionId; subagent: boolean }>>()
    for (const child of store.launchedSessions()) {
      const list = children.get(child.by)
      if (list) list.push(child)
      else children.set(child.by, [child])
    }
    const found = new Map(ids.map((id) => [id, { id, root: id, subagent: (store.sessionInfo(id)?.parentId ?? null) !== null }]))
    for (const member of found.values()) {
      for (const child of children.get(member.id) ?? []) if (!found.has(child.id) && found.size < MAX_MOVED) found.set(child.id, { ...child, root: member.root })
    }
    return [...found.values()]
  }

  function place(items: SessionPlaceItem[], options: { family?: boolean | undefined; reason?: string | undefined; /** The sessions whoever asks may move. */ within?: (id: SessionId) => boolean } = {}): SessionPlaceResult {
    const wanted = new Map(items.filter((item) => store.hasSession(item.sessionId)).map((item) => [item.sessionId, item]))
    const members = options.family ? family([...wanted.keys()]) : [...wanted.keys()].map((id) => ({ id, root: id, subagent: false }))
    const moved: SessionPlaceItem[] = []
    for (const { id, root, subagent } of members) {
      const item = wanted.get(root)!
      const chosen = id === root
      // A sub-agent has no row of its own: it follows its parent.
      if (subagent && !chosen) continue
      if (options.within && !options.within(id)) continue
      const before = was(id)
      // A chat of the family the person put away on its own stays where they put it; one that went with this chat follows it.
      if (!chosen && entries.get(id)?.by !== root && (item.place === "list" || before.place !== "list")) continue
      if (item.place === "list") {
        if (!bring(id, false)) continue
      } else if (item.place === "tucked") {
        if (before.place === "tucked") continue
        store.setSessionArchived(id, true)
        const by = chosen ? tiedTo(item, options.within) : root
        write(id, by ? { by } : undefined)
        if (chosen && options.reason) input.reason(id, redactSecrets(options.reason).text.slice(0, 400))
        if (!input.working(id) && !input.asking(id)) input.ended(id)
      } else {
        const until = item.until ?? null
        if (before.place === "later" && before.until === until) continue
        if (before.place === "tucked") { store.setSessionArchived(id, false); input.reason(id, undefined) }
        const by = chosen ? tiedTo(item, options.within) : root
        write(id, { until, ...(by ? { by } : {}) })
      }
      moved.push(before)
    }
    arm()
    for (const item of moved) input.changed(item.sessionId)
    return { moved, working: members.filter((member) => input.working(member.id)).length, waiting: members.filter((member) => input.asking(member.id)).length }
  }
  /** Only what the undo says ties a chat named on its own: two put away together by hand come back each at its own hour. */
  // A tie brings the other chat back too, so it holds only to one this chat was started from, that whoever asks may move.
  const tiedTo = ({ sessionId, by }: SessionPlaceItem, within?: (id: SessionId) => boolean) => by && launchers(sessionId).includes(by) && within?.(by) !== false ? by : undefined
  function launchers(id: SessionId) {
    const line: SessionId[] = []
    for (let up = store.sessionLauncher(id); up && up !== id && !line.includes(up) && line.length < MAX_DEPTH; up = store.sessionLauncher(up)) line.push(up)
    return line
  }

  for (let rows = store.meta.list(PLACE_KEY, PAGE); rows.length; rows = rows.length < PAGE ? [] : store.meta.list(PLACE_KEY, PAGE, rows.at(-1)!.key)) for (const row of rows) {
    const id = row.key.slice(PLACE_KEY.length) as SessionId
    const entry = parse(row.value)
    const old = entry.until === undefined && !entry.by && (entry.back ?? 0) < clock.now() - BACK_KEPT_MS && !input.ruled(id)
    if (store.hasSession(id) && !old) entries.set(id, entry)
    else store.meta.delete(row.key)
  }
  sweep()
  arm()

  return {
    place,
    sweep() { if (next <= clock.now()) sweep() },
    /** What a chat's listing carries about its place. */
    fields(id: SessionId): { later?: { until: number | null }; backAt?: number } {
      const entry = entries.get(id)
      if (!entry) return {}
      return { ...(entry.until !== undefined && !archived(id) ? { later: { until: entry.until } } : {}), ...(entry.back !== undefined ? { backAt: entry.back } : {}) }
    },
    /** The chats in Later, the one due first, first; those without an hour last. */
    later: () => [...entries].filter(([id]) => waiting(id)).sort((a, b) => (a[1].until ?? Infinity) - (b[1].until ?? Infinity) || (a[0] < b[0] ? 1 : -1)).map(([id]) => id),
    /** The person wrote in it. */
    wrote: (id: SessionId) => void bringAll([id], false),
    /** It waits for an answer: it comes back with every chat above it that is away, and their families. */
    needs(id: SessionId) {
      const line = [id, ...launchers(id)].filter((up) => placeOf(up) !== "list")
      bringAll(new Set(line.flatMap((up) => entries.get(up)?.by ? [up, entries.get(up)!.by!] : [up])), true)
    },
    /** A chat that opens from one that is away goes where that one is. */
    inherit(id: SessionId, launcher: SessionId) {
      const place = placeOf(launcher)
      if (place === "list") return
      const entry = entries.get(launcher)
      if (place === "tucked") store.setSessionArchived(id, true)
      write(id, { by: entry?.by ?? launcher, ...(place === "later" ? { until: entry!.until! } : {}) })
      arm()
    },
    /** Another command settled, archived or restored it: that one says where it is now. */
    forget(id: SessionId) {
      if (entries.get(id)?.until === undefined && !entries.get(id)?.by) return
      write(id, undefined)
      arm()
    },
    /** It was deleted; its key went with it. */
    removed(id: SessionId) { if (entries.delete(id)) arm() },
    dispose() { timer?.cancel(); timer = undefined },
  }
}
export type SessionPlaces = ReturnType<typeof createSessionPlaces>
