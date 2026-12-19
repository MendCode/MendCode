import { hostname } from "node:os"
import type { SessionId } from "@mendcode/protocol"

/**
 * Where a chat runs, as the agent is told once per prompt: a chat that a device (another machine, through a sync run token) has prompted
 * runs here for someone who reads it elsewhere, so `localhost` in its answers is this machine's, not the reader's. One short line, and only
 * for such a chat; a chat that runs where its user sits gets no line, so its prompt does not grow.
 */
const driven = new Set<SessionId>()

/** A device prompted this chat: from now on its system text names this machine. */
export const markDeviceChat = (sessionId: SessionId) => { driven.add(sessionId) }
export const forgetDeviceChat = (sessionId: SessionId) => { driven.delete(sessionId) }
export const isDeviceChat = (sessionId: SessionId) => driven.has(sessionId)

/** The line for `sessionId` (empty when its user is on this machine). `host` is this machine's name. */
export function placeLine(sessionId: SessionId | undefined, host: string = hostname()): string {
  if (!sessionId || !driven.has(sessionId)) return ""
  return `This chat runs on ${host}, and its user reads it from another machine: localhost, 127.0.0.1 and ports here are ${host}'s, not the user's; the user opens a dev server of yours only through MendCode's /ports forward.`
}
