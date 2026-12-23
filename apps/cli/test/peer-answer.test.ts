import { describe, expect, test } from "bun:test"
import { createIdFactory, type ItemId, type SessionEvent } from "@mendcode/protocol"
import { peerMessage } from "../../../packages/daemon/src/peers"
import type { Glyphs } from "../src/ui/theme"
import { answeredChat, peerAnswerRow } from "../src/view/peer-answer"
import { FOLD_ANSWER } from "../src/view/tool-frame"
import { createTranscript } from "../src/view/transcript"

const ids = createIdFactory()
const sessionId = ids("session")
const finance = ids("session")
const notice = (title = "Finance", from = finance) => peerMessage({ from, title, text: "What is missing?" })
const ANSWER = "The report is ready.\n\nSecond paragraph with the details."

/** One finished turn: who wrote in it, and what the agent said, in order. */
function chat(parts: Array<{ user?: string; notice?: string; say?: string }>, end = "turn.completed") {
  const turnId = ids("turn")
  let seq = 0
  const events: SessionEvent[] = []
  const push = (event: Record<string, unknown>) => events.push({ sessionId, seq: ++seq, at: 0, ...event } as SessionEvent)
  const said: ItemId[] = []
  push({ type: "turn.started", turnId, queueId: ids("queue") })
  for (const part of parts) {
    const itemId = ids("item")
    if (part.say !== undefined) said.push(itemId)
    push({ type: "item.started", turnId, itemId, kind: part.say !== undefined ? "agent_message" : "user_message", ...(part.notice !== undefined ? { meta: { notice: true } } : {}) })
    push({ type: "item.completed", itemId, status: "ok", text: part.say ?? part.notice ?? part.user })
  }
  push({ type: end, turnId, ...(end === "turn.failed" ? { error: { code: "engine", message: "boom", retryable: false } } : {}) })
  const t = createTranscript()
  for (const event of events) t.apply(event)
  const text = () => t.viewport(80, 200, 0).map((line) => line.text).join("\n")
  return { t, said, text, events }
}

describe("an answer that went to another chat", () => {
  test("is one row naming the chat, and a click opens and closes it", () => {
    const { t, said, text } = chat([{ notice: notice() }, { say: ANSWER }])
    expect(text()).toContain("Replied to Finance · The report is ready.")
    expect(t.blockLines(said[0]!, 80).filter((line) => line.text.trim())).toHaveLength(1)
    t.toggleDetails(said[0]!, FOLD_ANSWER)
    expect(text()).toContain("Second paragraph with the details.")
    t.toggleDetails(said[0]!, FOLD_ANSWER)
    expect(t.blockLines(said[0]!, 80).filter((line) => line.text.trim())).toHaveLength(1)
  })

  test("ctrl+o opens it like the rest", () => {
    const { t, said } = chat([{ notice: notice() }, { say: ANSWER }])
    t.blockLines(said[0]!, 80)
    t.toggleTools()
    expect(t.blockLines(said[0]!, 80).map((line) => line.text).join("\n")).toContain("Second paragraph")
  })

  test("ctrl+o opens and closes it in the full view too", () => {
    const { t, said } = chat([{ notice: notice() }, { say: ANSWER }])
    t.setMode("full")
    const rows = () => t.blockLines(said[0]!, 80).filter((line) => line.text.trim()).length
    expect(rows()).toBe(1)
    t.toggleTools()
    expect(rows()).toBeGreaterThan(1)
    t.toggleTools()
    expect(rows()).toBe(1)
  })

  test("a click closes one that ctrl+o opened, and ctrl+o takes the ones opened by hand with it", () => {
    for (const mode of ["balanced", "full"] as const) {
      const { t, said } = chat([{ notice: notice() }, { say: ANSWER }])
      t.setMode(mode)
      const rows = () => t.blockLines(said[0]!, 80).filter((line) => line.text.trim()).length
      t.toggleTools()
      expect(rows()).toBeGreaterThan(1)
      t.toggleDetails(said[0]!, FOLD_ANSWER)
      expect(rows()).toBe(1)
      t.toggleDetails(said[0]!, FOLD_ANSWER)
      expect(rows()).toBeGreaterThan(1)
      t.toggleTools()
      expect(rows()).toBe(1)
    }
  })

  test("the chat is named as it is called, with its signs", () => {
    for (const title of ["C#", "Issue #123", "2 * 3 `ok`"]) expect(chat([{ notice: notice(title) }, { say: ANSWER }]).text()).toContain(`Replied to ${title} · The report`)
  })

  test("the first words keep the signs that are theirs and lose the marks of Markdown", () => {
    const start = (say: string) => chat([{ notice: notice() }, { say }]).text()
    expect(start("Use C# for issue #123; calculate 2 * 3 and 2**3**2.")).toContain("Replied to Finance · Use C# for issue #123; calculate 2 * 3 and 2**3**2.")
    expect(start("## Result\n\n**Done:** run `a * b` #1")).toContain("Replied to Finance · Result Done: run a * b #1")
  })

  test("is folded only once the start of its turn is loaded: the user may have written there", () => {
    for (const [parts, folds] of [[[{ user: "hi" }, { notice: notice() }, { say: ANSWER }], false], [[{ notice: notice() }, { say: "On it." }, { say: ANSWER }], true]] as const) {
      const { events, said } = chat([...parts])
      const start = events[0] as Extract<SessionEvent, { type: "turn.started" }>
      for (let cut = 1; cut < events.length; cut++) for (const seeded of [false, true]) {
        const paged = createTranscript()
        if (seeded) paged.seedTurnStart(start)
        for (const event of events.slice(cut)) paged.apply(event)
        const rows = () => paged.blockLines(said.at(-1)!, 80).map((line) => line.text).join("\n")
        expect(rows()).not.toContain("Replied to")
        paged.prepend(events.slice(0, cut))
        expect(rows().includes("Replied to Finance")).toBe(folds)
        const shown = paged.blockLines(said.at(-1)!, 80).filter((line) => line.text.trim()).length
        if (folds) expect(shown).toBe(1)
        else expect(shown).toBeGreaterThan(1)
      }
    }
  })

  test("what the agent said on the way stays in view; only what was sent is folded", () => {
    const { text } = chat([{ notice: notice() }, { say: "Checking the totals first." }, { say: ANSWER }])
    expect(text()).toContain("Checking the totals first.")
    expect(text().split("\n").filter((line) => line.includes("Replied to"))).toHaveLength(1)
  })

  test("what was said before the last message of the chat stays in view when nothing follows it: it was not sent", () => {
    const { text } = chat([{ notice: notice() }, { say: ANSWER }, { notice: notice() }])
    expect(text()).not.toContain("Replied to")
    expect(chat([{ notice: notice() }, { say: "On it." }, { notice: notice() }, { say: ANSWER }]).text()).toContain("Replied to Finance · The report")
  })

  test("a long run of blank lines does not slow the row down", () => {
    const started = performance.now()
    const row = peerAnswerRow({ title: "Finance", text: `Done.${"\n".repeat(100_000)}All paid.`, open: false, width: 80, glyphs: { tool: "*" } as Glyphs })
    expect(row.map((span) => span.text).join("")).toContain("Done. All paid.")
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  test("stays whole when the user wrote in that turn, when it still waits for something, or when the turn failed", () => {
    expect(chat([{ notice: notice() }, { user: "and tell me too" }, { say: ANSWER }]).text()).not.toContain("Replied to")
    expect(chat([{ user: "hi" }, { notice: notice() }, { say: ANSWER }]).text()).not.toContain("Replied to")
    expect(chat([{ notice: notice() }, { say: `${ANSWER}\n\n[not finished]` }]).text()).not.toContain("Replied to")
    expect(chat([{ notice: notice() }, { say: `${ANSWER}\n\nShall I install it?` }]).text()).toContain("Shall I install it?")
    expect(chat([{ notice: notice() }, { say: ANSWER }], "turn.failed").text()).not.toContain("Replied to")
    expect(chat([{ notice: "[background task done] build" }, { say: ANSWER }]).text()).not.toContain("Replied to")
  })

  test("stays whole when two chats wrote in that turn, also with one title; two messages of one chat fold", () => {
    for (const other of ["Operations", "Finance"]) expect(chat([{ notice: notice() }, { notice: notice(other, ids("session")) }, { say: ANSWER }]).text()).not.toContain("Replied to")
    expect(chat([{ notice: notice() }, { notice: notice() }, { say: ANSWER }]).text()).toContain("Replied to Finance")
  })

  test("the row fits a narrow screen, and the title is read from the daemon's own notice", () => {
    const { t, said } = chat([{ notice: notice("A title that is much longer than a phone") }, { say: ANSWER }])
    expect(t.blockLines(said[0]!, 30).filter((line) => line.text.trim())).toHaveLength(1)
    expect(answeredChat(notice('Say "hi"'))?.title).toBe('Say "hi"')
    expect(answeredChat(peerMessage({ from: ids("session"), title: "Ops", text: "x", machine: "studio" }))?.title).toBe("Ops")
    expect(answeredChat(peerMessage({ from: ids("session"), title: "Ops", text: "x", project: "/work/other" }))?.title).toBe("Ops")
    expect(answeredChat("[reply from session ses_1 \"Ops\"]\nhello")).toBeUndefined()
  })
})
