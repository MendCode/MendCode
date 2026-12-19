import { expect, test } from "bun:test"
import { parseAgentFile } from "../../../packages/packages/src/agents"
import { applyBotFields } from "../../../packages/daemon/src/bot-service"
import { botFormKey, botFormProblems, botSaveFields, editBotForm, newBotForm } from "../src/view/bot-form"
import { botListText, botShowText, botViews } from "../src/bot-output"
import { homeBotEntries } from "../src/view/home-bots"
import { renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"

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

test("a bot chat has one keyboard target with Bots visible and stays under its bot in Active", () => {
  const session = { sessionId: "s", title: "Fix", directory: "/work", state: "generating", queued: 0, updatedAt: 100 } as const
  const bots = { ...report, bots: [{ ...report.bots[0]!, projects: [{ directory: "/work", state: "working" as const, sessions: [{ sessionId: "s" as never, title: "Fix", status: "running", updatedAt: 100 }] }] }] }
  const input: MultiInput = { sessions: [session as never], bots, current: "s", directory: "/work", focused: true, selected: "s", height: 30, now: 100, sections: ["bots", "projects"], scope: "all", icons: false, open: new Map() }
  expect(renderMultiSidebar(input).hits.filter((hit) => hit.id === "s")).toHaveLength(1)
  const active = renderMultiSidebar({ ...input, activeOnly: true })
  expect(active.hits.filter((hit) => hit.id === "s")).toHaveLength(1)
  const rows = active.rows.map(plain)
  expect(rows.findIndex((row) => row.includes("Fix"))).toBe(rows.findIndex((row) => row.includes("Ágil Review")) + 1)
  expect(rows.join("\n")).not.toContain("Projects")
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
