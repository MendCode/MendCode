import { describe, expect, test } from "bun:test"

import { ACTIVE_RECENT_MS, isActiveSession } from "../src/view/sidebar-multi"

const NOW = 1_800_000_000_000
const idle = (updatedAt: number) => ({ state: "idle", queued: 0, updatedAt, lastSeq: 9 })

describe("the Active view", () => {
  test("keeps a session that stopped working a moment ago, drawn idle", () => {
    expect(isActiveSession(idle(NOW - 60_000), NOW)).toBe(true)
  })

  test("keeps it until the recent window runs out, then lets it go", () => {
    expect(isActiveSession(idle(NOW - ACTIVE_RECENT_MS + 1), NOW)).toBe(true)
    expect(isActiveSession(idle(NOW - ACTIVE_RECENT_MS), NOW)).toBe(false)
  })

  test("a working session is listed however old its last change", () => {
    expect(isActiveSession({ ...idle(NOW - 10 * ACTIVE_RECENT_MS), state: "generating" }, NOW)).toBe(true)
  })

  test("an archived session never is", () => {
    expect(isActiveSession({ ...idle(NOW), archivedAt: NOW }, NOW)).toBe(false)
  })
})
