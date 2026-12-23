# Compaction panel

Use compaction to pack a session's history and inspect its progress, memory and follow-up scratchpad.
Run `/compact` to queue a compaction behind active work, or open `/compaction` to see the latest one.

## Open and customize the panel

`/compaction` also reopens completed panels from loaded session history. In the transcript a finished compaction is one
divider, like the goal's: `── Context packed · auto · 64% → 9% · /compaction ──`. It says who started it, the context before
and at the first call after it (a share of the point the session packs at, or tokens when that point is unknown; left out until
both are known), and where to see the rest. A click on the divider, or the details key, opens the compacted memory under it. On
a narrow screen the facts give way one by one.

In `/customize` → Compaction, select `auto|minimal|cockpit|quiet`, stage progress and the scratchpad. `quiet` keeps the plain
rule with the title only; the other styles draw the divider. `auto` uses quiet for raw presentation.

The same keys (`compactionStyle`, `compactionProgress`, `compactionScratchpad`) work through extension settings and `tui.change`.

Transcript storage refuses symlinked `session-transcripts` directories on every save. Writes use exclusive random
temporary files and atomic replacement, with owner-only permissions; cleanup skips symlinks and multiply linked files.

### Choose a live panel

While memory is being written, a live panel sits above the prompt. Choose it with `compactionPanel`, or `/customize` → Compaction → Compaction panel.

| Mode | Shows |
|---|---|
| `panel` (default) | phase, stage bar, tokens before → after, elapsed |
| `stats` | context against the window or threshold, cache read/write, trend, saved, progress; only numbers the events reported |
| `arcade` | a random small game (list below) |
| `scratchpad` | the project note, editable in the panel |
| `quiet` | one line |

Under 70 columns the frame is dropped. A mode that does not fit the terminal height gives way to a smaller one.

Panels draw no spinner while the activity line shows one: a single loading indicator. The transcript keeps a one-row marker until compaction ends.

### Play an arcade game

| Key or action | Does |
|---|---|
| Tab or click | Focus the game |
| Arrows or wasd/hjkl | Move |
| Space | The game's action: start, pause, drop, fire, flap, serve or open |
| `f` | Flag a tile (Mines) |
| `r` | Restart |
| `n` | Pick another game |
| Esc/q/Tab/ctrl+c | Leave the game; close it once compaction is over |

| Game | Play |
|---|---|
| Snake | steer to the food; walls and your own body end the run |
| Breakout | move the paddle, space launches; three balls |
| 2048 | slide and merge equal tiles |
| Blocks | falling four-cell pieces: ←→ move, ↑ turns, ↓ drops a row, space drops to the floor; full rows clear |
| Mines | arrows move, space opens, `f` flags; the first tile is never a mine |
| Pong | ↑↓ move your paddle against the computer, first to seven |
| Cycles | light cycles against the computer: turn to stay clear of walls and trails; rounds won in a row |
| Glide | space or ↑ flaps through the gaps in the walls |
| Stars | ←→ move your ship, space fires at the marching formation; three ships |
| Crossing | arrows cross lanes of traffic to the top kerb; three knocks |

Esc during a compaction gives the keys back to the prompt but the game stays, paused, also after the compaction ends; Tab focuses it again and Esc closes it. Turn this off with `compactionArcadeStay` (`/customize` → Compaction → Keep arcade game).

The prompt gets no key while the game has focus. Clicks outside the panel and the mouse wheel do not pause the game or take its keys; only Esc/q/Tab/ctrl+c do. Games advance only while focused, one step per 125 ms of play time whatever the frame timing (one step per move key with reduced motion). Breakout and Pong take half steps every 62.5 ms at the same pace, with frames of their own, so the ball glides half a cell (Pong: a pixel, drawn as its whole cell) at a time instead of jumping; a game waiting for its first move, paused or over keeps no frame timer, and time spent unfocused or paused is never played back. A field wider than the terminal gives way to the compaction panel until it fits again. Snake, Pong, Cycles and Glide draw square half-block pixels, two per character row. Each game keeps its best score for the run of the terminal.

A game that has focus when compaction ends stays above the prompt, still running and with its score, with "compaction done · esc to close" in its frame, until Esc/q/Tab/ctrl+c closes it. A game without focus is dropped when compaction ends; the next compaction picks a new one.

### Navigate and edit the scratchpad

| Key | Does |
|---|---|
| `m` or Enter | Fold or open memory |
| Arrows | Scroll memory |
| `[`/`]` | Select an older/newer compaction |
| Esc | Return |
| `e` | Focus the scratchpad while packing |

Type directly in the scratchpad. Enter adds a newline, arrows and editor bindings move the cursor, Ctrl+_ undoes, Ctrl+Y redoes, and bracketed paste preserves lines. Changes autosave; Esc or Ctrl+C leaves editing.

Long drafts wrap with a small scrollbar. Compact terminals use one bordered column; wider terminals have progress beside memory and a full-width scratchpad below. Hints stay in the page header.

### Follow-up delivery

`session.compaction.set` targets the active session/turn and saves up to 8,000 characters. `compaction.updated` persists reason, state, follow-up and queued identity for replay.

Only a native engine history replacement confirms `packed`. The daemon then queues the latest non-empty follow-up once, ahead of waiting work, and executes it as a regular turn.

- Skipped, failed, cancelled or interrupted compactions retain their draft without sending it.
- Completed panels are read-only; remote read-only clients cannot change scratchpads.
- Pasted secrets use the same capture/redaction boundary as regular prompts.

### Engine progress

The native engine installs a checkpoint plus a bounded recent tail. Progress reports the method, retained turns and estimated tokens; opaque provider items never appear in events or frames.

Other engines' no-op compaction reports `skipped`. Older histories without lifecycle events remain viewable with their recorded summary/status.

Arcade, stars, snake and blocks await the B59 restoration decision.

## Summary template and resume (v1 behavior)

A portable compaction asks for the v1 sectioned summary in `prompts/compaction.md`. You can replace it per project through the `compaction` prompt.

The summary sections are:

- Goal, Current User Intent and Request Trace.
- Resume Anchor / Active Work, Blocked / Needs User and Confirmed Done.
- Key Decisions, Optional Follow-ups and Critical Context.
- Commands / Evidence, Session State Snapshot, Transcript Reference and Relevant Files.

### Evidence sent to the summarizer

Beside the history, the engine gives the summarizer evidence blocks built locally from the session:

- Latest real user request, verbatim and capped, plus a language hint.
- Image attachments: names, sizes and nearby text.
- Latest assistant phase: unfinished tools mean the request is not done.
- Snapshot of the retained tail and the current `todo` list.
- Recent commands and outputs, and `task` subagent outputs.
- Compaction reason and a link to the full transcript.

A second compaction updates the first summary instead of starting over.

### Validation and resume safeguards

- Replies that print tool calls are rejected; a local rescue summary is written from the evidence instead. The same
  rescue is used, without any provider call, when the summarization prompt would not fit the model's input window.
  Replies with all required headings lose any preface; other formats (custom prompts) are kept as written. An empty
  reply installs nothing. A request that repeats the session's last call is first given one retry as the compaction's own request
  ([the summary request](#the-summary-request-and-the-prompt-cache)).
- The installed summary message ends with an engine-written anchor (not model-written): the latest real user request
  when the retained tail does not carry it, and the open TODOs. A weak summary therefore cannot lose the request, its
  constraints or the active work. Next comes a short "How To Resume" note: continue unfinished work, optional
  follow-ups are not instructions, answer in the user's language. Native checkpoints carry neither (the opaque
  state and the tail hold the context).
- Up to ten of the newest images from the compacted turns (20 MB at most, none already in the tail) stay attached to
  the summary message.
- The transcript is written to `session-transcripts/<session>-g<generation>.md` in the daemon data directory (owner
  only, secrets redacted, 4 MiB per file, 128 MiB and 30 days overall) and referenced in the prompt; it is evidence
  for the model, read through the normal `read` permissions.
- Not ported: v1's `summary.ts` (per-session file additions/deletions from snapshots; it is not part of compaction, see [changes](changes.md));
  the v1 background-task registry block (v2 has no such registry: the `task` outputs in history are used).

## Engine configuration

`settings.set { patch: { compaction: { ... } } }` persists the v1 field names.

`settings.get` reads them; `null` resets the whole object.

Typed clients expose
`compactionConfig()` and `setCompactionConfig(config | null)`.

| Field | Default / behavior |
| --- | --- |
| `mode` | `ahead`; `classic` writes the summary at the compaction point, as before; `off` disables automatic checks and the compaction while idle, while `/compact` still works. See [Compaction ahead](#compaction-ahead) |
| `auto` | `true`; `false` is the older spelling of `mode: off` and wins over `mode` |
| `ahead_start` | `90` (`80` for Claude Code when unset); percent of the compaction point where the background summary starts (50–99) |
| `ahead_swap` | `100`; percent of the compaction point where a ready summary replaces the history (51–100) |
| `ahead_idle` | `true`; a ready summary is installed as soon as the session is idle; `false` waits for `ahead_swap` |
| `ahead_max_turns` | `20`; turns after the summary started before an unused one is dropped (1–200) |
| `prune` | `true`; prune old successful tool outputs only once the context has reached 80 % of the compaction threshold (before that a prune saves nothing and costs an uncached re-read of everything after the first pruned result), and only when it saves over 20k tokens; the set a turn prunes is fixed by its first request (a context that crosses 80 % in the middle of a turn, or a prompt or notice that joins it, prunes nothing more until the next turn, unless the context is within 5 % of the compaction point); protect 40k tool tokens, recent turns, skills and errors; original transcript stays intact. `false` never prunes |
| `tail_turns` | `2`; recent user turns with their assistant/tool results; `0` preserves none |
| `preserve_recent_tokens` | 25% of usable input, bounded to 2k–8k; `0` preserves none; oversized turns keep a safe suffix without orphan results |
| `reserved` | `min(20k, model output limit)`; subtracted from an explicit input limit for the tail budget; otherwise reserve the model output window |
| `threshold` | unset: 90 percent of the window, or earlier so `reserved` tokens stay free for the reply when the window is a shared context window (an `inputLimit` needs no reserve). Set, that percent of the input/context window: `80` compacts at 80%. A new value must be more than 0 and at most 100 (`settings.set`, `providers.set` and the agent's `mendcode_settings` refuse anything else with that rule, including provider and model overrides). Values strictly between 0 and 1 are read as fractions (`0.8` is 80%); `1` retains its historical meaning of 1%, and `100` means 100%. Saved values outside the range are clamped to 1–100 |
| `token_limit` | Absolute trigger, capped to the model input window; wins over percent |
| `strategy` | `portable`; `auto` uses native when supported; `native` refuses unsupported transports or a differing compaction role |
| `portable_mode` | `legacy`; `incremental` updates the accepted summary with new complete turns and recent intent evidence |
| `timeout_ms` | `300000`; 1000–300000; cancels provider work and rejects late results. A summary the model does not finish in time is written locally from the evidence instead, so the window never stays over its limit |
| `max_summary_tokens` | `4096` in incremental mode; configurable 512–8192 |
| `on_native_error` | `stop`; `portable` explicitly allows one portable fallback, excluding cancellation, stale state, unsupported routes and 401/403 |

Provider/model `compaction` overrides accept `threshold` and `token_limit`.

Precedence is model → provider → global.

Existing `compactAtTokens` and
`MENDCODE_COMPACT_AT_TOKENS` remain absolute global triggers.

Unknown windows
retain the 160k fallback.

Provider model metadata can supply `inputLimit` and
`outputLimit` in addition to `context`.

### What happens to trimmed tool output

Pruning shortens the copy sent to the model, not the transcript. Once the native engine trims a result, it stays trimmed across turns until the next compaction. The next check uses the size actually sent, not the original history.

The engine adds another batch only if it saves more than 20,000 additional tokens. A new image or notice does not by itself bring earlier results back or make the provider read them again.

### Where a session compacts, and how to read it

The compaction point is the first of these that is set, never above the window (a provider's `inputLimit` when it states one, else
the context window): `compaction.token_limit` on the model's entry in `providers.json`, the same on its provider's entry, the
daemon's `MENDCODE_COMPACT_AT_TOKENS`, `compactAt` of the model's [`modelContext`](#per-model-window-modelcontext), the
`compactAtTokens` setting, `compaction.token_limit`.

With none set it is a percentage
of the window: `compaction.threshold` of the model's entry, of the provider's entry, then of the `compaction` setting.

When none
states one, the point is 90% of the window or the window less `reserved` (20k, or the model's output limit when smaller), whichever
comes first: the next request still has room for its reply (Codex caps at 90%, pi keeps 16k free, opencode 20k or the output
limit).

A model whose window nobody states compacts at 160,000 tokens.

So a 500k model compacts at 450,000 with nothing set, a
128k one at 108,000, and a 500k model at 400,000 with `compactAtTokens` 400000.

The window is the session's own `/context-window`, else the model's `modelContext` window, else the model list's.

`mendcode context <sessionID>` opens with three lines that state it for one session, each number with its source (then
[how far the compaction is](#notice-before-a-compaction), and whether a [compaction while idle](#compaction-while-idle) is scheduled):

```text
model gpt-6.1-sol · context window 500,000 tokens (model list)
compacts at 450,000 tokens: 90% of the window (default; compactAtTokens not set)
context now 212,340 tokens, 45% of the compaction point (provider's count after the last call)
```

With `--json` the same is `limits`: `model`, `contextWindow` and `contextWindowSource` (`session` for a `/context-window`
override, `model-setting` for the model's `modelContext` window, `engine`, `catalog`, `unknown`), `maxContextWindow` (the most
the provider is known to serve for the model), `inputLimit`, `compactAtTokens` and `compactAtSource` (`model-override`,
`provider-override`, `environment`, `model-setting`, `compactAtTokens`, `compaction.token_limit`, `threshold`, `no-window-default`, `engine`,
`last-call`, `engine-managed`), `thresholdPercent` and `thresholdSource`, `capped`, `autoCompact`, `contextTokens` and
`contextTokensSource` (`last-call`, `estimate`).

The compaction point is the engine's own answer for the session as it stands
(current settings, model and window override), so it is right for a session that has not run since the daemon started; the
`compactAt` of a `usage.recorded` event is what held at that call and is used only when the engine has no report (`last-call`).

The tokens are the provider's count after the last recorded call; after a compaction packed the history, or before any call,
they are an estimate of the current history.

An engine that runs the whole session (Claude Code, Codex, pi, ACP) packs its own
context: `engine-managed`, with the window it reports.

`mendcode models [provider] --verbose` adds `compactAtTokens` to each model the native engine runs: where a session on it compacts
under the settings in force (its `modelContext` included), and shows `maxContextWindow` when the most the provider serves is
known and `contextSetting` (`{ window?, compactAt? }`) when the model has a `modelContext` entry.

`mendcode docs compaction` prints the saved `compactAtTokens` and `compaction` values of a running daemon.

The user sets `compactAtTokens` in `/settings`, section Behavior, row `compact at` (a preset with the arrows, or a typed count
such as `450k`, 8,000 to 2,000,000; `default` clears it).

The `compaction` fields of [Compaction ahead](#compaction-ahead) (`mode`, `ahead_*`, `tail_turns`) have rows in `/settings`,
section Compaction, and the command `mendcode compaction`; the others are set with `settings.set`.

No model tool writes either.

## Compaction ahead

With `compaction.mode` `ahead` (the default), the native engine writes the summary in the background before the compaction
point, while the session keeps working, and swaps it in at the point with no wait; Claude Code sessions do the same through a hooks
module ([Claude Code sessions](#claude-code-sessions)). `classic` writes it at the point, and the
turn waits for it; `off` compacts only on `/compact`.

1. When a call leaves the context at `ahead_start` percent of the compaction point (90 by default), the engine takes the history
   as that call sent it, with its length, and starts the summary request. It is the same request a classic compaction sends:
   the session's last request repeated with the summary prompt after it, same model, same system prompt and tools, so the
   provider reads it from its prompt cache ([The summary request and the prompt cache](#the-summary-request-and-the-prompt-cache)).
   The turn does not wait for it, and its tokens count in the session's usage like any other call.
2. The session goes on. Every message added since stays after the summary.
3. When a call reaches `ahead_swap` percent of the point (100 by default) and the summary is ready, the next compaction installs
   it without a model call: the summary replaces the messages it covered, and every later message stays verbatim. A summary still
   being written is awaited there, never written twice.
4. With `ahead_idle` on (default), a ready summary is installed as soon as the session is idle, without waiting for the point,
   so a computer that sleeps does not keep a large context for the next turn.

90 % of a 475,000-token point starts 47,500 tokens early. In measured sessions (5,290 native calls above 150k tokens) the context
grew less than that in 180 s, a slow summary's time, 97 times in 100; 95 % (23,750 tokens) did so 88 times in 100.

The summary is dropped, and the classic path runs at the point, when its history no longer starts the same (an undo, an edit or
a fork changed it: `prefix_changed`), the model or the summary prompt changed (`model_changed`, `prompt_changed`), another
compaction ran (`compacted`), more than `ahead_max_turns` turns ended since it started (`too_many_turns`), the reply was not a
summary (`failed`), the covered history does not fit one request (`too_large`), or the mode is no longer `ahead`
(`mode_changed`). At most three summaries start between two compactions. Nothing is stored before the swap: a daemon restart or
shutdown while it is written loses only that request, and the next call past the start point writes it again.

Native sub-agents with their own session prepare their own summary. Inline helpers never replace the parent's context. A fork using its parent's prefix waits for an independent request.
Workflow turns, a `compaction` role with a model or an effort of its own, and sessions that use the model's own compaction (`strategy` `native` or `auto`) compact
the classic way.

The context figure of the footer and the prompt status line adds `summary…` while it is written and `summary ready` when ready.
A summary installed while idle says "Summary written ahead, installed while idle" on its card.

Cost: when the summary is used, none beyond the classic compaction, and the turns after it start from a slightly longer
history (the messages added after the start point stay verbatim). A dropped summary costs its request.

### Claude Code sessions

With `claude_compact` on, the soft point is the original Claude Code compaction window minus its 33,000-token reserve.
The default 200k window means a 167k point. On a 200k model there is no safe extra room, so Claude Code keeps its old
window and timing. On a known 1M window, the same point gives a ceiling of 187,875 and a process window of 220,875.
For a 400k **point**, the original per-model `compactAt` window is 433k. On a 500k or 1M model the new process gets
483k, so Claude Code can pack inside a long turn near 450k. A saved window of 400k instead means a 367k point.
The meter, forecast and background summary start use the soft point, never the raised process window.

The session window takes precedence over the per-model window, then the window Claude Code reported for this model in
this session, then the catalog. When both a per-model window and a reported one are known, the lower one applies. A pinned
version (`claude-opus-5-6`, with or without a date) follows its family's `modelContext` entry (`claude/claude-opus`) until it
has one of its own, which is then taken whole. Learning a larger window does not restart a process: the extra room applies at
its next natural start. Claude Code still chooses its exact in-turn timing. When there is safe room, MendCode sends one
`/compact` after a successful turn whose last main call reached the point, before advancing the queue. It skips a turn whose
context is back under the point, background work, unsolicited replies and pending undo.

A message sent with the conversation already past the point (the model changed to one with a lower point, or a background task
held the compaction) is answered first: its process starts with a window that has room for what the conversation holds, still
inside the margin kept before the real window, and the compaction follows the turn. A process already about to compact is
started again for that. With no safe room, or after a failed `/compact`, Claude Code compacts first, as before; a process that had
the extra room is started again without it.

A failed `/compact` leaves the answer intact and suppresses more
end-of-turn requests until the context drops below the point or another compaction resets it. With automatic compaction
off, `claude_compact` off or an inherited `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, the previous behavior applies.

Claude Code writes its own summary in the background only in its interactive terminal; under `claude -p`, as MendCode runs it,
every automatic compaction stopped the turn while the summary was written (64 s at the median over 776 recorded compactions, and a
compaction came every few minutes of a long turn). With `compaction.mode` `ahead`, each Claude Code process MendCode starts loads a
small hooks module (Claude Code's [mods](https://code.claude.com/docs/en/plugins/mods/overview), which run in `claude -p`), passed
with `--plugin-dir` from `claude-ahead/` in the data folder:

1. When a main-thread request leaves the context at `ahead_start` percent of Claude Code's point (80 by default for Claude Code;
   the point uses the original window, before adding any extra room), the module asks for the summary with
   `$.model.complete({ from: { upTo } })`: the conversation as its last request sent it, up to the end of a step whose tool
   results that request already carried, read from the prompt cache, with the same compaction prompt as a native compaction (`COMPACTION.md` when present) and the session's language
   line. Same model, signed in as the session is; the turn goes on.
2. When Claude Code compacts (at its point, or on a `/compact` MendCode sends with no instructions of the user's, idle compaction
   included), a ready summary answers at once: it replaces the messages it covers, and every later message stays verbatim. One still
   being written is awaited: it started earlier than a new one would.
3. Claude Code compacts on its own, as before, when the conversation no longer starts with the messages the summary read (their
   order may differ: Claude Code reorders the results of tools that ran together), for a sub-agent's
   compaction, a `/compact` with instructions, a tail longer than half the point, a summary older than `ahead_max_turns` turns, or a
   failed request. At most three summaries start between two compactions.

The card reads as any Claude Code compaction, with a duration of a few milliseconds. MendCode starts a `claude` process per turn, so
a ready summary waits for the session's next one in `claude-ahead/ready/<session>.json` in the data folder: it is checked against the
conversation when it is taken up, emptied once a compaction used it, and removed with the session. A compaction that finds its summary
still being written waits 25 seconds for it, then lets Claude Code start its own beside it and takes the first one done (Claude Code
drops a hook after 40 seconds of its own time). Needs a known compaction window (`claude_compact` on, or
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` set); `classic` or `off` starts Claude Code without the module.

Replayed on the 776 recorded compactions (`bun benchmarks/claude-compaction-ahead.ts`; numbers only, in
`benchmarks/fixtures/claude-compaction-shapes.json`): the turn's wait went from 64.5 s at the median (p90 86.9 s, none under 3 s)
to 0 s at the median and 2.2 s at p90, 91 % under 3 s; with `ahead_start` 90, 76 % under 3 s. `bun benchmarks/claude-compaction-live.ts`
runs the same conversation through the real `claude` with and without the module and reports each compaction's duration and which
stated facts (task, decisions, files, pending work) the model still has after it (spends the account's usage).

Settings: `/settings`, section Compaction (`mode`, `ahead start`, `ahead swap`, `ahead on idle`, `ahead turns`, `kept turns`
for `tail_turns`, `on idle` for the `idle_compact` feature), `/compaction mode ahead|classic|off`, or:

```text
mendcode compaction                        the settings in force
mendcode compaction mode classic           ahead | classic | off
mendcode compaction set ahead_start 85     ahead_start, ahead_swap, ahead_idle, ahead_max_turns, tail_turns, idle
mendcode compaction reset [KEY]
```

`mendcode compaction status --json` returns the saved compaction fields and the effective `idle` switch. Without `--json`, the command also shows native defaults. The native engine starts at least one percentage point before `ahead_swap`, even if you set `ahead_start` higher.

- `ahead_idle` installs a summary already written. `idle` controls a separate [compaction while idle](#compaction-while-idle) before the prompt cache expires. Both take `on` or `off`.
- `reset idle` restores the tier's choice. `reset` without a key also clears the mode, legacy `auto`, all four `ahead_*` settings and `tail_turns`. Other settings such as `threshold` stay in place.

The summary prompt is `COMPACTION.md` when present ([prompt files](extensions.md#prompt-files): project over profiles over user),
as for every compaction; an edit to it drops a summary written with the old prompt.

### Notice before a compaction

Feature `compact_notice` (balanced and full; off in minimalist and with no tier; `/tier compact_notice on|off`).

When a model
call leaves the context at 80% of the compaction point, the transcript says so once, in one muted line:

```text
── compaction point in 20K tokens · about 2 turns (10K a turn) · /compact to pack it now
```

- **Tokens** are the compaction point minus the provider's count after that call: the same two numbers the footer's context
  meter divides.
- **Turns** are the footer forecast's own number ([layout](layout.md)): the tokens left divided by the average growth per turn
  over the last turns (at most eight; a tool loop's many calls are one turn, and a fall of more than a tenth starts the series
  again). It is said only with at least three turns to go by, and never for a context that is not growing or has more than 99
  turns of room; otherwise the line has the tokens only. `next turn` means the next one is expected to cross the point.
- **`/compact`** packs now instead of at the point. The line does not say whether that compaction would read the prompt cache:
  the terminal cannot tell (it depends on the engine having the last request on record and on it fitting the model's input,
  [the summary request](#the-summary-request-and-the-prompt-cache)).

It is said once per crossing.

A compaction arms it again, and so does a context that falls under three quarters of the
threshold without one (an engine that packed on its own, undone turns); a context that wobbles around the threshold, as when
old tool results are pruned from 80% on, does not repeat it.

A session opened above the threshold shows the line at the first
call the terminal sees.

What it is measured against is what the call itself states, as the context meter reads it:

| The call states | The line |
|---|---|
| the soft point (`compactAt`) | `compaction point in 20K tokens · … · /compact to pack it now` |
| the same, with `compaction.auto` false | `20K tokens to the compaction point · … · automatic compaction is off · /compact to pack it` |
| the engine's own window (Claude Code, Codex, pi, ACP: they pack by themselves) | `20K tokens to the model window · … · the engine compacts it by itself` |
| neither (plan mode, a sub-agent's call, an engine that reports no context) | nothing |

Nothing is said either when automatic compaction is off and the point is only the 160,000 default of a model whose window
nobody states: there is nothing to predict.

The threshold is the `compactNoticePercent` setting: a percentage of that limit from 10 to 99 (default 80), or `"off"`.

In
`/settings`, section Behavior, row `compact notice` cycles default, 50, 60, 70, 90 and off.

It replaces the `context at 81% of
the compaction threshold` toast that `Limit notices` raised at 80% and 95%; that customize key now covers provider quota only.

`mendcode context <sessionID>` prints the same estimate as its fourth line whenever a context and a limit are known, whether or
not the threshold is reached, and says where the notice stands:

```text
compaction point in 30,000 tokens · about 3 turns (10,000 a turn) · /compact to pack it now · notice at 80% (reached)
```

With `--json` it is `limits.forecast`: `limit` (`compaction` or `window`), `auto`, `tokensLeft`, `turns` and `perTurn` (absent
with fewer than three main turns since the last compaction), `noticePercent` (absent when the notice is off) and `noticeDue`.

## The summary request and the prompt cache

A compaction runs when the context is at its largest, so what its request costs depends on whether the provider reads the history
from its [prompt cache](prompt-cache.md).

It does only when the request begins with the session's last request.

A portable
compaction (`/compact`, automatic, while idle) therefore sends one of two requests (`compact` in `packages/engine-native/src/engine.ts`):

- **Shared**: the last main call's request again (tool list, hosted tools, system prompt, model, effort, parameters, the same prune
  decision, the history as that call sent it and whatever was appended since), then the summary prompt as one more user message,
  ending with `Do not call any tool: reply with the summary text only.` Everything the summary needs is in that message: the
  compaction prompt, the `/compact <instructions>` text, the evidence blocks and what a `compact.prompt` hook returns.
- **Own**: no tools, the system prompt built for the summary prompt, old tool output pruned, the model of the `compaction` role. On
  Anthropic and OpenAI it shares nothing with the cache and the whole history is read at the full input price. It is the smaller
  request.

The shared request is sent when all of these hold; otherwise the own request, as before:

| Condition | Otherwise (`cachedPrefixOff` in the item's meta, where one is reported) |
| --- | --- |
| the engine has the session's last main call on record: made since the daemon started, not a plan-mode call, no compaction since, not a compound session | not reported |
| `compaction.strategy` is not `native` (under `auto` the native checkpoint is still tried first; the portable summary that follows a refusal or an unsupported transport is shared) | not reported |
| the summariser is the main call's model: the `compaction` role resolves to exactly what `main` resolves to, or the model picked for this `/compact` is that model. A `compaction` role with its own model, effort or variant is the user's choice of another summariser and keeps its own request | not reported |
| the stored history still starts with the messages that call sent (nothing was edited, removed or snipped since) | `history-changed` |
| it fits: the last call's context (the provider's count: its request plus its reply; an estimate without one), plus what the history gained since, plus the prompt, is within the model's input limit; when only a context window is stated, the summary's `max_summary_tokens` (4,096 unset) must fit in it too | `too-large` |

With no `compaction` role set, the summariser is the session's own model, effort and variant, including a model chosen for the
session with `/model`, so the shared request applies.

The built-in `quick`, `balanced` and `deep` recipes do not bind `compaction`.

Set the role only to choose another summariser on purpose; `/models` then shows a muted line under the `compaction` row saying
it does not reuse the session's prompt cache (shown only while the role differs from what the session uses).

A `compaction` role
saved by an earlier build's recipe (gpt-6-luna on low or medium effort) is removed once on the first start, so it follows the
session again.

Elapsed time is not a condition.

After the cache has expired neither request reads anything from it, and the shared one is then
larger by the tool list and by the old tool output the own request would have pruned (nothing, far from the compaction point).

A
lifetime guessed too short would give up the whole cached read instead, and most providers state none.

### A reply that is not a summary

 The tools are in the shared request only to keep the prefix.

When the reply calls one (`tool-call`),
is empty (`empty`), prints tool calls as text (`tool-call-cosplay`), or the provider refuses the request (`error`), that card closes
as an error and the own request is sent once, in the same compaction; its reply goes through the usual checks and the local rescue
summary.

A cancellation or the `timeout_ms` deadline ends the compaction instead.

A compaction while idle is never retried: it
installs nothing.

### Does an automatic compaction fit?

The native engine packs at the end of a turn whose last call reaches the soft point. The meter and forecast still measure
that point, not the exact time of the summary. A short request can start above it. A long turn also checks before each
model call, after complete tool results. Both engines use the midpoint between the point and the smaller of the hard limit
and 125% of the point. The ceiling also leaves `reserved` plus 15,000 tokens free under the real hard limit (and any extra
summary budget above 4,096). Claude Code always needs at least its 33,000-token reserve. If the window is unknown
or the ceiling would not exceed the point, only the existing end-of-turn check applies.

With a 400k point on 500k or 1M, 410k can proceed and 450k triggers packing. With default reserves, 160k on 200k gives
165k, 180k on 200k has no extra step check, and 900k on 1M gives 950k. Native checks use provider usage plus new text,
text pastes and images, and the existing request estimate. PDF byte size is not a token count. The latest request or tool
group stays intact. Estimates never reject a request: if there is nothing to pack, packing fails (it is tried again after 3% more context, three times at most) or it saves too little,
the provider decides what fits. Another step attempt requires a call below the ceiling in both usage and estimate. The
end-of-turn check still runs. A summary written ahead can still be installed; idle compaction and `/compact` keep their own triggers.

Codex, pi and ACP agents continue to choose their own timing. For Claude Code see [Claude Code sessions](#claude-code-sessions).

By default that leaves
`reserved` (20k) or 10 % of the window, whichever is more: 20,000 tokens of a 128k or 200k window, 40,000 of 400k, 100,000 of 1M.

Measured on synthetic coding
sessions with the packaged prompt, the summary prompt is about 2,800 tokens for a conversation without tools, 7,800 to 8,600 with
tool work and todos, 10,500 with four sub-agent results and 16,600 at the caps of every evidence block; the summary's room adds
4,096 where only a window is stated.

So a working session needs about 12,000 to 15,000 free tokens (8,000 to 10,500 against a
stated input limit), before counting how far the last turn went past the point.

With the default point that fits every window
from 128k up unless the last turn went several thousand tokens past it (a point set to 95 % does not fit a 128k or 200k window);
an automatic compaction that does not fit sends its own request (`too-large`), never the local rescue summary because of this.

### What differs for the summariser

 It reads the unpruned history and the main system prompt, and under `portable_mode:
incremental` the whole history rather than only the part before the retained tail. A `prompt.system` hook for the `compaction`
role is not called (the main call's result is repeated); `context`, `chat.params` and `chat.headers` hooks see the role `main`,
since they must return what they returned for that call.

`compact.before`, `compact.prompt`, `compact.after`, `compaction.updated`
and the usage event (no `compactAt`, so it is not a main call for the meter or the idle timer) are as for the own request.

The item of a shared request carries `cachedPrefix: true` in its meta; `/compaction` then lists
`repeats the cached prefix` under the memory stage.

Whether the provider did read from the cache is in the call's usage
(`cacheRead`).

Tests: `packages/engine-native/test/idle-compaction-prefix.test.ts` (the three API shapes, byte for byte, for idle,
manual and automatic) and `shared-compaction.test.ts` (each condition, the fit boundary, the retry).

Not measured live: the cached read of a shared compaction on each provider; whether a prohibition such as `tool_choice: "none"`
can be added without changing the cached prefix (it is not sent: on some backends it is part of the prefix); whether the model
honours the no-tool instruction at 400k tokens of context.

## Compaction while idle

Feature `idle_compact`: on in the `full` tier, off in `balanced`, `minimalist` and with no tier; `/tier idle_compact on|off` switches
it in any tier (`features.idle_compact`).

Code: `packages/daemon/src/idle-compaction.ts` (the timer and its conditions),
`packages/protocol/src/idle-compaction-data.ts` (lifetimes and constants), `compactIdle` in `packages/kernel/src/session-actor.ts`,
`compact` with `idle` in `packages/engine-native/src/engine.ts`.

A provider keeps a prompt prefix for a few minutes after the last call ([prompt cache](prompt-cache.md#cache-lifetime)).

A large
session left idle past that pays the full input price for its whole context on the next message.

One compaction just before the
cache expires reads the history at the cached price one last time and leaves a small context, so the expiry stops mattering.

Nothing
is pinged to keep a cache warm: that costs without bound.

### Whether it pays

 With `C` tokens of context, an input price `p`, a cached-read price `r·p` (`r` is about 0.1 for Anthropic and
OpenAI) and a summary of `S` output tokens at price `o`: compacting now costs `C·r·p + S·o`; not compacting costs `C·p`, but only if a
message comes after the expiry.

So it pays when the chance of such a message is above `r + S·o / (C·p)`.

At 100,000 tokens with a
2,000-token summary and output five times the input price that is 0.1 + 0.1 = 20 %; at 400,000 tokens 12.5 %; at 20,000 tokens 60 %.

The
price that does not show in the sum is the detail a compaction always drops.

Hence the rule: only from 100,000 tokens (`idleCompactAtTokens`), where the
summary's own cost is small beside the re-read and a session is worth resuming.

It runs only when all of these hold; `mendcode context <sessionID>` names the first that does not:

| Condition | Otherwise (`reason`) |
| --- | --- |
| the feature is on | `feature-off` |
| `compaction.auto` is not `false` | `auto-off` |
| `compaction.strategy` is not `native` (whether the native compaction endpoint reads the prompt cache is not known) | `native-strategy` |
| the engine can be told to compact: the native engine, Claude Code (its own `/compact`) or pi; not Codex or an ACP agent | `engine-managed` |
| the session is not a sub-agent's or a workflow's own | `child-session` |
| the session's latest model call was a main call made since this daemon started (a plan-mode turn schedules nothing: its request is not one the compaction can repeat) | `no-call` |
| no compaction (automatic, manual or this one) since that call | `already-compacted` |
| the context after that call is at least `idleCompactAtTokens` (default 100,000) | `below-threshold` |
| somebody states how long the call's provider keeps a prefix | `unknown-lifetime` |
| the cache has not expired yet | `cache-expired` |
| the session is idle: no running turn, nothing queued, not paused, no pending approval or question, no running background or child task | `busy` |

It applies to every session the daemon holds, with or without a terminal attached: a session resumed tomorrow gains the most.

Claude Code driven by MendCode has no idle compaction of its own (that is its terminal's), so MendCode sends it `/compact`. Its calls
report the cache they wrote: on a subscription it writes the one-hour cache, so the compaction comes about a minute before that hour
ends, not a few minutes after the turn.

### When it runs

 The timer is set at each main model call (`usage.recorded` with `compactAt`), for the provider's lifetime counted from when
the call was sent (the event's time minus the call's duration), minus a margin of 60 s (`IDLE_COMPACT_MARGIN_MS`) that covers the
compaction's own start-up; a lifetime under two minutes fires at its half.

The lifetime follows what the provider's responses showed
([observed lifetime](prompt-cache.md#observed-lifetime)) when that differs from the documented or assumed one.

So a 5-minute cache compacts 4 minutes after the last call
was sent, and an Anthropic call written at the 1-hour lifetime (`promptCacheTtl: "1h"`, or the `wait_cache` feature;
[prompt cache](prompt-cache.md#the-anthropic-lifetime-promptcachettl)) 59 minutes after it: the lifetime is the one that call asked
for and got (`cacheTtl` on its `usage.recorded`), not the setting's value now.

A message or a turn before that cancels it, and that turn's own call sets the next one; a turn that made no model call (a
`!command`) leaves the time as it was.

It runs at most once per idle period, whether it packed, was skipped or failed.

The timer lives
in the daemon's memory and does not keep the process alive: after a daemon restart nothing is scheduled until the session's next call.

When the timer runs at or after the expiry (the machine slept), the cache is gone and nothing is compacted.

### The call

 It is the [shared request](#the-summary-request-and-the-prompt-cache), on the main call's model whatever the
`compaction` role says, and always a portable summary.

It differs from a manual or automatic compaction in one way: it is only worth
running when it reads the cache, so where they would send their own request (no call on record, a changed history, a request that
does not fit) it is skipped, and a reply that calls a tool or is empty installs nothing instead of being retried at the full price.

### What you see

 It is a compaction turn like `/compact`: a message sent while it runs waits in the queue behind it and starts when it
ends.

Its `compaction.updated` events carry `reason: "auto"` and `idle: true`, and the divider reads
`Compacted while idle, before the prompt cache expired` (`idle` where the row is narrow); `/compaction` reopens it like any other.

`mendcode context <sessionID>` adds
a line for it after the limits, and `--json` the same as `limits.idleCompaction` (`scheduled`, `at`, `reason`, `atTokens`, `provider`,
`lifetimeMinutes`, `lifetimeSource`):

```text
idle compaction at 14:32:10: chatgpt keeps the prompt cache 5m after a call (assumed)
idle compaction not scheduled: context below 100,000 tokens
```

Settings: `idleCompactAtTokens` (8,000 to 2,000,000; `/settings`, Behavior, row `idle compact`, typed or by preset like `compact at`)
and `cacheLifetimeMinutes` (`{ "<provider id>": minutes }`, 1 to 1,440, `settings.set` only), which replaces a built-in lifetime
and gives one to a provider that has none.

### Native provider state

Native is opt-in.

The Responses adapter accepts the official API and the existing
Codex subscription transport, using the same credential headers and no new auth
store. [Standalone compaction](https://developers.openai.com/api/docs/guides/compaction)
returns canonical opaque items, capped at 4 MiB.

Active and one previous generation
persist atomically with engine history.

Replay requires the same public binding,
model, effort/options, system prompt and tool contract.

Changes use the retained
local provider-neutral source instead; opaque state never goes to another model.

An empty, failed, cancelled, timed-out or stale result leaves history untouched.

Tests use local fakes only; the external native-provider canary is pending.

## `/files` and `/context-window` (C7)

`context.query` gains `files` (at most 100: `{ path, reads, edits, tokens }` for every file a read, edit, write, notebook or
patch call of a successful result left in the history, biggest first) and `contextWindowOverride`.

`/files` opens `/context` on
its new Files tab (`3`; Tab cycles Overview, Largest and Files).

`session.context-window { sessionId, tokens | null, always? }` (`/context-window 200k`, `1m`, `128000`, `reset`) gives a session its own window, 1,000 to 10,000,000 tokens.

It is stored in the daemon's small-facts
table, replaces the model's window and the provider's input limit in the compaction threshold (an absolute `token_limit` still
applies, capped by the window), and shows in `/context`.

Without an argument the command reports the current window.

A window
above the model's known maximum (`maxContextWindow`) is lowered to it and the reply says so; with no known maximum the window is
kept as asked and the reply says the provider may refuse one beyond what it serves.

### Per-model window (`modelContext`)

`/context-window 500k --always` (also `--always 500k`) makes the window permanent for the session's model: the daemon writes it
to the `modelContext` setting under the model's reference (what `mendcode models` prints, such as `chatgpt/gpt-6-astra`), through
the same validation as `settings.set`, clears this session's own window, and every session on that model, now and later, uses
it.

`/context-window reset --always` removes the model's window (a `compactAt` beside it stays).

Replies:

```text
context window: 500,000 tokens for every session on chatgpt/gpt-6-astra (saved in the modelContext setting; /context-window reset --always removes it)
context window: 872,000 tokens for every session on chatgpt/gpt-6-astra (saved in the modelContext setting; /context-window reset --always removes it) · 1,000,000 is above the most this model serves (872,000), so it was lowered to that
context window: chatgpt/gpt-6-astra is back to the model list's window for every session (modelContext window removed)
```

The setting is `modelContext: { "<provider>/<model>": { window?, compactAt? } }`, each 1,000 to 10,000,000 tokens and at least
one of the two, at most 200 models.

`window` replaces the model list's window and the provider's input limit, lowered to the
model's known maximum; `compactAt` replaces `compactAtTokens` for that model (capped by the window).

Precedence: the session's
`/context-window`, then `modelContext`, then the model list.

A client can also write it with `settings.set` (the whole map: the
patch replaces the key).

It has no `/settings` row: the page edits one value per row, while this is a map keyed by model, and
the model is known in a session, where `/context-window --always` sets it.

### Window for every model (`defaultContextWindow`)

`defaultContextWindow` (1,000 to 10,000,000 tokens) is one window for every model that has none of its own: the model list, the
provider's entry and the engine state no window for it.

It never replaces a window someone states.

Precedence, first one set
wins: the session's `/context-window`, the model's `modelContext` window, the window the model list, the provider's entry or the
engine states, `defaultContextWindow`, then nothing (the compaction point falls back to 160,000). "Global" means every session, not every model: this session only is `/context-window 450k`, every session on the model in use is its
`modelContext` window (`/context-window 450k --always`), and every model is this setting.

So "set the context window to
450k for all models" is `defaultContextWindow: 450000` (`mendcode_settings` propose, or `settings.set`), and a model whose window
should change even though the list states one needs its own `modelContext` entry (`/context-window 450k --always`).

`/context`
and `mendcode context` name the source `default-setting`.

It has no `/settings` row.

The ChatGPT subscription's catalog is MendCode's own list of the account's models ([connect](connect.md#where-each-list-comes-from)).

A model's maximum is that list's `max_context_window` when it states one, else the value OpenAI's own Codex catalog publishes (`codex-rs/models-manager/models.json`: `gpt-6-astra`
272,000 by default, 872,000 at most; Codex lets its config raise `context_window` up to `max_context_window`).

Other models have
no known maximum.

So GPT-6-Astra at 500k like GPT-6.1-Sol: in a session on it, `/context-window 500k --always`.

## The `snip` tool

Enable `/experimental snip on` to give the model a `snip` tool for dropping stale tool output without waiting for compaction. The setting is `experimental.snip`, off by default.

| Input | Result |
|---|---|
| No arguments | lists tool results in context: call id, tool, size in tokens and what the call was; at most the 40 largest, oldest first |
| `ids` | replaces those outputs by a one-line note in history sent from the next request on, and saves history so later turns keep it |

The replacement note is `[Output snipped by the assistant: <reason>; rerun the tool if it is needed again.]`.

- Results of `skill`, `tool_search` and `snip` are kept.
- Unknown or already dropped ids are reported back.
- A snipped `read` also forgets which instruction files it loaded, so they can load again.

The transcript you see is unchanged. No permission is involved because this only edits the model's own context; images produced by a tool result stay in context.

Snipping changes the prompt prefix, so the provider's prompt cache restarts from the first snipped result.

## Recall after a compaction (`auto_recall`)

Enable `/experimental auto_recall on` to recover detail a compaction summary dropped. It is native-engine only; the setting `experimental.auto_recall` is off by default.

### What comes back

After a session compaction finishes (`compaction.updated` with state `packed`), each new request is matched against the turns it packed away. These are earlier requests and answers, verbatim, from the session's own events; reverted turns and notices are excluded.

- The best three matches return right after the request as a `session_search` result, shown as "Recalled N earlier turns".
- Matching uses BM25 over words, ignoring accents, case and common English and Spanish words. A request of three words or more needs two of them in a turn.
- Results together stay within 9,000 characters. Each turn includes its number, age and a note that its files may have changed.
- A turn still in the kept tail is not repeated. A request matching nothing adds nothing.

### Cache and scope

The result is appended after the new request, never written into earlier messages. The prompt cache prefix stays unchanged; subsequent calls of the turn read the result from the cache.

Packed-away turns are read once per compaction and kept in memory until the next one. A 180,000-event session took about 0.35 s.

Sub-agents, workflows and `noReply` messages get no recall. The model's own `session_search` and `session_read` tools (`/experimental session_recall on`) stay separate: they search on request, while this works on every request without being asked.

### Evaluation

On a 210k-token session, questions about the packed-away part were answered 38% right from the summary and recent turns, and 83% with matching earlier turns brought back (92% with the whole context).

This was one run, question answering rather than coding. The benchmark on coding tasks decides whether it becomes a default.
