import { EXPERIMENTAL_FLAGS, FEATURES, OUTPUT_STYLES, TIERS } from "@mendcode/protocol/wire"
import { SYSTEM_THEME, themeNames } from "../ui/theme"
import { goalActions } from "./goal"
import { FIELDS, type SlashField, type SlashKnown } from "./slash-fields"

/**
 * The words a command takes after its name, for the `/` menu and Tab (docs/commands.md, "Arguments"). A key is the command and the
 * words already typed (`pr`, `pr publish`); `*` stands for any one word (`experimental *` is the on|off after a flag). Only fixed words
 * are listed: a path, a number or free text is the user's to type, so nothing is guessed for it. Pure.
 */
export type SlashArgument = { word: string; summary: string; /** More words follow: Tab and Enter insert it with a space instead of running it. */ more?: true; feature?: import("@mendcode/protocol/wire").FeatureId }

const onOff = (what: string): SlashArgument[] => [{ word: "on", summary: `Turn ${what} on` }, { word: "off", summary: `Turn ${what} off` }]
const toggle = (what: string): SlashArgument[] => [...onOff(what), { word: "toggle", summary: `Switch ${what}` }]
/** One phrase for each word. */
const each = (list: Readonly<Record<string, string>>): SlashArgument[] => Object.entries(list).map(([word, summary]) => ({ word, summary }))
const words = (summary: string, list: readonly string[]): SlashArgument[] => list.map((word) => ({ word, summary }))

/** The languages Apple's on-device speech model hears on macOS 26 (`SpeechTranscriber.supportedLocales`); an API takes any code typed. */
const ON_DEVICE_LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "yue", "hi", "bn", "gu", "kn", "ml", "mr", "ne", "or", "pa", "ta", "te", "ur"] as const
const languageNames = new Intl.DisplayNames(["en"], { type: "language" })
// Enter on a first language sets it alone; typing a space after it offers the second.
const languages = (first: boolean): SlashArgument[] => ON_DEVICE_LANGUAGES.map((code) => ({ word: code, summary: `${languageNames.of(code) ?? code}${first ? "; a space adds a second, heard at once" : ""}` }))

/** The panel presets in the order /panel offers them (sidebar-spec.ts `PANEL_PRESETS`). */
const PANEL_WORDS = ["pulse", "crew", "ledger", "focus", "full", "galaxy"] as const
/** The presets the stored panel has its own version of; the right bar tells after each read of the panel's file. */
let customPanels: ReadonlySet<string> = new Set()
export function noteCustomPanels(presets: readonly string[]) {
  customPanels = new Set(presets)
}

/** What `/goal` can do with the goal of this session; nothing to pause or cancel without one. */
const GOAL_WORDS: Readonly<Record<ReturnType<typeof goalActions>[number] | "budget", SlashArgument>> = {
  pause: { word: "pause", summary: "Hold the goal after this turn" },
  resume: { word: "resume", summary: "Go on with the goal" },
  edit: { word: "edit", summary: "Change the objective" },
  budget: { word: "budget", summary: "Set the most tokens it may use: <tokens|off>", more: true },
  cancel: { word: "cancel", summary: "Remove the goal" },
}
const goalWords = (known?: SlashKnown): SlashArgument[] => {
  if (!known) return Object.values(GOAL_WORDS)
  if (!known.goal) return []
  const actions = goalActions(known.goal)
  if (!actions.length) return [GOAL_WORDS.cancel]
  return (["pause", "resume", "edit", "budget", "cancel"] as const).filter((word) => word === "budget" || actions.includes(word)).map((word) => GOAL_WORDS[word])
}

/** Each entry is asked with what the terminal holds in memory (`SlashKnown`), or with nothing by the docs and the tests: then every word is listed. */
const ARGUMENTS: Readonly<Record<string, (known?: SlashKnown) => readonly SlashArgument[]>> = {
  goal: goalWords,
  "goal budget": () => [{ word: "off", summary: "No limit on tokens" }],
  view: () => [{ word: "minimal", summary: "Text and the prompt, nothing else" }, { word: "balanced", summary: "Cards and one footer row" }, { word: "full", summary: "Every detail" }],
  permissions: () => [{ word: "ask", summary: "Ask before edits and commands" }, { word: "smart", summary: "A reviewer model answers the routine ones" }, { word: "edits", summary: "Edit files without asking" }, { word: "full", summary: "Never ask" }, { word: "plan", summary: "Read and plan, change nothing" }],
  model: (known) => [
    { word: "roles", summary: "The model of every role" }, { word: "all", summary: "Every model, on its page" }, { word: "reasoning", summary: "Choose the reasoning effort" }, { word: "search", summary: "Choose the web search model" }, { word: "reset", summary: "Back to the default model" },
    ...[...new Set([...(known?.model ? [known.model] : []), ...(known?.models ?? [])])].map((word) => ({ word, summary: "Use this model in this session" })),
  ],
  agent: (known) => (known?.agents ?? []).map(({ name, summary }) => ({ word: name, summary })),
  advisor: () => [{ word: "status", summary: "Show the advisor and what it has used" }, { word: "off", summary: "No advisor" }],
  limit: () => [{ word: "status", summary: "Show what the limit holds" }, { word: "resume", summary: "Go on by itself when the limit resets" }, { word: "cancel", summary: "Do not go on by itself" }, { word: "now", summary: "Try again right away" }, { word: "snooze", summary: "Hide the bar until the reset" }, { word: "dismiss", summary: "Put the limit away" }],
  "context-window": () => [{ word: "reset", summary: "Back to the model's own window: [--always]" }],
  theme: () => [{ word: SYSTEM_THEME, summary: "Follow the terminal's light or dark" }, { word: "lock", summary: "Keep light or dark whatever the terminal says", more: true }, { word: "unlock", summary: "Follow the terminal again" }, ...words("Use this theme", themeNames())],
  "theme lock": () => [{ word: "dark", summary: "Stay dark" }, { word: "light", summary: "Stay light" }],
  "release-channel": () => [{ word: "stable", summary: "Finished releases only" }, { word: "beta", summary: "Releases being tried out" }, { word: "nightly", summary: "Every night's build" }, { word: "dev", summary: "Builds for development" }, { word: "check", summary: "Look for an update now" }, { word: "inspect", summary: "Show the channel and versions" }, { word: "autoupdate", summary: "What happens when there is an update", more: true }],
  "release-channel autoupdate": () => [{ word: "on", summary: "Install it" }, { word: "notify", summary: "Say so, install nothing" }, { word: "off", summary: "Do not look" }],
  ports: () => [{ word: "open", summary: "Bring a port to this machine: <port>", more: true }, { word: "close", summary: "Stop forwarding: [port]" }],
  title: () => [{ word: "regenerate", summary: "Write a new title from the conversation" }],
  pin: () => [{ word: "on", summary: "Keep the session at the top" }, { word: "off", summary: "Let it go" }],
  tuck: () => [{ word: "undo", summary: "Take back the last chat put away" }, { word: "check", summary: "Tuck away what the rules say now" }, { word: "rules", summary: "When chats go away by themselves", more: true }],
  snooze: () => [{ word: "1h", summary: "For an hour" }, { word: "3h", summary: "For three hours" }, { word: "tomorrow", summary: "Until tomorrow at 9:00" }, { word: "monday", summary: "Until Monday at 9:00" }, { word: "someday", summary: "Until you bring it back" }, { word: "off", summary: "Bring it back now" }],
  "tuck rules": () => [{ word: "off", summary: "Never by themselves" }, { word: "pr", summary: "When their pull request closes" }, { word: "inactive", summary: "After some days without use: <days>", more: true }],
  fanout: () => [{ word: "compare", summary: "Compare the branches" }, { word: "open", summary: "Open a branch's session: <n>", more: true }, { word: "changes", summary: "Show a branch's changes: <n>", more: true }],
  recap: () => [{ word: "refresh", summary: "Write the summary again" }],
  tutorial: () => [{ word: "restart", summary: "Start the tour over" }, { word: "all", summary: "Every lesson" }],
  setup: () => [{ word: "advanced", summary: "Show every step" }],
  customize: () => [{ word: "restore", summary: "Bring back saved terminal settings: [backup id]" }],
  extensions: () => [{ word: "reload", summary: "Read the extensions again" }],
  memory: () => [{ word: "undo", summary: "Take back the last memory change" }],
  reviews: () => [{ word: "open", summary: "Open one review: <id>", more: true }],
  "ai-config": () => [{ word: "inspect", summary: "Show the recipe in force" }, { word: "plan", summary: "Preview a change: [json]" }, { word: "validate", summary: "Check a recipe: [json]" }, { word: "apply", summary: "Save the previewed change" }],
  warp: () => [{ word: "local", summary: "This machine's folder" }, { word: "project", summary: "The project's main folder" }],
  wiki: () => [{ word: "init", summary: "Start the project's wiki" }, { word: "status", summary: "What it holds and what is old" }, { word: "scan", summary: "Find what it is missing" }, { word: "ingest", summary: "Add a source: <path>", more: true }, { word: "query", summary: "Ask it: <question>", more: true }],
  tsm: () => [{ word: "status", summary: "Show the integration" }, { word: "doctor", summary: "Check what is missing" }, { word: "open", summary: "Open a session: <target>", more: true }, { word: "create", summary: "Make a session: <name>", more: true }, { word: "plan", summary: "Preview the setup" }, { word: "install", summary: "Save the setup's plan" }, { word: "setup", summary: "Set it up" }, { word: "activate", summary: "Turn it on" }, { word: "deactivate", summary: "Turn it off" }, { word: "remove", summary: "Remove what MendCode added" }],
  mflow: () => [{ word: "status", summary: "Show rooms and peers" }, { word: "doctor", summary: "Check what is missing" }, { word: "plan", summary: "Preview the setup" }, { word: "setup", summary: "Configure a room; nothing starts" }, { word: "start", summary: "Start coordination" }, { word: "stop", summary: "Stop coordination" }, { word: "scan", summary: "Look for other peers" }, { word: "deactivate", summary: "Turn it off" }, { word: "remove", summary: "Remove the configuration" }],
  review: () => [{ word: "branch", summary: "Everything on this branch" }, { word: "pr", summary: "A pull request: [number]" }],
  bughunter: () => [{ word: "security", summary: "Only security bugs" }, { word: "perf", summary: "Only slow paths" }],
  btw: () => [{ word: "new", summary: "Start a new side chat" }, { word: "history", summary: "Earlier side chats" }],
  remember: () => [{ word: "--user", summary: "Keep it for every project: <text>", more: true }],
  profiles: () => [
    { word: "install", summary: "Install a profile: <folder|npm:|github:|git:>", more: true },
    { word: "update", summary: "Install the newer version from the profile's own source: [name]", more: true },
    { word: "remove", summary: "Move profiles to the Trash for 30 days, after one confirmation: <name...>", more: true },
    { word: "restore", summary: "Bring a removed profile back from the Trash: [name]", more: true },
    { word: "trash", summary: "List the removed profiles and the days left to restore them" },
  ],
  compaction: () => [{ word: "mode", summary: "How a full context is packed: ahead, classic or off", more: true }],
  "compaction mode": () => [
    { word: "ahead", summary: "Write the summary in the background and swap it in with no wait (default)" },
    { word: "classic", summary: "Write the summary at the compaction point; the turn waits for it" },
    { word: "off", summary: "Only /compact packs" },
  ],
  bot: () => [
    { word: "list", summary: "Show the bots, their state and the folders they work in" },
    { word: "new", summary: "Make a bot in a form, or have the model draft it: [name|-d description]", more: true },
    { word: "edit", summary: "Change a bot in its form: <bot>", more: true },
    { word: "delete", summary: "Remove a bot after you confirm, its sessions stay: <bot>", more: true },
    { word: "duplicate", summary: "Copy a bot under a new name: <bot>", more: true },
    { word: "memory", summary: "Show, add to or clear what a bot remembers: <bot>", more: true },
  ],
  pr: () => [
    { word: "setup", summary: "Set up review and GitHub publishing with one confirmation" },
    { word: "on", summary: "Turn on PR watching and the PR reviewer" },
    { word: "off", summary: "Turn off PR watching and the PR reviewer" },
    { word: "review", summary: "Review a pull request now: [pr], the branch's by default" },
    { word: "describe", summary: "Write a pull request's description from its review: [pr]" },
    { word: "comments", summary: "Show a pull request's review comments: [pr]" },
    { word: "watch", summary: "Watch one pull request: [pr]" },
    { word: "unwatch", summary: "Stop watching a pull request: [pr]" },
    { word: "check", summary: "Read a pull request's state once: [pr]" },
    { word: "watch-repo", summary: "Review this repository's new pull requests: [all|requested]" },
    { word: "unwatch-repo", summary: "Stop reviewing this repository's pull requests" },
    { word: "repos", summary: "List the watched repositories" },
    { word: "dashboard", summary: "Open the review jobs page (/reviews)" },
    { word: "publish", summary: "Allow or stop posting reviews to GitHub", more: true },
    { word: "list", summary: "List this session's watched pull requests" },
  ],
  "pr watch-repo": () => [{ word: "all", summary: "Every pull request: one reviewer for the repository" }, { word: "requested", summary: "Only pull requests that request your review or are assigned to you" }],
  "pr setup": () => [{ word: "all", summary: "Review every pull request" }, { word: "requested", summary: "Review only requested or assigned pull requests" }],
  "pr publish": () => [{ word: "on", summary: "Post reviews to this repository" }, { word: "off", summary: "Keep reviews in the session only" }],
  experimental: () => EXPERIMENTAL_FLAGS.map((flag) => ({ word: flag.id, summary: flag.summary, more: true as const })),
  "experimental *": () => toggle("the flag"),
  tier: () => [...each({ minimalist: "The lightest: the chat and the essentials", balanced: "The everyday set", full: "Everything MendCode has" } satisfies Record<(typeof TIERS)[number], string>), { word: "off", summary: "No tier: every flag decides" }, ...Object.entries(FEATURES).map(([id, feature]) => ({ word: id, summary: `${feature.label}: <on|off|default>`, more: true as const }))],
  "tier *": () => [...onOff("the feature"), { word: "default", summary: "Follow the tier" }],
  "output-style": () => each({ default: "As the model writes", explanatory: "With brief notes on why", learning: "Explains the steps and may leave you a piece to write", terse: "Only what you can act on", caveman: "Short compressed prose; code and figures stay exact" } satisfies Record<(typeof OUTPUT_STYLES)[number], string>),
  language: () => [{ word: "auto", summary: "Reply in the language of your latest message" }, ...["English", "Español", "Português", "Français"].map((word) => ({ word, summary: `Always reply in ${word}` })), { word: "next", summary: "Step to the next language" }],
  whatsnew: () => [{ word: "all", summary: "Every change in the changelog, no model call" }],
  fast: () => [...onOff("the priority service tier"), { word: "status", summary: "Show requested and applied tier" }, { word: "all on", summary: "Force fast GPT everywhere (higher cost)" }, { word: "all off", summary: "Restore each chat's choice" }],
  graph: () => [{ word: "setup", summary: "Enable and build the project graph with one confirmation" }, ...onOff("code graph indexing"), { word: "auto", summary: "Index when the project is large enough" }, { word: "default", summary: "Set the default for new projects", more: true }],
  "graph default": () => [...onOff("indexing"), { word: "auto", summary: "Index large projects" }],
  daemon: () => [{ word: "status", summary: "Show the daemon's state" }, { word: "restart", summary: "Restart it when no work runs" }],
  git: () => each({ changes: "The files that changed", commit: "Write and make a commit", worktrees: "The repository's worktrees", pr: "The branch's pull request" }),
  commit: () => [{ word: "push", summary: "Commit and push" }, { word: "pr", summary: "Commit, push and open a pull request" }],
  stash: () => [{ word: "list", summary: "List stashed prompts" }, { word: "pop", summary: "Restore one: [n]" }, { word: "drop", summary: "Delete one: [n]" }, { word: "clear", summary: "Delete every stashed prompt" }],
  copy: () => [{ word: "pick", summary: "Choose what to copy" }, { word: "transcript", summary: "Copy the whole transcript" }],
  fork: () => [{ word: "pick", summary: "Choose the message to fork from" }, { word: "merge", summary: "Merge a fork back: [id]" }],
  changes: () => [{ word: "session", summary: "Every change of the session" }, { word: "message", summary: "The changes of one message: <n>", more: true }, { word: "replay", summary: "Replay the changes: [n]" }],
  export: () => each({ markdown: "A readable text file", json: "Every event, for a program", html: "A page for the browser" }),
  import: () => [...each({ "claude-code": "A session from Claude Code", codex: "A session from Codex" }), { word: "setup", summary: "Import its settings", more: true }],
  "import setup": () => each({ "claude-code": "Claude Code's settings", codex: "Codex's settings" }),
  queue: () => [{ word: "after-response", summary: "Send queued messages after the answer" }, { word: "after-tools", summary: "Send them after the current tools" }, { word: "immediate", summary: "Send them at once" }],
  sandbox: () => [{ word: "on", summary: "Commands write only in the workspace" }, { word: "off", summary: "No sandbox" }, { word: "read-only", summary: "Commands cannot write" }, { word: "workspace-write", summary: "The same as on, by its full name" }, { word: "toggle", summary: "Switch the sandbox" }, { word: "network", summary: "Allow or block the network", more: true }, { word: "allow", summary: "Allow a path: <path>" }, { word: "deny", summary: "Deny a path: <path>" }],
  "sandbox network": () => onOff("the network"),
  "add-dir": () => [{ word: "save", summary: "Add a directory for good: <path>" }, { word: "remove", summary: "Remove a directory: <path>" }],
  "remote-control": () => [...onOff("remote control"), { word: "pair", summary: "Pair a chat" }, { word: "unpair", summary: "Unpair a chat: [chat id]" }, { word: "discord", summary: "The Discord bridge: a thread per session", more: true }],
  "remote-control discord": () => [...onOff("Discord remote control"), { word: "pair", summary: "Pair a channel of your server" }, { word: "unpair", summary: "Unpair a channel: [channel id]" }],
  voice: () => [{ word: "setup", summary: "Check and enable dictation with one confirmation" }, ...onOff("voice"), ...each({ status: "Show whether dictation is ready", start: "Start listening", stop: "Stop and write what was heard", cancel: "Stop and throw it away" }), { word: "language", summary: "Set the language: <code [code]|auto>", more: true }],
  "voice language": () => [{ word: "auto", summary: "Your Mac's first two languages, heard at once" }, ...languages(true)],
  "voice language *": () => languages(false),
  ide: () => [{ word: "on", summary: "Connect an editor: [zed|vscode]" }, { word: "off", summary: "Disconnect the editor" }, { word: "clear", summary: "Forget the editor's selection" }, { word: "refresh", summary: "Read the editor again" }, { word: "open", summary: "Open a file in the editor: [path:line]" }],
  share: () => [{ word: "local", summary: "Share as a local file" }, { word: "gist", summary: "Share as a secret gist (--yes)" }, { word: "policy", summary: "Set the sharing policy", more: true }, ...each({ status: "Show the session's link", create: "Make the link", sync: "Bring the link up to date", remove: "Take the link down" })],
  "share policy": () => each({ manual: "Share only when you ask", auto: "Share every session", disabled: "Never share" }),
  blueprints: () => each({ new: "Think an idea through in this chat", plan: "Make a plan from the open one", build: "Build the open one", close: "Close it and keep the draft" }),
  backlog: () => [{ word: "list", summary: "List the backlog" }, { word: "add", summary: "Add an item: <text>" }, ...each({ done: "Mark an item done: <id>", reopen: "Put a done item back: <id>", remove: "Delete an item: <id>", open: "Open an item: <id>" }), { word: "clear", summary: "Empty the backlog" }],
  compound: () => [...onOff("compound runs"), { word: "configure", summary: "Configure: <json>" }, { word: "run", summary: "Run a profile: <profile> <json>" }],
  "prompt-mode": () => each({ minimal: "Your instructions and little else", focus: "The coding harness and the skill list", guide: "Focus with a longer guide for the model", full: "Guide plus how MendCode works", custom: "The project's own prompt", cycle: "Step to the next one" }),
  "prompt-chrome": () => each({ box: "A rounded box", "top-bottom": "A line above and one below", minimal: "A tint, no lines", "ascii-box": "A square box" }),
  presentation: () => each({ raw: "Plain text, nothing drawn", minimal: "The text and little else", mendcode: "MendCode's own look", full: "Every detail", balanced: "Cards without every detail", auto: "Follow the view" }),
  "message-rendering": () => each({ plain: "The text as it came", markdown: "Markdown, diagrams as code", full: "Markdown and drawn diagrams" }),
  "submit-scroll": () => each({ bottom: "Follow the end of the chat", clear: "Start your message on a clear screen" }),
  timestamps: () => each({ bottom: "Time under each turn", top: "Time over each message", off: "No times" }),
  scrollbar: () => each({ auto: "Only while you scroll", always: "Always there", off: "No scrollbar" }),
  "jump-to-latest": () => each({ right: "At the right edge", center: "In the middle", left: "At the left edge", off: "No button" }),
  comments: () => each({ list: "Show the pending comments", reply: "Walk the newest answer and comment", clear: "Drop the pending comments", on: "Comments in every view", off: "No comments", auto: "On except in the minimal view", settings: "Open their settings" }),
  activity: () => [...each({ transcript: "On its own row under the chat", above: "On the prompt's top line", inside: "Inside the prompt, at the right", off: "Hidden" }), { word: "reset", summary: "Default activity parts" }],
  sidebar: () => each({ auto: "When the terminal is wide enough", always: "Always there", hidden: "Never there" }),
  footer: () => [{ word: "icons", summary: "Choose the footer's icons: <none|glyph|nerd>", more: true }, { word: "rows", summary: "Number of footer rows: 0..n" }, { word: "row", summary: "Set one row's segments: <n> [segments…]" }],
  pet: () => [...each({ small: "A small pet", medium: "A medium pet", large: "A large pet" }), { word: "new", summary: "Draw one from a description: <description>", more: true }, { word: "import", summary: "Use a picture: <path>", more: true }, { word: "export", summary: "Save a pet to a file: <name>", more: true }, { word: "rename", summary: "Change a pet's name: <name>", more: true }, { word: "delete", summary: "Remove a pet: <name>", more: true }],
  mascot: () => [{ word: "mend", summary: "Show Mend" }, { word: "off", summary: "No mascot" }],
  accessible: () => toggle("accessible mode"),
  vim: () => toggle("vim keys"),
  multiline: () => toggle("multiline input"),
  trust: () => [...onOff("trust for this project"), { word: "status", summary: "Show whether it is trusted" }],
  panel: () => [
    ...PANEL_WORDS.map((word) => ({ word, summary: `Show ${word} · ${customPanels.has(word) ? "custom (profile)" : "default"}`, feature: word === "galaxy" ? "panel_orbit" as const : "panel" as const })),
    { word: "profile", summary: "Show your profile's panel again", feature: "panel" as const },
    ...each({ next: "Show the next panel", off: "Hide the panel and keep its list", edit: "Choose and order its widgets", reset: "Remove every widget and hide it", width: "Set its width: <32..80|auto>", widget: "Change one widget: <name>" }).map((option) => ({ ...option, feature: "panel" as const })),
  ],
  ...Object.fromEntries(PANEL_WORDS.map((word) => [`panel ${word}`, () => [{ word: "default", summary: `Show the built-in ${word}${customPanels.has(word) ? ", not your custom one" : ""}`, feature: word === "galaxy" ? "panel_orbit" as const : "panel" as const }]])),
  workflows: () => [{ word: "run", summary: "Run a workflow: <file.js|name> [args]" }, { word: "new", summary: "Create one: <name>" }, { word: "convert", summary: "Convert a plan: <plan.json>" }, { word: "budget", summary: "Set a run's budget: <id> …" }, { word: "update", summary: "Update a run: <id> <file.js>" }, { word: "resume", summary: "Resume a run: <id>" }],
  autoflow: () => [...onOff("workflows"), ...each({ small: "Workflows of a few agents", medium: "Workflows of a moderate size", large: "Workflows of many agents", unrestricted: "As many agents as the work needs" })],
  agents: () => each({ summary: "Say what it has done: <session-id>", rename: "Change its name: <session-id>", tag: "Give it a tag: <session-id>", pause: "Hold it: <session-id>", stop: "Stop it: <session-id>", message: "Send it a message: <session-id>" }),
  mcps: () => [{ word: "auth", summary: "Sign in to a server: <server>", more: true }],
}

/** The completions of the word under the cursor: `{ path: "pr publish", partial: "o" }` for `pr publish o`. */
export function argumentContext(command: string, args: string): { key: string; typed: readonly string[]; partial: string } | undefined {
  const parts = args.split(/\s+/)
  const partial = parts.pop() ?? ""
  const typed = parts.filter(Boolean)
  for (const key of [[command, ...typed].join(" "), typed.length ? [command, ...typed.slice(0, -1), "*"].join(" ") : ""]) if (key && ARGUMENTS[key]) return { key, typed, partial }
  return undefined
}

/** A match: the whole line it writes, whether it is the value in force, and whether free text may stand in its place (then only a pick takes it). */
export type ArgumentMatch = SlashArgument & { name: string; now?: true; prose?: true }

/**
 * The fixed words that fit, exact first, then prefixes, then a word that only contains the partial. Empty when the command takes none here.
 * A command of free text offers its words only for the first word and only by their start, so a sentence puts them away.
 */
export function argumentMatches(command: string, args: string, known?: SlashKnown): ArgumentMatch[] {
  const context = argumentContext(command, args)
  if (!context) return []
  const partial = context.partial.toLowerCase()
  const options = ARGUMENTS[context.key]!(known)
  const field = FIELDS[context.key]
  const now = known && field?.now?.(known, context.typed)?.toLowerCase()
  const rank = (word: string) => word === partial ? 0 : word.startsWith(partial) ? 1 : word.includes(partial) && !field?.prose ? 2 : -1
  return options
    .map((option) => ({ option, rank: rank(option.word.toLowerCase()) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ option }) => ({ ...option, name: [command, ...context.typed, option.word].join(" "), ...(now !== undefined && option.word.toLowerCase() === now ? { now: true as const } : {}), ...(field?.prose ? { prose: true as const } : {}) }))
}

export const hasArguments = (command: string) => Boolean(ARGUMENTS[command])

/** What a word's own summary says it takes: `<id>` in "Resume a run: <id>". */
const shapeOf = (summary: string) => /: ([<[].*)$/.exec(summary)?.[1]

/** The field under the cursor: its label, and the guide while nothing is typed in it. Undefined for a command that takes nothing. */
export function argumentField(command: string, args: string): { label: string; hint?: string } | undefined {
  const base: SlashField | undefined = FIELDS[command]
  if (!base) return undefined
  const parts = args.split(/\s+/)
  const partial = parts.pop() ?? ""
  const typed = parts.filter(Boolean)
  const guide = (field: { label: string; hint: string }) => ({ label: field.label, ...(partial ? {} : { hint: field.hint }) })
  if (!typed.length) return guide(base)
  const nested = FIELDS[[command, ...typed].join(" ")] ?? FIELDS[[command, ...typed.slice(0, -1), "*"].join(" ")]
  if (nested) return guide(nested)
  const last = typed.at(-1)!.toLowerCase()
  const word = argumentMatches(command, [...typed.slice(0, -1), last].join(" ")).find((option) => option.word === last)
  const shape = word && shapeOf(word.summary)
  return shape ? guide({ label: last, hint: shape }) : { label: base.label }
}

/** A command file, skill, package or MCP prompt whose `argument-hint` is a plain choice (`[staging|production]`) offers those words. */
export function hintWords(hint: string | undefined): string[] {
  const choice = /^[[<]([\w.-]+(?:\s*\|\s*[\w.-]+)+)[\]>]$/.exec(hint?.trim() ?? "")
  return choice ? choice[1]!.split("|").map((word) => word.trim()) : []
}

/** Every key of the table and its words, for the test that holds each word to saying what follows it. */
export const argumentTable = (): Array<{ key: string; words: readonly SlashArgument[] }> => Object.entries(ARGUMENTS).map(([key, options]) => ({ key, words: options() }))
