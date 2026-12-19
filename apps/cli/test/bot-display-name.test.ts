import { expect, test } from "bun:test"
import { parseAgentFile } from "../../../packages/packages/src/agents"
import { applyBotFields } from "../../../packages/daemon/src/bot-service"
import { botFormKey, botFormProblems, botSaveFields, editBotForm, newBotForm } from "../src/view/bot-form"
import { botListText, botShowText, botViews } from "../src/bot-output"
import { homeBotEntries } from "../src/view/home-bots"
import { renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { textWidth } from "../src/view/wrap"
import { SIDEBAR_WIDTH } from "../src/view/sidebar"

const identity = { displayName: "Ágil Review", origin: "mendcode", shape: "diamond", color: "warning" } as const
const bot = { name: "agil-review", identity, description: "Reviews code", file: "/d/agil-review.md", state: "working", projects: [] } as const
const report = { bots: [{ ...bot, projects: [] }], external: [], problems: [] }
const plain = (line: { text: string }[]) => line.map((span) => span.text).join("")

test("the file round trips a display name while keeping its identifier", () => {
  const text = applyBotFields("---\nname: agil-review\ndescription: Reviews code\n---\n", { prompt: "Review.", displayName: identity.displayName })!
  expect(parseAgentFile({ text, stem: bot.name, file: bot.file, source: "user" })).toMatchObject({ agent: { name: bot.name, bot: { displayName: identity.displayName } } })
  const cleared = applyBotFields(text, { prompt: "Review." })!
  expect(cleared).not.toContain("displayName")
  for (const displayName of ["x".repeat(41), "bad\nname", "bad\u001bname", "bad\u2028name", "bad\u202ename"]) {
    const invalid = applyBotFields(text, { prompt: "Review.", displayName })!
    expect(parseAgentFile({ text: invalid, stem: bot.name, file: bot.file, source: "user" })).toHaveProperty("problem")
  }
})

test("a bot chat has one keyboard target with Bots visible and remains decorated in Active", () => {
  const session = { sessionId: "s", title: "Fix", directory: "/work", state: "generating", queued: 0, updatedAt: 100 } as const
  const bots = { ...report, bots: [{ ...report.bots[0]!, projects: [{ directory: "/work", state: "working" as const, sessions: [{ sessionId: "s" as never, title: "Fix", status: "running", updatedAt: 100 }] }] }] }
  const input: MultiInput = { sessions: [session as never], bots, current: "s", directory: "/work", focused: true, selected: "s", height: 30, now: 100, sections: ["bots", "projects"], scope: "all", icons: false, open: new Map(), chatLook: () => ({ name: identity.displayName, color: "warning" }) }
  expect(renderMultiSidebar(input).hits.filter((hit) => hit.id === "s")).toHaveLength(1)
  const active = renderMultiSidebar({ ...input, sections: ["projects"], activeOnly: true })
  expect(active.hits.filter((hit) => hit.id === "s")).toHaveLength(1)
  expect(active.rows.map(plain).join("\n")).toContain("Fix Ágil Review")
})

test("plain lists reserve no icon column and each look is resolved once per drawing", () => {
  const sessions = ["First", "Second"].map((title, at) => ({ sessionId: `s${at}`, title, directory: "/work", state: "idle", queued: 0, updatedAt: 100 }))
  const input: MultiInput = { sessions: sessions as never, current: "s0", directory: "/work", focused: false, height: 16, now: 100, sections: ["projects"], scope: "all", icons: false, open: new Map(), style: "quiet" }
  const baseline = renderMultiSidebar(input).rows.map(plain)
  const calls: string[] = []
  expect(renderMultiSidebar({ ...input, chatLook: (id) => { calls.push(id); return undefined } }).rows.map(plain)).toEqual(baseline)
  expect(calls).toEqual(["s0", "s1"])
})

test("creation preserves capitals and derives only the identifier; edits keep it fixed", () => {
  const form = botFormKey(newBotForm({}), "Ágil Review").form!
  expect(botFormProblems(form)).toEqual({})
  expect(botSaveFields(form)).toMatchObject({ name: "agil-review", displayName: "Ágil Review" })
  expect(botSaveFields(editBotForm({ bot: report.bots[0] as never, prompt: "Review." }))).toMatchObject({ name: bot.name, displayName: identity.displayName, create: false })
  expect(botFormProblems({ ...form, displayName: "x".repeat(41) })).toHaveProperty("displayName")
})

test("CLI and home use the visible name, keeping command lookup stable", () => {
  expect(botListText(report, 100)).toContain(identity.displayName)
  expect(botShowText(botViews(report)[0]!, 100)).toContain(`identifier: ${bot.name}`)
  expect(homeBotEntries(report, false)[0]).toMatchObject({ name: identity.displayName, id: `home-bot:mendcode:${bot.name}` })
})

test("Projects uses the supplied chat look, preserves title and state, and clips the bot first", () => {
  for (const style of ["classic", "quiet"] as const) {
    const input: MultiInput = { sessions: [{ sessionId: "s", title: "Fix", directory: "/work", state: "waiting_approval", queued: 0, updatedAt: 100 } as never], current: "s", directory: "/work", focused: false, height: 16, now: 100, bots: report, sections: ["projects", "bots"], scope: "all", icons: false, open: new Map(), style, chatLook: () => ({ name: identity.displayName, shape: identity.shape, color: identity.color }) }
    const drawn = renderMultiSidebar(input)
    const line = drawn.rows.find((row) => plain(row).includes("Fix"))!
    expect(plain(line)).toContain("Fix Ágil Review")
    expect(line.some((span) => span.text.includes("Ágil Review") && span.fg === "warning")).toBe(true)
    expect(line.some((span) => span.fg === "warning" && span.text.includes("?"))).toBe(true)
    const long = renderMultiSidebar({ ...input, chatLook: () => ({ name: "x".repeat(40), color: "warning" }) }).rows.find((row) => plain(row).includes("Fix"))!
    expect(plain(long)).toContain("Fix ")
    expect(plain(long)).not.toContain("x".repeat(40))
    expect(textWidth(plain(long))).toBe(SIDEBAR_WIDTH)
    const botRow = drawn.rows.find((row) => plain(row).includes("Ágil Review") && !plain(row).includes("Fix"))!
    expect(plain(botRow)).toContain("+")
  }
})
