import type { SessionId } from "@mendcode/protocol"

/**
 * The sub-agents of a chat that is copied afresh: those that are copies of the hub's are deleted and forgotten. A child whose
 * deletion is refused (a turn runs in it, or it is shared) stays as it is and keeps its ownership row, so the device never writes to
 * a chat it no longer knows is the hub's. Returns the children that stayed.
 */
export function releaseCopiedChildren(input: { children: readonly SessionId[]; isCopy(sessionId: SessionId): boolean; deleteSession(sessionId: SessionId): boolean; forget(sessionId: SessionId): void }): SessionId[] {
  const kept: SessionId[] = []
  for (const child of input.children) {
    if (!input.isCopy(child)) continue
    if (input.deleteSession(child)) input.forget(child)
    else kept.push(child)
  }
  return kept
}
