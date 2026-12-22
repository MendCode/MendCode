# Session sync

Session sync keeps this machine's daemon and an always-on host (a VPS, set up with [`remote setup`](remote.md#one-command-for-a-vps-remote-setup)) in step while both are online. The host is the **hub**: it owns sessions. This machine is a **device**: it shows the hub's sessions and can continue one here. A session has one writer at a time; there is no offline merge.

Sync is off by default. With it off, nothing of it loads, no table is created and no turn does extra work.

## Turn it on

```sh
mendcode remote setup vps.tailnet.ts.net --ssh user@vps --sync      # or: remote pair HOST --ssh USER@HOST --sync
mendcode sync now                                                   # sync once now; a hub tells the device when there is news
mendcode sync status
```

`--sync` creates a second token on the hub, `<device>-sync`, that may only sync (it cannot run turns, read settings or anything else; `--run` lets it also run turns in the hub's projects, see [Running on the hub](#running-on-the-hub)), saves it to `<data dir>/remote/<remote>.sync-token` (mode 0600) and writes `<data dir>/sync.json`. By hand, with a token from `mendcode remote token create --sync --name laptop-sync` on the hub:

```sh
mendcode sync enable vps --sync-token-file ~/.mendcode/remote/vps.sync-token [--path-map /Users/me/code=/home/me/code] [--no-memories] [--no-settings] [--look GROUPS]
mendcode sync disable
```

The remote must be saved in `remotes.json` (`remote add` or `remote setup`). The hub needs nothing extra: the first device that syncs makes it a hub (it writes `sync-hub.json`); `mendcode sync hub-off` on the hub stops that once no device holds a session.

## Who writes a session

| Session | Here | On the hub |
|---|---|---|
| Made on the hub | A mirror: read-only, new turns arrive within a few seconds | Writes it |
| Taken here (`mendcode sync take ID`) | Writes it while it holds the lease | Refuses new prompts, naming this machine |
| Made here | Writes it; the hub does not see it | Sees it after `mendcode sync handoff ID` |

A chat the hub owns is marked as such on the device, because its folder here is only the mapped copy of the hub's and nothing runs there. The daemon adds `hub` (the saved remote's name) and `hubDirectory` (the hub's own folder, kept with the mirror's row) to its `session.list` summary; the sidebar row shows `@<hub>` after the age, the project group shows it when any of its chats is the hub's, and the footer and top bar read `<hub>:~/projects/app`. A prompt, cancel or approval for such a chat always goes to the hub and runs there; the mapped folder is never used to run tools. The row's state (running, waiting for approval, idle) is read from the copied events, so it follows the hub's turn as it streams in; while it waits, the row says whether for an approval, an answer or a plan review. A copy made before the folder was kept gets it once from the hub's change feed on the next round, without its events being copied again. A chat taken here (`take`) is a local chat again and loses the marks.

A refused prompt says which machine owns the session and the command that moves it. `mendcode sync release ID` hands a taken session back (it also happens by itself after 10 idle minutes). `handoff ID` copies a session made here to the hub, which owns it from then on; this machine keeps a mirror. Neither moves a session while a turn runs.

A chat the hub owns never runs on this machine, even when copying it stopped on an error (`mendcode sync status` shows the reason): a prompt, or a message from another session, is refused with a line naming the hub. The copy is tried again when the hub changes the chat, from where it stopped. A copy that holds events written on this machine cannot take the hub's next ones: `mendcode sync repair ID` deletes it here and copies it afresh from the hub (the hub's chat is only read); while a terminal has the chat open it waits, so switch that terminal to another chat first. A restart never writes to a copy: its turn ends on the hub, and the end comes with the next copy; compaction while idle leaves copies to the hub. An attachment the hub no longer holds is left out of the copy with a note instead of stopping it. A turn longer than one page goes in parts; only one beyond 16 MiB stays as it is.

### Move a chat to the hub

`mendcode move` moves the newest chat of the current folder (or `mendcode move ID`) to the hub together with its project's work, in one step:

1. The work goes to a branch of its own on the project's git remote (`mend/wip-*`): changes, new files and, with `--with DIR` (repeatable), ignored folders such as plans or test data. Your branch, index and files are not touched; credentials and files over 5 MiB stay behind and are named. A checkout with no changes still sends HEAD, so a commit that was never pushed gets there.
2. The hub finds its clone of the project (by git remote, also a clone in one of its code folders), or clones it into the first code folder of its home, fetches the branch and checks it out beside the clone (`<clone>-<commit>`), leaving the clone's own branch alone.
3. The chat is handed over to that folder (as `sync handoff`, long turns included), and continues there; the copy here follows it. `mendcode sync take ID` brings it back.

It needs sync with a hub and a token made with `remote token create --sync --run`, because the hub runs git with its own access. `--dry-run` says what would move and moves nothing. When a step fails, nothing is handed over; the pushed branch stays, and the same command finishes the move.

A lease lasts a minute and is renewed while this machine is online. If this machine stops or loses the network, the lease ends and the hub writes the session again. When this machine comes back:

- nothing unsent: the copy becomes a mirror again;
- turns that never reached the hub: the hub's copy is kept, this machine's copy is marked **diverged** and stays only here (it can be continued here as a separate session). Nothing is merged or interleaved.

## What syncs

- Sessions: every event, at the same sequence numbers on both machines; a retry or a repeated round stores nothing twice. A device copies a hub turn while it runs (see [Live streaming](#live-streaming)); a device's own turns travel to the hub only once finished. Title, archive and pin go both ways. Mirrors cover sessions updated in the last 30 days. Usage statistics stay with the machine that ran the turn.
- Attachments: copied in 128 KiB pieces, hash-checked; one over 8 MiB stays on its machine and the session shows a note.
- Long turns: a turn longer than one page goes to the hub in parts, which the hub holds and stores together once the turn is settled; only a turn beyond 16 MiB or 20,000 events stays on its machine.
- Memories (`--no-memories` to skip): user and project memories, newest edit wins, deletes travel.
- Preference settings (`--no-settings` to skip): the same ones the [config bundle](config-bundle.md) moves; the hub wins a conflict.

Never synced: provider credentials, tokens, `environment.enc`, keys, channel and Console state, engine bindings (ACP session ids), and authority or machine settings (permissions, tier, models, shell, remote engines). The hub refuses them even when asked.

## Stop copying

Pick the smallest step that does what you want. Each one leaves what is already on the hub where it is.

| You want | Run | What happens |
|---|---|---|
| No configuration copied, sessions still sync | `mendcode sync follow off` | The parity check and its `--apply` stop running on their own. Sessions, memories and settings keep syncing. |
| No memories or settings copied | `mendcode sync enable REMOTE --no-memories --no-settings` | Rewrites the whole sync configuration with both skipped. Repeat every option you had set (`--path-map`, `--sync-token-file`, `--follow`): enabling again drops the ones you leave out. |
| All sync off | `mendcode sync disable` | Removes the sync settings from `sync.json`. Nothing more is copied in either direction. Copies already here stay here. |
| Also stop the hub accepting this device | On the hub: `mendcode remote token revoke DEVICE-sync --dir DATA` | Revokes the sync token. Use the name you gave it, `<device>-sync` by default. A `--run` token is revoked the same way. |

Notes:

- `sync disable` does not delete the sync-token file (`remote/<remote>.sync-token`) and does not touch the hub. Revoke the token on the hub if the device should lose access.
- Sessions this machine took (`sync take`) hold a lease on the hub. Run `mendcode sync release ID` first so the hub owns them again. Otherwise the hub takes them back when the lease ends, a minute after this machine stops renewing it.
- Turning sync back on later with `mendcode sync enable REMOTE` picks the hub's sessions up again; a session that diverged here stays a separate copy.

## A device that has a hub chat open

A device with a run token tells the hub which of its chats a person has open on a screen (`attend`, sent when the set changes and after every new live connection; memory only on the hub). While that device is connected, the chat counts as attended: the hub's `unattendedApprovalTimeout` does not reject its approvals, the card shows on the device (the terminal title and notice read "needs input" from the copied events) and the device answers it. When the person closes the chat, or the device disconnects (after a few seconds' grace), the wait runs from its start; a chat someone wrote in from a device keeps waiting for them until the hub restarts. A plain sync token never counts, since it cannot answer. Changing the permission mode from the device acts on the hub like a local change: it applies to the calls that follow, and an approval already waiting stays waiting until it is answered. A hub that does not know `attend` refuses it once and the device does not ask again until its next connection.

## Attachments to a hub chat

A prompt with pasted images, PDFs or long pasted text sent to a chat the hub owns runs on the hub like a text prompt: before the prompt goes, this machine uploads each attachment over the sync connection in chunks of 128 KiB (`blob-put`, at most 20 MiB per attachment, checked by hash), and the hub refuses a prompt whose attachments it does not hold whole. Up to six chunks of one attachment are on the way at once (a hub that takes them out of order gets them again one by one), and an image or PDF starts going as soon as it is added to the prompt (`attachment.stage`: `sessionId`, `attachment`; local clients only; answers `{ staged }`), so sending usually finds it already there. An attachment of more than one chunk that the hub already holds (sent before, to any of its chats) is not sent again: the device first asks the hub for its size (`blob-read` at its end, no bytes). A PNG over 2048 pixels on its longest side (the models shrink pictures to that or less themselves) goes as a smaller copy, only when that has fewer bytes: a screenshot as a 2048-pixel PNG, an opaque photograph (over 0.8 bytes per pixel) as a quality 85 JPEG written by macOS's `sips`, else as a PNG. The prompt names the copy, so the hub's chat holds that one; this machine keeps the original file, and other formats and smaller pictures go unchanged. If the hub is away, the prompt waits with the others and uploads when the link is back.

Any other file attached to the prompt (`[File: name · size]` chip) is copied to the hub's `<data dir>/uploads/<chat id>/<name>` with `file-put`, in chunks written straight to disk, at most 100 MB; over that the prompt is not sent and the message names the limit. A name already there keeps its file and the new one is `name-2.ext`. The model on the hub is told that path. `file-put` needs a run or full token (a plain sync token is refused), the name never leaves the chat's folder, and deleting the chat on the hub removes its uploads folder. A chat of this machine uses the file where it is.

## Running on the hub

A device whose sync token was made with `--run` (`remote setup HOST --sync --run`, or `remote token create --sync --run` on the hub) can work on the hub's chats and projects from here. A chat started in a folder that is only the hub's, a prompt, a cancel or an approval answer for a chat the hub owns goes to the hub, which runs it there; the turn streams back into this machine's copy while it runs, so the transcript, the approval card and the cancel work as in any chat. The tools and model are the hub's. A chat started from a device begins in the hub's `syncRunPermission` mode (`ask`, `edits` or `full`; default `edits`: file edits run, commands ask for approval, answered from the device); the device changes it afterwards from the Permissions screen (see [A chat's own state](#a-chats-own-state)).

A prompt sent from a device runs on the hub without the host-local tools (threads, memory, `webfetch`, the graph tools and the rest listed in [what a peer's turn starts](remote.md#what-a-peers-turn-starts)). It can still launch sub-agents (`task`), workflows and loops: what it starts holds the same limits, now and after a restart, and a sub-agent on another engine is refused while they hold.

The run token adds only these commands to what a sync token may send: start a chat (in a folder the hub already works in, with no parent, agent, model or title), send a prompt or `/compact` (to a root chat of the hub that no device holds; a compaction runs on the chat's own model, a device cannot pick another; a prompt's images, PDFs and pasted text are uploaded to the hub first, see [Attachments to a hub chat](#attachments-to-a-hub-chat)), cancel, answer an approval (without saving rules or memories), act on the chat's queue (list it, send now, steer, drop, edit, move a queued message), read the attachments of such a chat (`attachment.read`, by hash and session, in chunks), `/cd` for a root chat of the hub (`session.cd`: the folder must exist on the hub and lie inside a folder it already works in, the same rule as a new chat, and the chat must be idle and not held by a device; the mirror follows with the hub's workspace change) and the folder list that `/cd` completion shows (`session.dirs`: the names of the subfolders of such a folder, nothing else, at most 500 names; no file names or contents). Paths in these two commands are the hub's: relative ones start at the chat's folder on the hub and `~` is the hub's home. A path outside the hub's project folders, or that does not exist, is refused with the reason; with the hub unreachable they say "hub is not connected". A hub built before these two commands answers that it does not know them (the device says to update the hub or make the token with `--run`); the existing `--run` token covers them, nothing is re-issued. Where the host turned terminals on (`server.pty`, [PTY](pty.md)) it also opens terminals in the folders the hub works in; with terminals off it cannot run a shell. It also reads and controls the workflows, tasks and sub-agents of such a chat ([below](#workflows-and-sub-agents-of-a-hub-chat)). It also changes the state of such a chat ([below](#a-chats-own-state)). It cannot read files, change other settings, start sub-agents or touch anything else. A plain sync token (`--sync` alone) cannot run anything: the refusal says so.

### Workflows and sub-agents of a hub chat

What the hub's daemon runs around a chat lives in the hub's database, not in the chat's events, so a mirror alone shows none of it. With a `--run` token the device reads and controls the part that belongs to a chat the hub owns:

- **Workflows.** `/workflows` (and its detail, task evidence and artifacts) lists the runs a hub chat started, marked `@<hub>`, next to this machine's own. The list is asked of the hub once, when `/workflows` opens, and kept current by the `workflow.changed` frames the hub already sends on the connections the device keeps; nothing is polled and nothing is asked until the page is opened. `pause`, `resume`, `stop`, `retry` and a human task's `approve` or `reject` go to the hub; `verify`, `accept`, `delete`, permissions and script changes are done on the hub and the device says so.
- **Sub-agents and workflow tasks.** The cards of a hub chat's sub-agents, `/tasks`, `/agents` and a workflow's tasks show the hub's task list and progress (`task.list`, `session.children` and the hub's `task.changed` go to and come from the hub). Opening one (its card, `/tree`, a workflow task) copies that one session read-only the first time, with its events at the hub's own sequence numbers, and follows it live while a terminal holds it open, like a chat the hub runs. Nothing is copied before that: no round or live tail takes the hub's sub-agents, so a hub with seventy of them puts none on this machine until one is opened. An opened one stays here (it is one row and its events, below its chat, never listed as a chat) and goes when its chat does. A prompt to it is refused as read-only; cancelling it (from its card, or inside it) is the hub's `task.status` cancel, and the hub accepts no other action on a task from a device. An approval asked inside a sub-agent or workflow task is shown in it and answered on the hub with a run token (`request.resolve`), under the limits of a chat's own approvals: once only, no saved rules or memories, and only when the sub-agent's root chat is one no device holds.
- **Stop, pause and background work.** With a run token `/stop`, `/pause` and `/resume` of a hub chat go to the hub (`session.control`: stop cancels the running turn and its sub-agents and holds the queue; pause lets the turn finish and holds new prompts), and are not held for later if the hub is away; a plain token or an older hub is told so. Stopping background work of a hub chat answers that it is done on the hub. Esc still cancels the running turn, which goes to the hub. Git, changes, files, terminals, loops and PR watch of such a chat still read this machine's clone of the project; they are not routed yet.
- **Writes for a hub chat are refused here.** `git commit`, `push`, `pr create`, `publish`, `init`, `file.edit` and `pty.create` that name a hub chat (`sessionId`; the terminal sends it from the chat that is open) answer with where they would act: this machine's copy of the project, not the chat's, and say to do it on the hub. A client that sends no `sessionId` keeps acting on the folder it names.
- **What a token hears.** A sync or run token receives only the live tail of the sessions it follows (`sync.tail`), the `workflow.changed` and `task.changed` frames described above, a run token also `session.background.changed` of the chats it follows (the device passes it to its terminals, which ask the hub for that chat's background list again), and the daemon's own lifecycle notice; the rest of what the daemon broadcasts (loop prompts, settings, usage, other sessions' activity) is not sent to it. A device reads nothing else from broadcasts (it polls `changes`), so older devices keep working. A bot token hears no broadcast at all. A read-only or full remote token hears the broadcasts it could read with a command, except the ones meant for a terminal on the same machine (dictation level, an extension's toast, the launcher's waiting list, control requests, a file waiting on the owner) and, for read-only, memory changes.
- **Reading a hub chat's folder.** With a run token, a hub chat's changes and diff (`changes.query`, `changes.file`), git status, file search (`@`), file viewer, background tasks (list and stop; the terminal asks for the list again when it opens or leaves a hub chat, so the Agents strip and the jobs show the hub's agents and commands for it and this machine's for the others) and context report are asked of the hub, in the hub's folder for that chat, not in this machine's copy. The terminal names the open hub chat in the command (`sessionId`; it does this only for a hub chat and only when the command's folder is the chat's own), and the hub answers only when that chat is a root chat no device holds and the folder is exactly the chat's: another folder, a path outside it (refused as it is for a local client), a link that leaves it and masked secrets behave as they do locally, because the hub runs its own handlers. What a run token gains: reading the working-tree diff, status and files of the folders of chats on the hub (the same it could already see through the chat's own tool results), and stopping a chat's background tasks; it cannot write a file. A plain sync token gets none of it and is told so. Skills, agents, commands, MCP and model lists, loops and PR watch still show this machine's.
- **What still runs here.** With a hub chat open, `/loops`, `/pr`, `/btw`, `/usage`, `/tier`, `/skills`, `/agents`, `/mcps` and `/commands` still work on this machine's own data; each says so in one line ("runs on <hub>: ..."). The lines are a table (`HUB_NOTES`) a profile can replace. Routing these to the hub is not done.
- **What the hub allows.** Only a run whose origin is a root chat of the hub that no device holds (not a run started by hand, by a loop or by a chat a device took). The hub refuses the rest with the same "no such workflow" it gives for an unknown one, filters `workflow.list` for the token the same way, and a run token hears `workflow.changed` only for those runs.
- **A plain sync token** (`--sync` without `--run`) reads none of this: reading a run shows the prompts and results of agents whose sessions the mirror does not carry, which is more than a sync token may read. The hub no longer sends it `workflow.changed` frames at all (it received every run's summary before), `workflow.list` is refused, and the device's `/workflows` says that its token was not made with `--run`.
- **Old hubs and devices.** A hub that predates this answers as it does to a plain token, and the device says "update MendCode on `<hub>`" next to the token hint, asking again after ten minutes. An old device never asks, so it sees what it saw before.
- **Weight.** Nothing runs or is stored with sync off or with no copy of a hub chat; the hub's runs are held in memory only, from the first time the page is opened.

### A chat's own state

What belongs to one chat lives on the hub, so these commands go to the hub when a chat it owns is open; the hub runs them with its own handlers, and what changed comes back through the mirror (the mode, goal and undo points as the chat's own events) or in the answer (grants, review marks, the side chat, the tree). The Permissions screen is the hub's: its mode keys, the session grants (`r`, `R`), the grant history and the reviewer model (`m`, which saves the model roles on the hub) all act on and read the hub.

- **Held while the hub is away, sent in order when it is back** (up to ten minutes, like a prompt): the permission mode (`session.permission.set`), revoking a grant (`permissions.revoke`), the goal (`goal.set`, `goal.update`, `goal.clear`), the chat's tools, step limit and offline switches (`session.run.configure`), its context window (`session.context-window`), a saved compaction (`session.compaction.set`), a message label (`session.label`), the usage-limit actions (`usage.limit`), review comments (`review.update`), custom commands (`commands.execute`) and the chat's agent (`session.agent.set`).
- **Done now, or refused with "hub is not connected", never replayed later:** `/undo` and `/redo` (the hub restores its own files), `/fork` (made on the hub and copied here before the answer), `/merge` and clearing the side chat. The model roles of the chat (`settings.set` with a chat and only `models`, the reviewer among them) are changed now too.
- **Asked of the hub when the screen asks:** the session grants and their history, the review state, the side chat (`/btw`), the recap and the fork tree.
- **Never from a device, with the reason on screen:** a raw shell line (`!command`: it would run with no model and no approval card), a retry of a call the reviewer denied (approved on the machine that runs it), the chat's environment variables and secrets, fan-out, sharing, and editing or deleting messages. A run token also cannot set extra folders or a system prompt (`session.run.configure`), make a window the default for every chat (`session.context-window` with `always`), change any setting but the model roles, or give a mode through a launch card.
- **Plain tokens** (`--sync` alone) are refused for all of these, with the message that names the token to make.

### Start on the hub

A chat can start in any folder of the hub from this machine in one step, with no chat made on the hub first.

- In the terminal: `ctrl+k` (or `/new`) › Devices › the hub, then pick a recent project or walk its folders ([Go to](sidebar.md#go-to)). The chat starts on the model of the chat you have open, so set it with `/model` first or after: `/model` on a chat the hub owns changes that chat's model on the hub.
- From the command line: `mendcode session create --hub [--dir PATH] [--model ID] [--effort LEVEL]`. `--dir` is the hub's folder, read there (`~` and `..` work; default `~`), and the model is checked against the hub's own list.
- The folder must exist on the hub and lie inside a folder it already works in (its default folder or a project with chats), the same rule as `/cd`. A folder it refuses, or one it does not have, is refused before any chat exists, with the reason.

`session.dirs` with no `sessionId` lists a hub folder for this, and `session.create` with `hub: true` names the folder as the hub's own. Both need a `--run` token. The hub decides the permission mode (`syncRunPermission`) as for any chat a device starts.

### Live streaming

While sync is on, the device keeps one extra connection to the hub that follows up to 16 of the hub's chats (`sync.peer` op `tail` with `push`, up to 20 s per wait): the chats live here first (one this machine runs on the hub, one a terminal holds open), then those the hub's change feed says run a turn, then the copies the hub changed most recently. The hub sends new events on that connection as it stores them: the first after a pause at once, a steady stream at most every 80 ms with what arrived meanwhile, so streamed text, a turn that starts or ends, and the running and idle marks in the lists reach this machine one network trip after the hub stored them, and opening a chat that ran meanwhile finds it already copied. A hub built before `push` gets plain long polls instead: it answers as soon as a followed chat has news (after gathering what arrives within 15 ms on a current hub). A hub that does not know `tail` at all is simply polled; the device asks again after 10 minutes. The same ordering and de-duplication rules apply, and a batch that would leave a gap is asked for again. The polling round stays on as a 1.5 s safety net while a chat runs here, and takes over at 300 ms when the push does not work. The hub holds at most one wait per device; a quiet device sends one wait every 20 s.

The same connection carries the hub's change feed (`feed` on the `tail`: the device's `changes` and `memories` cursors). The hub answers with a `sync.feed` frame at once and again whenever its session or memory cursors move (checked when an event or a device write happens, and once every 2 s while a device listens), and the device asks `changes` or `memories` only after a frame shows a cursor past its own. While the feed works, an idle device sends the hub no request: its own round is only a check once a minute (everything is compared again then, and `mendcode sync now` always does), and between those a round looks only at what was marked: a rename, archive or pin of a copy here, a turn that ended in a chat this machine holds, a new or running chat for the roster, a lease coming due. A hub built before the feed refuses the field and is polled every few seconds as before.

A round copies a chat's running turn as far as it got when the hub says the chat is busy, and the next round takes only what is new, instead of fetching the whole running turn again until it ends. Commands for the hub's chats (prompt, cancel, approval, queue actions) go out in the order given on the shared connection beside the rounds, without waiting for a round to finish, and the answer comes back as soon as the hub took the command; the turn's events follow on the live connection.

### When the hub is away

A command of a chat the hub already owns (prompt, cancel, approval, queue action) given while the hub is unreachable is held on this machine and sent, in order, when the link is back; the screen says "hub offline · will send when it is back" (for every command but a prompt, whose waiting row says it), and `mendcode sync status` shows how many are held. A command is sent once: the hub answers a repeated prompt by its request id, and a repeated cancel or queue action finds nothing left to do. An undo, a fork, a merge, a compaction or a command whose answer was lost with the link is not sent again, as it may have run: the screen says so, to look at the chat first. At most 32 are held, for at most 10 minutes each. A hub that does not answer (a network that drops packets) is waited on for at most 2.5 seconds per command; the connection keeps trying behind it. A held prompt stays a waiting row in the terminal, which asks the device about it by its request id every 2 seconds: the row goes once the hub has it, and a prompt the hub refused or that waited out the 10 minutes comes back to the prompt (or to the prompt history, when something else is typed there) with the reason, its pastes, images, files and comments included. While the hub cannot be asked, a hub chat still shows the hub's model: its last answer, else the model its last call ran on. Starting a new chat is refused with a short "hub is not connected" message instead, as are an undo, a fork, a merge and a stop or pause (`session.control`).

**Away is shown, not guessed.** Once the link has stayed down for 15 seconds the daemon marks every chat of that hub `hubAway` (the time it went down, in `session.list` and in `session.activity` pushes) and sends the push again when the link returns. A terminal then draws a line over the prompt ("vps offline since 1:33 AM · retrying"), adds "hub offline · sends on reconnect" to the queue box, shows "hub offline" in the footer in place of the chat's state, and replaces the working line by "last seen working": what a hub chat showed as running is the hub's last word, not live. While the link is known to be down, a command is kept or refused at once instead of waiting on a connection that cannot answer, and `/restart` and `/reload` do not wait for that chat's turn. `mendcode session cancel` and `session send` print that the command was kept (JSON: `held: true`, `cancelled: false`) instead of claiming it was done. `mendcode sync status` adds "offline since …, retrying" and the count of held commands.

**The hub reports its own disk.** A hub looks at its data folder and its temp folder (a container's `/tmp` can be a small memory disk) at most every 30 seconds, only while a device listens or `sync status` asks. Under 20 MB or 5 % free it says "/tmp full (2 MB free of 256 MB)" in its own `mendcode sync status` (a `WARNING:` line) and to each connected device in the feed that already carries its change cursors, so the device's `sync status` shows "<hub>: /tmp full …". It reports only: nothing is moved or deleted. While something is held or a hub chat is live, the device looks for the hub again every 2 seconds at most (a quiet device backs off up to a minute).

### Ports of a hub chat

A chat a device has prompted tells its model, in one line of its system text, that it runs on the hub and that `localhost` there is the hub's; engines with their own process (Claude Code, Codex, pi, ACP agents) get the same line at the start of the session. A chat that runs where its user sits gets no line.

A dev server the agent starts on the hub (Vite on `localhost:5173`, say) listens on the hub's own loopback, so the `http://localhost:5173/` link in its answer is dead on this machine. With a `--run` token (the same one that runs the chat) a click on that link, or `/ports`, forwards the hub's port to this machine's loopback.

- **What starts it.** Only your click on a loopback link (`localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`, with a port) in a chat the hub runs, or `/ports open PORT`. Nothing is forwarded by itself. `/ports` lists the ports the chat has named and the forwards open; `/ports close [PORT]` ends one or all. The click forwards, then opens the address of the forward (the same port number here when it is free, otherwise a free one). A chat that runs on this machine has nothing to forward; its links are this machine's own.
- **How it travels.** Over the sync connection to the hub, the same authenticated link that carries the chat. No second network listener is opened on the hub and nothing beyond loopback is exposed: the hub only dials its own `127.0.0.1` (then `::1`), and this machine listens only on its own `127.0.0.1`. This is not an SSH tunnel and needs no SSH access; it works wherever [`remote attach`](remote.md) works. A forward uses two connections to the hub, one for requests (`port-open`, `port-write`, `port-close`) and one long wait for what the hub's side sent (`port-read`), made when the first forward opens and closed with the last. Nothing runs, is stored or is loaded while no forward is open.
- **What the hub checks.** Only a run token (`sync-run`) may use it; a plain sync token, a read-only token and a full token are refused. The chat must be a root chat of the hub that no device holds, and its own recent text must name that port in a loopback address, so a port the agent never mentioned (a database, an admin page) is never reachable through a link. The hub's own MendCode listeners are never forwarded. At most 32 streams per device and 64 in all; a stream whose unread bytes pass 8 MiB is cut. The hub closes a device's streams when it stops asking for them.
- **How long it lasts.** Until you close it, you leave the chat in this terminal, this terminal exits (the forward belongs to the terminal's connection), the chat is removed here, or the hub stays out of reach for 30 seconds.
- **Old hubs.** A hub built before this answers that it does not know the operation; the click says so and opens nothing.

## Keeping the terminal look in step

The terminal's look and personal settings (`tui/profile.json`) are not copied by sessions, memories or `parity`. They sync on their own, per group, only when you turn a group on:

```sh
mendcode sync look on                # every group
mendcode sync look theme,pet         # only these
mendcode sync look off
mendcode sync enable REMOTE --look names,layout
```

| Group | Keys |
|---|---|
| `theme` | the theme and its colors (`theme`, `userTint`, `statusColors`, `markdownColors`, `sessionAccent`…) |
| `pet` | the pet and the home mascot (`pet`, `petSize`, `homeMascot`, `mascotMotion`…) |
| `names` | the names, leads and logo text (`username`, `userLead`, `assistantName`, `tagline`, `logoKind`, `footerText`…) |
| `layout` | every other portable key: density, sidebar, footer rows, message layout, what the status line shows |

On every sixth sync round (with the settings), a device compares each key of the groups on with the hub. A key only one side changed since the last sync goes to the other; when both changed, or there was no last sync, the profile file written later wins. A key removed on one side is removed on the other. Values are checked with the profile's own validation, a refused one is skipped, and the profile is written as `/customize` writes it (a backup first, atomically, the other keys left alone).

Never synced, in any group: what depends on the terminal or the machine (fonts, key protocol, glyph mode, mouse and clipboard options, notifications, the terminal title, hidden project folders, remembered visits and the tutorial mark, slash command lists, quota refresh) and every key a profile may not set (`processMode`, `copyOnSelect`, `fileOpener`…). Custom theme and pet files are not in the profile: `sync parity --apply` sends themes, and a built-in pet needs nothing. A hub built before this answers that it does not know the look yet, and `sync status` says so.

## Keeping the hub like this machine

The hub should be set up like the machine you work on. Sessions, memories and preference settings already sync; `parity` carries the rest of the portable setup. It compares this machine (the reference) with the hub and, on request, brings the hub level.

```sh
mendcode sync parity [REMOTE]                 # compare; changes nothing
mendcode sync parity --apply                  # bring the hub level (same as: remote parity --apply)
mendcode sync parity --apply --code           # also send code that runs on its own
mendcode sync parity --apply --allow-flagged packages/NAME   # a reviewed folder the credential scan held back
mendcode sync enable REMOTE --follow          # or: sync follow on|off
```

| Compared | `--apply` does |
|---|---|
| Profiles (packages): present, same files, on or off, switched-off parts | Installs or replaces them with the profile installer and sets on or off as here |
| Skills, agents, themes, commands, recipes, prompt files (`APPEND_SYSTEM.md`, `SYSTEM.md`, `AGENTS.md`) | Writes the same bytes; a changed one replaces the hub's, with a backup |
| MCP servers | Adds them disabled and pending: approve each in `/mcp` on the hub and sign in there. A definition with a literal secret in `env` or `headers` is refused |
| Extensions and profiles with tools, hooks or extensions | Listed as `code` and held back; `--code` sends them |
| graft | Reported only: the version here and there. Parity installs no tools |
| Preference settings | Listed when they differ; session sync carries them (`--no-settings` turns that off) |

Left alone, always: what only the hub has (listed as `only there`), credentials and logins (providers, keys, MCP sign-ins, tokens), authority and machine settings (permissions, tier, models, execution, trusted folders), the terminal's own look (`tui/`, `activation.json`; [look sync](#keeping-the-terminal-look-in-step) carries it when asked) and bot state. A unit the hub keeps behind a link (a `skills` folder pointing into a checkout) is `blocked`, never written through.

It runs on this machine and talks to the hub with the full token of the saved remote (`remote add NAME HOST:PORT --token-file F`; `remote setup` saves one). The hub accepts it only from a full token: a sync, run, bot or read-only token is refused, so a device that can only sync cannot change the hub's configuration. The hub checks the bundle's hashes, plans it as a configuration import that replaces what differs, and applies it with a journal and backups: `mendcode config-bundle rollback ID --dir HUB_DIR` on the hub undoes it. A bundle holds at most 32 MiB.

`--follow` repeats the same comparison and apply, without `--code` or `--allow-flagged`, while sync runs: at most every 10 minutes and on each `sync now`. It reads and hashes the configuration folders at those moments only; with it off nothing runs and nothing loads. The time and result of the last check are kept with the sync state, so a daemon restarted within those 10 minutes (a new build) does not check again at once. `sync status` shows the last check and what still differs.

A daemon that stops (a restart, a switch to a new build) closes its connections to the hub first: a round or a live wait in flight ends at once instead of after its timeout, and the next daemon starts that round again. A configuration check that is running is not waited for; it reads only here and writes only on the hub.

## Sessions of connected devices

A session of the hub can list and write to the sessions that live on a connected device, with the `threads` tool ([peers](peers.md#sessions-on-connected-devices)). A device tells the hub, when it changes, the title, folder name, state and permission mode of up to 50 of its own root sessions (`roster`; never a transcript, and the hub keeps the list in memory only). A message from the hub goes to the device as a `sync.inbox` frame on the live connection the device already holds open (a device behind NAT needs nothing opened), is queued in that session like a local peer message, and the session's final answer returns with `inbox-reply` and reaches the sender as a notice. A notice a device sends to a hub chat is a remote client's turn: refused for an engine the hub's `remoteEngines` does not list, and run with a remote client's tools. The same sync token is used, and the hub sends to a device only while that connection is up; an unanswered message is given up after 10 minutes. A chat the hub owns is never listed this way, and a device session is reached from hub sessions only: device to device through the hub is not done yet. An older hub ignores the list and an older device ignores the frame.

A device that follows no hub chat now keeps the one idle wait that a device with followed chats already keeps (one per 20 s), so the hub can reach it.

## Projects

A session's folder is matched by the project's normalized git remote plus the path inside the repository, the same way [`--migrate-sessions`](remote.md#one-command-for-a-vps-remote-setup) does: `/Users/me/code/app/pkg` here and `/home/me/src/app/pkg` on the hub are one project when both clones have the same `origin`. `pathMap` rules (`--path-map LOCAL=HUB`) cover folders that are not git clones. A clone that no chat has used yet is still found when it sits directly in one of the hub's code folders (`~/Code`, `~/code`, `~/projects`, `~/src`, `~/work`, `~/dev`, `~/repos`, `~/git`) under the repository's name, in any letter case. A handoff whose project the hub does not have is refused with the reason; clone it there and try again. A mirror whose project this machine lacks keeps the hub's path. A new chat in that folder runs on the hub when the token allows it ([Running on the hub](#running-on-the-hub)), and is refused naming the hub otherwise.

## Limits and load

Each round sends at most 64 requests, one at a time; a history page holds at most 2,000 events or 160 KB; a session too large to carry is marked unsyncable with the reason. When the hub is unreachable, rounds back off up to a minute. Sync runs in the daemon, not in the terminal.

## Files

| File | What it holds |
|---|---|
| `sync.json` | This machine is a device: the remote's name, the token file, `pathMap`, `memories`, `settings`, `follow`, `look` (mode 0600, no token) |
| `sync-hub.json` | This machine serves as a hub |
| `remote/<remote>.sync-token` | The sync-only token (mode 0600, never printed) |

The sync state (cursors, leases, owners) lives in tables of the daemon's database created the first time sync runs.
