/**
 * What a device does to a chat the sync hub owns. The chat's state (mode, grants, goal, undo points, tools, context) lives on the hub, so these commands run
 * there, with the hub's own handlers; this machine only forwards them and the change comes back through the mirror. One table for the device (what it
 * forwards), the hub's run token (what it accepts) and the daemon (what it refuses with a reason): add a command here and nowhere else.
 */

/** Changes to a chat the hub owns. A device holds them (bounded, for a limited time) while the hub is away and sends them, in order, when it is back. */
export const HUB_HELD: readonly string[] = [
  "user.submit", "turn.cancel", "request.resolve", "queue.promote", "queue.steer", "queue.remove", "queue.edit", "queue.reorder", "session.compact",
  "session.permission.set", "session.run.configure", "permissions.revoke",
  "goal.set", "goal.update", "goal.clear", "session.context-window", "session.compaction.set", "session.label", "usage.limit", "review.update", "commands.execute",
  "session.agent.set",
]

/** Changes the user waits for the answer of (they restore files, create a chat or merge two): sent now, or refused with "the hub is not connected"; never replayed later. */
export const HUB_NOW: readonly string[] = ["session.undo", "session.redo", "session.fork", "session.merge", "session.aside.clear"]

/** Reads and side questions of the hub's own state (grants, review marks, a side chat): asked of the hub when the screen asks, not held. */
export const HUB_ASKS: readonly string[] = ["permissions.list", "permissions.history", "review.query", "session.aside", "session.aside.get", "session.recap", "session.tree"]

/** Commands of a chat the hub owns that a device never runs, and why (`{hub}` is the hub's name). */
export const HUB_ONLY_REFUSALS: Readonly<Record<string, string>> = {
  "permissions.retry": "a retry of a call the permission reviewer denied is approved on the machine that runs the chat; do it on {hub}",
  "user.shell": "a shell line typed here would run on {hub} with no model and no approval card, which a device is not trusted with; ask the chat to run it, or open a terminal on {hub}",
  "env.set": "the environment of a chat on {hub} is kept on {hub}; change it there",
  "env.remove": "the environment of a chat on {hub} is kept on {hub}; change it there",
  "env.import": "the environment of a chat on {hub} is kept on {hub}; change it there",
  "secrets.reveal": "the secrets of a chat on {hub} stay on {hub}",
  "secrets.forget": "the secrets of a chat on {hub} stay on {hub}",
  "session.fanout": "a fan-out starts several chats in the folder of the chat on {hub}; start it on {hub}",
  "session.message.delete": "messages of a chat on {hub} are edited or deleted on {hub}",
  "session.part.delete": "messages of a chat on {hub} are edited or deleted on {hub}",
  "session.part.update": "messages of a chat on {hub} are edited or deleted on {hub}",
  "session.rest.update": "a chat on {hub} is changed through {hub}'s own REST interface",
  "session.rest.control": "a chat on {hub} is controlled through {hub}'s own REST interface",
  "session.rest.mutate": "a chat on {hub} is changed through {hub}'s own REST interface",
  "session.share": "sharing a chat on {hub} publishes it from {hub}; share it there",
  "session.share.sync": "sharing a chat on {hub} publishes it from {hub}; share it there",
  "session.share.static": "sharing a chat on {hub} publishes it from {hub}; share it there",
  "session.unshare": "sharing a chat on {hub} is managed on {hub}",
}

/**
 * Commands that do something more each time they run (a second undo, a second fork, a second compaction or command turn). One whose answer was lost may
 * have run on the hub, so it is never sent a second time; the rest set a value or name what they act on, and a prompt carries its own request id.
 */
export const HUB_ONCE: ReadonlySet<string> = new Set([...HUB_NOW, "session.compact", "commands.execute"])

export const HUB_COMMANDS: ReadonlySet<string> = new Set(HUB_HELD)
export const HUB_NOW_COMMANDS: ReadonlySet<string> = new Set(HUB_NOW)
export const HUB_ASK_COMMANDS: ReadonlySet<string> = new Set(HUB_ASKS)

/** The reason a device does not run `type` on a chat of `hub`, or undefined when it may. */
export function hubOnlyRefusal(type: string, hub: string): string | undefined {
  const text = HUB_ONLY_REFUSALS[type]
  return text ? `[SYNC]: ${text.replaceAll("{hub}", hub)}` : undefined
}
