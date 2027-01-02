# Loops

A loop runs recurring or long-running agent work. This guide explains how to choose its schedule, budget and permissions, follow its runs, and use the model and daemon commands.

A loop has an objective, a trigger (when it wakes), a budget (how it finishes) and a root session. Each wakeup is a **run**: a normal message in a session, so the session actor keeps its queue, cancel and approvals.

For the CLI side (`mendcode loop …`), see [automation.md](automation.md).

## Start with an objective

The loop runs in its own session and does not see the conversation, so say what to do on each run. Open `/loops` to create a loop with the form, or use `/loop` with a phrase or strict schedule.

`loops daemon` and `loops service …` control the shared [user daemon service](automation.md#user-daemon-service-b68).
There is no competing service per repository; persisted loop triggers remain authoritative.

## From the shell

The same loops from a terminal. `loop` and `loops` are the same command.

```sh
mendcode loop create --daily 09:00 --name "CI check" "Check CI on main and report any failure"
mendcode loop create --every 1h --goal --check "bun test" "Make the tests pass"
mendcode loop list
mendcode loop show <id>                  # objective, runs and the last journal events
mendcode loop pause|resume|run|stop|delete <id>
```

`create` takes `--every 1h` or `--daily 09:00` (local clock). Weekday and time-zone triggers are not in the shell form: write them in the `/loops` form or the trigger text above.

To start a run from cron or CI, use `loop fire`. A fire during a run waits for it, and several fires count once:

```sh
# crontab: after the nightly build fails, wake the loop with the reason
mendcode loop fire <id> --note "nightly build failed on main"
```

To prepare a loop without starting it, make a draft and activate it when it is ready:

```sh
mendcode loops draft --name "docs watch" --objective "Report stale links in docs/" --interval-ms 3600000
mendcode loops activate <id>
```

`loops tick` shows which active loops are due without running them; add `--execute` to run them. The full command list is in [automation](automation.md#commands).

## Triggers

| trigger | wakes |
|---|---|
| `manual` | never by itself (`loop.control run`) |
| `interval` `{ everyMs }` | every `everyMs` (1 min to 30 days) after the last run ended |
| `daily` `{ at, timezone?, days? }` | every day at wall-clock `HH:MM` in `timezone` (an IANA name like `Europe/Madrid`; local time when absent), or only on `days` (weekdays, 0 Sunday to 6 Saturday: the weekly form). A missed window is not caught up |
| `adaptive` `{ everyMs, minMs?, maxMs? }` | like `interval`, but the pace follows the runs (below) |
| `external` | never by itself; fired from outside with `loop.fire` (cron, CI, a script) |

Text form (`parseTrigger`): `every 30m`, `daily 09:00`, `daily 09:00 Europe/Madrid`, `weekly mon 09:00`, `weekly mon,thu 09:00 Europe/Madrid`, `adaptive 30m`, `adaptive 30m 5m..4h`, `external`, `manual`.

### Daily and time zones

With a `timezone`, the next run is computed on that zone's calendar. A day is 23 hours long when clocks go forward and 25 when they go back.

| Clock change | Run time |
|---|---|
| Time does not exist, such as 02:30 on the spring-forward day in Madrid | same offset shifted past the gap: 03:30 |
| Time happens twice, such as 02:30 when clocks go back | first occurrence |
| No `timezone` | machine's local clock, as before |

### Adaptive

An adaptive loop starts at `everyMs`. Its prompt asks the run to report `activity: idle | acted` in its checkpoint.

| Run result | Next interval |
|---|---|
| Found nothing | **doubles**, up to `maxMs` |
| Acted | **halves**, down to `minMs` |
| Reports no activity, or failed | keeps the pace |

Bounds default to a quarter and eight times `everyMs`, at least one minute and at most 30 days. They must satisfy `minMs <= everyMs <= maxMs`. The current pace is `Loop.adaptiveMs`.

### External

`loop.fire { loopId, note? }` starts a run now. The `note`, such as a CI URL or alert describing what happened, is shown to the run. The run is recorded with `trigger: "external"`.

While a run is in progress, a fire waits: several count once and the last note wins. The next run starts as soon as the loop is free.

Only active `external` loops accept a fire. Paused, blocked, stopped or finished loops refuse it (`busy`).

```bash
# from cron or CI (apps/cli):
mendcode loop fire <id>
```

## Templates

`loop.create { template }` fills whatever you leave out; what you give wins. `loop.templates` lists them. Ported from v1, with a trigger and budget added:

| id | objective | trigger | budget | mode |
|---|---|---|---|---|
| `pr-watch` | watch a PR until checks and review are resolved; ask before push/merge (every wake is a model turn; for a zero-token watch that wakes only on a change see [pr-watch](pr-watch.md)) | adaptive 15m (5m..2h) | goal (cap 100), done when "PR merged" | edits |
| `ci-repair` | investigate failing CI, focused fixes, narrow validation | every 10m | goal (cap 50), done when "all targeted checks pass" | edits |
| `research-digest` | research a topic from primary sources, keep a journal | adaptive 1h (30m..24h) | monitor | report-only |
| `repo-maintenance` | focused hygiene, no broad refactors | every 30m | monitor | edits |

v1's *gates* and *stop conditions* become `Rules:` and `Stop and report when:` lists in the objective, so every run reads them. An `objective` given with a template is added as `Specifically: …`.

## Report-only

`reportOnly` loops report but never change anything. Their sessions start in **plan mode** (the same mechanism as the independent auditor): write and execute tools are refused by the engine whatever the default permission is, and the run prompt says so. A report-only loop cannot use a worktree (it never edits).

A report-only run has no plan to submit. It is not offered `plan_submit`, `plan_review` or `plan_exit`, a plain-text report is not turned into a plan review, and it does not get plan mode's note; its note says *report-only: write the report as your answer*. A run therefore never stops at "Review plan".

## Natural language

`/loop` takes a phrase as well as the strict form, in Spanish or English. The local parser reads the common ones without a model call:

| you type | trigger |
|---|---|
| `/loop cada 5 minutos ve diciéndome` | `every 5m`, objective "ve diciéndome" |
| `/loop cada hora revisa el CI`, `every hour check CI`, `hourly …` | `every 1h` |
| `/loop cada media hora …`, `every half hour …` | `every 30m` |
| `/loop todos los días a las 9 revisa los issues`, `daily at 9am check the issues` | `daily 09:00` (`a las 9 de la noche`, `at 9:30pm` work) |
| `/loop revisa el CI cada 10 minutos` | the schedule can come anywhere |
| `/loop adaptive …`, or no schedule at all | `adaptive 10m` |

Numbers can be written out (`cada cinco minutos`, `every five minutes`). Flags go after the schedule (`/loop cada 10 minutos --goal arregla los tests until: pasan`).

A schedule the parser does not know (`cada tercer jueves`) is converted by the small model role (`loop.interpret`, one short call, listed as `loopInterpret` in [usage](usage.md)); if it cannot, the command says to use the strict form.

Seconds, or spans under 1 minute or over 30 days, are refused.

With no interval the loop is `adaptive`: it starts at 10 minutes and the runs set the pace, like `/loop` without an interval in Claude Code.

A phrase is not started at once. One line shows what will run: `loop: every 5m · full access · <objective>` with `enter start · e edit` as its hint.

| Input | Result |
|---|---|
| Enter | starts the loop |
| `e` | puts the strict form back in the prompt |
| `ask`, `smart` or `edits` | lowers the starting permission, never above the session's |
| Anything else | drops the loop |

The strict form (`/loop every 30m …`) starts at once, as before. Its confirmation names the permission too.

The loop runs in its own session and does not see the conversation, so say what to do on each run.

## Permissions and approvals

A loop remembers the session that created it (`creatorSessionId`: the one `/loop` was typed in, or the one whose agent called the `loop` tool).

| the creator is in | a report-only loop | any other loop |
|---|---|---|
| **full access** | reads any path, inside or outside the project, without asking; writing is impossible (plan mode) | starts in full access, so it asks nothing |
| **edits**, **smart** or **ask** | reads what the creator could read without asking (its project, `--add-dir` directories, external-directory grants) and the paths declared with the loop; asks about the rest | starts in the creator's mode and asks as that session would |

A loop never has more than its creator: the permission it starts with is capped by the creator's mode, and `loop.update { permission }` (the `m` key in `/loops`, one step down) cannot raise it past it. Only reads are inherited; a write outside the project always asks, whatever the creator could read.

The `loop` tool takes `reads` (absolute paths outside the project the runs will need). The creation approval lists them, so one approval covers the loop; they are saved with it (`Loop.reads`).

### Tool limits from another device

When a remote client with restricted tools creates or edits a loop, its runs inherit those limits. `/loops` shows `limited: created from` or `limited: edited from` and the client name. Editing the loop locally clears that restriction.

If the client only fires the loop or requests a run, its limits apply to that run alone. The schedule keeps its existing permissions.

### Answer a waiting run

A run that asks waits as **needs input**. The footer says `↻ 1 loop · needs input`, and `/loops` shows what it asked for (`waiting on you`).

| Key in `/loops` | Answer in the loop's session |
|---|---|
| `a` | allows once |
| `o` | allows for the loop's session |
| `x` | refuses (`request.resolve`) |
| `enter` | opens the session to answer a question or plan review |

If nobody answers in 15 minutes, the run is cancelled and ends as failed with `no answer to "…" in 15m`. The loop stays active and the next run is scheduled.

## Notices in the creator session

When a run ends, the creator session gets one short notice (`notify: "creator"`, the default for a loop with a creator):

```
[loop "Avance sesión" · run 3 continue] the other repo has 3 new commits (next 14:35Z · session ses_… · /loop open lop_…)
```

It is a transcript card (a `session.orchestration` event keyed by the loop), not a message: it starts no model turn, so a run costs the creator session no tokens and no reply, and it is one event row of about 200 bytes with no turn, queue or usage rows.

While you have not written since, the next run of the same loop replaces the card (`... · 3 runs`) instead of adding another, so unread notices cost nothing more on disk.

The model reads them only with your next message, as one line: `[loops since your last message]` with the latest notice of each loop and how many earlier runs it stands for (at most 5 loops, kept in memory).

A session without loops stores nothing extra. `/loop open <loop id>` (or a `ses_…` id) opens the loop's session, as `enter` does in `/loops`. Set `notify: "none"` on `loop.create` / `loop.update` (or in the `loop` tool) to get no notices.

## Worktree lease

`workspace: "worktree"` gives each run its own git worktree so it never collides with your edits:

1. The run gets a fresh session in a worktree under `<data dir>/loop-worktrees/<loopId>-r<n>` on branch `loop/<name>-<loopId>-r<n>`, cut from the current `HEAD`. Goal and fixed loops cut it from the branch the previous run kept, so iterating toward a goal continues; monitors start from `HEAD` every time.
2. A goal run that claims completion is verified (checks, audit) inside its worktree, because that is where the work is.
3. When the run (and its verification) ends, the lease ends: anything left uncommitted is committed to the branch, then a run that changed nothing leaves **no trace** (worktree and branch deleted); otherwise only the directory is deleted and the **branch stays** for you to review or merge (`LoopRun.worktree.state: "retained"`, with the commit count in `detail`).
4. If the worktree cannot be made (not a git checkout, no commit yet), the run fails with `worktree unavailable: …`; it never falls back to your checkout. After a daemon restart, a lease held by a dead run ends the same way.

Edits made in a worktree session do not see project memories or profile of the original directory (they are keyed by directory).

## The `loop` tool

The agent can `create`, `list` and `pause` loops of its session's project (permission `write`: it asks in `ask` and `smart` mode, like `tell`, and runs without asking in `edits` and `full`). Loops the agent creates are report-only unless it sets `reportOnly: false`.

The approval shows the schedule, budget and what a run may do, or the problems found. Resume, stop, delete and accept stay with you. Sub-agents do not get the tool.

## Commands

| command | does |
|---|---|
| `loop.create` | `template`, `reportOnly`, `workspace`, triggers above; `objective`/`trigger`/`budget` optional with a template. Also `creatorSessionId` (the session it reports to and inherits from), `permission` (capped by the creator's mode), `reads` (paths outside the project) and `notify` (`creator` or `none`) |
| `loop.update` | `{ loopId, name?, objective?, criteria?, trigger?, budget?, checks?, audit?, template?, reportOnly?, workspace?, runNow? }`: partial edit; keeps id, directory, root session, history and state, bumps `updatedAt`, recomputes the next wake for active loops and emits `loop.changed`. An explicit template supplies defaults like create. `criteria: ""`, `checks: []`, `reportOnly: false` and `workspace: "in-place"` clear those options. `runNow` only advances an active loop; disabled loops stay disabled. Running, waiting-input and verifying loops refuse edits with `busy`; retry after the run |
| `loop.templates` | `{ templates: [{ id, name, description, summary }] }` |
| `loop.interpret` | `{ text, directory? }` → `{ trigger, objective }`: the small role turns a schedule phrase into a strict-form trigger (`every 5m`, `daily 09:00`, `adaptive 10m`, `now`) and the work; one short call |
| `loop.fire` | `{ loopId, note? }` → `{ loop, queued }` |
| `loop.list`, `loop.control` | as before |
| `loop.draft` | `{ directory, name?, objective?, template?, trigger?, budget?, reportOnly? }`: paused draft, no wake or provider call. Without a template, name/objective are required; defaults are manual/monitor |
| `loop.activate` | `{ loopId, reason? }`: enable a draft on the integrated scheduler; interval/adaptive wake immediately. Idempotent for non-drafts; resume uses the existing control command |
| `loop.snapshot` | `{ loopId }` → `{ loop, children, events, scheduler }`; last 50 journal events and child tasks |
| `loop.events` | `{ loopId, limit?, before?, run? }` → `{ events, ledger }`: last 1–200 journal events (default 50), chronological, plus a ledger page capped at 100 entries. `before` and `run` filter the ledger |
| `loop.tick` | `{ directory, loopId?, limit?, execute?, reportOnly? }` → `{ results }`. Immutable dry-run by default; executing waits for the checkpoint or input state, up to 15 minutes |

Existing loop records stay valid: every new field is optional.

New lifecycle changes persist a journal bounded to 200 events with increasing sequence numbers. Drafts use `state: "paused"` plus the optional `draft` marker, so existing clients still recognize their disabled state.

Snapshots and journal reads redact secret-bearing historical text; all new B20 commands require full-access peers. Typed client helpers are `loopSnapshot` and `loopEvents`. The CLI spellings and monitor behavior are documented in [automation.md](automation.md).

## v1 comparison

Ported: adaptive triggers (v1 had the mode but no pacing; the backoff here is new), external fire (v1: `POST /loop/signal`; here a daemon command, no HTTP and no dedupe key), time zones for daily triggers, the four templates, report-only, per-run worktree leases (v1 `per-run-worktree`, with its retain/clean semantics simplified to commit-and-keep-the-branch), `maxRuns` as a safety cap.

Left out: v1's OS service for waking loops while the app is closed (the daemon wakes loops while it runs), `per-loop-worktree` (one worktree for the whole loop; goal loops chain branches instead), `validationCommands`, signal rate limits and queueing by source, `update_agent` and the v1 HTTP override endpoint (v2 uses the additive `loop.review` command).

## The /loops page

`/loops` (terminal UI) lists this project's loops with the state, the trigger and the next wake.

| Key | Does |
|---|---|
| `↑↓` | select |
| `enter` | open |
| `tab` | scope |
| `1`/`2` | tabs |
| `p` | pause or resume |
| `n` | run now |
| `a` | accept |
| `s` | stop |
| `d` | delete |
| `m` | lower permission one step: full to edits to ask |
| `esc` | back |

On a loop waiting on a tool permission, `a` allows once, `o` allows for the loop's session and `x` refuses. See [Permissions and approvals](#permissions-and-approvals).

### Create or edit a loop

- **`c` new loop** opens a form: name, objective, trigger (`←→`: manual, interval, daily, adaptive, external), the fields that trigger needs, budget (monitor, goal, fixed), report-only, worktree lease, run now. Interval, `min` and `max` take a span such as `30m`, `2h` or `1d`; daily takes `HH:MM` and an optional IANA time zone. `enter` moves to the next row and saves on the last one; the line under the form shows what will be sent, or what is missing.
- **`t` new from a template** starts the same form on a template (the daemon's `loop.templates`, else the four in this document). Rows left as `template` are not sent, so the template's trigger, budget and report-only apply; set a row to override it. The objective you type becomes the template's "Specifically" line.
- **`e` edit** prefills the form from the selected loop. Saving sends `loop.update` and preserves its id, session, history and enabled state. Checks and audit settings are carried over.
- **Report-only and worktree** are checkboxes and exclude each other: a report-only run edits nothing, so it has no worktree.
- **Adaptive** loops show the interval they are on now against their bounds (`now every 1h`, `slowest`, `fastest`), and every loop shows its last run: outcome, activity, age, run number and whether it came from the schedule or an external fire.
- **External** loops show `mendcode loop fire <id>` with their id. `y` copies it, `f` fires the loop from the page. From a shell, `mendcode loop fire <id> [--note <text>]` sends `loop.fire` and prints `started` or `queued`.


## Usage caps, runtime rubric and gate review (B44)

These are opt-in: existing loops have no token/USD cap, rubric or additional action policy. Older unrecorded runs remain unknown when caps are added. The new form rows and `loop.create` / `loop.update` accept:

- `costBudget: { maxTokens?, maxCost?, unknownCost?: "block" | "allow" }`. `maxCost` is API USD, not subscription quota. Usage sums input, output, reasoning and cache tokens from the worker **and** its independent auditors, and persists on the loop and each run. At a cap the current turn is cancelled and the loop blocks before another run. One in-flight model call may overshoot a cap before its usage arrives. A missing price blocks a USD cap unless `unknownCost: "allow"`; a turn without reported tokens blocks a token cap. Prices and missing usage are never guessed as zero. `costBudget: {}` disables caps without clearing consumption.
- `rubric: { name?, passThreshold?, criteria: [{ id, description, weight?, minScore?, evidenceRequired? }], mandatoryBlockers? }` for goal loops. The form accepts this JSON; the agent's `loop` tool also accepts the typed object, with the normal create approval. Defaults: threshold `0.85`, weight `1`, score `0` or `5`, minimum `0`. Like v1, the weighted threshold **and every criterion** must pass. Runtime evidence requirements include `checkpoint evidence`, `success checks`, `validation output`, `policy gate status`, `independent audit`, `gate:<id>`, or a text match in recorded evidence. The checkpoint's optional `evidence` row is a JSON array of concrete references; host checks preserve bounded output for rubric evaluation. Results retain score, reasons, missing evidence and mandatory blockers. `rubric: { criteria: [] }` disables it.
- `approvalPolicy: { requireApprovalFor: ["push", "merge", "deploy", "publish", "delete"] }`. A checkpoint reporting one of these actions blocks completion until the user records approval. This supplements the actor's existing **before-action** tool permissions; a reported action never authorizes execution. An empty list disables it.

`/loop now --goal --max-tokens 50000 --max-cost 2 --require-approval push,deploy <objective>` sets caps and policy; `--unknown-cost allow` is an explicit opt-in under a USD cap. The agent cannot review, accept or approve gates.

The page fills a bordered panel grid, with Budget and Gates / Rubric panels. Under 70 columns it uses one scrollable column.

`pgup` / `pgdn` scroll details and evidence; `w` prefills a waiver of the first failed quality gate, `o` prefills an action approval, and `a` prefills completion acceptance. Add a reason before submitting. Hints stay in the header.

The client sends `loop.review { loopId, action: "waive" | "accept" | "approve", run, checkpointHash, reviewer, reason, gateId?, approvalAction? }` using the latest finished run/hash.

`/loop waive <id> "<gate id>" <reason>`, `/loop approve <id> <action> <reason>` and `/loop accept <id> <reason>` use that evidence after opening `/loops`. A stale hash/run or blank reviewer/reason is refused. Each reviewed gate records actor, reason, time and checkpoint hash.

Approving a policy gate re-runs verification before completion. A waiver stays blocked until explicit acceptance or resume, so review alone never schedules more spending.

Budget/policy gates, missing inspections, changed audit workspaces and mandatory rubric blockers cannot be waived or accepted. Acceptance requires a completion proposal and a failed quality gate or prior waiver. The legacy reason-only `loop.control accept` remains available for unconfigured loops; it cannot bypass protected evidence gates. The artifact ledger is described below (B69).

Editing review rules or their evidence inputs invalidates the current claim for configured loops (`reviewInvalidatedAt`). History and reviewer evidence stay intact; a new run is required before reviewing again. A no-op save does not invalidate it.

## Evidence ledger (B69)

`b` on `/loops` opens events, artifacts and completion receipts, with the same keys and export preview as [workflows](workflows.md). `loop.events`, `loop.artifacts`, `loop.receipt`, `loop.export` accept `run`, `before` and `limit` (default 50, maximum 100; receipt default 1), plus `format: json | markdown` for export.

Events and artifacts outlive the 20-run projection: the ledger retains 50 wakeups, capped at 512 entries each, protecting the latest evidence per key during trimming. Deleting the loop removes its ledger.

Artifacts record checkpoints/evidence/hash, run memory (the checkpoint summary and next action; no generated global memories), actual token/USD usage including unknown cost, host gates and waivers, independent judgments, rubric, action approvals, worktree retention and user overrides.

Receipts are immutable revisions: a worker claim alone, a waived gate, or a manual override is never labelled verified. Old rows seed only the available snapshot (`historical: false`). Pagination/export reports retention truncation and cannot reconstruct discarded history. No background export or external service is enabled.
## On-demand metric experiments

Scheduler text edits preserve the existing due time. Workspace creation rechecks the attempt and revision before dispatch, so an intervening edit/stop/delete cannot submit the old prompt or revive a removed loop.

An unused lease is released through the existing lifecycle; cleanup failure is retained for inspection. A queue ACK still records dispatch rather than successful completion.

The optional `mendcode-autoresearch` data profile reuses loops, checks, audit, caps and receipts. `acceptExperiment` in `@mendcode/loops` accepts a numeric improvement only with passing unwaived correctness gates, finite metrics, known cost, and iteration/token/cost caps. It does not run a process or edit a checkout.

Metric, direction, checks, budget and worktree must be provided explicitly; unknown cost is never zero.

Use `workspace: "in-place"` only in a separately user-authorized isolated checkout for these experiments. Loop-managed `workspace: "worktree"` has its own commit-on-release behavior and is not selected by this profile. The profile never commits, resets or reverts automatically. Numeric evaluation is a host helper; a dedicated automated measurement tool is not activated by installing the skill.
