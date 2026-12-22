import type { TaskRecord } from "@mendcode/protocol"
import type { AppContext } from "./context"

/** Whose list the strip shows: a sub-agent's own session lists its siblings, its parent's. */
const listTarget = (state: AppContext["state"]) => state.sessionParentId ?? state.sessionId

/**
 * What the chat on screen already knows of `next` when both are of one family, read before a switch: a sub-agent of the list's owner
 * (from its parent or a sibling) has that owner as its parent, and a root parent reached from one of its sub-agents lists the same
 * sub-agents. Their strip shows the same list, so the next chat draws its parent line and its strip in its first frame instead of
 * a placeholder until the daemon answers. Undefined when the list says nothing about `next`.
 */
export function familyOf(state: Pick<AppContext["state"], "liveTasks" | "sessionId" | "sessionParentId">, next: string): { parentId: TaskRecord["parentId"] | undefined; liveTasks: TaskRecord[] } | undefined {
  const tasks = state.liveTasks
  if (!tasks) return undefined
  const owner = state.sessionParentId ?? state.sessionId
  if (tasks.some((task) => task.taskId === next && task.parentId === owner)) return { parentId: owner, liveTasks: tasks }
  const left = tasks.find((task) => task.taskId === state.sessionId)
  if (left && next === state.sessionParentId && left.parentId === next && left.rootId === next) return { parentId: undefined, liveTasks: tasks }
  return undefined
}

/**
 * The open session's sub-agents for the strip above the prompt (a sub-agent's own session lists its siblings, its parent's). One `task.list` at a time per chat: a change
 * that arrives while one is in flight asks once more when it lands, so a burst of `task.changed` costs two requests, not one each. An ask still in flight for the chat that
 * was left does not hold the next chat's back: its own goes out at once, and the late answer is dropped. Settles once this chat's list has landed.
 */
export async function refreshLiveTasks(ctx: AppContext): Promise<void> {
  const { state, input } = ctx
  const target = listTarget(state)
  const asking = state.liveTasksAsk
  if (asking && asking.target === target) { asking.again = true; return asking.landed }
  let landed!: () => void
  const ask = (state.liveTasksAsk = { again: false, target, landed: new Promise<void>((resolve) => { landed = resolve }) })
  try {
    const sessionId = state.sessionId
    const reply = await input.send({ type: "task.list", sessionId: target }).catch(() => undefined)
    // A refused or failed list reads as none, so the first frame of a session asks once, not on every frame.
    // Asked again since (the chat was left and opened again): the newer answer is the one shown, whichever lands first.
    if (state.liveTasksAsk === ask && sessionId === state.sessionId && target === listTarget(state)) {
      state.liveTasks = reply?.ok ? (reply.result?.tasks as TaskRecord[] | undefined) ?? [] : state.liveTasks ?? []
      ctx.requestFrame()
    }
  } finally {
    const current = state.liveTasksAsk === ask
    if (current) state.liveTasksAsk = undefined
    landed()
    if (current && ask.again && target === listTarget(state)) void refreshLiveTasks(ctx)
  }
}
