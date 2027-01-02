import { expect, test } from "bun:test"
import type { BotListReport, SessionSummary } from "@mendcode/protocol"
import { createGoTo, type GoToRequest } from "../src/ui/app/go-to"
import { NO_VISITS } from "../src/view/visits"
import type { AppContext } from "../src/ui/app/context"

const DOWN = "\x1b[B"
const CTRL_N = "\x0e"
const TAB = "\t"
const SHIFT_TAB = "\x1b[Z"
const chat = (sessionId: string, title: string, directory: string, updatedAt: number, more: Partial<SessionSummary> = {}) => ({ sessionId, title, directory, status: "idle", updatedAt, createdAt: updatedAt, lastPromptAt: updatedAt, ...more }) as unknown as SessionSummary

const sessions = [
  chat("ses_open", "Parser cleanup", "/work/app", 900),
  chat("ses_site", "Landing page copy", "/work/site", 800, { status: "running" } as never),
  chat("ses_bot", "Weekly report", "/work/site", 700),
  chat("ses_hub", "Nightly import", "/mirror/data", 600, { hub: "vps", hubDirectory: "/srv/data" } as never),
  chat("ses_child", "A sub-agent", "/work/app", 950, { parentId: "ses_open" } as never),
]
const bots = {
  bots: [
    { name: "calm", description: "Writes the weekly report", identity: { origin: "mendcode", displayName: "Calm" }, state: "idle", projects: [{ directory: "/work/site", sessions: [{ sessionId: "ses_old", title: "Old one", updatedAt: 100 }, { sessionId: "ses_bot", title: "Weekly report", updatedAt: 700 }] }] },
    { name: "fresh", description: "", identity: { origin: "mendcode" }, state: "idle", projects: [] },
  ],
  external: [], origins: [],
} as unknown as BotListReport

function setup(over: Partial<GoToRequest> = {}, given = { sessions, bots }) {
  const did: string[] = []
  const said: string[] = []
  const ctx = { state: { page: "chat", tuiProfile: {}, glyphMode: "unicode" }, now: () => 1000, requestFrame() {}, say: (text: string) => { said.push(text) } } as unknown as AppContext
  const goTo = createGoTo(ctx)
  const request: GoToRequest = {
    title: "Go to", folders: ["/work/app", "/work/site"], base: "/work/app", home: "/home/me", remote: false,
    async start(directory) { did.push(`start ${directory}`) },
    hubStart: { name: "vps", folders: ["/srv/data"], list: async (directory) => ({ directory, names: [] }), async start(directory) { did.push(`hub ${directory}`) } },
    chats: {
      ...given, current: "ses_open", visits: NO_VISITS, folderAt: new Map([["/work/app", 900], ["/work/site", 800]]),
      botOf: (session) => session.sessionId === "ses_bot" ? { id: "bot:calm", name: "calm" } : undefined,
      async open(id) { did.push(`open ${id}`) },
      async chatWith(id, directory) { did.push(`chat ${id}${directory ? ` in ${directory}` : ""}`) },
    },
    ...over,
  }
  const names = () => goTo.rows().map((row) => row.name)
  const type = async (text: string) => { for (const letter of text) await goTo.key(letter) }
  /** Moves the pick to the row with that name, in the tab that lists it. */
  const pick = async (name: string) => {
    for (let step = 0; step < 5 && !names().includes(name); step++) await goTo.key(TAB)
    for (let step = 0; step < 40 && goTo.selected()?.name !== name; step++) await goTo.key(DOWN)
    expect(goTo.selected()?.name).toBe(name)
  }
  const draw = (width = 120, height = 40) => goTo.overlay({ width, height, ascii: false })!.rows.map((row) => row.map((span) => span.text).join(""))
  return { goTo, request, did, said, names, type, pick, draw }
}

test("All and Chats show newest activity first without sub-agents; Tab and Shift+Tab wrap", async () => {
  const { goTo, request, names } = setup()
  await goTo.show(request)
  expect(names().slice(0, 5)).toEqual(["Parser cleanup", "Landing page copy", "Weekly report", "Nightly import", "Old one"])
  expect([...new Set(goTo.rows().map(row => row.kind))]).toEqual(["chat", "bot", "project", "device"])
  expect(goTo.selected()?.name).toBe("Landing page copy")
  const seen: string[][] = []
  for (let step = 0; step < 4; step++) { await goTo.key(TAB); seen.push([...new Set(goTo.rows().map((row) => row.kind))]) }
  expect(seen).toEqual([["chat"], ["bot"], ["project", "folder"], ["device"]])
  await goTo.key(TAB)
  expect(goTo.tab()).toBe(0)
  await goTo.key(SHIFT_TAB)
  expect(goTo.tab()).toBe(4)
})

test("an older visit cannot outrank new activity in either chat list", async () => {
  const { goTo, request, names } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, current: "ses_bot", visits: { ...NO_VISITS, at: new Map([["ses_hub", 999]]) } } })
  const order = ["Parser cleanup", "Landing page copy", "Weekly report", "Nightly import", "Old one"]
  expect(names().slice(0, order.length)).toEqual(order)
  await goTo.key(TAB)
  expect(names()).toEqual(order)
})

test("when the last visit is past the rows shown, the pick is the best visited of these, not the open chat", async () => {
  const many = [chat("ses_now", "Open now", "/work/app", 5000), ...Array.from({ length: 12 }, (_, i) => chat(`ses_${i}`, `Chat ${i}`, "/work/app", 900 - i))]
  const { goTo, request } = setup({}, { sessions: many, bots })
  await goTo.show({ ...request, chats: { ...request.chats!, current: "ses_now", visits: { ...NO_VISITS, at: new Map([["ses_11", 9000], ["ses_3", 8000]]) } } })
  expect(goTo.rows()[0]?.name).toBe("Open now")
  expect(goTo.rows().some((row) => row.name === "Chat 11")).toBe(false)
  expect(goTo.selected()?.name).toBe("Chat 3")
})

test("All leaves space for other destinations and separates the bot icon from the title", async () => {
  const { goTo, request, draw } = setup({}, { sessions: [...sessions, ...Array.from({ length: 25 }, (_, i) => chat(`ses_${i}`, `Older ${i}`, "/work/app", i))], bots })
  await goTo.show(request)
  const rows = draw(160)
  for (const label of ["RECENT CHATS", "BOTS", "PROJECTS", "DEVICES", "vps · data"]) expect(rows.join("\n")).toContain(label)
  expect(rows.find(line => line.includes("Weekly report"))).toMatch(/Weekly report\s{2,}\S+\s+calm/)
  expect(goTo.rows().filter(row => row.kind === "chat")).toHaveLength(7)
  await goTo.key(TAB)
  expect(goTo.rows()).toHaveLength(30)
})

test("a chat that works or waits on the person is marked in the list", async () => {
  const marked = setup({}, { sessions: [chat("ses_open", "Open", "/work/app", 900), chat("ses_busy", "Busy", "/work/app", 800, { state: "generating" } as never), chat("ses_ask", "Asking", "/work/app", 700, { state: "waiting_approval", pendingKind: "approval" } as never)], bots })
  await marked.goTo.show(marked.request)
  expect(marked.draw().find((row) => row.includes("Busy"))).toContain("working")
  expect(marked.draw().find((row) => row.includes("Asking"))).toContain("needs you")
})

test("it opens on the chat before the open one, so the key and Enter go back to it; the key again goes one down", async () => {
  const { goTo, request, did } = setup()
  await goTo.show(request)
  expect(goTo.selected()?.id).toBe("ses_site")
  await goTo.key("\x0b")
  expect(goTo.selected()?.id).toBe("ses_bot")
  await goTo.key("\x1b[A")
  await goTo.key("\r")
  expect(did).toEqual(["open ses_site"])
  expect(goTo.isOpen()).toBe(false)
})

test("typing filters every section at once, the section of the best match first", async () => {
  const { goTo, request, names, type } = setup()
  await goTo.show(request)
  await type("calm")
  expect(goTo.selected()?.kind).toBe("bot")
  await goTo.key("\x15")
  await type("site")
  expect(names()[0]).toBe("site")
  await goTo.key("\x15")
  await type("zzzz")
  expect(names()).toEqual([])
})

test("Enter on a bot opens its newest chat, or a new one when it has none; Ctrl+N always starts a new one", async () => {
  const { goTo, request, did, pick } = setup()
  for (const [name, key] of [["Calm", "\r"], ["Calm", CTRL_N], ["fresh", "\r"]] as const) { await goTo.show(request); await pick(name); await goTo.key(key) }
  expect(did).toEqual(["open ses_bot", "chat bot:calm", "chat bot:fresh"])
})

test("Ctrl+N on a chat starts a new one where it lives: its folder, its bot, or the hub", async () => {
  const { goTo, request, did, pick } = setup()
  for (const name of ["Landing page copy", "Weekly report", "Nightly import"]) { await goTo.show(request); await pick(name); await goTo.key(CTRL_N) }
  expect(did).toEqual(["start /work/site", "chat bot:calm in /work/site", "hub /srv/data"])
})

test("Ctrl+N on a chat of a bot with a usual folder starts there, not where the old chat was, on the hub either", async () => {
  const { goTo, request, did, pick } = setup()
  const chats = { ...request.chats!, botOf: () => ({ id: "bot:calm", name: "calm", home: true }) }
  for (const name of ["Weekly report", "Nightly import"]) { await goTo.show({ ...request, chats }); await pick(name); await goTo.key(CTRL_N) }
  expect(did).toEqual(["chat bot:calm", "chat bot:calm"])
})

test("a project starts a chat in its folder, the hub's on the hub; a device shows its projects and Ctrl+N starts in its first one", async () => {
  const { goTo, request, did, pick, names } = setup()
  for (const name of ["site", "data"]) { await goTo.show(request); await pick(name); await goTo.key("\r") }
  expect(did).toEqual(["start /work/site", "hub /srv/data"])
  await goTo.show(request)
  await pick("This computer")
  await goTo.key("\r")
  expect(goTo.tab()).toBe(3)
  expect(names()).toEqual(["app", "Browse folders…", "site"])
  await goTo.key("\x7f")
  expect(names()).toContain("data")
  await goTo.key("\x1b")
  for (const name of ["This computer", "vps"]) { await goTo.show(request); await pick(name); await goTo.key(CTRL_N) }
  expect(did.slice(2)).toEqual(["start /work/app", "hub /srv/data"])
})

test("opened for a new chat it shows the projects with the open folder picked", async () => {
  const { goTo, request, did } = setup({ tab: "projects" })
  await goTo.show(request)
  expect(goTo.tab()).toBe(3)
  await goTo.key("\r")
  expect(did).toEqual(["start /work/app"])
})

test("the daemon's answer joins the rows without moving the pick, and one that arrives after Esc is dropped", async () => {
  const { goTo, request, names, pick } = setup()
  let answer!: (next: GoToRequest) => void
  const more = { ...request, chats: { ...request.chats!, sessions: [chat("ses_new", "Just now", "/work/app", 990), ...sessions] } }
  await goTo.show(request, new Promise((resolve) => { answer = resolve }))
  await pick("Weekly report")
  answer(more)
  await Bun.sleep(5)
  expect(names()).toContain("Just now")
  expect(goTo.selected()?.name).toBe("Weekly report")
  await goTo.show(request, new Promise((resolve) => { answer = resolve }))
  await goTo.key("\x1b")
  answer(more)
  await Bun.sleep(5)
  expect(goTo.isOpen()).toBe(false)
})

test("the card keeps its size from tab to tab, names the keys of the picked row, and shows its detail only where there is room", async () => {
  const { goTo, request, draw, pick } = setup()
  await goTo.show(request)
  const height = draw().length
  for (let step = 0; step < 5; step++) { await goTo.key(TAB); expect(draw().length).toBe(height) }
  await pick("Calm")
  expect(draw().join("\n")).toContain("↵ open its last chat   ctrl+n new chat with Calm")
  expect(draw(100).join("\n")).not.toContain("Writes the weekly report")
  expect(draw(190).join("\n")).toContain("Writes the weekly report")
  for (const width of [40, 60, 100, 190]) for (const row of draw(width, 24)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(width)
})

test("with no bot the section says how to make one, and a remote terminal starts in the typed absolute path", async () => {
  const none = setup({}, { sessions, bots: { bots: [], external: [], origins: [] } as unknown as BotListReport })
  await none.goTo.show(none.request)
  await none.goTo.key(TAB)
  await none.goTo.key(TAB)
  expect(none.draw().join("\n")).toContain("No bots yet · /bot new makes one")
  const { hubStart: _, ...request } = none.request
  await none.goTo.show({ ...request, remote: true })
  none.goTo.paste("/srv/elsewhere")
  await none.goTo.key("\r")
  expect(none.did).toEqual(["start /srv/elsewhere"])
})

test("typing also finds a chat the terminal does not hold, by its title or its folder, and asks once", async () => {
  const asked: string[] = []
  const rows = [chat("ses_ops", "Orbit OPS", "/srv/games/orbit-ops", 50, { hub: "vps", hubDirectory: "/srv/games/orbit-ops" } as never), chat("ses_plan", "Big plan", "/srv/games/orbit-ops", 40, { hub: "vps", hubDirectory: "/srv/games/orbit-ops" } as never)]
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (words) => { asked.push(words); return rows } } })
  await type("orbit ops")
  expect(names()).not.toContain("Orbit OPS")
  for (let turn = 0; turn < 60 && !names().includes("Orbit OPS"); turn++) await Bun.sleep(10)
  expect(names()).toEqual(expect.arrayContaining(["Orbit OPS", "Big plan"]))
  expect(asked).toEqual(["orbit ops"])
})

test("one character is searched for too", async () => {
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (words) => words === "文" ? [chat("ses_one", "文", "/work/old", 5)] : [] } })
  await type("文")
  for (let turn = 0; turn < 60 && !names().includes("文"); turn++) await Bun.sleep(10)
  expect(names()).toEqual(["文"])
})

test("an answer for words no longer typed, or for a closed window, changes nothing", async () => {
  const answers: Array<(rows: SessionSummary[]) => void> = []
  const late = [chat("ses_late", "Landings list", "/work/late", 10)]
  const { goTo, request, names, type } = setup()
  const shown = { ...request, chats: { ...request.chats!, find: () => new Promise<SessionSummary[]>((done) => { answers.push(done) }) } }
  const asked = async (count: number) => { for (let turn = 0; turn < 100 && answers.length < count; turn++) await Bun.sleep(5); expect(answers).toHaveLength(count) }
  await goTo.show(shown)
  await type("land")
  await asked(1)
  // The late row matches the new words too, so only the check of what was asked keeps it out.
  await type("i")
  answers[0]!(late)
  await Bun.sleep(5)
  expect(names()).not.toContain("Landings list")
  await asked(2)
  goTo.close()
  await goTo.show(shown)
  await type("landi")
  answers[1]!(late)
  await Bun.sleep(5)
  expect(names()).not.toContain("Landings list")
  await asked(3)
  answers[2]!(late)
  await Bun.sleep(5)
  expect(names()).toContain("Landings list")
})

test("loose letters still find a chat in its tab when only another tab holds the word", async () => {
  const { goTo, request, names, type } = setup({ folders: ["/work/app", "/work/lpc"] })
  await goTo.show(request)
  await type("lpc")
  expect(names()).toEqual(["lpc"])
  await goTo.key(TAB)
  expect(names()).toEqual(["Landing page copy"])
})

test("a full answer keeps its best chat, also when an earlier search had brought it", async () => {
  const best = chat("ses_best", "Ledger", "/work/old", 1)
  const many = (word: string, count: number) => Array.from({ length: count }, (_, n) => chat(`ses_${word}_${n}`, `Old ledger ${word} ${n}`, "/work/old", 5))
  const answers: Record<string, SessionSummary[]> = { ledge: [best, ...many("first", 199)], ledger: [best, ...many("second", 199)] }
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (words) => answers[words] } })
  await type("ledge")
  for (let turn = 0; turn < 100 && !names().includes("Ledger"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Ledger")
  await type("r")
  for (let turn = 0; turn < 100 && !names().some((name) => name.includes("second")); turn++) await Bun.sleep(5)
  expect(names()[0]).toBe("Ledger")
  expect(names().some((name) => name.includes("second"))).toBe(true)
})

test("a chat found before and renamed since is found by its new title while the window is open", async () => {
  const { goTo, request, names, type } = setup()
  const answers: Record<string, SessionSummary[]> = { led: [chat("ses_far", "Ledger", "/work/old", 1)], bud: [chat("ses_far", "Budget", "/work/old", 1)] }
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (words) => answers[words] } })
  await type("led")
  for (let turn = 0; turn < 100 && !names().includes("Ledger"); turn++) await Bun.sleep(5)
  for (let n = 0; n < 3; n++) await goTo.key("\x7f")
  await type("bud")
  for (let turn = 0; turn < 100 && !names().includes("Budget"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Budget")
})

test("the answer of an earlier question for the same words does not replace the last one's", async () => {
  const answers: Array<(rows: SessionSummary[]) => void> = []
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, find: () => new Promise<SessionSummary[]>((done) => { answers.push(done) }) } })
  const asked = async (count: number) => { for (let turn = 0; turn < 100 && answers.length < count; turn++) await Bun.sleep(5); expect(answers).toHaveLength(count) }
  await type("ledger")
  await asked(1)
  await type("s")
  await goTo.key("\x7f")
  await asked(2)
  answers[1]!([chat("ses_far", "Ledger of today", "/work/old", 1)])
  await Bun.sleep(5)
  answers[0]!([chat("ses_far", "Ledger of before", "/work/old", 1)])
  await Bun.sleep(5)
  expect(names()).toContain("Ledger of today")
})

test("a chat held since the window opened and renamed elsewhere is found by its new title", async () => {
  const { goTo, request, names, type } = setup()
  const now = chat("ses_site", "Budget", "/work/site", 800)
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (_words, held) => [now].filter((session) => !held(session.sessionId)) } })
  await type("budget")
  for (let turn = 0; turn < 100 && !names().includes("Budget"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Budget")
})

test("a chat that was archived as the window opened and is back since is found", async () => {
  const { goTo, request, names, type } = setup()
  const back = chat("ses_back", "Budget", "/work/site", 800)
  const chats = { ...request.chats!, sessions: [...request.chats!.sessions, { ...back, archivedAt: 5 }], find: async (_words: string, held: (id: string) => boolean) => [back].filter((session) => !held(session.sessionId)) }
  await goTo.show({ ...request, chats })
  await type("budget")
  for (let turn = 0; turn < 100 && !names().includes("Budget"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Budget")
})

test("a chat renamed and named back while the window is open is found by the title it has now", async () => {
  const { goTo, request, names, type } = setup()
  let now = chat("ses_site", "Ledger", "/work/site", 800)
  const sessions = request.chats!.sessions.map((session) => session.sessionId === "ses_site" ? { ...session, title: "Budget" } : session)
  await goTo.show({ ...request, chats: { ...request.chats!, sessions, find: async (_words, held) => [now].filter((session) => !held(session.sessionId)) } })
  await type("ledger")
  for (let turn = 0; turn < 100 && !names().includes("Ledger"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Ledger")
  now = { ...now, title: "Budget" }
  for (let n = 0; n < 6; n++) await goTo.key("\x7f")
  await type("budget")
  for (let turn = 0; turn < 100 && !names().includes("Budget"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Budget")
})

test("the same words asked twice keep the best of more matches than fit", async () => {
  const ranked = [chat("ses_best", "Ledger", "/work/old", 1), ...Array.from({ length: 399 }, (_, n) => chat(`ses_many_${n}`, `Old ledger ${n}`, "/work/old", 5))]
  const { goTo, request, names, type } = setup()
  let asked = 0
  await goTo.show({ ...request, chats: { ...request.chats!, find: async (_words, held) => { asked++; return ranked.filter((session) => !held(session.sessionId)).slice(0, 200) } } })
  for (const time of [1, 2]) {
    await type("ledger")
    for (let turn = 0; turn < 100 && asked < time; turn++) await Bun.sleep(5)
    await Bun.sleep(5)
    expect(names()[0]).toBe("Ledger")
    for (let n = 0; n < 6; n++) await goTo.key("\x7f")
  }
  expect(asked).toBe(2)
})

test("a row picked by hand stays, and stays picked, when better matches take the list", async () => {
  const mine = [chat("ses_a", "Fix the sidebar", "/work/app", 900), chat("ses_b", "Find some bugs", "/work/app", 800), chat("ses_c", "Fast site build", "/work/app", 700)]
  const answers = { one: [chat("ses_x", "fsb notes", "/work/old", 1)], many: Array.from({ length: 200 }, (_, n) => chat(`ses_y${n}`, `fsb ${n}`, "/work/old", 5)) }
  for (const found of Object.values(answers)) for (const tab of [0, 1]) {
    const { goTo, request, names, type } = setup()
    await goTo.show({ ...request, chats: { ...request.chats!, sessions: mine, find: async () => found } })
    for (let step = 0; step < tab; step++) await goTo.key(TAB)
    await type("fsb")
    await goTo.key(DOWN)
    const picked = goTo.selected()!.id
    expect(mine.map((session) => session.sessionId as string)).toContain(picked)
    for (let turn = 0; turn < 100 && !names().some((name) => name.startsWith("fsb")); turn++) await Bun.sleep(5)
    expect(names()[0]).toStartWith("fsb")
    expect(goTo.selected()!.id).toBe(picked)
    expect(goTo.rows().filter((row) => row.id === picked)).toHaveLength(1)
    // More typing asks for the best again.
    await type(" ")
    expect(goTo.selected()!.name).toStartWith("fsb")
  }
})

test("a chat an earlier search brought stays picked when the next answer fills the list", async () => {
  const far = chat("ses_far", "Ledger quarterly", "/work/old", 1)
  const many = Array.from({ length: 200 }, (_, n) => chat(`ses_m${n}`, `Ledger ${n}`, "/work/app", 900 + n))
  let answer: ((rows: SessionSummary[]) => void) | undefined
  const find = (words: string) => words === "ledger q" ? Promise.resolve([far]) : new Promise<SessionSummary[]>((done) => { answer = done })
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, sessions: [chat("ses_a", "Ledger here", "/work/app", 900)], find } })
  await type("ledger q")
  for (let turn = 0; turn < 100 && !names().includes("Ledger quarterly"); turn++) await Bun.sleep(5)
  expect(names()).toContain("Ledger quarterly")
  for (let n = 0; n < 2; n++) await goTo.key("\x7f")
  expect(goTo.query()).toBe("ledger")
  for (let step = 0; step < 5 && goTo.selected()?.id !== "ses_far"; step++) await goTo.key(DOWN)
  expect(goTo.selected()?.id).toBe("ses_far")
  for (let turn = 0; turn < 100 && !answer; turn++) await Bun.sleep(5)
  answer!(many)
  await Bun.sleep(20)
  expect(names()).toContain("Ledger 9")
  expect(goTo.selected()?.id).toBe("ses_far")
  expect(goTo.rows().filter((row) => row.id === "ses_far")).toHaveLength(1)
})

test("a chat found before and gone since is no longer offered, unless it is the one picked", async () => {
  const far = chat("ses_far", "Ledger", "/work/old", 1)
  let answers: SessionSummary[] = [far]
  let asked = 0
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, sessions: [chat("ses_a", "Ledger here", "/work/app", 900)], find: async () => { asked++; return answers } } })
  const answered = async (count: number) => { for (let turn = 0; turn < 100 && asked < count; turn++) await Bun.sleep(5); await Bun.sleep(10) }
  await type("ledger")
  await answered(1)
  expect(names()).toContain("Ledger")
  // Archived meanwhile, and picked by hand before the service says so: it stays until the next key.
  answers = []
  await goTo.key("\x7f")
  await goTo.key(DOWN)
  for (let step = 0; step < 5 && goTo.selected()?.id !== "ses_far"; step++) await goTo.key(DOWN)
  expect(goTo.selected()?.id).toBe("ses_far")
  await answered(2)
  expect(goTo.selected()?.id).toBe("ses_far")
  await type("r")
  await answered(3)
  expect(names()).not.toContain("Ledger")
  expect(names()).toContain("Ledger here")
})

test("a chat of the opening lists that was renamed since is not offered under its old title again", async () => {
  const member = { bots: [{ name: "calm", description: "", identity: { origin: "mendcode" }, file: "", state: "idle", projects: [{ directory: "/work/app", sessions: [{ sessionId: "ses_b", title: "Invoice of the bot", updatedAt: 5, status: "idle" }] }] }], external: [], problems: [] } as never
  for (const lists of [{ sessions: [chat("ses_b", "Invoice", "/work/app", 900)], bots: undefined }, { sessions: [], bots: member }]) {
    const { goTo, request, names, type } = setup()
    let asked = 0
    const find = async (words: string) => { asked++; return words === "ledger" ? [chat("ses_b", "Ledger", "/work/app", 900)] : [] }
    await goTo.show({ ...request, chats: { ...request.chats!, ...lists, find } })
    const answered = async (count: number) => { for (let turn = 0; turn < 100 && asked < count; turn++) await Bun.sleep(5); await Bun.sleep(10) }
    await type("ledger")
    await answered(1)
    expect(names()).toContain("Ledger")
    await goTo.key("\x15")
    await type("invoice")
    await answered(2)
    expect(names().filter((name) => name.startsWith("Invoice"))).toEqual([])
    await goTo.key("\x15")
    await type("ledger")
    expect(names()).toContain("Ledger")
  }
})

test("a renamed chat of the opening lists that is archived later is no longer offered, and is back when the service has it again", async () => {
  const now = chat("ses_b", "Ledger", "/work/app", 900)
  const answers: SessionSummary[][] = [[now], [], [], [now]]
  let asked = 0
  const { goTo, request, names, type } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, bots: undefined, sessions: [chat("ses_b", "Invoice", "/work/app", 900)], find: async () => answers[asked++], check: async () => ({ rows: [], whole: true }) } })
  const answered = async (count: number) => { for (let turn = 0; turn < 100 && asked < count; turn++) await Bun.sleep(5); await Bun.sleep(10) }
  await type("ledger")
  await answered(1)
  expect(names()).toContain("Ledger")
  await goTo.key("\x7f")
  await answered(2)
  expect(names()).toEqual([])
  // Neither by its old title.
  await goTo.key("\x15")
  await type("invoice")
  await answered(3)
  expect(names()).toEqual([])
  await goTo.key("\x15")
  await type("ledger")
  await answered(4)
  expect(names()).toContain("Ledger")
})

test("a chat of the opening lists the answer leaves out is asked for: gone, renamed, still there or not known", async () => {
  const opened = [chat("ses_gone", "Ledger gone", "/work/app", 900), chat("ses_new", "Ledger before", "/work/app", 800), chat("ses_empty", "Ledger empty", "/work/app", 700), chat("ses_other", "Something else", "/work/app", 600)]
  const bots = { bots: [{ name: "calm", description: "", identity: { origin: "mendcode" }, file: "", state: "idle", projects: [{ directory: "/work/app", sessions: [{ sessionId: "ses_member", title: "Ledger of the bot", updatedAt: 5, status: "idle" }] }] }], external: [], problems: [] } as never
  for (const known of [true, false]) {
    const { goTo, request, names, type } = setup()
    const checked: string[][] = []
    await goTo.show({ ...request, chats: { ...request.chats!, sessions: opened, bots, find: async () => [], check: async (ids) => { checked.push([...ids].sort()); return known ? { rows: [chat("ses_new", "Budget", "/work/app", 800), opened[2]!], whole: true } : { rows: [], whole: false } } } })
    await type("ledger")
    for (let turn = 0; turn < 100 && !checked.length; turn++) await Bun.sleep(5)
    await Bun.sleep(10)
    expect(checked).toEqual([["ses_empty", "ses_gone", "ses_member", "ses_new"]])
    expect(names().filter((name) => name.startsWith("Ledger")).sort()).toEqual(known ? ["Ledger empty"] : ["Ledger before", "Ledger empty", "Ledger gone", "Ledger of the bot"])
  }
})

test("the chat picked by hand stays when it turns out to be gone", async () => {
  const { goTo, request, type } = setup()
  let answer: (() => void) | undefined
  await goTo.show({ ...request, chats: { ...request.chats!, bots: undefined, sessions: [chat("ses_a", "Ledger one", "/work/app", 900), chat("ses_b", "Ledger two", "/work/app", 800)], find: async () => [], check: () => new Promise((done) => { answer = () => done({ rows: [], whole: true }) }) } })
  await type("ledger")
  await goTo.key(DOWN)
  expect(goTo.selected()?.id).toBe("ses_b")
  for (let turn = 0; turn < 100 && !answer; turn++) await Bun.sleep(5)
  answer!()
  await Bun.sleep(10)
  expect(goTo.selected()?.id).toBe("ses_b")
  expect(goTo.rows().some((row) => row.id === "ses_a")).toBe(false)
})

test("a chat kept because it is picked takes no place from the last of a full answer", async () => {
  const kept = chat("ses_kept", "Ledger kept", "/work/old", 1)
  const full = Array.from({ length: 200 }, (_, n) => chat(`ses_n${n}`, `Ledge ${n}`, "/work/old", 5))
  let asked = 0
  const { goTo, request, type, pick } = setup()
  await goTo.show({ ...request, chats: { ...request.chats!, bots: undefined, sessions: [], find: async () => asked++ ? full : [kept] } })
  await type("ledger")
  for (let turn = 0; turn < 100 && !goTo.rows().some((row) => row.id === "ses_kept"); turn++) await Bun.sleep(5)
  await goTo.key("\x7f")
  await goTo.key(DOWN)
  await pick("Ledger kept")
  for (let turn = 0; turn < 100 && asked < 2; turn++) await Bun.sleep(5)
  await Bun.sleep(10)
  expect(goTo.selected()?.id).toBe("ses_kept")
  await goTo.key(TAB)
  const ids = new Set(goTo.rows().map((row) => row.id))
  expect(full.filter((session) => !ids.has(session.sessionId)).map((session) => session.sessionId)).toEqual([])
})

test("a chat archived and restored while the window is open is back, also when no answer has a row of it", async () => {
  const { goTo, request, names, type } = setup()
  const one = chat("ses_a", "Ledger one", "/work/app", 900)
  let there = false
  let checked = 0
  await goTo.show({ ...request, chats: { ...request.chats!, bots: undefined, sessions: [one], find: async () => [], check: async () => { checked++; return { rows: there ? [one] : [], whole: true } } } })
  const answered = async (count: number) => { for (let turn = 0; turn < 100 && checked < count; turn++) await Bun.sleep(5); await Bun.sleep(10) }
  await type("ledge")
  await answered(1)
  expect(names()).toEqual([])
  there = true
  await type("r")
  await answered(2)
  expect(names()).toEqual(["Ledger one"])
})

test("what came of an answer that was cut short counts: a restored chat is back, and none is taken away", async () => {
  const { goTo, request, names, type } = setup()
  const [one, two] = [chat("ses_a", "Ledger one", "/work/app", 900), chat("ses_b", "Ledger two", "/work/app", 800)]
  const answers = [{ rows: [two], whole: true }, { rows: [one], whole: false }]
  let checked = 0
  await goTo.show({ ...request, chats: { ...request.chats!, bots: undefined, sessions: [one, two], find: async () => [], check: async () => answers[checked++]! } })
  const answered = async (count: number) => { for (let turn = 0; turn < 100 && checked < count; turn++) await Bun.sleep(5); await Bun.sleep(10) }
  await type("ledge")
  await answered(1)
  expect(names()).toEqual(["Ledger two"])
  await type("r")
  await answered(2)
  expect(names()).toEqual(["Ledger one", "Ledger two"])
})
