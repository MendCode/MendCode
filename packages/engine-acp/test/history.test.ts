import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAcpHistory } from "../src/history"

const FAKE = join(import.meta.dir, "fake-agent.ts")
const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const historyOf = (env: Record<string, string>) => {
  const log = join(mkdtempSync(join(tmpdir(), "mendcode-acp-history-")), "log.jsonl")
  temps.push(join(log, ".."))
  return createAcpHistory({ agents: { get: () => ({ command: process.execPath, args: [FAKE], env: { FAKE_ACP_LOG: log, ...env } }) }, timeoutMs: 5_000 })
}

test("an agent that lists its chats gives them with title, folder and time, one page at a time", async () => {
  const history = historyOf({ FAKE_ACP_LIST: "1" })
  const first = await history.list({ agent: "fake" })
  expect(first).toEqual({ supported: true, chats: [{ id: "old-1", title: "First chat", cwd: "/home", updatedAt: Date.parse("2026-11-01T10:00:00Z") }, { id: "old-2", cwd: "/work" }], next: "page-2" })
  expect((await history.list({ agent: "fake", cursor: "page-2" })).next).toBeUndefined()
})

test("an agent without session/list is reported as not supported, not as a failure", async () => {
  expect(await historyOf({}).list({ agent: "fake" })).toEqual({ supported: false, chats: [] })
})

test("a chat is read by loading it: its replayed messages come back and the agent keeps running nothing", async () => {
  const read = await historyOf({ FAKE_ACP_LOAD: "1" }).read({ agent: "fake", chatId: "old-1" })
  expect(read).toEqual({ supported: true, truncated: false, messages: [{ role: "user", text: "old question" }, { role: "assistant", text: "old answer" }] })
  expect(await historyOf({}).read({ agent: "fake", chatId: "old-1" })).toEqual({ supported: false, messages: [], truncated: false })
})
