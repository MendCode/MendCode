import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { Goal } from "@mendcode/protocol"
import { commandAt, commandField, SLASH_COMMANDS, slashSuggestions, type SlashCommand } from "../src/view/commands"
import { argumentMatches, argumentTable, hintWords } from "../src/view/slash-arguments"
import { FIELDS, NO_ARGUMENTS, type SlashKnown } from "../src/view/slash-fields"
import { DEFAULT_TUI_PROFILE } from "../src/view/tui-profile"
import { createTranscript } from "../src/view/transcript"
import { glyphs, setTheme, themeSelection } from "../src/ui/theme"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterEach(cleanTemps)
const known = (patch: Partial<SlashKnown> = {}): SlashKnown => ({ profile: DEFAULT_TUI_PROFILE, settings: { tier: "balanced" } as SlashKnown["settings"], ...patch })
const goal = (patch: Partial<Goal> = {}) => ({ goalId: ids("goal"), sessionId: ids("session"), objective: "x", status: "active", tokensUsed: 0, timeUsedSeconds: 0, createdAt: NOW, updatedAt: NOW, ...patch }) as Goal
const field = (text: string, custom: SlashCommand[] = []) => commandField(commandAt(text, custom))
const custom = (name: string, hint?: string): SlashCommand => ({ name, group: "more", aliases: [], summary: "", custom: true, ...(hint ? { hint } : {}) })

describe("every command declares what it expects", () => {
  test("a command is either in FIELDS or in NO_ARGUMENTS, and neither names a command that does not exist", () => {
    const names = new Set(SLASH_COMMANDS.map((command) => command.name))
    expect([...names].filter((name) => !(name in FIELDS) && !NO_ARGUMENTS.has(name))).toEqual([])
    expect([...names].filter((name) => name in FIELDS && NO_ARGUMENTS.has(name))).toEqual([])
    expect([...NO_ARGUMENTS, ...Object.keys(FIELDS).map((key) => key.split(" ")[0]!)].filter((name) => !names.has(name))).toEqual([])
    expect(argumentTable().map(({ key }) => key.split(" ")[0]!).filter((name) => !(name in FIELDS))).toEqual([])
  })

  test("a command whose handler reads its arguments is in FIELDS", () => {
    const source = readFileSync(path.join(import.meta.dir, "../src/ui/app/slash.ts"), "utf8")
    const blocks = source.split(/\n(?=      case ")/).slice(1)
    const missing: string[] = []
    let labels: string[] = []
    for (const block of blocks) {
      labels.push(...[...block.matchAll(/^      case "([\w-]+)"/gm)].map((match) => match[1]!))
      // A label with nothing under it falls through to the next one.
      if (/^      case "[\w-]+":\s*$/.test(block)) continue
      if (/parsed\.args/.test(block)) missing.push(...labels.filter((name) => NO_ARGUMENTS.has(name)))
      labels = []
    }
    // `/today` and `/console` read them only to say that they take none, and `/new` only to skip its card: it ignores the text.
    expect(missing.filter((name) => !["today", "console", "new"].includes(name))).toEqual([])
  })

  test("every field has a short label and a guide of one line, and every word says what it does and what follows it", () => {
    for (const [key, { label, hint }] of Object.entries(FIELDS)) {
      expect([key, label.length > 0 && label.length <= 14, hint.length > 0 && hint.length <= 60 && !hint.includes("\n")]).toEqual([key, true, true])
    }
    const table = argumentTable()
    const keys = new Set(table.map(({ key }) => key))
    const silent = table.flatMap(({ key, words }) => words.filter((word) => !word.summary || word.more && !keys.has(`${key} ${word.word}`) && !keys.has(`${key} *`) && !/: [<[]/.test(word.summary)).map((word) => `${key} ${word.word}`))
    expect(silent).toEqual([])
    // Two words of one command never share their phrase; the themes are named by their word alone.
    const repeated = table.filter(({ key }) => key !== "theme").flatMap(({ key, words }) => words.filter((word, at) => words.findIndex((other) => other.summary === word.summary) !== at).map((word) => `${key} ${word.word}`))
    expect(repeated).toEqual([])
  })
})

describe("a command that exists", () => {
  test("is known by its name or alias, in any case, and a path or an unknown word is not one", () => {
    expect(commandAt("/goal")).toMatchObject({ command: { name: "goal" }, end: 5 })
    expect(commandAt("/GOAL fix it")).toMatchObject({ end: 5, args: "fix it" })
    for (const text of ["/Users/me/app", "/goalx", "/", "goal", " /goal", "/nothere x"]) expect(commandAt(text)).toBeUndefined()
    expect(commandAt("/deploy now", [custom("deploy")])).toMatchObject({ command: { name: "deploy" }, args: "now" })
  })

  test("names its field after the space; the guide leaves with the first character", () => {
    expect(field("/goal")).toBeUndefined()
    expect(field("/goal ")).toEqual({ label: "objective", hint: FIELDS.goal!.hint })
    expect(field("/goal move the checkout")).toEqual({ label: "objective" })
    expect(field("/help ")).toBeUndefined()
    expect(field("/goal budget ")).toEqual({ label: "budget", hint: "50k, 1.5m or off" })
    expect(field("/reviews open ")).toEqual({ label: "open", hint: "<id>" })
  })

  test("of a package says its argument-hint, and a plain choice is offered as words", () => {
    expect(field("/release-notes ", [custom("release-notes", "<version>")])).toEqual({ label: "arguments", hint: "<version>" })
    expect(field("/release-notes ", [custom("release-notes")])).toBeUndefined()
    expect(hintWords("[staging|production]")).toEqual(["staging", "production"])
    expect(hintWords("<version> [notes]")).toEqual([])
    expect(slashSuggestions("/deploy pro", [custom("deploy", "[staging|production]")]).map((item) => item.name)).toEqual(["deploy production"])
  })
})

describe("the words that fit now", () => {
  const words = (command: string, args: string, state: SlashKnown) => argumentMatches(command, args, state).map((match) => match.word)
  test("/goal offers what its state allows, and a sentence puts the words away", () => {
    expect(words("goal", "", known())).toEqual([])
    expect(words("goal", "", known({ goal: goal() }))).toEqual(["pause", "edit", "budget", "cancel"])
    expect(words("goal", "", known({ goal: goal({ status: "paused" }) }))).toEqual(["resume", "edit", "budget", "cancel"])
    expect(words("goal", "", known({ goal: goal({ status: "complete" }) }))).toEqual(["cancel"])
    expect(words("goal", "pause the old jobs", known({ goal: goal() }))).toEqual([])
    expect(words("goal", "move", known({ goal: goal() }))).toEqual([])
  })

  test("the value in force is marked when it is known", () => {
    const now = (command: string, args: string, state: SlashKnown) => argumentMatches(command, args, state).filter((match) => match.now).map((match) => match.word)
    expect(now("tier", "", known())).toEqual(["balanced"])
    expect(now("activity", "", known({ profile: { ...DEFAULT_TUI_PROFILE, activityPlacement: "above" } }))).toEqual(["above"])
    expect(now("vim", "", known({ profile: { ...DEFAULT_TUI_PROFILE, vimMode: true } }))).toEqual(["on"])
    expect(now("compaction", "mode ", known())).toEqual(["ahead"])
    expect(now("permissions", "", known({ permission: "smart" }))).toEqual(["smart"])
    expect(now("goal", "", known({ goal: goal() }))).toEqual([])
  })
})

describe("in the prompt", () => {
  test("the rule names the field and the guide goes away on typing", async () => {
    const h = appHarness()
    await h.type("/rename ")
    expect(h.text().join("\n")).toContain("rename · title")
    expect(h.text().join("\n")).toContain(FIELDS.rename!.hint)
    await h.type("new name")
    expect(h.text().join("\n")).toContain("rename · title")
    expect(h.text().join("\n")).not.toContain(FIELDS.rename!.hint)
  })

  test("a word that had no match is offered once the goal's state allows it, with the line as it was", async () => {
    const h = appHarness()
    const chat = conversation(h.sessionId, (event) => h.app.onEvent(event))
    const set = goal({ sessionId: h.sessionId })
    chat.emit({ type: "goal.changed", change: "created", goal: set, by: "user" })
    await h.type("/goal res")
    expect(h.text().join("\n")).not.toContain("/goal resume")
    chat.emit({ type: "goal.changed", change: "status", goal: { ...set, status: "paused" }, by: "user" })
    h.app.render()
    expect(h.text().join("\n")).toContain("/goal resume")
  })

  test("Enter never takes a goal's word from who is describing a goal; the arrows choose one", async () => {
    const h = appHarness()
    conversation(h.sessionId, (event) => h.app.onEvent(event)).emit({ type: "goal.changed", change: "created", goal: goal({ sessionId: h.sessionId }), by: "user" })
    await h.type("/goal ")
    expect(h.text().join("\n")).toContain("/goal pause")
    await h.type("pa")
    await h.type("\r")
    expect(h.sent.some((command) => command.type === "goal.update")).toBe(false)
    expect(h.sent).toContainEqual(expect.objectContaining({ type: "goal.set", objective: "pa" }))
    h.app.editor.clear()
    await h.type("/goal ")
    await h.type("\x1b[B")
    await h.type("\r")
    expect(h.sent).toContainEqual(expect.objectContaining({ type: "goal.update", status: "paused" }))
  })
})

describe("the sent message", () => {
  test("paints a command that exists, in the accent where the theme's primary is the colour of text, and leaves a path alone", () => {
    const before = themeSelection()
    try {
      setTheme("mendcode")
      const sessionId = ids("session")
      const transcript = createTranscript({ glyphs: glyphs({}), mode: "balanced", now: () => NOW, commandOf: (text) => commandAt(text)?.end })
      const chat = conversation(sessionId, (event) => transcript.apply(event))
      chat.exchange("/review branch", "done")
      chat.exchange("/Users/me/app", "done")
      const spans = transcript.viewport(80, 40).flatMap((line) => line.spans)
      expect(spans.find((span) => span.text.startsWith("/review"))).toMatchObject({ text: "/review", fg: "accent", bold: true })
      expect(spans.find((span) => span.text.startsWith("/Users"))?.fg).not.toBe("accent")
    } finally { setTheme(before) }
  })
})
