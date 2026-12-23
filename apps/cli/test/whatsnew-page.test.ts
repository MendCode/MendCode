import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { listedChanges } from "../src/changelog"
import type { Line } from "../src/ui/theme"
import { emptyPreferences, highlights, localHighlights, type HighlightFacts } from "../src/whats-new-highlights"
import { createWhatsNewState, exampleLine, renderWhatsNewPage, whatsNewCostText, whatsNewKey, whatsNewMatches, type WhatsNewState } from "../src/view/whatsnew-page"
import { lineWidth } from "../src/view/wrap"

const DOWN = "\x1b[B"
const UP = "\x1b[A"
const ALL_FACTS: HighlightFacts = { hubChats: 2, folders: 3, chats: 5, bots: true }
const NO_FACTS: HighlightFacts = { hubChats: 0, folders: 1, chats: 1, bots: false }
const CHANGES = [
  ...["New", "Fixed", "Changed", "Other"].flatMap((group) => Array.from({ length: 10 }, (_, index) => ({ id: `${group}${index}`, section: "v0.0.22", group, current: true, fresh: true, text: `${group} item ${index} keeps every complete word of its description, however long the sentence that tells it becomes on a narrow screen` }))),
  ...Array.from({ length: 60 }, (_, index) => ({ id: `old${index}`, section: "v0.0.21 · 2026-11-27", group: "New", current: false, fresh: true, text: `Earlier item ${index}` })),
]
const page = (facts = ALL_FACTS): WhatsNewState => createWhatsNewState({ all: false, version: "0.0.22", changes: CHANGES.map((change) => ({ ...change })), picks: localHighlights(facts, emptyPreferences()) })
const draw = (state: WhatsNewState, width: number, height = 30) => renderWhatsNewPage({ state, width, height, ascii: false })
const words = (line: Line) => line.map((span) => span.text).join("")
const text = (state: WhatsNewState, width: number, height = 30) => draw(state, width, height).map(words)
const press = (state: WhatsNewState, ...keys: string[]) => keys.reduce((next, key) => whatsNewKey(next, key).state, state)
/** The background of every cell of a row. */
const fills = (line: Line) => line.flatMap((span) => Array.from({ length: lineWidth([span]) }, () => span.bg))
const listWidth = (rows: string[]) => rows[2]!.indexOf("│")

describe("the drawing", () => {
  test.each([170, 100, 60])("at %i columns every row is exactly as wide as the screen, and the keys are the last one", (width) => {
    for (const state of [page(), press(page(), "\r"), press(page(), "/", "i", "t"), page(NO_FACTS)]) {
      const rows = draw(state, width)
      expect(rows).toHaveLength(30)
      expect(rows.map(lineWidth)).toEqual(Array(30).fill(width))
      expect(words(rows.at(-1)!)).toMatch(/esc (exit|back|clear)/)
      expect(words(rows[0]!)).not.toContain("esc")
    }
  })

  test.each([170, 100, 60])("at %i columns the header has the version on the left and its changes by kind on the right, never every version's", (width) => {
    const rows = text(page(), width)
    expect(rows[0]).toMatch(/^ +What's new +(MendCode )?0\.0\.22 .* 10 new · 10 fixed · 10 changed( · 10 more)? +$/)
    expect(rows.join("\n")).toContain("40 changes")
    expect(rows.join("\n")).not.toContain("100 changes")
  })

  test.each([170, 100, 60])("at %i columns the picked row is filled from edge to edge", (width) => {
    const state = page()
    for (const selected of [0, 4, state.picks.length]) {
      const rows = draw({ ...state, selected }, width)
      const edge = width >= 100 ? listWidth(rows.map(words)) : width
      const filled = rows.filter((row) => fills(row).slice(0, edge).some((bg) => bg === "element"))
      expect(filled).toHaveLength(1)
      expect(fills(filled[0]!).slice(0, edge)).toEqual(Array(edge).fill("element"))
    }
  })

  test.each([170, 100, 60])("at %i columns the buttons share one row, each with its own fill and the first one standing out", (width) => {
    const state = press(page(), ...(width < 100 ? ["\r"] : []))
    const rows = draw(state, width)
    const row = rows.find((line) => words(line).includes("try it now"))!
    expect(words(row)).toMatch(/▸ try it now {3}read more {3}not for me/)
    const spans = row.filter((span) => /try it now|read more|not for me/.test(span.text))
    expect(spans.map((span) => span.bg)).toEqual(["primary", "element", "element"])
    expect(new Set(state.hits!.filter((hit) => "button" in hit.target).map((hit) => hit.row)).size).toBe(1)
    const next = draw(press(state, "\t"), width).find((line) => words(line).includes("try it now"))!
    expect(next.filter((span) => /try it now|read more|not for me/.test(span.text)).map((span) => span.bg)).toEqual(["element", "primary", "element"])
  })

  test("the example sits in a closed frame with its title on the border, its command in bold and its checks in green", () => {
    const rows = draw(page(), 170)
    const lines = rows.map(words)
    const top = lines.findIndex((line) => /┌─ how it looks ─+┐/.test(line))
    const bottom = lines.findIndex((line) => /└─+┘/.test(line))
    expect(bottom - top).toBe(highlights.find((highlight) => highlight.id === "move")!.example.length + 1)
    expect(rows[top + 1]!.find((span) => span.text === "$ mendcode move")).toMatchObject({ bold: true })
    expect(rows.slice(top + 2, bottom).every((row) => row.some((span) => span.text === "✓" && span.fg === "success"))).toBe(true)
  })

  test.each([170, 100])("at %i columns the rule goes down without a gap to the row over the keys", (width) => {
    const rows = text(page(), width)
    const column = listWidth(rows)
    expect(rows.slice(2, -1).every((row) => row[column] === "│")).toBe(true)
    expect(rows.at(-1)![column]).not.toBe("│")
  })

  test("sections are muted capitals; unseen rows carry a dot, seen ones a muted circle, fixes a green check", () => {
    const state = page()
    state.picks[1]!.seen = true
    const rows = draw(state, 100)
    for (const heading of ["FOR YOU", "FIXED FOR YOU", "EVERYTHING"]) expect(rows.flat().find((span) => span.text.trim() === heading)).toMatchObject({ fg: "muted" })
    const mark = (title: string) => rows.find((row) => words(row).includes(title))!.find((span) => /^[●○✓]$/.test(span.text))
    expect(mark(state.picks[0]!.title!)).toMatchObject({ text: "●", fg: "info" })
    expect(mark(state.picks[1]!.title!)).toMatchObject({ text: "○", fg: "muted" })
    expect(mark("Pages that closed")).toMatchObject({ text: "✓", fg: "success" })
    expect(words(rows.at(-1)!)).toMatch(/● ○ ○ ○ {2}1 of 4 seen +$/)
  })

  test("the list has no change in it: they are on the right once Everything is picked, over the whole width left", () => {
    expect(text(page(), 100).join("\n")).not.toContain("New item")
    const state = press({ ...page(), wide: true }, "G")
    const rows = text(state, 100)
    const column = listWidth(rows)
    const first = rows.find((row) => row.includes("New item 0"))!
    expect(first.indexOf("New item 0")).toBeGreaterThan(column)
    expect(first.trimEnd().length).toBeGreaterThan(85)
  })

  test.each([170, 100, 60])("at %i columns no row of the changes ends inside a word", (width) => {
    const state = press(page(), "/")
    const whole = new Set(CHANGES.flatMap((change) => change.text.split(" ")))
    const rows = draw(state, width, 60).map(words).map((row) => /(?:●|✓) ((?:New|Fixed|Changed|Other) item .*?)\s*$/.exec(row)?.[1]).filter((row) => row !== undefined)
    expect(rows.length).toBeGreaterThan(20)
    for (const row of rows) expect(whole.has(row.replace(/…$/, "").split(" ").at(-1)!)).toBe(true)
  })

  test("a short screen keeps the keys and reaches the rest of a detail with page down", () => {
    const state = press(page(), "\r")
    expect(text(state, 60, 12).join("\n")).not.toContain("try it now")
    expect(text(press(state, "\x1b[6~", "\x1b[6~"), 60, 12).join("\n")).toContain("try it now")
  })

  test("ASCII marks replace the dots, the checks and the rule", () => {
    const rows = renderWhatsNewPage({ state: page(), width: 100, height: 30, ascii: true }).map(words).join("\n")
    expect(rows).not.toMatch(/[●○✓▸]/)
  })

  test("an example line is colored as the screen would: buttons, marks and the muted second column", () => {
    expect(exampleLine("[copy] then")).toEqual([{ text: " copy ", fg: "text", bg: "element" }, { text: " then", fg: "muted" }])
    expect(exampleLine("✗ turn failed  stalled")).toEqual([{ text: "✗", fg: "error" }, { text: " " }, { text: "turn failed", fg: "text", bold: false }, { text: "  stalled", fg: "muted" }])
  })
})

describe("the keys", () => {
  test("side by side, moving opens the next detail and marks it with the one just read; opening the page marks nothing", () => {
    const state = page()
    draw(state, 170)
    const step = whatsNewKey(state, DOWN)
    expect(step.action).toEqual({ type: "seen", ids: [state.picks[0]!.id!, state.picks[1]!.id!] })
    expect(whatsNewKey(step.state, UP).state.selected).toBe(0)
    expect(whatsNewKey(state, "\r").action).toEqual({ type: "command", pick: 0 })
  })

  test("on a narrow screen Enter opens the detail, then runs the button Tab chose; Esc goes back before it leaves", () => {
    const state = page()
    draw(state, 60)
    expect(whatsNewKey(state, DOWN).action).toEqual({ type: "none" })
    const opened = whatsNewKey(state, "\r")
    expect(opened.action).toEqual({ type: "seen", ids: [state.picks[0]!.id!] })
    expect(whatsNewKey(opened.state, "\r").action).toEqual({ type: "command", pick: 0 })
    expect(whatsNewKey(press(opened.state, "\t"), "\r").action).toEqual({ type: "read", pick: 0 })
    expect(whatsNewKey(press(opened.state, "\t", "\t"), "\r").action).toEqual({ type: "dismiss", pick: 0 })
    const back = whatsNewKey(opened.state, "\x1b")
    expect(back.action.type).toBe("none")
    expect(whatsNewKey(back.state, "\x1b").action.type).toBe("close")
  })

  test("the search opens Everything, reaches every version, and Esc takes it off before going back", () => {
    let state = press(page(), "/", ..."earlier item 59")
    expect(whatsNewMatches(state)).toEqual([CHANGES.length - 1])
    expect(text(state, 100).join("\n")).toContain("Earlier item 59")
    state = press(state, "\r")
    expect(whatsNewKey(state, "\r").action).toEqual({ type: "seen", ids: ["old59"] })
    state = press(state, "\x1b")
    expect(whatsNewMatches(state)).toHaveLength(CHANGES.length)
    expect(press(state, "\x1b").browsing).toBe(false)
  })

  test("the last change can be reached, and Enter reads it whole", () => {
    const state = press(page(), "/", "\r", "G")
    expect(text(state, 60).join("\n")).toContain("Earlier item 59")
    const open = press({ ...state, at: 0 }, "\r")
    expect(text(open, 60).join(" ").replace(/\s+/g, " ")).toContain(CHANGES[0]!.text)
  })

  test("a click on a row shows it without running it, on a button runs that one, on a change opens it", () => {
    const state = page()
    draw(state, 100)
    const click = (from: WhatsNewState, found: (target: NonNullable<WhatsNewState["clicked"]>) => boolean) => whatsNewKey({ ...from, clicked: from.hits!.find((hit) => found(hit.target))!.target }, "\r")
    const row = click(state, (target) => "row" in target && target.row === 1)
    expect(row.state.selected).toBe(1)
    expect(row.action.type).toBe("seen")
    expect(click(state, (target) => "row" in target && target.row === 0).action).toEqual({ type: "seen", ids: [state.picks[0]!.id!, state.picks[0]!.id!] })
    expect(click(state, (target) => "button" in target && target.button === 2).action).toEqual({ type: "dismiss", pick: 0 })
    const everything = press(state, "G")
    draw(everything, 100)
    expect(click(everything, (target) => "change" in target && target.change === 2).state.open).toBe(2)
  })

  test("a settings suggestion needs a second Enter, and Esc on it keeps things as they are", () => {
    const state = { ...page(), picks: [{ text: "Turn on message threads.", patch: { tier: { message_threads: true } }, diff: ["message_threads: off → on"] }], wide: true }
    const preview = whatsNewKey(state, "\r")
    expect(preview.action.type).toBe("none")
    const shown = text(preview.state, 100).join("\n")
    expect(shown).toContain("change MendCode settings?")
    expect(shown).toContain("message_threads: off → on")
    expect(shown).toContain("enter apply · esc keep")
    expect(whatsNewKey(preview.state, "\x1b")).toMatchObject({ action: { type: "none" }, state: { confirm: undefined } })
    expect(whatsNewKey(preview.state, "\r").action).toEqual({ type: "apply", pick: 0 })
  })

  test("a suggestion with nothing to run says why and offers no try", () => {
    const shown = text({ ...page(), picks: [{ text: "Read the new docs.", dropped: "no setting changes this" }] }, 100).join("\n")
    expect(shown).toContain("No action: no setting changes this")
    expect(shown).not.toContain("try it")
  })

  test("p shows the estimate in the keys' row; Esc answers no and stays, another p asks", () => {
    const state: WhatsNewState = { ...page(), personalizing: true, cost: { model: "gpt-6-luna", estimate: 4200 } }
    expect(text(state, 100).at(-1)).toContain("gpt-6-luna · about 4.2k tokens · p asks the model · esc cancels")
    expect(whatsNewKey(state, "p").action.type).toBe("personalize")
    expect(whatsNewKey(state, "\x1b")).toMatchObject({ action: { type: "none" }, state: { personalizing: false } })
  })

  test("a failed call says so in the keys' row and the next key takes it off", () => {
    const state: WhatsNewState = { ...page(), status: "error", error: "the model call failed: no login" }
    expect(text(state, 100).at(-1)).toContain("the model call failed: no login")
    expect(text(press(state, DOWN), 100).at(-1)).toContain("choose")
  })
})

test("the cost line shows the estimate while asking, then what the provider counted", () => {
  expect(whatsNewCostText(undefined, "loading")).toBe("reading your setup…")
  expect(whatsNewCostText({ model: "gpt-6-luna", estimate: 4200 }, "loading")).toBe("asking gpt-6-luna · about 4.2k tokens")
  expect(whatsNewCostText({ model: "gpt-6-luna", estimate: 4200, usage: { input: 3900, output: 300, costMicros: 2500 } }, "ready")).toBe("gpt-6-luna · 3.9k in · 300 out · $0.0025")
  expect(whatsNewCostText({ model: "gpt-6-luna", estimate: 4200, cached: true }, "ready")).toBe("saved summary · gpt-6-luna")
})

describe("the highlights", () => {
  const changelog = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8")
  test.each(highlights.map((highlight) => [highlight.id, highlight] as const))("%s is complete, fits its row and names a change of the changelog", (_id, highlight) => {
    for (const field of [highlight.title, highlight.headline, highlight.text, highlight.command, highlight.audience]) expect(field.length).toBeGreaterThan(0)
    expect(highlight.title.length).toBeLessThanOrEqual(30)
    expect(highlight.example.length).toBeGreaterThan(1)
    expect(highlight.example.length).toBeLessThanOrEqual(6)
    for (const line of highlight.example) expect(line.length).toBeLessThanOrEqual(52)
    expect(changelog).toContain(highlight.change)
  })

  test("the most striking comes first, and moving a chat leads for someone with a hub", () => {
    expect(localHighlights(ALL_FACTS, emptyPreferences()).map((highlight) => highlight.id)).toEqual(["move", "new", "btw", "ports", "pages", "goals", "bots"])
  })

  test("without a hub or bots, what needs them goes last, its fixes go, and no reason is made up", () => {
    const chosen = localHighlights(NO_FACTS, emptyPreferences())
    expect(chosen.map((highlight) => highlight.id)).toEqual(["btw", "profiles", "move", "new", "goals"])
    expect(chosen.every((highlight) => highlight.reason === "")).toBe(true)
  })

  test("a reason counts what the terminal holds; used commands go last and dismissed ones go", () => {
    expect(localHighlights({ ...ALL_FACTS, hubChats: 1 }, emptyPreferences())[0]!.reason).toBe("you have 1 chat on a hub")
    const chosen = localHighlights(ALL_FACTS, { seen: ["new"], dismissed: ["ports"], used: ["mendcode move --dry-run"] }).filter((highlight) => !highlight.fixed)
    expect(chosen.map((highlight) => highlight.id)).toEqual(["new", "btw", "profiles", "move"])
    expect(chosen[0]!.seen).toBe(true)
  })
})

describe("the changes of a version", () => {
  const CHANGELOG = ["## Unreleased", "", "### Fixed", "", "- Fix U", "", "## v1.0.0 - 2026-01-03", "", "Summary.", "", "### Upgrade notes", "", "- Same code as v1.0.0-beta.2.", "", "## v1.0.0-beta.2 - 2026-01-02", "", "Summary.", "", "- Loose A", "- Loose A", "", "## v1.0.0-beta.1 - 2026-01-01", "", "### Changed", "", "- Change B", "", "### New", "", "- New B", "", "## v0.9.0 - 2025-12-01", "", "### New", "", "- Old", ""].join("\n")
  test("are its own, its betas' and the unreleased ones, by kind; items with no heading are kept once", () => {
    expect(listedChanges("1.0.0", CHANGELOG).map((change) => [change.current, change.group, change.item])).toEqual([[true, "New", "New B"], [true, "Fixed", "Fix U"], [true, "Changed", "Change B"], [true, "Other", "Loose A"], [false, "New", "Old"]])
  })
  test("a version the changelog does not name falls back to the newest section", () => {
    const released = CHANGELOG.slice(CHANGELOG.indexOf("## v1.0.0-beta.1"))
    expect(listedChanges("3.0.0", released).filter((change) => change.current).map((change) => change.item)).toEqual(["New B", "Change B"])
  })
})
