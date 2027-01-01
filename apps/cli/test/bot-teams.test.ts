import { afterAll, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import type { BotInfo, BotListReport, SessionSummary } from "@mendcode/protocol"
import { botListText as cliBotList, botViews } from "../src/bot-output"
import { glyphSet } from "../src/ui/theme"
import { botFormKey, botFormProblems, botSaveFields, editBotForm, newBotForm, renderBotForm, type BotFormState } from "../src/view/bot-form"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"
import { multiFoldState, multiStops, renderMultiSidebar, type MultiInput, type SidebarHold } from "../src/view/sidebar-multi"
import { CLICK_GUARD_MS } from "../src/view/sidebar-window"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { textWidth } from "../src/view/wrap"
import { appHarness, cleanTemps, conversation, ids, NOW, plain, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)

type State = BotInfo["state"]
const STATUS: Record<State, string> = { working: "running", waiting: "waiting_approval", idle: "idle", problem: "failed" }
/** A bot with one chat in its state, unless `chats` is 0. */
const bot = (name: string, displayName: string, team?: string, state: State = "idle", chats = 0): BotInfo => ({
  name, description: "", identity: { displayName, ...(team ? { team } : {}), shape: "circle", color: "info", origin: "mendcode" }, file: `/d/${name}.md`, state,
  projects: chats ? [{ directory: "/work/app", state, sessions: Array.from({ length: chats }, (_, at) => ({ sessionId: `${name}-${at}`, title: `Chat ${at} of ${name}`, status: STATUS[state], updatedAt: NOW - at })) }] : [],
}) as BotInfo
const report = (bots: BotInfo[]): BotListReport => ({ bots, external: [], problems: [] })
const crew = [
  bot("delfin-jefe", "Delfin · Jefe", "Delfin"),
  bot("mendoverlord", "mendoverlord", undefined, "working"),
  bot("delfin-motor", "Delfin · Motor", "Delfin", "working", 1),
  bot("apps-uno", "Apps · Uno", "Apps", "waiting"),
  bot("delfin-calidad", "Calidad", "Delfin", "working"),
  bot("apps-dos", "Apps · Dos", "Apps", "working"),
  bot("veleta-web", "Veleta · Web", "Veleta"),
]
const base: MultiInput = { sessions: [], current: "none", directory: "/work/app", focused: false, height: 40, now: NOW, bots: report(crew), sections: ["bots"], scope: "all", icons: false, open: new Map(), style: "quiet", spinner: "⠹", glyphs: glyphSet("unicode") }
const rows = (over: Partial<MultiInput> = {}) => renderMultiSidebar({ ...base, ...over }).rows.map(plain)
const row = (text: string, over: Partial<MultiInput> = {}) => rows(over).find((line) => line.includes(text))
const DELFIN = "xgroup:team/delfin"
const APPS = "xgroup:team/apps"
const VELETA = "xgroup:team/veleta"

describe("bots grouped by team", () => {
  test("the bots with no team stand first, then each team by name with its bots under it", () => {
    expect(multiStops(base).filter((id) => /^(bot|xgroup):/.test(id))).toEqual(["bot:mendoverlord", APPS, "bot:apps-uno", "bot:apps-dos", DELFIN, "bot:delfin-jefe", "bot:delfin-motor", "bot:delfin-calidad", VELETA])
    expect(row("Bots")).toMatch(/Bots +7 │$/)
  })

  test("a bot's name leaves its team out inside the group and nowhere else", () => {
    expect(row("Motor")).toMatch(/├▾ ● Motor +working \+ │$/)
    expect(row("Jefe")).toMatch(/├─ ● Jefe +\+ │$/)
    expect(row("Calidad")).toMatch(/└─ ● Calidad +working \+ │$/)
    expect(rows().join("\n")).not.toContain("Delfin · Motor")
    // Only the bot's own team is taken off, and a name that is only the prefix stays whole.
    const other = report([bot("a", "Veleta · Web", "Delfin", "working"), bot("b", "Delfin · ", "Delfin")])
    expect(row("Veleta · Web", { bots: other })).toBeDefined()
    expect(row("└─", { bots: other })).toContain("Delfin ·")
  })

  test("the tree's line goes on beside the chats of a bot, and stops after the last bot", () => {
    expect(row("Chat 0 of delfin-motor")).toMatch(/^ {3}│ {2}/)
    const last = report([bot("a", "A", "T", "working", 5)])
    expect(row("Chat 0 of a", { bots: last })).toMatch(/^ {6}\S/)
    expect(row("2 more", { bots: last })).toMatch(/^ {8}2 more/)
  })

  test("the team's row counts who works, and one that waits for the person says so instead", () => {
    const folded = new Map([[DELFIN, false], [APPS, false]])
    expect(row("Delfin", { open: folded })).toMatch(/▸ Delfin · 3 +2 ⠹ │$/)
    expect(row("Apps", { open: folded })).toMatch(/▸ Apps · 2 +waiting │$/)
    expect(row("Veleta")).toMatch(/▸ Veleta · 1 +│$/)
  })

  test("a team opens on its own only while one of its bots works; a fold by hand wins both ways", () => {
    expect(multiFoldState(base, DELFIN)).toBe("open")
    expect(multiFoldState(base, VELETA)).toBe("folded")
    const waiting = { ...base, bots: report([bot("a", "A", "Apps", "waiting"), bot("b", "B", "Apps", "problem")]) }
    expect(multiFoldState(waiting, APPS)).toBe("folded")
    const byHand = { ...base, open: new Map([[DELFIN, false], [VELETA, true]]) }
    expect(multiFoldState(byHand, DELFIN)).toBe("folded")
    expect(multiFoldState(byHand, VELETA)).toBe("open")
    expect(multiStops(byHand)).not.toContain("bot:delfin-motor")
  })

  test("a folded team that holds the open chat carries its bar", () => {
    expect(row("Delfin", { current: "delfin-motor-0", open: new Map([[DELFIN, false]]) })).toMatch(/^ ▌ ▸ Delfin/)
    expect(row("Veleta", { current: "delfin-motor-0" })).toMatch(/^ {3}▸ Veleta/)
  })

  test("while the list holds still, a team neither opens nor folds under the pointer", () => {
    const hold: SidebarHold = {}
    const calm = report([bot("a", "A", "T"), bot("b", "B", "U", "working")])
    const before = rows({ bots: calm, hold })
    const moved = rows({ bots: report([bot("a", "A", "T", "working"), bot("b", "B", "U")]), hold })
    expect(moved.map((line) => line.slice(0, 12))).toEqual(before.map((line) => line.slice(0, 12)))
    expect(moved.find((line) => line.includes("T · 1"))).toMatch(/▸ T · 1 +1 ⠹ │$/)
  })

  test("without teams the list is the one of always, and the icons column has no groups", () => {
    const bare = report(crew.map(({ identity: { team: _team, ...identity }, ...rest }) => ({ ...rest, identity })))
    const flat = rows({ bots: bare })
    expect(flat.join("\n")).not.toMatch(/[├└▸]/)
    expect(flat.find((line) => line.includes("Motor"))).toMatch(/^ {3}▾ ● Delfin · Motor +working \+ │$/)
    expect(multiStops({ ...base, bots: bare }).filter((id) => id.startsWith("bot:"))).toEqual(crew.map((one) => `bot:${one.name}`))
    expect(multiStops({ ...base, icons: true })).toEqual(crew.map((one) => `bot:${one.name}`))
    expect(rows({ icons: true })).toEqual(rows({ icons: true, bots: bare }))
  })

  test("ASCII draws every cell of the tree in ASCII", () => {
    const ascii = { ascii: true, glyphs: glyphSet("ascii"), spinner: "" } as const
    const drawn = rows(ascii).filter((line) => /Delfin|Motor|Jefe|Calidad|Apps|Uno|Dos|Veleta|Chat 0/.test(line))
    expect(drawn).toHaveLength(9)
    for (const line of drawn) expect(line).toMatch(/^[\x20-\x7e]*│$/)
    expect(row("Delfin", ascii)).toMatch(/v Delfin \| 3 +2 \* │$/)
    expect(row("Jefe", ascii)).toContain("|- () Jefe")
    expect(row("Motor", ascii)).toContain("|v () Motor")
    expect(row("Calidad", ascii)).toContain("`- () Calidad")
  })

  test("no row overflows, at any width, with long, wide and classic names", () => {
    const long = report([bot("a", "Equipo de Investigación Aplicada · Coordinadora general", "Equipo de Investigación Aplicada", "waiting", 5), bot("b", "日本語のとても長い名前のボット", "日本語チームの名前はとても長いです", "working", 2), ...crew])
    for (const style of ["quiet", "classic"] as const) for (const width of [24, 28, 32, SIDEBAR_WIDTH, 60]) for (const line of rows({ bots: long, width, style, open: new Map([["xgroup:team/equipo de investigación aplicada", true]]) })) expect(textWidth(line)).toBe(width)
    expect(row("Equipo", { bots: long, width: 28 })).toMatch(/· 1 +waiting │$/)
  })

  test("two spellings of one team are one group", () => {
    expect(multiStops({ ...base, bots: report([bot("a", "A", "Delfin"), bot("b", "B", "delfin")]) }).filter((id) => id.startsWith("xgroup:"))).toEqual([DELFIN])
  })
})

describe("the team in the form and in bot list", () => {
  const press = (form: BotFormState, ...keys: string[]) => keys.reduce((current, key) => botFormKey(current, key).form!, form)
  const onTeam = (form: BotFormState) => ({ ...form, row: 8 })

  test("it is typed or picked from the teams there are, on create and on edit", () => {
    const fresh = onTeam(newBotForm({ name: "pixel", teams: ["Apps", "Delfin"] }))
    expect(botSaveFields(fresh)).not.toHaveProperty("team")
    expect(botSaveFields(press(fresh, ..."Industria "))).toMatchObject({ team: "Industria" })
    expect(botSaveFields(press(fresh, "\x1b[C", "\x1b[C"))).toMatchObject({ team: "Delfin" })
    expect(botSaveFields(press(fresh, "\x1b[C", "\x1b[D"))).not.toHaveProperty("team")
    expect(renderBotForm({ form: fresh, width: 100, height: 34 }).map(plain).join("\n")).toMatch(/Team +none/)
    expect(botFormProblems(press(fresh, ..."x".repeat(41)))).toHaveProperty("team")
    const edit = onTeam(editBotForm({ bot: crew[0]!, prompt: "x" }))
    expect(botSaveFields(edit)).toMatchObject({ team: "Delfin" })
    // Empty takes the bot out of its team; a bot that never had one sends nothing an older daemon would refuse.
    expect(botSaveFields(press(edit, "\x15"))).toMatchObject({ team: "" })
    expect(botSaveFields(editBotForm({ bot: crew[1]!, prompt: "x" }))).not.toHaveProperty("team")
  })

  test("mendcode bot list names the team, and says nothing for a bot without one", () => {
    const lines = cliBotList(report(crew), NOW).split("\n")
    expect(lines.find((line) => line.startsWith("Delfin · Motor"))).toContain("team Delfin")
    expect(lines.find((line) => line.startsWith("mendoverlord"))).not.toContain("team")
    expect(botViews(report(crew)).map((view) => view.team)).toEqual(["Delfin", undefined, "Delfin", "Apps", "Delfin", "Apps", "Veleta"])
  })
})

describe("in the terminal", () => {
  const reply = (result: unknown) => ({ ok: true, result }) as CommandReply

  test("space, Enter and a click fold a team, and a bot that starts working does not undo it", async () => {
    const current = ids("session")
    const sessions: SessionSummary[] = [{ sessionId: current, title: "Chrome", directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 0, state: "idle", queued: 0 }]
    const chat = ids("session")
    const motor = bot("delfin-motor", "Delfin · Motor", "Delfin", "working", 1)
    motor.projects[0]!.sessions[0]!.sessionId = chat
    const dataDir = tempDir()
    writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
    const clock = { at: NOW }
    const h = appHarness({ now: () => clock.at, width: 120, height: 30, sessionId: current, dataDir, directory: "/work/app", reply: (command: CommandInput) => command.type === "session.list" ? reply({ sessions }) : command.type === "bot.list" ? reply(report([motor])) : undefined })
    h.app.applySettings({ onboarded: true, experimental: { bots: true } })
    conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
    const screen = () => { h.app.render(); return h.text() }
    for (let turn = 0; turn < 80 && !screen().some((line) => line.includes("Delfin")); turn++) await Bun.sleep(5)
    const folded = () => !screen().some((line) => /[├└][─▾▸] /.test(line))
    expect(folded()).toBe(false)
    await h.type("\x1b[D")
    // `b` goes to the first row of the bots, which is the team's.
    await h.type("b")
    await h.type(" ")
    expect(folded()).toBe(true)
    h.app.onGlobal?.({ type: "session.activity", gseq: 1, at: NOW + 1, sessionId: chat, directory: "/work/app", title: "Again", state: "generating", updatedAt: NOW + 1 } as never)
    expect(folded()).toBe(true)
    expect(screen().find((line) => line.includes("Delfin"))).toMatch(/▸ Delfin · 1 +1 /)
    await h.type("\r")
    expect(folded()).toBe(false)
    // A row that just moved takes no click: the list has stood still for a while by the time a hand reaches it.
    clock.at +=CLICK_GUARD_MS + 50
    const at = screen().findIndex((line) => line.includes("Delfin · 1"))
    const col = screen()[at]!.indexOf("Delfin")
    await h.type(`\x1b[<0;${col + 2};${at + 1}M\x1b[<0;${col + 2};${at + 1}m`)
    expect(folded()).toBe(true)
  })

  const jumping = async (bots: ReturnType<typeof bot>[]) => {
    const current = ids("session")
    const sessions: SessionSummary[] = [{ sessionId: current, title: "Chrome", directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 0, state: "idle", queued: 0 }]
    const dataDir = tempDir()
    writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
    const h = appHarness({ now: () => NOW, width: 120, height: 30, sessionId: current, dataDir, directory: "/work/app", reply: (command: CommandInput) => command.type === "session.list" ? reply({ sessions }) : command.type === "bot.list" ? reply(report(bots)) : undefined })
    h.app.applySettings({ onboarded: true, experimental: { bots: true } })
    conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
    const screen = () => { h.app.render(); return h.text() }
    for (let turn = 0; turn < 80 && !screen().some((line) => line.includes("Motor")); turn++) await Bun.sleep(5)
    await h.type("\x1b[D")
    await h.type("b")
    /** The row the keys are on. */
    const at = () => screen().find((line) => line.slice(0, 40).includes("›"))?.slice(0, 40) ?? ""
    return { h, at }
  }

  test("without teams `b` goes to the first bot, as before", async () => {
    const { at } = await jumping([bot("motor", "Motor", undefined, "working", 1), bot("notas", "Notas", undefined)])
    expect(at()).toContain("Motor")
  })

  test("with teams `b` goes to the team's row, and one arrow down is its first bot", async () => {
    const { h, at } = await jumping([bot("delfin-motor", "Delfin · Motor", "Delfin", "working", 1), bot("delfin-notas", "Delfin · Notas", "Delfin")])
    expect(at()).toContain("Delfin")
    await h.type("\x1b[B")
    expect(at()).toContain("Motor")
  })

  test("a click on a bot with no chats opens its page, one of another app too", async () => {
    const current = ids("session")
    const sessions: SessionSummary[] = [{ sessionId: current, title: "Chrome", directory: "/work/app", createdAt: NOW, updatedAt: NOW, lastSeq: 0, state: "idle", queued: 0 }]
    const far = { origin: "hermes", id: "ada", name: "Ada", identity: { origin: "hermes" }, state: "working", chat: "acp:hermes-ada", app: "Hermes" }
    for (const name of ["Calm", "Ada"]) {
      const dataDir = tempDir()
      writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
      const clock = { at: NOW }
      const h = appHarness({ now: () => clock.at, width: 120, height: 30, sessionId: current, dataDir, directory: "/work/app", reply: (command: CommandInput) => command.type === "session.list" ? reply({ sessions }) : command.type === "bot.list" ? reply({ bots: [bot("calm", "Calm")], external: [far], problems: [] }) : undefined })
      h.app.applySettings({ onboarded: true, experimental: { bots: true } })
      conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Show the layout", "Done.")
      const screen = () => { h.app.render(); return h.text() }
      for (let turn = 0; turn < 80 && !screen().some((line) => line.includes(name)); turn++) await Bun.sleep(5)
      clock.at += CLICK_GUARD_MS + 50
      const at = screen().findIndex((line) => line.includes(name))
      const col = screen()[at]!.indexOf(name)
      await h.type(`\x1b[<0;${col + 1};${at + 1}M\x1b[<0;${col + 1};${at + 1}m`)
      for (let turn = 0; turn < 80 && !screen().some((line) => /new chat/i.test(line) && !line.includes("+ New chat")); turn++) await Bun.sleep(5)
      expect(screen().filter((line) => line.slice(44).includes(name)).length).toBeGreaterThan(0)
    }
  })
})
