import { expect, test } from "bun:test"
import { personAnswers } from "../src/agent-origin"

const screen = (over: object = {}, ...open: string[]) => ({ dialogs: true, subscriptions: new Set(open) as never, ...over })
const ask = (connections: ReturnType<typeof screen>[], over: { typed?: boolean; human?: boolean } = {}) => personAnswers({ sessionId: "a", connections, typed: false, human: false, ...over })

test("a chat the person typed in waits for them, whatever they have open", () => {
  expect(ask([], { typed: true })).toBe(true)
  expect(ask([screen({}, "b")], { typed: true })).toBe(true)
})

test("a chat of a person's waits while a screen of theirs is open on another chat", () => {
  expect(ask([screen({}, "b")], { human: true })).toBe(true)
  expect(ask([screen({ dialogs: false, remoteAddress: "10.0.0.2", peer: {} }, "b")], { human: true })).toBe(true)
  expect(ask([], { human: true })).toBe(false)
})

test("a bot's or a program's session waits only where a person has it open", () => {
  expect(ask([screen({}, "b")])).toBe(false)
  expect(ask([screen({}, "a")])).toBe(true)
  // A script, an HTTP client, a read-only device and a session's own shell are nobody who answers.
  expect(ask([screen({ dialogs: false }, "a"), screen({ dialogs: false, remoteAddress: "http", peer: {} }, "a"), screen({ dialogs: false, remoteAddress: "10.0.0.3", peer: { scope: "bot" } }, "a"), screen({ dialogs: false, remoteAddress: "10.0.0.2", peer: { readOnly: true } }, "a"), screen({ agent: {} }, "a")], { human: true })).toBe(false)
})
