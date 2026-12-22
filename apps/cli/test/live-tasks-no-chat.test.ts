import { expect, test } from "bun:test"
import { refreshLiveTasks } from "../src/ui/app/live-tasks"

test("the sub-agent strip refreshes with no chat open and nothing asked yet", async () => {
  const state: Record<string, unknown> = {}
  await refreshLiveTasks({ state, input: { send: async () => undefined }, requestFrame() {} } as never)
  expect(state.liveTasks).toEqual([])
  expect(state.liveTasksAsk).toBeUndefined()
})
