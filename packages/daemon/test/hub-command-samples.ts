import { createIdFactory } from "@mendcode/protocol"
import type { SessionId } from "@mendcode/protocol"
import { HUB_ASKS, HUB_HELD, HUB_NOW, HUB_ONLY_REFUSALS } from "../src/sync/hub-commands"

const ids = createIdFactory()
const PART = `file:${"a".repeat(64)}`

/** One valid command of every kind a device sends to a chat the hub owns, besides the prompt family the older tests cover. A new entry in the table needs a line here. */
export function hubSamples(sessionId: SessionId): Record<string, Record<string, unknown>> {
  const at = { sessionId }
  return {
    "session.permission.set": { type: "session.permission.set", ...at, mode: "full" },
    "session.run.configure": { type: "session.run.configure", ...at, maxSteps: 9, excludeTools: ["webfetch"] },
    "permissions.revoke": { type: "permissions.revoke", ...at, grantId: "all" },
    "goal.set": { type: "goal.set", ...at, objective: "ship it" },
    "goal.update": { type: "goal.update", ...at, status: "paused" },
    "goal.clear": { type: "goal.clear", ...at },
    "session.context-window": { type: "session.context-window", ...at, tokens: 50_000 },
    "session.compaction.set": { type: "session.compaction.set", ...at, turnId: ids("turn"), text: "kept" },
    "session.label": { type: "session.label", ...at, itemId: ids("item"), label: "start" },
    "usage.limit": { type: "usage.limit", ...at, action: "dismiss" },
    "review.update": { type: "review.update", ...at, change: { action: "reload" } },
    "commands.execute": { type: "commands.execute", ...at, name: "nothing", args: "" },
    "session.agent.set": { type: "session.agent.set", ...at, agent: "build" },
    "session.undo": { type: "session.undo", ...at },
    "session.redo": { type: "session.redo", ...at },
    "session.fork": { type: "session.fork", ...at },
    "session.merge": { type: "session.merge", ...at },
    "session.aside.clear": { type: "session.aside.clear", ...at },
    "permissions.list": { type: "permissions.list", ...at },
    "permissions.history": { type: "permissions.history", ...at },
    "review.query": { type: "review.query", ...at, query: { action: "current" } },
    "session.aside": { type: "session.aside", ...at, text: "a side question" },
    "session.aside.get": { type: "session.aside.get", ...at },
    "session.recap": { type: "session.recap", ...at },
    "session.tree": { type: "session.tree", ...at },
    "permissions.retry": { type: "permissions.retry", ...at },
    "user.shell": { type: "user.shell", ...at, command: "echo hi", local: true },
    "env.set": { type: "env.set", ...at, name: "A", value: "b", scope: "session" },
    "env.remove": { type: "env.remove", ...at, name: "A", scope: "session" },
    "env.import": { type: "env.import", ...at, path: ".env", scope: "session" },
    "secrets.reveal": { type: "secrets.reveal", ...at, n: 1 },
    "secrets.forget": { type: "secrets.forget", ...at, n: 1 },
    "session.fanout": { type: "session.fanout", ...at, action: "start", prompt: "x", models: ["a/b", "c/d"] },
    "session.share": { type: "session.share", ...at },
    "session.share.sync": { type: "session.share.sync", ...at },
    "session.share.static": { type: "session.share.static", ...at, target: "local", action: "status" },
    "session.unshare": { type: "session.unshare", ...at },
    "session.message.delete": { type: "session.message.delete", ...at, messageId: ids("item"), expectedRevision: 1 },
    "session.part.delete": { type: "session.part.delete", ...at, messageId: ids("item"), expectedRevision: 1, partId: PART },
    "session.part.update": { type: "session.part.update", ...at, messageId: ids("item"), expectedRevision: 1, partId: "body", part: { id: "body", type: "text", text: "x" } },
    "session.rest.update": { type: "session.rest.update", ...at, patch: {} },
    "session.rest.control": { type: "session.rest.control", ...at, operation: "abort" },
    "session.rest.mutate": { type: "session.rest.mutate", ...at, operation: "delete-message", messageId: ids("item") },
  }
}

/** The kinds the table forwards and holds, forwards at once, asks the hub, and refuses with a reason. */
export const HUB_KINDS = { held: HUB_HELD.filter((type) => !["user.submit", "turn.cancel", "request.resolve", "session.compact"].includes(type) && !type.startsWith("queue.")), now: HUB_NOW, asks: HUB_ASKS, refused: Object.keys(HUB_ONLY_REFUSALS) }
