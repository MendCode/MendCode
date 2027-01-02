import { afterAll, expect, test } from "bun:test"
import type { BotInfo } from "@mendcode/protocol"
import { botFormKey, botFormProblems, botFormRows, botFormTakesText, botSaveFields, editBotForm, newBotForm, renderBotForm, type BotFormRow, type BotFormState } from "../src/view/bot-form"
import { textWidth } from "../src/view/wrap"
import { parseStartup, prepareStartup } from "../src/startup"
import { runBotAutomation } from "../src/bot-automation"
import { appHarness, cleanTemps, conversation, ids, plain, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)
const devices = [{ id: "Office-1", name: "Studio" }]
const home = { directory: "~/Work files", deviceId: "Office-1" }
const bot: BotInfo = { name: "calm", description: "Review", file: "/d/agents/calm.md", identity: { origin: "mendcode", home }, projects: [], state: "idle" }
const on = (form: BotFormState, row: BotFormRow) => ({ ...form, row: botFormRows(form).indexOf(row) })
const press = (form: BotFormState, ...keys: string[]) => keys.reduce((next, key) => botFormKey(next, key).form!, form)
const draw = (form: BotFormState, width = 100, ascii = false) => renderBotForm({ form, width, height: 26, ascii }).map(plain)

test("Folder follows Model; a single computer needs no selector or save field", () => {
  const form = on(newBotForm({ name: "calm" }), "folder")
  expect(botFormRows(form).slice(5, 8)).toEqual(["model", "folder", "permission"])
  expect(botFormTakesText(form)).toBe(true)
  expect(draw(form).join("\n")).toContain("optional; chats open in the current folder")
  expect(botSaveFields(form)).not.toHaveProperty("home")
  expect(botSaveFields(press(form, "~/a b x", "\x7f")).home).toEqual({ directory: "~/a b " })
  expect(botFormProblems(press(form, " ")).folder).toBeDefined()
  expect(botFormProblems(press(form, "x".repeat(4096)))).toEqual({})
  expect(botFormProblems(press(form, "x".repeat(4097))).folder).toBeDefined()
})

test("Device cycles both ways, requires a folder, and sends the exact id, not the label", () => {
  const form = on(newBotForm({ name: "calm", devices }), "folder")
  const local = press(form, "\t")
  expect(botFormTakesText(local)).toBe(false)
  expect(draw(local).join("\n")).toContain("‹ This computer ›")
  const remote = press(local, "\x1b[C")
  expect(draw(remote).join("\n")).toContain("a device needs a folder")
  expect(botFormKey(on(remote, "buttons"), "\r").form?.row).toBe(remote.row)
  expect(press(remote, "\x1b[D").device).toEqual(local.device)
  expect(botSaveFields(press(form, home.directory, "\r", "\x1b[D")).home).toEqual(home)
})

test("edit prefills both fields and preserves an offline id until explicitly changed or cleared", () => {
  const form = editBotForm({ bot, prompt: "", devices })
  expect(form.device.name).toBe("Studio")
  expect(form.folder).toBe(home.directory)
  const offline = editBotForm({ bot, prompt: "", devices: [{ name: "Studio", id: "other" }] })
  expect(draw(offline).join("\n")).toContain("Office-1 (offline)")
  expect(botSaveFields(offline).home).toEqual(home)
  expect(botSaveFields(press(on(form, "folder"), "\x15", "\t", "\x1b[D")).home).toBe("")
  expect(botSaveFields(editBotForm({ bot: { ...bot, identity: { origin: "mendcode" } }, prompt: "" }))).not.toHaveProperty("home")
})

test("wide, narrow and ASCII forms keep both rows inside the frame", () => {
  for (const width of [50, 100]) for (const ascii of [true, false]) {
    const lines = draw(on(editBotForm({ bot, prompt: "", devices }), "device"), width, ascii)
    expect(lines.every((line) => textWidth(line) <= width)).toBe(true)
    expect(lines.join("\n")).toContain(ascii ? "< Studio >" : "‹ Studio ›")
    expect(lines.join("\n")).toContain(home.directory)
    expect(lines.join("\n")).toContain("picks the computer for new chats")
  }
})

function terminal(message?: string) {
  const h = appHarness({ dataDir: tempDir(), directory: "/here", width: 140, height: 34, mode: "balanced", reply(command) {
    if (command.type === "bot.list") return { ok: true, result: { bots: [bot], external: [], problems: [] } }
    if (command.type === "sync.control") return { ok: true, result: { connected: true, remote: "Studio", deviceId: home.deviceId } }
    if (command.type === "bot.file") return { ok: true, result: { prompt: "Review" } }
    if (command.type === "session.list") return { ok: true, result: { sessions: [] } }
    if (command.type === "session.create") return message ? { ok: false, error: { code: "forbidden", message } } : { ok: true, result: { sessionId: ids("session") } }
    return undefined
  } })
  h.app.applySettings({ experimental: { bots: true } })
  conversation(h.sessionId, (event) => h.app.onEvent(event)).exchange("Hi", "Hello")
  return h
}

test("the sidebar opens the home without a folder picker or a second agent selection", async () => {
  const h = terminal()
  await h.type("/bot open calm\r")
  await h.type("\x1b")
  h.app.render()
  await h.type("\x1b[D")
  await h.type("b")
  h.app.render()
  await h.type("n")
  expect(h.sentOf("session.create")).toEqual([{ type: "session.create", agent: "calm", title: "", reuseEmpty: true }])
  expect(h.sentOf("session.agent.set")).toHaveLength(0)
  expect(h.sentOf("sync.control")).toHaveLength(0)
})

for (const own of [true, false]) test(`with a worktree for every new session, the chat made after tucking the last one ${own ? "stays in the bot's usual folder" : "still gets one without a usual folder"}`, async () => {
  const open = ids("session")
  const created = ids("session")
  const chat = { sessionId: open, title: "Report", directory: "/here", createdAt: 1, updatedAt: 2, lastHumanAt: 2, lastSeq: 4, state: "idle", queued: 0, agent: "calm" }
  let tucked = false
  const h = appHarness({ dataDir: tempDir(), directory: "/here", sessionId: open, width: 140, height: 34, mode: "balanced", profile: { sidebar: "shown" }, reply(command) {
    if (command.type === "bot.list") return { ok: true, result: { bots: [own ? bot : { ...bot, identity: { origin: "mendcode" } }], external: [], problems: [] } }
    if (command.type === "session.list") return { ok: true, result: { sessions: tucked ? [] : [chat] } }
    if (command.type === "session.place") { tucked = true; return { ok: true, result: { moved: [{ sessionId: open, place: "list" }], working: 0, waiting: 0 } } }
    if (command.type === "session.create") return { ok: true, result: { sessionId: created } }
    return undefined
  } })
  h.app.applySettings({ onboarded: true, tier: "balanced", experimental: { bots: true }, git: { newSessionWorktree: true } })
  await h.type("/sessions\r")
  await h.app.onKey("\x1b")
  h.app.render()
  await Bun.sleep(0)
  h.app.render()
  await h.type("/tuck\r")
  await Bun.sleep(0)
  expect(h.app.sessionId).toBe(created)
  expect("directory" in h.sentOf("session.create")[0]!).toBe(!own)
  expect(h.sentOf("project.rest").some((command) => "operation" in command.input && command.input.operation === "current")).toBe(!own)
})

test("only opening the form asks for devices, once", async () => {
  const h = terminal()
  expect(h.sentOf("sync.control")).toHaveLength(0)
  await h.type("/bot edit calm\r")
  expect(h.text().join("\n")).toContain("‹ Studio ›")
  h.app.render()
  expect(h.sentOf("sync.control")).toHaveLength(1)
  await h.type("\x1b")
})

for (const message of ["Studio is offline", "[BOT]: the usual folder is missing or inaccessible"]) test(`the bot page reports ${message} and never falls back`, async () => {
  const h = terminal(message)
  await h.type("/bot open calm\r")
  await h.type("n")
  expect(h.sentOf("session.create")).toEqual([{ type: "session.create", agent: "calm", title: "", reuseEmpty: true }])
  expect(h.app.sessionId).toBe(h.sessionId)
  expect(h.text().join("\n")).toContain(message.replace("[BOT]: ", ""))
  await h.type("\x1b")
})

test("--agent opens the resolved home unless the person named a project", async () => {
  for (const explicit of [true, false]) {
    const startup = parseStartup(["--agent", "calm", ...(explicit ? ["--cwd", "/here"] : [])])
    const created = ids("session")
    const result = await prepareStartup({ async send(command) {
      if (command.type === "agents.list") return { ok: true, result: { agents: [{ name: "calm", trusted: true, bot: { home } }] } }
      if (command.type === "session.get") return { ok: true, result: { session: { directory: "/resolved" } } }
      expect(command).toMatchObject({ type: "session.create", agent: "calm" })
      expect("directory" in command).toBe(explicit)
      return { ok: true, result: { sessionId: created } }
    } }, startup, "/here")
    expect(result.directory).toBe(explicit ? "/here" : "/resolved")
  }
})

test("bot send starts a chat at home, or in the current folder for a bot without one", async () => {
  for (const identity of [bot.identity, { origin: "mendcode" }]) {
    const created = ids("session")
    const code = await runBotAutomation({ directory: "/here", now: Date.now, result: () => 1, fail: () => 1, run: async () => 0, async request(command) {
      if (command.type === "bot.list") return { ok: true, result: { bots: [{ ...bot, identity }], external: [], problems: [] } }
      expect(command).toEqual({ type: "session.create", agent: "calm", title: "", ...("home" in identity ? {} : { directory: "/here" }) })
      return { ok: true, result: { sessionId: created } }
    } }, { kind: "agent.bot-send", name: "calm", text: "Hi", wait: false, fresh: true, json: false })
    expect(code).toBe(0)
  }
})
