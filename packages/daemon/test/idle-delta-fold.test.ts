import { expect, test } from "bun:test"
import { createVirtualClock } from "@mendcode/kernel"
import { createIdleDeltaFold, TYPING_RETRY_MS } from "../src/idle-delta-fold"
import { hosting, typing, yieldToKeys, TYPING_REST_MS } from "../src/hosting"

test("folding never runs at startup or while busy, stops when complete and cancels on shutdown", () => {
  const clock = createVirtualClock(0)
  let busy = true, calls = 0
  const fold = createIdleDeltaFold({ clock, busy: () => busy, step: () => ({ complete: ++calls === 2 }), warn: () => {} })
  expect(calls).toBe(0)
  clock.advance(30_000)
  expect(calls).toBe(0)
  busy = false
  clock.advance(30_000)
  expect(calls).toBe(1)
  clock.advance(30_000)
  expect(calls).toBe(2)
  clock.advance(30_000)
  expect(calls).toBe(2)
  fold.dispose()
  const stopped = createIdleDeltaFold({ clock, busy: () => false, step: () => { calls++; return { complete: false } }, warn: () => {} })
  stopped.dispose()
  clock.advance(30_000)
  expect(calls).toBe(2)
})

test("a step that waits to be woken is armed only by wake, once, and waits out a busy daemon", () => {
  const clock = createVirtualClock(0)
  let busy = true, calls = 0
  const fold = createIdleDeltaFold({ clock, delayMs: 10_000, onWake: true, busy: () => busy, step: () => ({ complete: ++calls > 0 }), warn: () => {} })
  clock.advance(120_000)
  expect(calls).toBe(0)
  fold.wake()
  fold.wake()
  clock.advance(9_999)
  expect(calls).toBe(0)
  clock.advance(1)
  expect(calls).toBe(0)
  busy = false
  clock.advance(10_000)
  expect(calls).toBe(1)
  clock.advance(120_000)
  expect(calls).toBe(1)
  fold.wake()
  fold.dispose()
  clock.advance(120_000)
  expect(calls).toBe(1)
})

test("while keys arrive in the terminal hosting the daemon a due step looks again shortly instead of running, and small steps follow each other closely", () => {
  const clock = createVirtualClock(0)
  let keys = true, calls = 0
  const labels: string[] = []
  const fold = createIdleDeltaFold({ clock, delayMs: 1_000, againMs: 50, typing: () => keys, watch: () => { labels.push("begin"); return () => labels.push("end") }, busy: () => false, step: () => ({ complete: ++calls === 3 }), warn: () => {} })
  clock.advance(1_000)
  expect(calls).toBe(0)
  clock.advance(TYPING_RETRY_MS * 5)
  expect(calls).toBe(0)
  // The keys rest: the step runs within one retry, and the unfinished work continues `againMs` later, not after the long delay.
  keys = false
  clock.advance(TYPING_RETRY_MS)
  expect(calls).toBe(1)
  clock.advance(50)
  expect(calls).toBe(2)
  clock.advance(50)
  expect(calls).toBe(3)
  clock.advance(60_000)
  expect(calls).toBe(3)
  // Each step is named to the loop watch while it runs.
  expect(labels).toEqual(["begin", "end", "begin", "end", "begin", "end"])
  fold.dispose()
})

test("background work yields a turn of the event loop, and waits while the hosting terminal is typed in, at most a second", async () => {
  const saved = hosting.inputAt
  try {
    hosting.inputAt = undefined
    expect(typing()).toBe(false)
    // Nobody types: one turn of the loop, so an immediate queued before runs first.
    const order: string[] = []
    setImmediate(() => order.push("key"))
    await yieldToKeys()
    order.push("work")
    expect(order).toEqual(["key", "work"])
    // A key just now: the work waits for the keys to rest.
    hosting.inputAt = performance.now()
    expect(typing()).toBe(true)
    const begin = performance.now()
    await yieldToKeys()
    expect(performance.now() - begin).toBeGreaterThanOrEqual(TYPING_REST_MS - 20)
    // Keys that never stop slow the work down, never stop it.
    const stop = setInterval(() => { hosting.inputAt = performance.now() }, 10)
    const held = performance.now()
    await yieldToKeys()
    clearInterval(stop)
    expect(performance.now() - held).toBeLessThan(1_500)
  } finally { hosting.inputAt = saved }
})
