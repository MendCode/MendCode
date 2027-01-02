# Permissions

Permissions decide which tool calls run, ask you first or are refused. Choose the session's mode on `/permissions`; the table below shows what happens to writes and execution.

Workflows use the permission chosen at start or the originating session's mode; a script's permission is a default, not a cap. A session cannot grant a workflow more than its own mode.

Package workflow agents may read their own package directory without an external-directory approval; writes and explicit deny rules are unchanged.

Every tool call has a permission: `read`, `write` (edits files) or `execute` (runs things).

Reads inside the project run unless a tool/path rule asks or denies them. Reads of `.env` and `.env.*` ask by default; `.env.example` is allowed. `full` skips ordinary asks, including the default `.env` prompt, but not denials.

Use `/permissions <mode>` to change this chat (`session.permission.set`). `defaultPermission` sets the starting mode for new local chats, not existing ones.

| mode | write | execute |
|---|---|---|
| `ask` | asks | asks |
| `smart` | runs when low risk | runs when low risk |
| `edits` | runs | asks |
| `full` | skips ordinary approvals | skips ordinary approvals |
| `plan` | refused (read-only until a plan is approved) | refused |

“For this session” records a **grant** for matching calls. [Smart grants](#session-grants) are narrower. Some actions require a fresh decision even in `full`, including [admin commands](#commands-that-need-admin-rights) and [organizing your browser tabs](browser.md#organize-your-own-tabs).

### Cross-session history consent

Cross-session history is an exception. The native `threads` actions `read`, `search`, `wait` and `merge_back` require one of:

- An explicit `@thread` mention for that target.
- The target's id written in the user's message.
- Individual approval every time.

This applies in every mode but `full`. Full access reads them unattended, as its shell could already run `mendcode export`.

The [thread MCP bridge](thread-mcp.md#permissions-and-failures) checks for a grant, not a bare ID in your message. An explicit bridge `ask` rule can still prompt in `full`.

One exception, a capability of bots (on unless `experimental.bots` is `false`): a bot sees every session of the daemon. A turn of a bot lists (`threads` `list scope=all`, `list mine=true` for its own chats), reads and searches (`read`, `search`) any session in any folder without a prompt, whatever agent ran it, plain sessions and other bots' sessions included, and searches its own saved notes (`notes`). The bot's prompt also carries a short "Workspace now" block naming the sessions running or waiting right now in every folder (folder, title, state; at most 600 characters). The reason is the point of a bot: knowing what is going on across all your work. What it does not widen: a plain session keeps the consent above for every target, including when it reads a bot's session; Codex, Claude Code and previous MendCode chats still ask; and `message`, `interrupt`, `merge_back` and `start` keep their own rules (and, with `wait`, are not offered to a bot at all unless `experimental.thread_tools` is on; with it on, `wait` on any session needs no prompt either). Secrets stay markers and reasoning is never shown, as for any `threads` read. With the flag off nothing of this applies.

A bot's own learning tools ask less than a write tool: `bot_note` keeps a note in the bot's memory without asking, `bot_skill` asks the first time per skill (creating one, or updating one you never approved) and then saves into the bot's own folder only, and `bot_schedule` asks every time before it creates a schedule, in every permission mode, showing the trigger, the folder and what a run may do. Listing and cancelling the bot's own schedules asks nothing. A scheduled run has no more than the permission of the session that created it, and a report-only run (the default) cannot edit.

The [Today](today.md) chat's `today` tool reads the brief and keeps or removes your standing instructions without asking; accepting or declining memories and setting a memory rule are writes and follow the chat's permission mode. Only a Today chat is offered the tool.

Allow rules, automatic reviewers and session grants cannot substitute for that consent. Explicit deny rules still win; individually approved reads are permitted in plan mode.

## Smart mode

`smart` settles low-risk calls by rule and asks about the rest, so a session is neither a wall of prompts nor `full`.

The rules are plain code (`packages/engine-native/src/smart-permissions.ts`), not a model. One call always gives one answer. Every smart-mode approval prompt ends with *why it asks* and the rule.

| rule | applies to | decision |
|---|---|---|
| `read` | any read tool | **runs** |
| `edit-in-project` | `edit`, `write`, `apply_patch` when every path is inside the project (symlinks resolved) and not secrets or `.git` | **runs** |
| `allow-listed-command` | `shell` where every command of the line is allow-listed and no rule below fires | **runs** |
| `destructive` | `rm`, `rmdir`, `sudo`, `chmod`/`chown`, `kill`, `dd`/`mkfs`, `find -delete/-exec`, `git reset --hard`/`clean`/`restore`/`checkout --`/`rebase`/`branch -D`, `DROP TABLE`, `docker rm`… | asks (high) |
| `secrets-file` | any path that looks like credentials (`.env*` except `.env.example`, `.ssh`, `.aws`, `id_rsa`, `*.pem`/`*.key`, `credentials*`, `.npmrc`…), `env`, `printenv` | asks (high) |
| `git-internals` | a path inside `.git/` (hooks and config run or leak code) | asks (high) |
| `agent-config` | a path inside `.mendcode/` (hooks, tools and extensions the daemon runs later, outside any sandbox) | asks (high) |
| `runs-program` | an option or variable that makes an allow-listed command run another program: `rg --pre`, `git grep -O`, `sort --compress-program`, a leading `PATH=`, `LD_PRELOAD=`, `GIT_*=`… | asks (high) |
| `outside-project` | a path (argument, flag value, redirection target, `workdir`, `cd`) that is not inside the project, including `..`, `~` and symlinks that lead out (relative paths count from the directory the command runs in: the call's `workdir`, then each plain `cd DIR`; a `cd` whose target the text does not give asks); `/dev/null` is fine | asks (high) |
| `network` | `curl`, `wget`, `ssh`, `npx`…, `git push/pull/fetch/clone`, profile installs/updates (`bun install`, `npm add`…), any URL in the command | asks (high) |
| `autonomy` | `loop`, `workflow_start`, `tell` (start autonomous work or message another session) | asks (high) |
| `shell-expansion` | `$VAR`, `$(…)`, backticks or `<(…)` outside single quotes (`$?`, the last exit status, is not one): what runs cannot be read from the text. A saved wildcard allow rule (`ls *`) never covers such a command | asks (uncertain) |
| `unlisted-command` | a command that is not allow-listed and matched no risk rule | asks (uncertain) |
| `unclear-target` | an edit whose file cannot be read from its arguments | asks (uncertain) |
| `unknown-tool` | MCP tools, custom tools, any other write/execute tool | asks (uncertain) |
| `forbidden` | `rm -r` of `/`, a system directory or the home directory (`/`, `/*`, `~`, `$HOME`, `/usr`, `/Users`…), `rm --no-preserve-root`, `chmod`/`chown -R` of the same, `dd of=/dev/sdX`, `mkfs*`, `diskutil erase*`, output redirected onto a disk device, a fork bomb | **refused**, no prompt, no reviewer |
| `sandboxed` | an unlisted command or shell expansion that nothing flagged, when `smartSandboxTrust` is on and the OS sandbox is on with the network off | **runs** |

A command line is split at unquoted `&&`, `||`, `;`, `|`, `&` and newlines; every part is judged and the **most severe** decision wins (`ls && curl x` asks for `network`). Quotes are respected (`echo "a && rm -rf /"` is one `echo`).

### Wrapped commands

What a command hides inside is judged like its own command line, to any depth up to 8. Deeper is high risk.

| Wrapper | What is inspected |
|---|---|
| `bash|sh|zsh|dash|ksh|ash|fish -c '…'` | Script, also with `-lc`, `-o pipefail -c` |
| `eval '…'`, `trap '…' SIG`, `xargs <command>` | Wrapped command |
| `$(…)`, backticks, `<(…)`, `>(…)` | Contents, not inside single quotes |

`bash -c 'rm -rf build'` and `echo $(curl x)` ask for `destructive` and `network`, rather than passing as an unlisted command a reviewer could clear. `bash -lc 'ls && cat package.json'` runs.

`env`, `time`, `command`, `nohup`, `exec`, `timeout 30` and `nice -n 5` are transparent: `timeout 60 bun test` is `bun test`.

A shell that runs a file (`bash script.sh`) or reads its script from an option (`--rcfile`) is an unlisted command.

`permissionAllow: ["bash -c"]` still clears an *unknown* wrapped command, never a flagged one. `deny` and `ask` rules (`permission.bash`) match wrapped commands too: `rm *` denies `bash -c 'rm x'`.

An `allow` rule on the wrapper never vouches for the wrapped commands.

### Refusals

The `forbidden` rule is the only one that never prompts: nothing in a coding session needs it, and a prompt is one reflexive click from a wiped machine.

A `permissionAllow` prefix, the sandbox setting and a session grant cannot lift it. `full` mode (explicit user choice) and your own `!command` are not affected.

The model is told `smart mode never runs this: <why>`.

### Allow list

| Built-in group | Commands |
|---|---|
| Read-only commands | `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `sort`, `diff`, `jq`, `echo`, `pwd`, `cd`, `find` without `-delete/-exec`, `sed` without `-i`… |
| Local file work inside the project | `mkdir`, `touch`, `cp`, `mv` |
| Read-only `git` | `status`, `diff`, `log`, `show`, `branch` listing, `rev-parse`, `blame`… |
| Program's own reference cards | `mendcode docs` or `mendcode docs <topic>` as the whole command line: bare program name and one plain topic word, nothing before, after or around it |
| Project's own checks | `bun test`, `bun run typecheck|lint|build|check`, `npm test`, `tsc`, `cargo test`, `go test`, `pytest`… |

A binary of the project's own `node_modules/.bin` given by path (`../../node_modules/.bin/tsc`) is judged as the command it names (`tsc`). One outside the project is still `outside-project`.

Add your own prefixes with `permissionAllow` (`["make test", "git commit"]`). A prefix matches the first words of a command; it can never override a risk rule. `git commit -m x && git push` still asks for `network`.

### Session grants

In smart mode a grant covers only the same action fingerprint and causal user authority, with complete execution identity, and never a high-risk call.

Changing the command, script identity, environment, or user turn asks again. Other modes retain tool/path session scopes.

Claude Code sessions (engine `claude`) decide `smart` with the same rules for Claude's Edit, Write, NotebookEdit and Bash calls (other Claude tools still ask), so an edit inside the project runs without asking. The Codex engine treats `smart` as `ask`.

### Permission reviewer (optional)

The optional reviewer classifies each smart-mode approval the rules did not settle, **before** you see it.

It is **off by default**: no role, no reviewer, no model call. It has no fallback to `main`.

1. Set the configured reviewer model role: `permissionReviewer` by default, using `models.permissionReviewer`, per profile too.
2. To name another role, set `permissionReviewerRole` with `mendcode control-plane permissions set-reviewer-role ROLE`.

The reviewer answers `allow`, `ask` or `deny` with a reason:

- `deny` refuses the call without asking you; the agent is told `denied by the permission reviewer: <reason>`.
- `allow` runs the call **only when the rules called it uncertain** (an unlisted command, an unknown tool). A rule-flagged (high risk) call always reaches you; the prompt shows the reviewer's opinion.
- `ask`, a timeout (10 s), an error or an unreadable reply all mean **ask**: the prompt appears as if there were no reviewer, with the reviewer's note.

The reviewer sees the project path, tool, rules, bounded call text, original causal user request, up to 12 real user anchors (24,000 characters) and execution fingerprints.

Anchors come from the daemon's turn projection and survive restart/compaction. Reverted turns and synthetic notices are excluded. Input extensions retain the original request separately, including in a restored queue.

Expanded files and tool results are not user authority. Missing/truncated authority or incomplete execution identity requires manual approval even if the reviewer says allow.

The reviewer is consulted only in smart mode and never for calls the rules allow.

The native engine captures the shell environment before review and uses the same snapshot for foreground and background execution. Only a digest is recorded; environment values never enter the protocol or audit.

Literal executable and script identities are checked again immediately before execution. A changed identity refuses the call and requires a fresh review.

Dynamic shell evaluation remains incomplete and cannot receive a model-only approval.

### Retry after a reviewer denial (`/approve`)

When the reviewer refuses a call, the agent is told and the call does not run.

1. Run `/approve` (`permissions.retry { sessionId }`) to approve **one retry of the last denied call**.
2. Tell the agent to try again. The same action, by execution fingerprint, runs once without the reviewer or a prompt.
3. After that retry, the reviewer judges again.

The denial and approval each last ten minutes. The ack is `{ tool, summary, reason }`; `target_mismatch` means nothing was denied recently.

Local clients only: `forbidden` over a remote connection. This is not a read-only command.

### Smart mode vs Codex

Compared with the public `openai/codex` repository (`codex-rs/core/src/exec_policy.rs`, `safety.rs`, `execpolicy`, `shell-command`), read 2026-10-03. The guardian reviewer (`codex-rs/core/src/guardian`) was not studied in depth; v2's reviewer is the section above.

| topic | Codex | MendCode |
|---|---|---|
| Approval policy | `untrusted`, `on-request`, `never`, `granular` (separate switches for rule prompts and sandbox prompts). `never` turns every would-be prompt into a refusal | modes `ask`/`edits`/`smart`/`full`/`plan`; no per-category switches (not adopted) |
| Where safety lives | The OS sandbox: with a restricted sandbox, a command nothing flags runs without a prompt (`on-request`) | Rules first (code, one answer per call); the sandbox is a separate opt-in layer. **Adopted**: `smartSandboxTrust` (below) |
| Rules | Starlark `prefix_rule(pattern, decision = allow \| prompt \| forbidden, justification, match, not_match)`; the strictest matching rule wins; `host_executable` pins absolute paths; `execpolicy check` prints the verdict. Approving can append a rule to `~/.codex/rules/default.rules` | `permission` tables (`allow`/`ask`/`deny`, last match wins, per tool and path), saved rules per project or global, `permissionAllow` prefixes. Not adopted: a rules language with examples validated at load, justifications, a `check` command |
| Forbidden tier | `forbidden` from a rule, or from the heuristics when approvals are `never` | **Adopted**: the `forbidden` rule refuses catastrophic commands in smart mode regardless of settings |
| Dangerous commands | Narrow: `rm -f`/`-rf`, `sudo` and `env` recursion, `trap`, wrapper depth cap (over 8 is dangerous); Windows/PowerShell rules | Wider (delete, disks, permissions, kill, git history, network, package managers, secrets, `.git`, `.mendcode`, outside the project, symlinks, `PATH=`/`LD_PRELOAD=`, `rg --pre`, `sed` scripts…) |
| `bash -lc` | tree-sitter parses the script. Plain word-only commands joined by `&& \|\| ; \|` can be proven safe; any literal command in complex scripts is checked for danger but never proves safety | **Adopted** (no parser dependency): the script, `eval`, `trap`, `xargs` and `$(…)` are re-split and judged like a command line; anything with expansion stays uncertain, so only a fully readable script can run |
| Deny rules vs wrappers | rules match each command parsed out of `bash -lc` | **Adopted**: `deny`/`ask` rules also match wrapped commands |
| Patches | allowed when every path is in a writable root and a sandbox exists; otherwise ask or reject | inside the project (symlinks resolved), not secrets, `.git` or `.mendcode`, else ask. `external_directory` is a separate approval |
| Reviewer | guardian | optional reviewer role: only clears `uncertain` calls, sees causal user authority and execution fingerprints, never a high-risk one |
| Grants | per command prefix amendment | smart grants bind the exact action and user authority; never cover a high-risk call |

#### Opt into sandbox trust

Codex's strongest idea is that the sandbox, not a prompt, protects against what rules cannot read. v2 keeps rules in front and adds this as an opt-in.

With `smartSandboxTrust: true`, an `unlisted-command` or `shell-expansion` call runs without asking (rule `sandboxed`) when both conditions hold:

- The OS sandbox is on: `read-only` or `workspace-write`.
- `network: off`.

Every risk-flagging rule still asks: deleting project files, network, paths outside the project, secrets, `.git`, `.mendcode`, profile installs.

**Warning:** The sandbox confines writes and network; **reads stay open**. A script can read `~/.ssh` and print it into the transcript, which Codex accepts too.

Decision taken: off by default; needs the user's own `settings.set`, refused for remote peers.

With no sandbox backend the shell tool refuses to run at all (`docs/sandbox.md`). The setting never runs anything unconfined.

## Blast-radius preview

Pre-approval probes use the host's `/usr/bin/git` and `/usr/bin/find`, a fixed system PATH and no dynamic-loader injection
variables. Repository PATH entries cannot run a preview executable before consent. Windows omits process-based previews.

When a `shell` command from a closed set asks for approval, the prompt shows what it would change, computed read-only beforehand (no model call, argument arrays only, nothing is deleted or modified; shown in every mode that asks, like an edit's diff):

| command | preview |
|---|---|
| `rm [-rfdv] <paths>` | each path with size; a directory with file and subdirectory counts, size and its first files (bounded: 5,000 entries, 1.5 s); wildcards expanded like the shell (dotfiles skipped); missing paths, directories without `-r` and symlinks (never followed) noted |
| `git clean [-dxXf] [-e pat] [paths]` | `git clean -n` with the same flags: the paths it would remove |
| `git reset --hard [rev]` | tracked files that differ from `rev` (default `HEAD`) with `+added -removed`, and the commits the branch would lose |
| `git restore <paths>`, `git checkout [rev] -- <paths>` | tracked files whose changes would be discarded |
| `find … -delete` | the same `find` with `-delete` replaced by `-print`: the entries it would remove |

### When no preview is available

Anything else gets no preview; the prompt is as before:

- Pipes, `&&`/`;`, `$(…)`, `~`, brace expansion or redirections.
- Unknown flags or `-exec`.
- Unquoted wildcards in `git` and `find` arguments.
- A path outside a repository.

A failed or slow dry run (8 s for git, 5 s for find) also shows nothing, or a partial list marked as such.

The preview is part of the approval text, so a reviewer model and a connected client see it too.

## Approval choices

A tool approval offers these choices in order:

| Choice | Letter key |
|---|---|
| **Allow once** | `a` |
| **Allow for this session** | `s` |
| **Always allow `<rule>` in this project** | No letter key |
| **Always allow `<rule>` in all projects** | No letter key |
| **Reject** | `d` |
| **Reject with a note** | No letter key |

Pick with digits `1` to `9`, arrows and `enter`, or a click. Rows without a letter key cannot be hit by text typed into the prompt.

`?` shows or hides an explanation: what the call is, why it asks, what each choice does. It is built locally, with no model call.

In minimal view the one-line approval offers `[a] [s] [d] [?]`. Text typed while an approval waits is still a rejection with that text as the note.

- **Reject with a note** (`choice` 6) opens the prompt: what you type goes to the agent as the reason (`deny.reason`, 2 000
  characters), so it can change course. Plan reviews keep their own four choices.
### Save an allow rule

**Always allow** approves this call once and saves an allow rule: `request.resolve` with
  `decision: { kind: "approve", scope: "once", remember: { level: "project" | "user" } }`. The daemon derives the rule from
  the pending request (a client never names a pattern), only on the machine that runs the commands (`forbidden` for a
  remote peer), and only after the answer was accepted. The rule is the command prefix for `bash` (`git status *`,
  `pnpm run test *`; every command of a pipeline needs one) or the whole tool for a file-changing tool (`edit`). Commands that run what they are given
  (shells, `sudo`, `env`, `xargs`, interpreters, `curl`, `rm`, `find`...), commands with flags before the subcommand,
  `$(...)`/backticks and other tools that execute (browser, computer) offer nothing, and neither do external-directory and repeat-loop
  approvals. Engines other than the native one send no rule context, so they show only the first three choices.
### Where saved rules live

**Project** rules are stored in the daemon's settings under `projectConfig.<canonical directory>.permission` (never in the
  repository), as an ordinary rule table; **all projects** rules go to the top-level `permission`. Order, last match wins:
  tools, `permission`, the project's saved rules, then your `permission` denies again (a saved allow never beats a deny
  of yours), the agent's rules, the session's rules. Remove a rule by editing those settings (`settings.set`); `/debug-config` shows
  the project layer.

## Commands the engine flags in full access

Claude Code, run with `--permission-mode bypassPermissions` in `full`, still keeps its own safety checks.

A command such as `rm -f *` in a compound line raises a permission request ("Dangerous rm operation"). By default MendCode allows it: full access is your choice to run unattended, so it never stops to ask.

With `engineSafetyPrompts: true`, requests from Claude Code in bypass mode instead appear as ordinary approvals. Claude's own reason is the first lines of the detail:

- The choices are **Allow once** (`a`) and **Reject** (`d`); there is no session or always choice, and a client that answers "for the session" still allows that call only (Claude's suggested rules are dropped). The `?` explanation says why it asks. Over the protocol the `server.request` event carries `engineFlagged: true`.
- Rejecting sends your note (or "The user denied this.") back as the tool result; the turn continues.
- Headless: `run --approve` and `session send --approve` reject it with a clear message (the turn goes on and the exit code is the turn's; exit 5 is only for `run` when an ordinary approval was denied because `--approve` was not passed, see [automation](automation.md#headless-and-startup-parity-b16)); `--dangerously-skip-permissions` allows it. Both flags otherwise behave the same. `session send` without either flag leaves this approval pending for the terminal owner, just like an ordinary approval.
- Setting `engineSafetyPrompts` (default `false`, local clients only): `true` turns these approvals on. Set it with `settings.set { patch: { engineSafetyPrompts: true } }` or in the daemon's settings.
- A request raised in `full` for any other reason, for example when you switched to `full` mid-turn so Claude Code was not in bypass mode yet, is still answered automatically.

### Other engines

The native engine uses its own rules, not Claude Code's safety prompts. Its `forbidden` classification applies only in smart mode.

The Codex app-server runs with `approvalPolicy: on-request`. Its sandbox is read-only in `plan` and workspace-write otherwise. Its requests are sandbox escalations, not checks raised despite a "never" policy; `full` still accepts those.

## Grants

| command | does |
|---|---|
| `permissions.list { sessionId }` | `{ grants: [{ grantId, tool, permission, grantedAt, pattern?, rulePermission? }] }` (oldest first); mode grants use the tool name as id, scoped grants use an opaque id |
| `permissions.revoke { sessionId, grantId \| "all" }` | `{ revoked }`; `target_mismatch` for an unknown id. The next call of that tool asks again |

Grants live in the daemon's memory, per session: they end with the session or a daemon restart.

### Durable history

`permissions.history { sessionId, limit?: 1..100 }` returns newest-first review records and grant history. The typed client helper is `permissionsHistory`.

Smart reviews retain status (`reviewing`, `waiting_manual`, `allowed`, `denied`, `cancelled`), decision source, bounded reason, causal source IDs and authority/action fingerprints.

Grants and revocation timestamps persist in the daemon store: 100 grants and 500 reviews per session. Deleting a session removes its audit.

Reopening the daemon marks old grants inactive, cancels interrupted reviews and does not replay them. Durable expiry/replay policy and a live reviewer canary remain pending B33 decisions/external validation.

## Settings

| setting | meaning |
|---|---|
| `defaultPermission` | `ask` \| `edits` \| `full` \| `smart` for new chats started on this machine (per profile too). It never changes a chat that exists nor a chat a sync hub runs: set that chat's mode with `/permissions` (the digits 1-4 are ask, smart, edits, full; on a device the change runs on the hub and the footer shows the hub's mode) |
| `syncRunPermission` | `ask` \| `edits` \| `full` for chats a device starts on this machine through a sync run token; default `edits`. The same token may also `/cd` a chat of this machine and list subfolders for `/cd` completion, only inside folders this machine already works in (read only, names only; [docs/sync.md](sync.md#running-on-the-hub)) |
| `permissionAllow` | extra allow-listed command prefixes for smart mode |
| `smartSandboxTrust` | `true` lets smart mode run commands it merely does not know (`unlisted-command`, `shell-expansion`) when the OS sandbox (`/sandbox`, `docs/sandbox.md`) is on with `network: off`. Off by default; local clients only |
| `models.permissionReviewer` | the reviewer's model; unset = no reviewer |
| `engineSafetyPrompts` | `false` (default) allows a command Claude Code itself flags in `full` access, unattended; `true` shows it as an approval (allow once or reject). Local clients only (see [above](#commands-the-engine-flags-in-full-access)) |
| `engineEnvironment` | `true` (default) gives Claude Code, Codex, pi and ACP agents the session's `/env` credentials in their process environment. Their output is not masked. `false` stops this sharing, not [MCP credential expansion](mcp-oauth.md#use-a-saved-credential). Local clients only. See [environment](environment-privacy.md). |

## The /permissions page

`/permissions` (terminal UI) shows:

| Section | Shows |
|---|---|
| Mode | Five modes above, each with a one-line meaning; current mode marked. For `smart`: what runs without asking, always asks or goes to the reviewer. |
| Reviewer | Whether `models.permissionReviewer` is set and to what, or that smart mode asks for every uncertain call |
| Grants | Session's grants from `permissions.list`, oldest first |
| History | Review with causal authority and frozen execution identity beside it; bottom panels show active/inactive/revoked grants and executable identities |

| Key | Does |
|---|---|
| `1` to `4` | `1` ask, `2` smart, `3` edits, `4` full |
| `/plan` | Enter `plan` |
| `shift+tab` in the prompt | Cycle `ask`, `edits`, `full`, `plan`. From `smart` it goes to `ask`; leaving `plan` restores the previous mode when known. |
| `m` | Open `/model` to change the reviewer |
| `↑↓` | Select grant or, in history, review |
| `r` | Revoke selected grant; its next tool call asks again |
| `R` | Revoke all; asks once: `R` or `y` confirms, any other key cancels |
| `h` | Toggle durable history |
| `[`/`]`, PgUp/PgDn | Scroll history |

Under 70 columns the same panels stack.

### Reviewer verdict in approvals

When the reviewer was consulted, the approval panel adds a row under the call: `asks: <why it asks>` and `reviewer <allow|ask|deny> — <reason>`.

The panel takes both from approval detail text: the engine appends `Why it asks:` and `Reviewer:` trailers. The protocol has no separate field for them.

Colors match the verdict: allow is green, ask amber, deny red. `ask` and `deny` still ask you; only the rules and your answer decide.

## Tool and path rules (native engine)

`settings.set` accepts v1-shaped `permission`, `tools`, and `experimental` settings. For example:

```json
{
  "permission": {
    "read": { "*": "allow", "*/private/*": "deny" },
    "bash": { "git *": "allow", "git push *": "ask" },
    "external_directory": "ask",
    "doom_loop": "ask"
  },
  "tools": { "webfetch": false },
  "experimental": { "primary_tools": ["loop"], "continue_loop_on_deny": false }
}
```

Rules keep insertion order: the **last match wins**. `*` spans any characters, `?` spans one; `git *` also matches `git`.

`~` and `$HOME` prefixes expand to the user's home. `permission: "ask"|"allow"|"deny"` is a wildcard shorthand.

The engine checks rules in this order:

1. Built-in `.env` read rules, then `tools` booleans, then your `permission` rules.
2. Saved project rules. When these exist, the engine applies your `permission` denials again so a project allow cannot undo them.
3. The selected agent's rules, then session rules. Sub-agents inherit session rules from their ancestors, with the child's own rules last.

| Rule name | Tools it covers |
|---|---|
| `bash` | `shell`, `shell_session` (not `shell_admin`) |
| `edit` | `write`, `edit`, `apply_patch`, `notebook_edit` |
| `todowrite` | `todo` |
| `websearch` | `websearch`, `web_search` |

Starting an interactive process (`shell_session`
`start`) is matched, classified, bound and approved exactly like the same `shell` command; its other actions only touch
sessions the chat already started (`docs/interactive-tools.md`).

Global tool deny removes the tool from the model's catalog when
there is no later path exception. Called tools are checked again, including arguments rewritten by extensions.

File rules check logical and resolved paths. A plan-mode cap still forbids writes and execution.

The opt-in OS sandbox (`/sandbox`, `docs/sandbox.md`) runs under these rules: an approved shell command still starts inside it.

### External targets and repeated calls

`external_directory` is a separate approval before a read, file edit, patch or shell call accesses an external target
or working directory. Symlinks resolve before classification. Approving for the session grants only the displayed
directory pattern, never other directories. An explicit deny still wins over any grant, including in full mode.

Full mode bypasses ordinary asks and never waits on you for `doom_loop` either: the third identical call is refused
as a tool error the model reads and adapts to (an explicit `doom_loop` rule still applies first). A workflow task does
the same in every mode, since nobody watches its session.

A workflow task reads what the session that started its run could read without asking: anywhere when the run has full
access, else that session's extra directories and `external_directory` grants. Writes never inherit, and an explicit
deny still wins.

### Extra directories

Work that spans more than one tree (a shared library, a docs repo) can declare extra workspace directories instead of
answering `external_directory` for each one:

```text
mendcode --add-dir ../shared [--add-dir /opt/docs]   # this session only (also on `run`)
/add-dir PATH                 # this session only; /add-dir lists, /add-dir remove PATH drops
/add-dir save PATH            # keep it in the additionalDirectories setting (absolute paths, at most 20)
```

A declared directory behaves like part of the project:

- No `external_directory` ask for reads, edits, patches or shell calls inside it; symlinks resolve first.
- `smart` rates edits there like project edits; secrets files and `.git` internals still ask.
- `workspace-write` sandbox commands may write there (`docs/sandbox.md`).

Ordinary tool approvals and an explicit `external_directory` deny rule for the directory still apply. The filesystem root is never accepted.

The session list is held in daemon memory like the other run limits. `--add-dir`, `/add-dir` and the setting are local only: remote or peer connections are refused because the paths belong to the machine running commands.

### Skills and instructions

In `smart`, read-only calls (`read`, `grep`, `glob`, `ls`) to what MendCode itself loaded for the session do not ask for `external_directory`:

- Each loadable skill's folder: your own, profiles', the project's, `.agents` and `.claude` skills, `skills.paths`.
- Each instruction file in the system prompt: global `AGENTS.md`, project's `AGENTS.md`/`CLAUDE.md` chain, configured `instructions`.

Both come from the loaders that build the prompt. A disabled skill, `--no-context-files` or a session without the `skill` tool adds nothing.

Paths resolve through symlinks first. `~/.claude/skills/x` reached as its real folder counts; `..` or a link that leads out does not.

Only reads qualify; an edit, patch or command there still asks. Secrets-looking files inside (`.env*`, keys, `credentials*`, `auth.json`, `token.json`, `.git/`) still ask, as does `grep` over a folder holding one.

An instruction file is just that file, not its folder. An explicit `external_directory` deny still wins.

A file a skill only points to, in another folder of the same repository, is not loaded by MendCode and still asks. Add that folder to `skills.paths` or `additionalDirectories` to read it unasked.

This applies in every tier on the native engine.

### Loop policy and child tools

The third consecutive identical tool name and arguments in one turn asks for `doom_loop`; changed arguments or
intervening assistant text reset the count. A session grant covers only that repeated tool. A user rejection stops
by default and closes all remaining tool results. `experimental.continue_loop_on_deny: true` lets the model adapt;
rule/reviewer denials remain tool errors the model can react to. The existing max-step limit remains.

`experimental.primary_tools` removes matching names from both inline and persisted child agents, including MCP
and extension tools. The parent retains them. These settings govern native sessions; external engines own their policies.

### Inspect rules and Git actions

`/permissions` shows mode, grants (including scoped targets), configured tool/path rules, loop policy and the selected
reviewer role in a full-width panel grid. Hints are in its header. `[`/`]` scroll rules; PgUp/PgDn move farther. Below
70 columns the panels stack and scroll. Revocation updates the page directly.

The [Git page](git.md)'s push, publish and pull request actions are not model tool calls, but they honour your `deny` rules: a `bash` rule (settings, project rules or the session's own) that matches `git push …`, `gh repo create …` or `gh pr create …` refuses the action and names the rule. `allow` and `ask` rules do not apply to them; the page always asks on its own card.

## What a session cannot do from its own shell

A session runs shell commands, and `mendcode` is on the PATH there. From that shell a session can read (`docs`, `status`,
`models`, `context`, `session list|get|events`, `bot list|show|read`, `control-plane … status`). `bot send` is session work: it starts
or continues a chat within the calling session's own mode.

Nothing else that is the user's to decide is allowed:
it cannot change permission defaults or rules, settings, models, recipes, areas, provider credentials, MCP servers,
profiles, extensions, themes, the prompt mode, memory, loops, workflows, remote tokens, sharing or the console account,
and it cannot stop, restart, upgrade or uninstall anything.

This holds in every permission mode, `full` included. The same commands from your own terminal, from the TUI, from cron and from CI work as before.

A daemon setting you ask the
model to change goes through the `mendcode_settings` tool instead, which saves nothing until you approve the exact change
([resources-config](resources-config.md#settings-the-model-proposes)).

### What the restriction protects

This stops a model, or text that steers one, from using MendCode's own front doors (its CLI, its TUI,
its local socket) to raise its own authority. It is not a sandbox: a process running as your OS user can still edit the
files of the data directory or hand a command to another service (cron, launchd, a terminal multiplexer). Turn on the
[sandbox](sandbox.md) to confine what commands can write.

### Enforcement layers

Three layers, strongest first:

1. **The daemon** does not take a client's word for who it is. On the local Unix socket it reads the connecting process
   from the kernel and looks for it among the processes sessions started (`shell`, background tasks, `shell_session`, and each session's Claude Code process
   when its engine is Claude Code):
   a client that descends from one, or still belongs to the terminal session one of them led after that one ended, is
   agent-origin. So is every other descendant of the daemon process (engines, MCP servers, hooks), except a terminal you
   opened through the daemon.

   Every session command also gets a hard file-size limit of 512 PiB, which a process can
   lower and never raise: on Linux the daemon reads it from the peer, on macOS the CLI reports its own, and a limit
   below the daemon's marks the client.

   An agent-origin client gets reads, and session work inside its own authority;
   everything else answers `forbidden`. A command the daemon does not know yet is refused to it by default.
2. **The CLI**, started with `MENDCODE_AGENT_SHELL` naming the data directory it is about to use, refuses those commands
   before asking the daemon, and the ones that never reach a daemon (`remote token create|revoke`, `daemon stop|restart|service`,
   `serve`, `upgrade`, `uninstall`, `migrate-v1`, `storage --offline`, `--restart-daemon`).
3. **The shell tools** recognise the command line before running it (by name, by path, through a link, `env`, `command`,
   `exec`, `sudo`, `xargs`, `sh -c`, `eval`, a variable or `$(which …)`) and refuse it with what to ask you. This is
   pattern matching and can be evaded; it is there for the message, the two layers above are what hold.

### Work in other sessions

A session never hands out more than it has. A session it starts (`run`, `session create`, a fork)
begins in the usual mode, capped at the caller's own.

- It can send work to, cancel or reconfigure only a session whose mode is not above its own.
- It cannot raise any session's mode above its own.
- It cannot answer an approval, a question or a plan review: `--approve` and `--dangerously-skip-permissions` are refused.
- It can delete, archive or rename only sessions it started.

A caller whose session cannot be identified counts as `ask`. Sub-agents the engine starts through its own tools
are a different path and are unchanged.

### Approve a child with more authority

`mendcode run … --permission smart` (or `-c permission=smart`) from a
session in a lower mode is not refused at once when you are there to decide. If a terminal of yours has the launching
session open (or, failing that, another session of its project), one card appears there: the model, the folder, extra
folders, the mode, the title, the turn limit and the prompt (shortened on the card when long; a replaced or appended system
prompt is named).

Approve once starts that child in that mode with exactly that prompt; the launching session cannot send
it anything else afterwards (it can still read it, stop it, lower its mode or remove it).

Deny, dismissing the card, or no
answer within 120 seconds keeps the refusal, and the empty child is removed. With no terminal of yours on it (a headless
run, a loop, only remote or peer clients connected) it is refused at once, as before, and the error ends with the exact
command to run from your own terminal.

Only `edits` and `smart` can be asked for this way, never `full`, only for a child
the caller has just started, and only your local terminal can approve (a remote or peer client can only dismiss the
card).

The card also offers **Approve in full access** (the child asks nothing): that is only your pick on the card,
never the first option, and a session asking for `full` is still refused. Nothing is raised without your answer.
Every tier.

### Answer child approvals

A session started from another session's shell (`mendcode run --bg`) has no terminal
attached, so its approval used to wait unseen. Now, within a second or two of the first one, the launching session's model gets
one notice listing what waits (it cannot approve, and is told not to poll or work around it), and a terminal of yours that has the
launching session (or another session of its project) open gets one card, drawn like any tool approval: **Allow all (N)**, **Reject all** or **One by one**, with a row per child
(`title · tool: detail`).

Allow all answers exactly the requests the card listed, once each, not ones that arrived later;
**One by one** opens a card per child (**Allow once** or **Reject**). A choice a child asks with options (such as a `mendcode_settings` proposal) is shown the same way,
with the explanation of each option and the name of the chat that asks; your pick, or an answer of your own where the question takes one, is forwarded.

Every other terminal of yours, on any session, shows a notice with the child's and the launcher's names and
`child approvals · /approvals` in the footer's agents segment; `/approvals` opens the launching session, where the card is. The
notice goes when the children are answered.

Only your own local terminal answers; dismissing a card answers nothing. A request answered in the child's own session leaves the card.

A sub-agent the `task` tool started in the background is handled the same way: its parent's model is told it waits and you get the card. A sub-agent may use the folders outside the project its parent was let into (an "approve for this session" of external directory access), never more than its parent; other session approvals are not shared.

An approval or question of a top-level session nobody has open (a bot, an ACP agent, an HTTP client's chat) is rejected the same way after `unattendedApprovalTimeout` minutes (default 10, 0 waits for ever) and the turn ends; a chat you typed in from a terminal or a paired phone always waits for you, also while you look at another chat, and so does any session you have open there. An ACP agent that gives up on its own request (`$/cancel_request`) takes the card with it.

An approval of such a child that nobody answers is rejected as timed out after `subagentApprovalTimeout` minutes (default 10, 0 waits for ever); the child is told why and its parent gets a notice. Your own session's approvals never time out.

`mendcode session status ID` names what a child waits on (`Waiting: approval …`); `mendcode logs ID` shows `waiting for approval` lines. Nothing runs until a child waits.

The link to the launching session is stored with the
child, so it survives a daemon restart: a child that waits after one is announced to the same launcher. Every tier.

### Another data directory

Another data directory is not yours to protect: `mendcode --dir /tmp/x …` from a session's shell talks to another
daemon and is not held back by the tool or the CLI (that daemon applies the same rules to its own sessions). `upgrade` and
`uninstall` are refused whatever directory they name.

### Known limits

- On Windows, and with `MENDCODE_LOCAL_TRANSPORT=tcp`, the socket carries no process identity. The CLI's refusal and the tool's are what is left.
- On macOS a hand-written client, not the CLI, that both starts a new terminal session and detaches from its parent is not recognised.
- A `!command` you type in the prompt runs through the same tool and is refused like the model's; run it in your terminal.
- A hook script that calls a write command is refused too.
- If your own shell has a file-size `ulimit` below the daemon's, the CLI is treated as agent-origin. Start the daemon from that shell.

### Change a setting yourself

**When you do want the agent to change a setting,** it will tell you the command or the `/settings` row; you run it.
There is no approve-and-apply prompt for these writes.

## Commands that need admin rights

A session's shell has no terminal for a password prompt, and a password must never pass through a session. So the shell
refuses `sudo`, `su`, `doas`, `pkexec`, `run0` and `osascript … with administrator privileges`, found the same ways as
above (`env`, wrappers, `sh -c`, `eval`, `$(…)`). `sudo -n` and `doas -n` still run: they never prompt, so they only do
what you allowed without a password in sudoers.

The agent runs such a command itself with the `shell_admin` tool (`mendcode docs --search sudo`). It is behind
`tool_search`, so it adds nothing to a request until a session looks for it. If `tool_search` is unavailable, the model cannot request it. Only macOS and Linux support it.

`plan` and a matching deny rule block execution before the card. To block this tool separately from ordinary shell commands, set `permission.shell_admin` to `"deny"`.

1. **One card per command.** The card shows the exact argv, the program it resolves to and its sha256, the folder, the
   fixed environment, the time limit and the agent's reason. It asks even in `full` and
   offers no "always allow": a "for this session" answer still covers that one call.
2. **You approve it in your terminal on this machine.** Remote devices, peers, bot channels and scripts can deny the
   card but never approve it. MendCode checks the process that answers: it must be in the foreground of a terminal of
   this machine, not a background program that says it is one, and not a terminal opened over SSH.
3. **You sign in in the system's own dialog, never in the chat.**
   - On macOS this is the administrator dialog of `osascript … with administrator privileges`. The password goes to
     macOS, not to osascript or MendCode. Each command uses a new osascript process, so the dialog's five-minute grace
     never carries over to the next command.
   - On Linux with a local desktop it is pkexec and your polkit agent. Without pkexec, MendCode uses `sudo -A -k` with
     a root-owned `SUDO_ASKPASS` program. `-k` neither uses nor leaves a sudo ticket.
   - Over SSH (macOS too), or on Linux without a display, it is refused. The agent tells you the command and why: run it in your own
     terminal there, or allow that one command with `NOPASSWD` in sudoers so `sudo -n` runs it.

Only the main agent of a turn you typed in your own terminal on this machine can ask. Sub-agents, loops, goal
continuations, notices, remote devices, peers and bot channels are refused before any card.

### What runs

- `argv` runs as given, with no shell. A bare name is looked up only in a fixed root `PATH`: `/usr/bin:/bin:/usr/sbin:/sbin` on macOS or `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` on Linux.
- The environment is only that `PATH`, root's `HOME` and `LANG=C`. Input is empty. The command runs outside the [shell sandbox](sandbox.md#limits), without `/env` credentials.
- Just before the run MendCode resolves and hashes the program again. Any change from the card means nothing runs.
- On the root side the program's sha256 is checked once more. A program your account could change or swap is first
  copied into a folder only root can write, then checked, then run from there (its `$0` is that copy).
- Arguments that name a regular file, such as a script handed to `/bin/sh` or a config, are bound too. The card lists
  them with their sha256, and root checks each one again just before the run. This includes changes made while the
  sign-in dialog was open. Up to 16 files of at most 64 MB are bound.
- Root never writes to a path in a folder of yours. Output comes back on the launcher's own output, as in `shell`:
  head and tail, then `[exit N]`.
- It stops at its time limit (120 s by default, at most 600 s), when the turn is cancelled, or when MendCode's process
  goes away. The whole process tree stops. What the command left
  running in the background stops too when it ends; only a program that detaches itself into its own session, such as a
  service, keeps running. On macOS the output arrives when the
  command ends; on Linux it streams.

### Threats it covers

| Threat | How it is covered |
|---|---|
| Prompt injection asks for root | Only your own local turn can ask. Each command needs its own card in your terminal, then your OS password. The card shows the agent's reason next to the exact command. |
| The command changes between approval and run | The approval binds argv, folder, environment, the program's sha256 and the sha256 of each file the arguments name. It is re-bound before launch and refused on any difference, root checks the hashes again after the sign-in, and the card is used once. |
| The program is swapped (path swap) | The program is resolved to its real path and hashed. Root hashes it again before running it, and runs a private copy when your account could change it. |
| The password leaks | Only the OS dialog takes it. An askpass program your account could change is never used. |
| Elevation lingers | There is no sudo ticket and no cached authorization. Root's watcher stops the command at its limit, on cancel, or when MendCode exits. |
| Root writes through a planted link | Root writes no path in a folder of yours. It only checks whether the cancel file exists. |

The remaining trust is in the program itself. Approving a program your account built (for example `./out/tool`) runs
whatever that program does as root, and the card says so. What it reads beyond its arguments (a folder, a file named
inside `--flag=path`, files it finds by itself) is not frozen. Neither is the folder: your account can still change
the files in it.

## Control plane

```text
mendcode control-plane permissions status
mendcode control-plane permissions set-default approval|smart|full_access
mendcode control-plane permissions set-reviewer-role small
```

| Name | Meaning |
|---|---|
| `approval` | Maps to `ask` |
| `full_access` | Maps to `full` |
| `ask|edits|full` | Native names also accepted |

`set-reviewer-role` selects an existing v2 model role. An unset role model means reviewer off, without fallback. It does not change a model or make provider calls.

Defaults and policy are daemon-owned, persist across restarts, and publish `settings.changed`.

| Protocol command | Access |
|---|---|
| `permissions.status` | Read-only |
| `permissions.set-default`, `permissions.set-reviewer-role` | Mutate settings |

Typed client helpers use those same commands. Every example can be isolated with `--dir <temporary data directory>`.
