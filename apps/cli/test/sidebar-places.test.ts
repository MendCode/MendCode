import { describe, expect, test } from "bun:test"
import type { SessionSummary } from "@mendcode/protocol"
import { createSidebarPlaces } from "../src/ui/app/sidebar-places"
import { placeId } from "../src/view/sidebar-multi"

const chat = (id: string, over: Record<string, unknown> = {}) => ({ sessionId: id, title: id, directory: "/work/app", createdAt: 0, updatedAt: 1, lastSeq: 9, state: "idle", queued: 0, ...over }) as unknown as SessionSummary
const push = (id: string, over: Record<string, unknown> = {}) => ({ type: "session.activity", gseq: 0, at: 5, sessionId: id, directory: "/work/app", title: id, state: "idle", updatedAt: 5, archivedAt: null, later: null, ...over }) as never

function setup(total = 60) {
  const sent: Array<Record<string, unknown>> = []
  const open = new Map<string, boolean>()
  const away = Array.from({ length: total }, (_, n) => chat(`t${n}`, { archivedAt: 9 }))
  const places = createSidebarPlaces({
    open, folder: () => undefined, redraw() {},
    send: (async (command: Record<string, unknown>) => {
      sent.push(command)
      const from = (command.offset as number | undefined) ?? 0
      return { ok: true, result: { sessions: command.place === "tucked" ? away.slice(from, from + (command.limit as number)) : [], counts: { later: 0, tucked: total } } }
    }) as never,
  })
  return { places, sent, open }
}

describe("the groups at the end of the list", () => {
  test("closed, one light ask brings the numbers and no chat of theirs", async () => {
    const { places, sent } = setup()
    await places.load()
    expect(sent).toEqual([{ type: "session.list", place: "list", limit: 1, counts: true }])
    expect(places.model()).toMatchObject({ later: { count: 0, rows: [] }, tucked: { count: 60, rows: [] } })
  })

  test("open, its chats come a page at a time, and closing it lets them go", async () => {
    const { places, sent, open } = setup()
    open.set(placeId("tucked"), true)
    await places.load()
    expect(places.rows()).toHaveLength(25)
    await places.more("tucked")
    expect(places.rows()).toHaveLength(50)
    expect(sent.at(-1)).toMatchObject({ place: "tucked", limit: 25, offset: 25 })
    places.closed("tucked")
    expect(places.rows()).toEqual([])
    expect(places.model().tucked!.count).toBe(60)
  })

  test("a push moves the number by one without asking; only a chat nobody here knew needs the daemon", async () => {
    const { places, sent } = setup()
    await places.load()
    expect(places.onActivity(push("a", { archivedAt: 5 }), chat("a"))).toBe(false)
    expect(places.model().tucked!.count).toBe(61)
    // Told again (the same move reaches a terminal twice): counted once.
    expect(places.onActivity(push("a", { archivedAt: 5 }), chat("a", { archivedAt: 5 }))).toBe(false)
    expect(places.model().tucked!.count).toBe(61)
    expect(places.onActivity(push("a", { later: { until: 99 } }), chat("a", { archivedAt: 5 }))).toBe(false)
    expect(places.model()).toMatchObject({ later: { count: 1 }, tucked: { count: 60 } })
    expect(places.onActivity(push("stranger", { archivedAt: 5 }), undefined)).toBe(true)
    expect(sent).toHaveLength(1)
  })
})
