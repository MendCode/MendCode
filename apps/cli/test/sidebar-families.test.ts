import { describe, expect, test } from "bun:test"
import type { BotListReport } from "@mendcode/protocol"
import { glyphSet } from "../src/ui/theme"
import { familyKey, quietCompletion } from "../src/view/sidebar-family"
import { multiFoldState, multiStops, placeId, renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { textWidth } from "../src/view/wrap"
import { plain } from "./session-ui-harness"

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const chat = (sessionId: string, over: Record<string, unknown> = {}) => ({ sessionId, title: `Chat ${sessionId}`, directory: "/work/app", state: "idle", queued: 0, updatedAt: NOW - 10 * MINUTE, lastSeq: 9, ...over })
const input = (sessions: unknown[], over: Partial<MultiInput> = {}): MultiInput => ({ sessions: sessions as never, current: "mother", directory: "/work/app", focused: false, height: 40, now: NOW, sections: ["projects"], scope: "all", icons: false, open: new Map(), glyphs: glyphSet("unicode"), ...over })
const rows = (sessions: unknown[], over: Partial<MultiInput> = {}) => renderMultiSidebar(input(sessions, over)).rows.map(plain)
const rowOf = (list: readonly string[], title: string) => list.filter((row) => row.includes(title))

describe("a chat another one started", () => {
  test("has one row, right under the chat that started it, with its folder when that is another one", () => {
    const list = rows([chat("mother"), chat("child", { launchedBy: "mother", directory: "/work/site" }), chat("other", { updatedAt: NOW })])
    expect(rowOf(list, "Chat child")).toHaveLength(1)
    expect(list.findIndex((row) => row.includes("Chat child"))).toBe(list.findIndex((row) => row.includes("Chat mother")) + 1)
    expect(rowOf(list, "Chat child")[0]).toMatch(/└ · Chat child +site {2}10m/)
    // Its folder is no project of its own for it.
    expect(list.some((row) => /[▾▸] site/.test(row))).toBe(false)
    for (const row of list) expect(textWidth(row)).toBe(SIDEBAR_WIDTH)
  })

  test("a launched chat has its own row; a grandchild stands one step further in, and what is deeper stays at that step", () => {
    const list = rows([chat("mother"), chat("child", { launchedBy: "mother", state: "generating" }), chat("grand", { launchedBy: "child" }), chat("deep", { launchedBy: "grand" })])
    const at = (title: string) => rowOf(list, title)[0]!.indexOf("└") < 0 ? rowOf(list, title)[0]!.indexOf("├") : rowOf(list, title)[0]!.indexOf("└")
    expect(at("Chat grand")).toBe(at("Chat child") + 2)
    expect(at("Chat deep")).toBe(at("Chat grand"))
  })

  test("a chat a sub-agent started takes that sub-agent's place, at any depth and in Active too", () => {
    const list = [chat("mother"), chat("agent", { parentId: "mother" }), chat("inner", { parentId: "agent" }), chat("asked", { launchedBy: "agent", state: "waiting_approval" }), chat("far", { launchedBy: "inner", state: "generating" })]
    for (const activeOnly of [false, true]) {
      const drawn = rows(list, { activeOnly })
      for (const title of ["Chat asked", "Chat far"]) expect(rowOf(drawn, title)).toHaveLength(1)
      for (const title of ["Chat agent", "Chat inner"]) expect(rowOf(drawn, title)).toEqual([])
    }
  })

  test("a fork, a chat whose starter is not in the list and a circle of chats stand at the top level", () => {
    const list = rows([chat("mother"), chat("fork", { forkedFrom: "mother" }), chat("orphan", { launchedBy: "gone" }), chat("a", { launchedBy: "b" }), chat("b", { launchedBy: "a" })], { previewCount: 10 })
    for (const title of ["Chat fork", "Chat orphan", "Chat a", "Chat b"]) {
      expect(rowOf(list, title)).toHaveLength(1)
      expect(rowOf(list, title)[0]).not.toMatch(/[├└]/)
    }
  })

  test("a chat started from one that is tucked away comes to the top level", () => {
    const list = rows([chat("mother", { archivedAt: NOW }), chat("child", { launchedBy: "mother" })], { current: "none" })
    expect(rowOf(list, "Chat mother")).toEqual([])
    expect(rowOf(list, "Chat child")[0]).not.toMatch(/[├└]/)
  })

  test("hangs under a bot's chat too, and is not among the projects", () => {
    const bots: BotListReport = { bots: [{ name: "calm", description: "", identity: { origin: "mendcode" }, file: "/d/calm.md", state: "idle", projects: [{ directory: "/work/app", state: "idle", sessions: [{ sessionId: "mother" as never, title: "Chat mother", status: "idle", updatedAt: NOW }] }] }], external: [], problems: [] }
    const list = rows([chat("mother"), chat("child", { launchedBy: "mother" }), chat("other")], { bots, sections: ["bots", "projects"], current: "other" })
    expect(rowOf(list, "Chat child")).toHaveLength(1)
    expect(list.findIndex((row) => row.includes("Chat child"))).toBe(list.findIndex((row) => row.includes("Chat mother")) + 1)
  })
})

describe("a chat one bot starts for another", () => {
  const bot = (name: string, ...ids: string[]) => ({ name, description: "", identity: { origin: "mendcode", displayName: name.toUpperCase(), team: "Crew" }, file: `/d/${name}.md`, state: "idle", projects: ids.length ? [{ directory: "/work/app", state: "idle", sessions: ids.map((id) => ({ sessionId: id, title: `Chat ${id}`, status: "idle", updatedAt: NOW })) }] : [] })
  const report = { bots: [bot("lead", "mother"), bot("hand", "given")], external: [], problems: [] } as unknown as BotListReport
  const mother = chat("mother", { agent: "lead", state: "generating" })
  const over = { bots: report, sections: ["bots", "projects"] as MultiInput["sections"], current: "none", open: new Map([["xgroup:team/crew", true], ["bot:lead", true], ["bot:hand", true]]) }
  const after = (list: readonly string[], title: string, name: string) => list.findIndex((row) => row.includes(title)) > list.findIndex((row) => row.includes(name))

  test("stands once, under the bot that does the work, with what it started in turn", () => {
    const list = rows([mother, chat("given", { agent: "hand", launchedBy: "mother", state: "generating" }), chat("deeper", { launchedBy: "given" })], over)
    expect(rowOf(list, "Chat given")).toHaveLength(1)
    expect(list.findIndex((row) => row.includes("Chat given"))).toBe(list.findIndex((row) => row.includes("HAND")) + 1)
    expect(list.findIndex((row) => row.includes("Chat deeper"))).toBe(list.findIndex((row) => row.includes("Chat given")) + 1)
  })

  test("stays in the family when it is the same bot's, no bot's, a sub-agent, or the bots are not shown", () => {
    for (const child of [{ agent: "lead", launchedBy: "mother" }, { launchedBy: "mother" }, { agent: "hand", parentId: "mother" }]) {
      const drawn = renderMultiSidebar(input([mother, chat("kid", { ...child, state: "generating" })], over)).rows.map(plain)
      expect(after(drawn, "Chat kid", "HAND")).toBe(false)
    }
    const list = rows([chat("mother"), chat("given", { agent: "hand", launchedBy: "mother" })], { bots: report, sections: ["projects"] })
    expect(list.findIndex((row) => row.includes("Chat given"))).toBe(list.findIndex((row) => row.includes("Chat mother")) + 1)
  })
})

describe("a family", () => {
  test("only untouched launched chats finish quietly while their launcher works or waits", () => {
    const quiet = (state: string, extra = {}) => quietCompletion([chat("owner", { state }), chat("child", { launchedBy: "owner", ...extra })] as never, "child")
    expect(quiet("tool")).toBe(true)
    expect(quiet("waiting_approval")).toBe(true)
    expect(quiet("idle")).toBe(false)
    expect(quiet("tool", { lastHumanAt: NOW })).toBe(false)
  })
  const five = (over: Record<string, Record<string, unknown>> = {}) => [chat("mother"), ...[1, 2, 3, 4, 5].map((n) => chat(`c${n}`, { launchedBy: "mother", createdAt: NOW - n * MINUTE, updatedAt: NOW - n * MINUTE, ...over[`c${n}`] }))]

  test("shows three and one row for the rest, which the keyboard reaches and a press opens", () => {
    const list = rows(five())
    expect(list.filter((row) => /Chat c\d/.test(row))).toHaveLength(3)
    expect(list.join("\n")).toMatch(/└ \+ 2 more/)
    expect(multiStops(input(five()))).toContain(`more:${familyKey("mother")}`)
    expect(rows(five(), { revealed: new Map([[familyKey("mother"), 8]]) }).filter((row) => /Chat c\d/.test(row))).toHaveLength(5)
  })

  test("one that waits for you shows past the three", () => {
    const list = rows(five({ c5: { state: "waiting_approval" } }))
    expect(rowOf(list, "Chat c5")[0]).toMatch(/\? Chat c5/)
    expect(list.join("\n")).toMatch(/\+ 1 more/)
  })

  test("one a person wrote in today shows past the three, itself or through a chat under it, up to eight of them", () => {
    const today = { lastHumanAt: NOW - 60 * MINUTE }
    const own = rows(five({ c5: today }))
    expect(rowOf(own, "Chat c5")).toHaveLength(1)
    expect(own.join("\n")).toMatch(/\+ 1 more/)
    expect(rowOf(rows([...five(), chat("under", { launchedBy: "c5", ...today })]), "Chat c5")).toHaveLength(1)
    expect(rowOf(rows(five({ c5: { lastHumanAt: NOW - 2 * 24 * 60 * MINUTE } })), "Chat c5")).toEqual([])
    const many = [chat("mother"), ...Array.from({ length: 12 }, (_, n) => chat(`c${n}`, { launchedBy: "mother", createdAt: NOW - n * MINUTE, ...today }))]
    expect(rows(many).filter((row) => /Chat c\d/.test(row))).toHaveLength(8)
    // Opening one that waits behind the row takes a place, so the family keeps its height whichever chat is open.
    const opened = rows(many, { current: "c11" })
    expect(opened.filter((row) => /Chat c\d/.test(row))).toHaveLength(8)
    expect(rowOf(opened, "Chat c11")).toHaveLength(1)
    // Three first ones, eight of today, one more: a page brings that one instead of counting again those already shown.
    const mixed = many.map((each, at) => at > 0 && (at <= 3 || at === 12) ? { ...each, lastHumanAt: undefined } : each)
    expect(rows(mixed).join("\n")).toMatch(/\+ 1 more/)
    expect(rows(mixed, { revealed: new Map([[familyKey("mother"), 8]]) }).filter((row) => /Chat c\d/.test(row))).toHaveLength(12)
  })

  test("the open chat keeps its row at the last step, where the chat that started it stands beside it", () => {
    const list = [chat("mother"), chat("child", { launchedBy: "mother" }), ...[1, 2, 3].map((n) => chat(`g${n}`, { launchedBy: "child", createdAt: NOW - n * MINUTE })), chat("mine", { launchedBy: "g1", createdAt: NOW - 9 * MINUTE })]
    const drawn = rows(list, { current: "mine" })
    expect(rowOf(drawn, "Chat mine")).toHaveLength(1)
    expect(drawn.filter((row) => /Chat (g\d|mine)/.test(row))).toHaveLength(3)
  })

  test("folded, the chat's row counts the others and moves while one works; only one that waits for you keeps its row", () => {
    const open = new Map([[familyKey("mother"), false]])
    const working = rows(five({ c2: { state: "generating" } }), { open, spinner: "⠴" })
    expect(working.filter((row) => /Chat c\d/.test(row))).toEqual([])
    expect(rowOf(working, "Chat mother")[0]).toMatch(/▸ ⠴ Chat mother .*↳5/)
    expect(multiFoldState(input(five(), { open }), "mother")).toBe("folded")
    const asking = rows(five({ c5: { state: "waiting_approval" } }), { open })
    expect(asking.filter((row) => /Chat c\d/.test(row))).toHaveLength(1)
    expect(rowOf(asking, "Chat c5")[0]).toMatch(/\? Chat c5/)
  })

  test("folded families show waiting before work and inherit a linked PR", () => {
    const open = new Map([[familyKey("mother"), false]])
    const list = rows(five({ c1: { state: "generating" }, c2: { state: "waiting_approval", pr: { number: 7, state: "draft", checkedAt: NOW, url: "https://github.com/acme/app/pull/7" } } }), { open })
    expect(rowOf(list, "Chat mother")[0]).toMatch(/\? Chat mother.*draft/)
  })

  test("sub-agents never take a row, even while working", () => {
    expect(rowOf(rows([chat("mother"), chat("child", { parentId: "mother" })]), "Chat child")).toEqual([])
    expect(rowOf(rows([chat("mother"), chat("child", { parentId: "mother", launchedBy: "mother", state: "tool" })]), "Chat child")).toEqual([])
  })

  test("the rows keep their order while a chat of the family works", () => {
    const titles = (list: readonly string[]) => list.flatMap((row) => /Chat \w+/.exec(row)?.[0] ?? [])
    expect(titles(rows(five({ c3: { state: "generating", updatedAt: NOW } })))).toEqual(titles(rows(five())))
    expect(titles(rows(five({ c3: { lastHumanAt: NOW } })))).toEqual(titles(rows(five())))
  })
})

describe("Later and Tucked away", () => {
  const places = { later: { count: 1, rows: [] }, tucked: { count: 40, rows: [] } }

  test("are two closed rows with their number, after everything else; with nothing in them there is no row", () => {
    const list = rows([chat("mother")], { places }).filter((row) => row.replace("│", "").trim())
    expect(list.at(-2)).toMatch(/▸ Later +1 │/)
    expect(list.at(-1)).toMatch(/▸ Tucked away +40 │/)
    expect(rows([chat("mother")]).join("\n")).not.toMatch(/Later|Tucked/)
  })

  test("open, a group lists what was asked for and how many are left, and one in Later says when it is back", () => {
    const open = new Map([[placeId("later"), true], [placeId("tucked"), true]])
    const list = rows([chat("mother")], { open, places: { later: { count: 1, rows: [chat("soon", { later: { until: NOW + 120 * MINUTE } })] as never }, tucked: { count: 40, rows: [chat("done", { archivedAt: NOW })] as never } } })
    expect(rowOf(list, "Chat soon")[0]).toMatch(/in 2h/)
    expect(rowOf(list, "Chat done")).toHaveLength(1)
    expect(list.join("\n")).toContain("+ 39 more")
  })

  test("the open chat of a tucked family keeps its branch, though its first three children come before it", () => {
    const away = { archivedAt: NOW }
    const held = [chat("top", away), ...[1, 2, 3, 4].map((n) => chat(`k${n}`, { launchedBy: "top", createdAt: NOW - n * MINUTE, ...away })), chat("mine", { launchedBy: "k4", ...away })]
    const drawn = rows([chat("mother")], { current: "mine", open: new Map([[placeId("tucked"), true]]), places: { later: { count: 0, rows: [] }, tucked: { count: held.length, rows: held as never } } })
    for (const title of ["Chat k4", "Chat mine"]) expect(rowOf(drawn, title)).toHaveLength(1)
  })

  test("the open chat in a closed group marks that group's row and takes no row among the projects", () => {
    const list = rows([chat("mother", { archivedAt: NOW }), chat("other")], { places })
    expect(rowOf(list, "Tucked away")[0]).toStartWith(" ▌ ")
    expect(rowOf(list, "Chat mother")).toEqual([])
  })
})
