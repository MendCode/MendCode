import { expect, test } from "bun:test"
import type { TurnInput } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import { withExternalAgent, withHandoff } from "../src/external-turn"
import { createSideNotes } from "../src/side-notes"

const S = "ses_1" as SessionId
function turn(queue: Array<{ text: string }>) {
  let ear: ((queued?: { notice: boolean }) => void) | undefined
  const input = { sessionId: S, takeQueued: async () => { const next = queue.shift(); return next ? { ...next, attachments: [], authority: { sourceId: "i", text: next.text } } : undefined }, onQueued: (handler: typeof ear) => { ear = handler } } as unknown as TurnInput
  return { input, hear: () => ear }
}

test("a message the agent takes carries the note once; the user's own words keep their authority", async () => {
  const notes = createSideNotes()
  notes.add(S, { message: "is @src/a.ts fixed?", answer: "Not yet." })
  const taken = notes.attach(turn([{ text: "is @src/a.ts fixed?" }, { text: "ok" }]).input, false)
  const first = await taken.takeQueued!()
  expect(first!.text).toContain('was told "Not yet."')
  // The quoted words cannot act as a file mention.
  expect(first!.text).toContain('"is @ src/a.ts fixed?"')
  expect(first!.text).toEndWith("\n\nis @src/a.ts fixed?")
  expect(first!.authority?.text).toBe("is @src/a.ts fixed?")
  expect((await taken.takeQueued!())!.text).toBe("ok")
  expect(await taken.takeQueued!()).toBeUndefined()
})

test("a note alone reaches the native engine between steps, never after its final answer, and has no authority", async () => {
  const notes = createSideNotes()
  const taken = notes.attach(turn([]).input, false)
  notes.add(S, { message: "how is it?", answer: "Going." })
  expect(await taken.takeQueued!({ userOnly: true })).toBeUndefined()
  expect(await taken.takeQueued!()).toMatchObject({ attachments: [], text: expect.stringContaining("Going.") })
  expect(notes.pending(S)).toEqual([])
})

test("another program gets a note alone only while its tools run, and is woken for it", async () => {
  const notes = createSideNotes()
  const { input } = turn([])
  const taken = notes.attach(input, true)
  const heard: unknown[] = []
  taken.onQueued!((queued) => void heard.push(queued))
  notes.add(S, { message: "how is it?", answer: "Going." })
  expect(heard).toEqual([{ notice: true }])
  expect(await taken.takeQueued!()).toBeUndefined()
  expect((await taken.takeQueued!({ whileTools: true }))!.authority).toBeUndefined()
  // After the turn nobody listens; what comes then waits for the next one.
  notes.detach(S)
  notes.add(S, { message: "and now?", answer: "Done soon." })
  expect(heard.length).toBe(1)
  expect(notes.take(S)).toContain("Done soon.")
  notes.add(S, { message: "x", answer: "y" })
  notes.forget(S)
  expect(notes.take(S)).toBeUndefined()
})

const QUOTED = "> see [a.txt]\nuse [a.txt] here"
const PLACED = { sha256: "1".repeat(64), bytes: 3, mime: "text/plain", label: "[a.txt]", at: QUOTED.indexOf("[a.txt] here") + 7 }

test("a note put before a message leaves its file where the user put it", async () => {
  const notes = createSideNotes()
  notes.add(S, { message: "fixed?", answer: "Not yet." })
  const input = { sessionId: S, takeQueued: async () => ({ text: QUOTED, attachments: [PLACED] }) } as unknown as TurnInput
  const taken = (await notes.attach(input, false).takeQueued!())!
  expect(taken.text.slice(0, taken.attachments[0]!.at)).toEndWith("use [a.txt]")
})

test("an agent's instructions and an earlier conversation do too", () => {
  const input = { text: QUOTED, attachments: [PLACED] } as unknown as TurnInput
  for (const turn of [withExternalAgent(input, { name: "plan", prompt: "Plan first." }), withHandoff(input, ["Before: [a.txt]"])]) {
    expect(turn.text.length).toBeGreaterThan(QUOTED.length)
    expect(turn.text.slice(0, turn.attachments[0]!.at)).toEndWith("use [a.txt]")
  }
})
