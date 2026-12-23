import { afterAll, describe, expect, test } from "bun:test"
import { createPtyScreen } from "../../../scripts/pty-screen"
import { createReadingPlace, rowOfText, textPlace } from "../src/ui/app/reading-place"
import { createResizeFrames, RESIZE_FRAME_MS } from "../src/ui/resize-frames"
import { createScreen } from "../src/ui/screen"
import type { TuiProfile } from "../src/view/tui-profile"
import { appHarness, cleanTemps, conversation, plain, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)

const ENV = { MENDCODE_MOUSE: "0", MENDCODE_TERMINAL_TITLE: "0", MENDCODE_TERMINAL_MODE: "0" }
const SYNC_START = "\x1b[?2026h"
const SYNC_END = "\x1b[?2026l"
const PAGE_UP = "\x1b[5~"
const END = "\x1b[F"

/** Every word is its own number, so a row says exactly which part of the chat it shows. */
const words = (from: number, count: number) => Array.from({ length: count }, (_, n) => `w${String(from + n).padStart(5, "0")}`).join(" ")

/** The app on the real screen, whose bytes feed a terminal that keeps its cells when the window changes, as real ones do. */
function terminal({ width = 110, height = 30, turns = 30, inline = false, profile = {} }: { width?: number; height?: number; turns?: number; inline?: boolean; profile?: Partial<TuiProfile> } = {}) {
  const vt = createPtyScreen(width, height)
  /** What the terminal could show between two writes: a synchronized frame is shown whole, everything else as it arrives. */
  const shown: string[] = []
  const writes: string[] = []
  const output = {
    columns: width, rows: height, isTTY: true,
    write(data: string) {
      writes.push(data)
      vt.feed(data)
      shown.push(vt.text())
      return true
    },
  }
  const screen = createScreen(output, ENV, { inline })
  const h = appHarness({ screen, width, height, mode: "balanced", dataDir: tempDir("resize-data-"), directory: tempDir("resize-project-"), profile })
  const script = conversation(h.sessionId, (event) => h.app.onEvent(event))
  screen.enter()
  for (let turn = 0; turn < turns; turn++) script.exchange(`question ${turn}`, words(turn * 200, 200))
  h.app.render()
  const resize = (columns: number, rows: number) => {
    vt.resizeKeeping(columns, rows)
    screen.resize(columns, rows)
  }
  /** The same frame painted by a new screen on an empty terminal: what the window has to look like. */
  const clean = (columns: number, rows: number) => {
    const fresh = createPtyScreen(columns, rows)
    createScreen({ columns, rows, isTTY: true, write: (data: string) => (fresh.feed(data), true) }, ENV).draw(h.frames.at(-1)!, h.cursors.at(-1))
    return fresh.text()
  }
  /** The words on the first row of the chat that has any. */
  const top = () => (h.frames.at(-1)!.map(plain).map((row) => row.match(/w\d{5}/g)).find((row) => row) ?? []) as string[]
  return { ...h, screen, script, vt, shown, writes, resize, clean, top }
}

/** A drag from 110x30 to very narrow and back, by way of every kind of step. */
const drag: Array<[number, number]> = [
  ...Array.from({ length: 24 }, (_, n): [number, number] => [110 - n * 4, 30 - Math.floor(n / 2)]),
  [12, 8], [8, 5], [3, 3], [1, 1], [24, 12],
  ...Array.from({ length: 24 }, (_, n): [number, number] => [18 + n * 4, 19 + Math.floor(n / 2)]),
  [110, 30],
]

describe("dragging the window", () => {
  test("never shows an empty screen, writes only whole frames and leaves nothing of the old size", () => {
    const t = terminal({ profile: { sidebar: "auto" } })
    const before = t.vt.text()
    t.shown.length = t.writes.length = 0
    for (const [width, height] of drag) {
      t.resize(width, height)
      t.app.render()
      expect(t.vt.text()).toBe(t.clean(width, height))
    }
    // 1x1 and 3x3 have no room to say much; from 8 columns up something is always there.
    expect(t.shown.filter((text) => !text.trim() && text.split("\n")[0]!.length >= 8)).toEqual([])
    expect(t.writes.length).toBe(drag.length)
    for (const write of t.writes) {
      expect(write.startsWith(SYNC_START) && write.endsWith(SYNC_END)).toBe(true)
      expect(write).not.toContain("\x1b[2J")
    }
    expect(t.vt.text()).toBe(before)
    expect(t.vt.unsupported).toEqual([])
  })

  test("the last frame stays on screen while sizes arrive faster than frames", () => {
    const t = terminal()
    t.writes.length = 0
    for (const [width, height] of drag.slice(0, 20)) {
      t.resize(width, height)
      expect(t.vt.text().trim()).not.toBe("")
    }
    expect(t.writes).toEqual([])
    t.app.render()
    expect(t.vt.text()).toBe(t.clean(...drag[19]!))
  })

  test("wrapping is off only inside the frame that covers a new size", () => {
    const t = terminal()
    t.resize(90, 28)
    t.writes.length = 0
    t.app.render()
    expect(t.writes[0]!.indexOf("\x1b[?7l")).toBeGreaterThan(0)
    expect(t.writes[0]!.indexOf("\x1b[?7h")).toBeGreaterThan(t.writes[0]!.indexOf("\x1b[?7l"))
    t.script.exchange("one more", "answer")
    t.writes.length = 0
    t.app.render()
    expect(t.writes.join("")).not.toContain("\x1b[?7")
  })

  test("an open page follows the window too", async () => {
    const t = terminal()
    await t.type("/help\r")
    expect(t.app.page).toBeDefined()
    t.shown.length = 0
    for (const [width, height] of drag.filter(([width]) => width >= 24)) {
      t.resize(width, height)
      t.app.render()
      expect(t.vt.text()).toBe(t.clean(width, height))
    }
    expect(t.shown.filter((text) => !text.trim())).toEqual([])
  })

  test("a size of zero, as a closing window reports, changes nothing", () => {
    const t = terminal()
    const before = t.vt.text()
    t.writes.length = 0
    t.screen.resize(0, 0)
    t.screen.resize(undefined as unknown as number, undefined as unknown as number)
    expect(t.screen.size).toEqual({ width: 110, height: 30 })
    t.app.render()
    expect(t.vt.text()).toBe(before)
  })

  test("a resize after leaving writes nothing on the shell's screen", () => {
    const t = terminal()
    t.screen.leave()
    t.writes.length = 0
    t.resize(80, 20)
    t.app.render()
    expect(t.writes).toEqual([])
  })

  test("inline mode erases its region in the frame that draws it again", () => {
    const t = terminal({ inline: true, turns: 2 })
    t.writes.length = 0
    t.resize(90, 28)
    t.resize(80, 26)
    expect(t.writes).toEqual([])
    t.app.render()
    expect(t.writes).toHaveLength(1)
    expect(t.writes[0]!.startsWith(SYNC_START) && t.writes[0]!.endsWith(SYNC_END)).toBe(true)
  })
})

describe("the place being read", () => {
  const pages = async (t: ReturnType<typeof terminal>, count: number) => {
    for (let n = 0; n < count; n++) await t.app.onKey(PAGE_UP)
    t.app.render()
  }

  test("stays on the first row at every width and height, and comes back exactly", async () => {
    const t = terminal({ profile: { sidebar: "hidden" } })
    await pages(t, 6)
    const word = t.top()[0]!
    const before = t.text()
    for (const [width, height] of drag.filter(([width, height]) => width >= 24 && height >= 14)) {
      t.resize(width, height)
      t.app.render()
      expect({ width, height, held: t.top().includes(word) }).toEqual({ width, height, held: true })
    }
    expect(t.text()).toEqual(before)
  })

  test("holds while an answer keeps arriving below", async () => {
    const t = terminal({ profile: { sidebar: "hidden" } })
    await pages(t, 6)
    const word = t.top()[0]!
    for (const [step, width] of [100, 84, 70, 58, 72, 96, 110].entries()) {
      t.resize(width, 30)
      t.app.render()
      expect(t.top()).toContain(word)
      t.script.exchange(`later ${step}`, words(50_000 + step * 100, 100))
      t.app.render()
      expect(t.top()).toContain(word)
    }
  })

  test("the bottom stays the bottom, and new output is followed after the drag", () => {
    const t = terminal({ profile: { sidebar: "hidden" } })
    for (const width of [90, 60, 40, 75, 110]) {
      t.resize(width, 30)
      t.app.render()
      expect(t.text().join("\n")).toContain("w05999")
    }
    t.script.exchange("again", "the newest answer")
    t.app.render()
    expect(t.text().join("\n")).toContain("the newest answer")
  })

  test("End after a drag goes back to the newest row", async () => {
    const t = terminal({ profile: { sidebar: "hidden" } })
    await pages(t, 4)
    t.resize(70, 24)
    t.app.render()
    expect(t.text().join("\n")).not.toContain("w05999")
    await t.app.onKey(END)
    t.app.render()
    expect(t.text().join("\n")).toContain("w05999")
  })
})

describe("a row by what it says", () => {
  const rows = (...text: string[]) => text.map((line) => ({ text: line }))

  test("is found again after the text wraps elsewhere", () => {
    const wide = rows("● one two three", "  four five six", "", "  seven eight")
    const narrow = rows("● one two", "  three four", "  five six", "", "  seven", "  eight")
    expect(rowOfText(narrow, textPlace(wide, 1))).toBe(1)
    expect(rowOfText(narrow, textPlace(wide, 3))).toBe(4)
    expect(rowOfText(narrow, textPlace(wide, 2))).toBe(3)
    expect(rowOfText(wide, textPlace(wide, 3))).toBe(3)
  })

  test("text added at the end of a message does not move it; a card cut to the width is followed in proportion", () => {
    const before = rows("alpha", "bravo", "gamma")
    expect(rowOfText(rows("alpha", "bravo", "gamma", "delta", "omega"), textPlace(before, 1))).toBe(1)
    const card = (text: string[]) => text.map((line) => ({ text: line, kind: "tool_call" as const }))
    expect(rowOfText(card(["alphaalpha", "bravobravo", "gammagamma"]), textPlace(card(["alpha", "bravo", "gamma"]), 1))).toBe(1)
  })

  test("an empty block and a row past its end have a place", () => {
    expect(rowOfText([], textPlace([], 4))).toBe(0)
    expect(rowOfText(rows("a"), textPlace(rows("a", "b"), 9))).toBe(1)
  })

  test("nothing is held at the bottom or in another chat", () => {
    const place = createReadingPlace()
    const size = { width: 80, windowHeight: 24 }
    place.note({ ...size, key: "a", offset: 0, follow: true, moved: false, visible: [] })
    expect(place.moved({ ...size, width: 60, key: "a", offset: 0, follow: true })).toBe(false)
    expect(place.moved({ ...size, width: 60, key: "b", offset: 5, follow: false })).toBe(false)
    expect(place.offset({ blockLines: () => [], offsetForAnchor: () => 3 }, 60, 20)).toBeUndefined()
  })
})

describe("the pace of the frames", () => {
  function clock(cost = 0) {
    let time = 0
    let timers: Array<{ at: number; run: () => void }> = []
    const drawn: number[] = []
    const frames = createResizeFrames({
      draw: () => { drawn.push(time); time += cost },
      now: () => time,
      later: (run, ms) => void timers.push({ at: time + ms, run }),
    })
    return {
      frames, drawn,
      pending: () => timers.length,
      to(next: number) {
        for (let due = timers.find((timer) => timer.at <= next); due; due = timers.find((timer) => timer.at <= next)) {
          timers = timers.filter((timer) => timer !== due)
          time = Math.max(time, due.at)
          due.run()
        }
        time = Math.max(time, next)
      },
    }
  }

  test("the first size is drawn at once and the last one always is", () => {
    const c = clock()
    for (let at = 0; at < 10; at++) { c.to(at); c.frames.request() }
    expect(c.drawn).toEqual([0])
    expect(c.pending()).toBe(1)
    c.to(100)
    expect(c.drawn).toEqual([0, RESIZE_FRAME_MS])
    expect(c.pending()).toBe(0)
  })

  test("a slow frame leaves as much time free as it took, and never queues more than one", () => {
    const c = clock(40)
    for (let at = 0; at < 400; at += 5) { c.to(at); c.frames.request(); expect(c.pending()).toBeLessThanOrEqual(1) }
    c.to(1_000)
    for (const [n, at] of c.drawn.entries()) if (n) expect(at - c.drawn[n - 1]!).toBeGreaterThanOrEqual(80)
  })

  test("a frame that fails does not stop the next ones", () => {
    let calls = 0
    let time = 0
    const frames = createResizeFrames({ draw: () => { if (!calls++) throw new Error("layout") }, now: () => time, later: () => {} })
    expect(() => frames.request()).toThrow("layout")
    time = 100
    frames.request()
    expect(calls).toBe(2)
  })
})
