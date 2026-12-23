import { expect, test } from "bun:test"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { createThreads } from "../src/threads"

const from = "session_from" as SessionId
const other = "session_other" as SessionId

function world() {
  const sessions: Record<string, { directory: string; title: string; updatedAt: number }> = { [from]: { directory: "/work/app", title: "here", updatedAt: 0 }, [other]: { directory: "/work/site", title: "there", updatedAt: 0 } }
  const seen: string[] = []
  const threads = createThreads({ clock: { now: () => 0 } as never, store: { sessionInfo: (id: string) => sessions[id], listSessions: () => [] } as never, peers: () => ({ list: () => [], tell: async () => ({ ok: true, message: "sent" }), answerRead: (target: string, answer: string) => void seen.push(`${target}: ${answer}`) }) as never, busy: () => false, state: () => "idle", interrupt: async () => false, merge: () => ({ ok: false, message: "n/a" }) })
  let item = 0
  const emit = (event: Record<string, unknown>) => threads.observe({ sessionId: other, ...event } as unknown as SessionEvent)
  const turn = () => emit({ type: "turn.started" })
  const answer = (text: string) => { const itemId = `item_${item++}`; emit({ type: "item.started", itemId, kind: "agent_message" }); emit({ type: "item.completed", itemId, status: "ok", text }) }
  const read = async () => { const result = await threads.port(from).read({ sessionId: other }); return (result.ok ? result.output : result.message) ?? "" }
  return { port: threads.port(from), turn, answer, read, seen }
}

test("the reply read back from a session of another project is the last answer of the turn the message started, never one of a later turn", async () => {
  const w = world()
  w.turn()
  w.answer("before the message")
  expect(await w.port.message({ sessionId: other, text: "a question", elsewhere: true } as never)).toMatchObject({ ok: true })
  expect(await w.read()).toContain("no answer to your message yet")
  expect(w.seen).toEqual([])
  w.turn()
  w.answer("looking into it")
  w.answer("the real answer")
  expect(await w.read()).toContain("the real answer")
  // Read here, its notice no longer holds back the next message.
  expect(w.seen).toEqual([`${other}: the real answer`])
  expect(await w.read()).not.toContain("looking into it")
  w.turn()
  w.answer("something private said later")
  expect(await w.read()).toContain("the real answer")
  expect(await w.read()).not.toContain("private")
})

test("an answer is read back as its notice brings it: whole up to the limit, else its end with what is missing", async () => {
  for (const text of [`${"x".repeat(6_900)} the conclusion`, `${"x".repeat(20_000)} the conclusion`]) {
    const w = world()
    await w.port.message({ sessionId: other, text: "a question", elsewhere: true } as never)
    w.turn()
    w.answer(text)
    expect(await w.read()).toEndWith("the conclusion")
    expect((await w.read()).includes("characters of this answer are left out")).toBe(text.length > 8_000)
    expect(w.seen[0]!.length).toBeLessThan(8_100)
  }
})
