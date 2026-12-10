/** A chat the sync hub runs while the link to the hub is down (docs/sync.md, "When the hub is away"): what the screens say about it. */
export type HubAway = { hub: string; since: number }

/** The chat's hub and when its link went down, or undefined when the chat is not a hub's or the hub answers. */
export function hubAwayOf(sessions: ReadonlyArray<{ sessionId: string; hub?: string | undefined; hubAway?: number | undefined }>, sessionId: string): HubAway | undefined {
  const found = sessions.find((listed) => listed.sessionId === sessionId)
  return found?.hub !== undefined && found.hubAway !== undefined ? { hub: found.hub, since: found.hubAway } : undefined
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

/** The standing line over the prompt: where the hub went, since when, and that the terminal is trying again. */
export const hubAwayLine = ({ hub, since }: HubAway): string => `${hub} offline${since > 0 ? ` since ${clock(since)}` : ""} · retrying · what runs there is last seen, not live`

/** The queue box's addition: what happens to what waits in it. */
export const HUB_AWAY_QUEUE = "hub offline · sends on reconnect"

/** The toast for a command the daemon kept for the hub. */
export const HELD_FOR_HUB = "hub offline · will send when it is back"
