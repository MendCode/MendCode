import { describe, expect, test } from "bun:test"
import { createEscapeHold } from "../src/ui/escape-hold"
import { createKeyTokenizer } from "../src/ui/keys"
import { terminalPixels } from "../src/ui/terminal-pixels"

/** A clock and timers the test moves by hand, so "the loop was blocked for 300 ms" is exact. */
function clock() {
  let time = 0
  let next = 1
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    now: () => time,
    setTimer: (run: () => void, ms: number) => { timers.set(next, { at: time + ms, run }); return next++ },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    /** Time passes while the loop is free: due timers run at their time. */
    advance(ms: number) {
      const end = time + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        time = due[1].at
        due[1].run()
      }
      time = end
    },
    /** The loop is blocked: time passes and no timer runs; the first one that was due runs when it frees up, before any input is read. */
    block(ms: number) {
      time += ms
      for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.run() }
    },
  }
}

/** What the app sees: the stdin hold, then the terminal-pixel reply filter and the key tokenizer, as `main.ts` and `screen.ts` chain them. */
function terminal() {
  const time = clock()
  const geometry = terminalPixels({ size: () => ({ width: 100, height: 30 }), tty: true, write: () => undefined })
  const tokenize = createKeyTokenizer()
  const keys: string[] = []
  const hold = createEscapeHold({ deliver: (text) => { for (const token of tokenize(geometry.consume(text))) keys.push(token.type === "key" ? token.seq : token.text) }, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer })
  return { time, hold, keys }
}

describe("a terminal reply split across reads", () => {
  test("`Esc [ 4 ; 912 ; 612 t` in pieces with delays inserts no text and is not the Esc key", () => {
    const { time, hold, keys } = terminal()
    for (const piece of ["\x1b", "[4;91", "2;61", "2t"]) {
      hold.feed(piece)
      time.advance(10)
    }
    time.advance(500)
    expect(keys).toEqual([])
  })

  test("the cut can fall after `Esc [` or after the report number", () => {
    for (const cut of [1, 2, 3, 4, 7, 10]) {
      const { time, hold, keys } = terminal()
      const reply = "\x1b[4;912;612t"
      hold.feed(reply.slice(0, cut))
      time.advance(10)
      hold.feed(reply.slice(cut))
      time.advance(500)
      expect(keys).toEqual([])
    }
  })

  test("a loop blocked for a long time while the reply was in flight: the late timer does not turn the Esc into a key", () => {
    const { time, hold, keys } = terminal()
    hold.feed("\x1b")
    time.block(300)
    expect(keys).toEqual([])
    hold.feed("[4;912;612t")
    time.advance(500)
    expect(keys).toEqual([])
  })

  test("a reply that follows typed text keeps the text and drops the reply", () => {
    const { time, hold, keys } = terminal()
    hold.feed("ab\x1b")
    time.advance(5)
    hold.feed("[4;912;612t")
    time.advance(500)
    expect(keys).toEqual(["ab"])
  })

  test("an OSC reply cut after its Esc is still one reply", () => {
    const { time, hold, keys } = terminal()
    hold.feed("\x1b")
    time.advance(5)
    hold.feed("]11;rgb:1a1a/1b1b/1c1c\x07")
    time.advance(500)
    expect(keys).toEqual([])
  })
})

describe("the Esc key", () => {
  test("a lone Esc is the key once the window passes", () => {
    const { time, hold, keys } = terminal()
    hold.feed("\x1b")
    expect(keys).toEqual([])
    time.advance(60)
    expect(keys).toEqual(["\x1b"])
  })

  test("a lone Esc is the key when the loop was blocked but nothing else was waiting", () => {
    const { time, hold, keys } = terminal()
    hold.feed("\x1b")
    time.block(300)
    time.advance(200)
    expect(keys).toEqual(["\x1b"])
  })

  test("Esc then a letter typed later is Esc and the letter, not alt+letter", () => {
    const { time, hold, keys } = terminal()
    hold.feed("\x1b")
    time.advance(5)
    hold.feed("a")
    time.advance(100)
    expect(keys).toEqual(["\x1b", "a"])
  })

  test("Esc inside a read with more is not held, and alt+key arriving whole is one key", () => {
    const { hold, keys } = terminal()
    hold.feed("\x1bx")
    hold.feed("\x1b[A")
    expect(keys).toEqual(["\x1bx", "\x1b[A"])
  })

  test("alt+[ typed alone is delivered after the window, as it always was", () => {
    const time = clock()
    const delivered: string[] = []
    const hold = createEscapeHold({ deliver: (text) => void delivered.push(text), now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer })
    hold.feed("\x1b[")
    expect(delivered).toEqual([])
    time.advance(60)
    expect(delivered).toEqual(["\x1b["])
  })
})
