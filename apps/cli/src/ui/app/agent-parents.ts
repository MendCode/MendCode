import type { AppState } from "./context"

/** Sub-agent parents remembered from `task.changed` and the open session's tree, newest kept. */
const AGENT_PARENTS_KEPT = 256

/** Remembers whose sub-agent a session is. */
export function noteAgentParent(state: Pick<AppState, "agentParents">, sessionId: string, parentId: string) {
  state.agentParents.delete(sessionId)
  state.agentParents.set(sessionId, parentId)
  if (state.agentParents.size > AGENT_PARENTS_KEPT) state.agentParents.delete(state.agentParents.keys().next().value!)
}
