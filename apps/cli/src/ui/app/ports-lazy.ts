import type { AppContext } from "./context"
import type { Ports } from "./ports"

/** The chats whose forwards this terminal opened: leaving one ends them (docs/sync.md, "Ports of a hub chat"). */
export const forwardedChats = new Set<string>()

const loaded = new WeakMap<AppContext, Promise<Ports>>()
/** `/ports` and the click on a hub chat's loopback link: the code loads at the first use, never at start. */
export function portsFor(ctx: AppContext): Promise<Ports> {
  let ports = loaded.get(ctx)
  if (!ports) { ports = import("./ports").then((module) => module.createPorts(ctx)); loaded.set(ctx, ports) }
  return ports
}
/** The terminal left `sessionId`: forwards it opened there end (nothing loads when it opened none). */
export function leaveChat(ctx: AppContext, sessionId: string): void {
  if (forwardedChats.has(sessionId)) void portsFor(ctx).then((ports) => ports.leave(sessionId))
}
