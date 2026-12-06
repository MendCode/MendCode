import { expect, test } from "bun:test"
import { withHubChat } from "../src/view/hub-reads"

const chat = { sessionId: "ses_01M8C6XPXJAV89A3", directory: "/Users/me/app/" }

test("a read of the open hub chat's folder carries the chat", () => {
  expect(withHubChat({ type: "changes.query", directory: "/Users/me/app" } as never, chat)).toMatchObject({ sessionId: chat.sessionId })
  expect(withHubChat({ type: "file.view", directory: "/Users/me/app", path: "a.ts" } as never, chat)).toMatchObject({ sessionId: chat.sessionId })
  expect(withHubChat({ type: "background.list" } as never, chat)).toMatchObject({ sessionId: chat.sessionId })
})

test("anything else is sent as it was: no hub chat, another folder, another command, a chat already named", () => {
  const read = { type: "git.status", directory: "/Users/me/app" } as never
  expect(withHubChat(read, undefined)).toBe(read)
  const other = { type: "git.status", directory: "/Users/me/other" } as never
  expect(withHubChat(other, chat)).toBe(other)
  const list = { type: "models.list" } as never
  expect(withHubChat(list, chat)).toBe(list)
  const named = { type: "background.list", sessionId: "ses_01M8C6XPXJAV89A4" } as never
  expect(withHubChat(named, chat)).toBe(named)
})
