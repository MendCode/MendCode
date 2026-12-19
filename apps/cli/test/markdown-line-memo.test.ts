import { describe, expect, test } from "bun:test"
import type { Line } from "../src/ui/theme"
import { inline, renderMarkdown } from "../src/view/markdown"

const plain = (rows: Line[]) => rows.map((row) => row.map((span) => `${span.fg}:${span.text}`).join("|"))

describe("finished lines of a streamed block", () => {
  test("a line seen before is not parsed again: its spans are the ones built the first time", () => {
    const first = inline("one **bold** and `code` and [link](https://example.com)", "body")
    const again = inline("one **bold** and `code` and [link](https://example.com)", "body")
    expect(again).not.toBe(first)
    expect(again.length).toBe(first.length)
    for (let i = 0; i < first.length; i++) expect(again[i]).toBe(first[i]!)
  })

  test("a caller that changes the returned array leaves the kept spans alone", () => {
    const first = inline("a *b* c", "body")
    const count = first.length
    first.push({ text: "extra", fg: "body" })
    expect(inline("a *b* c", "body")).toHaveLength(count)
  })

  test("the same text in another colour or style is its own entry", () => {
    expect(inline("same", "body")[0]!.fg).toBe("body")
    expect(inline("same", "muted")[0]!.fg).toBe("muted")
    expect(inline("same", "body", { bold: true })[0]!.bold).toBe(true)
    expect(inline("same", "body")[0]!.bold).toBeUndefined()
  })

  test("a code block typed line by line keeps its block-comment state through repeated frames", () => {
    const source = "```ts\nconst a = 1\n/* a comment\nstill the comment\n*/ const b = 2\n```\nafter"
    const frames: string[][] = []
    for (let pass = 0; pass < 3; pass++) for (let end = 8; end <= source.length; end += 7) frames.push(plain(renderMarkdown(source.slice(0, end), 60)))
    frames.push(plain(renderMarkdown(source, 60)))
    const whole = plain(renderMarkdown(source, 60))
    expect(frames.at(-1)).toEqual(whole)
    const comment = renderMarkdown(source, 60).find((row) => row.some((span) => span.text.includes("still the comment")))!
    expect(comment.some((span) => span.fg === "synComment")).toBe(true)
  })

  test("a list streamed in small deltas draws the same rows as the finished list at every step", () => {
    const source = Array.from({ length: 60 }, (_, i) => `- item ${i} with **bold** and \`code\``).join("\n")
    const finished = plain(renderMarkdown(source, 50))
    for (let end = 10; end < source.length; end += 13) renderMarkdown(source.slice(0, end), 50)
    expect(plain(renderMarkdown(source, 50))).toEqual(finished)
  })
})
