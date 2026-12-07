/**
 * One line for a command that, with a chat the sync hub owns open, still works on this machine's own data (docs/sync.md, "What still runs here").
 * Keyed by the command's name; `{hub}` is the hub's name. A table, so a profile or extension can replace a line or add one.
 */
export const HUB_NOTES: Record<string, string> = {
  loops: "loops run on this machine; the loops of this chat on {hub} are not listed here",
  pr: "PR watch uses this machine's gh and its copy of the project, not {hub}'s",
  btw: "a side chat answers here, with this machine's model, from the copied transcript",
  fork: "a fork continues on this machine, not on {hub}",
  usage: "usage counts what ran on this machine; turns that ran on {hub} are in its totals",
  tier: "this sets the tier of this machine; the chat on {hub} keeps its own",
  permissions: "this changes this machine's permissions; the chat on {hub} keeps its own",
  skills: "these are this machine's skills; the chat on {hub} uses its own",
  agents: "these are this machine's agents; the chat on {hub} uses its own",
  mcps: "these are this machine's MCP servers; the chat on {hub} uses its own",
  commands: "these are this machine's commands; the chat on {hub} uses its own",
}
/** Aliases that share a line with the command they name. */
const SAME: Record<string, string> = { loop: "loops", stats: "usage", perm: "permissions", mcp: "mcps", "pr-watch": "pr" }

/** The line for `name` while the open chat runs on `hub`, or undefined. */
export function hubNote(name: string, hub: string | undefined, notes: Record<string, string> = HUB_NOTES): string | undefined {
  if (!hub) return undefined
  const text = notes[SAME[name] ?? name]
  return text ? `runs on ${hub}: ${text.replaceAll("{hub}", hub)}` : undefined
}
