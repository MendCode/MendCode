import { describe, expect, test } from "bun:test"
import type { MemoryEntry, MemoryGraphReport, MemoryLink } from "@mendcode/protocol"
import type { Line } from "../src/ui/theme"
import { nearestNode } from "../src/view/ascii-graph"
import { createMemoryGraphState, memoryGraphCategories, memoryGraphGroups, memoryGraphKey, memoryGraphLayout, memoryGraphMetrics, renderMemoryGraph, selectedMemoryId, type MemoryGraphState } from "../src/view/memory-graph-view"
import { textWidth } from "../src/view/wrap"

const NOW = Date.UTC(2026, 8, 26, 12)
const plain = (lines: Line[]) => lines.map((line) => line.map((span) => span.text).join(""))
const rowWidth = (line: Line) => line.reduce((sum, span) => sum + textWidth(span.text), 0)

function memory(id: string, patch: Partial<MemoryEntry> = {}): MemoryEntry {
  return { memoryId: id, scope: "project", directory: "/work/app", text: `text of ${id}`, category: "", status: "saved", source: "user", createdAt: NOW, updatedAt: NOW, ...patch } as MemoryEntry
}

function link(from: string, to: string, kind: MemoryLink["kind"] = "related"): MemoryLink {
  return { from, to, kind, createdAt: NOW } as MemoryLink
}

function report(nodes: MemoryEntry[], links: MemoryLink[], health?: Partial<MemoryGraphReport["health"]>): MemoryGraphReport {
  const linked = new Set(links.flatMap((item) => [item.from as string, item.to as string]))
  const connected = nodes.filter((node) => linked.has(node.memoryId)).length
  const isolated = nodes.length - connected
  const state = nodes.length === 0 ? "empty" : links.length === 0 ? "disconnected" : isolated > 0 ? "partial" : "connected"
  return { nodes, links, health: { nodes: nodes.length, links: links.length, connected, isolated, conflicts: links.filter((item) => item.kind === "conflicts").length, state, ...health } }
}

const SAMPLE = report(
  [
    memory("a", { text: "Use pnpm, never npm, in this repository", category: "tooling" }),
    memory("b", { scope: "user", text: "Prefers terse answers without filler", category: "style", profile: "work" }),
    memory("c", { text: "Tests run with bun test" }),
    memory("d", { text: "Deploys go through the release workflow" }),
    memory("e", { text: "Old rule: use npm everywhere" }),
    memory("f", { text: "An isolated note nobody links to" }),
  ],
  [link("a", "b", "supports"), link("a", "c"), link("a", "d", "supports"), link("a", "e", "conflicts"), link("c", "e", "supersedes")],
)

const state = (patch: Partial<MemoryGraphState> = {}): MemoryGraphState => ({ mode: "ego", ...patch })
const SIZE = { width: 60, height: 14 }

function big(count: number): MemoryGraphReport {
  const nodes = Array.from({ length: count }, (_, index) => memory(`m${index}`, { scope: index % 3 === 0 ? "user" : "project", text: `memory number ${index} with some longer text` }))
  const links = Array.from({ length: count - 1 }, (_, index) => link(`m${Math.floor(index / 3)}`, `m${index + 1}`, index % 5 === 0 ? "supports" : "related"))
  return report(nodes, links)
}

describe("state and selection", () => {
  test("starts on the whole graph with nothing chosen", () => {
    expect(createMemoryGraphState()).toEqual({ mode: "all" })
  })

  test("the selection defaults to the first (most linked) memory and survives a stale id", () => {
    expect(selectedMemoryId(SAMPLE, state())).toBe("a")
    expect(selectedMemoryId(SAMPLE, state({ selected: "c" }))).toBe("c")
    expect(selectedMemoryId(SAMPLE, state({ selected: "gone" }))).toBe("a")
    expect(selectedMemoryId(report([], []), state())).toBeUndefined()
  })
})

describe("memoryGraphKey", () => {
  test("esc closes", () => {
    expect(memoryGraphKey(state(), "\x1b", SAMPLE, SIZE).action).toEqual({ type: "close" })
    expect(memoryGraphKey(state(), "\x1b", report([], []), SIZE).action).toEqual({ type: "close" })
  })

  test("arrows and hjkl move to the neighbor in that direction on the current layout", () => {
    const layout = memoryGraphLayout(SAMPLE, state({ selected: "a", mode: "all" }), SIZE)
    let moves = 0
    for (const [keys, direction] of [[["\x1b[A", "k"], "up"], [["\x1b[B", "j"], "down"], [["\x1b[C", "l"], "right"], [["\x1b[D", "h"], "left"]] as const) {
      const expected = nearestNode(layout, "a", direction)
      if (expected) moves++
      for (const key of keys) {
        const moved = memoryGraphKey(state({ selected: "a", mode: "all" }), key, SAMPLE, SIZE)
        expect(moved.state.selected).toBe(expected ?? "a")
        expect(moved.action).toEqual({ type: "none" })
      }
    }
    expect(moves).toBeGreaterThanOrEqual(2)
  })

  test("application-mode arrows (ESC O A) also move", () => {
    const to = (key: string) => memoryGraphKey(state({ selected: "a", mode: "all" }), key, SAMPLE, SIZE).state.selected
    for (const letter of "ABCD") expect(to(`\x1bO${letter}`)).toBe(to(`\x1b[${letter}`))
    expect([..."ABCD"].some((letter) => to(`\x1bO${letter}`) !== "a")).toBe(true)
  })

  test("a move with nowhere to go keeps the same state object", () => {
    const only = report([memory("solo")], [])
    const start = state({ selected: "solo" })
    const result = memoryGraphKey(start, "\x1b[A", only, SIZE)
    expect(result.state).toBe(start)
    expect(result.action).toEqual({ type: "none" })
  })

  test("walking from the default selection reaches every visible memory in all mode", () => {
    const layout = memoryGraphLayout(SAMPLE, state({ mode: "all" }), SIZE)
    const seen = new Set<string>(["a"])
    const queue = ["a"]
    while (queue.length) {
      const id = queue.shift()!
      for (const key of ["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D"]) {
        const next = memoryGraphKey(state({ selected: id, mode: "all" }), key, SAMPLE, SIZE).state.selected
        if (next && !seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    expect(seen.size).toBe(layout.nodes.length)
  })

  test("enter and f toggle ego and all, pinning the effective selection", () => {
    const toAll = memoryGraphKey(state(), "\r", SAMPLE, SIZE)
    expect(toAll.state).toEqual({ mode: "all", selected: "a" })
    const back = memoryGraphKey(toAll.state, "f", SAMPLE, SIZE)
    expect(back.state.mode).toBe("ego")
    expect(memoryGraphKey(state({ selected: "c" }), "\n", SAMPLE, SIZE).state).toEqual({ mode: "all", selected: "c" })
  })

  test("c links the marked memory to the selection; without a mark it asks for one; an existing pair is left alone", () => {
    expect(memoryGraphKey(state({ selected: "c" }), "c", SAMPLE, SIZE).action).toEqual({ type: "link", from: "c" })
    expect(memoryGraphKey(state(), "c", SAMPLE, SIZE).action).toEqual({ type: "link", from: "a" })
    const linked = memoryGraphKey({ ...state({ selected: "f" }), marked: "b" }, "c", SAMPLE, SIZE)
    expect(linked.action).toEqual({ type: "link", from: "b", to: "f" })
    expect(linked.state.marked).toBeUndefined()
    expect(memoryGraphKey({ ...state({ selected: "b" }), marked: "a" }, "c", SAMPLE, SIZE).action).toEqual({ type: "none" })
  })

  test("m marks, and x unlinks the marked pair using the stored direction", () => {
    const marked = memoryGraphKey(state({ selected: "c" }), "m", SAMPLE, SIZE).state
    expect(marked.marked).toBe("c")
    const onE = { ...marked, selected: "e" }
    const unlinked = memoryGraphKey(onE, "x", SAMPLE, SIZE)
    expect(unlinked.action).toEqual({ type: "unlink", from: "c", to: "e" })
    expect(unlinked.state.marked).toBeUndefined()
    const reversed = memoryGraphKey({ ...state({ selected: "a" }), marked: "e" }, "x", SAMPLE, SIZE)
    expect(reversed.action).toEqual({ type: "unlink", from: "a", to: "e" })
    expect(memoryGraphKey(marked, "m", SAMPLE, SIZE).state.marked).toBeUndefined()
  })

  test("x does nothing without a mark, on the marked memory itself, or when the pair is not linked", () => {
    expect(memoryGraphKey(state({ selected: "c" }), "x", SAMPLE, SIZE).action).toEqual({ type: "none" })
    expect(memoryGraphKey({ ...state({ selected: "c" }), marked: "c" }, "x", SAMPLE, SIZE).action).toEqual({ type: "none" })
    expect(memoryGraphKey({ ...state({ selected: "f" }), marked: "c" }, "x", SAMPLE, SIZE).action).toEqual({ type: "none" })
  })

  test("other keys and an empty graph change nothing", () => {
    const start = state()
    expect(memoryGraphKey(start, "z", SAMPLE, SIZE).state).toBe(start)
    expect(memoryGraphKey(start, "\r", report([], []), SIZE).state).toBe(start)
    expect(memoryGraphKey(start, "c", report([], []), SIZE).action).toEqual({ type: "none" })
  })

  test("in ego mode a move re-centers the layout on the new selection", () => {
    const moved = memoryGraphKey(state({ selected: "a" }), "\x1b[C", SAMPLE, SIZE).state
    expect(moved.selected).not.toBe("a")
    expect(memoryGraphLayout(SAMPLE, moved, SIZE).center).toBe(moved.selected)
  })
})

describe("renderMemoryGraph", () => {
  test("loading and empty states", () => {
    expect(plain(renderMemoryGraph({ report: undefined, state: state(), width: 60, height: 5 }))[0]).toBe("loading graph…")
    const empty = plain(renderMemoryGraph({ report: report([], []), state: state(), width: 80, height: 5 }))
    expect(empty[0]).toBe("no saved memories yet — approve some in the Pending tab")
    expect(empty).toHaveLength(5)
  })

  test("the message is clipped in a narrow body", () => {
    const rows = renderMemoryGraph({ report: report([], []), state: state(), width: 20, height: 3 })
    expect(rowWidth(rows[0]!)).toBeLessThanOrEqual(20)
  })

  test("exactly height rows, none wider than width, across sizes and graphs", () => {
    for (const graph of [SAMPLE, big(1), big(2), big(10), big(200), report([], []), undefined]) {
      for (const [width, height] of [[20, 3], [20, 8], [40, 6], [60, 14], [99, 30], [100, 20], [120, 24], [200, 60]] as Array<[number, number]>) {
        for (const mode of ["ego", "all"] as const) {
          const rows = renderMemoryGraph({ report: graph, state: state({ mode }), width, height })
          expect(rows).toHaveLength(height)
          for (const row of rows) expect(rowWidth(row)).toBeLessThanOrEqual(width)
        }
      }
    }
    expect(renderMemoryGraph({ report: SAMPLE, state: state(), width: 60, height: 0 })).toEqual([])
  })

  const healthRow = (rows: Line[]) => plain(rows).find((row) => row.includes(" memor")) ?? ""
  const titles = (rows: Line[]) => plain(rows).join("\n").match(/┌─ [^─]+/g)?.map((title) => title.slice(3).trim()) ?? []

  test("the Graph panel opens with a health line: the state, counts, isolated and conflicts", () => {
    const rows = renderMemoryGraph({ report: SAMPLE, state: state(), width: 120, height: 24 })
    expect(healthRow(rows)).toContain("partial · 6 memories · 5 links · 1 isolated · 1 conflict")
    expect(healthRow(rows)).toMatch(/5\/6 shown/)
  })

  test("the health line uses singular forms and drops zero counts", () => {
    const one = report([memory("x"), memory("y")], [link("x", "y")])
    expect(healthRow(renderMemoryGraph({ report: one, state: state(), width: 100, height: 24 }))).toContain("connected · 2 memories · 1 link")
    expect(healthRow(renderMemoryGraph({ report: one, state: state(), width: 100, height: 24 }))).not.toContain("isolated")
    const solo = report([memory("x")], [])
    expect(healthRow(renderMemoryGraph({ report: solo, state: state(), width: 100, height: 24 }))).toContain("disconnected · 1 memory · 0 links")
  })

  test("the state word is colored by health: connected success, partial warning, disconnected muted, conflicts error", () => {
    const tone = (graph: MemoryGraphReport) => renderMemoryGraph({ report: graph, state: state(), width: 100, height: 24 }).flat().find((span) => ["connected", "partial", "disconnected"].includes(span.text))!
    const pair = report([memory("x"), memory("y")], [link("x", "y")])
    expect(tone(pair)).toMatchObject({ text: "connected", fg: "success" })
    expect(tone(report([memory("x"), memory("y"), memory("z")], [link("x", "y")]))).toMatchObject({ text: "partial", fg: "warning" })
    expect(tone(report([memory("x")], []))).toMatchObject({ text: "disconnected", fg: "muted" })
    const conflicted = report([memory("x"), memory("y")], [link("x", "y", "conflicts")])
    expect(tone(conflicted)).toMatchObject({ text: "connected", fg: "error" })
    const spans = renderMemoryGraph({ report: conflicted, state: state(), width: 100, height: 24 }).flat()
    expect(spans.find((span) => span.text === "1 conflict")).toMatchObject({ fg: "error" })
  })

  test("the health line says how many memories the canvas shows when some do not fit", () => {
    const row = healthRow(renderMemoryGraph({ report: big(200), state: state({ mode: "all" }), width: 120, height: 30 }))
    expect(row).toMatch(/\d+\/200 shown/)
  })

  test("the two panels are titled boxes like /changes: Graph with its mode, and Memory", () => {
    expect(titles(renderMemoryGraph({ report: SAMPLE, state: state(), width: 120, height: 24 }))).toEqual(["Graph · ego", "Memory"])
    expect(titles(renderMemoryGraph({ report: SAMPLE, state: state({ mode: "all" }), width: 120, height: 24 }))).toEqual(["Graph · all", "Memory"])
    const graphTitle = renderMemoryGraph({ report: SAMPLE, state: state(), width: 120, height: 24 })[0]!
    expect(graphTitle.find((span) => span.text.includes("┌"))).toMatchObject({ fg: "borderActive" })
  })

  test("a wide body puts the detail beside the graph, a medium one under it, a small one in the graph panel", () => {
    const wide = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 120, height: 24 }))
    const textRow = wide.findIndex((row) => row.includes("Use pnpm, never npm, in this repository") && row.indexOf("Use pnpm") > 70)
    expect(textRow).toBeGreaterThan(1)
    const medium = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 80, height: 30 }))
    expect(titles(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 80, height: 30 }))).toEqual(["Graph · ego", "Memory"])
    expect(medium.findIndex((row) => row.includes("Use pnpm, never npm, in this repository"))).toBeGreaterThan(medium.length / 2)
    expect(titles(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 70, height: 12 }))).toEqual(["Graph · ego"])
  })

  test("the Memory panel shows the text, scope, category, profile and the links, labeled", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "b" }), width: 140, height: 24 }))
    const joined = rows.map((row) => row.slice(memoryGraphMetrics({ width: 140, height: 24 }).panels.graph.width + 1)).join("\n")
    expect(joined).toMatch(/Scope\s+user/)
    expect(joined).toMatch(/Category\s+style/)
    expect(joined).toMatch(/Area\s+work/)
    expect(joined).toContain("Prefers terse answers without filler")
    expect(joined).toContain("Links 1")
    expect(joined).toMatch(/supported by +Use pnpm, never npm/)
  })

  test("the Memory panel says when the memory is used and where it came from, with its age when the time is known", () => {
    const graph = report([memory("x", { pinned: true, details: { originEngine: "dream", evidence: "the person said so" } } as Partial<MemoryEntry>)], [])
    const rows = plain(renderMemoryGraph({ report: graph, state: state(), width: 140, height: 30, now: NOW + 2 * 3_600_000 })).join("\n")
    expect(rows).toMatch(/Used +in every prompt \(pinned\)/)
    expect(rows).toMatch(/From +Dream · 2h ago/)
    expect(rows).toContain("the person said so")
    expect(plain(renderMemoryGraph({ report: graph, state: state(), width: 140, height: 30 })).join("\n")).toMatch(/From +Dream +│/)
  })

  test("links read as sentences from the selected memory, conflicts first", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 140, height: 30 })).join("\n")
    expect(rows).toContain("Links 4")
    expect(rows).toMatch(/conflicts with +Old rule: use npm everywhere/)
    expect(rows).toMatch(/supports +Prefers terse answers/)
    expect(rows).toMatch(/supports +Deploys go through/)
    expect(rows).toMatch(/related to +Tests run with bun test/)
    expect(rows.search(/conflicts with +Old/)).toBeLessThan(rows.search(/supports +Prefers/))
    const e = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "e" }), width: 140, height: 30 })).join("\n")
    expect(e).toMatch(/superseded by +Tests run with bun test/)
  })

  test("a memory without links says so", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "f" }), width: 140, height: 24 })).join("\n")
    expect(rows).toContain("no links · c to link")
  })

  test("long text wraps and many links are cut with a count", () => {
    const hub = memory("hub", { text: "word ".repeat(120).trim() })
    const others = Array.from({ length: 30 }, (_, index) => memory(`o${index}`, { text: `other ${index}` }))
    const graph = report([hub, ...others], others.map((other) => link("hub", other.memoryId as string)))
    const rows = plain(renderMemoryGraph({ report: graph, state: state({ selected: "hub" }), width: 120, height: 24 }))
    expect(rows.join("\n")).toMatch(/\+\d+ more/)
    expect(rows.join("\n")).toContain("word word")
    expect(rows).toHaveLength(24)
  })

  test("edges are braille lines that take their tone from the link kind", () => {
    const flat = renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a", mode: "all" }), width: 120, height: 24 }).flat()
    const braille = /[⠁-⣿]/
    for (const tone of ["success", "error", "warning", "muted"]) expect(flat.some((span) => span.fg === tone && braille.test(span.text))).toBe(true)
  })

  test("in ASCII mode edges are box-line characters, not braille", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a", mode: "all" }), width: 120, height: 24, ascii: true })).join("\n")
    expect(rows).not.toMatch(/[⠁-⣿]/)
    expect(rows).not.toMatch(/[●◉◎]/)
    expect(rows).toContain("@")
    expect(rows).toMatch(/[-|]/)
  })

  test("related links are dotted and conflicts dashed: fewer dots than a supports link of the same length", () => {
    const dots = (kind: MemoryLink["kind"]) => {
      const rows = plain(renderMemoryGraph({ report: report([memory("x"), memory("y")], [link("x", "y", kind)]), state: state({ selected: "x", mode: "all" }), width: 100, height: 18 }))
      return [...rows.join("")].reduce((sum, char) => sum + (/[⠁-⣿]/.test(char) ? [...char.codePointAt(0)!.toString(2)].filter((bit) => bit === "1").length : 0), 0)
    }
    expect(dots("related")).toBeGreaterThan(0)
    expect(dots("related")).toBeLessThan(dots("supports"))
    expect(dots("conflicts")).toBeLessThan(dots("supports"))
  })

  test("supports and supersedes are directed (arrows), related and conflicts are not", () => {
    const arrows = /[→←↑↓↗↘↙↖]/
    const undirected = report([memory("x"), memory("y")], [link("x", "y", "conflicts")])
    const graphOf = (graph: MemoryGraphReport) => plain(renderMemoryGraph({ report: graph, state: state({ selected: "x", mode: "all" }), width: 70, height: 12 })).slice(3, 9).join("\n")
    expect(graphOf(undirected)).not.toMatch(arrows)
    expect(graphOf(report([memory("x"), memory("y")], [link("x", "y", "supports")]))).toMatch(arrows)
    expect(graphOf(report([memory("x"), memory("y")], [link("x", "y", "supersedes")]))).toMatch(arrows)
  })

  test("memories take their dot color from the category, most used first; no category keeps the text color", () => {
    const graph = report([memory("a", { category: "tooling" }), memory("b", { category: "tooling" }), memory("c", { category: "style" }), memory("d")], [link("a", "b"), link("a", "c"), link("a", "d")])
    expect(memoryGraphCategories(graph)).toEqual([{ category: "tooling", count: 2, tone: "link" }, { category: "style", count: 1, tone: "warning" }, { category: "uncategorized", count: 1, tone: "text" }])
    const dots = renderMemoryGraph({ report: graph, state: state({ selected: "a", mode: "all" }), width: 120, height: 24 }).flat().filter((span) => span.text.includes("●"))
    for (const tone of ["link", "warning", "text"]) expect(dots.some((span) => span.fg === tone)).toBe(true)
  })

  test("a legend under the canvas names the categories and the link kinds the graph has", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state(), width: 120, height: 30 })).map((row) => row.slice(0, 80)).join("\n")
    expect(rows).toMatch(/● tooling 1/)
    expect(rows).toMatch(/● style 1/)
    expect(rows).toMatch(/● uncategorized 4/)
    for (const kind of ["related", "supports", "conflicts", "supersedes"]) expect(rows).toContain(` ${kind}`)
    const small = plain(renderMemoryGraph({ report: report([memory("x"), memory("y")], [link("x", "y")]), state: state(), width: 120, height: 30 })).join("\n")
    expect(small).not.toContain(" conflicts")
  })

  test("the selected memory is drawn with the selected glyph and the marked one with a ring", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: { ...state({ selected: "a", mode: "all" }), marked: "c" }, width: 120, height: 24 })).join("\n")
    expect(rows).toContain("◉")
    expect(rows).toContain("◎")
  })

  test("ego mode centers the selection; all mode keeps the most linked memory central", () => {
    const layoutEgo = memoryGraphLayout(SAMPLE, state({ selected: "e" }), { width: 70, height: 20 })
    expect(layoutEgo.center).toBe("e")
    const layoutAll = memoryGraphLayout(SAMPLE, state({ selected: "e", mode: "all" }), { width: 70, height: 20 })
    expect(layoutAll.center).toBe("a")
  })

  test("a custom glyph set can be passed through (box-line edges)", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ mode: "all" }), width: 120, height: 24, glyphs: { node: "o", selected: "@", h: "-", v: "|", up: "/", down: "\\" } })).join("\n")
    expect(rows).toContain("@")
    expect(rows).not.toMatch(/[⠁-⣿]/)
  })

  test("a short body still shows the selection as one line under the graph, inside the panel", () => {
    const rows = plain(renderMemoryGraph({ report: SAMPLE, state: state({ selected: "a" }), width: 70, height: 14 }))
    expect(rows.some((row) => row.includes("project · Use pnpm, never npm, in this repository"))).toBe(true)
    expect(rows[rows.length - 1]).toMatch(/^└─+┘$/)
  })

  test("layout metrics: split from 90 columns, stacked from 50 wide and 24 tall, one panel under that, bare when tiny", () => {
    expect(memoryGraphMetrics({ width: 120, height: 24 }).frame).toBe("split")
    expect(memoryGraphMetrics({ width: 89, height: 40 }).frame).toBe("stack")
    expect(memoryGraphMetrics({ width: 89, height: 23 }).frame).toBe("single")
    expect(memoryGraphMetrics({ width: 60, height: 8 }).frame).toBe("single")
    expect(memoryGraphMetrics({ width: 60, height: 6 }).frame).toBe("bare")
    expect(memoryGraphMetrics({ width: 29, height: 30 }).frame).toBe("bare")
    const split = memoryGraphMetrics({ width: 120, height: 24 })
    expect(split.panels.graph.width + split.panels.detail.width + 1).toBe(120)
    expect(split.canvas.width).toBe(split.panels.graph.width - 4)
    expect(1 + split.canvas.height + split.legend).toBe(24 - 4)
    const stack = memoryGraphMetrics({ width: 80, height: 30 })
    expect(stack.panels.graph.height + 1 + stack.panels.detail.height).toBe(30)
    expect(stack.detail.height).toBe(stack.panels.detail.height - 4)
  })

  test("the canvas the metrics promise is the canvas that is drawn", () => {
    for (const [width, height] of [[120, 24], [200, 55], [80, 30], [70, 9], [60, 14]] as Array<[number, number]>) {
      const metrics = memoryGraphMetrics({ width, height })
      const layout = memoryGraphLayout(SAMPLE, state(), metrics.canvas)
      expect(layout.width).toBe(metrics.canvas.width)
      expect(layout.nodes.every((node) => node.x1 <= metrics.canvas.width && node.y < metrics.canvas.height)).toBe(true)
    }
  })

  test("rendering is deterministic", () => {
    const input = { report: big(60), state: state({ selected: "m7" }), width: 120, height: 30 }
    expect(renderMemoryGraph(input)).toEqual(renderMemoryGraph(input))
  })
})

describe("the graph as text, where a canvas would have no readable names", () => {
  const NARROW = { width: 44, height: 20 }
  const render = (patch: Partial<MemoryGraphState>, height = 20) => plain(renderMemoryGraph({ report: SAMPLE, state: state({ mode: "all", ...patch }), width: 44, height }))
  const size = memoryGraphMetrics(NARROW).canvas

  test("lists every memory under its group and opens the selected one with its links", () => {
    const text = render({ selected: "a" }).join("\n")
    expect(text).toContain("About you 1")
    expect(text).toContain("tooling 1")
    expect(text).toContain("uncategorized 4")
    expect(text).toContain("› ● Use pnpm, never npm")
    expect(text).toMatch(/conflicts with +Old rule/)
    expect(text).not.toMatch(/[⠁-⣿]/)
  })

  test("up and down walk the list as it is written, left and right the groups, and both stop at the ends", () => {
    const order = memoryGraphGroups(SAMPLE).flatMap((group) => group.members)
    let current = order[0]!
    for (const next of order.slice(1)) {
      current = memoryGraphKey(state({ mode: "all", selected: current }), "j", SAMPLE, size).state.selected!
      expect(current).toBe(next)
    }
    const last = state({ mode: "all", selected: current })
    expect(memoryGraphKey(last, "j", SAMPLE, size).state).toBe(last)
    const [first, second] = memoryGraphGroups(SAMPLE)
    expect(memoryGraphKey(state({ mode: "all", selected: first!.members.at(-1)! }), "l", SAMPLE, size).state.selected).toBe(second!.members[0]!)
  })

  test("the selected memory is on screen at any height; enter shows it alone", () => {
    for (const height of [7, 9, 12]) for (const node of SAMPLE.nodes) expect(render({ selected: node.memoryId }, height).filter((row) => row.includes("› ●"))).toHaveLength(1)
    const alone = render({ mode: "ego", selected: "e" }).join("\n")
    expect(alone).toContain("Old rule: use npm everywhere")
    expect(alone).toMatch(/superseded by +Tests run/)
    expect(alone).not.toContain("An isolated note")
  })
})

describe("memory graph groups", () => {
  const loose = report(
    [
      memory("r1", { text: "Beta goes through a reviewed PR", category: "release" }),
      memory("r2", { text: "Never move a published tag", category: "release" }),
      memory("r3", { text: "Nightly is main", category: "release" }),
      memory("p1", { text: "Answer in Spanish", category: "preferences" }),
      memory("p2", { text: "No jargon", category: "preferences" }),
      memory("u1", { text: "A note with no category" }),
      memory("u2", { text: "Another note with no category" }),
    ],
    [link("r1", "r2")],
  )

  test("one group per category, biggest first; memories about the person stand apart only when there are project ones too", () => {
    expect(memoryGraphGroups(loose).map((group) => [group.label, group.members])).toEqual([["release 3", ["r1", "r2", "r3"]], ["preferences 2", ["p1", "p2"]], ["uncategorized 2", ["u1", "u2"]]])
    const about = memory("me", { scope: "user", category: "preferences" })
    expect(memoryGraphGroups(report([...loose.nodes, about], [])).map((group) => group.label)).toContain("About you 1")
    expect(memoryGraphGroups(report([about], [])).map((group) => group.label)).toEqual(["preferences 1"])
  })

  test("the whole view names every group and draws its memories around the name, which is never a memory you can select", () => {
    const size = { width: 100, height: 26 }
    const layout = memoryGraphLayout(loose, state({ mode: "all" }), size)
    expect(layout.nodes.map((node) => node.id).sort()).toEqual(["p1", "p2", "r1", "r2", "r3", "u1", "u2"])
    expect(layout.groups!.map((group) => group.label)).toEqual(["release 3", "preferences 2", "uncategorized 2"])
    expect(layout.hidden).toBe(0)
    const all = plain(renderMemoryGraph({ report: loose, state: state({ mode: "all" }), width: 140, height: 30 })).slice(0, -4).join("\n")
    for (const name of ["release 3", "preferences 2", "uncategorized 2"]) expect(all).toContain(name)
    expect(loose.links).toHaveLength(1)
  })

  test("the focused view of a linked memory draws its links only; one without links shows its own group", () => {
    const size = { width: 100, height: 26 }
    expect(memoryGraphLayout(loose, state({ selected: "r1" }), size).edges).toHaveLength(1)
    const alone = memoryGraphLayout(loose, state({ selected: "p1" }), size)
    expect(alone.nodes.map((node) => node.id).sort()).toEqual(["p1", "p2"])
  })
})
