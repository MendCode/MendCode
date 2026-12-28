import type { SessionSummary } from "@mendcode/protocol"
import { mergeActivity, type ActivityEvent } from "../../view/session-activity"
import { awayIn, PLACES, placeId, type MultiInput, type PlaceName } from "../../view/sidebar-multi"
import type { AppContext } from "./context"

/**
 * The groups at the end of the left list, Later and Tucked away (docs/sidebar.md): a closed one is a number and holds no chats; an open
 * one asks for its chats a page at a time. What `session.activity` pushes moves the numbers and the rows in place.
 */
const PAGE = 25
/** The most rows one refresh of an open group asks for (the command's own limit). */
const REFRESH_MAX = 500

export function createSidebarPlaces({ send, open, folder, redraw }: {
  send: AppContext["input"]["send"]
  open: ReadonlyMap<string, boolean>
  /** The one folder the list shows; undefined while it shows every project. */
  folder(): string | undefined
  redraw(): void
}) {
  const groups: Record<PlaceName, { count: number; rows: SessionSummary[] }> = { later: { count: 0, rows: [] }, tucked: { count: 0, rows: [] } }
  /** Moves with every push and every change by hand: an answer that left before one of them is asked again instead of trusted. */
  let version = 0
  const isOpen = (place: PlaceName) => open.get(placeId(place)) === true
  const opened = () => PLACES.map(({ place }) => place).filter(isOpen)
  const total = () => groups.later.count + groups.tucked.count
  const inLater = () => groups.later.count

  function count(counts: unknown) {
    const told = counts as Partial<Record<PlaceName, number>> | undefined
    if (!told) return
    for (const { place } of PLACES) if (typeof told[place] === "number") groups[place].count = told[place]
  }
  async function ask(place: PlaceName | undefined, limit: number, offset = 0): Promise<SessionSummary[] | undefined> {
    const directory = folder()
    const reply = await send({ type: "session.list", place: place ?? "list", limit, counts: true, ...(offset ? { offset } : {}), ...(directory ? { directory } : {}) })
    if (!reply.ok) return undefined
    count(reply.result?.counts)
    return reply.result?.sessions as SessionSummary[] | undefined
  }
  /** The numbers, and the rows of the groups that are open. One light request while both are closed. */
  async function load(): Promise<boolean> {
    const at = version
    const wanted = opened()
    if (!wanted.length) await ask(undefined, 1)
    for (const place of wanted) {
      const rows = await ask(place, Math.min(REFRESH_MAX, Math.max(PAGE, groups[place].rows.length)))
      if (rows && isOpen(place)) groups[place].rows = rows
    }
    redraw()
    return at === version
  }
  async function more(place: PlaceName) {
    const held = groups[place].rows
    const rows = await ask(place, PAGE, held.length)
    if (!rows || !isOpen(place)) return
    const known = new Set(groups[place].rows.map((row) => row.sessionId))
    groups[place].rows = [...groups[place].rows, ...rows.filter((row) => !known.has(row.sessionId))]
  }

  /**
   * A push for a chat `held` in the list (undefined: no list here knows it). True when only the daemon can tell the numbers now: nobody
   * here knew the chat, so it may have been counted in a group already, or have just left one.
   */
  function onActivity(event: ActivityEvent, held: SessionSummary | undefined): boolean {
    if (event.parentId || (event.archivedAt === undefined && event.later === undefined)) return false
    const only = folder()
    if (only !== undefined && event.directory !== only) return false
    const now = awayIn(event)
    const listed = PLACES.find(({ place }) => groups[place].rows.some((row) => row.sessionId === event.sessionId))?.place
    const before = listed ?? (held && awayIn(held))
    if (now === before) {
      if (now && listed) groups[now].rows = mergeActivity(groups[now].rows, event, { cap: Number.MAX_SAFE_INTEGER, keep: event.sessionId })
      return !held && !listed && (now !== undefined || total() > 0)
    }
    version++
    const row = listed ? groups[listed].rows.find((each) => each.sessionId === event.sessionId) : held
    if (before) {
      groups[before].count = Math.max(0, groups[before].count - 1)
      groups[before].rows = groups[before].rows.filter((each) => each.sessionId !== event.sessionId)
    }
    if (!now) return false
    if (!row) return true
    groups[now].count++
    if (isOpen(now)) groups[now].rows = mergeActivity([row, ...groups[now].rows], event, { cap: Number.MAX_SAFE_INTEGER, keep: event.sessionId })
    return false
  }
  /** It was deleted: true when its group is one number too high and nobody here knows which. */
  function onRemoved(id: string) {
    for (const { place } of PLACES) {
      if (!groups[place].rows.some((row) => row.sessionId === id)) continue
      groups[place].rows = groups[place].rows.filter((row) => row.sessionId !== id)
      groups[place].count = Math.max(0, groups[place].count - 1)
      return false
    }
    return total() > 0
  }

  return {
    count,
    inLater,
    load,
    more,
    onActivity,
    onRemoved,
    opened,
    /** A group closed: its chats are let go. */
    closed(place: PlaceName) { groups[place].rows = [] },
    rows: () => PLACES.flatMap(({ place }) => groups[place].rows),
    model: (): NonNullable<MultiInput["places"]> => groups as never,
  }
}
