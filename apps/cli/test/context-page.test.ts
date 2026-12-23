import { describe, expect, test } from "bun:test"
import type { ContextReport } from "@mendcode/protocol"
import type { Line } from "../src/ui/theme"
import { contextPageKey, contextPageStateKey, createContextPageState, renderContextPage, contextBar, contextParts, contextSuggestions, type ContextPageState } from "../src/view/context-page"
import { marksFor } from "../src/ui/theme"
import { textWidth } from "../src/view/wrap"

const text = (line: Line) => line.map((span) => span.text).join("")
const plain = (lines: Line[]) => lines.map(text)
const titleRow = (lines: Line[]) => lines[1]!
const tabsRow = (lines: Line[]) => lines[2]!
/** A row without the page's one-cell margin on each side; trailing padding trimmed. */
const unwrapPanel = (raw: string): string => (raw.length > 1 ? raw.slice(1, -1) : raw).trimEnd()
const tabbed = (tab = 0): ContextPageState => ({ tab })

function report(patch: Partial<ContextReport> = {}): ContextReport {
  const sections = [
    { id: "system:base", label: "system · base prompt", chars: 12_000, tokens: 3_000 },
    { id: "system:instructions", label: "system · project instructions", chars: 8_000, tokens: 2_000 },
    { id: "system:skills", label: "system · skills", chars: 0, tokens: 0 },
    { id: "system:memory", label: "system · memory", chars: 400, tokens: 100 },
    { id: "tools", label: "tools", chars: 20_000, tokens: 5_000, count: 18 },
    { id: "history:user", label: "history · user", chars: 4_000, tokens: 1_000, count: 6 },
    { id: "history:assistant", label: "history · assistant", chars: 40_000, tokens: 10_000, count: 14 },
    { id: "history:tool", label: "history · tool results", chars: 400_000, tokens: 100_000, count: 12 },
  ]
  return {
    model: "gpt-5.6",
    contextWindow: 200_000,
    sections,
    largest: [
      { role: "tool", chars: 96_000, tokens: 24_000, preview: "shell: bun test packages/kernel --coverage --reporter verbose output" },
      { role: "tool", chars: 40_000, tokens: 10_000, preview: "read: apps/cli/src/ui/app.ts" },
      { role: "assistant", chars: 20_000, tokens: 5_000, preview: "→ edit, shell" },
      { role: "user", chars: 4_000, tokens: 1_000, preview: "please refactor the transcript wrap 猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫猫" },
      { role: "tool", chars: 800, tokens: 200, preview: "grep: TODO" },
    ],
    images: 0,
    estimatedTokens: 121_100,
    measuredTokens: 118_432,
    compactAtTokens: 160_000,
    ...patch,
  }
}

const render = (over: Partial<Parameters<typeof renderContextPage>[0]> = {}) => renderContextPage({ report: report(), width: 100, height: 40, ...over })
const rowsOf = (over: Partial<Parameters<typeof renderContextPage>[0]> = {}) => plain(render(over)).map(unwrapPanel)

describe("context page keys", () => {
  test("esc and q close, r refreshes, other keys do nothing", () => {
    expect(contextPageKey("\x1b")).toEqual({ type: "close" })
    expect(contextPageKey("q")).toEqual({ type: "close" })
    expect(contextPageKey("r")).toEqual({ type: "refresh" })
    expect(contextPageKey("x")).toEqual({ type: "none" })
    expect(contextPageKey("\x1b[A")).toEqual({ type: "none" })
  })
})

describe("context page tab keys", () => {
  const start = createContextPageState()
  test("tab and shift-tab cycle Overview, Largest and Files; 1, 2 and 3 jump", () => {
    expect(start).toEqual({})
    const largest = contextPageStateKey(start, "\t")
    expect(largest.state.tab).toBe(1)
    expect(largest.action).toEqual({ type: "none" })
    const files = contextPageStateKey(largest.state, "\t")
    expect(files.state.tab).toBe(2)
    expect(contextPageStateKey(files.state, "\t").state.tab).toBe(0)
    expect(contextPageStateKey(start, "\x1b[Z").state.tab).toBe(2)
    expect(contextPageStateKey(start, "2").state.tab).toBe(1)
    expect(contextPageStateKey(start, "3").state.tab).toBe(2)
    expect(contextPageStateKey(largest.state, "1").state.tab).toBe(0)
  })
  test("jumping to the tab already shown returns the same state object", () => {
    expect(contextPageStateKey(start, "1").state).toBe(start)
    const largest = tabbed(1)
    expect(contextPageStateKey(largest, "2").state).toBe(largest)
  })
  test("close, refresh and unknown keys behave as without a state and keep the tab", () => {
    const largest = tabbed(1)
    expect(contextPageStateKey(largest, "\x1b")).toEqual({ state: largest, action: { type: "close" } })
    expect(contextPageStateKey(largest, "q").action).toEqual({ type: "close" })
    expect(contextPageStateKey(largest, "r")).toEqual({ state: largest, action: { type: "refresh" } })
    expect(contextPageStateKey(largest, "x").action).toEqual({ type: "none" })
  })
})

describe("UI-8 context page", () => {
  test("the parts add up to exactly what is used, whatever the estimates say, and the rest is free up to the compaction point", () => {
    const sum = (r: ContextReport) => contextParts(r).parts.reduce((total, part) => total + part.tokens, 0)
    // Estimates above the provider's count are scaled down to it.
    expect(sum(report())).toBe(118_432)
    expect(contextParts(report())).toMatchObject({ used: 118_432, limit: 160_000, free: 41_568 })
    // What the estimates leave unexplained is a part of its own.
    const more = contextParts(report({ measuredTokens: 130_000 }))
    expect(more.parts.at(-1)).toMatchObject({ id: "other", tokens: 8_900 })
    expect(sum(report({ measuredTokens: 130_000 }))).toBe(130_000)
    // The model's window plays no part: a 1M window does not turn into a buffer.
    expect(contextParts(report({ contextWindow: 1_000_000 })).free).toBe(41_568)
    expect(contextParts(report({ compactAtTokens: 100_000 })).free).toBe(0)
  })

  test("the bar is as wide as asked, full at the compaction point, with a cell for every part", () => {
    const cells = (line: Line, glyph: string) => line.filter((span) => span.text.includes(glyph)).reduce((sum, span) => sum + span.text.length, 0)
    for (const width of [20, 57, 100]) {
      const bar = contextBar(report(), width)
      expect(textWidth(text(bar))).toBe(width)
      expect(cells(bar, "█")).toBe(Math.round(width * 118_432 / 160_000))
    }
    expect(contextBar(report(), 60).filter((span) => span.text.includes("█"))).toHaveLength(contextParts(report()).parts.length)
    expect(cells(contextBar(report({ compactAtTokens: 100_000 }), 40), "█")).toBe(40)
    expect(text(contextBar(report(), 40, true))).toMatch(/^#+-+$/)
  })

  test("the overview says what is used, what is left and each part's size, and never that something is unavailable", () => {
    for (const width of [60, 100, 180]) {
      const all = plain(render({ width, height: 50 })).join("\n")
      expect(all).toContain("118,432 of 160,000 tokens")
      expect(all).toContain("74%")
      expect(all).toContain("41,568 left before it compacts.")
      expect(all).toMatch(/Memory files +(1 file)? *≈\d+ +<1%/)
      expect(all).toContain("Messages")
      expect(all).not.toContain("unavailable")
      expect(all).not.toContain("MCP")
    }
    expect(plain(render({ width: 100, height: 50 })).join("\n")).toContain("The model's window is 200,000.")
    expect(plain(render({ report: report({ contextWindow: undefined }), width: 100 })).join("\n")).not.toContain("window")
    const past = plain(render({ report: report({ compactAtTokens: 100_000 }), width: 100 })).join("\n")
    expect(past).toContain("18,432 past the point where it compacts.")
  })

  test("a Claude Code session shows no number before it answers, one figure for its own part while it is closed, and all of them while it runs", () => {
    const base = report({ harness: "Claude Code", model: "claude-sonnet", contextWindow: undefined, compactAtTokens: 475_000, estimatedTokens: 0, measuredTokens: undefined, sections: [], categories: [{ id: "messages", label: "messages", chars: 0, tokens: 0 }], largest: [] })
    const before = plain(render({ report: base, width: 180, height: 50 })).join("\n")
    expect(before).toContain("Compacts at 475,000 tokens")
    expect(before).toContain("The count appears after Claude Code's first answer.")
    expect(before).not.toContain("0 of")
    const closed = plain(render({ report: { ...base, measuredTokens: 43_464, estimatedTokens: 43_464, contextWindow: 1_000_000, categories: [{ id: "harness", label: "Claude Code prompt, tools and files", chars: 0, tokens: 43_457 }, { id: "messages", label: "messages", chars: 0, tokens: 7 }] }, width: 180, height: 50 })).join("\n")
    expect(closed).toContain("43,464 of 475,000 tokens")
    expect(closed).toMatch(/Claude Code prompt, tools and files +≈43,457/)
    expect(closed).toContain("while Claude Code is not running")
    const live = plain(render({ report: { ...base, measuredTokens: 60_000, estimatedTokens: 60_000, categories: [{ id: "messages", label: "messages", chars: 0, tokens: 50_000, count: 4 }, { id: "memory", label: "memory", chars: 0, tokens: 10_000, count: 1 }], memoryFiles: [{ id: "file:a", label: "/work/app/deep/folder/that/is/long/enough/to/be/cut/for/sure/CLAUDE.md", chars: 0, tokens: 10_000 }] }, width: 130, height: 50 })).join("\n")
    expect(live).toMatch(/Messages +4 messages +≈50,000/)
    expect(live).toContain("CLAUDE.md")
    expect(live).not.toContain("not running")
  })

  test("a session estimated after a compaction says so", () => {
    const all = plain(render({ report: report({ measuredTokens: undefined }), width: 100, height: 50 })).join("\n")
    expect(all).toContain("≈121,100 of 160,000 tokens")
    expect(all).toContain("an estimate until the next answer")
  })

  test("counts, MCP schemas and category tokens come from additive report fields", () => {
    const r = report({ categories: [
      { id: "system", label: "system", chars: 400, tokens: 100 },
      { id: "mcp", label: "mcp", chars: 240, tokens: 60, count: 2 },
      { id: "agents", label: "agents", chars: 80, tokens: 20, count: 1 },
      { id: "skills", label: "skills", chars: 160, tokens: 40, count: 3 },
      { id: "memory", label: "memory", chars: 40, tokens: 10, count: 1 },
    ], measuredTokens: 230, mcpTools: [{ id: "mcp__local__search", label: "mcp__local__search", chars: 120, tokens: 30, count: 1 }] })
    const all = plain(render({ report: r, width: 180, height: 50 })).join("\n")
    for (const row of [/MCP servers +2 tools +≈60/, /Agents +1 agent +≈20/, /Skills +3 skills +≈40/, /local · search +≈30/]) expect(all).toMatch(row)
  })

  test("each extension that adds tool schemas is listed with its tokens; a report without the field shows no extension section", () => {
    const r = report({ measuredTokens: 121_100, extensions: [{ id: "extension:heavy", label: "heavy", chars: 1640, tokens: 410, count: 2 }, { id: "extension:light", label: "light", chars: 80, tokens: 20, count: 1 }] })
    const all = plain(render({ report: r, width: 180, height: 50 })).join("\n")
    for (const row of [/Extensions +2 · ≈430/, /heavy · 2 tools +≈410/, /light · 1 tool +≈20/]) expect(all).toMatch(row)
    expect(plain(render({ report: report(), width: 180, height: 50 })).join("\n")).not.toContain("Extensions")
  })

  test("suggestions are computed from large tool results, re-reads and actual pressure, otherwise omitted", () => {
    expect(contextSuggestions(report())).toContainEqual(expect.stringContaining("24,000 tokens"))
    const r = report({ estimatedTokens: 100, largest: [], repeatedReads: [] })
    expect(contextSuggestions(r)).toEqual([])
    expect(plain(render({ report: r, width: 180, height: 50 })).join("\n")).not.toContain("Worth a look")
    const repeats = contextSuggestions({ ...r, repeatedReads: [{ path: "src/socket.ts", count: 3, tokens: 800 }] })
    expect(repeats).toContainEqual(expect.stringContaining("src/socket.ts was read 3 times · ≈800 tokens"))
    expect(contextSuggestions(report({ estimatedTokens: 100, measuredTokens: 155_000 }))).toContainEqual(expect.stringContaining("5,000 tokens left before it compacts"))
  })

  test("a wide page puts the lists beside the parts; every width shows the largest messages with their real sizes", () => {
    const files = { memoryFiles: [{ id: "file:a", label: "AGENTS.md", chars: 400, tokens: 100 }] }
    for (const width of [60, 180, 220]) {
      const rows = plain(render({ report: report(files), width, height: 60, state: tabbed(0) }))
      const row = (needle: string) => rows.findIndex((line) => line.includes(needle))
      expect(row("Largest messages")).toBeGreaterThan(0)
      expect(rows.join("\n")).toMatch(/Tool +shell: bun test.*≈23,471/)
      expect(row("AGENTS.md") < row("Largest messages")).toBe(width >= 110)
    }
  })

  test("a message never weighs more than what is used", () => {
    // chars / 4 said 12,836 for a read the provider counted at less than the 12,962 of the whole request.
    const heavy = report({ measuredTokens: 12_962, categories: [{ id: "messages", label: "messages", chars: 0, tokens: 12_979 }, { id: "tools", label: "tools", chars: 0, tokens: 2_821 }], largest: [{ role: "tool", chars: 51_344, tokens: 12_836, preview: "read: notes.txt" }] })
    expect(plain(render({ report: heavy, width: 100, state: tabbed(1) })).join("\n")).toContain("≈10,530 tokens · 81% of what is used")
  })

  test("compact pages keep tabs and scrolling, including the largest tab", () => {
    const all = plain(render({ width: 60, height: 20, state: tabbed(1) })).join("\n")
    expect(all).toContain("Tool · ≈23,471 tokens · 20% of what is used")
    expect(contextPageStateKey({}, "\x1b[6~").state.scroll).toBe(10)
    expect(contextPageStateKey({ scroll: 10 }, "\x1b[5~").state.scroll).toBe(0)
    const at = (scroll: number) => plain(render({ width: 60, height: 20, state: { scroll } })).join("\n")
    expect(at(10)).not.toBe(at(0))
    // Scrolled past the end, the last rows stay.
    expect(at(900)).toContain("grep: TODO")
  })

  test("ASCII glyphs draw the page without block characters", () => {
    const all = plain(render({ width: 100, height: 50, glyphs: marksFor(true) })).join("\n")
    expect(all).not.toMatch(/[█░■▏▎▍▌▋▊▉]/)
    expect(all).toContain("####")
  })

  test("active tab highlight, refresh, close and header hints remain available", () => {
    for (const [tab, name] of [[0, "Overview"], [1, "Largest"]] as const) {
      const spans = tabsRow(render({ state: tabbed(tab) }))
      expect(spans.find((span) => span.text.includes(name))).toMatchObject({ fg: "text", bg: "element", bold: true })
      const all = plain(render({ state: tabbed(tab), width: 180 }))
      expect(text(titleRow(render({ state: tabbed(tab), width: 180 })))).toContain("Context")
      expect(all.at(-1)).toContain("r refresh · tab/1-3 tabs")
      expect(all.join("\n")).toContain("esc back")
    }
  })

  test("the Files tab lists what the history holds, edits first marked, and says so when there is none", () => {
    const files = [{ path: "src/app.ts", reads: 3, edits: 1, tokens: 1200 }, { path: "README.md", reads: 1, edits: 0, tokens: 300 }]
    for (const width of [60, 180]) {
      const all = plain(render({ report: report({ files, measuredTokens: 121_100 }), width, height: 30, state: tabbed(2) })).join("\n")
      expect(all).toContain("2 files · ≈1,500 tokens")
      expect(all).toContain("src/app.ts")
      expect(all).toContain("read 3 · edited 1 · ≈1,200")
      expect(all).toContain("read 1 · ≈300")
    }
    expect(plain(render({ report: report({ files: [] }), state: tabbed(2) })).join("\n")).toContain("No file has been read or edited")
    expect(plain(render({ report: report(), state: tabbed(2) })).join("\n")).toContain("No file has been read or edited")
  })

  test("a window set with /context-window is named on the sections tab", () => {
    expect(plain(render({ report: report({ contextWindow: 200_000, contextWindowOverride: true }), width: 180, height: 40, state: tabbed(0) })).join("\n")).toContain("200,000, set with /context-window")
  })

  test("loading, error, image and empty history states remain truthful", () => {
    expect(plain(render({ report: undefined })).join("\n")).toContain("loading context…")
    expect(plain(render({ report: undefined, error: "not available for this engine" })).join("\n")).toContain("not available for this engine")
    expect(plain(render({ report: report({ images: 3 }) })).join("\n").replace(/\s+/g, " ")).toContain("3 images at ≈1,500 each")
    expect(plain(render({ report: report({ largest: [] }), state: tabbed(1) })).join("\n")).toContain("No messages yet")
  })

  test("all tabs, empty and loading reports respect terminal dimensions and wide graphemes", () => {
    for (const [width, height] of [[60, 20], [100, 30], [180, 50], [220, 60], [40, 8], [160, 45]] as const) for (const state of [undefined, tabbed(0), tabbed(1)]) for (const r of [report(), undefined, report({ largest: [], estimatedTokens: 0 })]) {
      const lines = renderContextPage({ report: r, width, height, ...(state ? { state } : {}) })
      expect(lines).toHaveLength(height)
      for (const line of lines) expect(textWidth(text(line))).toBe(width)
    }
  })
})
