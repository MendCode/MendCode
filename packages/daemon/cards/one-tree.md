---
summary: several sessions in one checkout, no worktrees
docs: one-tree, overlap, tiers, syntax-check
aliases: shared-checkout, parallel-sessions, other-session, no-worktree, concurrent-agents, overlap-notes, edit-race
---
For: "can I run several sessions on the same repo", "do I need a worktree per agent", "what is this [one tree] line", "someone else changed this file".

What it is ([[feature:one_tree]], balanced and full; /tier one_tree off|on): sessions in the same folder share it. The daemon remembers which files each session wrote in the last 30 minutes. When a tool result names one of another session's files (git status, git diff, a failing test or typecheck), or you write one, the result ends with one line:
  [one tree] Other sessions are changing these files in this checkout: <path> («<their session title>», <age>). ...
Nothing is added while a session works alone; a file is named to you at most once every 10 minutes.

When you see the line: those changes are another session's work in progress, not the user's and not yours. Do not revert, "fix", reformat or commit them. Commit only the files you changed (git add <your files>, never git add -A). A failure in one of their files is theirs: say so, and do not chase it.

Engines: the native engine and Claude Code (through a PostToolUse hook) report their calls; native sub-agents and Claude Code's own sub-agents count as writers of their own. Codex, ACP agents and pi do not yet.

Calls at the same time ([[feature:overlap_notes]], balanced and full; /tier overlap_notes off): a shell result another call overlapped in the same repository (a worktree is its own) ends with "[overlap] <who> ran `<cmd>` at the same time; <files> changed meanwhile ..." when those files can show in it (a diff, status, test or build run), or "HEAD moved during this call". Re-check before trusting the result. "[overlap] Not applied: ..." means your edit did not run: another call was editing that file, or it changed after you last read it. Read it again and redo the change.

After your own edit ([[feature:syntax_check]], every tier; /tier syntax_check off): a written TS/JS, JSON, YAML or TOML file is parsed. "Syntax errors (the change was written; fix them):" lists file:line:col; the edit is on disk, fix it with another edit. A clean file adds nothing.

Not possible: locking a file against another session; merging two sessions' edits of the same file; seeing other machines' sessions.
