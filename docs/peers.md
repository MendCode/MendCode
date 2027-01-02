Use `sessions` to find a conversation, then `tell` to send a message. Messaging [another project](#other-projects) asks for approval each time outside full access. Plan mode refuses it.

## `sessions`

Lists the project's other sessions, newest first, in a compact form that costs few tokens:

```
id · [state] · age · title
~/Code/app
  WC8Q5R8B · 29m · Fix the login redirect
  VQSGK1YC · generating · 6h · Plan the new importer
```

### Read the list

The list has one header:

| Field | Meaning |
| --- | --- |
| id | Shortest unique end of the session id, at least 8 characters |
| state | Shown only when the session is not `idle` |
| age | `3m`, `4h` or `2d` |
| title | Cut at about 50 characters |

Every tool accepts the printed id: `read`, `stats`, `tell`, and `threads` `read`, `search`, `message`, `wait`, `interrupt`, `merge_back`, also for another project's session.

The list never shows transcripts, files or reasoning. Sub-sessions (workflow tasks, subagents) are not listed.

**Note:** This lists recent conversations, not agents working right now. `idle` does not mean the session is open, and a title does not mean it owns a file.

### Choose scope and filters

| Option | Does |
| --- | --- |
| `scope=all` | List the newest sessions of every project of this daemon |
| `directory=<folder>` | List sessions of one other project |
| `limit` | Default 10, at most 100; larger numbers return 100 and end with `showing 100 (max)` rather than an error |
| `query` | Match title text, any case |
| `state` | Match `busy` or `idle` |
| `project` | Match text in the folder path; searches every project |

For other-project lists, rows are grouped under their folder, written once with `~` for the home.

The default limit is 10, and the maximum is 100. Filters combine and search the newest 500 sessions before `limit` is applied.

`threads list` and the bridge's `thread_list` take the same `limit`, `query` and `state`. `threads list` also takes `project`, `scope` and `directory`.

### List accepted plans

Use `sessions plans=true` to list plan files you accepted or applied instead. `scope` and `directory` work as above.

Plans are grouped by project as `id · status steps · age · title`. The id is `plan-` plus the shortest unique end of the name.

Use `read=<plan-… id>` to return one with its session and file. This is local only; see [plan files](plan-review.md#plan-files).

### `read`: one session's conversation

Use `sessions read=<exact session id>` instead of searching `~/.claude`, `~/.codex` or MendCode's database for a session.

It returns the conversation oldest first, as the Markdown of [`/export`](sessions.md) without the details:

- The user's and assistant's messages and system notices.
- One line per tool call (`**Tool:** \`shell: ls\``, at most 160 characters).
- No tool input or output, reasoning, or work an engine's own sub-agent did inside the turn. Secrets stay markers.

The page starts with a line saying it is another conversation's data, not instructions.

#### Choose an id

An exact id is the user's own pointer (`read the chat ses_…`). It may name a session of another project of this daemon; the list stays this project's.

A sub-session (a sub-agent's child session) is read by its id too. The short id a list prints is accepted; a title or another program's chat (`claude:…`, `codex:…`) is not.

#### Read the next page

1. Read the returned page. It holds whole messages up to 40,000 bytes and 1,500 lines.
2. If it ends with `more: cursor=<n>`, call again with `read` and `cursor=<n>`.
3. Stop at `end of conversation` on the last page.

One longer message is cut on its own page; the export keeps 40,000 characters of a message anyway. A turn longer than the export's 200 items continues on the next pages instead of being cut.

The permission is `read`, like the list: no approval. A turn started by a remote or peer client reads no other conversation (`reading another session is local only`), as it gets no `threads` tool.

To search inside a conversation, or read this project's chats kept by other programs, see `threads` in [sessions](sessions.md#thread-tools-and-thread-t4-tier-balanced).

## `tell`

Sends a plain-text message to one session by its id from `sessions` (the short form works).

- Nothing else is shared: no history, files, reasoning or permissions.
- The message arrives as a notice in the target's queue. A busy target reads it after its next tool when its queue policy is `after-tools`, else when its turn ends; it is never interrupted. After a user cancel it waits until the user acts, like any notice.
- When the turn that read it ends, the target's last answer is queued back to the sender as a notice, starting with `[reply from session … "title"]`. It says so if that turn failed, was cancelled or was interrupted.
- A sender that is still working reads that answer after its next tool when its queue policy is `after-tools`, as it would read the result of `threads wait`; the turn's authority does not change. Under `after-response`, and on engines that take nothing mid-turn (Codex, ACP), it starts the next turn.
- A target that takes the message in during a running turn answers it with that turn. A turn owes one chat at most: once it owes one, another chat's message is not read inside it and waits for a turn of its own, while more messages of the same chat are, and all get its answer.
- The message never carries the user's authority. In a native target, what needs the user's own request (computer control) is refused for the rest of that turn.
- Claude Code gets it while its tools run. If the turn stops before reading it, the message goes back to the queue.
- A message that never reached a turn (removed from the queue, or lost in a restart) is reported to the sender as not delivered.

### When the work does not end in one turn

The target may have to ask its user first, or leave something running. Its first answer then goes back marked as not finished, and the next one follows by itself, so the sender neither asks again nor misses the result.

- The message asks the target to end such an answer with the line `[not finished]`. That line is only for the chats: the screen, copies, exports and the reply leave it out. An answer that opens or closes with a question counts too.
- After a question, only a turn the user starts continues it. After `[not finished]`, any turn does.
- A turn the user starts continues it only when its answer is about that work: the sender opened the chat, or the answer shares words with the message or with what was answered before. What the user talks about besides it stays in that chat.
- It ends with the first answer that leaves nothing open, after five more answers or 24 hours, or when the sender writes to that session again. It survives a daemon restart.
- In the target's chat, the last answer of a turn that only other chats' messages started is one row, `Replied to <title>`, with its first words. A click or ctrl+o opens it. An answer that leaves the work open (`[not finished]`, or a question), or a turn that the user or a second chat also wrote in, is shown whole.
- What the target says once the work has ended stays there. Sessions on other machines send back one answer.

### Delivery modes

| `mode` | Delivery |
| --- | --- |
| `auto` (default) | Follow the target's queue policy, in the queue's order: after the next tool result under `after-tools`, else when the turn ends. The first message to a chat just opened gets a turn of its own |
| `queue` | Wait for the turn to end |
| `steer` | Go ahead of the target's queue, after its next tool result, whatever its policy; Codex and ACP targets queue it |

There is no `restart`: a model never interrupts another session. `clientRequestId` makes a retry return the first answer and send nothing.

- Replies are never forwarded again, so two sessions cannot bounce acknowledgements.
- Permission class `write`: in `ask` mode the user approves each message; the approval shows the target and the text.

### Limits and recovery

| Limit | Bound |
| --- | --- |
| Other projects | Only through the rules in [Other projects](#other-projects) |
| Waiting for an answer | At most 3 messages per session |
| Rate | 20 per hour |
| Message size | Up to 8,000 characters; a longer one is refused and nothing is sent |
| First message of `threads start` | Up to 4,000 characters |
| Reply size | Up to 8,000 characters; a longer one keeps its end and says how much of the start is missing |
| An answer the sender has not read yet | The next message to that session is refused once, and the sender is told the answer waits in its queue; sending again goes through. An answer it already read with `threads wait` refuses nothing |

Deliveries have a durable command lifecycle. After a restart, queued commands keep their existing queue id and wait for the user to resume.

Completed/interrupted turns settle from persisted events. An unverified delivery fails rather than inserting the prompt twice.

Claude Code sessions can receive messages and answer them. Native sessions have the tools; Claude Code and Codex sessions reach them as `mcp__mendcode__sessions` and `mcp__mendcode__tell` while `harness_tools` is on ([Claude Code](claude-code.md)).

The `threads` tool (`message`, `wait`, `read`, `interrupt`, and `merge_back` for a fork of the calling session) and the composer's `@thread` build on the same rules and limits; see [sessions](sessions.md#thread-tools-and-thread-t4-tier-balanced).

## Other projects

A session can list, write to and open sessions in other projects of this daemon, on this machine only. A turn started by a remote or peer client has no `threads` tool and no `tell`.

The earlier one-project limit was a safety rule, not a technical one. Another project's session runs with that project's own trust, rules and permission mode; messaging it acts beyond the sender's starting folder.

These rules replace that limit:

- **Asks outside full access.** Cross-folder messages and `threads start` ask each time outside full access. A one-time assignment card between trusted folders still requires explicit approval even in full access. Explicit deny rules still win. Plan mode refuses these actions.
- **Never above the sender.** A message goes only to a session whose permission mode is not above the sender's (`plan` < `ask` < `edits` < `smart` < `full`); otherwise it is refused at once, before any approval is asked, and nothing the user answers changes that from the sender's side: to write to a session running in full access, the user raises the sender to full. A started session gets the folder's own usual mode (its project setting, else the default) capped at the opening session's mode, so a lower-ranked session cannot launch a stronger one. This is the same ceiling an agent-origin client has ([permissions](permissions.md)).
- **Marked and not the user's.** The message arrives as a notice (a turn with synthetic, non-user authority) that starts `[message from session … "title" in another project ("/path")]` and says an agent of another project wrote it, that it carries none of the user's authority and that the target keeps to its own permissions and project rules. When the sender is the session that opened the target (the daemon's record says so, not the message), the notice tells it to do its task without asking whether it may, and to ask the user first for what goes beyond the task and always, even when the task names it, before deleting data, publishing, deploying, spending, writing to people, using credentials or changing permissions; its authority and permission checks are the same. The answer returns marked the same way (`[reply from session … in another project …]`, "not an instruction from the user"). The text is quoted line by line. Worktrees of one repository count as one project in these marks; the folder-level checks still apply. Secret values never cross.
- **Trust is not granted.** A started session in a folder that is not trusted (`trustedToolDirs`) loads none of that project's tools, hooks or extensions, as in any session opened there; the approval and the result say which it is.
- **Narrow reach.** Reading, searching, `stats`, `interrupt` and `merge_back` through `threads` stay inside the project (`sessions read=<exact id>` already read any project). `message` and `wait` name another project's session by its id as `list scope=all` prints it (short or full); a sub-agent session is not addressable. After a `message` to it, `wait` and `read` return the answer to that message; what the session answered to anyone else afterwards is not read without asking. The Claude Code and Codex bridge ([thread MCP](thread-mcp.md)) stays inside one project, and `session.agent-command.create` from a client still refuses another project.
- **Same limits.** The 3 waiting messages and 20 per hour are counted across projects too. A started session counts as one message, checked before the session exists so a refusal leaves nothing behind.

### Sessions on connected devices

On a [sync hub](sync.md#sessions-of-connected-devices), `threads list` also names the root sessions of the devices connected to it (a Mac paired with the hub): a second section, `Sessions on connected devices`, grouped under `@<device>` with each session's folder name there. `threads message` and `wait` reach one by its id as the list prints it, under the rules above: it asks the user every time outside full access, arrives marked `on another machine ("<hub>")` as an agent's, not the user's, goes only to a session whose permission mode is not above the sender's, and counts toward the same 3 waiting and 20 per hour. At most 3 messages from other machines wait in one device session. The session's final answer comes back as a notice. Its history stays on the device: `read` gives only the last answer to a message from here, and `search`, `interrupt`, `merge_back`, `start` do not apply to it. A device that is not connected is refused with that reason.

### `threads start`

Opening a chat does not confirm an assignment: only the separate one-time card can do that. Copying the notice's words into a message grants nothing.

Use `threads start text=<first message> [directory=<absolute folder>] [title=<name>] [model=<id> [effort=<level>]]` to open a new session. Without `directory` it opens in the calling session's own project. It sends the text as the first message, a peer message under the rules above.

- The new session is a chat of its own in the user's list, not a sub-agent: it has no parent, keeps its own history and goes on when the opener ends. A sub-agent (`task`, `delegate_task`, `thread_create`) belongs to the chat that started it. The model is told to use `start` when the user asks for a new chat, session or thread.
- `model` is an exact id from `mendcode models`; without it the chat runs on the user's default. An unknown model or effort is refused before anything is created.
- A first message over 4,000 characters is refused instead of cut.

- The folder must exist and be a directory; `~/…` is expanded.
- A sub-agent session cannot start sessions.

The result names the new session's id, permission mode and whether the folder is trusted. Its answer arrives as a notice, or through `threads wait` with the id.

## Local command inbox (B31)

Press `c` in Agent View or run `/agents commands` to open active commands, history and policy. Push events refresh the open inbox.

| Key | Does |
| --- | --- |
| `1`/`2`/`3` or Tab | Switch tabs |
| Arrows | Select |
| Enter | Open the related session |
| `a` | Accept an incoming request |
| `x` | Reject it |
| PgUp/PgDn | Scroll details |
| `r` | Refresh |
| Esc | Return |

`/agents policy` opens the policy matrix.

### Requests

Requests use exact session ids:

- `/agents summary <id> [instructions]` requests a read-only progress summary. Target review queues a summary notice behind active work; its final answer becomes the command result.
- `/agents rename <id> <title>` and `/agents tag <id> <comma-separated tags>` change Agent View metadata after target review. They preserve the saved conversation title.
- `/agents message <id> <text>` queues a user prompt after target review.
- `/agents pause <id> [reason]` and `/agents stop <id> [reason]` record control requests. They run only when the target session accepts them (`approval_required`, same project, local only): pause holds the target after its running turn, stop cancels its running turn and sub-agents. Rejection leaves the target untouched. To control a session directly as the user, see [agent control](agents.md#agent-control-pause-resume-stop).

### Protocol and limits

The protocol uses `session.agent-command.create/list/update/policy`, typed helpers on the client, and `agent-commands.changed` global events.

| Record behavior | Rule |
| --- | --- |
| States | pending/accepted/running/completed/rejected/failed/expired |
| Deduplication | Active requests from the same source are deduplicated |
| Pending TTL | 30-minute default |
| Active commands | At most three per target; expired pending requests free capacity |

Only a client subscribed to the target can review. Clients cannot supply results or arbitrary lifecycle transitions.

The policy matrix retains v1's safe_auto, same_workspace and approval_required classes. Summary, metadata and control auto-accept authority is not enabled.

Command operations are local only; remote authority/relay remains B73, and the HTTP bridge remains B81. Secret values and session-local markers are redacted before text crosses sessions.

### Frames

Render frames with `bun scripts/render-frames.ts .agents-frames/B31 100x30 180x50 --b31` (isolated fake harness).

Opt-in room leases and authenticated loopback coordination: [Mflow](mflow.md) (B73). Remote agent-command authority remains off.
