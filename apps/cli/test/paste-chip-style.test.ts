import { afterEach, describe, expect, test } from "bun:test"
import type { Line } from "../src/ui/theme"
import { activeTheme, setTheme, sgr } from "../src/ui/theme"
import { THEMES } from "../src/themes"
import { cleanTemps } from "./session-ui-harness"
import { bench, paste, type Bench } from "./inline-attachments-helpers"

afterEach(cleanTemps)

const BIG = "pasted log line with some detail\n".repeat(150)
const LABEL = `[Pasted Content ${BIG.length} chars]`
/** The chip's look since large pastes became labels: the theme's background on its secondary colour. */
const CHIP = { fg: "background", bg: "secondary" }

/** Every span of the latest frame that shows part of the paste label, with the row it is on. */
function labelSpans(b: Bench) {
  const frame: Line[] = b.h.frames.at(-1) ?? []
  return frame.flatMap((row, at) => row.filter((span) => /Pasted|Content \d|\d+ chars\]/.test(span.text)).map((span) => ({ ...span, row: at })))
}

describe("a large paste shows in the prompt as a styled chip", () => {
  for (const mode of ["minimal", "balanced", "full"] as const) {
    test(`${mode}: the label is one span in the chip's colours`, async () => {
      const b = bench({ mode, profile: { pasteSummaryMinChars: 1000 } })
      await b.type("look at ")
      await b.type(paste(BIG))
      await b.type(" please")
      expect(b.text).toBe(`look at ${LABEL} please`)
      expect(labelSpans(b)).toEqual([expect.objectContaining({ text: LABEL, ...CHIP })])
    })
  }

  test("a label at the edge of the prompt wraps to the next row whole and keeps its colours", async () => {
    const b = bench({ width: 60, profile: { pasteSummaryMinChars: 1000 } })
    await b.type("look at this thing here please ok ")
    await b.type(paste(BIG))
    await b.type(" ok")
    const spans = labelSpans(b)
    expect(spans).toEqual([expect.objectContaining({ text: LABEL, ...CHIP })])
    // It starts the row under the typed words instead of being cut between the two.
    expect(b.prompt().split("\n")).toHaveLength(2)
  })

  test("the cursor steps over the chip and backspace takes it whole, with its paste", async () => {
    const b = bench({ profile: { pasteSummaryMinChars: 1000 } })
    await b.type(paste(BIG))
    await b.type("\x1b[D")
    await b.type("x")
    expect(b.text).toBe(`x${LABEL}`)
    await b.type("\x1b[F")
    await b.type("\x7f")
    expect(b.text).toBe("x")
    await b.type("\r")
    expect(b.submitted()?.text).toBe("x")
  })

  test("an image token and a converted :shortcode: beside it leave the chip styled", async () => {
    const b = bench({ profile: { pasteSummaryMinChars: 1000, emojiShortcodes: true } })
    await b.type(paste(BIG))
    await b.type(" ")
    await b.type(paste("/shots/one.png"))
    // The image token is followed by a space of its own.
    for (const key of "hot :fire:") await b.h.app.onKey(key)
    await Bun.sleep(20)
    b.h.app.render()
    expect(b.text).toBe(`${LABEL} [Image #1] hot 🔥`)
    expect(labelSpans(b)).toEqual([expect.objectContaining({ text: LABEL, ...CHIP })])
    const row = b.h.frames.at(-1)!.find((line) => line.some((span) => span.text === LABEL))!
    expect(row.find((span) => span.text === "[Image #1]")).toMatchObject({ fg: "background" })
  })

  test("every built-in theme draws the chip with a background of its own", () => {
    const before = activeTheme().name
    try {
      for (const theme of THEMES) {
        setTheme(theme.name)
        const code = sgr({ text: LABEL, ...CHIP } as Line[number], "truecolor")
        expect(code, theme.name).toMatch(/[;[](4[0-7]|10[0-7]|48;[25];[\d;]+)(;|m)/)
      }
    } finally {
      setTheme(before)
    }
  })
})
