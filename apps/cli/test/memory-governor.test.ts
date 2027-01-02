import { describe, expect, test } from "bun:test"
import { createMemoryGovernor, FRAMES_PER_COLLECTION, framesPerCollection, INPUT_QUIET_MS, MAX_SKIPPED_COLLECTIONS, RESIZED_FRAMES_PER_NUDGE, STARTUP_FRAMES, STARTUP_FRAMES_PER_COLLECTION } from "../src/ui/memory-governor"
import { createScreen } from "../src/ui/screen"
import { cells, takeCells } from "../src/view/wrap"

describe("memory governor", () => {
  test("collects once every N frames and starts counting again", () => {
    let collections = 0
    const governor = createMemoryGovernor({ every: 3, startupFrames: 0, collect: () => void collections++ })
    for (let i = 0; i < 9; i++) governor.frame()
    expect(collections).toBe(3)
    governor.frame()
    governor.frame()
    expect(collections).toBe(3)
    governor.frame()
    expect(collections).toBe(4)
  })

  test("a collection that takes long on a big heap pushes the next one out in proportion, and a cheap one keeps the interval", () => {
    const cost = [2, 40, 3, 4, 5]
    let clock = 0
    let collections = 0
    const governor = createMemoryGovernor({ every: 8, startupFrames: 0, now: () => clock, collect: () => { clock += cost[collections++] ?? 1 } })
    const frameAt = new Map<number, number>()
    for (let frame = 1; frame <= 120; frame++) {
      const before = collections
      governor.frame()
      if (collections > before) frameAt.set(collections, frame)
    }
    // 2 ms: every 8 frames. 40 ms: ten times the interval (80 frames) before the next. Then 3 ms and 4 ms are within the budget again.
    expect([...frameAt.values()]).toEqual([8, 16, 96, 104, 112])
  })

  test("a collection that costs 250 ms leaves the next 400 frames without another", () => {
    let clock = 0
    let collections = 0
    const governor = createMemoryGovernor({ every: 8, startupFrames: 0, now: () => clock, collect: () => { collections++; clock += 250 } })
    for (let frame = 0; frame < 400; frame++) governor.frame()
    expect(collections).toBe(1)
  })

  test("the start-up frames collect every few frames, then the interval applies", () => {
    let collections = 0
    const at: number[] = []
    const governor = createMemoryGovernor({ every: 8, now: () => 0, collect: () => void collections++ })
    for (let frame = 1; frame <= STARTUP_FRAMES + 16; frame++) {
      const before = collections
      governor.frame()
      if (collections > before) at.push(frame)
    }
    const startup = at.filter((frame) => frame <= STARTUP_FRAMES)
    expect(startup).toEqual(Array.from({ length: STARTUP_FRAMES / STARTUP_FRAMES_PER_COLLECTION }, (_, i) => (i + 1) * STARTUP_FRAMES_PER_COLLECTION))
    expect(at.filter((frame) => frame > STARTUP_FRAMES)).toEqual([STARTUP_FRAMES + 8, STARTUP_FRAMES + 16])
  })

  test("only the start-up collections hand the freed pages back, each right after its collection", () => {
    const order: string[] = []
    let frame = 0
    const governor = createMemoryGovernor({ every: 8, now: () => 0, collect: () => void order.push(`collect@${frame}`), release: () => void order.push(`release@${frame}`) })
    for (frame = 1; frame <= STARTUP_FRAMES + 16; frame++) governor.frame()
    const releases = order.filter((step) => step.startsWith("release"))
    expect(releases).toEqual(Array.from({ length: STARTUP_FRAMES / STARTUP_FRAMES_PER_COLLECTION }, (_, i) => `release@${(i + 1) * STARTUP_FRAMES_PER_COLLECTION}`))
    for (const release of releases) expect(order[order.indexOf(release) - 1]).toBe(release.replace("release", "collect"))
    expect(order.filter((step) => step.startsWith("collect")).length).toBe(releases.length + 2)
  })

  test("frames laid out for a new window size ask for a background collection every few of them, others never do", () => {
    let nudges = 0
    const governor = createMemoryGovernor({ every: 1_000, startupFrames: 0, collect: () => {}, nudge: () => void nudges++ })
    for (let frame = 0; frame < 40; frame++) governor.frame()
    expect(nudges).toBe(0)
    for (let frame = 0; frame < 5 * RESIZED_FRAMES_PER_NUDGE; frame++) governor.frame(true)
    expect(nudges).toBe(5)
    const off = createMemoryGovernor({ every: 0, collect: () => {}, nudge: () => void nudges++ })
    for (let frame = 0; frame < 40; frame++) off.frame(true)
    expect(nudges).toBe(5)
  })

  test("a dragged window still gets full collections, half as often as normal frames", () => {
    let collections = 0
    const governor = createMemoryGovernor({ every: 8, startupFrames: 0, now: () => 0, collect: () => void collections++, nudge: () => {} })
    for (let frame = 0; frame < 160; frame++) governor.frame(true)
    expect(collections).toBe(10)
  })

  test("0 frames turns it off", () => {
    let collections = 0
    const governor = createMemoryGovernor({ every: 0, collect: () => void collections++ })
    for (let i = 0; i < 100; i++) governor.frame()
    expect(collections).toBe(0)
  })

  test("MENDCODE_GC_FRAMES reads a whole number and falls back to the default for anything else", () => {
    expect(framesPerCollection({})).toBe(FRAMES_PER_COLLECTION)
    expect(framesPerCollection({ MENDCODE_GC_FRAMES: "16" })).toBe(16)
    expect(framesPerCollection({ MENDCODE_GC_FRAMES: "0" })).toBe(0)
    for (const bad of ["", "-1", "1.5", "many", "99999"]) expect(framesPerCollection({ MENDCODE_GC_FRAMES: bad })).toBe(FRAMES_PER_COLLECTION)
  })

  test("the screen asks for a collection after every Nth drawn frame, in both modes", () => {
    for (const inline of [false, true]) {
      let collections = 0
      const screen = createScreen({ columns: 20, rows: 4, write: () => undefined }, { MENDCODE_GC_FRAMES: "4", MENDCODE_MOUSE: "0" }, { inline, collectGarbage: () => void collections++ })
      for (let i = 0; i < 10; i++) screen.draw([[{ text: `frame ${i}` }]])
      expect(collections).toBe(2)
    }
  })

  test("a collection due while keys arrive waits until they rest, then runs once from its timer", () => {
    let clock = 0
    let collections = 0
    const timers: Array<{ at: number; run: () => void; cancelled?: boolean }> = []
    const later = (run: () => void, ms: number) => { const timer: { at: number; run: () => void; cancelled?: boolean } = { at: clock + ms, run }; timers.push(timer); return () => { timer.cancelled = true } }
    const advance = (to: number) => {
      clock = to
      for (const timer of timers.splice(0).filter((each) => !each.cancelled)) if (timer.at <= clock) timer.run(); else timers.push(timer)
    }
    let nudges = 0
    const governor = createMemoryGovernor({ every: 2, startupFrames: 0, now: () => clock, later, collect: () => void collections++, nudge: () => void nudges++ })
    // Typing: a key and its echo frame every 60 ms. No full collection runs between keys; each one due asks for a background one.
    const keys = 2 * MAX_SKIPPED_COLLECTIONS
    for (let key = 0; key < keys; key++) {
      advance(key * 60)
      governor.noteInput()
      governor.frame()
    }
    expect(collections).toBe(0)
    expect(nudges).toBe(MAX_SKIPPED_COLLECTIONS)
    // The keys rest: the collection owed runs once, from the timer, without waiting for another frame.
    const lastKey = (keys - 1) * 60
    advance(lastKey + INPUT_QUIET_MS - 1)
    expect(collections).toBe(0)
    advance(lastKey + INPUT_QUIET_MS)
    expect(collections).toBe(1)
    advance(5_000)
    expect(collections).toBe(1)
    // Frames with no key keep the usual interval.
    governor.frame()
    governor.frame()
    expect(collections).toBe(2)
  })

  test("keys that never rest still get a full collection after a few skipped ones, so the process does not keep growing", () => {
    let clock = 0
    let collections = 0
    const governor = createMemoryGovernor({ every: 1, startupFrames: 0, now: () => clock, later: () => () => {}, collect: () => void collections++, nudge: () => {} })
    for (let key = 0; key < 4 * (MAX_SKIPPED_COLLECTIONS + 1); key++) {
      clock = key * 30
      governor.noteInput()
      governor.frame()
    }
    expect(collections).toBe(4)
  })

  test("leaving the screen drops a collection still waiting for the keys to rest", () => {
    let clock = 0
    let collections = 0
    let cancelled = 0
    const governor = createMemoryGovernor({ every: 1, startupFrames: 0, now: () => clock, later: () => () => void cancelled++, collect: () => void collections++ })
    governor.noteInput()
    governor.frame()
    governor.dispose()
    expect(cancelled).toBe(1)
    expect(collections).toBe(0)
  })
})

/** The cut the screen used to make cell by cell: the reference `takeCells` has to match. */
function reference(text: string, room: number) {
  let out = ""
  let width = 0
  for (const cell of cells(text)) {
    if (cell.text === "\n") continue
    if (width + cell.width > room) break
    out += cell.text
    width += cell.width
  }
  return { text: out, width }
}

describe("takeCells", () => {
  const samples = [
    "",
    "plain ascii text",
    "box ─── drawing │ and ‹accents› é ü",
    "中文 wide cells and ascii",
    "✅ done ⚠️ warn 👍🏽 ok 👨‍👩‍👧 family 🇵🇦",
    "tab\tinside and a\nnewline",
    "\x1b[31mred\x1b[0m escape",
    "é combining mark",
    "line one\n",
  ]

  test("cuts at the same cell the cell-by-cell walk did, for every room", () => {
    for (const text of samples) for (let room = -1; room <= 40; room++) expect(takeCells(text, room)).toEqual(reference(text, room))
  })

  test("a wide cell that does not fit stops the cut, even when a narrower one would", () => {
    expect(takeCells("a中b", 2)).toEqual({ text: "a", width: 1 })
    expect(takeCells("a中b", 3)).toEqual({ text: "a中", width: 3 })
  })
})
