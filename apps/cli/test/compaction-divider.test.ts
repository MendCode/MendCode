import { describe, expect, test } from "bun:test"
import type { ItemId, TurnId } from "@mendcode/protocol"
import { compactionDivider, compactionShiftText, renderCompactionPanel, type Compaction } from "../src/view/compaction-panel"
import { createTranscript } from "../src/view/transcript"
import { DEFAULT_TUI_PROFILE } from "../src/view/tui-profile"
import { textWidth } from "../src/view/wrap"
import type { Line } from "../src/ui/theme"

const plain = (line: Line) => line.map((span) => span.text).join("")
const TURN = "turn_pack" as TurnId
const packed = (over: Partial<Compaction> = {}): Compaction => ({ turnId: TURN, reason: "auto", state: "packed", followUp: "", summary: "## Goal\nKeep going.", ...over })
const panel = (input: { data?: Compaction; width?: number; expanded?: boolean; summaryRows?: Line[]; style?: "cockpit" | "minimal" | "quiet"; shift?: { before: number; after: number; limit?: number } }) =>
  renderCompactionPanel({ data: input.data ?? packed(), profile: { ...DEFAULT_TUI_PROFILE, compactionStyle: input.style ?? "cockpit", compactionScratchpad: true }, width: input.width ?? 100, expanded: input.expanded ?? false, summaryRows: input.summaryRows ?? [], ...(input.shift ? { shift: input.shift } : {}) })

describe("a settled compaction is one divider in the goal divider's style", () => {
  test("title in the accent, the facts muted, the rule in the border colour, centered in one row", () => {
    const rows = panel({ shift: { before: 128_000, after: 18_000, limit: 200_000 } })
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    // The goal divider's margins: two cells on each side.
    expect(plain(row)).toMatch(/^ {2}─+ Context packed · auto · 64% → 9% · \/compaction ─+ {2}$/)
    expect(textWidth(plain(row))).toBe(100)
    expect(row.find((span) => span.text === "Context packed")).toMatchObject({ fg: "primary", bold: true })
    expect(row.find((span) => span.text.includes("64% → 9%"))).toMatchObject({ fg: "muted" })
    expect(row.filter((span) => span.text.includes("─")).every((span) => span.fg === "border")).toBe(true)
    const [left, right] = plain(row).trim().split(/ Context packed.* /)
    expect(Math.abs(left!.length - right!.length)).toBeLessThanOrEqual(1)
  })

  test("every style but quiet draws the divider: no box, no padding, no separate memory row", () => {
    for (const style of ["cockpit", "minimal"] as const) {
      const text = panel({ style }).map(plain).join("\n")
      expect(text).toContain("Context packed · auto · /compaction")
      expect(text).not.toMatch(/[┌│└]/)
      expect(text).not.toContain("Compacted memory")
    }
    expect(panel({ style: "quiet" }).map(plain)).toHaveLength(1)
  })

  test("a failed or cancelled compaction keeps its warning tone on the title", () => {
    expect(panel({ data: packed({ state: "failed" }) })[0]!.find((span) => span.text === "Compaction failed")).toMatchObject({ fg: "error" })
    expect(panel({ data: packed({ state: "cancelled" }) })[0]!.find((span) => span.text === "Compaction cancelled")).toMatchObject({ fg: "warning" })
  })

  test("the size is a share of the point the session packs at, or tokens when that point is unknown", () => {
    expect(compactionShiftText({ before: 128_000, after: 18_000, limit: 200_000 })).toBe("64% → 9%")
    expect(compactionShiftText({ before: 128_000, after: 18_000 })).toBe("128K → 18K")
  })

  test("narrow rows drop the facts one by one and never pass the width", () => {
    const facts = { reasons: ["Compacted while idle, before the prompt cache expired", "idle, before the cache expired", "idle"], size: "64% → 9%", hint: "/compaction" }
    const at = (width: number) => plain(compactionDivider({ title: "Context packed", tone: "primary", facts, width }))
    expect(at(120)).toContain("Context packed · Compacted while idle, before the prompt cache expired · 64% → 9% · /compaction")
    expect(at(90)).toContain("Context packed · idle, before the cache expired · 64% → 9% · /compaction")
    expect(at(60)).toContain("Context packed · idle · 64% → 9% · /compaction")
    expect(at(46)).toContain("Context packed · idle · 64% → 9% ─")
    expect(at(36)).toContain("Context packed · idle ─")
    expect(at(26)).toContain("Context packed ─")
    expect(at(16)).toContain("…")
    for (let width = 8; width <= 140; width++) expect(textWidth(at(width)), `width ${width}`).toBeLessThanOrEqual(width)
  })

  test("opened, the memory follows under the divider, indented like it, then the follow-up", () => {
    const rows = panel({ data: packed({ followUp: "Run the tests next" }), expanded: true, summaryRows: [[{ text: "Goal", fg: "heading" }], [{ text: "Keep going.", fg: "text" }]] })
    expect(rows.map(plain).slice(1)).toEqual(["  Goal", "  Keep going.", "", "  Follow-up", "  Run the tests next"])
  })
})

describe("the divider in the transcript", () => {
  const events = (options: { postTokens?: number } = {}) => {
    const base = { sessionId: "ses_1" }
    let seq = 0
    const at = () => ++seq
    const usage = (turnId: string, input: number, output: number) => ({ ...base, seq: at(), at: seq, type: "usage.recorded", turnId, provider: "openai", model: "gpt-test", input, output, reasoning: 0, cacheRead: 0, cacheWrite: 0, compactAt: 200_000 })
    return [
      { ...base, seq: at(), at: seq, type: "turn.started", turnId: "turn_a", queueId: "q_1" },
      usage("turn_a", 127_000, 1_000),
      { ...base, seq: at(), at: seq, type: "turn.completed", turnId: "turn_a" },
      { ...base, seq: at(), at: seq, type: "turn.started", turnId: TURN, queueId: "q_2" },
      { ...base, seq: at(), at: seq, type: "compaction.updated", turnId: TURN, reason: "auto", state: "writing", followUp: "" },
      { ...base, seq: at(), at: seq, type: "item.started", turnId: TURN, itemId: "item_c", kind: "compaction", meta: { compactionMethod: "legacy", tailTurns: 2, tailTokens: 4_000 } },
      // The call that writes the memory is not the size afterwards.
      usage(TURN, 128_000, 6_000),
      { ...base, seq: at(), at: seq, type: "item.completed", itemId: "item_c", status: "ok", text: "## Goal\nKeep going.", ...(options.postTokens ? { meta: { postTokens: options.postTokens } } : {}) },
      { ...base, seq: at(), at: seq, type: "compaction.updated", turnId: TURN, reason: "auto", state: "packed", followUp: "" },
      usage(TURN, 17_500, 500),
      { ...base, seq: at(), at: seq, type: "turn.completed", turnId: TURN },
    ]
  }
  const shown = (transcript: ReturnType<typeof createTranscript>) => transcript.viewport(100, 40)
  const divider = (transcript: ReturnType<typeof createTranscript>) => shown(transcript).find((line) => line.text.includes("Context packed"))

  test("before and after: the context before the compaction and at the first call after it packed", () => {
    const live = createTranscript()
    const all = events()
    // Until the first call after it, the size is unknown and not shown.
    for (const event of all.slice(0, -2)) live.apply(event as never)
    expect(divider(live)!.text).toContain("Context packed · auto · /compaction")
    for (const event of all.slice(-2)) live.apply(event as never)
    expect(divider(live)!.text).toContain("Context packed · auto · 64% → 9% · /compaction")
  })

  test("a replay of the same log draws the same divider, also when the call before it comes in an older page", () => {
    const live = createTranscript()
    for (const event of events()) live.apply(event as never)
    for (let cut = 0; cut < events().length; cut++) {
      const paged = createTranscript()
      for (const event of events().slice(cut)) paged.apply(event as never)
      paged.prepend(events().slice(0, cut) as never)
      expect(divider(paged)!.text, `page cut at ${cut}`).toBe(divider(live)!.text)
    }
  })

  test("an engine that says how large the history became gives the size at once", () => {
    const transcript = createTranscript()
    for (const event of events({ postTokens: 30_000 }).slice(0, -2)) transcript.apply(event as never)
    expect(divider(transcript)!.text).toContain("64% → 15%")
  })

  test("a click on the divider opens the memory under it and folds it again", () => {
    const transcript = createTranscript({ mode: "full" })
    for (const event of events()) transcript.apply(event as never)
    const row = divider(transcript)!
    expect(row.fold).toBeDefined()
    expect(shown(transcript).some((line) => line.text.includes("Keep going."))).toBe(false)
    transcript.toggleDetails("item_c" as ItemId, row.fold)
    expect(shown(transcript).some((line) => line.text.includes("Keep going."))).toBe(true)
    transcript.toggleDetails("item_c" as ItemId, row.fold)
    expect(shown(transcript).some((line) => line.text.includes("Keep going."))).toBe(false)
  })
})
