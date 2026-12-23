import { expect, test } from "bun:test"
import type { SessionId } from "@mendcode/protocol"
import { renderMultiSidebar, multiStops, type MultiInput } from "../src/view/sidebar-multi"

test("Recent groups visited chats by project, excludes tucked chats and has matching stops", () => {
  const sessions = ["old", "new", "hidden"].map((title, i) => ({ sessionId: title as SessionId, title, directory: `/work/${title}`, updatedAt: 1000 + i, lastSeq: 10, queued: 0, state: "idle" as const, ...(i === 2 ? { archivedAt: 1004 } : {}) }))
  const input: MultiInput = { sessions, current: "old", directory: "/work/old", focused: false, height: 30, now: 1010, sections: ["projects"], scope: "all", icons: false, open: new Map(), tabStyle: "lines", recent: true }
  input.visits = new Map([["new", { at: 1001, updatedAt: 1001 }], ["hidden", { at: 1002, updatedAt: 1002 }]])
  const ids = renderMultiSidebar(input).hits.map(h => h.id)
  expect(ids.slice(0, 3)).toEqual(["button:sidebar.all", "button:sidebar.recent", "button:sidebar.search"])
  expect(ids.slice(3).sort()).toEqual(["group:/work/new", "group:/work/old", "new", "old"])
  expect(ids.indexOf("new")).toBe(ids.indexOf("group:/work/new") + 1)
  expect(multiStops(input)).toEqual(ids)
  expect(multiStops({ ...input, recent: false })).toContain("group:/work/old")
  expect(multiStops({ ...input, buttons: "newChat" })[0]).toBe("new:")
})
