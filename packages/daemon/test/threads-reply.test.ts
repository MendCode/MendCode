import { expect, test } from "bun:test"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { carriesAnswer, fitAnswer, peerReply, withoutMarkers } from "../src/peers"
import { createThreads, KEPT_REPLIES } from "../src/threads"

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

test("an answer read from history is the one its notice brings, also after a restart", async () => {
  const text = `${"x".repeat(200_000)} the conclusion`
  const seen: string[] = []
  const threads = createThreads({ clock: { now: () => 0 } as never, busy: () => false, state: () => "idle", store: { sessionInfo: (id: string) => ({ directory: "/work/app", title: id, updatedAt: 0 }), listSessions: () => [], sessionTree: { forkOf: () => undefined }, recall: { page: () => [{ kind: "agent_message", itemId: "i" }], chunks: () => ["\n", ...text.match(/[^]{1,9000}/g)!] } } as never,
    peers: () => ({ list: () => [], resolve: (ref: string) => ref, answerRead: (_: string, answer: string) => void seen.push(answer) }) as never } as never)
  const result = await threads.port(from).wait({ sessionId: other })
  expect(result.ok && result.output).toEndWith("the conclusion")
  expect(carriesAnswer(peerReply({ to: other, title: "there", answer: fitAnswer(text), ended: "completed" }), seen[0]!)).toBe(true)
})

test("the answers of many projects are kept up to one limit; an older one says it came as a notice", async () => {
  const id = (n: number) => `session_${n}` as SessionId
  const threads = createThreads({ clock: { now: () => 0 } as never, state: () => "idle", store: { sessionInfo: (ref: string) => ({ directory: `/work/${ref}`, title: ref, updatedAt: 0 }), listSessions: () => [] } as never, peers: () => ({ list: () => [], tell: async () => ({ ok: true, message: "" }), answerRead: () => undefined }) as never } as never)
  const read = async (n: number) => { const result = await threads.port(from).read({ sessionId: id(n) }); return result.ok ? result.output : result.message }
  const ask = async (n: number) => {
    await threads.port(from).message({ sessionId: id(n), text: "a question", elsewhere: true } as never)
    for (const event of [{ type: "turn.started" }, { type: "item.started", itemId: `i${n}`, kind: "agent_message" }, { type: "item.completed", itemId: `i${n}`, status: "ok", text: `answer ${n}.` }]) threads.observe({ sessionId: id(n), ...event } as unknown as SessionEvent)
  }
  for (let n = 0; n <= KEPT_REPLIES; n++) await ask(n)
  expect(await read(0)).toContain("no longer kept here")
  // Asking one project again and again takes one place, not one per answer.
  for (let n = 0; n < KEPT_REPLIES; n++) await ask(KEPT_REPLIES)
  expect(await read(1)).toContain("answer 1.")
  expect(await read(KEPT_REPLIES)).toContain(`answer ${KEPT_REPLIES}.`)
})

test("blank space inside an answer that comes in pieces counts as part of it", async () => {
  const pieces = ["A", " ".repeat(65_000), "B"]
  const seen: string[] = []
  const threads = createThreads({ clock: { now: () => 0 } as never, busy: () => false, state: () => "idle", store: { sessionInfo: (id: string) => ({ directory: "/work/app", title: id, updatedAt: 0 }), listSessions: () => [], sessionTree: { forkOf: () => undefined }, recall: { page: () => [{ kind: "agent_message", itemId: "i" }], chunks: () => pieces } } as never,
    peers: () => ({ list: () => [], resolve: (ref: string) => ref, answerRead: (_: string, answer: string) => void seen.push(answer) }) as never } as never)
  await threads.port(from).wait({ sessionId: other })
  expect(seen).toEqual([fitAnswer(pieces.join(""))])
})

test("blank space after an answer hides none of it, and a secret marker far before its end does not make it another answer", async () => {
  const ask = async (text: string) => { const w = world(); await w.port.message({ sessionId: other, text: "a question", elsewhere: true } as never); w.turn(); w.answer(text); return { out: await w.read(), seen: w.seen } }
  expect((await ask(`Done${" ".repeat(65_000)}`)).out).toEndWith("Done")
  const text = `The key is ‹secret:1›. ${"x".repeat(90_000)} the conclusion`
  const { seen } = await ask(text)
  expect(carriesAnswer(peerReply({ to: other, title: "there", answer: fitAnswer(withoutMarkers(text)), ended: "completed" }), seen[0]!.slice(`${other}: `.length))).toBe(true)
})
