---
summary: finish a task step by step: /goal, plan mode, plan review, todos
docs: goals, plan-review, tool-discovery
aliases: goal, plan, planning, todo, todos, objective, until-done, ultraplan
---
Goal (one standing objective per session; the daemon keeps starting turns until it ends):
  The user types /goal <objective> (optional --budget 50k tokens), /goal pause | resume | clear | edit | budget <n|off>. A goal ends complete, blocked, over budget, paused, or at a provider usage limit. The user reopens a blocked or paused goal with /goal resume.
  Model tools (main agent, no approval): get_goal; create_goal {objective, token_budget?} only when the user explicitly asked for a goal; update_goal {status: complete|blocked|paused, note?}. complete only when every requirement is verified; blocked only after the same blocker held for 3 goal turns in a row; paused only if the user asked. You cannot resume or lift a budget. On a budgeted goal report "X of Y tokens used" at the end. Engines without these tools end with GOAL_STATUS: complete or GOAL_STATUS: blocked - why.
  The objective beats a conflicting earlier request (a stop rule, a quota floor). Remaining usage is no reason to stop or check quota unless the objective sets a limit; a real limit fails the turn and MendCode pauses the goal.
  Not a loop: a loop recurs on a trigger in fresh sessions ({{program}} docs loops).

Todo: todo {items: [{text, status: pending|in_progress|done|cancelled, priority?}]} replaces the whole list ([] clears, max 50); keep one item in_progress; use it for long work with several parts, not for a single fix. Pinned above the prompt (visible_plan), whole in the dock (ctrl+t); Claude Code, Codex and ACP lists too. No todo in minimalist. Goal tools: listed while a goal is unfinished, else tool_search or /tier plan_tools on.

Plan mode (read-only until approved): the user types /plan (/ultraplan: critique, no edits). The model calls plan_review {title?, markdown, phase?} (or plan_submit {plan}) with goal, steps with files, risks and how it will verify; plan_exit applies the reviewed plan. The user applies (enter), accepts without implementing (a), edits (e), comments (c) or rejects with a reason (r); /plan-review reopens saved decisions. Never edit files before approval. phase: "plan" means acceptance only. planExitAgent ([[setting:planExitAgent]]; build when unset) picks the implementing agent.

Limits: one goal per session (replacing an unfinished one needs the user's yes); objective up to 60,000 characters (over 4,000 it is saved to a file the goal reads); the newest 20 goals per session are kept; a goal stalls, still active, after a failed or cancelled turn, two turns with no output, three turns with no progress (no new successful tool call; a repeated check is no progress) or 100 goal turns in a row without the user, and restarts when the user sends a message or types /goal resume.

Check: get_goal returns status and tokens; the goal has a row over the prompt ([[setting:goalPlacement]] above|footer|off). Say when you cannot see it.
