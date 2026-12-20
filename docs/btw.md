# /btw

Ask something about the current session without interrupting it. The question and its answer stay on a card in the prompt's place; nothing of it enters the conversation. It can read files, search, and run read-only commands (`git status`, `git log`, `git diff`) to check before answering.

## Ask a side question

1. Type `/btw` and your question. The prompt turns into the `btw` card as you type, and the conversation behind it dims.
2. Press Enter. The answer appears in the card; the main work goes on.
3. Type another question to follow up, or press Esc to close the card. The chat is as you left it, with your draft.

Closing does not stop an answer on its way: it is there when you open `/btw` again.

Tier: balanced and full; minimalist does not list the command.

| Command | Does |
|---|---|
| `/btw` | Open the card ready to type. |
| `/btw new` or `/btw clear` | Start over: stop a running answer, delete its side session and empty the card. Keep the old chat for `/btw history`. |
| `/btw history` | List earlier side chats, newest first: up to 10 per session, each with its last 40 entries. |

`/new`, `/clear` and `/history` typed in the card do the same.

### Keys

| Key or action | Does |
|---|---|
| Enter | Ask. |
| Esc, or a click on `esc` | Close the card. In history, step back. |
| Ctrl+] | Open the card, or close it. |
| PgUp/PgDn, or the wheel over the card | Read the exchange back; after closing an answer, PgUp brings it up again. |
| Tab, then Enter | Walk the actions of the answer: put it in the main prompt as a draft, copy it, ask again. |
| Ctrl+N, Ctrl+R | Start over; open the earlier side chats. |
| `↑`/`↓`, Enter in history | Pick an earlier chat and read it (read-only). |
| Ctrl+C | Clear what is typed, then close the card. |
| Drag, double or triple click | Select and copy its text, as in the transcript (`copyOnSelect`). |

While it works, the card shows a row per tool and what it is doing: `Running shell…` or `Retrying (attempt 2): stream stalled`. Once the answer is there, only a tool that failed keeps its row. A provider error that does not recover appears in the card.

An approval the main session asks for shows above the card; close the card to answer it. A question from the agent waits until you pause, then takes the card's place, and the card comes back after it.

### Keep it in the right panel

Add a `sidechat` widget to the [sidebar spec](sidebar.md) and the side chat stays in the right panel instead, beside the conversation: with its model, what it sees, its tools' output (click for up to 12 lines) and buttons for new, history, size (Ctrl+G) and close (Alt+]). There the prompt keeps its place, and Ctrl+] moves the keyboard between the two. Where the panel does not fit, `/btw` is the card.

## The model

The side chat uses the `aside` model role, then `small`, then the session's own native model. Set it in the settings file, or with `/model roles`:

```json
{ "models": { "aside": { "model": "gpt-6-luna", "effort": "low" } } }
```

`models` is per profile and per project like the other roles ([providers](providers.md#model-roles)). A cheap model is the usual choice: the first question reads a prompt of several thousand tokens.

Claude Code, pi and ACP models never serve a role; those sessions use a native model for it.

## What it sees

It sees the main session, but as text, not as the main agent's own context:

| Included | Limit |
|---|---|
| User and assistant messages | The most recent ~24,000 characters of the transcript, at most the last 4,000 events. |
| Tools | Each tool's name and the first 600 characters of its result. |
| Running turn | What it has written so far. |
| Reasoning | Not included. |

When the session is longer, the start is cut.

The model is told the block starts mid-session and tool results are cut, so it reads the file or runs the command itself instead of guessing.

The first question carries that block, including a running turn. Each later question carries only what the main session did since, so the cost of a follow-up is its own text; the side session keeps its own history.

### Cost and cache

The side session is its own conversation, with its own instructions and tools. It cannot reuse the main session's provider cache, which is keyed by the main prompt.

The side session's own history is cached: the brief and session block come first and never change, so every follow-up reads them from the cache.

In the right panel, the row under the name shows the side model's last prompt and how much came from the cache (`12.4K tok · 80% cached`). Its usage counts in `/usage`.

## Tools and permissions

The side session runs the read-only `explore` agent: read, grep, glob, list, shell, web, and the code graph tools when they are on.

It takes the main session's permission mode with two changes: full-access counts as `smart`, and the side session is read-only whatever the mode.

| Shell operation | Rule |
|---|---|
| `ls`, `cat`, `rg`, read-only `git`… | Pass only if the smart-mode read-only classification passes them. |
| `touch`, `mv`, `cp`, `mkdir` | Refused. |
| Project checks such as `bun test` | Refused. |
| `permissionAllow` prefixes | Refused. |
| Redirection into a file, `sort -o` | Refused. |

- It has no edit, write or patch tools, and a command that would change files, install, commit or push needs an approval; nobody can give one in the side chat, so it is refused (a `needed approval: refused in the side chat` row) and the model says what to run instead.
- Reads and allow-listed read-only commands run exactly as in the main session's mode. In `ask` and `edits` modes shell commands ask in the main session too, so they are refused here; `plan` stays read-only.

The main agent may be editing the same files or running a build. A second writer in the same folder, with no one watching the side chat's tool calls, could turn a question into a conflict.

Approvals and "approve for this session" grants of the main session do not carry over.

## How it runs

Each session gets one hidden side session: a child of it in the same folder. It is a real turn, so a stalled or failed provider call is retried like any other.

No side session is listed in `/sessions`, `mendcode -c` or the task list. It is deleted with its session.

The thread is saved under `<dataDir>/asides/<sessionId>.json` (`<sessionId>.history.json` for cleared ones), separate from the main session log.

Closing the card, switching sessions and restarting keep it. A daemon restart marks an unfinished answer interrupted.

The main session's transcript, export, timeline and compaction never contain side messages. One side answer runs at a time per session.

Claude Code and ACP sessions use a native model for it. A daemon without the native engine refuses side questions.
