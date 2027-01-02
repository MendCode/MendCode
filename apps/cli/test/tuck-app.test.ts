import { afterEach, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply, SessionId, SessionPlaceItem, SessionSummary } from "@mendcode/protocol"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { appHarness, cleanTemps, ids, NOW, tempDir, type HarnessOptions } from "./session-ui-harness"

afterEach(cleanTemps)
const F6 = "\x1b[17~"
const LEFT = "\x1b[D"
const reply = (result: unknown) => ({ ok: true, result }) as unknown as CommandReply
type Chat = SessionSummary & { title: string }

/** A terminal on a service that keeps where each chat stands, and tells every move back as a push. */
async function app(make: (id: Record<"open" | "recent" | "older", SessionId>) => Partial<Record<"open" | "recent" | "older", Partial<SessionSummary>>> = () => ({}), options: HarnessOptions & { hold?: Promise<void>; refuse?: (nth: number) => Promise<void> | undefined; bare?: boolean; working?: number; waiting?: number; bots?: unknown } = {}) {
  const id = { open: ids("session"), recent: ids("session"), older: ids("session") }
  const extra = make(id)
  const chat = (name: keyof typeof id, title: string, age: number) => ({ sessionId: id[name], title, directory: "/work/app", createdAt: NOW - 90_000_000, updatedAt: NOW - age, lastHumanAt: NOW - age, lastSeq: 4, state: "idle", queued: 0, ...extra[name] }) as Chat
  const chats = [chat("open", "Open one", 1000), chat("recent", "Landing page", 2000), chat("older", "Old notes", 9000)]
  const created = ids("session")
  const drafts = new Map<string, string>()
  let push = (_chat: Chat) => {}
  let asks = 0
  const placeOf = (chat: Chat): SessionPlaceItem => ({ sessionId: chat.sessionId, place: chat.archivedAt ? "tucked" : chat.later ? "later" : "list", ...(chat.later ? { until: chat.later.until } : {}) })
  const h = appHarness({
    width: 120, height: 40, mode: "balanced", sessionId: id.open, directory: "/work/app", ...options,
    profile: { sidebar: "shown", sidebarProjects: "folder", ...options.profile } as never,
    reply: (command: CommandInput) => {
      if (command.type === "session.list") return reply({ sessions: chats })
      if (command.type === "bot.list" && options.bots) return reply(options.bots)
      if (command.type === "draft.set") { drafts.set(command.sessionId, command.text); return reply({}) }
      if (command.type === "draft.get") return reply({ draft: { text: drafts.get(command.sessionId) ?? "", attachments: [] } })
      if (command.type === "session.create") return reply({ sessionId: created })
      if (command.type !== "session.place") return undefined
      const refused = options.refuse?.(++asks)
      if (refused) return refused.then(() => ({ ok: false, error: { code: "internal", message: "could not move it" } }) as unknown as CommandReply)
      const run = () => {
        const moved: SessionPlaceItem[] = []
        for (const item of command.items) for (const chat of chats.filter((chat) => chat.sessionId === item.sessionId || command.family && chat.launchedBy === item.sessionId)) {
          moved.push(placeOf(chat))
          delete chat.archivedAt
          delete chat.later
          if (item.place === "tucked") chat.archivedAt = NOW
          if (item.place === "later") chat.later = { until: item.until ?? null }
          push(chat)
        }
        return reply({ moved, working: options.working ?? 0, waiting: options.waiting ?? 0 })
      }
      return options.hold ? options.hold.then(run) : run()
    },
  })
  push = (chat) => void h.app.onEvent({ type: "session.activity", gseq: 1, at: NOW, sessionId: chat.sessionId, directory: chat.directory, title: chat.title, state: chat.state, updatedAt: chat.updatedAt, archivedAt: chat.archivedAt ?? null, later: chat.later ?? null, backAt: null } as never)
  if (!options.bare) {
    await h.type("/sessions\r")
    await h.app.onKey("\x1b")
  }
  const screen = () => { h.app.render(); return h.text().join("\n") }
  const places = () => h.sentOf("session.place") as Array<{ items: SessionPlaceItem[]; family?: boolean; reason?: string }>
  return { ...h, id, created, chats, screen, places }
}

describe("tucking the open chat away", () => {
  for (const line of ["/tuck", "/archive", "/settle"]) test(`${line} puts it away with its family and opens the chat used last`, async () => {
    const h = await app()
    await h.type(`${line}\r`)
    expect(h.places()).toEqual([expect.objectContaining({ items: [{ sessionId: h.id.open, place: "tucked" }], family: true })])
    expect(h.app.sessionId).toBe(h.id.recent)
    expect(h.screen()).toContain("Tucked away")
  })

  test("it opens the row right under it: not the one that waits, nor one of the same bot further down", async () => {
    const waiting = await app(() => ({ older: { state: "waiting_approval", pendingKind: "question" } }))
    await waiting.type("/tuck\r")
    expect(waiting.app.sessionId).toBe(waiting.id.recent)
    const bot = await app(() => ({ open: { agent: "helper" }, recent: { agent: "other", state: "generating" }, older: { agent: "helper" } }))
    await bot.type("/tuck\r")
    expect(bot.app.sessionId).toBe(bot.id.recent)
  })

  test("from the last row it opens the one above, and with no other chat a new one", async () => {
    const last = await app(() => ({ recent: { lastHumanAt: NOW, updatedAt: NOW }, older: { archivedAt: 5 } }))
    await last.type("/tuck\r")
    expect(last.app.sessionId).toBe(last.id.recent)
    const alone = await app(() => ({ older: { archivedAt: 5 }, recent: { archivedAt: 5 } }))
    await alone.type("/tuck\r")
    expect(alone.app.sessionId).toBe(alone.created)
  })

  test("with no chat left of an external agent, the new one runs on that agent, and the search was not for one folder", async () => {
    const h = await app(() => ({ open: { model: { model: "acp:ana/one" } }, older: { archivedAt: 5 }, recent: { archivedAt: 5 } }))
    const asked = h.sentOf("session.list").length
    await h.type("/tuck\r")
    expect(h.app.sessionId).toBe(h.created)
    expect(h.sentOf("session.list").slice(asked).find((command) => "hideEmpty" in command)).not.toHaveProperty("directory")
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ choice: { model: "acp:ana/one" } })
  })

  test("with the list hidden, a bot's last chat put away still opens where the bot lives", async () => {
    const bot = { name: "calm", description: "Calm", identity: { shape: "circle", color: "success", origin: "mendcode", home: { directory: "/srv/hub", deviceId: "Office-1" } }, model: "m", permission: "smart", file: "/d/calm.md", state: "idle", projects: [] }
    const h = await app(() => ({ open: { agent: "calm" }, older: { archivedAt: 5 }, recent: { archivedAt: 5 } }), { profile: { sidebar: "hidden" } as never, bots: { bots: [bot], external: [], problems: [] } })
    h.app.applySettings({ experimental: { bots: true } })
    await h.type("/tuck\r")
    await Bun.sleep(10)
    expect(h.sentOf("session.create").at(-1)).toMatchObject({ agent: "calm" })
    expect(h.sentOf("session.create").at(-1)).not.toHaveProperty("directory")
  })

  test("in the list of every project it goes down row by row, into the next folder too", async () => {
    const h = await app(() => ({ older: { directory: "/work/other" } }), { inspectProject: async () => ({ git: true }), profile: { sidebarProjects: "all", sidebarStyle: "classic" } as never })
    h.screen()
    await Bun.sleep(30)
    const rows = () => { const drawn = h.screen().split("\n"); return ["Open one", "Landing page", "Old notes"].map((title) => drawn.findIndex((line) => line.slice(0, 40).includes(title))) }
    const [open, recent, older] = rows()
    expect(open).toBeGreaterThan(0)
    expect(recent).toBeGreaterThan(open!)
    expect(older).toBeGreaterThan(recent!)
    await h.app.onKey("\x1bt")
    await Bun.sleep(5)
    expect(h.app.sessionId).toBe(h.id.recent)
    await h.app.onKey("\x1bt")
    await Bun.sleep(5)
    expect(h.app.sessionId).toBe(h.id.older)
  })

  test("F6 puts it back where it was and opens it again, once", async () => {
    const h = await app()
    await h.type("/tuck done with it\r")
    expect(h.places()[0]!.reason).toBe("done with it")
    await h.app.onKey(F6)
    await Bun.sleep(5)
    expect(h.places()[1]).toEqual(expect.objectContaining({ items: [{ sessionId: h.id.open, place: "list" }] }))
    expect(h.places()[1]!.family).toBeUndefined()
    expect(h.app.sessionId).toBe(h.id.open)
    await h.app.onKey(F6)
    await Bun.sleep(5)
    expect(h.places()).toHaveLength(2)
  })

  test("the notice says how many went with it and how many still work", async () => {
    const h = await app((id) => ({ older: { launchedBy: id.open } }), { working: 1 })
    await h.type("/tuck\r")
    expect((await h.details()).join("\n")).toContain("Tucked away · with 1 more · 1 still working")
    expect(h.app.sessionId).toBe(h.id.recent)
    const asked = await app((id) => ({ older: { launchedBy: id.open } }), { waiting: 1 })
    await asked.type("/tuck\r")
    expect((await asked.details()).join("\n")).toContain("Tucked away · with 1 more · a question is still open")
  })

  test("whoever moved to another chat meanwhile is left there", async () => {
    let go = () => {}
    const h = await app(() => ({}), { hold: new Promise<void>((done) => { go = done }) })
    const tucked = h.type("/tuck\r")
    await Bun.sleep(5)
    for (const key of [LEFT, "\x1b[B", "\x1b[B", "\r"]) await h.app.onKey(key)
    expect(h.app.sessionId).toBe(h.id.older)
    go()
    await tucked
    await Bun.sleep(5)
    expect(h.app.sessionId).toBe(h.id.older)
  })

  test("a terminal that holds no list asks for it before it makes a new chat", async () => {
    const h = await app(() => ({}), { bare: true, profile: { sidebar: "hidden" } })
    await h.type("/tuck\r")
    expect(h.app.sessionId).toBe(h.id.recent)
  })

  test("with the setting off it stays open", async () => {
    const h = await app(() => ({}), { profile: { sidebarNextChat: false } })
    await h.type("/tuck\r")
    expect(h.places()).toHaveLength(1)
    expect(h.app.sessionId).toBe(h.id.open)
  })

  test("alt+t does it from the chat and keeps what was being written", async () => {
    const h = await app()
    await h.type("half a thought")
    await h.app.onKey("\x1bt")
    await Bun.sleep(5)
    expect(h.places()).toHaveLength(1)
    expect(h.app.sessionId).toBe(h.id.recent)
    expect(h.app.editor.text).toBe("")
    await h.app.onKey(F6)
    await Bun.sleep(5)
    expect(h.app.sessionId).toBe(h.id.open)
    expect(h.app.editor.text).toBe("half a thought")
  })
})

describe("leaving a chat for later", () => {
  test("/snooze reads the time, /snooze off brings it back", async () => {
    const h = await app(() => ({}), { profile: { sidebarNextChat: false } })
    await h.type("/snooze 2h\r")
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "later", until: NOW + 7_200_000 }])
    await h.type("/snooze off\r")
    expect(h.places()[1]!.items).toEqual([{ sessionId: h.id.open, place: "list" }])
  })

  test("alone it asks until when: a choice, or a time typed", async () => {
    const h = await app()
    await h.type("/snooze\r")
    expect(h.screen()).toMatch(/Tomorrow +tomorrow 9:00 AM/)
    expect(h.places()).toHaveLength(0)
    // The last row is the one to write a time on; from then on a digit is part of it.
    await h.app.onKey("6")
    await h.type("45m")
    expect(h.screen()).toMatch(/45m +12:45 PM/)
    await h.app.onKey("\r")
    expect(h.places()[0]!.items[0]).toMatchObject({ place: "later", until: NOW + 2_700_000 })
    await h.type("/snooze\r")
    await h.app.onKey("\x1b")
    expect(h.screen()).not.toContain("esc close")
    expect(h.places()).toHaveLength(1)
  })
})

describe("the keys that put away and take back", () => {
  const CTRL_Z = "\x1a"
  const CMD_SHIFT_S = "\x1b[115;10u"
  const CMD_SHIFT_L = "\x1b[108;10u"
  /** The app, with what ctrl+z does to the terminal counted. */
  const keys = async (make: Parameters<typeof app>[0] = undefined, options: Parameters<typeof app>[1] = {}) => {
    const count = { suspended: 0 }
    const h = await app(make, { terminal: { suspend() {}, resume() {}, suspendProcess: async () => { count.suspended++ } }, ...options })
    return { ...h, count }
  }

  for (const [name, seqs] of [["⌘⇧S", [CMD_SHIFT_S]], ["alt+t", ["\x1bt"]], ["alt+t as CSI u", ["\x1b[116;3u"]]] as const) for (const [back, seq] of [["alt+g", "\x1bg"], ["alt+g as CSI u", "\x1b[103;3u"], ["ctrl+z", CTRL_Z]] as const) test(`${name} tucks away, ${back} takes it back while the notice is new`, async () => {
    const h = await keys()
    await h.type("half a thought")
    for (const seq of seqs) await h.app.onKey(seq)
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "tucked" }])
    expect(h.app.sessionId).toBe(h.id.recent)
    expect(h.screen()).toContain("alt+g Undo")
    await h.app.onKey(seq)
    expect(h.places()[1]!.items).toEqual([{ sessionId: h.id.open, place: "list" }])
    expect([h.app.sessionId, h.app.editor.text, h.count.suspended]).toEqual([h.id.open, "half a thought", 0])
    // Once it is taken back the key is the terminal's again, and one press too many does not suspend.
    await h.app.onKey(CTRL_Z)
    expect([h.places().length, h.count.suspended]).toEqual([2, 0])
    expect(h.screen()).toContain("press it again to suspend")
    await h.app.onKey(CTRL_Z)
    expect([h.places().length, h.count.suspended]).toEqual([2, 1])
  })

  for (const [name, seqs] of [["⌘⇧L", [CMD_SHIFT_L]], ["alt+v", ["\x1bv"]], ["alt+v as CSI u", ["\x1b[118;3u"]]] as const) test(`${name} then Enter leaves it for later`, async () => {
    const h = await keys()
    for (const seq of [...seqs, "\r"]) await h.app.onKey(seq)
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "later", until: NOW + 3_600_000 }])
  })

  test("a number takes its row at once; the one without an hour is the fifth", async () => {
    const h = await keys()
    await h.app.onKey(CMD_SHIFT_L)
    await h.app.onKey("5")
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "later", until: null }])
    expect(h.app.editor.text).toBe("")
  })

  test("after another key, or a paste, ctrl+z suspends again and the notice names no key that fails", async () => {
    const h = await keys()
    await h.app.onKey(CMD_SHIFT_S)
    await h.app.onKey("a")
    expect(h.screen()).toContain("Tucked away")
    expect(h.screen()).not.toContain("Undo")
    await h.app.onKey(CTRL_Z)
    await h.app.onKey(CTRL_Z)
    expect([h.places().length, h.count.suspended]).toEqual([1, 1])
    const pasted = await keys()
    await pasted.app.onKey(CMD_SHIFT_S)
    await pasted.app.onInput("\x1b[200~some text\x1b[201~")
    await pasted.app.onKey(CTRL_Z)
    await pasted.app.onKey(CTRL_Z)
    expect([pasted.places().length, pasted.count.suspended]).toEqual([1, 1])
  })

  test("alt+g takes it back also after other keys, and says when there is nothing to take back", async () => {
    const h = await keys()
    await h.app.onKey("\x1bt")
    await h.type("text")
    await h.app.onKey("\x1bg")
    expect(h.places()[1]!.items).toEqual([{ sessionId: h.id.open, place: "list" }])
    expect(h.app.sessionId).toBe(h.id.open)
    await h.app.onKey("\x1bg")
    expect(h.places()).toHaveLength(2)
    expect(h.screen()).toContain("Nothing to undo")
  })

  test("several put away in a row are one undo, back at the chat it began from", async () => {
    const h = await keys()
    await h.app.onKey(CMD_SHIFT_S)
    await h.app.onKey(CMD_SHIFT_S)
    expect(h.app.sessionId).toBe(h.id.older)
    expect(h.screen()).toContain("Tucked away · 2 chats")
    await h.app.onKey(CTRL_Z)
    expect(h.places()[2]!.items).toEqual([{ sessionId: h.id.open, place: "list" }, { sessionId: h.id.recent, place: "list" }])
    expect(h.app.sessionId).toBe(h.id.open)
  })

  test("one tucked away and one left for later are two undos", async () => {
    const h = await keys()
    for (const seq of [CMD_SHIFT_S, CMD_SHIFT_L, "\r", CTRL_Z]) await h.app.onKey(seq)
    expect(h.places()[2]!.items).toEqual([{ sessionId: h.id.recent, place: "list" }])
  })

  test("ctrl+z pressed before the service answered undoes it, and does not suspend", async () => {
    let go = () => {}
    const h = await keys(undefined, { hold: new Promise<void>((done) => { go = done }) })
    const tucked = h.app.onKey(CMD_SHIFT_S)
    await Bun.sleep(5)
    const undone = h.app.onKey(CTRL_Z)
    await Bun.sleep(5)
    go()
    await Promise.all([tucked, undone])
    expect(h.places().map((command) => command.items[0]!.place)).toEqual(["tucked", "list"])
    expect([h.app.sessionId, h.count.suspended]).toEqual([h.id.open, 0])
  })

  test("ctrl+z pressed while a move fails takes back nothing older", async () => {
    let go = () => {}
    const late = new Promise<void>((done) => { go = done })
    const h = await keys(undefined, { refuse: (nth) => nth === 2 ? late : undefined })
    await h.app.onKey(CMD_SHIFT_S)
    const failing = h.app.onKey(CMD_SHIFT_S)
    await Bun.sleep(5)
    const undone = h.app.onKey(CTRL_Z)
    await Bun.sleep(5)
    go()
    await Promise.all([failing, undone])
    expect(h.places().map((command) => command.items[0]!.place)).toEqual(["tucked", "tucked"])
    expect(h.screen()).toContain("could not move it")
    // Asked for on its own, the older one is still there to take back.
    await h.app.onKey("\x1bg")
    expect(h.places()[2]!.items).toEqual([{ sessionId: h.id.open, place: "list" }])
  })

  test("a key the person gave another job keeps it", async () => {
    const dataDir = tempDir()
    writeFileSync(path.join(dataDir, "keybindings.json"), JSON.stringify({ "ctrl+z": "help", "f7": "session.tuck-undo" }))
    const h = await keys(undefined, { dataDir })
    await h.app.onKey(CMD_SHIFT_S)
    expect(h.screen()).toContain("f7 Undo")
    await h.app.onKey("\x1b[18~")
    expect(h.places()).toHaveLength(2)
  })

  test("the command menu names the one-press key, as the keyboard writes it", async () => {
    const h = await keys()
    await h.type("/tuck")
    expect(h.screen()).toContain("alt+t")
    const mac = await keys(undefined, { platform: "darwin" })
    await mac.type("/snooze")
    expect(mac.screen()).toContain("opt+v")
    expect(mac.screen()).not.toContain("ctrl+x ctrl")
  })

  test("a Mac that types † for Option+T tucks on an empty prompt, and types it inside text", async () => {
    const h = await keys(undefined, { platform: "darwin", keyboardLayout: () => "ABC" })
    await h.app.onKey("†")
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "tucked" }])
    await h.app.onKey("©")
    expect(h.places()[1]!.items).toEqual([{ sessionId: h.id.open, place: "list" }])
    const writing = await keys(undefined, { platform: "darwin", keyboardLayout: () => "ABC" })
    await writing.type("a")
    await writing.app.onKey("†")
    expect([writing.places().length, writing.app.editor.text]).toEqual([0, "a†"])
  })
})

for (const sidebarProjects of ["folder", "all"] as const) describe(`in the list (${sidebarProjects})`, () => {
  const open = async () => {
    const h = await app(() => ({}), { profile: { sidebarProjects } })
    for (let turn = 0; turn < 40 && !(sidebarProjects === "all" ? /[▾▸] .*app/ : /Old notes/).test(h.screen()); turn++) await Bun.sleep(5)
    await h.app.onKey(LEFT)
    return h
  }
  test("x tucks the row away, the row goes and the open chat stays; u brings it back", async () => {
    const h = await open()
    await h.app.onKey("\x1b[B")
    expect(h.screen()).toMatch(/x tuck/)
    await h.app.onKey("x")
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.recent, place: "tucked" }])
    expect(h.app.sessionId).toBe(h.id.open)
    expect(h.screen()).not.toContain("Landing page")
    // Enter acts on the row now picked, not on the notice's Undo.
    await h.app.onKey("u")
    expect(h.places()[1]!.items).toEqual([{ sessionId: h.id.recent, place: "list" }])
    expect(h.screen()).toContain("Landing page")
  })

  test("after x, Enter opens the row that took its place", async () => {
    const h = await open()
    await h.app.onKey("\x1b[B")
    await h.app.onKey("x")
    await h.app.onKey("\r")
    expect(h.places()).toHaveLength(1)
    expect(h.app.sessionId).toBe(h.id.older)
  })

  test("x x goes down the list without leaving it, and ctrl+z takes both back", async () => {
    const h = await open()
    await h.app.onKey("\x1b[B")
    await Promise.all([h.app.onKey("x"), h.app.onKey("x")])
    expect(h.places().map((command) => command.items[0]!.sessionId)).toEqual([h.id.recent, h.id.older])
    expect(h.screen()).toMatch(/x tuck l later u undo/)
    await h.app.onKey("\x1b[A")
    await h.app.onKey("\x1a")
    expect(h.places()[2]!.items.map((item) => item.sessionId)).toEqual([h.id.recent, h.id.older])
    expect(h.screen()).toContain("Landing page")
  })

  if (sidebarProjects === "all") test("x past the last chat of a project goes to the next project's chat and hides no project", async () => {
    const h = await open()
    h.chats[2]!.directory = "/work/site"
    await h.app.onEvent({ type: "session.activity", gseq: 1, at: NOW, sessionId: h.id.older, directory: "/work/site", title: "Old notes", state: "idle", updatedAt: NOW - 9000 } as never)
    h.screen()
    await h.app.onKey("\x1b[B")
    for (let press = 0; press < 4; press++) await h.app.onKey("x")
    expect(h.places().slice(0, 2).map((command) => command.items[0]!.sessionId)).toEqual([h.id.recent, h.id.older])
    expect(h.places().every((command) => command.items[0]!.place === "tucked")).toBe(true)
    expect(h.screen()).not.toContain("hid ")
  })

  test("the open chat tucked from its row leaves the keyboard in the list", async () => {
    const h = await open()
    await h.app.onKey("x")
    expect(h.app.sessionId).toBe(h.id.recent)
    await h.app.onKey("x")
    expect(h.places().map((command) => command.items[0]!.sessionId)).toEqual([h.id.open, h.id.recent])
    expect(h.app.sessionId).toBe(h.id.older)
  })

  test("x x at once on the open chat ends in one that is still in the list", async () => {
    const h = await open()
    await Promise.all([h.app.onKey("x"), h.app.onKey("x")])
    expect(h.places().map((command) => command.items[0]!.sessionId)).toEqual([h.id.open, h.id.recent])
    expect(h.app.sessionId).toBe(h.id.older)
  })

  test("l asks until when", async () => {
    const h = await open()
    await h.app.onKey("l")
    expect(h.screen()).toContain("In 3 hours")
    await h.app.onKey("\r")
    expect(h.places()[0]!.items).toEqual([{ sessionId: h.id.open, place: "later", until: NOW + 3_600_000 }])
    expect(h.app.sessionId).toBe(h.id.recent)
  })
})
