import { expect, test } from "bun:test"
import { paced } from "../src/ui/app/paced"
import { renderMarkdown, renderMarkdownWhole } from "../src/view/markdown"

test("one early refresh per burst, then the normal gap", async () => {
  let now = 0, runs = 0
  const ask = paced(() => { runs++ }, 300, () => now, 100)
  ask()
  now = 101
  ask()
  expect(runs).toBe(2)
  now = 399
  ask()
  ask()
  expect(runs).toBe(2)
  await Bun.sleep(20)
  expect(runs).toBe(3)
})

test("closed equations reuse earlier rows; open equations can span blank lines", () => {
  for (const [open, close] of [["$$", "$$"], ["\\[", "\\]"]] as const) {
    const start = `${open}x^2${close}\n\n${"a sentence. ".repeat(24)}\n\ntail`
    const first = renderMarkdown(start, 80)
    expect(renderMarkdown(start + "!", 80)[0]).toBe(first[0]!)
    for (const suffix of ["", "\n\ny", `\n\ny\n${close}`, `\n\ny\n${close}\n\ndone`]) {
      const text = `${start}\n\n  ${open}x${suffix}`
      expect(renderMarkdown(text, 80)).toEqual(renderMarkdownWhole(text, 80))
    }
  }
})
