import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { realClock } from "@mendcode/kernel"
import { createIdFactory, type ItemId, type QueueId, type SessionEvent, type SessionId, type TurnId } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { createAgentCommands } from "../src/agent-commands"
import { fitAnswer, peerMessage, peerReply } from "../src/peers"
import { asks, leavesOpen, UNFINISHED } from "@mendcode/protocol/unfinished"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

const ids = createIdFactory()
function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendd-replies-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore({ dir })
  cleanups.push(() => store.close())
  const [asker, worker] = [ids("session"), ids("session")] as [SessionId, SessionId]
  for (const [sessionId, title] of [[asker, "asker"], [worker, "worker"]] as const) store.createSession({ id: sessionId, directory: "/work/app", title })
  const sent: Array<{ to: SessionId; text: string; queueId: QueueId }> = []
  const open = () => createAgentCommands({
    store, clock: realClock, id: () => ids("command"), changed: () => {}, mask: (_id, text) => text,
    control: async () => ({ paused: false, cancelledTurn: false, cancelledChildren: 0 }),
    submit: async () => undefined,
    notify: async (to, text) => { const queueId = ids("queue"); store.sessionSink.append({ type: "queue.added", sessionId: to, queueId, text, attachments: [], notice: true }); sent.push({ to, text, queueId }); return queueId },
  })
  let commands = open()
  const emit = (event: Record<string, unknown>) => commands.observe({ sessionId: worker, ...event } as unknown as SessionEvent)
  const say = (turnId: TurnId, text: string) => { const itemId = ids("item"); emit({ type: "item.started", turnId, itemId, kind: "agent_message" }); emit({ type: "item.completed", itemId, status: "ok", text }) }
  const reads = (turnId: TurnId, text: string, notice: boolean, /** What still waits once it was read inside a running turn. */ queue?: QueueId[]) => { const itemId = ids("item") as ItemId; emit({ type: "item.started", turnId, itemId, kind: "user_message", ...(notice ? { meta: { notice: true } } : {}) }); emit({ type: "item.completed", itemId, status: "ok", text }); if (queue) emit({ type: "queue.changed", queue: queue.map((queueId) => ({ queueId })) }) }
  const start = (queueId: QueueId = ids("queue"), extra: Record<string, unknown> = {}) => { const turnId = ids("turn"); emit({ type: "turn.started", turnId, queueId, ...extra }); return turnId }
  const end = (turnId: TurnId, type = "turn.completed") => emit({ type, turnId })
  /** A whole turn the user starts in the worker's chat. */
  const userTurn = (answer: string, said = "and what about the other thing?") => { const turnId = start(); reads(turnId, said, false); say(turnId, answer); end(turnId) }
  const ask = async (text: string, from = asker) => { const record = await commands.create(from, worker, { kind: "peer_message", text }); return { record, notice: sent.at(-1)! } }
  const answers = () => sent.filter((each) => each.to === asker).map((each) => each.text)
  return { store, sent, commands: () => commands, restart: () => { commands = open(); commands.recover() }, emit, say, reads, start, end, userTurn, ask, answers, worker, asker }
}

describe("every message between chats gets its answer", () => {
  test("one that a busy chat reads inside the turn it is running is answered by that turn, not lost", async () => {
    const h = boot()
    const turnId = h.start()
    h.say(turnId, "still on the first thing")
    const { record, notice } = await h.ask("Local server:\nwhich port?")
    h.reads(turnId, notice.text, true)
    h.emit({ type: "queue.changed", queue: [] })
    await Bun.sleep(1)
    expect(h.commands().waiting(h.asker)).toBe(1)
    h.say(turnId, "port 4100")
    h.end(turnId)
    expect(h.store.agentCommands.get(record.commandId)).toMatchObject({ state: "completed", result: "port 4100" })
    expect(h.answers()).toHaveLength(1)
    expect(h.answers()[0]).toEndWith("port 4100")
  })

  test("two read in the same turn both get their answer", async () => {
    const h = boot()
    const turnId = h.start()
    for (const text of ["first thing", "second thing"]) h.reads(turnId, (await h.ask(text)).notice.text, true, [])
    h.say(turnId, "both done")
    h.end(turnId)
    expect(h.answers()).toHaveLength(2)
  })

  test("one taken out of the queue tells the sender, who would wait for ever", async () => {
    const h = boot()
    await h.ask("which port?")
    h.emit({ type: "queue.changed", queue: [] })
    await Bun.sleep(1)
    expect(h.answers()).toHaveLength(1)
    expect(h.answers()[0]).toContain("not delivered")
  })

  test("when the other chat must ask its user first, the result after that answer comes back too, even after a restart", async () => {
    const h = boot()
    h.store.meta.set(`session.started-by:${h.worker}`, h.asker)
    const { notice } = await h.ask("fix the guard")
    const turnId = h.start(notice.queueId)
    h.say(turnId, "Do you allow me to fix it?\n\nI will not publish anything.")
    h.end(turnId)
    expect(h.answers()[0]).toContain("Not finished")
    expect(h.answers()[0]).toContain("Tell the user what is pending")
    h.restart()
    // A notice in between is not the user's answer.
    const other = h.start()
    h.reads(other, "[a background task ended]", true)
    h.say(other, "noted")
    h.end(other)
    expect(h.answers()).toHaveLength(1)
    h.userTurn("Fixed: 79 tests pass.")
    expect(h.answers()).toHaveLength(2)
    expect(h.answers()[1]).toContain('more on your message "fix the guard"')
    expect(h.answers()[1]).toEndWith("Fixed: 79 tests pass.")
    // It ended there: what the user talks about later stays in that chat.
    h.userTurn("Something private")
    expect(h.answers()).toHaveLength(2)
  })

  test("work left running continues with whatever turn ends it, a cancelled turn closes nothing, and it never goes on for ever", async () => {
    const h = boot()
    const { notice } = await h.ask("run the suite")
    const turnId = h.start(notice.queueId)
    h.say(turnId, `It is running.\n\n${UNFINISHED}`)
    h.end(turnId)
    h.end(h.start(), "turn.cancelled")
    expect(h.answers()).toHaveLength(1)
    for (let i = 0; i < 8; i++) { const next = h.start(); h.reads(next, "[task output]", true); h.say(next, `step ${i}\n${UNFINISHED}`); h.end(next) }
    expect(h.answers()).toHaveLength(6)
    expect(h.answers().at(-1)).not.toContain("Not finished:")
  })

  test("what the user talks about besides an open question is not sent; the answer about it is", async () => {
    const h = boot()
    const asked = h.start((await h.ask("fix the login guard")).notice.queueId)
    h.say(asked, "Do you allow me to change the login guard?")
    h.end(asked)
    h.userTurn("Your salary spreadsheet is ready.")
    expect(h.answers()).toHaveLength(1)
    h.userTurn("The login guard is fixed.")
    expect(h.answers()).toHaveLength(2)
    expect(h.answers()[1]).toEndWith("The login guard is fixed.")
  })

  test("a bare yes to the question brings its short result back; after another matter, a yes is about that one", async () => {
    const h = boot()
    const first = h.start((await h.ask("fix the guard")).notice.queueId)
    h.say(first, "Do you allow me to fix it?")
    h.end(first)
    h.userTurn("Fixed: 79 tests pass.", "Sí, dale")
    expect(h.answers()).toHaveLength(2)
    expect(h.answers()[1]).toEndWith("Fixed: 79 tests pass.")
    const second = h.start((await h.ask("fix the guard")).notice.queueId)
    h.say(second, "Do you allow me to fix it?")
    h.end(second)
    h.userTurn("Your salary spreadsheet is ready. Shall I mail it?", "make my salary spreadsheet")
    h.userTurn("Mailed.", "yes")
    expect(h.answers()).toHaveLength(3)
    h.userTurn("Done: 79 pass.", "you can fix that guard now")
    expect(h.answers()).toHaveLength(4)
  })

  test("two words about something else are no reply, and a yes with two chats waiting for one goes to neither", async () => {
    const h = boot()
    const wait = async (text: string, from?: SessionId) => { const turnId = h.start((await h.ask(text, from)).notice.queueId); h.say(turnId, "Do you allow me to fix it?"); h.end(turnId) }
    await wait("fix the guard")
    h.userTurn("Payroll: 1200, 3400.", "show payroll")
    expect(h.answers()).toHaveLength(1)
    const other = ids("session")
    h.store.createSession({ id: other, directory: "/work/app", title: "other" })
    await wait("fix the guard")
    await wait("move the button", other)
    const before = h.sent.length
    h.userTurn("Fixed: 79 tests pass.", "yes")
    expect(h.sent).toHaveLength(before)
    h.userTurn("I will move the button.", "the button, move it")
    expect(h.sent.slice(before).map((each) => each.to)).toEqual([other])
  })

  test("a message still in the queue is not taken as read because one that holds its words was", async () => {
    const h = boot()
    const turnId = h.start()
    const short = (await h.ask("run tests")).notice
    const long = (await h.ask("run tests and lint")).notice
    h.reads(turnId, long.text, true, [short.queueId])
    h.say(turnId, "tests and lint pass")
    h.end(turnId)
    expect(h.answers()).toHaveLength(1)
    const next = h.start(short.queueId)
    h.say(next, "tests pass")
    h.end(next)
    expect(h.answers()).toHaveLength(2)
  })

  test("a finished answer is the end, and a new message to the same chat replaces what was open", async () => {
    const h = boot()
    const done = h.start((await h.ask("status")).notice.queueId)
    h.say(done, "All done.")
    h.end(done)
    h.userTurn("Something private")
    expect(h.answers()).toHaveLength(1)
    const asks = h.start((await h.ask("which branch?")).notice.queueId)
    h.say(asks, "Do you mean main?")
    h.end(asks)
    const told = h.start((await h.ask("yes, main")).notice.queueId)
    h.say(told, "Then it is ready.")
    h.end(told)
    h.userTurn("Something private")
    expect(h.answers()).toHaveLength(3)
  })
})

describe("long messages and answers between chats", () => {
  test("a message longer than its record travels whole, and one that starts the same is another message", async () => {
    const h = boot()
    const start = "word ".repeat(1_200)
    const first = await h.ask(`${start}END-ONE`)
    expect(first.notice.text).toContain("END-ONE")
    const kept = (first.record.request as { text: string }).text
    expect(kept).toContain("more characters")
    expect(kept.length).toBeLessThanOrEqual(4_000)
    const second = await h.ask(`${start}END-TWO`)
    expect(second.record.commandId).not.toBe(first.record.commandId)
    expect(second.notice.text).toContain("END-TWO")
    expect((await h.ask(`${start}END-TWO`)).record.commandId).toBe(second.record.commandId)
    expect(h.store.agentCommands.get(first.record.commandId)).toBeDefined()
    // What the record keeps, sent as a message of its own.
    const literal = await h.ask(kept)
    expect(literal.record.commandId).not.toBe(first.record.commandId)
    expect((await h.ask(kept)).record.commandId).toBe(literal.record.commandId)
  })

  test("the words a long message's record adds are no topic: the user's talk about more characters stays in their chat", async () => {
    const h = boot()
    const turnId = h.start((await h.ask("login guard ".repeat(600))).notice.queueId)
    h.say(turnId, "Which branch?")
    h.end(turnId)
    h.userTurn("The story has them now.", "add more characters to the story")
    expect(h.answers()).toHaveLength(1)
  })

  test("what a long message asks at its end is its topic too, also after a restart", async () => {
    const h = boot()
    const turnId = h.start((await h.ask(`${"log line ".repeat(600)}\nRun the invoices migration`)).notice.queueId)
    h.say(turnId, "Which branch?")
    h.end(turnId)
    h.restart()
    h.userTurn("Your lunch is booked.", "book a table for lunch")
    expect(h.answers()).toHaveLength(1)
    h.userTurn("Done on the release branch.", "the invoices migration goes on the release branch")
    expect(h.answers()).toHaveLength(2)
  })

  test("an answer up to the limit comes back whole; a longer one says how much of its start is missing", async () => {
    const h = boot()
    for (const [size, whole] of [[7_000, true], [20_000, false]] as const) {
      const turnId = h.start((await h.ask(`report ${size}`)).notice.queueId)
      h.say(turnId, `START ${"x".repeat(size)} END`)
      h.end(turnId)
      const answer = h.answers().at(-1)!
      expect(answer).toEndWith(" END")
      expect(answer.includes("START")).toBe(whole)
      expect(answer.includes("characters of this answer are left out")).toBe(!whole)
    }
  })
})

test("a cut answer never starts in the middle of an emoji, and counts what it leaves out", () => {
  const answer = `${"a".repeat(200)}😀${"b".repeat(7_839)}`
  expect(fitAnswer(answer)).toBe(`[The first 202 characters of this answer are left out; the whole answer is in that session.]\n\n${"b".repeat(7_839)}`)
  expect(fitAnswer(`${"a".repeat(200)}😀${"b".repeat(7_838)}`)).toEndWith(`\n\n😀${"b".repeat(7_838)}`)
})

test("an answer is open when it says so or opens or closes with a question, not for a question inside it or in a link", () => {
  expect(leavesOpen(`Waiting for the build.\n**${UNFINISHED}**`)).toBe("said")
  expect(leavesOpen("Obed, ¿autorizas el cambio?\n\nNo publicaré nada.")).toBe("asked")
  expect(leavesOpen("It is ready.\n\nShall I install it?")).toBe("asked")
  expect(leavesOpen("Fixed.\n\nWhy did it fail? The path was wrong.\n\nAll tests pass.")).toBeUndefined()
  expect(leavesOpen("See https://example.com/a?b=1 for the log.")).toBeUndefined()
  // Needs you is only for a question: work still running needs nobody.
  expect(asks(`Waiting for the build.\n**${UNFINISHED}**`)).toBe(false)
  expect(asks(`Which file?\n${UNFINISHED}`)).toBe(true)
  expect(asks(UNFINISHED)).toBe(false)
  const reply = peerReply({ to: "ses_a" as SessionId, title: "a", answer: `Waiting for the build.\n\n${UNFINISHED}`, ended: "completed", open: true })
  expect(reply).not.toContain(UNFINISHED)
  expect(reply).toContain("(Not finished:")
  // Another machine's reply travels once, so its message does not promise more.
  expect(peerMessage({ from: "ses_a" as SessionId, title: "a", text: "x" })).toContain(UNFINISHED)
  expect(peerMessage({ from: "ses_a" as SessionId, title: "a", text: "x", machine: "mac" })).not.toContain(UNFINISHED)
})
