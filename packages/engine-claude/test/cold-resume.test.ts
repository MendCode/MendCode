import { expect, test } from "bun:test"
import { createIdFactory } from "@mendcode/protocol"
import type { TurnInput } from "@mendcode/kernel"
import { createClaudeEngine } from "../src"

function fixture(beforeResume: (id: string) => Promise<void>, binding?: string, processArgs: string[] = []) {
  const ids = createIdFactory()
  const input: TurnInput = {
    sessionId: ids("session"), turnId: ids("turn"), text: "continue", attachments: [],
    signal: new AbortController().signal, newItemId: () => ids("item"), emit() {},
    ask: async () => ({ kind: "abandoned" }), permissionMode: () => "ask", setPermissionMode() {},
  }
  const starts: string[][] = []
  const engine = createClaudeEngine({
    cwdFor: () => "/work", modelFor: () => ({}), beforeResume, processArgs,
    bindings: { get: () => binding, set() {} },
    transportFactory({ args }) { starts.push([...args]); throw new Error("test transport stopped") },
  })
  return { engine, input, starts }
}

test("resume waits for the transcript before spawning, including a queued undo", async () => {
  const entered = Promise.withResolvers<string>()
  const restored = Promise.withResolvers<void>()
  const { engine, input, starts } = fixture(async (id) => { entered.resolve(id); await restored.promise }, "old")
  expect(await engine.rewind?.({ sessionId: input.sessionId, turnId: input.turnId })).toBe(true)
  const turn = engine.runTurn(input)
  expect(await entered.promise).toBe("old")
  expect(starts).toHaveLength(0)
  restored.resolve()
  await turn
  expect(starts).toHaveLength(1)
  expect(starts[0]).toContain("--resume=old")
  engine.stop()
})

test("a failed restore is neither a missing CLI nor a fresh chat, including compact", async () => {
  const { engine, input, starts } = fixture(async () => { throw new Error("ENOENT archive") }, "old")
  const failure = { status: "error", code: "claude_restore", message: expect.stringContaining("[COLD]: could not restore Claude session old") }
  expect(await engine.runTurn(input)).toMatchObject(failure)
  expect(await engine.compact?.(input)).toMatchObject(failure)
  expect(starts).toHaveLength(0)
  engine.stop()
})

test("fork restores the parent named by separate arguments; a new chat needs no restore", async () => {
  const ids: string[] = []
  const restore = async (id: string) => { ids.push(id) }
  const fork = fixture(restore, undefined, ["--resume", "parent", "--fork-session"])
  await fork.engine.runTurn(fork.input)
  fork.engine.stop()
  const fresh = fixture(restore)
  await fresh.engine.runTurn(fresh.input)
  fresh.engine.stop()
  expect(ids).toEqual(["parent"])
  expect(fresh.starts).toHaveLength(1)
})
