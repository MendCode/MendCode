import { compactionMode, DEFAULT_WORKFLOW_SIZE } from "@mendcode/protocol/wire"
import type { Goal, PermissionMode, Settings } from "@mendcode/protocol"
import type { TuiProfile } from "./tui-profile"

/**
 * What each built-in command expects after its name (docs/commands.md, "Arguments"): the one place the prompt's field, its guide text and
 * the `✓ now` mark of the menu come from. A command is either in `FIELDS` or in `NO_ARGUMENTS`, never in both; a test holds every command
 * to it. The words themselves are in `slash-arguments.ts`.
 */
export type SlashField = {
  /** Names the field on the prompt's rule: `goal · objective`. */
  label: string
  /** The muted guide shown until something is typed. */
  hint: string
  /** Free text: the words are offered only for the first word, and Enter always sends what was typed. */
  prose?: true
  /** The word in force, from what the terminal already holds; undefined when it is not known. */
  now?: (known: SlashKnown, typed: readonly string[]) => string | undefined
}

/** What the terminal has in memory when the menu is built. Nothing here is asked of the daemon. */
export type SlashKnown = {
  profile: TuiProfile
  settings: Settings
  goal?: Goal | undefined
  permission?: PermissionMode | undefined
  view?: string | undefined
  theme?: string | undefined
  model?: string | undefined
  models?: readonly string[] | undefined
  agent?: string | undefined
  agents?: ReadonlyArray<{ name: string; summary: string }> | undefined
}

const onOff = (value: boolean | undefined) => value === undefined ? undefined : value ? "on" : "off"
/** A command that sets one value of the terminal's profile. */
const setting = (key: keyof TuiProfile, label: string, hint: string): SlashField => ({ label, hint, now: ({ profile }) => {
  const value = profile[key]
  return typeof value === "boolean" ? onOff(value) : typeof value === "string" ? value : undefined
} })

export const FIELDS: Readonly<Record<string, SlashField>> = {
  // Session
  rename: { label: "title", hint: "the session's new name", prose: true },
  title: { label: "action", hint: "regenerate writes a new title" },
  pin: { label: "pin", hint: "on or off" },
  tuck: { label: "reason", hint: "why this chat is done, or undo", prose: true },
  snooze: { label: "when", hint: "2h, tomorrow, monday 9:00, someday or off", prose: true },
  fork: { label: "fork", hint: "pick a message, or merge a fork back" },
  label: { label: "bookmark", hint: "a name for the latest message", prose: true },
  export: { label: "format", hint: "markdown, json or html" },
  import: { label: "source", hint: "claude-code or codex" },
  stash: { label: "stash", hint: "list, or pop, drop and clear" },
  copy: { label: "copy", hint: "which response: 1 is the latest" },
  "prompt-history": { label: "search", hint: "words of an earlier prompt", prose: true },
  find: { label: "search", hint: "words to find in the transcript", prose: true },
  pause: { label: "session", hint: "a session id; blank is this one" },
  unpause: { label: "session", hint: "a session id; blank is this one" },
  stop: { label: "session", hint: "a session id; blank is this one" },
  limit: { label: "action", hint: "what to do when the limit resets" },
  queue: { label: "delivery", hint: "when queued messages are sent", now: ({ settings }) => settings.queue?.mode },
  // Code
  changes: { label: "scope", hint: "session, message <n> or replay" },
  git: { label: "tab", hint: "changes, commit, worktrees or pr" },
  pr: { label: "action", hint: "what to do with pull requests" },
  reviews: { label: "job", hint: "open <id>; blank lists the jobs" },
  init: { label: "focus", hint: "what the instructions should stress", prose: true },
  review: { label: "target", hint: "a commit, branch or pr; blank is your changes", prose: true },
  commit: { label: "commit", hint: "push, pr, or a note for the message", prose: true },
  "security-review": { label: "target", hint: "a commit, branch or path; blank is your changes", prose: true },
  bughunter: { label: "scope", hint: "security or perf, then where to look", prose: true },
  ultraplan: { label: "task", hint: "what should be planned", prose: true },
  verify: { label: "focus", hint: "what to check; blank is the whole project", prose: true },
  ide: { label: "editor", hint: "connect an editor or open a file" },
  // Agents
  goal: { label: "objective", hint: "what should be done when this ends", prose: true },
  "goal budget": { label: "budget", hint: "50k, 1.5m or off" },
  bot: { label: "action", hint: "what to do with your bots" },
  agent: { label: "agent", hint: "an agent's name; blank lists them", now: ({ agent }) => agent },
  agents: { label: "action", hint: "act on a running sub-agent" },
  btw: { label: "question", hint: "ask on the side; the chat goes on", prose: true },
  handoff: { label: "goal", hint: "what the new session should do", prose: true },
  fanout: { label: "run", hint: "\"prompt\" modelA modelB", prose: true },
  ports: { label: "port", hint: "open or close a forwarded port" },
  relaunch: { label: "sub-agent", hint: "which one; blank starts them all again", prose: true },
  loops: { label: "loop", hint: "how often and what: 10m check the build", prose: true },
  workflows: { label: "action", hint: "run, create or change a workflow" },
  autoflow: { label: "workflows", hint: "on, off or a size", now: ({ settings }) => settings.workflows?.size ?? DEFAULT_WORKFLOW_SIZE },
  compound: { label: "action", hint: "on, off, configure or run" },
  // Context
  compaction: { label: "action", hint: "mode changes how a full context is packed" },
  "compaction mode": { label: "mode", hint: "ahead, classic or off", now: ({ settings }) => compactionMode(settings.compaction) },
  recap: { label: "recap", hint: "refresh writes it again" },
  "context-window": { label: "tokens", hint: "200000, or reset; --always keeps it" },
  remember: { label: "memory", hint: "the fact to keep; --user for every project", prose: true },
  memory: { label: "action", hint: "undo takes back the last change" },
  blueprints: { label: "action", hint: "nothing lists them" },
  backlog: { label: "action", hint: "list, add or change an item" },
  open: { label: "file", hint: "path, or path:line" },
  attach: { label: "file", hint: "path of the file to attach" },
  wiki: { label: "action", hint: "what to do with the project wiki" },
  "prompt-mode": setting("promptContext", "context", "how much context the prompt carries"),
  // Setup
  model: { label: "model", hint: "a model id and effort, or reset", now: ({ model }) => model },
  connect: { label: "provider", hint: "a provider's name; blank lists them" },
  permissions: { label: "mode", hint: "ask, smart, edits, full or plan", now: ({ permission }) => permission },
  fast: { label: "fast", hint: "on, off, status or all on|off", now: ({ settings }) => settings.fastGpt ? "GPT all on" : onOff(settings.serviceTier === "fast") },
  advisor: { label: "advisor", hint: "a model, off or status", now: ({ settings }) => settings.models?.advisor ? undefined : "off" },
  experimental: { label: "flag", hint: "a flag, then on or off" },
  "experimental *": { label: "flag", hint: "on, off or toggle", now: ({ settings }, [flag = ""]) => onOff((settings.experimental as Record<string, boolean | undefined> | undefined)?.[flag]) },
  tier: { label: "tier", hint: "a tier, or one feature", now: ({ settings }) => settings.tier ?? "off" },
  "tier *": { label: "feature", hint: "on, off or default", now: ({ settings }, [id = ""]) => onOff((settings.features as Record<string, boolean | undefined> | undefined)?.[id]) ?? "default" },
  graph: { label: "indexing", hint: "on, off or auto" },
  "graph default": { label: "default", hint: "for new projects", now: ({ settings }) => settings.codegraph_index ?? "auto" },
  cd: { label: "directory", hint: "where this session should work" },
  "add-dir": { label: "directory", hint: "a directory to add to the workspace" },
  sandbox: { label: "sandbox", hint: "what commands may write", now: ({ settings }) => settings.sandbox?.mode ?? "off" },
  "sandbox network": { label: "network", hint: "on or off", now: ({ settings }) => settings.sandbox?.network },
  setup: { label: "setup", hint: "advanced shows every step" },
  settings: { label: "setting", hint: "a setting's name; blank opens them all" },
  extensions: { label: "action", hint: "reload reads them again" },
  trust: { label: "trust", hint: "on, off or status" },
  mcps: { label: "action", hint: "auth <server> signs in" },
  profiles: { label: "action", hint: "install, update, remove or restore" },
  marketplace: { label: "search", hint: "a profile to look for", prose: true },
  "ai-config": { label: "action", hint: "inspect, plan, validate or apply" },
  // Look
  view: { label: "view", hint: "minimal, balanced or full", now: ({ view }) => view },
  "output-style": { label: "style", hint: "how answers are written", now: ({ settings }) => settings.outputStyle ?? "default" },
  language: { label: "language", hint: "any language's name, or auto", now: ({ settings }) => settings.language ?? "auto" },
  sidebar: { label: "sidebar", hint: "auto, always or hidden", now: ({ profile }) => profile.sidebar },
  panel: { label: "panel", hint: "a preset, or how to change it" },
  customize: { label: "action", hint: "restore brings back saved settings" },
  footer: { label: "segments", hint: "the segments to show, in order" },
  theme: { label: "theme", hint: "a theme's name, or system", now: ({ theme }) => theme },
  pet: { label: "pet", hint: "a pet's name or size", now: ({ profile }) => profile.petSize },
  mascot: setting("homeMascot", "mascot", "a pet's name, mend or off"),
  vim: setting("vimMode", "vim", "on or off"),
  multiline: setting("multiline", "multiline", "on or off"),
  accessible: setting("accessible", "accessible", "on or off"),
  "prompt-chrome": setting("promptChrome", "frame", "the prompt's frame"),
  presentation: setting("presentation", "presentation", "how the chat is drawn"),
  "message-rendering": setting("messageRenderer", "rendering", "plain, markdown or full"),
  "submit-scroll": setting("submitScroll", "scroll", "bottom or clear"),
  timestamps: setting("timestamps", "time", "bottom, top or off"),
  scrollbar: setting("scrollbar", "scrollbar", "auto, always or off"),
  "jump-to-latest": setting("jumpHint", "button", "right, center, left or off"),
  comments: setting("comments", "comments", "on, off, auto, or list them"),
  activity: setting("activityPlacement", "place", "where the activity status shows"),
  username: { ...setting("username", "name", "the name shown on your messages"), prose: true },
  // More
  whatsnew: { label: "changes", hint: "all lists every change" },
  voice: { label: "voice", hint: "on, off, or dictation", now: ({ settings }) => onOff(settings.voice?.enabled) },
  tutorial: { label: "tour", hint: "restart, or all" },
  diagram: { label: "diagram", hint: "which one: 1 is the latest" },
  daemon: { label: "action", hint: "status or restart" },
  warp: { label: "workspace", hint: "a workspace's name, local or project" },
  "release-channel": { label: "channel", hint: "stable, beta or nightly" },
  tsm: { label: "action", hint: "status, setup or open a session" },
  mflow: { label: "action", hint: "status, setup or stop" },
  "remote-control": { label: "bridge", hint: "on, off or pair a chat" },
  org: { label: "organization", hint: "part of its name", prose: true },
  share: { label: "share", hint: "local, gist, create or sync" },
  "share policy": { label: "policy", hint: "manual, auto or disabled", now: ({ settings }) => settings.share },
}

/** Commands that take nothing: Enter runs them and the prompt shows no field. */
export const NO_ARGUMENTS: ReadonlySet<string> = new Set([
  "new", "sessions", "needs-you", "today", "usage", "providers", "approve", "plan", "compact", "undo", "redo", "history", "skills", "variants", "editor", "timeline",
  "tree", "changelog", "emoji", "debug-config", "pwd", "scratch", "drafts", "shortcuts", "backtrack", "keymap", "terminal-setup", "doctor",
  "context", "files", "env", "privacy", "secrets", "ps", "approvals", "tasks", "bg", "dream", "fetch", "status", "hooks", "restart", "reload",
  "storage", "acp", "tools", "help", "quit", "thinking", "terminal-title", "tips", "sticky-prompt", "raw", "messages", "plan-review",
  "stats-project", "worktrees", "mend-assets", "intro", "console", "unshare",
])
