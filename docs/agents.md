# Custom agents, sub-agents and task status

Use custom agents to give a session its own instructions, model, tools and permission cap, or delegate a job to a sub-agent. An agent is a markdown file: frontmatter configures it, and its body joins the system prompt of every model call it makes.

Run `/agent` to select a trusted primary agent; use `/tasks` to inspect child tasks.

`mendcode bot show NAME` and `mendcode session inspect ID` show the model of the last recorded call and its provider. They say when it differs from the chat's current configured model; a model picked in the chat is its configuration. A new chat has no last-used model yet. Add `--json` to read these details in the result.

## How the parts relate

Everything that does work runs in a **session**: one conversation with its own transcript, model, permission mode and queue.
The other features either start sessions or sit beside them.

| part | what it is | how it relates to sessions |
|---|---|---|
| sub-agent (`task`) | a child session that a turn starts for one job, with its own transcript and `task_id` | a foreground task returns its answer to the turn that started it; the parent can also read its child's thread by id ([sub-agents](#sub-agents), [peers](peers.md)) |
| thread tools | `sessions`, `threads`, `tell` | let a session read or message another session; messaging another project asks each time outside full access and is refused in plan mode ([peers](peers.md#other-projects)) |
| workflow | a plan of tasks in dependency order, each agent task in its own child session, then a completion contract that decides whether the work is done | the tasks are sub-sessions; the workflow is started by you or the model (which asks first) ([workflows](workflows.md)) |
| goal | one standing objective in one session | the daemon starts each next turn itself until the goal is complete, blocked, over budget, stopped by a usage limit or paused ([goals](goals.md)) |
| loop | recurring work that wakes on a trigger | each run is a normal message in a fresh session (in its own worktree with `workspace: "worktree"`), so the session's queue, cancel and approvals still apply ([loops](loops.md)) |
| advisor | a second model that the session's model consults at set moments | it reads a summary of the session and answers with a verdict; off until you pick its model ([advisor](advisor.md)) |
| profile | an installed bundle that changes how MendCode looks and what it offers | a profile never edits your settings; removing it puts everything back ([profiles](profiles.md)) |
| area | a set of folders with its own defaults, such as a permission mode | a session belongs to the area whose folder holds its project; nothing to switch ([areas](areas.md)) |

A daemon restart does not end these: a turn stopped by a clean daemon stop resumes once when the daemon starts again
([background sessions](automation.md#background-sessions-b17)).

## Files

`agents/<name>.md` in every extension layer, lowest precedence first, like skills, commands and custom tools:

| Layer | Folder | Trust |
|---|---|---|
| a user profile | `~/.mendcode/packages/<pkg>/agents/` | always |
| the user's own | `~/.mendcode/agents/` | always |
| a project profile | `<project>/.mendcode/packages/<pkg>/agents/` | project must be trusted |
| the project's own | `<project>/.mendcode/agents/` | project must be trusted |

A later layer wins a name. The 100-agent cap applies after precedence, dropping the lowest-priority layers first.

`agents.list` carries `overridden` entries and lists dropped agents under `problems`. `/doctor` prints both.

### Trust a project agent

Trust is the same as for custom tools: `tools.trust`, `/tools`, the `trustedToolDirs` setting. A cloned repository's agent file adds system-prompt text and can widen tools and permission, so it does nothing until you trust the directory.

`agents.list` still shows it as `trusted: false` so you can see what trusting would enable. An untrusted agent:

- Cannot be selected.
- Is not offered to `task`.
- Never replaces a trusted agent of the same name.

Taking trust back stops a selected project agent from applying at the next turn.

### Define an agent

```markdown
---
name: reviewer            # default: the file name; lowercase letters, digits, _ and -
description: Reviews a diff without touching it   # required, at most 300 characters
mode: primary             # primary | subagent | all (default all)
model: gpt-6-sol          # optional, a catalog model id (`<provider>:<model>` for API providers)
effort: high              # optional: minimal | low | medium | high | xhigh
tools: [read, grep, glob] # optional allow list; a trailing * matches a prefix (mcp__github__*)
deny: [shell]             # optional, removed after the allow list
permission: ask           # optional cap: plan | ask | smart | edits | full
---
You review code. Read what changed, run nothing, edit nothing. Report findings as a list…
```

Lists may be inline (`[a, b]`), comma separated, or a block of `- item` lines. Nested YAML maps are supported.

The body, at most 16 000 characters, or `prompt` supplies the prompt. Files over 32 KB and invalid fields appear under `problems`.

`build` and `plan` can be overridden. Other active agents require a description; disabled stubs do not.

| Field | Does |
|---|---|
| `temperature`, `top_p`, `options` | tune generation; unknown fields join `options` |
| `variant` | applies when the agent sets its own model |
| `steps` (deprecated alias `maxSteps`) | reserves the last model call for a response without tools |
| `hidden` | omits picker/cycle entries |
| `disable` | prevents execution |
| `color` | colors the picker and footer; six-digit hex or theme role: `primary`, `secondary`, `accent`, `success`, `warning`, `error`, `info` |

See [advanced configuration](advanced-config.md) for daemon-owned overrides, defaults and output limits.

## Primary agents

1. Open `/agent`. The list shows trusted primary agents with names, short descriptions and `(current)`.
2. Use ↑↓ to select, then Enter to apply. Esc returns to chat.
3. Or use `/agent <name>` directly. Success shows `agent: <name>` in a toast; an unknown name shows `unknown agent: <name>`.
4. The footer names the agent while it is on. `/agent build` goes back to the normal one, which is not named.

`/agents` remains the running-activity page.

### Primary-agent protocol

`agents.list { directory?, sessionId? }` is read-only and answers an `AgentsReport`: `{ directory, agents, current?, problems }`, with built-in `build` and `plan` first.

With a session, `current` is `plan` in plan mode, else the selected agent when it still runs, else `build`.

`session.agent.set { sessionId, agent }` (`agent: null` = `build`) selects the primary agent from the next turn and answers the same report. The choice is stored with the session.

Unknown agents, `mode: subagent` agents and untrusted project agents are refused with `target_mismatch`. Like `session.model.set`, it raises no event: the ack is the answer.

### What the selected agent changes

- **`build`** is today's behaviour: every tool, the session's own model and permission mode.
- **`plan`** is plan mode. Selecting it sets the session's permission mode to `plan` (every client sees
  `session.permission`), and selecting any other agent, `build` included, leaves plan mode (back to `ask`), as approving a
  plan does. So the picker can never show one agent while the session runs as another; plan is not stored as an agent.
- **A custom primary agent** changes, for that session's turns:
  - the system prompt: `# Agent: <name>` and the body are appended after the project prompt (before the secrets note, so
    a stable prefix stays cacheable); `/context` shows it as `system · agent <name>`;
  - the tools: `tools` keeps only the listed ones, `deny` removes more. `plan_submit` and the `secrets` marker tool stay
    whatever the lists say, so plan mode and pasted secrets keep working. A tool the agent lacks is unknown to it even if the
    model calls it anyway. The same applies to MCP, custom and extension tools, by their names;
  - the model: `model` replaces the session's (and the `plan`/`subagent` role settings) for the agent's calls, with its
    `effort`, or the model's default effort when none. `effort` alone keeps the session's model. An effort the model does
    not support falls back to the model's default, as for any choice. Usage is recorded under the agent's model;
  - the permission: `permission` is a cap. The effective mode is the session's, lowered to the cap, never raised
    (order: `plan` < `ask` < `smart` < `edits` < `full`): an agent with `permission: ask` asks for writes even in `full`
    mode, and one with `full` does not lift a session in `ask`. `plan` makes the agent read-only (model role `plan`;
    `plan_submit` can be reviewed but an approval does not lift the cap).

Agents apply to the native engine. Sessions on Claude Code or Codex models run in those engines' own processes and ignore
agents. Files are read at each turn, so an edit applies to the next turn without restarting the daemon.

### Claude agent files

`.claude/agents/*.md` files are read when foreign resources are on. They are converted, never widened.

| Field or entry | Conversion |
|---|---|
| `tools` | allow list of MendCode tools: `Bash` is `shell`, `Skill` is `skill`; names that are not tools here are dropped |
| List left with none | grants no tools, not "every tool" |
| Qualified entry (`Bash(git status:*)`) | grants nothing: the bare tool would be wider |
| Qualified `disallowedTools` entry | denies the whole tool |
| `permissionMode: plan`, `acceptEdits` | cap at `plan` and `edits` |
| `bypassPermissions` | never granted by a file |
| `default` | adds no cap |
| `model`, `effort` | apply when the model is in the catalog; `sonnet`-style aliases and `inherit` use the session's model |
| Fields with no equivalent (`skills`, `hooks`, `maxTurns`...) | ignored |

Anything that could not be honoured appears as a `warning:` in the `problems` of `agents.list`, with the file.

### Bot display names and chats

A bot's optional `bot.displayName` is its visible name (up to 40 characters,
without line breaks or control characters). It appears in the sidebar, bot card,
home screen and `mendcode bot list` and `show`. Its lowercase `name` still
identifies files, memory and commands. Existing bots without it look unchanged.
Set or clear Display name in `/bot new` or `/bot edit <name>`.
Creating a bot with capitals or accents derives its identifier and keeps the
original spelling as its display name.

A bot's chats list in one place, under the bot in the Bots section;
Projects holds only chats without a bot. A chat made through an ACP agent
you set up by hand (`acp-agents.json`) that runs `hermes -p <profile> acp`, here
or over `ssh`, is a chat of that Hermes bot and lists under it. One over `ssh` or in a container belongs to
the bot of your cloud account, or of the `MENDCODE_HERMES_URL` you set, and never to this computer's bot of the same name. One with another
`HERMES_HOME` lists apart. With the Bots
section hidden the chats list in Projects as plain ones. A bot row's `+`, or `n` while selected, opens
[Go to](sidebar.md#go-to) on the folders for a new chat with that bot, including chat-capable external bots.

## Sub-agents

The native engine delegates through the daemon. Every task owns a durable child session and transcript, with a `task_id` (the child session id), parent/root ids, depth, generation and lifecycle state.

| Profile | Work and tools |
|---|---|
| `general` | research and multi-step work without todo management |
| `explore` | read-only: file search, reading, shell and web; while the code graph is on (`codegraph`, balanced and full), also `graph_find`, `graph_callers`, `graph_file_api`, `graph_map` and `code_search` |

Explore is told to locate with the graph before reading files and return locations (`path:line`), relations and evidence rather than an inventory. `agent.explore.deny: ["graph_*", "code_search"]` takes its graph tools away.

Trusted custom subagents can replace these profiles.

### Start or resume a task

`task { description, prompt, agent?, subagent_type?, task_id?, model?, engine?, variant? (or effort?), background?, isolation?, fork?, bare? }` runs in the foreground by default.

`subagent_type` aliases `agent`.

The tool's description names a bounded catalog, sent on every request: the first `subagentCatalog` sub-agents (default 6; `general` and `explore` first, then the installed ones by name), one line each cut to 80 characters, then `+N more: agent "?" lists them`.

`agent: "?"` runs nothing and answers every name with its whole description; an unknown name is refused with the available names.

So installing many agents does not grow every request, and an agent's prompt only reaches the child that runs it.

`subagentCatalog: 0` names none (only the count).

The catalog exists only where `task` is offered (`subagents`, balanced and full), so minimalist pays nothing.

Use `task_id` to continue the same saved conversation after completion, cancellation or restart.

An active child cannot be resumed, and another parent cannot resume it.

`model` may use `model#variant`; a conflicting explicit variant is refused.

To set a child's reasoning effort, pass `variant` (alias `effort`), e.g. `model: "gpt-6.2-astra", effort: "xhigh"`; `mendcode models <provider> --verbose` lists a model's efforts, and an unknown one is refused naming the valid ones.

An explicit model starts a fresh model choice; resuming without an override keeps the child's choice.

So `task_id` with `model` moves a child to another model with its whole history: after a provider's usage limit, or to finish on a cheaper one; later resumes stay on it.

Agent model/effort and the `subagent` role supply defaults.

A Claude model on the user's Claude login (Opus, Sonnet, Haiku through Claude Code) is delegated to with `engine: "claude"` and its exact id; asked without it, the refusal says so, so the model does not settle for another provider's copy of the same model.

### Choose the sub-agent model

 A task's model is, in order: its own `model`, the agent profile's `model`, the `subagent` role
(`/model roles`), then the session's model.

With `cheap_subagents` (balanced and full; `/tier cheap_subagents off`
turns it off) and no `subagent` role, a session on a large model (Opus, Fable, Sol, Pro, Ultra, Max) delegates to the
same provider's mid tier instead: the ChatGPT subscription's Luna, a key provider's Sonnet, mini or Flash (else Haiku,
lite or nano).

A session already on a mid or small model, or a provider with nothing cheaper, keeps its own.

Claude
Code's own Agent tool gets the same rule through `CLAUDE_CODE_SUBAGENT_MODEL`: the `subagent` role when it is a Claude
Code model (`claude-haiku` → `haiku`), else `sonnet` under an Opus or Fable session, set when its process starts and
never over a value the daemon's environment already has. pi's subagent extension inherits the session model unless an
agent names one; minimalist does the same here.

Children inherit the caller's effective permission, lowered by their profile's cap.

Their tools follow the profile's allow/deny lists and exclude main-only controls: no `advisor`, no `workflow_*` tools, no `loop` or `threads`, on every engine.

A child on Claude Code, Codex or an ACP agent is lent the same reduced set of MendCode's tools, and Claude Code's own sub-agents are refused them, except that they can list, read and search your other chats with the approvals of the chat they work for.

A child gets `task` (or, on another engine, the thread bridge) only while its depth is below `subagentDepth`, so with the default `subagentDepth` of 1 it never starts sub-agents of its own; a workflow's agent only when the limit is above 1.

Daemon admission limits come from `settings.set`:

| Setting | Default | Control |
|---|---|---|
| `subagentDepth` | 1 | 0 disables |
| `subagentMaxChildren` | 4 | `/settings` → Subagents → `at once` |
| `subagentMaxDescendants` | 16 | `/settings` → Subagents → `whole tree` |
| `unattendedApprovalTimeout` | 10 | `settings.set` only; minutes an approval or question of a top-level session nobody has open (a bot, an ACP agent, an HTTP client's chat) waits before it is rejected with a reason, so the turn ends; a chat you typed in, or have open in a terminal or paired phone, keeps waiting, and so does a device synced with a run token that has the hub's chat open (it tells the hub with `attend`; see [sync](sync.md)); 0 waits for ever |
| `subagentApprovalTimeout` | 10 | `settings.set` only; minutes a background sub-agent's approval waits before it is rejected as timed out (0 waits for ever) |

`/settings` offers presets for the two concurrency limits. The limit error names the current number and the row to change. With `settings.set`, choose 1 to 64 direct children, 1 to 256 descendants and depth 0 to 16. Both timeouts take 0 to 1,440 minutes.

Counts include only queued, running and approval-waiting children, so a finished task frees capacity.

Restart marks unfinished children interrupted. After an orderly stop, [restart recovery](automation.md#resume-after-a-daemon-restart) can start a follow-up turn to continue the work. It does not replay the original prompt.

A child works in its parent's directory unless the parent asks for isolation (below): there is no automatic worktree per sub-agent (the `worktree` tool is the main session's, and a child session cannot change worktree), and no scratch folder per session (`/scratch` is one private note per project, 8,000 characters, that never reaches a model).

A conversation tree can start at most 256 children between two messages you write in its main chat, finished ones included (`subagent accumulated-spawn limit reached`; continue an existing `task_id`, or write in the chat). It stops agents that go on starting others by themselves.

### Worktree isolation

**Worktree isolation** (full tier, feature `task_worktree`; `/tier task_worktree off` removes it).

`task` (and `task.run`) takes `isolation: "worktree"`: a new child gets a detached git worktree of its parent checkout's `HEAD` under the daemon data directory (`tasks/worktrees/<id>`), at the same subfolder the parent works in, and its session lives there, so its edits never touch the checkout.

Uncommitted changes of the checkout are not in it.

Agents and their trust still come from the parent's project.

When a generation ends, whatever it changed is committed on `mend/task-<id>` (the same commit-and-measure step a script workflow's worktree agent gets) before the task counts as ended, and its result ends with one line for the parent: `[worktree] <path> · branch mend/task-<id> @ <commit> · N files +I -D · not merged; review: git diff <base> mend/task-<id>`.

`task.list` carries it as `worktree { path, base, branch, commit, files, insertions, deletions, changed }`.

If Git could not commit the changes, the result says so. Inspect the worktree at the reported path before removing it. Do not assume a branch holds the edits.

Nothing is merged into the checkout for you. Review and merge or cherry-pick the branch yourself, then use `git worktree remove <path>` when finished. Unused task worktrees also qualify for [automatic cleanup](worktrees.md#is-my-code-safe-when-a-worktree-is-cleaned).

Resuming the child (`task_id`) keeps its worktree, and every generation adds its commit to the branch.

Refused without a git checkout with a commit, in plan mode, in safe mode, and outside the tier; the argument is in the `task` schema only while the feature is on, so balanced pays nothing for it.

### Forked sub-agents

**Fork** (feature `task_fork`, full tier, opt-in: `/tier task_fork on`; off with every tier until then).

`task` (and `task.run`) takes `fork: true`: a new child starts from the parent's conversation instead of a fresh context, as Codex's `preserve_fork_prefix` does.

Its first request is the parent's latest main request, byte for byte (the same system prompt, tool list, model, effort, parameters and messages, old tool outputs pruned as they were sent, under the same prompt-cache key), plus one user message: a short note that the conversation above is the parent's and that the task below is the child's own, then the agent's instructions when `agent` names one, then `prompt`.

So the provider reads that whole prefix from its cache and the prompt only needs the task.

The child keeps its own permission, depth and admission limits, and its agent's tool lists; the parent's main-agent tools (`question`, `plan_submit`, `sidebar` and the rest) stay in the list so the prefix matches, and fail with `unknown tool` if called.

Later calls of the child keep the parent's system prompt, tools and key, while its own messages grow behind the inherited ones.

The task's answer starts with `context: forked`.

A fork needs the parent's latest main request on record and the same model, because a cache is read only by the model that wrote it.

Otherwise the child runs fresh and the answer starts with `context: fresh (fork unavailable: <why>)`: another `model`, a `variant`, another `engine`, `isolation: "worktree"` (the child works elsewhere), a resumed `task_id`, no main request on record (a daemon restart, plan mode, a compound session) or a parent history changed since that request.

A child whose fork is decided only when its turn starts (the daemon's task registry) can still run fresh if the parent compacted in between.

Its session runs on the parent's model whatever the `subagent` role says, so its compaction and record name the model it really used; `task.list` marks it `fork: true`.

The inherited prefix is kept in memory: after a restart, a resumed fork child runs with its own system prompt and tools on its saved history, and a compaction of the child ends it.

The trade-off: a fork carries the parent's whole context, so every one of its calls reads that context again, cached or not.

Cached input costs less (on OpenAI about a tenth) but still counts against the context window and the per-call read; a long child of a big parent pays the parent's size on every step, where a fresh child pays only its own.

Fork when the task needs what the parent already read or decided; start fresh for independent work.

Measured live on 2026-10-18 with chatgpt/gpt-6-luna (effort low), parent reading two files and then delegating the same task (list the lines of `child-tasks.ts` that use one set), twice each: the fork's first and only call read 22,400 tokens from the cache and 188 uncached, and answered from context; the fresh child's first call read 13,667 uncached (its own system prompt and tools) and 0 cached, then grepped the file and needed a second call (13,568 cached, about 605 uncached).

Per call the fork read more (22,588 against 13,667 and 14,175), in total it sent 188 uncached tokens against about 14,270.

### Bare sub-agents

**Bare** (feature `task_bare`, balanced and full, opt-in: `/tier task_bare on`; until then the argument is not in the `task` schema, so it costs no request anything).

A fresh child does not see the parent's conversation, but it still works in the same folder and gets everything that folder brings: the project's `AGENTS.md`/`CLAUDE.md`, your global `AGENTS.md`, your memories and the skills list. `bare: true` leaves all of that out, so the child sees MendCode's base prompt and its prompt and nothing else: a second opinion that your conventions do not steer.

| | conversation | instruction files | memories | skills |
|---|---|---|---|---|
| `fork: true` | the parent's | yes | yes | yes |
| fresh (default) | none | yes | yes | yes |
| `bare: true` | none | none | none | none |

- "Instruction files" includes the nearby `AGENTS.md` a read below the project brings in; a bare child reads the file without it.
- No agent profile either: a `general.md` of yours or the project's adds nothing to a bare child's prompt, and naming an `agent` with `bare` is refused.
- It runs on MendCode's own engine, Claude Code and Codex; a model on pi, OpenCode, Cursor or an ACP agent is refused, since those would still load their own instructions and skills. On Claude Code the child loads no `CLAUDE.md` of any level, no auto memory and only your own settings (the PR reviewer's limits), and runs none of your hooks (`disableAllHooks`), so a hook that adds context cannot steer it. A PR review keeps your hooks.
- From Claude Code or Codex, `mcp__mendcode_threads__delegate_task` takes `bare: true` too (full tier, `thread_mcp`).
- `bare` is for a new task; resuming one keeps its choice (and a bare task gets its limits again after a daemon restart). `fork` and `bare` together are refused.
- The model is told to use it only when you ask for a clean or unbiased agent: say so ("ask a clean agent whether this layout reads well") and attach the files or images it should judge; its prompt is then your question and those, not a summary of this chat.

### Tool limits and children

A child never holds a tool its parent's turn could not call. When the turn has tool limits (a device's prompt on the hub, `mendcode run --tools/--exclude-tools/--offline`), `task` stays offered and every child inherits them each time it starts or resumes, nested children and forks included; the next start replaces them with the limits of that parent turn, so a child resumed by a prompt without limits has none. A child on another engine (Claude Code, Codex, pi, ACP, OpenCode, Cursor) is refused while limits hold, because those engines run their own tools: the error names the model and the reason. A tool allow-list (`--tools`) that does not name `task`, or an exclusion of `task`, leaves the turn without sub-agents, and the capability line says so in one sentence. See [what a device's turn starts](remote.md#what-a-peers-turn-starts).

A `task.run` a remote client sends starts the child under that client's limits even in a chat whose own turn has none, and only your own prompts free a limited child on resume; a limited child keeps its limits if a client clears its run limits, and a fork of one holds them (see [Remote access](remote.md#what-a-peers-turn-starts)).

### External engines

Full tier also accepts `engine: native|claude|codex|pi|acp:<name>` on `task` / `task.run` for a configured model on that engine.

External child engines refuse agent tool/path restrictions they cannot enforce.

The opt-in [thread MCP bridge](thread-mcp.md) offers `delegate_task` inside Claude/Codex processes, with the same task registry and caps.

### Inspect tasks and navigate children

`background: true` returns the id immediately.

`/tasks` opens the current parent's child list, one short row each (`state · description`); the selected child's panel adds, each only when known, what it ran on (`Model`), what it spent over all its runs (`Usage`: `48.2K in · 1,204 out · $0.04`, tokens read fresh and cached, tokens written, and the cost when every call had a price), the files its edit tools wrote (`Files`, the first 20) and, for an isolated child, its `Worktree` and `Branch`, then the result.

`task.list` carries the counts as `stats { input, output, costMicros?, files }`, written when a generation ends.

| Key | Does |
|---|---|
| ↑↓ | selects |
| Enter | opens the actual child chat |
| `x` | cancels |
| `b` | detaches |
| `w` | waits briefly |
| PgUp/PgDn | scrolls the saved result |
| `r` | refreshes |
| Esc | returns |

Ctrl+X Down opens the first child (or first sibling from a child).

### Esc and sub-agents

Esc Esc stops only the parent's turn. Its sub-agents keep running: a foreground child goes on in the background and wakes the parent when it ends, as `b` would. When any still run, the notice reads `interrupted · sub-agents keep running · esc stops them`.

A third Esc within 5 seconds stops every running sub-agent of the session: its children and, on Claude Code, its background agents. Background shell commands keep running; `/ps` stops those.

`turn.cancel` carries this as `spareAgents: true`; without it (a workflow, a loop, an older terminal) the turn's foreground children stop with it. A child detached with `b` is never stopped by its parent's cancel.

In a child with an empty prompt, Right/Left cycles siblings in v1 ID order and Up returns to the parent; a nonempty draft keeps normal cursor/history keys.

### Live task tree

While the open session has sub-agents, the chat shows them live as a tree hanging from the working line: one row each with what it was asked, `await` (the session waits for it) or `async` (it runs on its own while the session goes on; not a background command), what it is doing now (the tool in flight, `thinking`, `needs you: …`, `queued`, `paused`) and how long it has run.

The agent's name is a column only when the rows differ in it.

Rows have no spinner of their own, so they never read as more working lines, and they stop short of the session pet, which stands on the prompt beside them.

While the session rests and its sub-agents still work, a head line takes the working line's place: `Agents  2 running · 1 needs you`, with the key that opens one (`ctrl+x ↓`).

One that ends stays 3 seconds with its outcome (`done`, `failed`, `cancelled`, `interrupted`) and the time it took, then leaves the tree: it lists what still runs or waits, and goes away when nothing does. The finished child stays reachable from its row in the chat and from `/tasks`.

### Finished row in the chat

When a background child ends, its parent's chat gets one row at that moment, in time order among the tool calls: `✓ Task Audit the settings page  GPT-6.1-Sol  Found two unused exports…  1m 12s`.

- The mark says how it ended: `✓` done, `✗` failed, `!` stalled, `×` stopped. A failed or stalled child shows why instead of its answer.
- A child the parent wrote to again ends once per generation, and each later generation gets its own row (`run 2`).
- The `full` tier adds the engine to the model; `minimal` draws its tool row's form, `◆ Task Audit the settings page ✓ · 1m 12s`, with the reason when one failed or stalled.
- A click on the row opens the child, as its row in the tree does.

The row is drawn from the daemon's notice to the parent, which is kept in the session's log, so it is the same when the session is opened again. The notice itself is for the model and is never shown as a message; its toast says `Sub-agent done: <title>`.

Sub-agents and background commands share seven rows, then `+N more · /tasks` (or `/ps` when commands are left out). When both lists are long, sub-agents keep four rows and commands three; a short list gives its rows to the other. The sub-agent open in the chat always keeps its row. Under 60 columns the mode is dropped.

The tree is drawn by the terminal from `task.list` (asked again on each `task.changed` of the session) and the `session.activity` push, which carries a sub-agent's session from the moment it waits on you until it ends (that is the `needs you` the row shows); a view can restyle it as the `bar` slot's `agents` variant.

A click on a row opens that sub-agent.

So does a click on its `Task` card in the chat (`ctrl+o` still opens the card's result).

Each sub-agent has a colour of its own, the same on its card and on its row.

In the `full` tier the row (when the window is wide enough) and the `Task` card also say what the sub-agent runs on, as the daemon resolved it when it launched it: model, provider, engine, effort and `fast` (`GPT-6-Luna · openai · native · low · fast`); `minimal` and `balanced` leave it out.

`task.list` carries it as `run` on each record.

A running row also says how full that sub-agent's context is (`ctx 42%`, amber from 60 % and red from 85 % of the compaction point or the model's window; `ctx 42K` where the window is not known) in a column of its own from 60 columns; `task.list` carries it as `context { tokens, limit? }` on a running record, read from the child's last model call when the list is asked for (never stored), and a child's new call makes the terminal ask again.

Inside a child's own session (`ctrl+x ↓`, a click on its row) the strip stays: it lists the parent's sub-agents, the open one marked `▸`, and the chat is drawn inside a full border in the child's colour with `sub-agent` on its top edge, so it is never taken for the main conversation.

Under the top edge one line names the sub-agent, what it is doing, the session it belongs to and the keys back (`↑ parent · ←→ siblings`), with the top bar on or off; the strip's row of the open sub-agent is filled; and the prompt's rules and lead take the sub-agent's colour and its empty prompt reads `message <name>`.

The `minimal` tier draws only that line (no border, strip or change to the prompt).

Back in the parent everything returns as it was.

`/tree` shows the children as nodes under their parent next to the forks, with agent, model, state and the first line of the result, and the right-bar `agents` card is the same tree below the open session ([sessions.md](sessions.md#lineage-tree)).

### Background sessions

`/bg` (`/background`) persists detachment without cancelling the session and opens a fresh home in Agent View.

`/agents` adds a Background tab (`3`) for registered sessions, including completed children, approval state, saved summaries, metadata and writer presence.

Enter reopens the transcript; `a` opens pending input, PgUp/PgDn scrolls details, `r` refreshes.

Panels use the available terminal width and stack on small terminals.

### Completion notifications

Send a message in a finished child's own chat to put it back to work. It returns to the parent's list as a background task with the same id. Its new answer can wake the parent again.

Background completion, failure, cancellation and interrupted recovery create one durable owner notification per task generation.

Notifications are batched (up to 16) into a single notice per owner.

A stable queue id prevents replay after a crash between enqueue and acknowledgement.

A busy owner on the native engine reads it inside its running turn, after its next tool result (one message together with any background-shell notices that wait, in the order they happened, and without changing the turn's authority); when the turn ends first, is paused, waits on an approval, or the engine has no such point, the owner receives it at its idle boundary.

A completion the owner's model already read with `task_status` (`get` or `wait`) is not announced again.

Cancelling the owner dismisses pending notifications and suppresses late ones until the user resumes.

Child results are quoted as untrusted evidence and secrets are redacted before crossing sessions.

Each child in the notice also says what that generation ran on and for how long (`Ran: native · gpt-6.1-sol · 72s`), which the chat's finished row reads.

`subagentOwnerWake` defaults on and can be disabled in `/settings` or `settings.set`; foreground completion never creates a notice.

### Background protocol

RPCs: `session.children`, `session.background.list/register/remove`, `session.background.writer.acquire/release` and `session.agent-view.metadata.list/get/patch`.

Metadata supports title, tags, group, priority, notes, pinned and archived; null resets a field, and an empty record is removed.

Writer leases are nonexclusive last-writer presence (30 seconds by default), tied to the calling client rather than supplied identity.

The CLI renews its presence and releases on navigation or exit; expiry hides stale presence.

Mutating background/metadata operations remain local-only.

`session.agent-command.list` accepts no session for the global inbox, or `incoming: true` for a target; `session.agent-command.list-by-session` lists incoming commands.

`session.agent-command.patch` lets a subscribed target update valid lifecycle transitions and result/error fields.

Existing create/review commands retain same-project scope and target approval.

HTTP translation is a separate bridge; these are daemon protocol operations.

## Agent control: pause, resume, stop

`session.control { sessionId, action: pause | resume | stop }` controls one session (a main session or a sub-agent's child session); the ack is `{ paused, cancelledTurn, cancelledChildren }`.

- **pause** never cuts a running turn. The turn finishes, then nothing new starts (queued prompts, notices, owner wakes, goal steps) until resume. Prompts sent meanwhile queue; the session reads `queued` with `paused`. The flag is in memory: a daemon restart clears it (a recovered queue is held anyway until the user acts). A paused session is never evicted from memory.
- **resume** clears the pause and any user-cancel/restart hold, starts the next queued entry and lets an active goal continue.
- **stop** cancels the running turn and every running child task under the session (nested ones included, at most 64), which holds the queue like Esc does. Resume releases it. With nothing running it is a no-op.

`session.activity` events and `session.list` rows carry `paused: true` while paused (additive field), so every client can show it.

Decisions taken on authority: the person at the terminal is the authority, so these three controls are direct. Over a remote token they are refused for read-only peers (not in the read set) and allowed for full-access peers, exactly like `turn.cancel`. Session-to-session `pause`/`stop` agent commands (`/agents pause|stop <id>`) remain approval-gated: they run only after the target session's own client accepts the request (`a` in the inbox), only inside one project, and never from a remote peer. A requesting session cannot resume the target; the user does that.

### Terminal controls

In `/agents`, on the Running or Background tab:

| Key | Does |
|---|---|
| `p` | pauses the highlighted session or resumes a paused one |
| `x` then `x` again | stops it; any other key drops the confirmation |

A paused session stays listed as `paused`, or `working · pausing` while its turn runs. The chat queue panel reads `Paused` with `/unpause to continue`.

`/pause [id]`, `/unpause [id]` and `/stop [id]` act on the current session or an exact id. The CLI uses `session pause|resume|stop <id>` with a `--json` envelope.

Frames of the page are unchanged apart from the extra hint and label.

## `@agent` mentions (C7)

1. Type `@` in the prompt. Usable sub-agents (not primary, trusted, visible, enabled) appear above files, tagged `agent`.
2. Include `@name` for a project sub-agent. The model receives an `<agent-mention>` note telling it to use the `task` tool with `agent: "name"`; the transcript keeps your text as typed.

- `@name` for anything else stays unchanged.
- At most four mentions count.
- A broken agent file never blocks the prompt.

The daemon does this for every client only while sub-agents are on (`subagents`: balanced and full). Minimalist has no `task` tool, so it adds no note.

**Addressing a child.** A prompt that *opens* with `@name message` while this session already has a child of that agent (the
newest one) goes to that child instead of the parent's model: it continues the child's own conversation (`task_id`) as a
background generation, so the parent is told when it ends like any background child, and the parent's model is not called
for it. The prompt's reply says what happened, and the terminal shows it as a toast:

- `@explore · delivered: its task resumes in the background and reports back`: the child was idle and runs now;
- `@explore · queued: its task gets it when its current step ends`: the child is still working; the message waits (up to 4
  per child, then the prompt is refused) and resumes it the moment its current generation ends. Held messages are also kept
  in `<dataDir>/agent-mentions.json` (0600): a restart interrupts the child, and the restarted daemon resumes it with them. If
  the resume fails, the parent gets a notice with the text.

The reply carries `mention: { agent, taskId, delivery: "delivered" | "queued" }`. A mention anywhere else in the prompt, a
name with no child yet, or `agentMentions: "delegate"` (setting; default `address`) keeps the note above.

## Prompt fragments (`prompts/*.md`): not added

A `/prompt-name` expansion of a markdown file per layer is exactly what `commands/*.md` already is (`$ARGUMENTS`, positional arguments,
`argument-hint`, nested folders as `name:space`, the same layers, `commands.list` / `commands.expand`, `/name` in the
prompt), so a second folder would be a duplicate with a different name. Put fragments in `commands/`. Profiles carry
`commands/` and `agents/`; the profile manifest needs no new field for agents (markdown, nothing to declare like
`extensions`), and `profiles.list` counts them in `contents.agents`.

Commands also accept JSON templates and agent/model/subtask attributes. `/init` guides repository instructions; `/review` opens a saved child. See [commands.md](commands.md) for execution, shell/file expansion and MCP prompts.

## `task_status`

`task_status { task_id?, action?, timeout_ms?, id?, tailChars? }` adds child inspection without changing shell/workflow calls:

- `action: list` lists up to 40 of this parent's latest children; `get` returns one child's state and result.
- `wait` waits once, default 30 seconds, capped at 300 seconds; it reports `wait_timed_out`.
- `cancel` cancels the exact child. A foreground parent cancellation also cancels its child; background children continue independently.
- `progress` answers "how far along is this sub-agent?" only when the model asks (the user asked); `task_id` may be omitted while one sub-agent runs. It reads the sub-agent's recorded thread, a MendCode child session or an engine's own sub-agent such as Claude Code's, and sends a bounded digest (its prompt, elapsed time, tool count, the last 15 steps, its todo list) to a cheap model, which answers in 3 to 5 lines: what it did, what it does now, what seems left and an estimate labelled as such (or "cannot estimate"). The model is the `summary` role's, then `small`, then the cheaper peer of the session's model; a Claude Code session with neither set uses Claude Haiku or Sonnet on the user's Claude login. The call is counted under `summary` in `/usage`. A finished or unknown sub-agent is answered from its record with no model call; with no helper model the recorded steps are shown. There is no timer and nothing is stored. Claude Code reaches it through `task_status` (`harness_tools`) or the thread bridge's `task_progress`.
- Existing `id` routes to shell tasks (`bg_…`) or workflow receipts. With neither id nor action, the tool includes children alongside shell/workflow status.

Protocol: `task.run`, `task.list`, `task.status` (`get`, `wait`, `cancel`, `detach`) and `session.detach`. Client `tasks(sessionId)` lists typed child records.

## Ported from v1, and left out

Ported: agent files with description/model/prompt/permission, primary and subagent modes, tool allow/deny, the `build`/`plan`
pair, general/explore subagents, durable resumable tasks, model/variant overrides, configurable hierarchy, background execution, layered discovery with project trust.

Left out: a separate `agent generate` command (`agent create --generate` does it) and overriding `build` or `plan` by config.
`default_agent` (setting; a project may set its own `defaultAgent`) is the primary agent a new session starts with, `build`
when unset or unknown; `temperature`, `top_p`, `steps` and `color` are agent-file fields (above).

Plan transitions support a persisted, trusted primary destination (`planExitAgent`) and honor `hidden: true`
for destination selection. See [Plan review](plan-review.md) for acceptance, apply, editing and planning-only packets.

### Granular agent permissions

An agent can use a v1 permission mapping instead of a mode cap (two-space tool keys, four-space patterns):

```yaml
permission:
  read:
    "*": allow
    "*/private/*": deny
  bash:
    "git *": ask
```

Inline JSON maps and `permission: allow|deny` also work. Rules keep their order and follow global tool/path rules;
last match wins. Existing v2 mode scalars (`plan|ask|smart|edits|full`) retain their cap meaning. Use
`permission: {"*":"ask"}` for v1's all-tools ask shorthand. To combine a mode cap with patterns, keep the mode
in `permission` and add a JSON `permissionRules: [{"permission":"read","pattern":"*/private/*","action":"deny"}]`.
Invalid actions or malformed maps report an agent-file problem and never load permissively. The daemon carries
`permissionRules` in agent reports and the native engine applies them to primary and child agents.

## Agent CLI (B66)

`agent list` prints builtins first, then custom agents with their modes, permission rules and project trust.

`--json`
uses the standard CLI envelope and includes file problems.

Listing never calls a provider.

`agent create` asks for Location (project or global), Description, permissions (Space toggles, Enter confirms), and
mode (`all|primary|subagent`).

Esc/Ctrl+C cancels before writing.

For unattended creation provide every choice:

```bash
mendcode agent create --dir /tmp/mend-data --path /tmp/mend-data \
  --description "Review diffs" --name reviewer --mode all --permissions read,grep --model chatgpt/gpt-6-luna
```

### Creation options

`--path DIR` writes `DIR/agents/<name>.md`; otherwise project scope uses `<cwd>/.mendcode/agents` and global scope uses
the daemon data directory.

A custom path is discovered only if it is an existing extension layer.

`--permissions`
(`--tools` alias) accepts v1 permission keys; unselected keys receive explicit denies.

An empty CLI value means all,
as in v1; deselecting everything in the wizard denies all listed keys.

Names default to a slug of the description;
`--name` overrides it.

Existing files, final symlinks and built-in names are refused.

Project creation does not grant
trust.

`--model` / `-m` validates `provider/model` against the catalog and saves its native model id in frontmatter.

By default creation is deterministic: the description becomes the system prompt, and the response identifies
`generation: "deterministic", callsProviders: false`; no provider is called.

### Generate the prompt with a model

`--generate` (off by default, local only) asks the model to write the identifier, a "Use this agent when..." line
and the full system prompt from the description.

The model is `--model` when given (also saved in the frontmatter),
else the main model; the call goes through the usual budget guard.

The identifier is slugified and suffixed (`-2`) if
taken or built in; `--name` overrides it.

The when-to-use text becomes `description` (examples removed, cut to 300
characters), the system prompt the body; secrets in the answer are redacted.

If there is no native engine, the
model is unavailable, the call fails or the answer is unusable, the plain template is written instead and the
response carries `fallback` (the CLI prints it as a warning on stderr).

Success reports `generation: "model",
callsProviders: true`.

### Debug an agent

`debug agent <name>` shows the trusted agent, prompt and resolved tool availability.

`--tool ID --params '{...}'`
executes a native tool with those JSON object arguments and persists a debug
session/transcript.

Explicit invocation supplies approval; global/agent/path denies, plan caps and extension hooks
still apply.

Tool errors exit 1.

Hosted tools use their existing daemon ports; `task` needs a configured model and
reports `callsProviders: true`.

Interactive questions/plan decisions are refused by headless debug.

Creation and debug
are local only and never read-only remote commands.

`--dir` / `--data-dir` selects daemon storage.

Frames: `bun scripts/render-frames.ts .agents-frames/B66 --b66 100x30 180x50`.

## Bots

A bot is an agent with an identity: a name, a shape and color, its own memory, and a place you send it to work. Bots need no switch: `/bot` is always there, and the Bots section of the sidebar, the home's Bots block and the Bots group of `/sessions` (all projects) appear once a bot exists (an agent file with a `bot:` block in your own agents folder, or a Hermes folder on this machine). With none, nothing about bots loads. To hide them for good, leave `bots` out of `sidebarSections` (`/customize` › Top & side), for example `projects,sessions`, or write `experimental.bots: false` in the settings, which also turns the `/bot` commands off (`bot.*` answers `forbidden`). An old `experimental.bots: true` stays valid and shows the section even before a bot exists.

### Quick start

Draft a bot (the form opens to confirm it; nothing is written until you choose Create), then teach it something:

```sh
# in the terminal, once
/bot new calm "A calm reviewer that checks diffs before they ship"
/bot memory calm add "Prefer short reviews with file:line references"
```

In the sidebar, press `n` on the bot or click its `+`, then choose a folder. Enter or a click on the name only opens or folds its chats. A model you pick in that chat stays for that chat only.

See [Bot display names and chats](#bot-display-names-and-chats) for the difference between the name you see and the identifier you type. From a shell:

```sh
mendcode bot list
mendcode bot show calm
mendcode bot send calm "Review the last commit"
mendcode bot read calm
```

A program that runs its own bot on another machine gets a bot token instead of a local bot file: see [bot tokens](remote.md#bot-tokens). A bot's chats are ordinary sessions, so [sessions](sessions.md) and [permissions](permissions.md) apply to them as they do to any session.

A bot is the same file as any agent, with a `bot:` block, and it lives in your own `~/.mendcode/agents/` (a bot is global, so a project's `.mendcode/agents/` file keeps working as an agent and its block is ignored, with a note under `problems`):

```markdown
---
description: A calm reviewer
mode: primary
permission: smart         # a new bot starts at smart: it edits inside the project, and asks before deleting, secrets, sudo
bot:
  shape: circle           # circle | square | diamond | triangle | hexagon (absent: made from the name)
  color: success          # a theme role: primary | secondary | accent | success | warning | error | info (not hex; absent: made from the name)
  team: Deriva            # optional: the group it is listed in, up to 40 characters on one line
  avatar: calm.png        # optional .png or .webp (at most 1 MiB, 512 px) in ~/.mendcode/bots/<name>/ or the data dir; shown where the terminal draws images
  origin: mendcode        # mendcode (the default) or the id of the connector that owns the bot
---
You review gently…
```

| command | does |
|---|---|
| `/bot` or `/bot list` | the bots, their state (working, waiting for you, idle, problem) and the folders they work in |
| `/bot new [name]` | opens the bot form with the name filled in; nothing is written until Create |
| `/bot new <name> <description>` or `/bot new -d <description>` | the model drafts the name (when you gave none), the when-to-use text and the personality, and the words "green", "red", "square"… pick the color and shape; the draft opens in the same form to confirm, and nothing is written until Create |
| `/bot open [name]` | opens the bot's page (its chats by folder, new chat in a folder, edit, memory, delete); without a name, the bot of the open chat. `o` on the bot row opens the same page |
| `/bot edit <name>` | edits the bot, including its display name, but not its identifier. A save that would break the file is refused and nothing is written |
| `/bot delete <name>` | asks first (lowercase `y` confirms, Enter does not; `m` also removes its memory folder, kept by default; Esc cancels), then removes the agent file. Its sessions and conversations are never deleted: they stay in `/sessions` as normal sessions |
| `/bot duplicate <name> <new>` | copies the file under a new name (the memory is not copied) |
| `/bot memory <name> [add\|clear] [--project] [text]` | shows, adds to or clears what the bot remembers |

All of them end in the same file, so writing it by hand is the same bot.

### Talk to a bot from the shell

`mendcode bot list` prints every bot (yours and an app's, such as Hermes), the ones at work first, with its state,
what it is on and since when, how many chats it has and in how many folders, how many are running or waiting for you, when the last
one moved, its model and its schedules. It waits for the apps the bots live in, so it says what is true now.
`mendcode bot show <name>` prints one bot's chats by folder, newest first, each with its status, age, session id (for
`mendcode attach`) and title, then the chats it has in its own app and its schedules.

`mendcode bot send <name> "text"` prints the bot's answer. It continues the newest chat in the current folder that is not running, waiting or held. If none qualifies, it starts one there. A chat made through an agent you set up by hand is never continued, since it may be with a bot of that name on another machine. `<name>` is the bot's name or id first, then the name it shows; a name that several bots show is refused with their ids.

| Option | Effect |
|---|---|
| `--new` | Always start a new chat. |
| `--async` | Return without waiting for the answer. |
| `--timeout <seconds>` | Stop waiting after this long. The bot keeps working. |

The command does not approve actions for you. If the bot needs approval, open the session the command names.

`mendcode bot read <name> [chat]` defaults to the newest chat **across folders and the bot's own app**. To read a particular answer, pass the chat id from `mendcode bot show <name>`.

- A MendCode chat is a session export in Markdown or, with `--json`, JSON.
- An app's chat returns the newest 40 messages by default. `--limit` takes 1 to 100 and applies only to these chats.

Use the identifier or display name. Matching ignores case and accents. A first word works if unambiguous. All four commands take `--json` and fail with the daemon's reason while bots are off.

A model in any chat can use them from its shell: once an app's bots were listed, a
message of yours that says "bot" or names one of them carries one line telling the model how to reach them, and no other message does.

### The bot form

`/bot new`, `/bot edit` and Edit (`e`) on a bot's page open one form.

| Field | What to enter |
|---|---|
| Identifier | An agent name. It stays fixed when editing. |
| Display name | Optional, up to 40 characters. Capitals, spaces and accents are fine. |
| Team | Optional, up to 40 characters. Type one, or press ←→ to pick a team your bots already have. Empty means no team. |
| Color and Shape | Pick one or leave `auto` to derive it from the name. |
| Face | Generated or the path of a `.png` or `.webp` that meets the avatar rules above. |
| Personality | The body of the file. With `$VISUAL` or `$EDITOR` set, use the editor row to edit it there. |
| Model | Choose from the catalog or use the session's model. When the bot sets no effort, the chat shows the model's default if known. |
| Permission | `plan`, `ask`, `smart` (default), `edits` or `full`. |

After **Model**, set **Folder** to open new chats there by default. Leave it empty for the current folder. If a paired computer is available, use ←→ on **Device** to choose it. A device needs a folder; `~` means home on that computer. An explicit folder wins, and existing chats stay where they are. If the device is offline or the folder is missing, no chat opens elsewhere.

A live face above the rows follows the name, shape and color: the generated picture (or the bot's own image) where the terminal draws images, else a small pixel-art face of half blocks (plain ASCII with the ASCII glyph setting).

Tab or ↑↓ move between rows, ←→ change a choice, Enter on a button presses it, Esc discards. A problem shows under its row; nothing is written while one is open. The bot's page also has Delete (`d`) and the form has a Delete button; both ask first as `/bot delete` does.

The form saves with `bot.save` (`create` makes the file and refuses a taken name; otherwise it rewrites that bot, keeping every frontmatter key the form has no row for and the `team` when the command does not name one, and refuses a result that would not parse as this bot). `bot.draft` answers what the model would write for a description without writing it. `bot.delete` removes the agent file in your own `agents/` folder (and with `memory` its `bots/<name>/` folder), refuses anything that is not a bot, and answers how many sessions it left alone. Run a bot in a folder with `/agent <name>` in a session of that folder: it is an ordinary session, so several folders at once are several sessions.

### Teams of bots

Bots with the same `team` share one foldable row in the sidebar. Bots without a team stay on their own above the teams.

- Inside a team, a bot named `Deriva · Motor` reads `Motor`. Everywhere else it keeps its whole name.
- The team's row says how many of its bots work, or `waiting` when one waits for you.
- A team opens by itself while one of its bots works. Fold or open it with Space, Enter or a click, and it stays as you left it until you close the terminal.
- Set the team in [the bot form](#the-bot-form) or with `team:` in the file. A value that breaks the limits is ignored, with a note under `problems`, and the bot keeps working.
- `mendcode bot list` names each bot's team, and `--json` carries it as `team`. Duplicating a bot keeps it.

A MendCode version from before teams refuses a file with `team:`, so update every install that reads the file first.

### What `bot.list` answers

`bot.list` answers `{ bots, external, problems }` at once with what is known; `refreshing` says that an app is still being asked, and `fresh: true` waits for it (`bot` with an external bot's id also reads that one's chats again). Safe mode and `experimental.bots: false` disable bot commands. Only `bot.list` can be available to a remote client; editing bots and reading `bot.activity` require a local client.

Each bot carries its identity, model, permission cap, file, a `state` and its sessions grouped by project directory (`projects`: `{ directory, state, sessions }`). A state comes from the sessions' own status, the same one `session.get` reports: `waiting` while any session waits on an approval or a question, else `working` while one runs, else `problem` while a session's last turn failed in the last 10 minutes and none of the bot's chats has had newer activity that did not fail, else `idle`.

A failure is news, not a permanent mark: a later good turn clears it at once, and after 10 minutes the bot shows `idle` even though the failed chat keeps its own `failed` status (a chat's `updatedAt` is its last conversation event, so for a failed chat it is the failure time). The terminal applies the same rule to the bot's live updates and re-reads it with each bot list.

`external` is the slot for bots that live in another app: a connector (`DaemonOptions.botConnectors`, each `{ id, list() }`) fills it, and a connector that fails is reported under `problems`. The Hermes connector is the first ([Hermes bots](#hermes-bots)); with none found the list is empty.

### Hermes bots

If a linked cloud account refuses this machine's link, check it with `hermes acp --cloud-status`. An `offline` bot has unknown activity, not an empty queue.

The home screen shows the bots that are not idle under its Agent View (see Agent View in [customize](customize.md)): a row for the bots working, one for those waiting for you and one for those in trouble.

With a [Hermes Agent](https://github.com/NousResearch/hermes-agent) on this machine, each of its profiles is a bot in the sidebar's Bots section (and in `/bot list`) from `hermes`, with its model and a working mark while one of its chats is active in Hermes. Enter or a click on one only folds and opens its chats, so looking at a bot never makes an empty MendCode session; `n` on it, or a click on the `+` that ends its row, asks for the folder of a new chat with it ([sidebar](sidebar.md#new-chat)), and the blank chat it opens is reused until you write in it. `o` opens its page (what it runs on, a new chat in another folder, and Open in the desktop app it lives in, when one started it). Edit, memory and delete stay in Hermes.

While a profile works, the sessions it has running in Hermes list under it, newest first, three at most: the title (or what started it, `telegram session`) and how long ago it last moved. When fewer than three run, the newest ones it finished there fill the rest (a dot instead of the spinner), and the bot's page (`o`) lists up to 30 of them under `In <app>` (a profile's own newest are asked for apart for the root profile, so other bots' runs never push its chats out). A title Hermes did not give reads as what the chat was asked first. These rows are read-only and are not MendCode sessions. Enter or a click on one opens a page with what is known of that session and its newest messages as Hermes gives them (what it was asked, what it answered, the tools it ran, 40 at most), read when you open it and never stored; `Esc` goes back. When Hermes does not give the messages the page keeps what the list knew and says `Messages not read` with the reason. `bot.list` carries these in each external bot's `activity` (`id`, `title`, `source`, `startedAt`, `activeAt`, 8 at most), and `bot.activity` (`origin`, `bot`, `session`, `limit` up to 100; owner only, local) reads one session's messages through the connector, secrets redacted; nothing is written to Hermes.

When that Hermes is linked to a cloud account (`hermes acp --cloud-pair`), its bots live there and the list comes from there: which bots exist, who works, on what task and since when, and their newest chats. The profiles on this disk that the account does not have stay in a group of their own, so the list shows `hermes · cloud` and `hermes · local`. A chat with a cloud bot runs in the cloud, with the bot's own memory and tools. MendCode reads the link Hermes saved (`cloud-link.json` in its home) for each request, sends its token only to the address beside it, never through a redirect, and never stores, prints or logs it. The account is asked when the list first shows, when you press `r`, open a bot's page or run `mendcode bot list`, and otherwise at most every five minutes while the list is on screen; what is known draws meanwhile. When it does not answer, its bots read `offline`: what they do is not known, so none claims to be idle. With `MENDCODE_HERMES_URL` set the link is not followed.

The bots of one app (any connector, not only Hermes) list under one foldable row, `▸ hermes · 23`: folded unless a bot works or has a chat from the last day, and those show under it (the ones at work, then the last used, eight in all), with a count of the active ones; Space, Enter or a click on the row opens all of them (kept in memory only). A chat is an ordinary MendCode session on the model `acp:hermes-<profile>`, run by the [ACP engine](acp-engine.md) as `hermes -p <profile> acp`, so the profile keeps its own memory, skills and history and its replies appear in the app too. `bot.list` groups the MendCode sessions on a bot's chat model under it in `projects`, with the same state rule as a MendCode bot's (a recent failure counts for ten minutes), and the sidebar and the bot's page list them like a MendCode bot's chats; the app's own server-side history is read only for the rows above. A chat started from the sidebar sits under its bot at once; the bot's chats stay folded or open as you left them. The permission mode and approvals are MendCode's, as for any ACP agent. The models appear in `/model` once the bots have been listed with the flag on, never before.

Where Hermes is, in this order: `MENDCODE_HERMES_URL` (with `MENDCODE_HERMES_TOKEN` for its session token, `MENDCODE_HERMES_COMMAND` and `MENDCODE_HERMES_HOME` for the program and home that serve a chat), else the headless `hermes serve` an app runs on this machine, found in the process list. That server keeps its token only in its own environment; MendCode reads it for each look and never stores or logs it. With no such server (the desktop app works against a Hermes elsewhere, or only the Hermes gateway runs here), the running gateway, or `MENDCODE_HERMES_HOME` alone, gives the program and the home folder: the profiles are read from `<home>/profiles` and the root profile, their names, descriptions and models from their `profile.yaml` and `config.yaml`, and their newest sessions and messages from each profile's `state.db`, opened read-only; chats run as above. If Hermes refuses the token (the app restarted) or does not answer before any bot was known, `bot.list` reports it under `problems` as `connector:hermes` with what to do. Once bots were listed, a refresh that fails or a Hermes no longer found keeps them, `offline` (`stale: true` with an `idle` state in `bot.list`, `stale` on the sidebar's Bots heading), and their chats keep opening until a refresh answers again. Nothing of this loads with the flag off or without a Hermes.

### Bot memory

While the flag is on, a bot's turn builds its agent prompt in this order: one line saying who it is (`You are <name>, a MendCode bot.` and its description), the personality, its skills index (a name and one line per skill the bot saved, at most 1,200 characters; see [Learning](#learning)), the memory notes, what it has been doing in the last day, the workspace overview (the sessions running or waiting right now in every folder, at most 600 characters), and last a hint saying where to look deeper and how to learn (`bot_note`, `bot_skill`, `bot_schedule`). A session on a bot runs, is routed and shows the model the bot's file names (when the catalog lists it), like any agent with a `model`. A bot has one memory for everywhere and one per project directory. They are plain text files under `<data dir>/bots/<name>/` (`memory.md` and `projects/<hash>.md`, at most 24,000 and 16,000 bytes, secrets redacted when added). While the flag is on, a turn of that bot (and only that bot) adds both to its system prompt under `# Bot memory`, marked as notes it kept rather than instructions. The files are read at each turn, so `/bot memory <name> add` applies to the next one.

Every chat with a bot shares that memory, and a new chat starts small: after the notes, a bot's turn carries one block, "What you have been doing", built from the bot's own sessions of the last 24 hours in every folder (the running chat left out), newest first, one line each: folder, title, status, age, the last 8 characters of the id and a one-line gist. The gist is the session's saved summary (the one `session.inspect` and the session list already keep); a finished session without a fresh one gets it written once in the background with the summary model the daemon already uses, so the next turn has it and the turn that found it never waits (retried at most every 10 minutes, at most 3 per turn, never for a running or waiting session). The block is capped at 4,500 characters (about 1,100 tokens); sessions past the cap are counted ("and N more"). A last line says where to look deeper. Plain chats get none of this, and with the flag off nothing is read, listed or asked for.

Going deeper is on purpose, with the `threads` tool, which a bot's turn is offered even when `experimental.thread_tools` is off (it then gets only the actions below):

| action | does |
|---|---|
| `list mine=true` | the bot's own chats in every folder, newest first, with their full ids (`query` narrows by title); `list scope=all` lists every session |
| `read`, `search` | any session of the daemon, in any folder, without the `@thread` consent prompt: an owner-chosen capability of bots only ([permissions](permissions.md#cross-session-history-consent)); a plain session keeps the consent rule |
| `notes` | the bot's saved notes of every project and everywhere that mention `text` (its newest notes without it), each marked with its folder |

The memory grows by itself. Memory review (docs/memory.md: every N turns, when idle, before compaction; the same daily cap and model call) is the only extractor: after it reviews a session that ran as a bot, the notes it found that their quote supports, and that no `never` policy or Today decline rule refuses, are also appended to the bot's files, the user scope everywhere and the project scope to that project, at most 6 per scope per review, secrets redacted, a note that restates one already there (ignoring case and punctuation, or contained in it) skipped. The files hold up to 24,000 bytes everywhere and 16,000 per project; when full, the oldest notes go (a note added by hand with `/bot memory` is refused instead). The prompt carries only the newest 2,500 characters of each; the rest is reached with `notes`. Reviews need memory generation on (`memoryGenerate`, on in the balanced and full tiers); with it off the bot still keeps what you add by hand. A project file starts with a `# <folder>` line so a search can say where a note belongs. The notes are also proposed to `/memory` as for any session; the bot's copy does not wait for that review.

### Learning

A bot can learn on its own, in the open: three tools offered to a bot's turn only (never to a plain session, and not at all with the flag off), each shown in the transcript as a short card of its own.

| tool | does | card |
|---|---|---|
| `bot_note` | keeps a one-line note in the bot's memory, for this project (default) or everywhere; secrets redacted, a repeat is skipped | "Learned" with the scope and the note |
| `bot_skill` | `create`, `update`, `list` and `read` skills: a reusable procedure the bot saves after a task that worked and is likely to repeat | "New skill" or "Skill updated" with its name and description; the steps open under it |
| `bot_schedule` | `create`, `list` and `cancel` the bot's own schedules | "Scheduled" with the trigger |

**Skills.** A bot's skill is a normal skill folder, `<data dir>/bots/<name>/skills/<skill>/SKILL.md` (`name` and `description` in the frontmatter, the procedure as the body, at most 12,000 characters, at most 40 per bot). The general skill loader never reads that folder, so no other bot and no plain session sees them: the bot's own prompt carries the index and `bot_skill read` returns one in full. Saving a skill asks you the first time per skill (the approval shows the name, when to use it and the steps); later updates of a skill you approved do not ask again. Secrets in a skill are redacted.

**Schedules.** Tell a bot "do X every day at 9" or "every Monday" and it creates a schedule. A schedule is a [loop](loops.md) the bot owns (`Loop.agent`), so the machinery is the loops one: the triggers `daily 09:00 [zone]`, `weekly mon[,thu] 09:00 [zone]` (the daily trigger on those weekdays), `every 30m`, `adaptive 30m` and `external` (fired from outside with `mendcode loop fire <id>`, the way to say "when Y happens"). Creating one always asks you, in every permission mode, showing the trigger, the folder and what a run may do. Each run is a message in a chat with that bot in the folder it was asked for (the folder of the chat that created it by default), with the bot's memory, skills and digest; runs only read and report unless the bot was asked to edit and you approved a schedule that does. `bot.list` carries each bot's `schedules` (`loopId`, `name`, `trigger`, `directory`, `state`, `nextWakeAt`, `runs`) for its page; `bot_schedule list` and `cancel` work on the bot's own only. A bot keeps at most 20.

A bot also sees every session of the daemon, not only its own: see [permissions](permissions.md#cross-session-history-consent).

Gap: the daemon's memory store (`/memory`, Dream, extraction, the graph) knows three scopes, user, project and session, and the user scope only separates areas. A bot's own scope there would need an owner column, scope filters in every listing and search, and a decision for Dream. That is a larger change, so the bot's notes are plain files beside it: they have no pending review, no graph and no Dream consolidation, and search is a text match, not ranked.

## Implementation

Ported from v1 (`agent/agent.ts`, `.mendcode/agent/*.md`) onto v2's extension layers.

| Code | Responsibility |
|---|---|
| `packages/packages/src/agents.ts` | reading and validating files |
| `packages/engine-native/src/agents.ts` and `engine.ts` | running as an agent |
| `packages/daemon/src/agents.ts` | layers, trust, the commands |
