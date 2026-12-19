import { beforeAll, describe, expect, test } from "bun:test"
import type { Line } from "../src/ui/theme"
import { renderMarkdown, renderMarkdownWhole, type MarkdownStyle } from "../src/view/markdown"
import { ensureMermaid } from "../src/view/mermaid-lazy"
import { budgetMs } from "../../../scripts/test-budget"

const FULL: MarkdownStyle = { enhanced: true, table: "box", heading: "underline", copy: "all", rtl: true }
const text = (rows: Line[]) => rows.map((row) => row.map((span) => span.text).join(""))

const diagram = (n: number) => {
  const rows = ["```mermaid", "flowchart TD"]
  for (let i = 0; i < 16; i++) rows.push(`  N${i}[Step ${n}-${i} does work] --> N${i + 1}[Step ${n}-${i + 1} next]`)
  rows.push("  N3 --> N12", "  N5 -->|retry| N2", "```")
  return rows.join("\n")
}
const table = (n: number) => `| Name | Qty | Notes |\n|:--|--:|:--|\n| apple ${n} | 3 | red and round |\n| kiwi | 12 | green |`
const answer = Array.from({ length: 8 }, (_, i) => [`Paragraph ${i} with **bold** and \`code\`.`, diagram(i), ...(i % 3 === 0 ? [table(i)] : [])].join("\n\n")).join("\n\n")

beforeAll(async () => {
  while (!ensureMermaid()) await new Promise((resolve) => setTimeout(resolve, 20))
})

describe("a streamed answer with many diagrams", () => {
  test("a closed diagram is laid out once: the same source at the same width gives the rows built the first time", () => {
    const source = `${diagram(1)}\n\nafter`
    const first = renderMarkdown(source, 100, "body", { style: FULL })
    const again = renderMarkdown(`${source} and more`, 100, "body", { style: FULL })
    expect(again[0]).toBe(first[0]!)
    expect(again.length).toBe(first.length)
  })

  test("every step of a streamed answer draws what the whole render draws", () => {
    for (let end = 97; end < answer.length; end += 211) expect(text(renderMarkdown(answer.slice(0, end), 90, "body", { style: FULL }))).toEqual(text(renderMarkdownWhole(answer.slice(0, end), 90, "body", { style: FULL })))
    expect(text(renderMarkdown(answer, 90, "body", { style: FULL }))).toEqual(text(renderMarkdownWhole(answer, 90, "body", { style: FULL })))
  })

  test("a delta costs the open paragraph, not the diagrams and tables already closed", () => {
    renderMarkdown(answer, 100, "body", { style: FULL })
    const started = performance.now()
    let deltas = 0
    for (let end = 20; end <= answer.length; end += 20, deltas++) renderMarkdown(answer.slice(0, end), 100, "body", { style: FULL })
    expect((performance.now() - started) / deltas).toBeLessThan(budgetMs(0.6))
  })
})
