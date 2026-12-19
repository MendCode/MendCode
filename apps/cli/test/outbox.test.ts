import { describe, expect, test } from "bun:test"
import { createOutbox, linkDown, OUTBOX_HUB_RETRY_MS, OUTBOX_RETRY_MS, type OutboxEntry } from "../src/ui/app/outbox"

const entry = (text: string): OutboxEntry => ({ sessionId: "ses_1", text, command: { type: "user.submit", sessionId: "ses_1" as never, text, attachments: [], clientRequestId: `req-${text}` } })
const down = { ok: false as const, error: { message: "[CLIENT]: no reply to user.submit within 15000 ms" } }

function harness(replies: Array<unknown>, up = true) {
  const sentIds: string[] = []
  const done: string[] = []
  const refused: string[] = []
  const timers: Array<{ run: () => void; ms: number; live: boolean }> = []
  const state = { up }
  const outbox = createOutbox({
    send: async (command) => { sentIds.push((command as { clientRequestId: string }).clientRequestId); return (replies.shift() ?? { ok: true }) as never },
    connected: () => state.up,
    changed: () => {},
    sent: (item) => void done.push(item.text),
    refused: (item, message) => void refused.push(`${item.text}: ${message}`),
    setTimer: (run, ms) => { const t = { run, ms, live: true }; timers.push(t); return t },
    clearTimer: (t) => { (t as { live: boolean }).live = false },
  })
  return { outbox, sentIds, done, refused, timers, state }
}

describe("messages the link could not carry", () => {
  test("the raw timeout text counts as a link failure, a refusal does not", () => {
    expect(linkDown("[CLIENT]: no reply to user.submit within 15000 ms")).toBe(true)
    expect(linkDown("[CLIENT]: connection closed")).toBe(true)
    expect(linkDown("daemon rejected user.submit · invalid text")).toBe(false)
  })

  test("a held message is kept once and sent with its first request id when the connection returns", async () => {
    const h = harness([], false)
    h.outbox.hold(entry("hello"))
    expect(h.outbox.count()).toBe(1)
    await h.outbox.reconnected()
    expect(h.sentIds).toEqual([])
    h.state.up = true
    await h.outbox.reconnected()
    expect(h.sentIds).toEqual(["req-hello"])
    expect(h.done).toEqual(["hello"])
    expect(h.outbox.count()).toBe(0)
    expect(h.timers.every((t) => !t.live)).toBe(true)
  })

  test("while the daemon still does not answer it retries with growing pauses and never duplicates the entry", async () => {
    const h = harness([down, down, down, down, down])
    h.outbox.hold(entry("a"))
    const waits: number[] = []
    for (let i = 0; i < 5; i++) {
      const next = h.timers.filter((t) => t.live).at(-1)!
      waits.push(next.ms)
      next.live = false
      next.run()
      await Bun.sleep(0)
    }
    expect(waits).toEqual([OUTBOX_RETRY_MS[0], OUTBOX_RETRY_MS[1], OUTBOX_RETRY_MS[2], OUTBOX_RETRY_MS[3], OUTBOX_RETRY_MS[3]])
    expect(h.outbox.count()).toBe(1)
    expect(new Set(h.sentIds)).toEqual(new Set(["req-a"]))
  })

  test("messages go out in order, and a refusal drops only that one", async () => {
    const h = harness([{ ok: true }, { ok: false, error: { message: "daemon rejected user.submit · invalid text" } }, { ok: true }])
    h.outbox.hold(entry("one"))
    h.outbox.hold(entry("two"))
    h.outbox.hold(entry("three"))
    await h.outbox.reconnected()
    expect(h.sentIds).toEqual(["req-one", "req-two", "req-three"])
    expect(h.done).toEqual(["one", "three"])
    expect(h.refused).toEqual(["two: daemon rejected user.submit · invalid text"])
    expect(h.outbox.count()).toBe(0)
  })

  test("a message the daemon holds for the hub stays until an answer says it went, asked about at the hub pace with its first request id", async () => {
    const held = { ok: true, result: { held: true } }
    const h = harness([held, held, { ok: true, result: { queueId: "q1" } }])
    h.outbox.hold(entry("far"), true)
    expect(h.timers.at(-1)!.ms).toBe(OUTBOX_HUB_RETRY_MS)
    await h.outbox.reconnected()
    expect(h.outbox.count()).toBe(1)
    expect(h.done).toEqual([])
    const next = h.timers.filter((t) => t.live).at(-1)!
    expect(next.ms).toBe(OUTBOX_HUB_RETRY_MS)
    next.live = false
    next.run()
    await Bun.sleep(0)
    expect(h.outbox.count()).toBe(1)
    await h.outbox.reconnected()
    expect(h.done).toEqual(["far"])
    expect(h.outbox.count()).toBe(0)
    expect(new Set(h.sentIds)).toEqual(new Set(["req-far"]))
  })

  test("a message held for an unreachable hub keeps its chat's order and holds back no other chat", async () => {
    const held = { ok: true, result: { held: true } }
    const h = harness([held, { ok: true }, held, { ok: true }, { ok: true }], false)
    h.outbox.hold(entry("far one"), true)
    h.outbox.hold(entry("far two"))
    h.outbox.hold({ ...entry("near"), sessionId: "ses_2" })
    h.state.up = true
    await h.outbox.reconnected()
    expect(h.done).toEqual(["near"])
    expect(h.sentIds).toEqual(["req-far one", "req-near"])
    expect(h.timers.at(-1)!.ms).toBe(OUTBOX_HUB_RETRY_MS)
    await h.outbox.reconnected()
    expect(h.done).toEqual(["near"])
    await h.outbox.reconnected()
    expect(h.done).toEqual(["near", "far one", "far two"])
  })

  test("a held message the daemon gave up on is refused with the daemon's reason", async () => {
    const h = harness([{ ok: false, error: { message: "[SYNC]: vps could not be reached for 10 minutes, so this message was not sent" } }])
    h.outbox.hold(entry("late"), true)
    await h.outbox.reconnected()
    expect(h.refused).toEqual(["late: [SYNC]: vps could not be reached for 10 minutes, so this message was not sent"])
    expect(h.outbox.count()).toBe(0)
  })

  test("a failed reconnect send keeps the message for the next try", async () => {
    const h = harness([down, { ok: true }])
    h.outbox.hold(entry("x"))
    await h.outbox.reconnected()
    expect(h.outbox.count()).toBe(1)
    await h.outbox.reconnected()
    expect(h.done).toEqual(["x"])
  })
})
