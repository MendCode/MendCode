# Goals

A goal is a session's standing objective: the agent keeps working on it turn after turn. Set one with `/goal <objective>`; the daemon starts each next turn itself.

Work continues until the goal is complete, blocked, over its token budget, stopped by a provider usage limit, or paused by you.

A goal is one objective in one session. A [loop](loops.md) is different: recurring work that wakes on a trigger in fresh sessions.

The daemon drives it, so a goal works in every client and every engine. The terminal only sends commands and draws the state.

## Statuses

| status | meaning | continues on its own |
|---|---|---|
| `active` | being worked on | yes |
| `paused` | the user paused it | no |
| `blocked` | the agent could not go on (the same blocker for at least 3 goal turns) | no |
| `usage_limited` | the provider's quota ran out | no |
| `budget_limited` | `tokensUsed >= tokenBudget` (terminal) | no (one wrap-up turn, then stop) |
| `complete` | the agent verified every requirement (terminal) | no |

A session has one goal at a time. A `complete` or `budget_limited` goal is replaced by a new one without asking; an unfinished one needs `replace: true`.

Replaced and cleared goals stay in the history: the newest 20 per session.

## `/goal` in the terminal

| input | does |
|---|---|
| `/goal` | summary card: objective, status, tokens, time, what to type next |
| `/goal <objective>` | sets the goal; an unfinished one in the way turns into a question (`y` replaces it, esc keeps it) |
| `/goal --budget 50k <objective>` | same, with a token budget (`50000`, `50k`, `1.5m`) |
| `/goal edit` | puts the objective in the prompt (a long one is read from its file): enter saves, esc drops the edit, ctrl+j adds a line |
| `/goal pause` | pauses |
| `/goal resume` | asks ("Resume paused goal?", also for blocked, usage-limited and stalled goals), `y` resumes |
| `/goal cancel`, `/goal off` or `/goal clear` | removes the goal (it stays in the history) |
| `/goal budget <tokens\|off>` | sets or removes the budget; raising it on a `budget_limited` goal reactivates it |

Only a bare `pause`, `resume`, `cancel`, `off`, `clear`, `edit` or `budget <n>` is a subcommand: "pause the deploy after the tests" is an objective. `resume` refuses a `budget_limited` goal (raise the budget) and a `complete` one (start another).

`/goal off` removes the objective. `/goal budget off` removes only its token limit. Use `/goal pause` instead if you want to resume the same goal. Clearing a goal does not interrupt a turn already running.

### Long objectives and secrets

An objective over 4,000 characters is saved to `<data dir>/goals/<goalId>.md`. The goal's objective becomes `Read the goal objective file at <path> before continuing.` The limit is 60,000 characters.

Pasted secrets in an objective become `‹secret:N›` markers first, like any prompt.

Edit a file-backed objective in a local terminal. A remote terminal cannot open the file for `/goal edit`.

### What you see

- **A row over the prompt**: the goal's name (the first clause of the objective), time and tokens while it works, or why it stopped, and `pause`, `edit` and `cancel` at the right. A click on it, or `/goal`, opens the whole objective in place; esc closes it. A finished goal stays until you write again.
- **Where it shows** is the `goalPlacement` setting (`/settings goalPlacement`): `above` the prompt (the default), `footer` for a short indicator there (`◎ goal 12k/50k · 4m`), or `off`. The minimal view keeps the short indicator above the prompt.
- **`◎` in the session list** before a chat's time: its goal goes on by itself, or, in amber, it stopped and waits for you.
- **Cards** in the transcript when a goal is set, completes, is blocked, reaches its budget or usage limit, or stops continuing: a line across the chat with the state in its middle and, centered under it, the objective, the time and the tokens, and the reason when there is one.
- **Buttons** on the last card of the goal in force, which follows it as it changes: `pause` or `resume`, `edit` and `cancel`. A click runs one. From the keyboard, `/goal` opens the summary with the same buttons: Tab or the arrows choose, Enter runs. A completed goal and older cards have none.
- **`goal · continuing`**: one quiet line across the chat when the goal goes on by itself. It is not repeated on its following turns until you write or a new card shows. Only the model sees the steering text.

The `resume` button resumes directly. Typing `/goal resume` asks first. A goal at its budget shows only `edit` and `cancel`. Raise or remove its budget before saving an edit or continuing.

With `footer`, the indicator can also show `◎ goal · paused`, `· blocked`, `· usage limit`, `· budget reached`, `· complete`, or `· stalled`. It shows even when the `/footer` segments or rows leave `goal` out.

## Model tools

These tools are registered on the native engine's main agent, not sub-agents, when the daemon gives it a goal port. No approval is asked.

With an unfinished goal (`/goal`), they are in the request in every tier. The agent can end the goal with `update_goal` without searching for the tool.

With no goal they stay behind `tool_search`, unless `/tier plan_tools on` lists them always ([tool discovery](tool-discovery.md#lean-catalogue-and-plan-tools-tier-defaults)).

| tool | arguments | notes |
|---|---|---|
| `get_goal` | none | JSON `{ goal: { status, objective, tokenBudget, tokensUsed, remainingTokens, timeUsedSeconds, note? } }` |
| `create_goal` | `objective`, `token_budget?` | only when the user explicitly asked for a goal; fails while an unfinished goal exists |
| `update_goal` | `status: complete \| blocked \| paused`, `note?` | `complete` only when achieved and verified; `blocked` only after the same blocker held for 3 goal turns in a row; `paused` only on the user's explicit request. It cannot resume, budget-limit or usage-limit a goal. On a budgeted goal the reply tells the agent to report the final usage ("X of Y tokens used") |

Engines without these tools (Claude Code, Codex, ACP) still work. The steering text asks the agent to end its last message with `GOAL_STATUS: complete` or `GOAL_STATUS: blocked - <why>` on its own last line.

The daemon reads that marker when the turn completes (`goals-signals.ts`). Continuation itself is plain text steering, so it needs no tools.

## How continuation is triggered

1. Every session event passes the goals service. `observe` (`packages/daemon/src/goals.ts:658`), registered in `packages/daemon/src/daemon.ts:4204`, defers to a microtask. Observers run inside `sink.append`; appending from one would make client cursors skip events.
2. `process` (`goals.ts:494`) follows the turn. `turn.started` and the first user item mark it as a goal turn and set `activeSince`. `usage.recorded` adds `input + output` tokens, excluding cache, and may flip the goal to `budget_limited`; the last agent text is kept for the marker fallback.
3. On `turn.completed | cancelled | interrupted | failed`, `onTurnEnded` (`goals.ts:444`) adds the turn's wall time and makes the decision below. If work can continue, `next` (`goals.ts:280`) renders the template.
4. `next` calls `options.steer` (`goals.ts:310`, wired at `daemon.ts:4198`), which posts to the session actor. `onSteer` (`packages/kernel/src/session-actor.ts:907`) checks whether the turn can start.
5. A steering turn is emitted as a `user_message` item with `meta { notice: true, goal: <kind> }` whose text is the label. It is never queued or stored in the queue, so undo treats it as a system notice.

| Turn-end condition | Decision |
|---|---|
| `GOAL_STATUS` marker | Ends the goal |
| Failed turn with a quota message | `usage_limited` |
| Any other failure | Retried after 5 s, then after 20 s; a third failure in a row stalls the goal |
| A cancel or an interrupt | Stalls the goal |
| Two goal turns in a row with no output (no text, no tool call) | Stalls the goal |
| Three goal turns in a row with no progress | Stalls the goal |
| 100 goal turns in a row without the user | Stalls the goal |

A stalled goal is still `active`; `stalled` says why, and no more automatic turns start.

A retry is the goal's ordinary next step: with background commands running it waits for them as after any turn, and
sub-agents keep running, so their results still start the next turn. Any turn that starts during the wait (a sub-agent's
result, the user's message) replaces the retry, and a turn that completes resets the count. When the goal stalls after the
retries, the terminal opens the resume card: `y` continues it.

`onSteer` starts the turn only when no turn runs, **nothing is queued** (queued user messages always go first), and the session is not held by a user cancel or an interrupt. Otherwise it returns false and the next turn end tries again.

Stalled goals restart when the user sends a message, or with `/goal resume`, which forces past a cancel's hold. A turn the user starts while the goal is active counts toward it too.

Both counts start over after a turn that acted, a user message, `/goal resume`, an edited objective or budget, and a new goal.

### The goal plan

Every steering message carries a `<goal_plan>` block after the template's text (or where a template puts `{{plan}}`), so the agent keeps one ordered plan for the whole goal instead of writing a fresh list each turn. The daemon keeps it with the goal (`goals.plan`, `packages/daemon/src/goal-plan.ts`), so it survives turns, compactions and restarts. It holds:

- **Steps.** The main agent's `todo` list updates the steps it names. A step it leaves out stays after the step it followed. Mark a step cancelled to remove it. Small additions to a long step can match it, but changing a word like “create” to “delete” keeps the steps separate. A sub-agent's brief and todo list stay out of the plan.
- **Your messages since the goal was set**, oldest first, one line each (a comment on an answer keeps its quote and your reply). The steering says they come before the objective and the newest wins where they conflict. Messages sent before the goal yield to it.
- **How the last goal turn ended**, and the next open step.

A goal turn advances the plan when its todo list moves forward a step that was already in it. After 3 goal turns in a row that advance none, the block tells the agent to stop side checks and do the next step. A message from you resets that count.

The block is bounded: 16 steps of 110 characters, 6 of your messages up to 1,100 characters in all, the last turn's 200 characters. Finished steps go first when it is full, then the oldest steps the agent left out; older messages are counted and stay in the transcript. It loads with the first goal, never at start-up.

### Waiting for background commands

While a command the agent started in the background still runs, the goal does not start its next turn. The next turn starts when that command ends, when it prints a line the agent watches for, when you write a message, or when `processLimits.goalWaitMinutes` has passed (default 30, a setting from 1 to 525600). The goal stays `active` during the wait. See [interactive tools](interactive-tools.md) for the background command limits.

### Progress

A goal turn makes progress when one of its tool calls succeeds with a call and a result this goal has not seen before.

The fingerprint is the call's label, its input and its result (text or blob), kept for the goal's lifetime: the newest 4,000. These turns are no progress:

- a turn that only writes text ("no progress, the gate still says STOP");
- a turn whose tool calls all fail;
- a turn that repeats a check it already ran and gets the same answer.

Work that reads new files, runs commands with new output, edits, or polls a job whose state moves counts as progress.

So does a successful call that reports neither input nor result. The Codex engine sends its file edits and MCP calls with only a title, so a repeat cannot be told from new work there.

Three goal turns in a row with no progress stall the goal, and the reason quotes the agent's last message.

A loop that changes its calls a little every time, so that each looks new, is stopped by the second bound: 100 automatic goal turns in a row with no message from the user, no resume and no edit.

`/goal resume` or a message starts both counts again. The fingerprints stay, so repeating an old check after a resume is still no progress.

These rules exist because a goal once ran 2,029 turns ten seconds apart. The agent kept answering "no progress, the quota gate says STOP" to every continuation.

Every 257 turns it re-ran the gate and rewrote its state file. Each turn had text, so the no-output rule never fired.

Replayed on that session's events, the progress rule stalls it at the third turn after the first STOP, with no stall during the ten productive turns before it.

How others stop a goal (checked in their sources, 2026-10-29):

#### Codex

**Codex** (`codex-rs/ext/goal`) marks the goal blocked after 3 automatic turns with no activity at all, or after 3 turns where command execution failed and no tool succeeded.

Text or any tool call counts as activity. Everything else is left to the continuation prompt ("classify the previous turn as progress, a verified wait or no progress"). Codex has no turn cap.

#### OpenCode 2

**OpenCode 2** (`packages/core/src/plugin/goal.ts`) calls a reviewer on the same session after every round. It returns `done`, `continue`, `blocked`, `paused` or `wait`; only `done` completes the goal.

A round with no tool call, or one whose reviewer reason repeats the previous one word for word, is a stall. After 3 stalls, the goal pauses.

Every goal also pauses after 50 rounds and after 30 minutes idle waiting on background work.

#### Pi

**Pi** has no goal feature. Its durable harness only limits turns and restarts per run.

### Usage is not a stop reason

The steering texts say the objective is newer than what the user asked earlier in the session. An earlier stop rule, usage or quota floor or narrower scope gives way to it.

They also say the provider's usage is not a reason to stop or work less unless the objective sets a limit. The agent does not check the quota to decide whether to go on.

MendCode stops the goal only when a turn actually fails on the account's limit (below).

Project instructions, extensions and the system prompt still outrank the objective. A rule there that stops work below some quota, such as an extension's `prompt.system` text or a gate tool, keeps applying until it is removed.

### Budget

When `tokensUsed >= tokenBudget` the goal becomes `budget_limited` right away. The running turn finishes.

The daemon then sends one `budget_limit` steering turn: do not start new substantive work; summarize progress and what remains. Its tokens count too.

After that nothing continues. Raise the budget with `/goal budget` to continue.

### Usage limit

A turn that fails with a provider quota message (HTTP 429 quota, `usage_limit_reached`, "usage limit" wording) sets `usage_limited`. `/goal resume` reactivates it once the quota resets.

The paused turn also gets a bar with Resume at reset, which reactivates the goal by itself at the reset ([usage-limit.md](usage-limit.md)).

### Daemon restart

The goal scheduler waits until a client opens the session to continue a previously `active` goal (`goals.opened`, `daemon.ts:5415`). Separately, [restart recovery](automation.md#resume-after-a-daemon-restart) can resume a turn that an orderly shutdown interrupted.

Several clients opening at once start one turn. The interrupted turn's time up to the stop is kept.

## Templates

The steering messages are `packages/daemon/prompts/goals/continuation.md`, `budget_limit.md` and `objective_updated.md`.

Any extension layer overrides one with `<layer dir>/goals/<kind>.md`. The last layer with the file wins: the project's `.mendcode/` folder beats its packages, which beat the user's folder.

An empty file or one over 64 KB is ignored.

| Placeholder | Value |
|---|---|
| `{{objective}}` | Objective with `<`, `>` and `&` escaped, so it cannot close its own `<objective>` tag |
| `{{tokens_used}}` | Tokens used |
| `{{token_budget}}` | Budget, or `none` without one |
| `{{remaining_tokens}}` | Remaining tokens, or `unlimited` without a budget |
| `{{time_used_seconds}}` | Time used in seconds |

Unknown names stay as written.

`objective_updated` is sent once, as the next steering turn, after the objective was edited.

## Commands

### Goal fields

| Fields | Meaning |
|---|---|
| `goalId`, `objective`, `status` | Goal identity, objective and state |
| `tokenBudget?`, `tokensUsed`, `timeUsedSeconds` | Budget and usage |
| `createdAt`, `updatedAt` | Creation and update times |
| `activeSince?` | Running turn's start, for clients |
| `stalled?` | Why an active goal is not continuing, for clients |
| `note?`, `objectiveFile?` | Additional client fields |

### Command reference

| command | result |
|---|---|
| `goal.get { sessionId, history? }` | `{ goal?, history? }` |
| `goal.set { sessionId, objective, tokenBudget?, replace? }` | `{ goal, replaced? }`; `busy` when an unfinished goal exists and `replace` is not set |
| `goal.update { sessionId, status?: active \| paused, objective?, tokenBudget?: n \| null }` | `{ goal }`; needs at least one field; `target_mismatch` with no goal; `active` is refused on `budget_limited` and `complete` goals |
| `goal.clear { sessionId }` | `{ cleared: true }` |

Changes arrive as `goal.changed { change, goal, by?, reason? }` session events.

- Changes are `created`, `edited`, `budget`, `status`, `progress`, `stalled`, `cleared`.
- `by` is `user`, `agent` or `system`.

The terminal rebuilds its goal state and cards from them, so a reopened session shows the same thing.

## Choices worth knowing

- The daemon, not the UI, continues the goal: closing the terminal does not stop it while the daemon runs, and every client sees the same state.
- `usage_limited` and `budget_limited` are separate statuses with separate ways back (`/goal resume`, `/goal budget`).
- Continuation never loops on failure: a failed turn is retried at most twice, and a third failure in a row, a cancelled or interrupted turn, or two empty turns stop it and say why.
- `blocked` and `complete` are the agent's calls (the user cannot set them by command); the templates ask for a per-requirement audit before `complete` and three turns of the same blocker before `blocked`.
- Goal turns are counted by tokens and wall time. Cache reads and writes are not tokens used.

## Storage cleanup

`storage.clean` collects orphan `<data dir>/goals/<goalId>.md` objective files, including those of sessions removed in the same pass.

Live sessions keep their current and historical objective files, including history pruned from the goals table but still owned by session events. Only regular goal files in that folder are eligible; symlinks and unrelated files are left alone.

| Result | Goal fields |
|---|---|
| `storage.report` | Optional `goalFiles`, `goalBytes`, `orphanGoalFiles` and `orphanGoalBytes` |
| Clean result | `goalFilesRemoved`; their bytes count in `bytesReclaimed` |

Dry runs report the same candidates without deleting them. `/storage` shows the category and can confirm an orphan-only clean.

## Not done

- The native engine's goal tools need `main.ts` to pass the daemon's `goals` input on to `createNativeEngine`. Without it the tools are absent and only the text marker works.
