import type { TaskRecord } from "@mendcode/protocol"
import type { AppContext } from "./context"

/** Whose list the strip shows: a sub-agent's own session lists its siblings, its parent's. */
const listTarget = (state: AppContext["state"]) => state.sessionParentId ?? state.sessionId

/**
 * The open session's sub-agents for the strip above the prompt (a sub-agent's own session lists its siblings, its parent's). One `task.list` at a time per chat: a change
 * that arrives while one is in flight asks once more when it lands, so a burst of `task.changed` costs two requests, not one each. An ask still in flight for the chat that
 * was left does not hold the next chat's back: its own goes out at once, and the late answer is dropped. Settles once this chat's list has landed.
 */
export async function refreshLiveTasks(ctx: AppContext): Promise<void> {
  const { state, input } = ctx
  const target = listTarget(state)
  const asking = state.liveTasksAsk
  if (asking?.target === target) { asking.again = true; return asking.landed }
  let landed!: () => void
  const ask = (state.liveTasksAsk = { again: false, target, landed: new Promise<void>((resolve) => { landed = resolve }) })
  try {
    const sessionId = state.sessionId
    const reply = await input.send({ type: "task.list", sessionId: target }).catch(() => undefined)
    // A refused or failed list reads as none, so the first frame of a session asks once, not on every frame.
    if (sessionId === state.sessionId && target === listTarget(state)) {
      state.liveTasks = reply?.ok ? (reply.result?.tasks as TaskRecord[] | undefined) ?? [] : state.liveTasks ?? []
      ctx.requestFrame()
    }
  } finally {
    if (state.liveTasksAsk === ask) state.liveTasksAsk = undefined
    landed()
    if (ask.again && target === listTarget(state)) void refreshLiveTasks(ctx)
  }
}
