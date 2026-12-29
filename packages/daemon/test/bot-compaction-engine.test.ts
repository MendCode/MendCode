import { expect, test } from "bun:test"
import type { EnginePort, TurnInput } from "@mendcode/kernel"
import type { SessionId } from "@mendcode/protocol"
import { createEngineRouter } from "../src/engine-router"

test("automatic compaction follows the engine of the last turn, not the current session model", async () => {
  let defaultClaude = true
  let needed = true
  const calls: string[] = []
  const engine = (name: string): EnginePort => ({
    runTurn: async () => { calls.push(`${name}:turn`); return { status: "ok" } },
    needsCompaction: () => { calls.push(`${name}:needs`); return needed },
    compact: async () => { calls.push(`${name}:compact`); return { status: "ok" } },
    liveContext: async () => { calls.push(`${name}:context`); return undefined },
    contextReport: async () => { calls.push(`${name}:report`); return {} as never },
  })
  const router = createEngineRouter({ primary: engine("native"), claude: async () => engine("claude"), usesClaude: (_id, choice) => choice ? choice.model === "claude" : defaultClaude })
  const sessionId = "session" as SessionId
  const run = async (model: string) => router.runTurn({ sessionId, selection: { model: { model } } } as TurnInput)
  const pack = async (model?: string) => { expect(router.needsCompaction(sessionId)).toBe(true); await router.compact({ sessionId, ...(model ? { selection: { model: { model } } } : {}) } as Parameters<EnginePort["compact"]>[0]) }

  await run("native")
  await pack("claude")
  expect(calls).toEqual(["native:turn", "native:needs", "native:compact"])
  calls.length = 0
  defaultClaude = false
  await run("claude")
  defaultClaude = true
  await pack("native")
  expect(calls).toEqual(["claude:turn", "claude:needs", "claude:compact"])
  calls.length = 0
  needed = false
  defaultClaude = false
  expect(router.needsCompaction(sessionId)).toBe(false)
  expect(calls).toEqual(["claude:needs"])
  await router.liveContext?.(sessionId)
  expect(calls).toEqual(["claude:needs", "claude:context"])
  await expect(router.contextReport?.(sessionId)).rejects.toThrow("Claude Code manages")
  needed = true
  defaultClaude = true
  calls.length = 0
  await run("native")
  await router.liveContext?.(sessionId)
  await router.contextReport?.(sessionId)
  expect(calls).toEqual(["native:turn", "native:context", "native:report"])
  calls.length = 0
  await pack()
  expect(calls).toEqual(["native:needs", "native:compact"])
  router.forget?.(sessionId)
  calls.length = 0
  await pack()
  expect(calls).toEqual(["claude:needs", "claude:compact"])
})
