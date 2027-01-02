import { afterAll, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import type { SessionSummary } from "@mendcode/protocol"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { ICON_SIDEBAR_WIDTH, SIDEBAR_GAP, SIDEBAR_WIDTH } from "../src/view/sidebar"
import { CLICK_GUARD_MS } from "../src/view/sidebar-window"
import { appHarness, cleanTemps, conversation, ids, NOW, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)
const reply = (result: unknown) => ({ ok: true, result }) as CommandReply
const MINUTE = 60_000

/** The app with a bots list and sessions in three folders; `bots: false` is a terminal that never turned the flag on. */
function chatApp({ bots = true, profile = {}, width = 120, height = 24, extra, clock = { at: NOW }, more = [], inspect, waitingChild, home = false }: { /** An empty conversation: the home screen with its own Bots block. */ home?: boolean; /** A sub-agent of the open session that waits on you with this kind of request. */ waitingChild?: "approval" | "question" | "plan"; bots?: boolean; profile?: Partial<TuiProfile>; width?: number; height?: number; extra?: (command: CommandInput) => CommandReply | undefined; clock?: { at: number }; /** Sessions of other folders the daemon lists besides the four. */ more?: SessionSummary[]; inspect?: (directory: string) => Promise<{ git: boolean }> } = {}) {
  const current = ids("session")
  const second = ids("session")
  const elsewhere = ids("session")
  const docs = ids("session")
  const created = ids("session")
  const sessions: SessionSummary[] = [
    { sessionId: current, title: "Chrome", directory: "/work/app", createdAt: NOW, updatedAt: NOW - MINUTE, lastSeq: 0, state: "idle", queued: 0 },
    { sessionId: second, title: "Client reconnect", directory: "/work/app", createdAt: NOW, updatedAt: NOW - 10 * MINUTE, lastSeq: 0, state: "idle", queued: 0 },
    { sessionId: elsewhere, title: "Other project", directory: "/other/api", createdAt: NOW, updatedAt: NOW, lastSeq: 0, state: "waiting_approval", queued: 0 },
    { sessionId: docs, title: "Docs pass", directory: "/other/api", createdAt: NOW, updatedAt: NOW - 120 * MINUTE, lastSeq: 0, state: "idle", queued: 0 },
    ...more,
    ...(waitingChild ? [{ sessionId: ids("session"), title: "Sub task", directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 0, state: "waiting_approval", pendingKind: waitingChild, queued: 0, parentId: current } as SessionSummary] : []),
  ]
  const report = {
    bots: [
      { name: "calm", description: "A calm reviewer", identity: { shape: "circle", color: "success", origin: "mendcode" }, model: "gpt-6-luna", permission: "smart", file: "/d/agents/calm.md", state: "working", projects: [
        { directory: "/work/app", state: "working", sessions: [{ sessionId: current, title: "Chrome", status: "running", updatedAt: NOW }] },
        { directory: "/other/api", state: "idle", sessions: [{ sessionId: docs, title: "Docs pass", status: "idle", updatedAt: NOW }] },
      ] },
      { name: "scout", description: "Finds things", identity: { origin: "mendcode" }, file: "/d/agents/scout.md", state: "idle", projects: [] },
    ],
    external: [],
    problems: [],
  }
  const dataDir = tempDir()
  // These cases read the classic look's rows (every group open, a `+` on each); the quiet look has its own (sidebar-quiet-app.test.ts).
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, sidebarStyle: "classic", ...profile })
  const h = appHarness({ width, height, mode: "balanced", inspectProject: inspect ?? (async () => ({ git: true })), now: () => clock.at, sessionId: current, dataDir, directory: "/work/app", reply: (command) => {
    const extraReply = extra?.(command)
    if (extraReply) return extraReply
    if (command.type === "session.list") return reply({ sessions: (command as { directory?: string }).directory ? sessions.filter((session) => session.directory === (command as { directory?: string }).directory) : sessions })
    if (command.type === "bot.list") return reply(report)
    if (command.type === "session.create") return reply({ sessionId: created })
    if (command.type === "models.list") return reply({ engine: "codex", selectable: false, models: [], defaults: { model: "gpt-6-luna" }, effective: { model: "gpt-6-luna", effort: "medium" }, roles: {} })
    if (command.type === "agents.list") return reply({ current: "build", agents: [], problems: [] })
    return undefined
  } })
  h.app.applySettings(bots ? { experimental: { bots: true } } : {})
  // A started conversation: with an empty one the arrow keys belong to the home screen's list.
  if (!home) conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
  return { ...h, clock, ids: { current, second, elsewhere, docs, created } }
}
type App = ReturnType<typeof chatApp>
const side = (h: App, cells = SIDEBAR_WIDTH) => h.text().map((row) => row.slice(0, cells))
const sidebarText = (h: App) => side(h).join("\n")
/** The whole screen: the new-chat card is drawn over it, not in the list. */
const screenText = (h: App) => h.text().join("\n")
/** Frames until the lazily loaded sidebar has drawn `needle` (the first frame still draws today's list). */
async function until(h: App, needle: string, over = sidebarText) {
  for (let turn = 0; turn < 80; turn++) {
    h.app.render()
    if (over(h).includes(needle)) return
    await Bun.sleep(5)
  }
  throw new Error(`never drew ${needle}:\n${over(h)}`)
}
const rowOf = (h: App, needle: string) => side(h).findIndex((row) => row.includes(needle))
const click = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}M`
/** The list has stood still for longer than the click guard, as it has by the time a hand reaches a row. */
function steady(h: App) {
  h.clock.at += CLICK_GUARD_MS + 50
  h.app.render()
}

describe("flag off and default settings: today's sidebar, nothing new asked", () => {
  test("the sidebar is the one it was, and no bot or all-project request goes out", async () => {
    const h = chatApp({ bots: false, height: 16 })
    await Bun.sleep(20)
    h.app.render()
    expect(side(h)).toEqual([
      "   Sessions                  ← focus │",
      "                                     │",
      "   Today                             │",
      " ▌ · Chrome                       1m │",
      "   · Client reconnect            10m │",
      ...Array.from({ length: 11 }, () => "                                     │"),
    ])
    expect(h.sentOf("bot.list")).toHaveLength(0)
    expect(h.sentOf("session.list").every((command) => (command as { directory?: string }).directory === "/work/app")).toBe(true)
  })

  test("with the flag off a stale bots profile (layout, sections) changes nothing", async () => {
    const h = chatApp({ bots: false, height: 16, profile: { sidebarLayout: "scratch", sidebarSections: "bots" } })
    await Bun.sleep(20)
    h.app.render()
    expect(sidebarText(h)).toContain("Client reconnect")
    expect(h.sentOf("bot.list")).toHaveLength(0)
  })
})

describe("the chats a person wrote in", () => {
  test("stay in the list when the newest ones asked for are all others', and an older service that refuses the question changes nothing", async () => {
    const mine = { sessionId: ids("session"), title: "Written last month", directory: "/other/old", createdAt: NOW - 40 * 1440 * MINUTE, updatedAt: NOW - 30 * 1440 * MINUTE, lastHumanAt: NOW - 30 * 1440 * MINUTE, lastSeq: 9, state: "idle", queued: 0 } as SessionSummary
    const h = chatApp({ height: 40, extra: (command) => command.type === "session.list" && (command as { typed?: boolean }).typed ? reply({ sessions: [mine] }) : undefined })
    await until(h, "Written last month")
    const old = chatApp({ height: 40, extra: (command) => command.type === "session.list" && (command as { typed?: boolean }).typed ? { ok: false, error: { code: "invalid_command", message: "no" } } as never : undefined })
    await until(old, "Other project")
    expect(sidebarText(old)).not.toContain("Written last month")
  })

  const written = (title: string, at = 30 * 1440 * MINUTE) => ({ sessionId: ids("session"), title, directory: "/other/old", createdAt: NOW - at, updatedAt: NOW - at, lastHumanAt: NOW - at, lastSeq: 9, state: "idle", queued: 0 }) as SessionSummary
  type Ask = { type: string; typed?: boolean; place?: string; offset?: number; limit?: number; since?: number; find?: string }

  test("one a person wrote in from another terminal goes by that, not by when this one last knew of", async () => {
    const [older, newer] = [{ ...written("Older chat", 300 * MINUTE), directory: "/work/app" }, { ...written("Newer chat", 200 * MINUTE), directory: "/work/app" }]
    const h = chatApp({ height: 40, more: [older, newer], extra: (command) => command.type === "session.list" && (command as { directory?: string }).directory === undefined ? reply({ sessions: [{ ...older, updatedAt: NOW, lastHumanAt: NOW }, newer] }) : undefined })
    await until(h, "Newer chat")
    for (let turn = 0; turn < 60 && rowOf(h, "Older chat") > rowOf(h, "Newer chat"); turn++) { await Bun.sleep(5); h.app.render() }
    expect(rowOf(h, "Older chat")).toBeGreaterThan(-1)
    expect(rowOf(h, "Older chat")).toBeLessThan(rowOf(h, "Newer chat"))
  })

  test("go on past a full page that lost a row to a change, as the service says", async () => {
    const rows = Array.from({ length: 501 }, (_, n) => ({ ...written(`Number ${n}`, (n + 1) * 1440 * MINUTE), directory: n === 500 ? "/other/oldest" : "/other/old" }))
    const h = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list" || !ask.typed) return undefined
      if (ask.since !== undefined) return reply({ sessions: [] })
      const page = rows.slice(ask.offset ?? 0, (ask.offset ?? 0) + ask.limit!)
      return reply(ask.offset ? { sessions: page } : { sessions: page.slice(1), more: true })
    } })
    await until(h, "oldest")
    expect(sidebarText(h)).toContain("oldest")
  })

  test("come page after page until none is left, however many there are", async () => {
    const rows = Array.from({ length: 501 }, (_, n) => ({ ...written(`Number ${n}`), directory: n === 500 ? "/other/oldest" : "/other/old" }))
    const h = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list" || !ask.typed) return undefined
      return reply({ sessions: rows.filter((row) => row.updatedAt >= (ask.since ?? 0)).slice(ask.offset ?? 0, (ask.offset ?? 0) + ask.limit!) })
    } })
    await until(h, "oldest")
    // They all share one moment: the last answer is full of rows read already, and the list is whole.
    expect(sidebarText(h)).not.toContain("stale")
    // The next page starts inside the one before; what was used meanwhile comes last.
    expect(h.sentOf("session.list").map((command) => command as Ask).filter((ask) => ask.typed).map((ask) => ask.since ?? ask.offset ?? 0)).toEqual([0, 450, rows[0]!.updatedAt])
  })

  test.each([
    ["used", (rows: SessionSummary[]) => [{ ...rows.at(-1)!, updatedAt: NOW }, ...rows.slice(0, -1)]],
    ["used while another is put away", (rows: SessionSummary[]) => [{ ...rows.at(-1)!, updatedAt: NOW }, ...rows.slice(1, -1)]],
    ["next while others are put away", (rows: SessionSummary[]) => rows.slice(30)],
  ] as const)("none is missed when one is %s between two pages", async (_name, move) => {
    // The one that moves is the first of the second page, or the last of all.
    let rows = Array.from({ length: 520 }, (_, n) => ({ ...written(`Number ${n}`, (n + 1) * 1440 * MINUTE), directory: n === 519 ? "/other/oldest" : n === 500 ? "/other/boundary" : "/other/old" }))
    const h = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list" || !ask.typed) return undefined
      const found = ask.since === undefined ? rows : rows.filter((row) => row.updatedAt >= ask.since!)
      const answer = reply({ sessions: found.slice(ask.offset ?? 0, (ask.offset ?? 0) + ask.limit!) })
      if (!ask.offset && ask.since === undefined) rows = move(rows) as typeof rows
      return answer
    } })
    await until(h, "oldest")
    await until(h, "boundary")
  })

  test("one deleted, put away or left for later while the pages come does not come back with them", async () => {
    const rows = Array.from({ length: 520 }, (_, n) => ({ ...written(`Number ${n}`, (n + 1) * 1440 * MINUTE), directory: n < 3 ? `/other/${["deleted", "tucked", "later"][n]}` : n === 519 ? "/other/oldest" : "/other/old" }))
    const h: App = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list" || !ask.typed) return undefined
      if (ask.offset) {
        const push = (at: number, over: object) => h.app.onGlobal({ type: "session.activity", gseq: at, at: NOW, sessionId: rows[at]!.sessionId, directory: rows[at]!.directory, title: rows[at]!.title, state: "idle", updatedAt: rows[at]!.updatedAt, ...over } as never)
        h.app.onGlobal({ type: "session.removed", gseq: 9, at: NOW, sessionId: rows[0]!.sessionId } as never)
        push(1, { archivedAt: NOW })
        push(2, { later: { until: NOW + 60 * MINUTE } })
      }
      return reply({ sessions: ask.since === undefined ? rows.slice(ask.offset ?? 0, (ask.offset ?? 0) + ask.limit!) : [] })
    } })
    await until(h, "oldest")
    for (const gone of ["deleted", "tucked", "later"]) expect(sidebarText(h)).not.toContain(`▾ ${gone}`)
    for (const gone of ["deleted", "tucked", "later"]) expect(sidebarText(h)).not.toContain(`▸ ${gone}`)
  })

  test("keep their project listed when a push that does not say who wrote in it arrives", async () => {
    const old = written("Written last month")
    const h = chatApp({ height: 40, inspect: async () => ({ git: false }), extra: (command) => command.type === "session.list" && (command as Ask).typed ? reply({ sessions: [old] }) : undefined })
    await until(h, "Written last month")
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: NOW, sessionId: old.sessionId, directory: old.directory, title: "Renamed since", state: "idle", updatedAt: old.updatedAt } as never)
    h.app.render()
    expect(sidebarText(h)).toContain("Renamed since")
  })

  test("stay however many chats of agents are pushed after", async () => {
    const rows = Array.from({ length: 850 }, (_, n) => ({ ...written(`Number ${n}`, (n + 1) * 1440 * MINUTE), directory: n === 849 ? "/other/oldest" : "/other/old" }))
    const h = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      return ask.type === "session.list" && ask.typed ? reply({ sessions: ask.since === undefined ? rows.slice(ask.offset ?? 0, (ask.offset ?? 0) + ask.limit!) : [] }) : undefined
    } })
    await until(h, "oldest")
    for (let n = 0; n < 260; n++) h.app.onGlobal({ type: "session.activity", gseq: n + 1, at: NOW, sessionId: ids("session"), directory: "/other/api", title: `Agent ${n}`, state: "idle", updatedAt: NOW } as never)
    h.app.render()
    expect(sidebarText(h)).toContain("oldest")
  })

  test.each([
    ["short pages of long titles in any script", 60, "文".repeat(900), 2],
    ["more pages than any cap", 1, "x".repeat(140_000), 45],
  ] as const)("come whole in %s", async (_name, size, summary, pages) => {
    const rows = Array.from({ length: size * pages }, (_, n) => ({ ...written(`Number ${n}`), summary, directory: n === size * pages - 1 ? "/other/oldest" : "/other/old" }))
    const h = chatApp({ height: 60, extra: (command) => {
      const ask = command as Ask
      return ask.type === "session.list" && ask.typed ? reply({ sessions: ask.since === undefined ? rows.slice(ask.offset ?? 0, (ask.offset ?? 0) + size) : [] }) : undefined
    } })
    await until(h, "oldest")
  })

  test("stay when a later answer does not come, and are asked for again", async () => {
    let failing = false
    let asks = 0
    const h = chatApp({ height: 60, extra: (command) => {
      if (command.type !== "session.list" || !(command as Ask).typed) return undefined
      asks++
      return failing ? { ok: false, error: { code: "internal", message: "busy" } } as never : reply({ sessions: [written("Written last month")] })
    } })
    await until(h, "Written last month")
    failing = true
    const before = asks
    h.clock.at += 60 * MINUTE
    for (let turn = 0; turn < 80 && asks === before; turn++) { h.app.render(); await Bun.sleep(5) }
    expect(asks).toBeGreaterThan(before)
    await Bun.sleep(20)
    h.app.render()
    expect(sidebarText(h)).toContain("Written last month")
    const failed = asks
    h.clock.at += MINUTE
    for (let turn = 0; turn < 80 && asks === failed; turn++) { h.app.render(); await Bun.sleep(5) }
    expect(asks).toBeGreaterThan(failed)
  })
})

describe("Go to finds a chat this terminal does not hold", () => {
  const far = { sessionId: ids("session"), title: "Quarterly ledger", directory: "/other/old", createdAt: 1, updatedAt: 1, lastSeq: 9, state: "idle", queued: 0 } as SessionSummary
  type Ask = { type: string; find?: string; ranked?: boolean; ids?: string[] }
  const search = async (h: App) => { await until(h, "Bots"); await h.type("\x0b"); await until(h, "Go to", screenText); await h.type("ledger") }

  test("the order of every match comes first, then only the rows that are missing", async () => {
    const many = Array.from({ length: 700 }, () => ids("session"))
    const h = chatApp({ height: 40, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list") return undefined
      if (ask.ranked) return { ok: true, result: { sessions: [], ranked: [far.sessionId, ...many] } } as never
      return ask.ids ? reply({ sessions: [far] }) : undefined
    } })
    await search(h)
    await until(h, "Quarterly ledger", screenText)
    const asked = h.sentOf("session.list").map((command) => command as Ask).filter((ask) => ask.ranked || ask.ids)
    expect(asked.slice(0, 2)).toMatchObject([{ find: "ledger", ranked: true }, { ids: [far.sessionId, ...many.slice(0, 199)] }])
    // The same row again, not one of those left: the asking ends.
    await Bun.sleep(20)
    expect(h.sentOf("session.list").filter((command) => (command as Ask).ids)).toHaveLength(2)
  })

  test("a chat held here takes the title it has now, also when the one it had matches too", async () => {
    const held = { ...far, title: "Old ledger notes", directory: "/work/app", updatedAt: NOW, createdAt: NOW }
    const h = chatApp({ height: 40, more: [held], extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list") return undefined
      if (ask.ranked) return { ok: true, result: { sessions: [], ranked: [far.sessionId] } } as never
      return ask.ids ? reply({ sessions: [{ ...held, title: "Ledger renamed" }] }) : undefined
    } })
    await search(h)
    await until(h, "Ledger renamed", screenText)
  })

  test("an answer that stops where its frame is full is gone on from there", async () => {
    const ranked = [ids("session"), ids("session"), far.sessionId]
    const h = chatApp({ height: 40, extra: (command) => {
      const ask = command as Ask
      if (ask.type !== "session.list") return undefined
      if (ask.ranked) return { ok: true, result: { sessions: [], ranked } } as never
      if (!ask.ids) return undefined
      return reply({ sessions: ask.ids[0] === far.sessionId ? [far] : [{ ...far, sessionId: ask.ids[0] as SessionSummary["sessionId"], title: "Ledger notes" }] })
    } })
    await search(h)
    await until(h, "Quarterly ledger", screenText)
    expect(h.sentOf("session.list").map((command) => (command as Ask).ids?.length).filter(Boolean)).toEqual([3, 2, 1])
  })

  test("a chat of the list that a search leaves out goes only when the service has it no longer", async () => {
    const held = { ...far, title: "Old ledger notes", directory: "/work/app", updatedAt: NOW, createdAt: NOW }
    const other = { ...far, sessionId: ids("session"), title: "Ledger of the roof" }
    for (const now of ["gone", "there", "not known"]) {
      const asks: object[] = []
      const h = chatApp({ height: 40, more: [held], extra: (command) => {
        const ask = command as Ask & { hideEmpty?: boolean }
        if (ask.type !== "session.list" || !ask.ranked && !ask.ids) return undefined
        if (ask.ranked) return { ok: true, result: { sessions: [], ranked: [other.sessionId] } } as never
        if (ask.ids![0] === other.sessionId) return reply({ sessions: [other] })
        asks.push(ask)
        return now === "not known" ? { ok: false, error: { code: "internal", message: "no" } } as never : reply({ sessions: now === "there" ? [held] : [] })
      } })
      await search(h)
      await until(h, "Ledger of the roof", screenText)
      for (let turn = 0; turn < 80 && !asks.length; turn++) await Bun.sleep(5)
      await Bun.sleep(10)
      h.app.render()
      expect(asks).toHaveLength(1)
      expect(asks[0]).toMatchObject({ ids: [held.sessionId], roots: false })
      // One nobody wrote in yet is there too.
      expect(asks[0]).not.toHaveProperty("hideEmpty")
      // The left list behind the window shows its title cut.
      expect([now, screenText(h).includes("Old ledger notes")]).toEqual([now, now !== "gone"])
    }
  })

  test("the chats of the list with no row in the answer are asked for in parts, and no more of them once the words change", async () => {
    // The search names every one, the first with the title it has now: past the rows of the answer, only asking tells it.
    const held = Array.from({ length: 700 }, (_, n) => ({ ...far, sessionId: ids("session"), title: n === 699 ? "Ledger" : `Ledger ${n}`, directory: "/work/app" }))
    const now = held.map((row, n) => n === 699 ? { ...row, title: "Old notes of the ledger" } : row)
    for (const leave of [false, true]) {
      const checks: string[][] = []
      let answer: (() => void) | undefined
      const h = chatApp({ height: 40, extra: (command) => {
        const ask = command as Ask & { roots?: boolean; offset?: number; limit?: number }
        if (ask.type !== "session.list") return undefined
        if (ask.ranked) return { ok: true, result: { sessions: [], ranked: held.map((row) => row.sessionId) } } as never
        if (!ask.ids) return reply({ sessions: held.slice(ask.offset ?? 0, (ask.offset ?? 0) + (ask.limit ?? 100)) })
        const rows = reply({ sessions: now.filter((row) => ask.ids!.includes(row.sessionId)) })
        if (ask.roots !== false) return rows
        checks.push(ask.ids!)
        return (leave ? new Promise((done) => { answer = () => done(rows as never) }) : rows) as never
      } })
      await search(h)
      for (let turn = 0; turn < 100 && checks.length < (leave ? 1 : 3); turn++) await Bun.sleep(5)
      if (leave) {
        await h.type("x")
        answer!()
      }
      await Bun.sleep(30)
      h.app.render()
      expect(checks.map((asked) => asked.length)).toEqual(leave ? [200] : [200, 200, 100])
      if (!leave) expect(screenText(h)).not.toMatch(/ Ledger {3}/)
    }
  })

  test("an older service that does not rank is asked page after page, past the chats held here", async () => {
    // The first page brings only a chat the list already has.
    const h = chatApp({ height: 40, extra: (command) => {
      const ask = command as Ask & { offset?: number }
      if (ask.type !== "session.list" || !ask.find) return undefined
      if (ask.ranked) return { ok: false, error: { code: "invalid_command", message: "no" } } as never
      return reply({ sessions: ask.offset === undefined ? [{ ...far, sessionId: h.sessionId, title: "Chrome" }] : ask.offset === 1 ? [far] : [] })
    } })
    await search(h)
    await until(h, "Quarterly ledger", screenText)
  })

  test("a full page of an older service brings no more chats than a search asks for", async () => {
    // The best title comes after the ones that fit: it would be the first row if the whole page were kept.
    const page = Array.from({ length: 220 }, (_, n) => ({ ...far, sessionId: ids("session"), title: n === 200 ? "Ledger" : `Old ledger ${n}`, directory: n === 200 ? "/other/late" : "/other/old" }))
    const h = chatApp({ height: 40, extra: (command) => {
      const ask = command as Ask & { offset?: number }
      if (ask.type !== "session.list" || !ask.find) return undefined
      if (ask.ranked) return { ok: false, error: { code: "invalid_command", message: "no" } } as never
      return reply({ sessions: ask.offset === undefined ? page : [] })
    } })
    await search(h)
    await until(h, "Old ledger", screenText)
    expect(screenText(h)).not.toContain("late")
  })

  test("while the list is not whole, the window asks for the chats of every place, those set aside for later among them", async () => {
    const h = chatApp({ height: 40, extra: (command) => {
      const ask = command as Ask & { typed?: boolean; place?: string }
      if (ask.type !== "session.list" || !ask.typed) return undefined
      return ask.place ? { ok: false, error: { code: "internal", message: "busy" } } as never : reply({ sessions: [{ ...far, directory: "/other/aside" }] })
    } })
    await until(h, "Bots")
    await h.type("\x0b")
    await until(h, "aside", screenText)
  })

  test("a list that is whole asks only for the chats set aside for later, and only when there are some", async () => {
    for (const later of [1, 0]) {
      const h = chatApp({ height: 40, extra: (command) => {
        const ask = command as Ask & { typed?: boolean; place?: string }
        if (ask.type !== "session.list") return undefined
        if (ask.typed) return reply({ sessions: [] })
        if (ask.place === "later") return reply({ sessions: [{ ...far, directory: "/other/aside" }] })
        return ask.place === "list" ? { ok: true, result: { sessions: [], counts: { later, tucked: 0 } } } as never : undefined
      } })
      await until(h, "Bots")
      await Bun.sleep(20)
      const before = h.sentOf("session.list").length
      await h.type("\x0b")
      if (later) await until(h, "aside", screenText)
      else await until(h, "Go to", screenText)
      const asked = h.sentOf("session.list").slice(before) as Array<{ place?: string; typed?: boolean }>
      // Whoever wrote in them: an agent's chat set aside has a folder too.
      expect(asked.map(({ place, typed }) => ({ place, typed }))).toEqual(later ? [{ place: "later", typed: undefined }] : [])
    }
  })
})

describe("flag on: the bots section and the bot's icon in its project", () => {
  test("Sessions groups an external chat known only through the report's projects", async () => {
    const externalId = ids("session")
    const session = { sessionId: externalId, title: "External review", directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 4, state: "idle", queued: 0 } as SessionSummary
    const h = chatApp({ height: 40, more: [session], extra: (command) => command.type === "bot.list" ? reply({ bots: [], external: [{ origin: "connector", id: "reviewer", name: "Remote Reviewer", state: "idle", projects: [{ directory: "/work/app", state: "idle", sessions: [{ sessionId: externalId, title: session.title, status: "idle", updatedAt: NOW }] }] }], problems: [] }) : undefined })
    await until(h, "Bots")
    await h.type("/sessions\r")
    await h.type("\x0c")
    const page = h.text().map((row) => row.slice(SIDEBAR_WIDTH)).join("\n")
    expect(page).toContain("Bots · Remote Reviewer (1)")
    expect(page).toContain("External review")
  })
  test("a row per bot with its state; the bot's chat lives under the bot, not in the project", async () => {
    const h = chatApp()
    await until(h, "Bots")
    expect(side(h)[rowOf(h, "calm")]).toMatch(/^ {3}▾ ● calm +● working +2 \+ │$/)
    expect(side(h)[rowOf(h, "scout")]).toMatch(/scout +mendcode +◌ idle \+ │$/)
    // Bots first by default; Chrome (the bot's, and the open one) sits under calm's row, after the Bots heading.
    expect(rowOf(h, "Bots")).toBeLessThan(rowOf(h, "Projects"))
    expect(rowOf(h, "Chrome")).toBeGreaterThan(rowOf(h, "calm"))
    expect(rowOf(h, "Chrome")).toBeLessThan(rowOf(h, "Projects"))
    expect(side(h)[rowOf(h, "▾ app")]).toMatch(/▾ app +1 \+ │$/)
    expect(h.sentOf("bot.list")).toHaveLength(1)
  })
})

describe("the first frames ask for the bots once, with the session lists", () => {
  test("the left list asks for the bots and the other folders in the same frame, and the home's Bots block waits for that answer instead of asking again", async () => {
    const h = chatApp({ home: true })
    for (let turn = 0; turn < 20; turn++) { h.app.render(); await Bun.sleep(5) }
    expect(h.sentOf("bot.list")).toHaveLength(1)
    expect(h.sentOf("session.list").some((command) => (command as { directory?: string }).directory === undefined)).toBe(true)
  })
})

describe("the first load", () => {
  const asked = (h: App) => h.sentOf("session.list").some((command) => (command as { directory?: string }).directory === undefined)

  test("beside a page that opens before the chat, every project and bot lists", async () => {
    const h = chatApp({ height: 40, home: true })
    await h.type("/settings\r")
    expect(h.app.page).not.toBe("chat")
    expect(asked(h)).toBe(true)
    h.clock.at += 1000
    await until(h, "Other project")
    expect(sidebarText(h)).toContain("calm")
  })

  test("a mouse that never stops moving does not put it off", async () => {
    const h = chatApp({ height: 40, home: true })
    for (let turn = 0; turn < 60 && !asked(h); turn++) {
      h.clock.at += 50
      await h.app.onInput(`\x1b[<35;${10 + (turn % 9)};8M`)
      h.app.render()
      await Bun.sleep(5)
    }
    expect(asked(h)).toBe(true)
  })
})

describe("the lists follow pushes without asking", () => {
  const MINUTE_MS = 60_000
  /** Session lists of one refresh: the newest chats, and the ones a person wrote in. */
  const REFRESH = 2
  /** The app on a fake clock after its first answers; the requests it made so far are the baseline. */
  async function live() {
    const clock = { at: NOW }
    const h = chatApp({ clock, height: 60 })
    await until(h, "Bots")
    await Bun.sleep(10)
    let gseq = 0
    const push = (sessionId: string, over: Record<string, unknown> = {}) => h.app.onGlobal({ type: "session.activity", gseq: ++gseq, at: clock.at, sessionId, directory: "/work/app", title: "Elsewhere", state: "idle", updatedAt: clock.at, ...over } as never)
    const count = () => ({ lists: h.sentOf("session.list").length, bots: h.sentOf("bot.list").length })
    const frame = async () => { h.app.render(); await Bun.sleep(5) }
    return { h, clock, push, count, frame, base: count() }
  }

  test("a burst of 50 pushes asks for no session list, and the list shows them", async () => {
    const { h, push, count, frame, base } = await live()
    for (let n = 0; n < 50; n++) push(`ses_other${String(n).padStart(2, "0")}`, { directory: "/far/away", title: `Far ${n}`, state: n % 2 ? "generating" : "idle" })
    await frame()
    expect(count().lists).toBe(base.lists)
    expect(sidebarText(h)).toContain("▾ away")
    expect(sidebarText(h)).toMatch(/Far \d+/)
  })

  test("a session no list holds may be a bot's new chat: one bot list per window, however many", async () => {
    const { clock, push, count, frame, base } = await live()
    for (let n = 0; n < 10; n++) push(`ses_new${String(n).padStart(2, "0")}`)
    await frame()
    // Inside the one-second window nothing goes out yet; once it passes there is one request for all ten.
    expect(count().bots).toBe(base.bots)
    clock.at += 1000
    await frame()
    await frame()
    expect(count().bots).toBe(base.bots + 1)
    // The ten are classified: pushing them again asks for nothing.
    for (let n = 0; n < 10; n++) push(`ses_new${String(n).padStart(2, "0")}`, { title: "again" })
    clock.at += 5000
    await frame()
    expect(count().bots).toBe(base.bots + 1)
    expect(count().lists).toBe(base.lists)
  })

  test("a push for a session of a listed bot moves the bot's state with no request", async () => {
    const { h, push, count, frame, base } = await live()
    push(h.ids.current, { state: "idle", title: "Chrome" })
    await frame()
    expect(side(h)[rowOf(h, "calm")]).toMatch(/◌ idle +\d+ \+ │$/)
    push(h.ids.current, { state: "waiting_approval", title: "Chrome" })
    await frame()
    expect(side(h)[rowOf(h, "calm")]).toMatch(/… waiting +\d+ \+ │$/)
    expect(count()).toEqual(base)
  })

  test("hidden, the sidebar does nothing but note it; shown again it asks once for both lists", async () => {
    const { h, clock, push, count, frame, base } = await live()
    h.size.width = 60
    await frame()
    for (let n = 0; n < 20; n++) push(`ses_hidden${String(n).padStart(2, "0")}`, { directory: "/far/away" })
    clock.at += 5 * MINUTE_MS
    await frame()
    expect(count()).toEqual(base)
    h.size.width = 120
    await frame()
    await frame()
    expect(count()).toEqual({ lists: base.lists + REFRESH, bots: base.bots + 1 })
    await frame()
    expect(count()).toEqual({ lists: base.lists + REFRESH, bots: base.bots + 1 })
  })

  test("the slow safety refresh runs only while the sidebar shows, at 60 s", async () => {
    const { h, clock, count, frame, base } = await live()
    clock.at += 59_000
    await frame()
    expect(count()).toEqual(base)
    clock.at += 1000
    await frame()
    await frame()
    expect(count()).toEqual({ lists: base.lists + REFRESH, bots: base.bots + 1 })
    // Hidden for ten minutes: nothing, even when frames draw.
    h.size.width = 60
    clock.at += 10 * MINUTE_MS
    await frame()
    await frame()
    expect(count()).toEqual({ lists: base.lists + REFRESH, bots: base.bots + 1 })
  })

  test("a reconnect asks for both lists whole", async () => {
    const { h, count, frame, base } = await live()
    h.app.onConnection("reconnecting")
    h.app.onConnection("connected")
    await frame()
    await frame()
    expect(count()).toEqual({ lists: base.lists + REFRESH, bots: base.bots + 1 })
  })

  test("a push that comes while a bot list is on its way still lands: the older answer does not bring back the state it replaced", async () => {
    const clock = { at: NOW }
    let hold = false
    let release: (() => void) | undefined
    let current = ""
    const working = () => ({ bots: [{ name: "calm", description: "A calm reviewer", identity: { shape: "circle", color: "success", origin: "mendcode" }, file: "/d/agents/calm.md", state: "working", projects: [{ directory: "/work/app", state: "working", sessions: [{ sessionId: current, title: "Chrome", status: "running", updatedAt: NOW }] }] }], external: [], problems: [] })
    const h = chatApp({ clock, height: 60, extra: (command) => command.type === "bot.list" && hold ? new Promise<CommandReply>((resolve) => { release = () => resolve(reply(working())) }) : undefined })
    current = h.ids.current
    await until(h, "Bots")
    await Bun.sleep(10)
    let gseq = 0
    const push = (sessionId: string, over: Record<string, unknown> = {}) => h.app.onGlobal({ type: "session.activity", gseq: ++gseq, at: clock.at, sessionId, directory: "/work/app", title: "Chrome", state: "idle", updatedAt: clock.at, ...over } as never)
    const frame = async () => { h.app.render(); await Bun.sleep(5) }
    // A session no list holds asks for the bot list; the answer is held back, and the bot's chat finishes meanwhile.
    hold = true
    push("ses_01M7C3T9P0JHRKM9")
    clock.at += 3000
    await frame()
    await frame()
    expect(release).toBeDefined()
    push(h.ids.current, { state: "idle" })
    release!()
    await Bun.sleep(10)
    await frame()
    expect(side(h)[rowOf(h, "calm")]).toMatch(/◌ idle +\d+ \+ │$/)
  })
})

describe("a chat deleted while the bot list is on its way", () => {
  test("the answer may still hold it: the list is asked again after it, so the deleted chat does not stay listed", async () => {
    const clock = { at: NOW }
    let hold = false
    let release: (() => void) | undefined
    const h = chatApp({ clock, height: 60, extra: (command) => command.type === "bot.list" && hold ? new Promise<CommandReply>((resolve) => { release = () => resolve(reply({ bots: [], external: [], problems: [] })) }) : undefined })
    await until(h, "Bots")
    await Bun.sleep(10)
    const frame = async () => { h.app.render(); await Bun.sleep(5) }
    hold = true
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: clock.at, sessionId: "ses_01M7C3T9P0JHRKM9", directory: "/work/app", title: "New", state: "idle", updatedAt: clock.at } as never)
    clock.at += 3000
    await frame()
    await frame()
    expect(release).toBeDefined()
    const asked = h.sentOf("bot.list").length
    h.app.onGlobal({ type: "session.removed", gseq: 2, at: clock.at, sessionId: h.ids.docs } as never)
    hold = false
    release!()
    await Bun.sleep(10)
    clock.at += 3000
    await frame()
    await frame()
    await Bun.sleep(30)
    await frame()
    expect(h.sentOf("bot.list").length).toBeGreaterThan(asked)
  })
})

describe("a folder used today stays after the opened folder moves on", () => {
  test("the new folder and its chat are still listed after the switch and after the refresh that follows it", async () => {
    const clock = { at: NOW }
    const x: SessionSummary = { sessionId: ids("session"), title: "Notes in X", directory: "/new/x", createdAt: NOW, updatedAt: NOW - 20 * MINUTE, lastSeq: 9, state: "idle", queued: 0 }
    // X is no git root; every other folder is. Six more recent folders fill the project cap.
    const crowd = ["a", "b", "c", "d", "e", "f"].map((name, index): SessionSummary => ({ sessionId: ids("session"), title: `${name} chat`, directory: `/p/${name}`, createdAt: NOW, updatedAt: NOW - (index + 1) * MINUTE, lastSeq: 9, state: "idle", queued: 0 }))
    const h = chatApp({ clock, height: 60, more: [x, ...crowd], inspect: async (directory) => ({ git: directory !== "/new/x" }) })
    await until(h, "Bots")
    await Bun.sleep(20)
    h.app.render()
    // The owner's step: switch from the sidebar to a session in another folder, then wait past the refresh interval.
    await h.type("\x1b[D")
    for (let turn = 0; turn < 40 && h.app.sessionId !== h.ids.docs; turn++) {
      h.app.render()
      if (h.text().some((row) => /^ › .*Docs pass/.test(row.slice(0, SIDEBAR_WIDTH)))) { await h.type("\r"); break }
      await h.type("\x1b[B")
    }
    expect(h.app.sessionId).toBe(h.ids.docs)
    for (const wait of [1000, 40_000, 70_000]) {
      clock.at += wait
      for (let turn = 0; turn < 4; turn++) { h.app.render(); await Bun.sleep(5) }
      expect(sidebarText(h)).toContain("▾ x")
      expect(sidebarText(h)).toContain("Notes in X")
    }
    expect(h.sentOf("session.list").length).toBeGreaterThan(1)
  })
})

describe("all projects", () => {
  test("auto (the default) lists every project with bots on, and an explicit folder keeps the opened one only", async () => {
    const auto = chatApp()
    await until(auto, "▾ api")
    expect(auto.sentOf("session.list").some((command) => (command as { directory?: string }).directory === undefined)).toBe(true)
    const folder = chatApp({ profile: { sidebarProjects: "folder" } })
    await until(folder, "calm")
    expect(sidebarText(folder)).not.toContain("▾ api")
  })

  test("every folder is an open group; Space and a click on the arrow fold a group, and a folded one says how many of its sessions work or wait", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false })
    await until(h, "▾ api")
    expect(sidebarText(h)).toContain("▾ app")
    expect(sidebarText(h)).toContain("Other project")
    expect(h.sentOf("session.list").some((command) => (command as { directory?: string }).directory === undefined)).toBe(true)
    const glyph = side(h)[rowOf(h, "▾ api")]!.indexOf("▾")
    await steady(h)
    await h.type(click(glyph, rowOf(h, "▾ api")))
    expect(sidebarText(h)).toContain("▸ api")
    expect(sidebarText(h)).not.toContain("Other project")
    expect(side(h)[rowOf(h, "▸ api")]).toMatch(/▸ api +1 active 2 \+ │$/)
    await h.type(click(glyph, rowOf(h, "▸ api")))
    expect(sidebarText(h)).toContain("Other project")
    // A click on the group's name folds it too, and starts no chat: only the `+` that ends the row does.
    await h.type(click(glyph + 3, rowOf(h, "▾ api")))
    expect(sidebarText(h)).toContain("▸ api")
    expect(h.sentOf("session.create")).toHaveLength(0)
    await h.type(click(glyph + 3, rowOf(h, "▸ api")))
    expect(sidebarText(h)).toContain("Other project")
    // The keyboard: focus the list on the open session, go to the api group, Space folds it and Enter opens it again.
    await h.type("\x1b[D")
    for (let turn = 0; turn < 12 && !/^ › /.test(side(h)[rowOf(h, "▾ api")]!); turn++) await h.type("\x1b[B")
    expect(side(h)[rowOf(h, "api")]).toMatch(/^ › /)
    await h.type(" ")
    expect(sidebarText(h)).toContain("▸ api")
    expect(sidebarText(h)).not.toContain("Other project")
    await h.type("\r")
    expect(sidebarText(h)).toContain("▾ api")
    expect(sidebarText(h)).toContain("Other project")
    expect(h.sentOf("session.create")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.current)
  })

  test("a new chat in a project: `n` on its row, or a click on the `+` that ends it", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false })
    await until(h, "▾ api")
    await steady(h)
    const row = side(h)[rowOf(h, "▾ api")]!
    expect(row).toMatch(/ \+ │$/)
    await h.type(click(row.lastIndexOf("+"), rowOf(h, "▾ api")))
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/other/api", title: "", reuseEmpty: true })
    expect(h.app.sessionId).toBe(h.ids.created)
    // `n` on one of the project's sessions starts the chat in that session's folder.
    await h.type("\x1b[D")
    for (let turn = 0; turn < 12 && !/^ › /.test(side(h)[rowOf(h, "Client reconnect")]!); turn++) await h.type("\x1b[B")
    await h.type("n")
    expect(h.sentOf("session.create")).toHaveLength(2)
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/work/app", reuseEmpty: true })
  })

  test("the preview: sidebarPreviewCount sessions and a more row that Enter and a click expand and collapse, in memory only", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all", sidebarPreviewCount: 1 }, bots: false })
    await until(h, "▾ api")
    expect(sidebarText(h)).toContain("Chrome")
    expect(sidebarText(h)).not.toContain("Client reconnect")
    // Groups rank by activity, not by which one is open: the open project's more row is the one under Chrome.
    const appMore = (needle: string) => side(h).findIndex((row, index) => index > rowOf(h, "Chrome") && row.includes(needle))
    expect(side(h)[appMore("more")]).toMatch(/\+ 1 more +│$/)
    // The keyboard: focus the list (on Chrome), one down is the more row.
    await h.type("\x1b[D")
    await h.type("\x1b[B")
    expect(side(h)[appMore("more")]).toMatch(/^ › /)
    await h.type("\r")
    expect(sidebarText(h)).toContain("Client reconnect")
    // The cursor lands on the first row that appeared.
    expect(side(h)[rowOf(h, "Client reconnect")]).toMatch(/^ › /)
    expect(h.app.sessionId).toBe(h.ids.current)
    // The mouse folds it back.
    await h.type(click(8, rowOf(h, "show less")))
    expect(sidebarText(h)).not.toContain("Client reconnect")
    await h.type(click(8, appMore("+ 1 more")))
    expect(sidebarText(h)).toContain("Client reconnect")
    expect(h.app.sessionId).toBe(h.ids.current)
  })

  test("a click on a session of another folder opens it", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false })
    await until(h, "Other project")
    await steady(h)
    await h.type(click(8, rowOf(h, "Other project")))
    expect(h.app.sessionId).toBe(h.ids.elsewhere)
  })

  test("a click on a line whose row changed a moment ago is dropped; once the list has stood still it goes through", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false })
    await until(h, "Other project")
    await steady(h)
    const line = rowOf(h, "Docs pass")
    // A session appears in the project from another terminal: every row below slides down one line under the pointer.
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: h.clock.at, sessionId: "ses_01M7C3T9P0JHRKM9", directory: "/other/api", title: "Arrived", state: "idle", updatedAt: h.clock.at + MINUTE } as never)
    h.app.render()
    expect(rowOf(h, "Docs pass")).not.toBe(line)
    await h.type(click(8, line))
    expect(h.app.sessionId).toBe(h.ids.current)
    await steady(h)
    await h.type(click(8, rowOf(h, "Docs pass")))
    expect(h.app.sessionId).toBe(h.ids.docs)
  })
})

describe("a list that holds still under the hand", () => {
  const arrive = (h: App, title: string) => h.app.onGlobal({ type: "session.activity", gseq: Math.floor(h.clock.at), at: h.clock.at, sessionId: `ses_01M7C3T9P0JHRK${title.slice(0, 2).toUpperCase()}`, directory: "/other/api", title, state: "idle", createdAt: h.clock.at, updatedAt: h.clock.at } as never)
  const move = (col: number, row: number) => `\x1b[<35;${col + 1};${row + 1}M`

  test("while the list has the keyboard no row comes or goes; `r` lets it catch up", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false, height: 30 })
    await until(h, "Other project")
    await h.type("\x1b[D")
    // Each row keeps its line; what a row says stays live (the project's count already includes the newcomer).
    const places = () => side(h).slice(2).map((row) => row.replace(/^ [›▌] /, "   ").replace(/\d+ \+ │$/, "+ │"))
    const before = places()
    arrive(h, "MMnew one")
    h.clock.at += 500
    h.app.render()
    expect(sidebarText(h)).not.toContain("MMnew one")
    expect(places()).toEqual(before)
    expect(side(h)[rowOf(h, "▾ api")]).toMatch(/▾ api +3 \+ │$/)
    await h.type("r")
    expect(sidebarText(h)).toContain("MMnew one")
  })

  test("the pointer over the list holds it too, and it catches up by itself a moment after the pointer leaves", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false, height: 30 })
    await until(h, "Other project")
    await h.app.onKey(move(8, rowOf(h, "Docs pass")))
    h.app.render()
    arrive(h, "PPnew one")
    h.clock.at += 500
    h.app.render()
    expect(sidebarText(h)).not.toContain("PPnew one")
    // The row under the pointer is the one it was: the click opens it.
    steady(h)
    await h.type(click(8, rowOf(h, "Docs pass")))
    expect(h.app.sessionId).toBe(h.ids.docs)
    await h.app.onKey(move(80, 8))
    h.clock.at += 1000
    h.app.render()
    expect(sidebarText(h)).not.toContain("PPnew one")
    h.clock.at += 1500
    h.app.render()
    expect(sidebarText(h)).toContain("PPnew one")
  })

  test("a reply or a working session never moves a row: only what you send does", async () => {
    const h = chatApp({ profile: { sidebarProjects: "all" }, bots: false, height: 30 })
    await until(h, "Other project")
    const order = () => ["Chrome", "Client reconnect"].map((title) => rowOf(h, title))
    const first = order()
    expect(first[0]).toBeLessThan(first[1]!)
    // The older session works and answers: its activity is the newest of the project now.
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: h.clock.at, sessionId: h.ids.second, directory: "/work/app", title: "Client reconnect", state: "generating", updatedAt: h.clock.at + 5 * MINUTE } as never)
    h.clock.at += 5000
    h.app.render()
    expect(order()).toEqual(first)
  })
})

describe("what a bot of another app is doing there", () => {
  const ada = { origin: "hermes", id: "ada", name: "Ada", state: "working", chat: "acp:hermes-ada", app: "Hermes", identity: { origin: "hermes" }, activity: [{ id: "run-1", title: "Flash the board", source: "telegram", startedAt: NOW - 10 * MINUTE, activeAt: NOW - MINUTE }] }
  const bots = { bots: [], external: [ada], problems: [] }
  const messages = { messages: [{ role: "user", text: "Flash the board", at: NOW - 10 * MINUTE }, { role: "tool", tool: "terminal", text: "ok" }, { role: "assistant", text: "Flashed and verified." }], more: false }
  async function onRun(h: App) {
    await until(h, "Flash the board")
    await h.type("\x1b[D")
    for (let turn = 0; turn < 20 && !/^ › .*Flash the board/.test(side(h)[rowOf(h, "Flash the board")]!); turn++) await h.type("\x1b[B")
    expect(side(h)[rowOf(h, "Flash the board")]).toMatch(/^ › /)
  }

  test("a working bot lists its sessions there; Enter on one shows its messages to read, and nothing is made in MendCode", async () => {
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply(bots) : command.type === "bot.activity" ? reply(messages) : undefined })
    await onRun(h)
    expect(side(h)[rowOf(h, "Flash the board")]).toMatch(/Flash the board +1m │$/)
    expect(side(h).at(-1)).toContain("↵ read")
    await h.type("\r")
    for (let turn = 0; turn < 40 && !h.text().join("\n").includes("Flashed and verified."); turn++) { await Bun.sleep(5); h.app.render() }
    expect(h.app.page).toBe("text")
    const page = h.text().join("\n")
    for (const needle of ["Ada in Hermes", "read-only", "started by telegram", "Asked", "Flash the board", "terminal: ok", "Answered", "Flashed and verified."]) expect(page).toContain(needle)
    expect(h.sentOf("bot.activity").at(-1)).toMatchObject({ origin: "hermes", bot: "ada", session: "run-1" })
    expect(h.sentOf("session.create")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.current)
    await h.type("\x1b")
    expect(h.app.page).toBe("chat")
  })

  test("an idle bot lists the newest chats it finished in its own app, and Enter reads one", async () => {
    const chief = { origin: "hermes", id: "default", name: "Chief", state: "idle", chat: "acp:hermes-default", app: "Hermes", identity: { origin: "hermes" }, recent: [{ id: "done-1", title: "Wiring notes", source: "desktop", startedAt: NOW - 61 * MINUTE, activeAt: NOW - 60 * MINUTE }] }
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply({ bots: [], external: [chief], problems: [] }) : command.type === "bot.activity" ? reply(messages) : undefined })
    await until(h, "Wiring notes")
    expect(side(h)[rowOf(h, "Wiring notes")]).toMatch(/· Wiring notes +1h/)
    await h.type("\x1b[D")
    for (let turn = 0; turn < 20 && !/^ › .*Wiring notes/.test(side(h)[rowOf(h, "Wiring notes")]!); turn++) await h.type("\x1b[B")
    await h.type("\r")
    for (let turn = 0; turn < 40 && !h.text().join("\n").includes("Flashed and verified."); turn++) { await Bun.sleep(5); h.app.render() }
    expect(h.sentOf("bot.activity").at(-1)).toMatchObject({ origin: "hermes", bot: "default", session: "done-1" })
    expect(h.sentOf("session.create")).toHaveLength(0)
  })

  test("when the app will not give the messages the page says so and keeps what the list knew", async () => {
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply(bots) : command.type === "bot.activity" ? { ok: false, error: { code: "failed", message: "[HERMES]: Hermes is not running" } } as never : undefined })
    await onRun(h)
    await h.type("\r")
    for (let turn = 0; turn < 40 && !h.text().join("\n").includes("Messages not read"); turn++) { await Bun.sleep(5); h.app.render() }
    const page = h.text().join("\n")
    for (const needle of ["Flash the board", "started by telegram", "Messages not read", "Hermes is not running"]) expect(page).toContain(needle)
    expect(page).not.toContain("[HERMES]")
    expect(h.sentOf("session.create")).toHaveLength(0)
  })

  test("Enter or a click on the bot's own row makes no empty session: it folds; `n` asks for the folder", async () => {
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply(bots) : undefined })
    await until(h, "Ada")
    steady(h)
    await h.type(click(8, rowOf(h, "Ada")))
    await h.type("\x1b[D")
    for (let turn = 0; turn < 20 && !/^ › .*Ada/.test(side(h)[rowOf(h, "Ada")]!); turn++) await h.type("\x1b[A")
    await h.type("\r")
    expect(h.sentOf("session.create")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.current)
    await h.type("n")
    for (let turn = 0; turn < 40 && !screenText(h).includes("Chat with Ada"); turn++) { await Bun.sleep(5); h.app.render() }
    expect(screenText(h)).toContain("Chat with Ada")
    expect(h.sentOf("session.create")).toHaveLength(0)
  })
})

describe("the bot card", () => {
  /** ← takes the list, `b` goes to the first bot. */
  async function onBot(h: App) {
    await until(h, "Bots")
    await h.type("\x1b[D")
    await h.type("b")
    h.app.render()
  }
  /** `n` on the bot's row asks for the folder, the open one on top; Enter takes it. */
  async function chatWithBot(h: App) {
    await h.type("n")
    for (let turn = 0; turn < 40 && !screenText(h).includes("Chat with"); turn++) { await Bun.sleep(5); h.app.render() }
    await h.type("\r")
  }

  test("o on a bot opens its page, shown in the hint: identity, origin, description, model, permission, chats by folder", async () => {
    const h = chatApp()
    await onBot(h)
    expect(sidebarText(h)).toContain("↵ fold n chat o page")
    await h.type("o")
    expect(h.app.page).toBe("bot")
    h.app.render()
    const page = h.text().join("\n")
    for (const needle of ["Bot · calm", "calm", "mendcode", "A calm reviewer", "gpt-6-luna", "smart", "/work/app", "/other/api", "Chrome", "Docs pass", "New chat", "Edit", "Memory"]) expect(page).toContain(needle)
    await h.type("\x1b")
    expect(h.app.page).toBe("chat")
  })

  test("Enter or a click on a bot only folds and opens its chats: no chat is started and no session is made", async () => {
    const h = chatApp({ height: 40 })
    await onBot(h)
    expect(sidebarText(h)).toContain("Docs pass")
    await h.type("\r")
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(sidebarText(h)).not.toContain("Docs pass")
    await h.type("\r")
    expect(sidebarText(h)).toContain("Docs pass")
    await steady(h)
    await h.type(click(8, rowOf(h, "calm")))
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(h.sentOf("session.create")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.current)
  })

  test("`n` on a bot asks where, the open folder on top: Enter opens a blank chat with it selected, no agent set and no row listed until the first message", async () => {
    const h = chatApp({ height: 40 })
    await onBot(h)
    await h.type("n")
    for (let turn = 0; turn < 40 && !screenText(h).includes("Chat with"); turn++) { await Bun.sleep(5); h.app.render() }
    expect(screenText(h)).toContain("Chat with calm")
    expect(screenText(h)).toMatch(/› ▪ +app +\/work\/app +open/)
    expect(screenText(h)).toContain("api")
    expect(h.sentOf("session.create")).toHaveLength(0)
    await h.type("\r")
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/work/app", reuseEmpty: true })
    expect(h.sentOf("session.create").at(-1)).not.toHaveProperty("agent")
    expect(h.sentOf("session.agent.set")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.created)
    expect(h.app.page).toBe("chat")
    h.app.render()
    expect(h.text().join("\n")).not.toContain("Untitled")
  })

  test("a chat with a bot in another folder: the `+` that ends its row, a typed name, Enter", async () => {
    const h = chatApp({ height: 40 })
    await until(h, "Bots")
    await steady(h)
    const row = side(h)[rowOf(h, "calm")]!
    await h.type(click(row.lastIndexOf("+"), rowOf(h, "calm")))
    for (let turn = 0; turn < 40 && !screenText(h).includes("Chat with"); turn++) { await Bun.sleep(5); h.app.render() }
    await h.type("api")
    expect(screenText(h)).toMatch(/› ▪ +api/)
    await h.type("\r")
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/other/api", reuseEmpty: true })
    expect(h.app.sessionId).toBe(h.ids.created)
    await h.type("hello there\r")
    expect(h.sentOf("session.agent.set").at(-1)).toMatchObject({ sessionId: h.ids.created, agent: "calm" })
    // Esc in the picker starts nothing and gives the list back.
    await h.type("\x1b[D")
    await h.type("N")
    for (let turn = 0; turn < 40 && !screenText(h).includes("Go to"); turn++) { await Bun.sleep(5); h.app.render() }
    await h.type("\x1b")
    expect(sidebarText(h)).toContain("Bots")
    expect(h.sentOf("session.create")).toHaveLength(1)
  })

  describe("a bot's chat wears the bot's colour", () => {
    const rowWith = (h: App, needle: string) => h.frames.at(-1)!.find((line) => line.map((span) => span.text).join("").includes(needle))
    const borders = (h: App) => h.frames.at(-1)!.filter((line) => line.some((span) => /^─+$/.test(span.text.trim()) && span.text.length > 20))

    test("in a bot's chat, even a blank one, the prompt rules and the lead glyph take the bot's colour and the footer names the bot", async () => {
      const h = chatApp({ height: 30, extra: (command) => command.type === "agents.list" ? { ok: true, result: { directory: "/work/app", current: "build", agents: [{ name: "calm", mode: "primary", model: "claude-sonnet", source: "user" }], problems: [] } } as never : undefined })
      await until(h, "Bots")
      h.app.render()
      // The open chat (Chrome) is calm's.
      expect(borders(h).length).toBeGreaterThan(0)
      for (const line of borders(h)) expect(line.find((span) => /─/.test(span.text))?.fg).toBe("success")
      await onBot(h)
      await chatWithBot(h)
      for (let turn = 0; turn < 40 && h.app.sessionId !== h.ids.created; turn++) await Bun.sleep(5)
      await Bun.sleep(20)
      h.app.render()
      expect(rowWith(h, "❭")?.find((span) => span.text.includes("❭"))).toMatchObject({ fg: "success", bold: true })
      for (const line of borders(h)) expect(line.find((span) => /─/.test(span.text))?.fg).toBe("success")
      const footer = h.text().at(-1)!
      expect(footer).toContain("● calm · Sonnet")
    })

    test("a plain session keeps the prompt as it was", async () => {
      const h = chatApp({ height: 30 })
      await until(h, "Other project")
      await steady(h)
      await h.type(click(8, rowOf(h, "Other project")))
      expect(h.app.sessionId).toBe(h.ids.elsewhere)
      h.app.render()
      expect(borders(h).length).toBeGreaterThan(0)
      for (const line of borders(h)) expect(line.find((span) => /─/.test(span.text))?.fg).toBe("primary")
      expect(rowWith(h, "❭")?.find((span) => span.text.includes("❭"))?.fg).toBe("muted")
    })
  })

  test("a bot's blank chat names the bot's own model under the prompt, not the session's default", async () => {
    const h = chatApp({ height: 30, extra: (command) => command.type === "agents.list" ? { ok: true, result: { directory: "/work/app", current: "build", agents: [{ name: "calm", mode: "primary", model: "claude-sonnet", source: "user" }], problems: [] } } as never : undefined })
    await onBot(h)
    await chatWithBot(h)
    for (let turn = 0; turn < 40 && h.app.page !== "chat"; turn++) await Bun.sleep(5)
    await Bun.sleep(20)
    h.app.render()
    const footer = h.text().at(-1)!
    expect(footer).toContain("● calm · Sonnet")
    expect(footer).not.toContain("GPT-6-Luna")
  })

  test("a chat with a bot that reuses the blank chat already open names the bot's model under the prompt", async () => {
    let h!: App
    h = chatApp({ height: 30, extra: (command) => command.type === "session.create" ? { ok: true, result: { sessionId: h.ids.current } } as never : command.type === "models.list" ? { ok: true, result: { engine: "codex", selectable: false, models: [], defaults: { model: "gpt-6.1-terra" }, effective: { model: "gpt-6.1-terra" }, roles: {} } } as never : undefined })
    await until(h, "Bots")
    await Bun.sleep(20)
    h.app.render()
    expect(h.text().at(-1)!.toLowerCase()).toContain("terra")
    await onBot(h)
    await chatWithBot(h)
    for (let turn = 0; turn < 40 && !h.sentOf("session.create").length; turn++) await Bun.sleep(5)
    await Bun.sleep(20)
    h.app.render()
    const footer = h.text().at(-1)!.toLowerCase()
    expect(footer).toContain("luna")
    expect(footer).not.toContain("terra")
  })

  test("/new on the blank chat a bot opened is a plain chat: the first message does not give it the bot", async () => {
    let h!: App
    h = chatApp({ height: 30, extra: (command) => command.type === "session.create" ? { ok: true, result: { sessionId: h.ids.current } } as never : undefined })
    await onBot(h)
    await chatWithBot(h)
    for (let turn = 0; turn < 40 && !h.sentOf("session.create").length; turn++) await Bun.sleep(5)
    await h.type("/new\r")
    for (let turn = 0; turn < 40 && !screenText(h).includes("RECENT"); turn++) { await Bun.sleep(5); h.app.render() }
    await h.type("\r")
    for (let turn = 0; turn < 40 && h.sentOf("session.create").length < 2; turn++) await Bun.sleep(5)
    await Bun.sleep(20)
    await h.type("plain question\r")
    expect(h.sentOf("user.submit").at(-1)).toMatchObject({ sessionId: h.ids.current, text: "plain question" })
    expect(h.sentOf("session.agent.set")).toHaveLength(0)
  })

  test("/new on the blank chat a bot opened also drops the bot's name and accent from the open chat", async () => {
    let h!: App
    const agents = { directory: "/work/app", current: "build", agents: [{ name: "build", mode: "primary", source: "builtin" }, { name: "calm", mode: "primary", model: "claude-sonnet", source: "user", bot: { shape: "square", color: "success", origin: "mendcode" } }], problems: [] }
    // The bot list does not know this chat: only what the app itself holds makes it the bot's.
    const bots = { bots: [{ name: "calm", description: "", identity: { shape: "circle", color: "success", origin: "mendcode" }, model: "claude-sonnet", file: "/d/agents/calm.md", state: "idle", projects: [] }], external: [], problems: [] }
    // Enter on the bot switches to the new blank chat (the harness answers session.create with it, `/new` reuses it), which loads its agent report.
    h = chatApp({ height: 30, extra: (command) => command.type === "agents.list" ? { ok: true, result: agents } as never : command.type === "bot.list" ? reply(bots) : undefined })
    await onBot(h)
    await chatWithBot(h)
    for (let turn = 0; turn < 40 && !h.sentOf("session.create").length; turn++) await Bun.sleep(5)
    for (let turn = 0; turn < 40 && !h.text().at(-1)!.includes("calm"); turn++) { await Bun.sleep(5); h.app.render() }
    expect(h.text().at(-1)!).toContain("calm")
    await h.type("/new\r")
    for (let turn = 0; turn < 40 && !screenText(h).includes("RECENT"); turn++) { await Bun.sleep(5); h.app.render() }
    await h.type("\r")
    for (let turn = 0; turn < 40 && h.sentOf("session.create").length < 2; turn++) await Bun.sleep(5)
    for (let turn = 0; turn < 40; turn++) { await Bun.sleep(5); h.app.render() }
    expect(h.text().at(-1)!).not.toContain("calm")
  })

  test("a chat that already runs as a bot names the bot's model under the prompt, even when the models answer gives the default", async () => {
    const h = chatApp({ height: 30, extra: (command) => command.type === "agents.list" ? { ok: true, result: { directory: "/work/app", current: "calm", agents: [{ name: "calm", mode: "primary", model: "claude-sonnet", source: "user", bot: { shape: "square", color: "success", origin: "mendcode" } }], problems: [] } } as never : undefined })
    await until(h, "Bots")
    for (let turn = 0; turn < 40 && !h.text().at(-1)!.includes("Sonnet"); turn++) { await Bun.sleep(5); h.app.render() }
    const footer = h.text().at(-1)!
    expect(footer).toContain("Sonnet")
    expect(footer).not.toContain("GPT-6-Luna")
  })

  test("a chat that already runs as a bot keeps the bot's variant in the status row", async () => {
    const h = chatApp({ height: 30, profile: { statusRight: "variant" }, extra: (command) => command.type === "agents.list" ? { ok: true, result: { directory: "/work/app", current: "calm", agents: [{ name: "calm", mode: "primary", model: "claude-sonnet", variant: "zenith", source: "user", bot: { shape: "square", color: "success", origin: "mendcode" } }], problems: [] } } as never : command.type === "models.list" ? { ok: true, result: { engine: "codex", selectable: false, models: [], defaults: { model: "gpt-6-luna" }, effective: { model: "claude-sonnet", variant: "zenith" }, roles: {} } } as never : undefined })
    await until(h, "Bots")
    for (let turn = 0; turn < 40 && !h.text().join("\n").includes("zenith"); turn++) { await Bun.sleep(5); h.app.render() }
    expect(h.text().join("\n")).toContain("zenith")
  })

  describe("the model row of a chat that runs as a bot", () => {
    const opus = { id: "claude-opus", name: "Claude Opus", efforts: ["low", "medium", "high"], engine: "claude", defaultEffort: "medium" }
    const open = async (report: Record<string, unknown>, bot: Record<string, unknown> = {}) => {
      const h = chatApp({ height: 30, profile: { statusRight: "model,reasoning" }, extra: (command) => command.type === "agents.list" ? { ok: true, result: { directory: "/work/app", current: "calm", agents: [{ name: "calm", mode: "primary", model: "claude-opus", source: "user", bot: { shape: "square", color: "success", origin: "mendcode" }, ...bot }], problems: [] } } as never : command.type === "models.list" ? { ok: true, result: { engine: "mixed", selectable: true, models: [opus, { id: "gpt-6.3-astra", name: "GPT-6.3-Astra", efforts: ["medium", "high"] }], defaults: { model: "gpt-6-luna" }, roles: {}, ...report } } as never : undefined })
      await until(h, "Bots")
      await Bun.sleep(30)
      h.app.render()
      return h.text().join("\n")
    }

    test("a model picked in the chat stays on the row, not the bot's own", async () => {
      const picked = { model: "gpt-6.3-astra", effort: "high" }
      const text = await open({ session: picked, effective: picked })
      expect(text).toContain("Astra")
      expect(text).toContain("high")
      expect(text).not.toContain("Opus")
    })

    test("a bot without an effort shows the model's default one, and its own when it names one", async () => {
      const text = await open({ effective: { model: "claude-opus" } })
      expect(text).toContain("Opus")
      expect(text).toContain("medium")
      expect(await open({ effective: { model: "claude-opus" } }, { effort: "low" })).toContain("low")
    })
  })

  test("the first message of a bot's new chat gives the session the bot's agent, before the message goes", async () => {
    const h = chatApp()
    await onBot(h)
    await chatWithBot(h)
    await h.type("hello bot\r")
    const order = h.sent.map((command) => command.type)
    expect(h.sentOf("session.agent.set").at(-1)).toMatchObject({ sessionId: h.ids.created, agent: "calm" })
    expect(h.sentOf("user.submit").at(-1)).toMatchObject({ sessionId: h.ids.created, text: "hello bot" })
    expect(order.lastIndexOf("session.agent.set")).toBeLessThan(order.lastIndexOf("user.submit"))
    await h.type("second\r")
    expect(h.sentOf("session.agent.set")).toHaveLength(1)
  })

  test("opening another chat while the bot is being assigned leaves that message in its own chat", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const h = chatApp({ height: 30, extra: (command) => command.type === "session.agent.set" ? held.then(() => ({ ok: true, result: {} }) as never) as never : undefined })
    await onBot(h)
    await chatWithBot(h)
    expect(h.app.sessionId).toBe(h.ids.created)
    const sending = h.app.onInput("hello bot\r")
    for (let turn = 0; turn < 40 && !h.sentOf("session.agent.set").length; turn++) await Bun.sleep(5)
    h.app.render()
    await h.type(click(6, rowOf(h, "Client reconnect")))
    expect(h.app.sessionId).toBe(h.ids.second)
    release()
    await sending
    await Bun.sleep(10)
    expect(h.sentOf("user.submit").every((command) => (command as { sessionId: string }).sessionId === h.ids.created)).toBe(true)
    expect(h.sentOf("user.submit")).toHaveLength(1)
  })

  test("a new bot chat stays under Bots without a duplicate in Projects", async () => {
    const h = chatApp({ height: 60 })
    await onBot(h)
    // Fold calm's chats first: starting a chat does not open them again.
    await h.type(" ")
    expect(sidebarText(h)).toContain("▸ ● calm")
    await chatWithBot(h)
    await h.type("hello bot\r")
    // The daemon pushes the new session as an ordinary summary (no agent in it).
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: NOW, sessionId: h.ids.created, directory: "/work/app", title: "hello bot", state: "generating", updatedAt: NOW } as never)
    h.app.render()
    expect(sidebarText(h)).not.toContain("hello bot")
    // The folded row holds the open chat (its bar) and says the bot works.
    expect(side(h)[rowOf(h, "▸ ● calm")]).toMatch(/^ ▌ ▸ ● calm +● working +\d+ \+ │$/)
    expect(side(h)[rowOf(h, "▾ app")]).toMatch(/▾ app +1 \+ │$/)
    // Opened by hand, the chat is there, once, under the bot.
    await h.type("\x1b[D")
    await h.type("b")
    await h.type(" ")
    const text = sidebarText(h)
    expect(text).toContain("▾ ● calm")
    expect(text.indexOf("hello bot")).toBeGreaterThan(text.indexOf("Bots"))
    expect(text.indexOf("hello bot")).toBeLessThan(text.indexOf("Projects"))
    expect(text.match(/hello bot/g)).toHaveLength(1)
  })

  test("a bot chat stays in the list under Projects once the bots flag is turned off", async () => {
    const h = chatApp({ height: 60, profile: { sidebarProjects: "all" } })
    await onBot(h)
    await chatWithBot(h)
    await h.type("hello bot\r")
    h.app.onGlobal({ type: "session.activity", gseq: 1, at: NOW, sessionId: h.ids.created, directory: "/work/app", title: "hello bot", state: "generating", updatedAt: NOW } as never)
    h.app.applySettings({})
    h.app.render()
    const text = sidebarText(h)
    expect(text).not.toContain("Bots")
    expect(text).toContain("hello bot")
  })

  test("a click anywhere on a bot's row folds and opens its chats, and starts no chat", async () => {
    const h = chatApp({ height: 40 })
    // A MendCode bot's chats start open; a click on the arrow folds them, another opens them.
    await until(h, "▾ ● calm")
    expect(sidebarText(h)).toContain("Docs pass")
    const glyph = side(h)[rowOf(h, "▾ ● calm")]!.indexOf("▾")
    await steady(h)
    await h.type(click(glyph, rowOf(h, "▾ ● calm")))
    h.app.render()
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(sidebarText(h)).not.toContain("Docs pass")
    await h.type(click(glyph, rowOf(h, "▸ ● calm")))
    h.app.render()
    expect(sidebarText(h)).toContain("Docs pass")
    expect(h.sentOf("session.create")).toHaveLength(0)
    await h.type(click(glyph + 3, rowOf(h, "▾ ● calm")))
    h.app.render()
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(h.sentOf("session.create")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.current)
  })

  test("Space or Enter on a bot folds its chats, with no row between them and the bot; `n` asks where to chat with it", async () => {
    const h = chatApp({ height: 40 })
    await onBot(h)
    await h.type(" ")
    h.app.render()
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(sidebarText(h)).not.toContain("Docs pass")
    await h.type(" ")
    h.app.render()
    expect(sidebarText(h)).toContain("Docs pass")
    expect(rowOf(h, "Chrome")).toBe(rowOf(h, "calm") + 1)
    await h.type("\r")
    expect(sidebarText(h)).toContain("▸ ● calm")
    expect(h.sentOf("session.create")).toHaveLength(0)
    await h.type("\r")
    expect(sidebarText(h)).toContain("Docs pass")
    await chatWithBot(h)
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/work/app", reuseEmpty: true })
    expect(h.app.sessionId).toBe(h.ids.created)
  })

  test("x x goes down a bot's older chats that no session list holds, as down any other", async () => {
    const [one, two] = [ids("session"), ids("session")]
    const chats = [{ sessionId: one, title: "Old far chat", status: "idle", updatedAt: NOW - 1 }, { sessionId: two, title: "Older far chat", status: "idle", updatedAt: NOW - 2 }]
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply({ bots: [{ name: "calm", identity: { origin: "mendcode" }, file: "/d/agents/calm.md", state: "idle", projects: [{ directory: "/far/away", state: "idle", sessions: chats }] }], external: [], problems: [] })
      : command.type === "session.place" ? reply({ moved: command.items.map((item) => ({ sessionId: item.sessionId, place: "list" })), working: 0, waiting: 0 }) : undefined })
    await until(h, "Older far chat")
    await h.app.onKey("\x1b[D")
    for (let turn = 0; turn < 20 && !/^ › .*Old far chat/.test(side(h)[rowOf(h, "Old far chat")]!); turn++) await h.type("\x1b[A")
    await Promise.all([h.app.onKey("x"), h.app.onKey("x")])
    expect(h.sentOf("session.place").map((command) => (command as { items: Array<{ sessionId: string }> }).items[0]!.sessionId)).toEqual([one, two])
  })

  test("/bot open <name> opens the page from a chat, and without a name the open chat's bot", async () => {
    const h = chatApp()
    await until(h, "Bots")
    await h.type("/bot open calm\r")
    expect(h.app.page).toBe("bot")
    await h.type("\x1b")
    expect(h.app.page).toBe("chat")
  })

  async function card() {
    const h = chatApp()
    await onBot(h)
    await h.type("o")
    expect(h.app.page).toBe("bot")
    return h
  }

  test("Enter on one of its sessions opens that session", async () => {
    const h = await card()
    const lines = () => h.text()
    // Rows: actions first, then the sessions; move to the Docs pass row.
    for (let turn = 0; turn < 12 && !lines().some((row) => /›.*Docs pass/.test(row)); turn++) await h.type("\x1b[B")
    await h.type("\r")
    expect(h.app.sessionId).toBe(h.ids.docs)
    expect(h.app.page).toBe("chat")
  })

  test("New chat in a folder opens a blank chat there and gives it the bot on the first message", async () => {
    const h = await card()
    await h.type("n")
    expect(h.text().join("\n")).toContain("Folder for a new chat")
    // The folders the bot works in come first; pick /other/api.
    for (let turn = 0; turn < 8 && !h.text().some((row) => /›.*\/other\/api/.test(row)); turn++) await h.type("\x1b[B")
    await h.type("\r")
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ directory: "/other/api", reuseEmpty: true })
    expect(h.sentOf("session.agent.set")).toHaveLength(0)
    expect(h.app.sessionId).toBe(h.ids.created)
    expect(h.app.page).toBe("chat")
    await h.type("hi\r")
    expect(h.sentOf("session.agent.set").at(-1)).toMatchObject({ sessionId: h.ids.created, agent: "calm" })
  })

  test("e edits through /bot edit and m shows the memory", async () => {
    const h = chatApp({ extra: (command) => command.type === "bot.memory" ? reply({ global: "- likes short answers", project: "" }) : command.type === "bot.file" ? reply({ file: "/d/agents/calm.md", text: "x", saved: false }) : undefined })
    await until(h, "Bots")
    await h.type("/bot open calm\r")
    await h.type("m")
    expect(h.sentOf("bot.memory").at(-1)).toMatchObject({ name: "calm" })
    expect(h.text().join("\n")).toContain("likes short answers")
    // Esc from the memory text goes back to the bot's page.
    await h.type("\x1b")
    expect(h.app.page).toBe("bot")
    await h.type("e")
    expect(h.sentOf("bot.file").at(-1)).toMatchObject({ name: "calm" })
  })
})

describe("layouts and widths", () => {
  test("icons only is a narrow column and gives the chat the rest", async () => {
    const h = chatApp({ profile: { sidebarLayout: "icons-only" } })
    await until(h, "◌", (app) => side(app, ICON_SIDEBAR_WIDTH).join("\n"))
    for (const row of side(h, ICON_SIDEBAR_WIDTH + 1)) expect(row[ICON_SIDEBAR_WIDTH - 1]).toBe("│")
    expect(sidebarText(h)).not.toContain("mendcode")
    // The chat text starts right after the narrow column and its gap, not after 38 cells.
    expect(h.text()[0]!.slice(ICON_SIDEBAR_WIDTH, ICON_SIDEBAR_WIDTH + SIDEBAR_GAP)).toBe(" ")
  })

  test("a narrow terminal shows the icons column with bots on, and nothing without", async () => {
    const narrow = chatApp({ width: 90 })
    await until(narrow, "◌", (app) => side(app, ICON_SIDEBAR_WIDTH).join("\n"))
    const off = chatApp({ width: 90, bots: false })
    await Bun.sleep(20)
    off.app.render()
    expect(side(off, ICON_SIDEBAR_WIDTH).join("").trim()).not.toContain("│")
    expect(side(narrow, ICON_SIDEBAR_WIDTH).every((row) => row.endsWith("│"))).toBe(true)
  })

  test("from scratch shows no section and says where to add them", async () => {
    const h = chatApp({ profile: { sidebarLayout: "scratch" } })
    await until(h, "Nothing shown")
    expect(sidebarText(h)).toContain("/customize")
    expect(sidebarText(h)).not.toContain("calm")
  })

  test("bots first puts the bots above the projects", async () => {
    const h = chatApp({ profile: { sidebarLayout: "bots-first" } })
    await until(h, "Bots")
    expect(rowOf(h, "calm")).toBeLessThan(rowOf(h, "Chrome"))
  })
})

describe("a failed refresh never empties the list", () => {
  const headingOf = (h: App, title: string) => side(h).find((row) => row.trimStart().startsWith(title)) ?? ""
  test("an all-projects list that fails keeps what the list had, says stale, and is asked again within seconds; the answer replaces it", async () => {
    let failing = true
    const h = chatApp({ height: 40, extra: (command) => command.type === "session.list" && !(command as { directory?: string }).directory && failing ? { ok: false, error: { code: "internal", message: "busy" } } as CommandReply : undefined })
    await until(h, "Projects")
    await until(h, "stale")
    expect(headingOf(h, "Projects")).toContain("stale")
    expect(sidebarText(h)).not.toContain("▾ api")
    const asked = h.sentOf("session.list").length
    failing = false
    h.clock.at += 7_000
    await until(h, "▾ api")
    expect(h.sentOf("session.list").length).toBeGreaterThan(asked)
    expect(headingOf(h, "Projects")).not.toContain("stale")
  })

  test("a bot list whose connector failed keeps that connector's bots from the last answer, marked stale", async () => {
    let broken = false
    const ada = { origin: "hermes", id: "ada", name: "Ada", identity: { origin: "hermes" }, state: "idle", chat: "acp:hermes-ada" }
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply({ bots: [], external: broken ? [] : [ada], problems: broken ? [{ file: "connector:hermes", message: "[HERMES]: Hermes does not answer" }] : [] }) : undefined })
    await until(h, "▸ hermes")
    expect(headingOf(h, "Bots")).not.toContain("stale")
    broken = true
    const asked = h.sentOf("bot.list").length
    h.clock.at += 65_000
    for (let turn = 0; turn < 40 && h.sentOf("bot.list").length === asked; turn++) { h.app.render(); await Bun.sleep(5) }
    await Bun.sleep(10)
    h.app.render()
    expect(h.sentOf("bot.list").length).toBeGreaterThan(asked)
    expect(sidebarText(h)).toMatch(/▸ hermes +1 │/)
    expect(headingOf(h, "Bots")).toContain("stale")
  })
})

describe("bots the daemon kept stale", () => {
  test("are asked for again within seconds, not at the slow safety interval", async () => {
    const ada = { origin: "hermes", id: "ada", name: "Ada", identity: { origin: "hermes" }, state: "idle", chat: "acp:hermes-ada", stale: true }
    const h = chatApp({ height: 40, extra: (command) => command.type === "bot.list" ? reply({ bots: [], external: [ada], problems: [] }) : undefined })
    await until(h, "▸ hermes")
    const asked = h.sentOf("bot.list").length
    h.clock.at += 7_000
    for (let turn = 0; turn < 60 && h.sentOf("bot.list").length === asked; turn++) { h.app.render(); await Bun.sleep(5) }
    expect(h.sentOf("bot.list").length).toBeGreaterThan(asked)
  })
})

describe("a sub-agent waiting on you keeps the plain arrows for the sub-agents", () => {
  const marked = (h: App) => side(h).some((row) => /^ › /.test(row))
  /** Whether a row is selected (›) after the left arrow and one down: the list took the arrows, or the chat kept them. */
  const afterLeftThenDown = async (h: App, left: string) => {
    await until(h, "Bots")
    await Bun.sleep(20)
    h.app.render()
    await h.type(left)
    await h.type("\x1b[B")
    h.app.render()
    return marked(h)
  }
  test("with no sub-agent the plain left arrow enters the list", async () => {
    expect(await afterLeftThenDown(chatApp(), "\x1b[D")).toBe(true)
  })
  for (const kind of ["approval", "question", "plan"] as const) {
    test(`a sub-agent waiting with ${kind}: the plain left arrow stays with the chat and Alt+left enters the list`, async () => {
      expect(await afterLeftThenDown(chatApp({ waitingChild: kind }), "\x1b[D")).toBe(false)
      expect(await afterLeftThenDown(chatApp({ waitingChild: kind }), "\x1b[1;3D")).toBe(true)
    })
  }
})
