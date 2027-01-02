import { expect, test } from "bun:test"
import { endsUnfinished, withoutUnfinished } from "../src/unfinished"

test("the mark leaves the answer only when it is the last line, alone, decorated or not", () => {
  for (const mark of ["[not finished]", "**[Not finished]**", "`[not finished]`\n"]) {
    expect(withoutUnfinished(`Shall I publish it?\n\n${mark}`)).toBe("Shall I publish it?")
    expect(endsUnfinished(`Shall I publish it?\n\n${mark}`)).toBe(true)
  }
  expect(withoutUnfinished("[not finished]")).toBe("")
  for (const text of ["The line [not finished]", "[not finished]\nMore text.", "```\n[not finished]\n```", "Done.\n"]) {
    expect(withoutUnfinished(text)).toBe(text)
    expect(endsUnfinished(text)).toBe(false)
  }
})

test("while the answer is being written, the start of the mark does not flash", () => {
  for (const part of ["[", "[not", "**[not fin", "[not finished]"]) expect(withoutUnfinished(`Waiting.\n\n${part}`, true)).toBe("Waiting.")
  expect(withoutUnfinished("Waiting.\n\n[notes](a.md)", true)).toBe("Waiting.\n\n[notes](a.md)")
  expect(withoutUnfinished("Waiting.\n\n[not")).toBe("Waiting.\n\n[not")
})
