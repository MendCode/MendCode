# Blueprints

Think an idea through in any chat before anything is built. Say so in your own words:

```
> I want to think through an idea: notes that work offline
```

A Blueprint opens at the right of the chat and fills in as you talk:

```
Blueprint                             ✕

Notes that work offline
Write and read without internet.

Decided
✓ Only notes at first
✓ Two versions: keep both, I choose

Left to decide
○ How many days stay on the device?

Dropped
✕ The last change wins
  You could lose text without noticing

Draft, 1 left to decide
```

There is no mode to pick and the prompt stays as it was: you keep typing (or dictating) in the same chat, with the same model and its whole context.

## While a draft is open

- **Nothing is built.** The chat only reads: writing files, running commands, sub-agents and tools that change something are refused by MendCode itself, in every engine, whatever the chat's permissions were. "I like it" is an answer, not a go-ahead.
- The model asks one thing at a time, and moves what you settle to **Decided**. What you discard goes to **Dropped** with its reason, so it is not proposed again.
- When nothing is left to decide, **Make a plan** and **Build** appear at the foot.

| Button | Key | What it does |
|---|---|---|
| Make a plan | `p` | ends the draft and asks for a plan of it; the chat stays in plan mode, and the plan comes for your [review](plan-review.md) as any other |
| Build | `b` | ends the draft, gives the chat back the permissions it had before and asks it to build what was decided |
| ✕ | `x` | closes the draft: the chat goes back to what it was and the document is kept |

The keys work while the panel has the keyboard: `ctrl+\` (or `alt+}`) gives it and takes it, `esc` gives it back to the prompt. A chat that was already in plan mode builds with [full access](plan-review.md), as an applied plan does. From a phone or another machine a build never runs with more than `ask`.

Changing the chat's permissions by hand (`shift+tab`, `/permissions`, `/plan`) also ends the draft and keeps the document.

## What starts one

A message that begins by asking to think an idea through, in English or Spanish: "let's think through an idea", "help me brainstorm this idea", "I have an idea", "quiero pensar una idea", "ayúdame a aterrizar esta idea". No model is asked to find out, so a chat that never says it sends nothing more. "I have an idea: add a button" is a request to add a button, not a Blueprint. In any other words, use `/blueprints new`.

A message you queue while the chat works opens its draft when its own turn starts. Sub-agents, loops, workflows, bots and Today do not open drafts.

## `/blueprints`

| Command | What it does |
|---|---|
| `/blueprints` | lists the project's Blueprints at the right: `↑↓` and `enter` open one, `k` keeps thinking about it in this chat |
| `/blueprints new` | opens a draft in this chat |
| `/blueprints plan`, `/blueprints build` | the two buttons |
| `/blueprints close` | closes the draft and keeps it |

On a terminal too narrow for the right panel, the draft shows its status above the prompt, and the whole of it while it has the keyboard.

## Where they are

Each one is `.mendcode/specs/<name>/idea.md` in the project: plain Markdown you can read, edit and commit. A line you add under a section counts, listed or not, so a question written by hand is one more to decide; sections and header lines of your own are kept. MendCode Space shows the same files. Secrets MendCode knows are masked before they are written. Restarting MendCode keeps an open draft open.

## Tiers

`blueprints` is on in balanced and full, and off in minimalist. `/tier blueprints off` removes it: no phrase opens a draft and its tool is never sent. A draft open at that moment ends: its document stays and the chat is left in plan mode. While a draft is open its tool and instructions are part of each request; a chat without one carries neither.

A Claude Code, Codex, ACP or pi chat writes the document with MendCode's tools, so with `/tier harness_tools off` it has no Blueprints: no phrase opens a draft, and `/blueprints new` and Resume say which setting is missing. A finished draft still has Make a plan and Build.

Wire: `blueprint.list { directory?, sessionId?, openOnly? }` answers `{ enabled, blueprints?, draft?, more? }` (`more`: some documents did not fit in the reply and were left out); `blueprint.act { sessionId, action: start | resume | close | plan | build, path?, permission? }`.
