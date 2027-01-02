import type { createAgentQueueStore } from "../../store/src/agent-queue"

export function createAgentQueueScheduler(store: Pick<ReturnType<typeof createAgentQueueStore>, "claim">, clock = Date.now) {
  return {
    claim(freePlaces: number) {
      if (!Number.isSafeInteger(freePlaces) || freePlaces < 0) throw new RangeError("Invalid free places")
      return freePlaces ? store.claim(freePlaces, clock()) : []
    },
  }
}
