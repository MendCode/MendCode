import { describe, expect, test } from "bun:test"
import type { DreamReport, DreamRun } from "@mendcode/protocol"
import type { Line } from "../src/ui/theme"
import { dayLabel, journalEntry, nextRun, renderJournal } from "../src/view/dream-journal"
import { REPORT, run as fixture } from "./dream-fixtures"

// Local noon: the days and the daily time are read on the person's own clock.
const NOW = new Date(2026, 8, 26, 12).getTime()
const HOUR = 3_600_000
const plain = (rows: Line[]) => rows.map((row) => row.map((span) => span.text).join(""))
const at = (hoursAgo: number, patch: Partial<DreamRun> = {}) => fixture({ startedAt: NOW - hoursAgo * HOUR, endedAt: NOW - hoursAgo * HOUR + 12_000, ...patch })
const entry = (patch: Partial<DreamRun> = {}, width = 100) => plain(journalEntry(at(1, patch), width))

describe("the days of the journal", () => {
  test("a live entry explains a foreground pause and retry without claiming completion", () => {
    const phase = (phase: "foreground" | "retry") => plain(journalEntry(at(1, { status: "running", progress: { phase, since: NOW - 120000, ...(phase === "retry" ? { attempt: 2, retryAt: NOW + 30000 } : {}) } }), 40, NOW)).join(" ")
    expect(phase("foreground")).toContain("foreground work")
    expect(phase("retry")).toContain("attempt 2")
    expect(phase("retry")).toContain("12:00:30")
  })
  test("today, yesterday, then the date, by the calendar and not by 24 hours", () => {
    expect(dayLabel(NOW, NOW - 11 * HOUR)).toBe("Today")
    expect(dayLabel(NOW, NOW - 13 * HOUR)).toBe("Yesterday")
    expect(dayLabel(NOW, NOW - 37 * HOUR)).toBe("Thu, Sep 24")
  })

  test("the runs stand under their day, which is said once", () => {
    const rows = plain(renderJournal({ runs: [at(1), at(5, { proposed: 0 }), at(20, { trigger: "recovered" })], selected: 1, width: 80, height: 40, now: NOW }))
    expect(rows.slice(0, 5).map((row) => row.trimEnd().replace(/ {3,}.*/, ""))).toEqual(["Today", "  ● 2 proposals", "› ● nothing new", "Yesterday", "  ● 2 proposals · recovered"])
  })

  test("the selected run stays on screen in a list longer than its room", () => {
    const runs = Array.from({ length: 30 }, (_, index) => at(index * 9))
    for (const height of [1, 3, 8, 20])
      for (const selected of [0, 13, 29]) {
        const rows = plain(renderJournal({ runs, selected, width: 60, height, now: NOW }))
        expect(rows.length).toBeLessThanOrEqual(height)
        expect(rows.filter((row) => row.startsWith("› "))).toHaveLength(1)
      }
  })
})

describe("the next run", () => {
  test("counts to the next time that hour comes, today or tomorrow", () => {
    expect(nextRun(NOW, "17:00")).toBe("in 5h")
    expect(nextRun(NOW, "12:20")).toBe("in 20m")
    expect(nextRun(NOW, "11:00")).toBe("in 23h")
    expect(nextRun(NOW, "soon")).toBeUndefined()
  })
})

describe("a run told as an entry", () => {
  test("what it read and what came of it, then each thing under what became of it", () => {
    const rows = entry()
    expect(rows[0]).toBe("It read 2 chats and 14 memories, saved 1 and left 2 for you to review.")
    const order = ["To review 2", "Saved 1", "Not kept 1"].map((title) => rows.indexOf(title))
    expect(order.every((index, position) => index > (order[position - 1] ?? 0))).toBe(true)
    expect(rows[order[0]! + 1]).toMatch(/^ {2}\+ Answers are terse.* preferences\/user$/)
    expect(rows[order[1]! + 1]).toMatch(/^ {2}~ Package manager is pnpm.* stack$/)
    expect(rows[order[2]! + 1]).toMatch(/^ {2}- Temporary staging URL.* volatile$/)
    expect(rows.at(-1)).toBe("3 ideas refused · 3 secrets hidden · 5k of 60k tokens · v full safety report")
  })

  test("a run that only saved, and one that kept nothing", () => {
    const saved = { ...REPORT, proposed: REPORT.proposed.filter((item) => item.outcome === "saved") }
    expect(entry({ report: saved })[0]).toBe("It read 2 chats and 14 memories, and saved 1.")
    expect(entry({ report: { ...REPORT, proposed: [] } })[0]).toBe("It read 2 chats and 14 memories, and found nothing to keep.")
  })

  test("a late run, an error, a failure and a budget that stopped it are all said", () => {
    const report: DreamReport = { ...REPORT, budget: { limit: 60_000, used: 59_000, stopped: true }, failures: ["evolution: model timed out"] }
    const rows = entry({ trigger: "recovered", error: "model timed out", report })
    expect(rows).toContain("model timed out")
    expect(rows).toContain("It ran late: its daily time passed while MendCode was not running or the computer slept.")
    expect(rows.some((row) => row.includes("59k of 60k tokens · stopped by the budget"))).toBe(true)
    expect(rows.at(-1)).toBe("failed: evolution: model timed out")
  })

  test("without a report it says why", () => {
    expect(entry({ report: undefined, status: "running" } as never)).toEqual(["Its report appears when the run ends."])
    expect(entry({ report: undefined, notes: "nothing changed" } as never)).toEqual(["nothing changed", "There is no safety report for this run."])
  })

  test("a cut proposal keeps where it belongs, and no row passes the width", () => {
    const long: DreamReport = { ...REPORT, proposed: [{ kind: "new", category: "commands", text: "word ".repeat(60), outcome: "pending" }] }
    expect(entry({ report: long }, 60).find((row) => row.includes("word"))).toMatch(/…\s+commands$/)
    for (const width of [20, 40, 80]) for (const row of entry({ report: long, notes: "long note ".repeat(40) }, width)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(width)
  })
})
