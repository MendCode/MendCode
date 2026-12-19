# Overlap notes

Several agents can work in one checkout: sessions in other terminals, sub-agents, a Claude Code session next to a native one, or
you running a command yourself. When two of their calls run at the same time, one result can show the other's change: a diff
with lines nobody in this session wrote, a test failing in a file it never touched, a branch that moved under it.

Overlap notes tell the agent when that happened, who it was and which files changed, only when it can matter to the result. Two
edits of the same file at once are refused instead of one silently overwriting the other.

## What it detects

| Case | What happens |
|---|---|
| A shell call overlapped by another call, and a tracked file changed meanwhile that its output names | One line under the result: who ran what, and the files |
| `git status`, `git diff`, `git log`, `git show` or `diff` overlapped while tracked files changed | One line under the result: those files can show in it |
| A test, build, typecheck or lint run overlapped while tracked files changed | One line: the results may mix both changes |
| HEAD or the branch moved during a call because of another actor (`commit`, `checkout`, `switch`, `rebase`, `stash`, `reset`, `merge`, `pull`) | One line with the old and new HEAD |
| An edit of a file another call is editing at that moment | The second edit is refused; the agent is told to wait, read the file again and redo its change |
| An edit of a file another actor changed after this agent last read it | The edit is refused, naming who changed it and when, until the agent reads the file again (once in Claude Code, which does not report its reads) |

No note is added when nothing tracked changed, when the changed files do not show in the result, or when the calls ran one
after the other. An edit's own result is its diff, so an edit only gets a note when HEAD moved. Reading tools (`read`, `grep`,
the code graph, docs) are not tracked and never cause a note.

Calls count as overlapping when they run in the same repository root at the same time. A worktree is a root of its own, so
agents in different worktrees never get notes about each other. A folder without git is its own root.

## Who is named

| The other call came from | Named as |
|---|---|
| A sub-agent of this session | `your sub-agent «Title»` |
| The session this sub-agent works for | `your parent session «Title»` |
| One of Claude Code's own sub-agents | `your sub-agent <id>` or `a sub-agent of «Title»` |
| Another call of the same session | `another call of yours` |
| A command you ran in a terminal (`!command`) | `you, in a terminal,` |
| Any other session | `session «Title»` |

## Examples

A `git diff` while another session ran the tests and changed a file:

```
[overlap] session «API work» ran `bun test` at the same time; a.ts changed meanwhile, and a change made by either may show in this result.
```

A typecheck while a sub-agent edited a file:

```
[overlap] your sub-agent «Fix tests» edited b.ts while this ran; b.ts changed meanwhile, so these results may mix both changes.
```

A commit by the parent session during a sub-agent's test run:

```
[overlap] HEAD moved during this call (main 3f2a9c1d0b7e → main 8d41e0a2c9f3) while your parent session «API work» ran `git commit -am wip` at the same time: check the branch and status before going on.
```

Two edits of one file at once (the second is not applied):

```
[overlap] Not applied: session «Docs» is editing a.ts right now. Wait for it, read a.ts again, then make your change on top of theirs.
```

An edit from an old read:

```
[overlap] Not applied: a.ts changed after you last read it (session «Docs» edited it 2 min ago). Read it again and redo your change on the current text.
```

## In the terminal

The line shows dim under the tool's card, without the `[overlap]` tag. Opening the card (ctrl+o, or a click) lists every call
that overlapped it, the files that changed and where HEAD went. In the Agents strip, a sub-agent whose call shares the checkout
with another running call right now has a `⇄` mark (`=` with ASCII glyphs) before what it is doing.

## Engines

| Engine | What is tracked | How the line reaches the model |
|---|---|---|
| Native engine | Shell, `shell_session`, `edit`, `write`, `apply_patch`, `notebook_edit`, and `!command` from a terminal | At the end of the result; refused edits come back as an error result |
| Claude Code | `Bash`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, its sub-agents' too | A `PreToolUse` hook starts the call (and denies a refused edit), the `PostToolUse` hook adds the line as context |
| Codex, pi, ACP agents | Their commands and file changes, from the items they report | They run their own tools, so they get no line; their calls still make other sessions' results name them |

## Switch

`overlap_notes` follows your tier unless you override it ([tiers](tiers.md)):

| Tier | Default |
|---|---|
| balanced | on |
| full | on |
| minimalist | off |

Use `/tier overlap_notes off` (or `on`) to override the tier. Off, nothing is tracked and nothing is said.

## Cost

- Tokens: about 30 to 50 for a line, only on a result that gets one. Nothing is added to the system prompt, so the prompt cache
  is untouched.
- Memory: a few small records per running shell or edit call, and bounded maps of recent writers and reads (at most 256 files
  and 400 files per agent).
- No timer, no watcher and nothing at start-up. The tracker loads with the first shell or edit call while the feature is on.
- `git status` (without taking the index lock) runs only when calls overlap: once when the overlap starts and once when each
  overlapped call ends. HEAD is read from the `.git` files, not with a git process.

## Related

[One tree](one-tree.md) names the files other sessions changed recently whenever a result mentions them, overlap or not; overlap
notes cover what happens while calls run at the same time.
