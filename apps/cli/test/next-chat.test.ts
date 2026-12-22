import { describe, expect, test } from "bun:test"
import type { SessionSummary } from "@mendcode/protocol"
import { nextChat, nextInList } from "../src/view/next-chat"
import { parseSnooze, snoozeChoices, snoozeLabel } from "../src/view/snooze-time"

const NOW = new Date(2026, 5, 10, 14, 0).getTime() // a Wednesday
const chat = (sessionId: string, extra: Partial<SessionSummary> = {}) => ({ sessionId, title: sessionId, directory: "/work", createdAt: 1, updatedAt: 10, lastSeq: 1, state: "idle", queued: 0, ...extra }) as SessionSummary
const pick = (sessions: SessionSummary[], unread: string[] = [], gone: string[] = ["gone"]) => nextChat({ sessions, gone: new Set(gone), unread: (session) => unread.includes(session.sessionId) })?.sessionId as string | undefined

describe("the chat that opens next", () => {
  const waits = chat("waits", { state: "waiting_approval", pendingKind: "question", lastHumanAt: 1 })
  const done = chat("done", { lastHumanAt: 2 })
  const recent = chat("recent", { lastHumanAt: 9 })
  const older = chat("older", { lastHumanAt: 5 })

  test("one that waits for an answer, then one finished and not read, then the last one visited", () => {
    const all = [chat("gone", { lastHumanAt: 99 }), older, recent, done, waits]
    expect(pick(all, ["done"])).toBe("waits")
    expect(pick(all.slice(0, 4), ["done"])).toBe("done")
    expect(pick(all.slice(0, 4))).toBe("recent")
  })
  test("never one that works on its own, is away, is a sub-agent or a workflow's run; undefined when none is left", () => {
    expect(pick([
      chat("works", { state: "generating", lastHumanAt: 9 }), chat("helped", { agents: 2, lastHumanAt: 9 }), chat("queued", { queued: 1 }),
      chat("tucked", { archivedAt: 5 }), chat("later", { later: { until: null } }), chat("sub", { parentId: "gone" as never }),
    ])).toBeUndefined()
  })
  test("a failure already read does not come before the chat used last", () => {
    const failed = chat("failed", { state: "error", lastHumanAt: 3 })
    expect(pick([failed, recent])).toBe("recent")
    expect(pick([failed, recent], ["failed"])).toBe("failed")
  })
})

describe("the chat before a tucked one, when its row is not drawn", () => {
  const before = (tucked: SessionSummary, sessions: SessionSummary[], hostOf?: (session: SessionSummary) => string | undefined) => nextChat({ sessions, gone: new Set([tucked.sessionId]), unread: () => false, tucked, hostOf })?.sessionId as string | undefined
  const at = (id: string, lastHumanAt: number, extra: Partial<SessionSummary> = {}) => chat(id, { lastHumanAt, ...extra })

  test("a chat of an agent that is no bot stays in its folder, beside chats of other agents", () => {
    const open = at("open", 9, { agent: "careful" })
    const all = [open, at("elsewhere", 8, { agent: "careful", directory: "/other" }), at("same", 7, { agent: "build" })]
    expect(before(open, all, () => undefined)).toBe("same")
    expect(before(open, all)).toBe("same")
  })
  test("a bot's chat goes to the bot's earlier one, in any folder", () => {
    const open = at("open", 9, { agent: "helper" })
    const all = [open, at("plain", 8), at("bots", 7, { agent: "helper", directory: "/other" })]
    expect(before(open, all, (session) => session.agent)).toBe("bots")
  })
  test("so does a chat of an external agent, whichever model it runs", () => {
    const open = at("open", 9, { model: { model: "acp:ana/one" } })
    const all = [open, at("plain", 8), at("anas", 7, { model: { model: "acp:ana/two" }, directory: "/other" })]
    expect(before(open, all)).toBe("anas")
  })
})

describe("the chat under it in the list", () => {
  const chats = [chat("a"), chat("b", { state: "generating" }), chat("c", { directory: "/other" }), chat("child", { parentId: "c" as never }), chat("away", { archivedAt: 5 })]
  const next = (rows: string[], from: string, gone: string[] = [from]) => nextInList({ rows, from, gone: new Set(gone), find: (id) => chats.find((one) => one.sessionId === id) }) as string | undefined
  const rows = ["button:new", "bot:x", "a", "b", "folder:/other", "child", "c", "away"]

  test("the one below, working or in another folder, past headers and sub-agents", () => {
    expect(next(rows, "a")).toBe("b")
    expect(next(rows, "b")).toBe("c")
  })
  test("from the last one, the one above; past the ones that went along", () => {
    expect(next(rows, "c")).toBe("b")
    expect(next(rows, "a", ["a", "b"])).toBe("c")
  })
  test("none when it stands alone or its row is not drawn", () => {
    expect(next(["bot:x", "a"], "a")).toBeUndefined()
    expect(next(["b", "c"], "a")).toBeUndefined()
  })
})

describe("/snooze reads", () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 5, day, hour, minute).getTime()
  const cases: Array<[string, number | null]> = [
    ["2h", NOW + 7_200_000], ["in 45 minutes", NOW + 2_700_000], ["3 days", NOW + 259_200_000], ["1w", NOW + 604_800_000],
    ["tomorrow", at(11, 9)], ["tomorrow at 8:30", at(11, 8, 30)], ["monday 9:00", at(15, 9)], ["Mon 5pm", at(15, 17)],
    ["wednesday", at(17, 9)], ["wednesday 16:00", at(10, 16)], ["wednesday 9:00", at(17, 9)], ["17:30", at(10, 17, 30)], ["9am", at(11, 9)], ["someday", null],
  ]
  for (const [text, until] of cases) test(text, () => expect(parseSnooze(text, NOW)).toEqual({ until }))
  test("nothing else", () => { for (const text of ["", "0h", "9", "25:00", "monday maybe", "900d", "mo 9:00", "13pm"]) expect(parseSnooze(text, NOW)).toBeUndefined() })
  test("and says it back in words", () => {
    expect([at(10, 17, 30), at(11, 9), at(15, 9), at(29, 9), null].map((until) => snoozeLabel(until, NOW))).toEqual(["5:30 PM", "tomorrow 9:00 AM", "Mon 9:00 AM", "Jun 29 9:00 AM", "until you bring it back"])
    expect(snoozeChoices(NOW).map((choice) => choice.label)).toEqual(["In 1 hour", "In 3 hours", "Tomorrow", "Monday", "No hour"])
  })
})
