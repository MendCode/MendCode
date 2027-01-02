# Changelog

What changed for MendCode users, newest first. Every user-visible change adds an item under `## Unreleased` in the same pull
request; a release reads its notes from here and fails without them ([release notes](docs/release.md#release-titles-and-notes)).

A section is a summary paragraph and items under `### New`, `### Changed`, `### Fixed`, `### Upgrade notes` and
`### Known limitations` (only the groups that apply). Cutting a stable or beta release renames `## Unreleased` to its tag
(`## v0.0.2 - 2026-11-03`) and starts a new empty one; nightlies take the items they add to `## Unreleased`.

## Unreleased

## v0.0.23 - 2027-01-01

The session list, memory and long chats get most of this release. Chats can be tucked away or left for later, one window opens any chat, bot, project or device, and what waits for you is in one place. A message you write while MendCode works gets a quick answer without stopping the task. Memory merges what repeats and connects by itself, DeepSeek runs through its API, `/context` shows what fills a chat, and every request carries less fixed text.

### Upgrade notes

- Same code as v0.0.23-beta.2.

## v0.0.23-beta.2 - 2027-01-01

Ideas can be thought through in a chat before anything is built, and your computer stays usable while many chats work. Switching chats shows the right one at once, diffs open whole, answers and comments take images, and script workflows continue past 250 steps. Long messages are sent instead of refused, and bots remember their folder and device.

### New

- Answers to the agent's questions take images: paste one or drop the file, in your own answer or straight on the list of options.
- Bots can remember their usual folder and device for new chats, and say when that destination is unavailable instead of opening the chat elsewhere.
- Set `coldAfterDays` to 1–365 to pack idle chats without losing messages or image quality. Packing is off by default. MendCode restores packed chats when you reopen them. Check `/storage` or `mendcode storage` to see how much space they use before and after packing.
- `/fast all on` requests priority for supported GPT chats, sub-agents and workflows without changing Claude. `/fast all off` restores each chat’s choice. Task results show the model and fast mode, and `/fast status` compares the requested tier with what the provider reported.
- `/fast` now requests priority with Sign in with ChatGPT. `⚡?` means unconfirmed. If OpenAI rejects the tier, the call retries without it and the model stays on standard speed until restart.
- Agents can meet in a Huddle, a shared room where they leave notes and reserve files before changing them. What is said there wakes nobody and gives no permissions.
- `/usage` (Sessions tab) and `mendcode stats` say how many chats were opened and who opened them (you, other agents or MendCode itself), how many sub-agents MendCode and Claude Code ran, and how many sessions were deleted since. The Models tab and `mendcode stats` also add up usage by provider ([Usage](docs/usage.md#chats-and-sub-agents)).
- Bots are grouped by team in the sidebar. Each team folds, says how many work or whether one waits for you, and opens by itself while one works. Choose the team when you create or edit a bot; bots without one stay at the top.
- Dream shows its current stage, pauses and retries. Agents can check the progress with `memory status` without starting another run.
- A pending Hermes delegation no longer marks the bot as working when it has no active run or chat.
- A chat that one bot starts for another stands under the bot that works on it, and opens from there. A click on a bot with no chats opens its page.
- A session's goal has a row of its own over the prompt: its name, time and tokens, or why it stopped, with pause, edit and cancel. A click or `/goal` opens the whole objective there, and chats with a goal have `◎` in the session list. `goalPlacement` moves it to the footer or hides it.
- When your computer cannot keep up with the work of your chats, MendCode keeps it usable without stopping anyone: heavy commands give way to your other programs, each agent is told to run heavy work one at a time, and a line above the prompt says what is short and what uses the most. `/tier load_watch off` turns it off ([load watch](docs/host-load.md)).
- Think an idea through in any chat before it is built. Say "I want to think through an idea" and a Blueprint opens at the right with what is decided, what is left and what was dropped. Nothing is built until you press Make a plan or Build. `/blueprints` lists the project's ([Blueprints](docs/blueprints.md)).

### Changed

- Diffs are no longer cut in the full view. In balanced a click on "Show N more lines", a row as wide as the chat, opens the whole diff, and in minimal a click on the change's row does. While you read a long one its file name stays at the top, and a click there closes it. Choose how much shows in `/customize` > Look > Diff length.
- `/btw` runs the model of your session and sees more of it. Beside a session with full access it can do what that session can: files, commands, the computer, the browser, memory and other sessions. In any other mode it only reads, as before. Set the `aside` role in `/model roles` to keep a cheaper model ([/btw](docs/btw.md)).
- The sidebar shows your last known chats as soon as it opens and refreshes them immediately, even while you type or move the mouse. It also reopens on the last All or Recent tab you chose, even if you quit while searching.
- Automatic memory keeps supported, lasting facts, skips task progress and repeated rules, and asks before replacing a contradictory memory.
- The browser reads long pages in parts, puts the main content first and keeps private field values and drafts out of page reads.
- Huddle is part of the full tier, and its tool stays available after you leave the last room, even after a restart, so the prompt cache is kept.
- Undecided memory proposals expire in every project using its own settings, even when the project stays closed, and can be restored. Automatic proposals skip temporary, missing and tool-created folders; what you ask to remember is always kept.
- The sidebar reopens on the last All or Recent tab you chose.
- New images are sent in a smaller format when possible, without changing the ones already sent or losing the prompt cache of earlier conversations.
- After a temporary OpenAI limit, each call waits the time it was asked to and the retries are spread out, so your chats do not all call again at once.
- When OpenAI limits an account for a short while, the working row says so while the call waits.
- Many sub-agents at once hold less memory: each request to the model is released as soon as it is sent.
- Bot show and session inspect show the last model used and warn when it differs from the chat's configured model.
- The session count in `/usage` and `mendcode stats` says that it includes sub-agents.
- When a background sub-agent of a Claude chat ends, the chat shows one row at that moment among the tool calls, as it already did for MendCode's own: how it ended, its title, the model, a line of its answer and how long it ran. A click opens it, and older chats show it too.
- The performance runs of the pull request reviewer use only the processor time your other work leaves free, run one at a time per daemon, and never run on battery.
- The limit of 256 sub-agents a chat can start begins again each time you write in it, so long chats can keep starting them. It still stops agents that go on starting others by themselves ([sub-agents](docs/agents.md#sub-agents)).
- **Recent**, in the session list, also shows the chats you wrote in during the last 24 hours, so it is no longer empty after a restart. Chats you only visit stay there for a day instead of an hour ([sidebar](docs/sidebar.md)).
- Text typed or pasted in the prompt can be up to 4 MB, up from 64 KB. What does not fit in the message goes as a text attachment that the model reads whole; the chat shows its beginning and a label.
- An attached text file never counts toward the message's length, in the terminal and in the session API.
- `run` and `session send` take prompts and text files of up to 4 MB each, up from 200 KB.
- The session API takes text parts and files of up to 4 MB each, in requests of up to 16 MB.
- Generated chat titles are short: 2 to 4 words that name the subject, without the folder or a verb such as "design" or "investigate".
- An answer to another chat is one row that says who it went to; a click or ctrl+o opens it. One that still waits for something is shown whole.
- In the list of all projects, a project you wrote in no longer hides by itself, even one from hours ago when the list was long; its chats stay open for three days, and the ones you wrote in today show past the preview number, up to eight ([sidebar](docs/sidebar.md)).
- A comment on an answer takes what the prompt takes: images, PDFs, text files, `@` mentions and long pastes. Each file goes to the model with the comment it was put in, and a comment you had not finished comes back with its files after a restart ([editor](docs/editor.md)).

### Fixed

- Workflow runtime limits now count active time only, excluding pauses, blocks, queues and daemon downtime; pause and stop reasons distinguish agents from users.
- Long script workflows now continue past 250 tasks while preserving progress, spending limits and active time across restarts.
- The browser extension opens and fills forms that appear with an animation while its tab stays in the background, without taking focus. When a control still cannot be found there, the error says why and what to do. Run `install` again and reload the extension once ([your own browser](docs/browser.md#your-own-browser-extension)).
- A message from another chat no longer waits for the whole response when the queue says `After tools`: the agent reads it after its next tool, without your authority. If the response stops before reading it, it goes back to the queue.
- A chat whose bot names one version of a Claude model shows its effort and context again instead of `n/a`, and its effort can be changed with the keys.
- The list in `/workflows` no longer jumps while agents work: a run changes place only when one starts or ends, and the chosen row stays in its columns with Nerd Font symbols.
- Switching to another chat shows it as it is now from the first moment: no old messages, answered approvals, blank screen or the other chat's model while it loads. The chat you leave stays on screen until then, and choosing several chats in a row ends on the last one.
- A message that arrives while a chat with images is being compacted is kept, and a compaction you cancel no longer replaces the conversation.
- An extension that edits a tool's schema before a request no longer stops the turn on Anthropic and Chat Completions models.
- Asking twice for the same sub-agent while its worktree is being made no longer starts two of them.
- In a question from the agent, Enter on your own answer sends it or goes to the next question. Before, it took the answer's tick off and you had to move to another option. Going back to an answered question keeps your answer highlighted.
- A session list no longer brings back chats deleted, archived or renamed while it was being put together.
- A packed image always opens, also after an update of MendCode changes how images are rebuilt.
- On a large data directory, lists of chats and bots, a chat's inspection, its tree and its sub-agents no longer hold every open terminal while they are put together: the daemon answers others every few milliseconds meanwhile.
- `/usage`, `mendcode storage`, the waste report and the figures of a long chat are read by a short-lived process of their own on a large database: they held the daemon for up to 14 seconds.
- A daemon started by a command run at low priority (`nice`, `taskpolicy`, `&` in zsh) no longer stays slow for every terminal unnoticed: it leaves macOS's background mode at start, `daemon status` and its log say a priority it could not restore, `daemon restart` refuses to replace a normal daemon from such a command, and the next terminal opened normally replaces a slowed one once it is idle.
- "The daemon is slow to answer" no longer blames the computer's memory: it names the process and says whether it is busy or runs at low priority.
- Every line of the daemon's log carries its date and time.
- The side list opens with every bot of the last time, not only those that were drawn, and says it is loading until the real list arrives.
- On OpenAI accounts, fast mode reaches only GPT and Codex models, on every route, and shows Codex priority as unconfirmed until there is proof. Claude Code keeps its own fast mode in the chats where you turn it on.
- `/today` offers the brief again immediately if you cancel before the first answer, without sending it twice when two terminals open it together.
- A sent message no longer appears twice for a moment when the chat updates before the daemon replies.
- Recent keeps Today and other home-folder chats after you switch conversations, even when a message's timestamp is a few seconds ahead.
- A chat can stop the chats it opened, and their children, from the command line. For any other chat it says to ask you.
- Switching chats or opening the diff keeps an unfinished comment or edit on its passage, along with the prompt you had typed.
- Stopping a chat reaches its background grandchildren and cancels sub-agents still waiting to start, without stopping other chats.
- While a call is retried, the working row says whether your computer is offline or the provider is not answering, instead of calling both the same.
- Bot chats run on the model configured for the bot.
- Send now prioritizes your message, and background notices no longer interrupt its answer.
- The right panel no longer jumps: a card that is empty for a moment keeps its rows, so the galaxy's Focus card does not come in under it and leave again. Extensions also stop starting again when Claude Code updates its own marketplace copies.
- A chat that asks another one is warned of an answer it has not read also when a long earlier answer ends with almost the same text.
- Claude's background sub-agents are no longer cut between two messages of a chat with a bot when its notices and yours name the model or effort differently.
- Sub-agents that ended with their Claude Code process no longer stay listed as running, with nothing to open, in the terminal and in the app.
- The pull request reviewer closes a fixed finding that never got a thread on GitHub, and checks again the ones in files the pull request no longer changes. Before, they kept the review red for good.
- The reviewer also checks earlier findings again on a pull request stacked on another one, so a fix closes them there too.
- Shell commands in Claude chats no longer crash or print "job table full or recursion limit exceeded" after the MendCode service was started from inside a chat.
- Claude Code's own sub-agents can list, read and search your other chats when you send them to review one. Writing to a chat, opening one or stopping it stays with the main agent ([sub-agents](docs/agents.md#sub-agents)).
- Your chats stay in the sidebar however many others arrive or change while the list loads, and a list with many unsent drafts no longer fails to load.
- **Go to** finds a chat by a single letter or by any number of words, puts first the folder that has the name you typed, takes the new title of a chat renamed while it is open, and no longer offers projects you hid. `/sessions` and the folder picker of a bot's chat ignore accents too.
- The sidebar stays quick with a long history, however many projects or chats of one bot it has.
- With the queue on **After tools**, an answer from another chat is read after the next tool, together with the others that wait, instead of when the whole task ends. It gives the agent no more permissions, and another chat's request still waits for its own turn ([messages between chats](docs/peers.md)).
- Commenting on an answer no longer turns the replies to English: only your own words decide the language, not MendCode's notices or the quoted text.
- A question from a chat that another chat started says its text once, explains each option, names the chat that asks and takes an answer of your own.
- MendCode keeps answering while a very long chat is opened or read by another agent. Before, every chat could stay blank with "no reply to session.events" until that read ended.
- **All** no longer loses your chats: the ones you wrote in stay listed however old they are and however many chats your agents opened since. The limit of seven days is off by default (`/customize` › Top & side › Recent days sets one) ([sidebar](docs/sidebar.md)).
- [Go to](docs/sidebar.md#go-to) (`ctrl+k`, `⌘K`) searches every chat, not only the newest 200, by title or folder, including the copies of the chats on your hub. A capital or an accent no longer hides a match, and scattered letters fill the list only when nothing holds what you typed.
- A new chat, with a bot or without, can start in any of your folders by typing its name: also those whose chats are old, and those beside your projects with no chat yet.
- Taps, swipes and drags reach MendCode in terminals that do not report every pointer move, such as Termux on Android.
- A terminal opened from Kitty is recognized as itself, so pictures are no longer printed as text over the screen.
- The session API names the field that is too long and its limit, instead of a general error.
- A message full of quotes and line breaks, such as pasted JSON, is no longer refused when it is close to 64 KB.
- A chat is no longer named with JSON, a sentence or the model's own notes.
- A message between chats arrives whole or is refused with its size, up to 8,000 characters. An answer that is too long says how much of it is missing.
- An agent that asks again for something already answered is told that the answer waits in its queue.
- A message you type in a desktop or web app on this computer can get a quick answer while MendCode works, and moves its chat up in the lists. The app has to say that you typed it.
- The live event stream of the HTTP server (`GET /global/event`) opens with a full token only. A token made for sync between devices is refused, because the stream carries the text of every chat.
- A terminal that had handed its daemon over no longer shows `Database has closed` later: the check for new models and the wait for unanswered approvals stop with the daemon.
- A Claude chat left open for more than an hour keeps MendCode's tools.
- Automatic compaction uses the model of the response that just ran, also after you approve a plan.
- Stopping a chat after a restart also removes the tasks its sub-agents still had queued.
- Switching chats while you comment in a sub-agent's thread keeps what you had written in the main chat.
- A network lost in the middle of an answer shows as offline, and narrow terminals keep the countdown to the next try.
- After a restart, every chat whose work was stopped is told, even when there are many.
- From its shell, a session can no longer stop a sub-agent that has more permissions than its own.
- A paste never answers an approval or a question, even when the terminal delivers it in pieces.
- When two chats write to the same one, each gets its own answer: if a response is already for one of them, the message of the other waits for the next.
- A workflow whose history is full ends with the reason instead of waiting forever.
- The finished row of a sub-agent no longer goes missing when older messages load.
- The Sessions tab of `/usage` scrolls to its last row in short terminals.
- A provider that refuses or times out one connection no longer shows your computer as offline.
- Coming back to a chat right after leaving it keeps the text that was still being saved.
- A restart no longer forgets the newest interrupted response when an older one could not be resumed.
- When Codex cannot resume a chat, the error says why and the chat keeps its history. Before, it could start again without it.
- Automatic memory no longer keeps a rule whose quote says the opposite: what is unclear waits for your review.
- An instruction waiting for a sub-agent is no longer lost or run twice after a restart.
- Text restored from a draft never becomes the answer to an open question.
- A chat opened from the saved list uses its current folder.
- The browser checks that the picture under a click by coordinates has not changed before it presses.

## v0.0.23-beta.1 - 2026-12-22

The session list, memory and long chats get most of this release. Chats can be tucked away or left for later, one window opens any chat, bot, project or device, and what waits for you is in one place. A message you write while MendCode works gets a quick answer without stopping the task. Memory merges what repeats and connects by itself, DeepSeek runs through its API, `/context` shows what fills a chat, and every request carries less fixed text.

### New

- `Tab` goes through All, Recent and Search, in the session list and from an empty prompt, which keeps the keyboard; held down, it changes at a readable pace. `/view` still changes the view, and so does `Tab` where the list shows no tabs. `]` and `[` jump between sections.
- Native sub-agents with their own sessions can prepare a context summary ahead of time.
- The session list has All, Recent and Search tabs. Choose their look in Customize under Sidebar & panel. Nerd Fonts add icons to the section headings.
- Recent groups chats by bot and project, keeping the open chat, work in progress, requests, unread replies and chats visited within the past hour.
- Your queued prompts go ahead of ordinary notices, and consecutive peer replies can share a turn.
- Agents can leave a short `needs_you` notice in the owning chat's local inbox without blocking their work.
- Sibling chats keep their creation order when a new message arrives.
- Untouched launched chats finish quietly while their launcher works or waits.
- Folded chat families show the most urgent status and its count.
- The all-project chat list can show a linked pull request on a chat or folded family and keep its last known status during GitHub rate limits.
- Before sending work to a sync hub, MendCode names the missing operation or incompatible version.
- Update checks look beyond the first GitHub page when the requested channel or nightly build is missing.
- `Alt+I` or `/needs-you` opens pending requests and agent notices across chats in the full terminal.
- The AI tells a new chat from a sub-agent: ask for a chat, a session or a thread and it opens one of its own in your list, in the same project too and on the model you choose, and says which of the two it opened.
- Dream shows its current step, pauses and retries. Agents can read the progress with `memory status` without starting another run.
- DeepSeek V4 Flash and Pro are available through the API, with the model name `deepseek-flash` and a context of one million tokens. The reasoning they need to go on with tools is kept only in memory.
- Chats on the DeepSeek API no longer stop with "The earlier reasoning is missing": they go on when the model answered without thinking, after a restart and after a change of model.
- `/acp` offers the official DeepSeek Harness (`dsh --profile acp`) apart from `/connect deepseek`. You install `dsh` yourself.
- In `/setup` and its model list, `c` opens the API providers and `a` the ACP registry. Cancelling keeps your draft without saving it.
- Computer Use says when it needs a direct request from you instead of suggesting another automatic try.
- `/tuck` puts a chat away without deleting it and opens the one right under it in the sidebar: `alt+t` (`⌥T` on a Mac) from the chat or `x` in the list. `alt+g` (`⌥G`), `u` in the list or a click takes it back. `/settle` and `/archive` do the same.
- `/snooze` leaves a chat for later: `2h`, `tomorrow`, `monday 9:00` or no hour. `alt+v` (`⌥V` on a Mac) does it from the chat and `l` in the list; Enter takes the first choice and a number takes another. The chat comes back at its time, when it needs an answer, or when you write in it.
- Chats started by another chat appear under it. Sub-agents show their activity on the parent instead of taking up rows. Opening a visible chat keeps the list in place.
- Write while MendCode works and it answers you right away, under your message, without stopping the task: how it is going, or that your new request is noted. The chat's own model answers from a copy of the conversation, without running tools, and the agent is told what you were answered. On in balanced and full; `/tier quick_replies off` turns it off
- Go to: one window to search and open any chat, bot, project or device, with a tab for each. `ctrl+k` on an empty prompt opens it, and `⌘K` on a Mac once the terminal hands it over (`/terminal-setup` has the setting). `Ctrl+N` on a row starts a new chat there.
- Bots can have a display name with capitals, spaces and accents, separate from their command identifier.
- Bot chats list in one place, under their bot in the Bots section, and Projects keeps only the chats without a bot. Both sections line up the same way, and a bot's name is no longer cut inside a word.
- Every bot row has a new-chat `+` and the `n` shortcut.
- A chat with a Hermes bot through an agent you set up yourself in `acp-agents.json` lists under that bot instead of looking like a plain chat.
- Slash commands look like commands: the name takes the theme's color, the prompt says what goes after it, and the options show up with a phrase each and the current value marked. It works for built-in, package, skill and MCP commands.
- `mendcode bot send <name> "text"` talks to a bot and prints its answer, and `mendcode bot read <name>` shows its last chat. A model can use them from any chat to see who works and pass a message.
- The bots of a Hermes cloud account show what they are really doing there, with their task and recent chats, in a group apart from the ones on this machine. A chat with one runs in the cloud with its own tools.
- `/goal cancel` removes the goal, like `/goal off`.
- What you ask for just now no longer becomes a memory for every project: the agent needs you to say that it lasts ("always", "from now on", "remember"); otherwise the memory stays in that chat.
- Memories connect by themselves in the graph: each one is tied to those about the same topic when it is saved, and Dream ties the ones you already had.
- Dream really merges repeated memories: it keeps the clearest, archives the others (you can restore them) and says how many. Before, its merges were proposed and then discarded. With approval on, they wait for you.
- Memory looks after itself, with nothing to set up, and covers what earlier versions saved. In the full tier Dream runs every night at 03:00 (it needed a time set by hand before; `dreamAt` changes it and `off` stops it). In every tier that uses memory, a daily pass without a model archives exact repeats and connects memories.
- An agent that saves what is already saved in other words gets the existing memory back instead of adding another.
- A command that hangs no longer keeps a chat waiting in silence: after 5 minutes without any activity the chat is told which program is stuck, also when a Claude Code sub-agent started it. Servers, watchers and polling loops do not count, and nothing is stopped for you.
- In the full view, git commands show what they did: files by state, commits, added and removed lines, and where a push went. Open the card for the raw output.
- The same for GitHub's `gh` (pull requests, checks, runs, issues and releases), for installing packages, and for tests and type checks that fail: each failing test with its error and place, each error under its file.

### Changed

- `/context` has a new layout: one bar up to the point where the chat compacts, parts that add up to what is used, and your largest messages and files. In Claude Code chats it lists the real MCP servers, agents, skills and memory files, and counts only what is there since the last compaction.
- Confirm a specific first-turn assignment once when opening a session in another trusted project. This does not grant extra permissions.
- Active keeps recent chats visible for one hour after their last visit or activity, up from ten minutes, and those with an answer you have not read until you open them. In the quiet view, idle bots start folded.
- Opening a chat or queueing a message keeps its place in the sidebar; it moves up when the AI's turn starts.
- The queue's controls sit in its frame, with the short answer under each message.
- `ctrl+z` no longer takes MendCode off the screen with one press: the first says what it does and the second suspends it. A window opened without a shell is never suspended, because nothing could bring it back.
- The sidebar ends with two folded groups, Later and Tucked away. Active beside New chat (`w` in the list) keeps the current chat and shows bots and chats working or waiting for you. It remembers your choice without filtering search.
- Go to opens with recent chats, bot icons and shortcuts to bots, projects and devices. The same key moves down while the window is open, and a chat that works or waits for you says so.
- Native and Claude Code sessions can finish short turns before packing context and pack during longer work, with limited extra room past the compaction point.
- The row of a code graph's file outline reads `Graph file` instead of `File API`.
- The model keeps a visible plan only for long work with several parts. A single fix or feature goes straight to the code, so short tasks take fewer model calls and fewer tokens.
- Minimalist knows the project's files from the first message and makes its changes in fewer steps, so a task sends fewer tokens. `/tier orientation off` turns the file list off.
- Every request to a model carries less fixed text: about 1,400 tokens less in balanced and 390 less in minimalist (first request, gpt-6-luna). Tools and modes are the same; long tool descriptions and repeated rules were shortened.
- With a ChatGPT login, pictures are made with `image_gen` in every tier, found when asked for, instead of a provider tool sent in every request. `/tier image_default off` turns it off.
- The first message to a bot of another app answers sooner: its process starts while you write instead of after you send, and ends by itself if nothing is sent. A bot of yours also starts each turn faster when you keep many chats.
- `/btw` is a small card in the prompt's place: the prompt changes color as you type the question, the answer appears in the same card, and Esc leaves the chat as it was. To keep it in the right panel, add a `sidechat` card there.
- A goal's card is a line across the chat with its state in the middle, and the objective, time, tokens and `pause`, `edit` and `cancel` buttons centered under it. `goal · continuing` is no longer repeated on every turn.
- `/new`, `+ New chat` and `N` open that same window on your projects, with the open folder first. `Tab` now changes the section; the hub's folders are under Devices.
- `/whatsnew` opens with what is worth trying in this version: an example as you would see it, its command ready to try, and every change one key away. It calls a model only if you ask with `p`, after showing the cost.
- The footer no longer says `Build`: it names only plan mode or an agent you chose, in every view.
- `/memory` shows what MendCode knows, where it came from and when it is used. Graph opens on every memory drawn in named groups, with the links of the selected one standing out, and becomes a readable list on a small terminal.
- Pending asks about one proposal at a time, with what would change, why and who proposed it, and Dream reads as a journal by day: what each run read, saved, left for you and did not keep. The keys are the same.

### Fixed

- **Needs you** lists what a sub-agent asks, and a notice you open can still be read whole, with its link.
- Tucking away the last chat of an external agent opens a new one with that agent, and a chat that merely uses one of your agents stays in its folder.
- After a lost connection, a chat that got a message meanwhile moves to its place in the list, and **Go to** never starts on the chat already open.
- With DeepSeek, a sub-agent no longer makes its parent lose its earlier reasoning, and setup calls no external agent official by its name alone.
- An instruction you took back or rewrote before it was read never lets the agent save a memory for every project.
- A plain "yes" in another chat brings its short result back to the chat that asked.
- A program tied to one folder can no longer bring back chats of another one by tying its own to them.
- A quick answer that was being written when you took one of the messages back no longer carries it to the agent.
- In a remote terminal, clicking the first folder of **Go to** opens that folder, not the path typed so far.
- With Codex, a task you approved and cancelled before it was sent leaves nothing approved for the next message.
- A chat opened with an effort that does not exist is refused, instead of opening on the default model.
- When Claude Code cannot compact, its running process goes back to its normal compaction point, and a compaction long after the last call is no longer missed when the chat resumes.
- Making the window taller while reading near the end no longer hides the last row without the button to jump to it.
- A queued message you take back or rewrite no longer reaches the agent through the note about its quick answer, and a quick answer never starts a web search or another tool the provider runs.
- Quick answers in Claude Code chats respect the budget, and what a failed one cost is counted.
- `/context` no longer shows a message or a file larger than the whole context, and keeps the provider's count of the last call apart from Claude Code's estimate.
- With several text boxes on screen, a click gives the typing to the one clicked, `ctrl+c` copies what you selected last, and a box scrolled away from its cursor shows none.
- A program tied to one folder can no longer tuck away or snooze chats of another folder.
- Pressing `x` twice quickly on the open chat no longer leaves you in one that was just put away, and an undo pressed while a move fails takes back nothing older.
- Another hour for a snoozed chat is now the hour of the chats that went with it, two chats snoozed by name each come back at their own hour, and searches and filters work in Later.
- `mendcode bot send` waits for the whole list of bots, prefers a bot's id over a name another one shows, and asks which one when two share it. An agent on another machine is no longer taken for the local bot of the same name.
- A Hermes link moved to another account shows nothing of the account before.
- A plan takes keys only once it is on screen, and a remote terminal starts in exactly the path you typed.
- Dream no longer drops a memory you wrote or pinned as a repeat, a merged text waits for you when what it absorbs may not go, and with memory off no scheduled run reads your chats.
- Two memories that say almost the same with a different condition or order are no longer taken for repeats.
- Messages from a script or a bot no longer count as you having written in the chat, and get no quick answer; neither do your own `/commands`.
- A secret in a long command stays hidden in notices, also where the text is cut.
- An answer to another chat reaches it only when it is about what that chat asked, not whatever you write next.
- Text pasted while a question waits goes to the question, and "to chat" in the side chat puts its card away.
- A chat a sub-agent started keeps its row in the session list, and turning Active on moves the keyboard to the open chat when the row it was on leaves the list.
- With an image provider that lacks its key, a ChatGPT login still makes images.
- A plan the agent opens for review no longer leaves the chat in plan mode when you close it: the chat goes back to the access you had, and a question asked in plan mode gets an answer instead of another plan.
- Packing a chat's context no longer makes a model alias, or an answer already given, show an older version of the model.
- Two projects whose folders have the same name can both be registered, and a folder that cannot be registered says why.
- A chat opened from another folder no longer stops to ask whether it may do the task it was opened for. Its permissions stay the same, it is told to always ask you before deleting, publishing, deploying, spending, writing to people, using credentials or changing permissions, and messages from other projects' chats that did not open it are treated as before.
- With the `After tools` queue, messages sent from the desktop app join the running turn after its tools again. They waited for the whole turn to end because the app names the chat's model and agent in each one; now only a different model or agent waits.
- You can select and copy with the mouse or `ctrl+c` in the Scratchpad and the other boxes you write in: the side chat, plans and their comments, commit messages, pull request fields and your own answers. The text comes out without the breaks of the wrap.
- After a chat's context is packed, the footer keeps naming the Claude model that is running instead of an older one the chat used before.
- The `[not finished]` line a chat uses to tell another one that its work goes on no longer shows in the transcript, copies or exports.
- A chat opened by another one that stops with a question now appears in Needs you, and the chat that opened it tells you. Worktrees of one repository are marked as one project.
- Delivered messages show a quiet header instead of a badge and no longer offer Send now when nothing is waiting.
- The agent list looks up missing activity in recent history without opening a child chat.
- Active sub-agents stay visible in long task lists and refresh after reconnection. Scrolling through a long streaming answer avoids repeated layout.
- Quick replies can see images attached to queued messages when the quick model supports vision.
- Claude Code no longer reports a missing answer for a dedicated compaction turn.
- Sub-agents launched together appear sooner, and long replies with diagrams and single-line display equations stream more smoothly.
- A Hermes bot with only a pending delegation no longer shows as working.
- Moving between chats no longer fails while no chat is open.
- With Claude Code, the summary written while you work is also used when it runs several tools at once, so the turn no longer stops to compact in those cases.
- A pinned Claude version, such as `claude-opus-5-6`, follows the context and compaction point you chose for its family, unless it has its own setting.
- A message sent to a Claude Code chat that is already past its compaction point is answered first and compacted afterwards, while it safely fits the model's window.
- A bot set to an exact Claude version, such as `claude-opus-5-6`, no longer fails with "runs on Claude Code, not on MendCode's own engine" when its chat started on another model.
- Resizing the terminal window no longer blinks or leaves the screen empty: the chat, the sidebar and the panels follow the edge while you drag it, and the text you were reading stays in place.
- With Claude Code, approving the plan of a message sent to the plan agent lets the rest of that answer work with the access you chose.
- Approving a plan no longer takes a chat off its own agent when that agent has a tighter access limit: a read-only agent stays read-only.
- A Claude chat that ran many sub-agents in the background no longer stays marked as working after all of them ended, and the long ones keep showing their work.
- Chats that write to each other no longer leave one waiting: a message a busy chat reads while it works gets its answer, a message that never arrived is reported, and when the other chat has to ask you first, the result after your answer comes back too.
- A chat that waits for you shows it in the list again: with Nerd Font glyphs the `?` was blank, and so were the ✓ and ✗ of other rows. A chat on another machine now also says whether it waits for an approval, an answer or a plan review.
- A notice tells you when another chat starts to wait for you, here or on another machine, and opens it.
- An approval in a chat of yours waits until you answer, also while you are in another chat. It was rejected after 10 minutes and the work stopped.
- Nightly memory runs waiting for your chats to rest no longer keep MendCode's memory from being freed or hold back a restart.
- A bot whose app does not answer says `offline` instead of `idle`.
- Reading a bot's chat in its own app works again from the sidebar and the bot's page.
- A message you send shows in the chat at once, even while MendCode is busy.
- A plan that was waiting before you opened its chat shows the full plan page, and its keys do what the page says.
- Deleting a chat with a lot of tool output no longer freezes every other chat while it is cleaned up.
- Pressing Esc many times while MendCode is busy stops the turn once, puts the message back once, and says it is stopping.
- `/changes` shows your edited files first in a folder with thousands of untracked files, and opens faster there.
- Chats on Claude Code wait less at a compaction: the summary written ahead is kept between turns, and one still being written is no longer thrown away.
- A bot's chat shows the model you picked in it when you come back, and the default effort of a model whose bot names none instead of nothing.

## v0.0.22 - 2026-12-19

Sync, chats on another machine, long conversations and the extension platform get most of this release. `mendcode move` takes a chat to the sync hub with its project's work in one step, and messages, `/compact`, permissions and the chat's own settings act on that machine, wait while it is away and say so; `/ports` forwards a port of a remote chat to this one. Compaction summaries are written in the background, so long chats go on without a wait, and prompts reuse the provider's cache far more. Goals keep one plan and retry a failed turn, memory follows the prompt, every edit's syntax is checked, and sub-agents report back in their parent's chat. Extensions can add views, sidebar sections, footer segments, settings rows and notices with actions. `/restart` into a new build is faster, an open terminal only switches when you ask, and commands run in Git Bash on Windows. The items are listed under v0.0.22-beta.2 and v0.0.22-beta.1.

### Upgrade notes

- Same code as v0.0.22-beta.3.

## v0.0.22-beta.3 - 2026-12-19

Long conversations and chats that run on another machine get most of this release. Compaction summaries are written in the background, so long chats go on without a wait, and prompts reuse the provider's cache far more. Goals keep one plan and retry a failed turn, memory follows the prompt, every edit's syntax is checked, and sub-agents report back in their parent's chat. Messages, `/compact`, permissions and the settings of a chat on another machine act there, wait while it is away and say so, and `/ports` forwards its ports to this one. `/restart` into a new build is faster and cleaner, an open terminal only switches when you ask, and the left session list is calmer to read.

### New

- The side chat (`/btw`) has buttons for a new chat, earlier ones, its size and closing. It shows what its tools printed, suggests first questions, and sends an answer to the main prompt as a draft with `↗ to chat`.
- After an edit, MendCode checks the syntax of the changed TypeScript, JavaScript, JSON, YAML or TOML file. A clean file adds nothing; a broken one adds the file, line and column of the error to the tool result so the agent fixes it right away. `/tier syntax_check off` turns it off.
- An MCP server in your own or a trusted project's `mcp.json` can take an `/env` credential through `${NAME}` in its `env` and `headers`; a changed value restarts the server at its next use.
- `/goal off` turns a goal off, and the card shown when a goal starts says how to pause it or turn it off.
- The agent can run a command that needs admin rights itself instead of handing you a `sudo` line to paste: you approve that exact command on its own card in your terminal, then sign in in the system's own dialog (macOS administrator dialog, Linux polkit). MendCode never sees the password, each command asks again, and nothing stays elevated afterwards. Sub-agents, remote devices, peers, bot channels and SSH or headless sessions cannot ask; plain `sudo` in the agent's shell is refused and points to this way.
- A chat can install a profile from a local folder, or update an installed one to a newer version, with one approval card. Big profiles with many scripts are no longer sent to the terminal: the card lists the first runnable files, says how many more there are, and is voided if anything changes after it.
- `/profiles` manages profiles from the terminal: `i` installs (pick a folder with Tab, read what it adds, Enter), `u` updates from the profile's source showing old → new version, `v` and `d` remove several after one confirmation with `z` to undo, and `t` opens the Trash to restore. `/profiles install|update|remove|restore|trash` open the same steps.
- Packages and extensions can read the memory that applies to a task (`memory.recall`, `api.memory.recall`, `mendcode memory recall`) and propose a learning that always waits in Pending with its package, session and evidence (`memory.contribute`), at most 10 per session.
- Dream keeps a short profile of your standing rules, such as the language to answer in, and every prompt carries it first instead of many near-identical memories, so the memory part of each prompt is smaller and your general preferences always apply. When you edit, move, archive or delete a memory, the rule written from it goes too. Packages that read memory get the profile first.
- The agent can read memory status and a preview of what the next prompt carries, from its shell (`mendcode memory status|preview`) or with the `memory` tool's `preview` action; editing, deleting and settings stay with you.
- MendCode's own engine now writes the compaction summary in the background before the context is full and swaps it in with no wait; a ready summary is also installed as soon as the chat is idle. The footer says when a summary is being written or ready. `/settings` > Compaction, `/compaction mode` and `mendcode compaction` choose between ahead, classic and off and adjust when it starts and swaps.
- Pasting an image shows it in a card over the prompt, with its format, dimensions and size. It closes when you go on typing and comes back with the cursor or the mouse on its `[Image #1]`. `/customize` > Image preview turns it off.
- New models show up by themselves: MendCode refreshes the ChatGPT list and your API providers' lists a minute after start and every hour, retries sooner after a failed refresh, and says `New model available: … · /model to use it` once. `mendcode models --refresh` now refreshes the ChatGPT list too.
- MendCode can be installed with npm (`npm install -g mendcode`), Homebrew, Scoop, winget, the AUR (`mendcode-bin`) and Nix, and every stable and beta release carries a `.deb` and an `.rpm`; each channel opens with the first release after it is set up. A copy a package manager installed is updated by it, and `mendcode upgrade` names that manager's command instead of replacing it.
- You can add your own emoji, still or animated, with `mendcode emoji add NAME FILE|URL`, and share them as packs (`mendcode emoji pack import|export|rm`). `:name:` shows the picture in kitty, Ghostty, WezTerm and iTerm2, and stays as muted text elsewhere; `/emoji` lists them.
- Typing `:name:` in the prompt becomes the emoji (`:fire:` is 🔥), and `:` plus two letters lists matching names to pick with Tab or Enter; code, URLs and paths are left alone, and the Emoji shortcodes setting turns it off.
- Computer use now works on Linux (X11) and Windows as well as macOS: the same tools list apps, read their accessibility tree, press, type, click, send keys and take screenshots. On Wayland, apps can be listed and observed, and the tools say plainly that control and screenshots are not supported there yet.
- `mendcode sync status` shows since when the hub is offline and how many commands wait, and both it and the hub warn when the hub's data or temp disk is nearly full.
- `/ports` and a click on a loopback link (such as `http://localhost:5173/`) in a chat that runs on another machine now forward that port to this machine and open it, through the connection the chat already uses. Nothing is forwarded until you click or ask, and a forward ends when you leave the chat or close the terminal.
- The browser extension can now organize all your open tabs (groups, order, pins, duplicates, bookmarks) after you approve a plan, with undo; it is off until you turn on "Let MendCode organize my tabs" in the extension popup, and the updated extension asks for the bookmarks and sessions permissions.

### Changed

- When a background sub-agent ends, its parent's chat shows one row at that moment among the tool calls: how it ended, its title, the model, a line of its answer (or why it failed or stalled) and how long it ran. A click opens it, each later run gets its own row, and reopening the session shows the same rows. The internal notice the model reads is no longer shown as text.
- The Agents list under the prompt now shows only sub-agents that are running or waiting: one that ends leaves it after a few seconds, and the list hides when none are left. Finished ones stay in the chat and in `/tasks`.
- A finished compaction is now one divider in the transcript, like the goal's, instead of a large box: it says whether it was automatic or manual, how full the context was before and after, and `/compaction`. A click on it opens the compacted memory underneath.
- A Claude Code sub-agent's Edit, MultiEdit and Write now show their diff in its thread, with your diff settings, as MendCode's own edits do, instead of Claude Code's "file has been updated" line; reopening the session shows the same diffs.
- `Home` now goes to the very start of a long chat in one press, reading the earlier history as it goes, instead of stopping at what happened to be loaded; `End` and the jump-to-latest pill go back to the newest output, and a scroll down on the way stops it. In vim normal mode `gg` and `G` do the same on an empty prompt. A sub-agent's thread moves the same way.
- The jump-to-latest pill counts the new messages that arrived below (`↓ 3 new`), not their rows, and the top of the chat says `↑ earlier`, `loading earlier…` or `start of session` in the same words everywhere.
- A credential you save, change or remove in `/env` now reaches sessions that are already open, with no restart: Claude Code gets it from its next Bash command, even mid-turn or while its background agents run; Codex, pi and ACP agents from your next message. Agents are told so and no longer ask you to restart the session or paste the value.
- A goal keeps one plan from start to finish: each automatic turn carries the plan's steps, every message you sent since the goal started and how the last turn ended, so the agent goes on with the next step instead of writing a new list, and what you ask mid-goal comes before the original objective. Turns that drift into side checks are sent back to the plan.
- A goal whose turn fails retries it on its own, twice with a short wait, instead of stopping until you write; sub-agents it started keep running and their results still reach it. If it keeps failing, the goal stops with the reason and `y` continues it.
- Claude Code sessions no longer stop for about a minute when their context compacts: the summary is written in the background before the compaction point and swapped in when Claude Code compacts. `/compaction mode classic` keeps the old behavior.
- Every archived memory now records a short reason, and replacing a memory (accepting a Dream update, or merging a duplicate) links the kept memory to the replaced one as `supersedes`.
- Dream tries a model call up to three times when the provider cannot be reached, with growing waits, and never retries a login or request error. If it still fails, `memory status` shows the failure until a later run succeeds.
- The memory review reads every message you wrote since the last review, not only the first and the newest, so rules you state mid-conversation or show by correcting the agent are remembered, and kept for every project when they are about how you work. It no longer saves the progress of the task at hand.
- Dream's nightly run reads only the conversations that changed since its last completed run, instead of sending the same ones again every night; a run you start reads them all.
- Dream merges saved memories that say the same thing, keeping the clearest one, even when they are old.
- Memory review no longer saves the same rule again in other words: a new memory that says almost what a saved one says refreshes it instead, the reviewer is shown the closest saved rules so it does not repeat them, and a rule that names one of your projects is saved for that project instead of for every chat. A correction that turns a saved rule around ("never" where it said "always") is kept as a new memory.
- Memories injected into a chat now follow the prompt: unrelated saved memories are no longer added as filler, and a memory kept from an earlier turn drops out a few turns after the conversation stops matching it.
- The model now reaches for MendCode's own tools and plain system commands (grep, sed, awk, jq, find on macOS and Linux, PowerShell on Windows) before writing a Python script, and uses Python only when the project does, the task needs it or you ask.
- The left list loads all your projects and bots as soon as MendCode opens, also beside a page such as the folder trust question and while the mouse moves, instead of showing only the open folder until then.
- ChatGPT chats now send the stable part of MendCode's instructions as the first message of the conversation, where newer models cache it, instead of re-reading it uncached on every call; the memories picked for your latest prompt stay apart so a new one does not reset the cache.
- With many skills installed, the model is now told the name of every skill, not only the ones whose descriptions fit, so a skill you ask for by name is no longer missed.
- Sub-agents a chat starts no longer appear and disappear as chats of their own in the left list: they stay counted on their parent's row, so the rows no longer jump and a click opens the chat you aimed at.
- Claude Code chats now count everything a turn used: its sub-agents (foreground and background) and its compactions, each under the model that ran it, with reasoning taken from Claude Code's own totals. Usage for Claude Code chats that use agents reads higher than before because those calls were missing; turns recorded earlier keep their old figures.
- "Tokens" now means the same everywhere: input, output, cache read and cache write. The footer's today count no longer adds reasoning a second time and now includes calls outside turns (titles, memory), and `mendcode usage`, its model and engine rows, lifetime, peak day and top sessions count cache like the usage page. Reasoning is shown as part of output, not as extra.
- `mendcode usage recover` on a Claude Code log now also reads that session's sub-agent logs beside it, so you can add the sub-agent usage older Claude Code turns left out; as before it only adds what is missing, and `undo` removes it.
- Switching between a session and its sub-agents, or from one sub-agent to another, is quicker and no longer flickers: the sub-agent appears whole in one frame, with its name, its parent and the Agents strip, instead of a placeholder name and a chat that grows page by page. A long sub-agent opens without reading its whole history first.
- The left list marks only the chats that run on a hub with the remote mark; a project's header no longer shows it, so a local project with a few remote chats no longer reads as remote.
- The daemon removes the empty chats left from earlier runs faster when it starts on a large data directory, and the same chats are removed as before.
- The daemon starts as fast on a data directory with years of chats and attachments as on a new one, so `/restart` into a new build and `mendcode daemon restart` switch over without a wait of several seconds. A restart also no longer waits while sync retries a hub it cannot reach.
- Computer use gives the model more time to think: an action can use an observation up to two minutes old, and a session stays open for three minutes without a call. A different app or window, or a minimized one, is still refused.
- Emoji follow the tiers: minimalist has no `:name:` shortcodes and no custom emoji, balanced turns `:name:` into emoji but leaves custom emoji out, and full has both, with packs. Below full the terminal no longer looks at the emoji folder, and the agent no longer offers to add emoji there; `/tier emoji_shortcodes on` and `/tier custom_emoji on` bring either back, and the Emoji shortcodes setting still turns them off.
- Writing `fanout` in a prompt asks for a workflow only where the workflow tool exists (balanced and full); in minimalist the message goes as written.
- Quota readings stay current without spending quota: MendCode reads ChatGPT's usage page and Claude Code's `/usage` by itself while a terminal is open. A window the provider resets early is said at once and marked `reset` in the footer, and ChatGPT's credits are kept with the reading. The footer and `mendcode usage --quota` show the resets ChatGPT granted you and when the nearest one expires, highlighted when one expires within a day.
- Installs that never chose a tier now give Claude Code, Codex, pi and ACP sessions MendCode's tools, the same way native sessions there already get the code graph. Minimalist still leaves them out; `/tier harness_tools off` turns them off.
- `mendcode worktrees add` no longer starts the daemon: the worktree is made right there, whether a daemon runs or not.
- Claude Code, Codex and pi sessions reach for MendCode's code graph and memory the way native sessions do: Claude Code now sees the graph lookups and `remember` from the start instead of behind its tool search, and pi gets MendCode's tools for the first time, with the same guidance every harness shares.
- The code graph works in large projects: it no longer counts agent worktrees, second clones, vendored folders or `.graphignore` matches as source, it indexes a nested repository's own code, and a project over the file limit gets a graph of its most recently changed files instead of none. The footer then says how many files it holds of how many and suggests `/graph scope <dir>`, the new command that limits a project's graph to chosen folders.
- When several agents work in one checkout, a shell result that another call overlapped now says who ran what and which files changed meanwhile, only when that can show in the result (a diff, a status, a test or build run, a moved HEAD), and two edits of the same file at once, or an edit from a read another agent made stale, are refused with the reason instead of overwriting. The terminal shows the note dim under the card, the Agents strip marks sub-agents sharing a checkout, and `/tier overlap_notes off` turns it off ([overlap notes](docs/overlap.md)).
- Switching to a new build is faster on a machine that syncs with a hub: the old daemon no longer waits for a sync round or a configuration check before the new one can start, and the new daemon does not repeat the configuration check it just ran. A terminal still on the previous build no longer restarts a daemon that is already on the new one.
- `/restart` switches to a newly installed build at once even while the chat is answering (unless this terminal runs the daemon itself): the answer keeps streaming in the new build. The chat reopens scrolled to where you were reading, and a new build that cannot start is refused before anything closes, so the terminal stays usable.
- The terminal uses much less CPU while many sub-agents work: a sub-agent's step lays out only its own card, events no longer measure the chat while you follow the bottom, another session's sub-agents no longer redraw the screen or reload the open chat's panel, and a session moving from tool to tool no longer asks for the list of background work. The daemon answers the panel's agent tree faster for chats with no sub-agent sessions.
- The sidebar's Active button no longer spins while sessions work: its mark stays still and the rows show what is running. Its number now counts only the sessions the list can show, so a session in a folder the list never draws (a hidden project, a dot or temp folder) no longer inflates it or keeps the screen redrawing.
- A message sent to an idle hub chat shows in the chat at once as a sent message, as in a local chat, instead of first appearing in the queue; if the hub holds it or refuses it, the message says so under itself.
- Worktrees MendCode makes for tasks, workflow agents, loops and sandboxes now share their files and `node_modules` with your checkout where the disk supports it (APFS, reflink file systems), so a new worktree takes almost no space and needs no reinstall. A new worktree is refused when the disk is nearly full, and `mendcode worktrees list` and `size` show the free disk.
- Worktree cleanup now also covers isolated task worktrees and the item worktrees scripts make under `.mend/worktrees`, keeps any worktree a running process works in, and runs ten minutes after the daemon starts as well as daily. Worktrees whose work is on their own branch can go once clean and idle; ones that must stay lose only their idle dependency and build folders. `mendcode worktrees add` makes a light worktree for your own scripts.
- A native session now offers `image_gen` without any `image_generation` setting when a ChatGPT login or an OpenAI key exists (balanced and full tiers; minimalist and `enabled: false` keep it off), and searching for an image tool with no login or key says what is missing.
- An OpenCode agent started by MendCode now asks before edits, shell commands and fetches, so ask mode holds for it; in full mode MendCode still approves them at once.
- Codex's ACP adapter now follows MendCode's permission mode: full runs in its full-access mode, every other mode in its read-only mode, where it asks before edits and commands.
- An ACP agent that needs a sign-in now names its own login command (`kimi login`, `opencode auth login`), also when it asks only once the message is sent.
- `mendcode --help`, `--version` and `mendcode <command> --help` answer at once: the binary prints the help it captured when it was built, without loading the rest of the program. `mendcode customize --help` now prints its help like every other command instead of a usage error.
- A turn takes less CPU: a command the terminal sends after a pause (the prompt, the end of a turn) no longer recompiles the daemon's whole command handler, the home screen's logo is no longer rebuilt on every typed key, and the terminal frees a frame's garbage with a light collection, keeping the full one for every fourth.
- A chat on a sync hub that cannot be reached now says so: a line over the prompt ("vps offline since 1:33 AM · retrying"), a note in the queue box, "hub offline" in the footer, and the working line reads "last seen working" instead of looking live.
- Send now, steer, cancel and approval answers on a hub chat that cannot be reached are kept and sent once when the hub is back, and say so on screen; a stop is refused at once with the reason.
- With Nerd Font glyphs, a chat that runs on another machine is marked with a cloud instead of `@` in the session list and on the workflows page.
- After a chat sends a message to a chat of another project, it can read the answer to that message without asking again; later answers of that chat, written for someone else, still ask first.
- A link to a port on this machine (such as `http://localhost:5173/`) that nothing answers now shows muted with "(not responding)" after it. It is checked only while it is on screen.
- A chat that runs on another machine now tells its model so, in one short line: `localhost` in its answers is that machine's, and a dev server it starts reaches you only through the `/ports` forward.
- In the compaction arcade, the ball in Breakout and Pong now glides in smaller, more frequent steps at the same speed, Pong's ball is easier to see, and Breakout's ball crosses less from side to side, so you can follow where it is.
- A message for a chat that runs on another machine shows at once, stays as a waiting row while that machine is out of reach, and comes back to the prompt with the reason if it cannot be sent; it no longer disappears. Such a chat keeps showing its own model while that machine is away, not this machine's default.
- A message sent while the link to the daemon or hub is down is kept once, shown as waiting ("offline · will send when reconnected") and sent by itself when the connection returns, without being queued twice or left in the prompt.
- With `loginShell` on, the login shell now runs once per session and its environment is reused, so each command starts faster. If that cannot be done, commands run in a login shell as before.
- On Windows, commands run in Git Bash when Git for Windows is installed (set `shell` to keep PowerShell).
- Command output filters also fold progress lines of `cargo`, `npm`/`pnpm`/`yarn`/`bun` installs, `pip install` and `go build`; errors and summaries stay and the full output remains readable.
- When the model asks for several reads, searches, code lookups or web fetches in one step, they now run at the same time (up to six), so the step finishes sooner. Edits, commands and anything that asks for approval still run one at a time in order, and results reach the model in the order it asked.
- Session sync no longer polls: a hub tells the device when it has news, an idle device sends it nothing and does no scanning, and what changes on this machine (a rename, a finished turn) is sent as it happens. Comparing a machine's configuration with its hub for the first time is several times cheaper and gives the thread back as it goes, and a hub checks a remote token once per change instead of once per request. An older hub is still polled as before.
- The keys 1-4 on the `/permissions` page now pick ask, smart, edits and full, the same order as the command palette and `/permissions <mode>`, and the page lists the modes in that order. A mode change says `permission: <mode>` once the chat's own machine has applied it, and a change waiting for an unreachable machine says so. The default-permission setting now says it only covers new chats started on this machine, never a chat that exists or one a sync hub runs.
- `/restart` into a newly installed build is faster and cleaner: the slash menu closes and "switching to the new build…" shows over the prompt, the screen keeps the chat until the new build paints it, the new daemon starts while the old one stops, and a wait for the daemon shows as a dim line at the bottom of the screen instead of text printed into the prompt.
- The left session list is calmer to read: project names stand out, ages and counts line up in one muted column, titles break at a word, a remote project shows a small `@` instead of its hub's name, `+` appears only on the selected row, the open chat is highlighted, and projects you have not used lately start folded. The earlier look stays available as `sidebarStyle: classic` (`/customize` › Sidebar look).
- An open terminal no longer restarts by itself when a new build is installed: it says so above the prompt and switches only when you type `/restart`.
- `/restart` is quicker and smoother: the chat comes back in one frame with its history, sidebar and panel in place, the window title no longer flickers, and slash commands answer Enter sooner.

### Fixed

- A message waiting for a hub that is out of reach no longer holds back your messages to other chats, and reading older history never takes it off the screen.
- The side chat made large leaves the chat its room when the session list is open, `/profiles` left during an install comes back to its list, and `mendcode emoji list` also names empty packs.
- An open page stays with its chat: switch to another chat and back, and `/reviews`, `/settings`, `/usage`, `/changes` and the others return with their tab, row and filter. Pages that show secrets or a key being typed do not.
- The approval for changes to your browser tabs names every tab and where it goes, and a plan too long to show whole is refused. Undoing one reopens the windows that closed with it, and works once.
- With the sandbox on, your login shell's profile runs inside it too. Variables your profile removes stay removed, and a profile with very large functions keeps them.
- A command that starts a sub-agent from a paired device keeps that device's tool limits, and a device that changes a hub's model roles is answered with those only.
- An undo, a fork, a merge, a compaction or a command whose answer was lost with the hub's link is not sent a second time: the screen tells you to look at the chat first.
- A message that waited for the hub and could not go comes back whole, with its images, files, pastes and comments, and the next message no longer carries its comments.
- A paired device can merge a fork of a hub chat back, as its other changes to the chat.
- A forwarded port works again after the hub's link dropped, and one asked for in a chat you left is closed. A program that ends its side still reads the answer, and a server that speaks first is heard.
- Two tab plans or undos sent at once run one after the other, and a credit reset keeps the count the page gave.
- Moving a chat with its code to the hub can be repeated when its last step failed, and turning the hub off ends what paired devices were waiting for.
- Reading the reply of a session in another project gives its final answer, not what it said on the way.
- The consolidated memory profile keeps each rule until another one covers its memories, never brings back a rule whose memory you edited, and saves again the memories of a rule it drops.
- Memories carried over from earlier messages stay for their three messages, however many steps an answer takes.
- A profile folder given with a Windows drive (`C:\…`) is read as a folder, and reading a big profile for its approval no longer holds the daemon up.
- The same read asked twice in one step is no longer refused as a repeat, denying one of several calls running together stops the others, as does one that breaks, and web pages are read in parallel.
- On Windows, `mendcode upgrade` waits a few seconds for a program another one still holds instead of failing at once.
- A worktree kept past the disk limit is removed only when it has no ignored files of its own and no program runs in it.
- An edit to a file another session changed since you read it stays refused until the file is read again, also for files a patch deletes or moves.
- A failed Claude Code edit no longer makes the next one look like two edits at once.
- A message waiting for another machine stays in the chat when someone else's message arrives first, and shows once.
- `last seen working` shows only for a chat that was working when its hub went away.
- A new worktree no longer takes the dependencies of a checkout that has a lockfile or package the worktree's commit does not.
- `/graph scope` can pick a worktree, `.graphignore` leaves out nested repositories too, and a very large folder keeps more of its newest files.
- A headless run follows a turn that resumed after a usage limit even when the connection dropped meanwhile.
- The agents card follows sub-agents that started before you opened the terminal, and an older list never replaces a newer one.
- The image size set in the settings is used with a ChatGPT login too, and an image whose request failed is no longer saved.
- Custom emoji: a GIF too large to decode is refused, downloads only reach public addresses, selecting text beside an emoji copies what is drawn, and one replaced under its name shows at once.
- `:name:` stays as typed inside code with several backticks and inside nested fences.
- `mendcode upgrade --check` names the npm command of your channel, so a beta is not replaced by the stable build.
- Computer use on Windows and Linux stops typing when another app comes to the front, and never sends a key to a password field that has the focus, nor on Linux to a field the app tells nothing about. A click goes only to the app: with another window over the point it is refused.
- Computer use on Windows takes screenshots again.
- Approving a workflow task from the chat approves exactly the request shown, never one that replaced it meanwhile.
- Commands that run as admin: only a program in the foreground of a terminal on this machine can approve one, never over SSH; each card belongs to its own call; what a command leaves running in the background is stopped when it ends.
- /profiles: the Trash restores the copy you select, an undo that only partly works says so and can be repeated, and an install that ends late no longer closes the next form.
- Turning sync off on a hub tells the chats that were waiting for a device's answer.
- Undoing a browser tab change also brings back windows that emptied along the way, and a refused message with many comments loses none.
- Claude Code compaction ahead never uses a summary of messages that were changed since.
- A goal keeps two similar steps apart, and a sub-agent's brief or todo list no longer enters the goal's plan.
- Extension rules about reads also cover files with unusual names, such as one with a line break.
- Saving a credential no longer cuts the MCP calls that are running.
- Computer use can look at a running app on Wayland, and text with accents or emoji is typed whole on Linux.
- Reading usage stays free when a limit is reached or Claude Code is old, and a model list that could not refresh says why.
- The syntax check after an edit accepts every valid TOML date and time, and names the line of a JSON or TOML error again.
- Read-only workflow tasks no longer stop for approval on reads: a task reads outside the project when the chat that started the run could, and a repeated call is refused for the model to adapt instead of waiting. When a task does wait, `/workflows`, `workflow_status` and `workflow_events` say which tool asks and for what, and the starting chat can approve it with `workflow_control` after you confirm there.
- A picture a Claude Code background sub-agent reads shows as a Read card with its image, live and when the session is reopened, instead of `[image]`.
- A ChatGPT or GitHub Copilot turn that needs a fresh sign-in token while the network is down no longer fails with a sign-in error: it shows as offline, waits for the connection and goes on. Only a sign-in the server really refuses ends the turn, with a message to sign in again.
- A Claude Code turn that stops making progress while the network works is no longer shown as offline and retried without end. It is restarted once, and if it is still stuck the turn fails with the reason, so a sub-agent's parent hears about it. A resumed turn is now really continued, and a turn sent right after you stop one is no longer left waiting.
- A shell command that went back with `cd -` and silenced it (`cd - >/dev/null`), or that carried a long awk or grep pattern, no longer fails the whole turn when extensions are loaded; text that cannot be a file name is no longer taken for a path, and an extension check that fails now refuses only that one call. A grep in a skill folder whose path runs under a file or has a name too long no longer fails the turn in smart mode.
- A finished sub-agent you write to in its own view shows as working again in its header and in its parent's agents list, and its new answer reaches the parent like the first one, instead of staying marked done.
- With a Sign in with ChatGPT login, turning on `ownLogins` stops web search and image generation from using the Codex CLI's login at once, not only after a restart.
- A chat whose `compaction` role has a model or an effort of its own keeps using it: no summary is written ahead with the chat's model. Turning compaction off also stops a summary that was still being written from being installed, and `mendcode compaction reset` restores `idle` too.
- A Hermes bot in the sidebar shows working while another chat asks it something over ACP, and that conversation is listed under the bot while it runs. Before, the bot read idle until its own chats did something.
- A reply from the terminal that arrives in pieces while the terminal is busy no longer types stray text into the prompt or counts as Esc and cancels the answer that is streaming.
- An answer that streams in many diagrams and tables no longer freezes the terminal: a diagram that is already closed is drawn once, not again at every new piece of text.
- `mendcode docs memory`, the memory tool's status, the memory assistant and the Extraction tab now show the memory settings that really apply (tier defaults, caps), not the raw saved values.
- A long answer that streams in one big list, table or code block no longer slows the terminal as it grows: lines already written are not styled or highlighted again at every new piece of text.
- A comment on a passage that is still being typed is saved with the chat's draft, so switching chats, closing the terminal or restarting brings it back on the same passage together with the prompt it replaced; if the passage is gone it comes back as prompt text.
- With a Sign in with ChatGPT login, image generation and web search now work through the Codex CLI's login when one is on the machine, instead of saying a ChatGPT login is missing.
- A chat copied from a hub whose chat no longer exists there is no longer left showing "Writing" for hours: the copy is removed, and copies already stuck this way are cleared when the daemon next syncs.
- Old tool output trimmed in a long chat no longer comes back in the next turn, which sent the whole conversation again uncached and could push it straight into compaction.
- Long chats near the compaction point keep their prompt cache after old tool output is trimmed: what was trimmed stays trimmed, and more is trimmed only in rare batches, instead of the trimmed part shifting whenever an image, a notice or a message joined the work.
- A chat that runs background commands no longer loses its prompt cache every time one ends and the next starts: the tools the first one brought stay offered to the model for the rest of the chat instead of coming and going with each command.
- Starting the first background command or sub-agent of a chat no longer costs the prompt cache either: the tools that read and stop them are offered from the first message.
- ChatGPT chats signed in with Sign in with ChatGPT now read earlier parts of the conversation from the prompt cache, as chats on the ChatGPT subscription backend always did, so long chats cost far fewer uncached tokens.
- Codex chats no longer count a token update twice when Codex repeats it, and a native compaction's cached input and reasoning are counted as cache read and as part of its output.
- A prompt from your own desktop or web app on this machine (loopback, full token and the daemon's local key) no longer marks the chat as remote, so its Claude Code and other-engine sub-agents start as from the terminal; when a prompt really came from a remote client, the refusal now tells the model why and to use one of MendCode's own models instead of calling the chat remote.
- When the daemon cannot start, the terminal and the daemon's log now say why, instead of an unrelated internal error from its shutdown, and the data directory is released so the next start can take it.
- A session paused on a usage limit no longer keeps waiting after the provider resets the window early: once a fresh reading shows the limit gone, an armed resume continues at once, and a paused one becomes ready to continue. Another provider's reset never resumes it, and neither does a reading that leaves out the limit that stopped it.
- A daemon stop or restart that comes while the daily storage clean-up runs now ends that clean-up first, instead of letting it fail against the closed database.
- Computer use keeps working when the app's window moves or is resized: an action lands on the element where it is now and says the window changed, instead of failing. An element that is really gone gives one clear error to observe again, and a window screenshot on macOS shows that window itself, also when it is behind other windows.
- A large paste's `[Pasted Content N chars]` chip keeps its colours at the edge of the prompt: it wraps to the next row whole instead of breaking into plain text, and the cursor and Backspace treat it as one piece, like an image token.
- A Claude Code background agent whose process was killed or crashed no longer shows as working forever: it ends as `interrupted · engine exited` under its call and in the Agents strip, and the left list stops counting it. One a killed daemon never heard end gets the same end when the daemon starts again.
- `mendcode daemon restart` no longer reports that the daemon did not start while the new one is still opening a large data directory: it waits for it and says it is starting. A terminal that finds a daemon still starting now waits for it instead of trying to start a second one.
- `mendcode run` no longer waits forever after a usage limit: when the turn resumes by itself at the reset, the run follows it and ends with its answer, and when the pause needs you, the run ends with an error that names the session. Clients now also see a turn that failed on a usage limit, which they used to miss.
- `mendcode run`, `session send --wait` and `session wait` now end when the shell or agent that started them is killed, and never start the daemon again after it was stopped: they wait briefly for one that a restart brings back, then exit.
- A Claude Code turn with MendCode's thread tools that runs longer than an hour no longer fails with "MCP config file not found" when Claude Code has to start again; its tools keep working for the whole turn, and the config is written again if the system cleaned it away. Cancelling a turn still revokes its access.
- A chat that runs on your hub shows its background sub-agents and commands in the Agents strip and the jobs as soon as you open it, and keeps them current while they start and end; going back to a chat of this machine shows this machine's again.
- A terminal opened through MendCode (the desktop app's terminals and interactive processes) now owns its window: the shell and full-screen programs follow resizes instead of staying at the first width, and Ctrl+C interrupts the running program instead of printing `^C`.
- A hub chat is marked away on every screen each time the hub stays out of reach, including after an earlier short drop that recovered; a link whose address continues past a loopback port with `@` is no longer offered for forwarding; the hub's forwarded-port limit per device holds when many open at once; and a failed image retry says what went wrong instead of blaming the plan.
- Opening a chat whose sub-agents are still at work now shows the Agents strip above the prompt with the chat, instead of popping it in a moment later and pushing the prompt down; going back to a recent chat keeps it too.
- Switching to a chat whose sub-agents are at work, from the sidebar or `/sessions`, now draws its Agents strip in the same frame as the chat, also for chats that run on a sync hub, and switching away from a busy chat no longer delays the next chat's list.
- Image generation through the ChatGPT login now works: it uses the same streamed Responses call the ChatGPT backend accepts, defaults to `gpt-image-2.5-flare`, retries once with it when a plan is refused another model, and a `chatgpt/*` model with no `adapter` uses the login instead of failing; `image_gen` is not offered while it could not make an image, and the settings tool refuses to enable it without a login or key, naming what is missing.
- A tool call an ACP agent announces with its text but no input yet (Hermes does) now shows its card.
- The HTTP `/provider` list now counts OpenAI and ChatGPT as connected when a ChatGPT login (MendCode's own or one Codex left on the machine) runs the models, so apps reading it show the real model instead of falling back to the default.
- `/restart` and `/reload` no longer wait for the turn of a hub chat whose hub cannot be reached.
- `mendcode session cancel` and `session send` on such a chat say the command was kept, not done.
- An update whose downloaded program ignores the stop request during its start check is now ended at the deadline instead of hanging the update.
- A Claude Code turn that waited out a network outage no longer has fewer retries left for provider overloads that follow it.
- The workflow list of a device that follows a hub no longer goes back to an earlier state of a run, and a long list is cut to the newest runs that fit, with the rest counted, instead of failing.
- Moving two folders of one repository to a hub at the same commit no longer fails the second one while it creates the shared worktree.
- `mendcode sync repair` keeps a sub-agent it could not remove (a turn is running in it) marked as the hub's.
- A sleeping triangle bot keeps its mouth and breathes again.
- In the left list every project keeps its `+` again, so a click starts a new chat in any folder without first moving the keyboard to it.
- A pet that needs pictures, such as MendGirl, now shows from the first frame at start: the built-in Mend no longer appears for a moment before it, on the start screen or beside the prompt.
- The terminal no longer closes when the daemon it hosts cannot start: it connects to the daemon that is running or starts a separate one.
- Typing no longer stalls for a second every few seconds on a machine that syncs with a hub and has workflow runs saved: checking whether a chat is busy no longer reads every saved run.
- Starting MendCode while the previous daemon is still stopping (for example right after the computer wakes) now waits for it to finish and then starts, instead of failing after a few seconds; when a daemon cannot start, the error says why.
- A chat that runs on another machine no longer has its approval rejected as "no one was attached" while you have it open on your device: the device tells the machine it is watching, and the wait only ends when nobody, there or here, has the chat open.
- In a chat that runs on another machine, the Permissions screen and the rest of the chat's own state now act on that machine: the mode keys, granting and revoking, the reviewer model, the goal, `/undo` and `/redo`, `/fork`, tools and context settings. A change made while the machine is away waits and goes out when it is back; what cannot wait says the machine is away, and what a device may not do (a raw shell line, environment and secrets, sharing) says why instead of the generic notice.
- `/compact` in a chat that runs on another machine now runs there, like a message does, instead of only showing that the chat is owned elsewhere.
- The pet on the start screen stays drawn while a picker or card is open (the model picker, for one); only a picture the card actually covers is hidden, and it is back when the card closes.

## v0.0.22-beta.1 - 2026-12-06

Sync and the extension platform get most of this release. `mendcode move` takes a chat to the sync hub with its project's work in one step, a chat can start on the hub from New chat, and a device with a run token reads, stops and approves a hub chat's work on the hub. Extensions can add views, sidebar sections, footer segments, settings rows and notices with actions, and your own terminal can run against a versioned client contract. Long chats stay fast and light, typing stays responsive while an answer streams, upgrades replace the program you run after checking it starts, and computer use says what an action really did.

### New
- `mendcode move` moves a chat to the sync hub with its project's work in one step: the work goes on a branch of its own (your branch is not touched), the hub clones the project if it lacks it and checks the work out beside its clone, and the chat continues there. `--with DIR` takes ignored folders such as plans along.
- The session list's top is one row of buttons with an icon each: New chat, and the Active button on its right (a spinner while sessions work, their number; a click, `w` or `ctrl+x A` switches between all and active sessions, and it names itself while on). Active shows only the sessions working or waiting for you, follows them as they start and finish, stays until you switch back (saved between runs), and the prompt keeps the keyboard. The row is a list in the profile (`sidebarButtons`, `newChat,active` by default): reorder or drop buttons, set `|icon|label` on each, add any key action as a button (`usage`, `command:<name>`, `action:<id>`), and extensions add their own with `api.sidebarButton` (`ext:<id>`). The older settings keep working.
- A session on the sync hub can list and message the sessions of a connected device with `threads` (marked `@<device>`, with the same approval, permission and waiting limits as a message to another project), and the device session's answer comes back to the hub session as a notice.
- New chat is one card: `/new`, the leader chord, the `+ New chat…` row and `n` open it with the open folder first, then the recent folders of every project, with `Tab` to switch between this computer and the sync hub, typing to filter or browse, `→` and `←` to walk folders, and Enter to start the chat on the device shown.
- With a chat the sync hub owns open, loops, PR watch, side chats, forks, usage, tier, permissions and the skills, agents, MCP and command lists say in one line that they work on this machine's own data.
- On a device with a run token, a hub chat's changes and diff, git status, file search and viewer, background tasks and context report come from the hub's folder for that chat instead of this machine's copy.
- On a device with a run token, `/stop`, `/pause` and `/resume` of a hub chat act on the hub, and an approval asked inside one of its sub-agents or workflow tasks is answered from the device (once only, no saved rules).
- A sync token now hears only what a device follows (a chat's live tail, workflow and sub-agent progress); loop prompts, settings, usage and other chats' activity are no longer sent to it, and remote clients no longer receive a terminal's dictation, toasts or control requests.
- On a device, git commit, push, PR, publish and init, file edits, new terminals and an agent switch for a chat the sync hub owns are refused with a line saying they would act on this machine's copy, instead of doing it.
- On a device, stop, pause and resume of a chat the sync hub owns, and stopping its background work, say they are done on the hub instead of answering ok and changing nothing.

- Extensions' older hooks (`api.slot`, `api.renderTool`, `api.renderMessage`) and their views now live in one registry: they are listed, switched off and removed together, and existing extensions work unchanged.

- More of the screen follows the glyph set: the session list's picked row, fold arrows, child counts and bot states, the todo marks, the checks on the setup, sign-in and question pages, and the job rows now draw with the ASCII, Unicode or Nerd set you chose.

- On a device with a `--run` sync token, a hub chat's sub-agents and workflow tasks show their tasks and progress, open read-only from their cards the first time (nothing is copied before), follow live while open, and cancel on the hub.
- On a device with a `--run` sync token, `/workflows` lists the workflows a chat the hub owns started, marked `@<hub>`, with their tasks and evidence, live; pause, resume, stop, retry and approve or reject a task go to the hub. A plain sync token no longer receives the hub's workflow updates, and the page says when the token or the hub's build cannot show them.
- Extensions can add sections to the left session list (`api.view("sidebar:<id>")`, placed and ordered with `sidebarSections`), draw its New chat row (the `sidebar.top` view), and the New chat words are a setting (`sidebarNewChatLabel`).

- `keybindings.json` takes `contexts` (keys for the chat, the open file, vim normal mode, the Changes page and extension pages: an action, another key or nothing) and `mouse` (right and middle click, the sideways wheel, a click on the top or last row, each bound to an action).
- Workflows and extensions can read what you typed yourself in a chat: `api.session.userMessages(sessionId, { since, limit })` for extensions and `userMessages()` and `userApproval()` for script workflows. Text from a model, a tool, a sub-agent, another extension or another agent's `session send` never appears, and a script can record `Aprobado por tu mensaje: «…»` in its run with your real words.
- A script workflow that declares `userApproval: true` in its meta starts without an approval card when your latest message approves it in plain words ("apruebo; al terminar sube el PR") and names anything that cannot be undone, such as a push or a delete. Anything ambiguous still asks.
- Extensions can send actionable notices: `api.toast(text, { level, action: { label, command } })` (a terminal extension may pass `{ label, run }`) adds a button. Enter on the notice, a click, `F6` (the last one) or Enter in its `F4` detail runs it; it never runs without your key or click.
- A remote client with a full token or a `--sync --run` token can list and edit the queue of a chat, read the attachments a chat holds, and, where the host turned terminals on, open terminals; a full token can also commit in a project folder the daemon works in. Sync-only and read-only tokens stay refused. What stays local (memory, bots, push and pull requests, engines the host does not list) is refused with a stable `[REMOTE:<code>]` message, listed in the remote docs.
- `remoteEngines` also accepts `opencode` and `cursor`. Claude Code and Codex turns from a remote client no longer need the thread bridge off; they run without it.
- Computer use refuses a click, drag or scroll when the window was resized or moved to a display with another scale since it was observed, and asks to observe again (`WINDOW_CHANGED`).
- Computer use actions and keys now say they were sent (not that they worked) and whether another app came to the front while they ran.
- Every computer use error now ends with the one thing to do next (observe again, use another action, do not repeat, or what to ask the user).
- Computer use releases any key or mouse button it still holds, newest first, when an action fails or is cancelled, so none stays pressed in the app.
- Computer use results say how an action reached the app (the element's own action, an event posted to the app, or the real keyboard as a last resort) and whether it disturbed anything.
- Extensions can add a line-of-text row to `/customize` (`api.settingsRow` with `kind: "text"`), add sections to the home (`api.homeSection`), and hide or reorder the help page's panes and the sections extensions added (`api.pageLayout`). A `page` view receives typed data for Sessions, Loops, Workflows, Changes, the model picker, Customize/Settings and Help (`data.kind`).
- The galaxy's Focus, Recent and Top cards can be placed on their own (`/panel widget focus`), and extensions can draw the galaxy card and the corner pet themselves with the `panel.galaxy` and `pet` view slots; Mend and the sprite packs keep drawing when no view answers.
- Extensions can add footer segments (`api.footerSegment`, placed as `ext:<id>` in the footer rows) and top bar figures (`api.stat`, `ext:<id>` in `topbarStats`), and can draw the footer's quota windows themselves with the `footer.quota` view slot. A new theme-authoring page lists what a look can change.
- Notices take their time and place from settings: `toastSeconds` (how long an info or success notice stays, 0 keeps it until dismissed) and `toastPosition` (the row above the prompt, or floating in the top right corner), both in `/customize` > Activity > Notices.
- Run your own program instead of the built-in terminal: `mendcode --tui "CMD"`, `MENDCODE_TUI` or `tuiCommand` in the terminal profile. It gets the daemon's socket, data folder, project and session in its environment; `--tui builtin` opens the built-in terminal, and `/doctor` says whether one is set. See `docs/build-your-own-tui.md`.
- A versioned client contract for third-party terminals and apps over HTTP and SSE (sessions, events, messages, submit, approvals): `mendcode generate --httpapi --contract` prints its OpenAPI document, `docs/client-contract.md` explains it and `examples/minimal-client` is a complete client.
- Extensions can open new view slots of their own (`api.defineSlot`, `api.drawSlot`) that other extensions fill with `api.view`.
- Tool designs take a `glyphs` map (a glyph per tool kind), tool card views receive the call's result as typed `data` per kind (search matches, fetch status, shell exit code), and `mendcode tool-design scaffold <name>` writes a complete design file to edit.
- Extensions can add entries to the command palette (`api.palette.provider`), sections to the help page (`api.help.section`), toggle and choice rows to `/customize` (`api.settingsRow`) and titled blocks under any built-in page (`api.pageSection`).
- Views can restyle the text typed in the prompt (`prompt.body`, read only) and plan the transcript as a list (`transcript`: hide blocks, reorder them, put your own rows above one).
- A `reasoningLabel` setting changes the word that heads a reasoning block (`Pondering|Pondered`), extensions can add a segment to the working row with `api.slot("working.after", ...)`, and approval and question views can recolour the option rows the terminal draws with `optionColors`.
- List, read and resume the chats an ACP agent keeps itself (`acp.chats`), send files and audio to bots whose agent declares it takes them, and ask `POST /session` to reuse an empty chat (`reuseEmpty`) so a refused first message no longer leaves blank chats behind.
- Start a chat on the sync hub in one step: `+ New chat…` › `Browse <hub>…` lists the hub's own folders and projects, and Enter starts the chat there on the model of your open chat. `mendcode session create --hub [--dir PATH] [--model ID]` does the same from the command line, and `/model` on a chat the hub owns changes its model on the hub.
- `mendcode sync look on|off|GROUPS` keeps your terminal look in step with the hub, one group at a time (theme, pet, names, layout). The newer profile wins, and fonts, key settings and other keys tied to a machine never travel.

### Changed

- Image generation through the ChatGPT login now defaults to `gpt-image-2.6-flare`. A plan that refuses it is retried once with `gpt-image-2.5-flare`.

- `/today` makes the day's Today chat in your home folder instead of the folder the terminal is in, so it no longer mixes into a project; `/today` from any folder reopens it, and `/sessions` lists every day's Today chat under its own `Today` group. Today chats made before stay where they were.
- The ellipsis, the rule, `↑`, `●`, `◆`, `▶` and `✓` that views draw on their own come from the glyph mode (ASCII, Unicode, Nerd Font). The session accent colors, the pen of bot faces, the Mend robot's error shades and the chart fallback color follow the theme instead of fixed hex values.
- Full pages (Sessions, Workflows, Loops, Settings, Help, Memory and the rest) no longer draw the chat footer under them: the footer belongs to the chat with its prompt, and a page keeps its whole height and its own hint line. `pageFooter` (Customize, Layout) brings the footer back under pages.
- An arcade game left with Esc while the context is being compacted now stays in the chat after the compaction ends instead of vanishing; Tab picks it up again and Esc closes it. `compactionArcadeStay` (`/customize` → Compaction → Keep arcade game) turns it off.
- Over the local HTTP API, a message too large for one reply no longer loses its last parts: `GET /session/:id/message/:messageID?partsAfter=<partsCursor>` returns the rest in order, page after page. Project-wide and global session lists, `GET /project`, and repeated reads of a session's todo list and messages answer faster and use less CPU on large histories.
- Context and cache figures of Claude Code sessions stay on screen: a long turn no longer hides them until it ends, and after Claude Code compacts they show the size the history became. Over the local HTTP API an assistant message carries `context` (tokens, window and compaction point of its last call), apart from `tokens`, which stays the turn's spend.
- Extension commands and pages can take the place of a built-in one on purpose with `{ replaces: true }`; `/extensions` marks them and `/doctor` lists "Replaced built-ins". Without it a built-in name is still never taken.
- The docs have one index for the extension platform (`docs/extension-platform.md`), and the slash menu docs use the `slash.menu` slot name.
- Bots are no longer experimental: `/bot` works with nothing turned on, and the Bots section, the home's Bots block and the all-projects list appear once a bot exists (an agent file with a `bot:` block, or Hermes on this machine); with none, nothing about bots loads. `/experimental` no longer lists them. To hide them, leave `bots` out of `sidebarSections` or keep `experimental.bots: false`, which also turns the `/bot` commands off.
- The Sessions page lists a bot's chats under `Bots · name` groups in all projects, and the bot's name finds them. The scope toggle (`this folder` / `all projects`) answers a click as well as ^L.
- Over the local HTTP API, bots (ACP agents such as Hermes profiles) list under their own provider with their own name and the model they really run, a turn that names a bot makes it the chat's model, and the machine's own user can run bot turns with a full token at the loopback port, sending the key the daemon keeps in its data folder (`http-local.key`). A session of the same project, or one of its worktrees, reads by id from any of its folders, the error for another project names the folder, and a known project lists its sessions without being a registered workspace.
- A question from the assistant no longer takes the prompt while you are typing: a small "question waiting" note shows on the prompt's top line, and the question card appears once you pause for a moment (at once when the prompt is empty). Keys typed meanwhile stay in your text.

### Fixed
- An ACP agent that accepts system context gets MendCode's guidance apart from your message, so its chat no longer shows it as yours or names the conversation after it.
- A chat with a very long turn now reaches the sync hub (the turn goes in parts) instead of staying only on this machine.
- Handing a chat to the sync hub finds a clone of its project in the hub's code folders (`~/Code`, `~/projects`…) even when no chat there has used it yet.
- Typing no longer freezes for a moment while the terminal runs the daemon itself: each key is drawn at once, before streaming output or a game frame, and background work (packing a long context, pruning and sealing old history, copying hub chats) runs in short slices that wait while you type; the session list refreshes once you stop. Packing a long context no longer stalls the arcade.
- The terminal uses much less CPU while an answer streams, most of all on a wide screen with the side panels open: the galaxy, the footer and the top bar are no longer rebuilt for every word, unchanged rows are not encoded again, and a screen that is costly to draw gets fewer frames a second instead of a busy core.
- A Claude Code turn that lost the network no longer stays stuck after it comes back: a `claude` that stopped making progress is restarted and the turn resumes on its own, a turn waits out an outage of any length instead of giving up, and a long tool run or long think is never cut.
- `session cancel` works on long sessions while a turn runs, and a terminal whose connection to the daemon dropped while it reconnected comes back by itself instead of failing every command with "not connected". `session cancel` and `session stop` now say that queued messages wait for `session resume`.
- On a sync device, a restart no longer marks a hub chat's turn as interrupted on this machine's copy, which stopped the copy for good; a copy is never compacted while idle here; and `mendcode sync repair ID` copies a stopped hub chat afresh from the hub when its copy holds something written here.
- A write refused for a chat another machine owns no longer ends the daemon: the step that tried it is answered as refused and the chat goes on.
- A chat that runs for hours no longer spends more on each new turn as it grows: the checks before and after a turn and the upkeep of its file snapshots read only the newest turns, and a compaction rewrites only the turns since the last one.
- The data folder no longer grows through a long night of workflows and usage checks: the daemon's own status updates are kept only until the next one, and the ones older builds left behind are removed while MendCode is idle.
- Typing and scrolling in a chat read far back no longer slows down as more of its history is loaded: the chat looks for its sub-agents only when something in it changed, not on every redraw.
- A long chat with many pasted pictures no longer makes the terminal grow heavier as you read back through it: the pictures and history pages it has already shown are let go once they are out of sight.
- The Active list keeps a chat for two hours after it stops working, drawn idle, instead of dropping it the moment it answers.
- A chat that lives on the sync hub runs only on the hub; a device no longer starts it in a folder it does not have. When a chat's folder is missing on the machine that runs it, the error names the folder instead of asking to install Claude Code.
- A model a harness reaches through another provider (such as a Claude Code model picked inside an agent harness) is named by the model, like `Sonnet 5.5`, in the Agents strip, the tasks page and the model pickers, instead of by its provider.

- `mendcode upgrade` (and the automatic update) on macOS and Linux replaces the `mendcode` you run, in the folder the installer put it in, instead of a copy under `~/.mendcode/bin` that was never started; the previous version stays beside it as `mendcode.prev` for `--rollback`, and `mendcode uninstall` removes both.
- An update or install first starts the downloaded program with `--version`; one that cannot run on this machine is refused and the working one stays.
- Downloads retry a dropped connection or a busy server, and a failed install or update says why in words: no network, a disk that is full or not writable, GitHub's request limit (with when it opens and how to raise it), or a release that does not exist.
- The installer on Linux and macOS keeps the program it replaces as `mendcode.prev`, shows a progress bar for the download on a terminal, and removes the staging folder of an install that was killed; on Windows it retries downloads and renames a running `mendcode.exe` aside instead of failing.
- A sync hub with a large configuration folder no longer stalls while a device compares its configuration (`sync parity`, follow): the comparison reads the folder in short slices, remembers files that did not change, and comparisons that arrive together share one pass, so messages to the hub's sessions keep being answered.
- On a device with a run token, the model and effort shown for a hub chat (the row under the prompt, the model picker) are the ones the hub runs, not this machine's defaults. The hub must run this version too; an older hub leaves the device's own list.
- A session can message a chat that runs on your VPS: the message goes to the VPS and runs there, instead of stopping MendCode on this machine.
- The answer of a chat that runs on another machine now comes back to the session that wrote to it, so messages stop counting as waiting for an answer forever; `threads wait` no longer says idle and still running at once, and `threads read` of another project's chat you wrote to returns its last answer.
- A message written while the previous one is still uploading a file no longer takes that file, and a message whose upload fails while you typed something new is kept in the history with its files: ↑ brings it back whole.
- A saved workflow of a later layer replaces one of the same name of an earlier layer whichever kind of file it is (script or plan), instead of scripts always winning.
- The completion notice of a resumed background task is hidden once the latest task card shows its result.
- Pet image generation says what its own credential check requires instead of advising a ChatGPT sign-in it cannot use.
- A turn that has no sub-agents (its tool limits remove `task`) tells the model so in one sentence, so a request to launch one is answered at once instead of costing tool searches.

- A prompt sent from a device to a chat the hub owns can launch sub-agents again, and what it starts (sub-agents, workflow agents, loop runs) now holds the same tool limits as the prompt itself, including after a retry or a restart. A sub-agent on another engine is refused while limits hold. The `tell` tool is no longer offered to a device's prompt.
- What a remote client starts or edits by command now holds the same tool limits as its own prompts: a loop or workflow it creates or edits (marked `limited: edited from <token>` in `/loops` and `/workflows` until your own edit clears it), the one run it fires, the sessions of a run it retries, a sub-agent it runs, a compound run, and the chat or prompt a session's own shell starts. Pausing, resuming, stopping and approving from your own app limit nothing. A limited sub-agent is freed only by your own prompts, a client clearing its limits does not free it, and a fork of a limited chat keeps them.

- On a chat running on a sync hub, a prompt whose answer was lost with the connection is not queued twice when it is sent again, and a held command is kept when the connection drops while it is sent.
- A live follow of several large chats on a hub no longer overflows the answer frame: what does not fit comes on the next ask.
- Two devices finishing an upload with the same file name at the same moment no longer overwrite each other's file.
- A daemon service definition edited by hand with unquoted `--listen`, `--tls-cert` and `--tls-key` words keeps its remote listener when the service is reinstalled.
- `mendcode storage --move-dir` also moves the folder stored in saved workflow definitions.
- The changed-files list of a project (`/file/status`) no longer fails as a whole when the project holds a nested repository, a symlinked folder, a socket or a file over the read limit: those entries are left out, or listed without a line count.
- An approval or question in a session nobody has open (a bot, an ACP agent, an HTTP client's chat) no longer holds its turn for ever: it is rejected with a reason after 10 minutes (`unattendedApprovalTimeout`, 0 waits for ever), a session a terminal or phone watches keeps waiting, and an ACP agent that gives up on a request takes its approval card with it.
- The Galaxy panel's code mode no longer slows the daemon on big projects: its code overview is drawn once for every panel that asks at the same time, kept for a few seconds and refreshed in the background, and the project is checked by a separate process instead of the daemon.
- The code graph autopilot's log line now says "N files changed, new or gone against M indexed", so a project that grew since it was indexed no longer reads like a wrong count.
- Opening a long session through the HTTP sessions API (the desktop app, scripts) no longer freezes the daemon: a page of messages, the todo list and the session summary read only the newest turns and answer at once.
- The HTTP message history always returns the end of the chat: without `order` or `limit` it gives the newest messages that fit and trims from the old side, `order=desc&limit=N` gives the N newest, and a descending cursor keeps its order in `X-Older-Cursor`, `X-Newer-Cursor`, `X-Next-Cursor` and `Link`; `before` and `after` accept it too.
- A web search run by Claude shows how many results it found and their titles, instead of always saying "no results".

## v0.0.21 - 2026-11-27

Workflows and sync get most of this release. Say `fanout` and the model writes and runs a workflow for it, workflows show their expected cost first, `/workflows` gains run-again, save, filter and a Saved tab, and a live run view shows each agent working. A chat running on a sync hub streams as the hub writes it, forwards Esc, steer, drop and edit, holds an action while the hub is away, and follows `/cd`; `sync parity` and `sync enable --follow` keep a hub level with this machine. Hermes bots list their own chats, MendCode runs on Bun 1.4.5, and several fixes land for project profiles, the Linux service and long chats. Chats on a sync hub stream and copy at once, pictures in the transcript and pasted screenshots show far faster, a long prompt scrolls inside its box, pasting images and files works on a Mac, and the daemon no longer stops answering for chats synced from a Linux hub.

### Upgrade notes

- Same code as v0.0.21-beta.1.

## v0.0.21-beta.1 - 2026-11-27

Workflows and sync get most of this release. Say `fanout` and the model writes and runs a workflow for it, workflows show their expected cost first, `/workflows` gains run-again, save, filter and a Saved tab, and a live run view shows each agent working. A chat running on a sync hub streams as the hub writes it, forwards Esc, steer, drop and edit, holds an action while the hub is away, and follows `/cd`; `sync parity` and `sync enable --follow` keep a hub level with this machine. Hermes bots list their own chats, MendCode runs on Bun 1.4.5, and several fixes land for project profiles, the Linux service and long chats. Chats on a sync hub stream and copy at once, pictures in the transcript and pasted screenshots show far faster, a long prompt scrolls inside its box, pasting images and files works on a Mac, and the daemon no longer stops answering for chats synced from a Linux hub.


### New

- Say `fanout` (or `ultracode`) in a prompt and the model can write and run a workflow for it, with no approval prompt; `--no-fanout` skips it for one prompt, `/autoflow on|off` does it for every prompt and `/autoflow small|medium|large|unrestricted` sets the size guideline the model follows.
- Workflows show what they are expected to use (agents, tokens, cost, time) before they start, with a large-run notice that informs and never blocks.
- On `/workflows`, `r` runs one agent again, `s` saves a run as a workflow you start with `/<name>`, `f` filters the runs, and a Saved tab lists your workflows and those your packages ship.
- Live workflows animate their agents with a spinner, a bar per phase, tokens and cost so far; finished phases fold into their results and a finished run opens on a summary.
- `mendcode workflow saved`, `workflow save-run` and `workflow restart`.
- `mendcode sync parity [REMOTE]` (also `remote parity`) shows how a hub's portable setup differs from this machine's: profiles and whether they are on, skills, agents, themes, prompt files, MCP servers, and whether graft is installed there. `--apply` brings the hub level through an import with backups (`config-bundle rollback` undoes it); MCP servers arrive pending and sign in on the hub, and credentials, settings and the terminal look never travel. Code that runs on its own (extensions, profiles with tools or hooks) is listed and sent only with `--code`; a folder the credential scan held back is sent only when named with `--allow-flagged`. It uses the saved remote's full token; a sync, run, bot or read-only token cannot reach it.
- `mendcode sync enable REMOTE --follow` (or `sync follow on|off`) keeps the hub level on its own: while sync runs, the device compares with the hub every 10 minutes and on `sync now`, and sends what differs except code. Off by default; `sync status` shows the last check.
- The "New chat in…" picker browses folders: type `~/`, `/`, `./` or any path (or pick `Browse folders…`) to list the subfolders as you type, with `Tab` to complete, `→` to go in, `←` or Backspace to go up and git repositories marked; a path that does not exist offers `create folder`, made only after a second Enter. Projects that live on the sync hub show its name, and a chat started in one runs there.
- Work on a sync hub (a VPS) from this machine: with a sync token made by `remote setup HOST --sync --run` (or `remote token create --sync --run`), a new chat in the hub's project folder, a prompt to a mirrored chat, a cancel and an approval answer run on the hub and stream back into this machine's copy. A chat started this way begins in the hub's `syncRunPermission` mode (default `edits`). The token may do only those four things; without `--run`, or with the hub unreachable, they are refused with a short message naming the hub instead of starting a chat here that fails on the missing folder.
- `mendcode storage --move-dir OLD=NEW --offline --dir DATA` moves every stored folder at or under OLD (sessions, prompt history, workflows, memories) to NEW while the daemon is stopped; it keeps a backup and `--dry-run` counts what would move.
- `remote token create --bot FOLDER` makes a token for a chat bot on another machine: it can start sessions and run turns only inside that folder, answer their approvals and cancel, and it never hears the daemon's other activity or reaches settings, secrets or other projects.

### Changed

- In a chat that runs on the sync hub, `/cd` completion lists the hub's folders and `/cd PATH` moves the hub's chat there (the folder must exist on the hub, inside its project folders), instead of looking for the hub's folder on this machine; the existing `--run` token covers it, and a hub without it says to update the hub.
- A chat running on a sync hub streams into this machine as the hub writes it, a few words at a time, instead of in bursts; an older hub is still followed by polling.
- In a chat running on a sync hub, Esc, send now, steer, drop, edit and move of queued messages and approvals work from this machine as in a local chat, and an action given while the hub is away waits ("sending when reconnected") and is sent when it is back.
- On the Claude engine, background commands are no longer stopped after 2 hours ("stopped after reaching its background time limit"): MendCode starts Claude Code with its background cap at the maximum, or at `processLimits.lifetimeMinutes` when you set one, unless you set `BASH_MAX_TIMEOUT_MS` yourself.
- The `shell_session` tool description no longer tells the model its terminals stop after 15 minutes idle or 2 hours: they have no time cap unless `processLimits` sets one, as for background commands.
- `/whatsnew` asks the model once per version and changelog content and reuses the saved answer after that, and its page is shorter: at most 8 changes grouped New, Fixed and Changed, with `/whatsnew all` for the rest.
- `/connect` lists the subscription sign-ins (ChatGPT, Claude Code, GitHub Copilot) first and API keys after, shows each one as signed in, expired or not signed in, and puts the cursor on an expired sign-in.
- Docs: the sync pages say how to stop copying (`sync follow off`, `sync disable`, revoking the device token), and the storage page covers `--move-dir`.
- Docs: the automation page indexes every top-level command with its page, the `ps`, `logs` and `kill` shorthands and the missing subcommands, and the what's-new page lists the latest versions.
- MendCode now runs on Bun 1.4.5: it uses less CPU and memory while working and at rest, and starts faster. The download is larger.
- Docs: the bots, loops, workflows, goals and extensions pages gain shell how-tos and the commands for `bot list`, `loop fire` and the workflow subcommands, and say how a goal waits for background commands.
- A chat that runs on your sync hub now looks like it: its sidebar row carries the hub's name, its project group says it holds hub chats, and the footer and top bar show the hub's own folder (`hub:~/projects/app`) instead of the mapped local one.
- Chats on a sync hub feel closer to local ones: streamed text arrives as the hub writes it, sending a message is answered sooner, and the sidebar shows a hub chat as running or idle within a moment, also when it is not open and the turn started elsewhere. The full gain needs the hub updated too; an older hub keeps working at its old pace.
- A picture the hub already has is not uploaded again when it is attached to another hub chat, also after a restart.
- Opening a chat that runs on a hub shows what the hub has of it at once and follows it live while it stays open, instead of showing the old copy for a few seconds.
- A message sent while a turn runs shows as queued the moment you press Enter, also in chats on a hub.
- Several pictures in the transcript appear much faster, and an image pasted into a chat that runs on a sync hub starts copying to the hub right away, with several pieces on the way at once, so sending the message no longer waits for the whole upload. A PNG wider or taller than 2048 pixels is sent to the hub as a smaller copy (a photograph as a JPEG on a Mac); the original stays on this machine.

### Fixed

- A Hermes bot now lists the chats it has in its own app, not only the running ones: the newest three under the bot in the sidebar and the recent list on its page (`o`), each titled and readable. Empty chats started with a Hermes bot and never used no longer show as `Untitled session`.
- A session in the home folder no longer lists every profile a second time as a project profile, and two profiles that ship the identical extension file load it once instead of warning that it is skipped.
- `sync status` no longer shows the hub as not connected between rounds that succeed.
- An expired ChatGPT sign-in now says so in the chat and points to `/connect chatgpt` instead of another tool, and a ChatGPT browser sign-in on a remote server can be finished by pasting the address the browser ended on.
- `/pet` lists only MendAscii and MendGirl out of the box: an imported pet that repeats MendGirl's name is no longer listed twice, and in a terminal that cannot draw images MendGirl shows as unavailable and MendAscii takes her place.
- A streaming reply in a long chat uses less CPU again: each frame works out the transcript's length once instead of several times.
- Moving `~/.mendcode-v2` to `~/.mendcode` works with an installed Linux or macOS user service whose definition differs from the current one: it is rewritten for the new directory with its listener and TLS flags kept (unit drop-ins are untouched). The move never interrupts work: it waits for a start where the daemon has no turns, jobs or running loops (or none runs), and when it cannot happen MendCode says why once instead of on every command.
- The Breakout mini-game no longer lets the ball loop forever: the paddle sends it off at an angle that depends on where it lands, it is never exactly vertical or flat, and a ball that keeps bouncing without breaking a brick has its heading turned.
- The plan review stays beside the session list instead of covering the whole screen, like every other page.
- The terminal no longer freezes while a turn reads or attaches several images: they are decoded and scaled in short slices, one at a time, and keys and frames are served in between.
- A workflow call, message or completion written while a reply is streaming is saved before it is reported, so a crash right after no longer runs finished workflow calls again.
- `remote setup` no longer stops when the tailnet has no HTTPS certificates: it makes a private CA on the host with openssl, saves its certificate for the remote and says when the server certificate expires (running setup again renews it).
- The Linux user service starts again: its systemd unit wrote `WorkingDirectory` in quotes, which systemd rejects as not absolute.
- `remote setup` and `remote pair` work with Tailscale run without root in userspace networking: they find `tailscale` in `~/.local/bin` and the user's socket, take `--tailscale PATH` and `--tailscale-socket PATH`, and listen on 127.0.0.1 with TLS there.
- The PR reviewer's performance findings no longer flag noise: it measures five alternating base/head sessions, flags only a rise outside the base's own range and above a minimum size, confirms it with a second measurement, and an incremental review measures only its own increment.
- A hub chat's sidebar row shows what the hub is doing with it: running while its turn runs, waiting while it asks for approval, and a reply mark only once the turn has finished.
- A hub chat copied before the hub's folder was kept now shows that folder in the footer too: the next sync round fills it in without copying the chat again.
- Sub-agents launched in the background now look like any other sub-agent in the conversation: the same card, running with its tool count while it works, and its result lands in that card when it ends instead of repeating in a separate notice.
- The sidebar no longer loses projects or bots when a refresh fails: it keeps what it showed, marks the heading `stale` and asks again within seconds.
- Hermes bots stay listed and their chats open when the Hermes desktop app works against a server elsewhere: MendCode reads the profiles and their sessions from the Hermes folder on this machine, and bots it already knew stay, marked stale, while Hermes does not answer.
- A long prompt scrolls inside its box: the mouse wheel over it scrolls it, a drag past its top or bottom edge keeps scrolling and selecting, and a selection can cover text that is scrolled out of view and copies all of it. `ctrl+c` copies selected prompt text, and `edit.select-all` selects the whole prompt (`cmd+a` in terminals that send it).
- Sending or opening a message with many pictures shows the ones on screen almost at once: their rows are reserved right away, only the pictures you can see are decoded, and the decoding runs beside the terminal so typing never waits for it.
- On a Mac with chats synced from a Linux hub, the daemon no longer stops answering for seconds or minutes: folders of those chats that are not on this machine are recognized at once instead of being looked up again and again.
- The daemon's log names the commands that were running when its event loop was held for over a second.
- On a Mac, pasting a screenshot from the clipboard is instant instead of taking seconds, and no longer fails with "no image in the clipboard" for a large one.
- On a Mac, Cmd+V attaches an image that is alone on the clipboard, in terminals with the kitty keyboard protocol (Ghostty, for one); it used to do nothing.
- Pasting or dropping files into the prompt attaches them when the name holds a narrow no-break space (macOS screenshots), when several files arrive on one line, and when a single path keeps plain spaces.
- In a Claude Code session, background sub-agents keep using MendCode's tools (image generation and the rest) after the turn that started them ended, including several calls at once, instead of failing with "No turn is running".
- In a Claude Code session whose process stays alive for background agents, the sub-agent tool (`delegate_task`) no longer stops working after an hour with an "Authorization header rejected" error: the token lasts as long as the session keeps having turns.
- A workflow script that names a model the catalog does not have is refused when it starts, listing the closest model ids, instead of finishing with every agent failed.
- An extension that throws in `onStart`, rejects a promise it started, or throws in a timer no longer takes the terminal down: that extension stops for the session, its slots go back to the defaults and a notice names it.
- A prompt with pasted images, PDFs or long pasted text sent to a chat that lives on the sync hub runs on the hub like a text prompt, instead of being refused as owned by the hub.
- Any file can be attached: a big text file, an `.excalidraw`, a large SVG, a binary or an oversized image shows as a `[File: name · size]` chip, and the model gets its path (copied to the hub's per-chat uploads folder, up to 100 MB, for a hub chat) and a short note instead of the bytes.
- `mendcode daemon restart` keeps a daemon's remote listener: a hub started with `--listen` and TLS comes back listening on the same address instead of local-only.

## v0.0.20 - 2026-11-24

Run MendCode on a server of your own and use it from anywhere: one command prepares a Linux VPS, saved remotes connect to it, sessions and code move between machines, and a domain mode serves several people with passkeys. Switching between chats, bots and sub-agents is faster and the daemon holds less memory. A Claude Code turn cut by a network failure resumes by itself, goals wait for background commands, ACP agents show their models in `/model`, `mendcode upgrade` works on Windows, and workflows tell the session that started them how they ended.

### Upgrade notes

- Same code as v0.0.20-beta.1.

## v0.0.20-beta.1 - 2026-11-24

Run MendCode on a server of your own and use it from anywhere: one command prepares a Linux VPS, saved remotes connect to it, sessions and code move between machines, and a domain mode serves several people with passkeys. Switching between chats, bots and sub-agents is faster and the daemon holds less memory. A Claude Code turn cut by a network failure resumes by itself, goals wait for background commands, ACP agents show their models in `/model`, `mendcode upgrade` works on Windows, and workflows tell the session that started them how they ended.

### Fixed

- A read-only workflow task keeps the MCP tools their server marks read-only, so an agent that only needs to look at a device or service can use them.
- The session that started a workflow is told when it completes, fails or blocks, with the reason, and can react.
### New

- Remote daemon: a full-token remote client can run turns on an ACP agent or pi when the host lists it in `remoteEngines` (off by default), `daemon service install --listener` keeps a listening daemon across reboots, `remote.json` accepts `"mode": "tailscale"`, and a renewed TLS certificate is served without a restart.
- One-command remote: `mendcode remote setup HOST --ssh USER@VPS` prepares a Linux VPS with Tailscale (installs MendCode with checksum verification, gets the TLS certificate with a renewal timer, creates a token for this device, starts the daemon service with its listener and saves the remote so `mendcode` connects). `--dry-run` prints the plan, a repeated or interrupted run continues where it stopped, `--migrate-settings`, `--acp-agents` and `--migrate-sessions` (projects matched by git remote and path in the repo, `--path-map`, `--clone-missing`) are opt-in and never move credentials. `remote pair` adds another device, `remote unpair` removes one, and `remote token create --expires-days N` makes a token expire.
- Session sync with a VPS (off by default): `remote setup|pair --sync` or `mendcode sync enable REMOTE` shows the host's sessions here as read-only mirrors, `mendcode sync take ID` continues one on this machine and `sync handoff ID` gives the host a session made here. One machine writes a session at a time, and a refused prompt names the one that owns it; if this machine drops off, the host takes the session back and anything not yet sent stays here as a separate, diverged copy. Memories and preference settings sync too; credentials, tokens and authority settings never do.
- Code between machines: `mendcode remote code handoff` pushes your working tree (tracked changes and new files, without credentials or huge files) to a new `mend/wip-*` branch without touching your branch, `remote code receive` checks it out in its own worktree on the other machine, and `remote code clone` clones a project only if it is missing. `remote code live enable --ssh USER@HOST` is an opt-in two-way sync of one project through your own Mutagen install, refused unless both clones are on the same branch and commit; `live status` pauses it when they differ (nothing watches the branches in between).
- Domain mode (off by default): `mendcode gateway setup --domain NAME` turns a Linux VPS into a MendCode server for several people on your own domain with free automatic HTTPS (Caddy and Let's Encrypt), or on a free `*.ts.net` address with `--funnel`. Each person has their own Linux user, daemon, data and keys, signs in with a passkey (no passwords), and pairs a terminal with `mendcode remote login URL`. Accounts come only from `mendcode gateway invite`. `--dry-run` shows the plan and a re-run is safe.
- `serve`/`web --unix-socket PATH` listens on a Unix socket instead of a loopback port.
- Saved remotes: `mendcode remote add NAME HOST:PORT`, `--remote NAME`, `--local` and a default remote, so typing `mendcode` connects to your daemon on another machine (falls back to this machine when it is unreachable).

### Changed

- The workflow tools say that a single task is a sub-agent call, not a workflow.
- `mendcode upgrade` works on Windows: it checks the SHA256 of the release's `mendcode-<version>-windows-x64.exe`, replaces the running `mendcode.exe` where it is installed, and removes the previous file the next time it starts. If the new file cannot take its place, the old one stays. `--rollback` is not available there.

### Fixed

- Windows: after a restart or a killed daemon, starting MendCode no longer fails with "daemon did not start" when the number of the old daemon's process now belongs to another program. A start that still fails says how the daemon exited and who holds the data directory.

- A pet you chose that the terminal cannot show (no pictures, an image too small for text) now shows no pet, instead of the default robot taking its place; the robot in text mode is smaller by default (13 x 7 cells, was 26 x 14).
- A goal no longer keeps continuing on its own while background commands are still running: it waits until one ends or prints a watched line, you write, or 30 minutes pass (`processLimits.goalWaitMinutes`), and the goal prompt tells the agent to end its turn instead of sleeping in the foreground.
### New

- ACP agents that list their models (`models`, switched with `session/set_model`) now show them in `/model` as `acp:<agent>/<model>`, and an agent's session mode follows MendCode's permission mode.

### Changed

- Docs: ACP usage is shown when the agent reports it.
- Docs: how to start PR review without reviewing PRs that are already open (`backlog.max_prs: 0`).

- Switching between chats, bots and sub-agents no longer stalls the daemon: a chat's sub-agent tree, file changes and the session lists answer quickly in projects with many sessions and sub-agents, and every client stays responsive while they load.
- The daemon holds far less memory with the code panel open across projects: a project's code graph for the Galaxy panel is loaded by a short-lived process of its own, and opening the same project again reuses its last overview while its files are unchanged.
- Streaming replies take less of the daemon's CPU: their deltas are written to the database in small groups instead of one commit each.
- Switching between sub-agents is faster and the terminal idles lighter while they work: a sub-agent with large tool outputs is kept for the way back like any other chat, the strip and jobs count refresh at a bounded pace, and frames while output streams are capped at 30 a second.
- `/reload` in a Claude session also ends its idle Claude Code process, so the next message starts one that reads your current plugins and hooks on the same conversation; a running turn or background task is never cut.

### Fixed

- A Claude Code turn cut by a network or provider failure (no connection, overloaded, 5xx) now waits and resumes by itself instead of ending as failed, and the next message after any failed turn starts on a fresh Claude Code process.
- When a goal is blocked, the agent tells you to reopen it with `/goal resume`.
- When the daemon is slow to start, the terminal keeps waiting for it; when it cannot start, it prints one readable error and where its logs are instead of a code dump.

- A chat deleted in one MendCode window now leaves the left list of every other window at once.
- A background sub-agent that waits for an approval is now announced to its parent and to you like any other waiting child, is rejected as timed out after 10 minutes (`subagentApprovalTimeout`) instead of waiting for ever, and may use the folders outside the project its parent was already let into.
- A chat reopened or reconnected (after a daemon restart, say) keeps the "took ... · ended ..." line under the last answer even when that turn was long enough to start before the first page of history.
- `mendcode plugins ...` (and `plugin list|enable|disable ...`), `/plugins` and `/reload-plugins` now run the profile (package) command, profile page and `/reload`; `docs --search plugin` finds the profiles card.
- When a session's shell is refused a profile change, the message now says to use the `profiles` tool (the user approves on a card) and that enabling or disabling needs no reload or restart.
- A queued message the engine already holds (read when the running tool ends) shows as delivered, with no drop or edit hint, and ctrl+k or edit on it say why instead of "queued message not found".
- In a Claude session, a message that starts with `/` is read as your text instead of running a Claude Code command and vanishing; a turn that ends with no answer now says so.
- A sub-agent started with an effort on a model that lists it (`high` on GPT-6.2-Astra) runs at that effort instead of being refused or dropping to the default.
- A message you send while a turn waits for a command that moved to the background is read at once; the command keeps running.
- The right panel, shown or hidden with `/panel`, stays that way in every session, bot chats included.
- The workflows page draws its list at once, the last one it had, while the daemon sends the new one.
- Switching sessions draws the right panel at once and asks the daemon for less.
- The session list stays beside every page you open when it is on, and a click on a chat in it works there.
- A model you pick in a bot's chat stays for that chat, including when it was picked before the first message and after a plan is applied.

## v0.0.19 - 2026-11-21

Everything since v0.0.17 comes to stable, v0.0.18 included. Bots (`experimental.bots`) with a face, a page, memory, skills and schedules, Hermes Agent bots, and a model you pick in a bot's chat that runs there. The sessions list starts a chat in any folder with `+`, orders by what you sent and holds still under the pointer. `/today` is one chat per day that sorts memories with you. Long chats scroll and switch faster with less memory. Sub-agents take a model and an effort in one call, say how far they are when asked, and keep their threads right when started again. Mermaid diagrams draw whatever the model wrote, searches carry the code graph's answer, and the compaction arcade has more games.

### Upgrade notes

- Same code as v0.0.19-beta.3.

## v0.0.19-beta.3 - 2026-11-21

The sessions list starts a chat in any folder with `+` or `n`, orders by what you sent and holds still under the pointer, and a working Hermes bot shows what it runs. `/today` is one chat per day on the main model that sorts memories with you and learns what you want in it. Sub-agents take a model and an effort in one call, say how far they are when asked, and keep their threads right when a message starts them again; a session with many of them opens at once. Mermaid diagrams draw whatever the model wrote, searches carry the code graph's answer, a model picked in a bot's chat runs there, and the compaction arcade has seven more games that stay when compaction ends.

### New

- Ask the main agent how far along a running sub-agent is and it now answers: a short summary of what the sub-agent has done, what it is doing and what seems left, with an estimate labelled as such or "cannot estimate". It is written by a cheap model only when you ask, from the sub-agent's recorded work, for MendCode's sub-agents and for Claude Code's own.
- The compaction arcade has new games: Blocks, Mines, Pong and Cycles against the computer, Glide, Stars and Crossing.
- A game you are playing when compaction ends stays on screen with its score until you close it with Esc.
- When a model greps for a function, class or symbol in a project that has a code graph, the search result now also says where it is declared and who calls it. It works for MendCode's own models and for Claude Code and its sub-agents.
- Models are told to look a symbol up in the code graph first, and to check its callers before changing it.
- The sessions list has a `+ New chat…` row and a `+` at the end of every project and bot: pick a folder (the open one first, type a name or a path) and start a chat there, with a bot too. `n` does it from the keyboard, `N` from any row.
- A Hermes bot that is working shows the sessions it runs in Hermes under it; opening one shows its messages to read.

### Changed

- Comments on the answer that are sent, or that come back as chips, leave one line without their text in `logs/comments.log`, so a comment that returns after it was sent can be traced.
- Breakout's paddle moves faster, and Snake is drawn with square cells.
- In the sessions list, Enter or a click on a project, a bot or its chats only folds and opens it; a chat starts from its `+` or `n`. Looking at a Hermes bot no longer makes an empty session.
- Sessions and projects in the list are ordered by the last message you sent, so an agent that works or answers no longer moves rows.
- Every project and bot shows the same number of sessions (`sidebarPreviewCount`, now fewer by default); the open session takes the last place and busy ones out of sight are counted in the header instead of adding rows.
- The list holds still while the keyboard or the pointer is on it, and `r` brings it up to date. A click on a row that changed under the pointer an instant before is ignored.
- `/today` is now one chat per day instead of a page with tabs. It opens with a short brief of what was done since yesterday per project, what waits for you and your pending memories as groups with counts, written by your main model, and then you talk to it.
- In the Today chat you can accept or decline memories by group, project, kind or topic, and tell it to always accept or never keep a project's or a kind's memories from now on, so they stop piling up in Pending.
- Anything you ask Today to do every day ("tell me how project X ended", "check that my server is up") is kept and carried out in every following Today, with your normal permissions; a check it could not run is reported as such.
- The first Todays ask how you want yours and propose a shape from what you actually did that week.
- The old `/today` page is gone: its tabs, pins, dismissed rows and triage key. Today is local only.

### Fixed

- A finished sub-agent's report now reaches the model whole: the completion notice carries it, and reading the child's thread with `limit=1` returns its last message in full instead of cut off.
- Compacting a bot chat that runs on Claude Code now goes to Claude Code instead of answering "Nothing to compact".
- Launching a sub-agent with a given model and reasoning effort is now one call: the `task` tool and the `delegate_task` bridge tool take `effort` (or `variant`) next to `model`, so no agent file is needed, and an effort the model does not have is refused naming the valid ones.
- Opening a session while many of its sub-agents write at once no longer waits on them: the daemon stays responsive, and uses less CPU whenever any session streams, in a data directory that has run many sub-agents.
- Interrupting another session with `threads` now says when that session's queue was left held and that the user must release it; before, the answer said the queue was untouched and the calling session waited for work that did not start. The held queue of the interrupted session names the session that cancelled it instead of saying "your cancel".
- `mendcode session inspect`, `status` and `list` now show a session with no turn and a held queue as `held`, with how many messages wait, instead of `running`.
- A Claude Code sub-agent that the session sends a new message to after it finished now shows the message, its new work and its new end in a thread; before, its thread kept saying done while it worked unseen.
- A mermaid block in an answer is now drawn whatever the model wrote: every link and node form of a flowchart, names in any language, and diagrams too wide or too large for the chat (wrapped, stacked, cut at the edge with `/diagram` to see them whole, or listed); only text that is not a diagram shows as source, with the line that was not understood instead of "unsupported diagram".
- Clicking elsewhere or scrolling no longer pauses the arcade game or moves the keys to the prompt; Esc, q or Tab leave it.
- In Stars, a shot always takes down a raider it meets, also one that marches into it; shots also fly faster.
- In Breakout, the ball no longer slips between two bricks that touch at a corner, and the ends of the paddle catch it.
- In Pong, the computer no longer misses serve after serve in a row, and on small fields a paddle that never moves no longer wins: shots off the ends of a paddle are steeper and the computer's returns vary.
- In Glide, holding the flap key through a crash no longer starts a new flight before you see the crash.
- An arcade game is no longer drawn cut off when the terminal gets narrower than its field: the compaction panel shows until it fits again, and the game waits where it was.
- Arcade games keep an even pace even when frames come late, and a game that is paused, over or waiting for its first move no longer keeps the screen redrawing; Snake now says Paused when you pause it.
- When Claude Code or pi compacts the context on its own in the middle of a turn, the session now shows it as compacting (with the compaction panel), notes the tokens before and after, and counts it in usage; before, the context shrank without a sign.
- Send now works on a steering message the model already took while a tool runs: it stops that tool and sends the message; Esc gives it back to edit or drop, as the notice now says.
- A model you pick in a bot's chat now runs there instead of the bot's own model; picking the default again goes back to the bot's.
- A sub-agent that has just started (no step yet) opens on its empty thread, which fills as it works, instead of saying it is no longer running.
- A sub-agent's thread that is still short starts at the top of its frame, with no empty band above it, in a chat with long history.
- An unsent draft is no longer lost when you switch to a chat and leave it again before it finished opening.
- The start screen's title under a pet fades from white to grey in the MendCode theme, with no light blue.

## v0.0.19-beta.2 - 2026-11-21

Long chats scroll, page and switch faster and hold less memory: older history loads before you reach the top without redrawing what is already drawn, a chat read to its start lets the far history go once you are back at the bottom, and going back to one of your last chats is instant. New ChatGPT subscription models appear on their own. Pasted text and images come back as chips when a message returns to the prompt, a bot's unsent chat is kept, workflows leave the left list, sessions talk to each other in full access, and the activity line says what the model is doing.

### New

- `mendcode bot list` and `mendcode bot show <name>` show the bots from a shell: their state, chats by folder, what is running or waiting for you, and their schedules.

### Changed

- `/workflows` follows the page standard, keys on the title row. Runs about the same item are one group, a council's reviewers one row, and each row says where the run is or how it ended. A run reads as a timeline: its phases in a row, then each step with its model, engine, time and what it does now; checks fold into their phase.
- In full access, sessions talk to each other without asking: Claude Code and Codex reading, searching or waiting on another session, and any session messaging or opening one in another project. The other modes still ask.
- The activity status says what the model does now instead of repeating the chat: `Thinking…` between steps, `Writing…` while it writes, a command by what it does (`Running tests…`, `Building…`, `Committing…`) rather than its command line, the step in progress (`step 24`) and how long a long step has taken.
- An open sub-agent's thread shows that agent's step and what it does now, no longer the title of its last call while it thinks or writes its answer.
- `/workflows` is easier to read: no boxes, each run led by its state mark, the selected run with a progress bar and its tasks under their phase or step, and only the keys that apply listed at the bottom.
- Esc Esc only stops a turn that has taken more than four steps (tool calls, thinking or text); it no longer takes that message back.
- The left list shows how many sub-agents a session (or a bot's chat) has working, `↳2`, and keeps it spinning while they work after its own turn ended; a session compacting says `compacting` where its time was.
- While only other sessions work, their symbols in the left list and the home screen turn more slowly, so a chat at rest uses less CPU.
- Opening a chat from the left list no longer waits for the previous chat to be released first.
- In full access a script workflow starts at once, like any other tool; other permission modes still show its source and ask first.
- Computer Use reads an app as a compact text tree and, after the first look, sends only what changed; actions say whether a change was seen afterwards, and a window can be restored, reopened or selected while the app stays in the background.

### Fixed

- A chat whose latest turns are mostly sub-agent work no longer opens at the top over an empty band: it sits at the bottom over the prompt and older history is read until the screen is full.
- New ChatGPT subscription models appear in the native harness by themselves: the list is asked as the latest Codex release, checked once a day, so a model OpenAI adds needs no MendCode update.
- A pasted block or multi-line message that mentions a command such as `/mend-decide` is sent as your message instead of running that command with the whole text as its arguments and showing it as a notice.
- A message brought back into the prompt (↑ history, a queued message taken back, Esc Esc, a stash or a draft) shows its large pastes and images as the same chips it was written with, and a message sent after a draft is left and reopened keeps its paste. A bot's unsent new chat is the one you return to from its row.
- Workflow runs no longer appear in the sessions sidebar, even while they work; they live on the Workflows page.
- The Workflows page agrees with itself across "This project" and "All projects": a folder written with a trailing slash counts as the same project, "All projects" no longer shrinks to the current folder when the sidebar refreshes, and its title no longer names the current project.
- A long chat read back to its start no longer keeps all of it in memory: once you are back at the bottom the far older history is let go, and scrolling up loads it again.
- Clicking a background sub-agent of a Claude chat opens its thread even in a long session, and the Background card lines its rows up in one column.
- Going back to one of the last chats you left is instant: it shows where you were reading and only what came in meanwhile is fetched, instead of the whole chat being loaded and laid out again.
- Each older page of a long chat joins without reading the rest of the loaded chat again, and a sub-agent's step cut by a page ends with its output instead of staying open and empty.
- Scrolling up a long chat keeps the messages it already drew instead of drawing all of them again for each older page: reaching the top of a very long session costs a fraction of what it did and no page takes longer than the last.
- Older history is asked for a screen before the top, so scrolling up shows more history instead of a "loading earlier" line.
- A chat scrolled to the top never shows an empty screen when it lays out in fewer rows (a wider terminal, folded groups), and its first line stays in reach when the jump pill takes or gives back its row.
- Send now on a queued message that the daemon had already taken no longer leaves a "queued message not found" notice stuck on the prompt.
- The sessions list no longer reorders as you move between chats: a half-typed prompt saved when you leave a chat, or typed in the one you just opened, does not lift it to the top; only conversation moves a chat up.
- While a turn runs with the galaxy in the panel, the terminal draws less than half as many frames: the galaxy moves on the spinner's frames instead of its own.
- Switching to another chat of the same folder asks the daemon less: no second read of the session list, and one read of the chat's details instead of two; a bot's chat in another folder opens without a lookup first.
- The activity line shows how long a turn has run and its tokens also when the turn started before the terminal opened it or longer ago than the loaded history reaches.
- A bot on the balanced or full tier can message, wait on and interrupt other sessions like the main agent, instead of being limited to reading them.
- Another session's work no longer redraws the terminal and asks the daemon for its background work several times a second; only a change you can see does.
- Scrolling to the top of a chat or a sub-agent's thread reaches its first line and stays there, instead of bouncing a row short and hiding the start of the message sent to the sub-agent.
- An open sub-agent's thread stops loading the session's older history once its own start is shown, and no longer draws "earlier · scroll up" over its first line.
- The right panel's galaxy and clocks stop redrawing the screen while an open file or another view hides them.
- A sub-agent's call in the chat shows what it was asked in bright text, like a command, instead of all dim.
- In a sub-agent's own session, the Agents list keeps the parent's Claude Code background agents instead of dropping them; selecting one opens it in the parent.
- A working session of another project, or a bot's chat with sub-agents at work, keeps its spinner in the left list after you open another chat, instead of a still mark.
- When several packages bring a command of the same name, each runs as `/<package>:<name>` and the menu lists all of them; the bare name says which ones exist instead of running one of them.
- A command whose description is longer than 120 characters loads with the description cut, instead of being left out.
- A message sent while a tool runs is no longer lost when you cancel the turn before the model reads it: it waits in the queue and goes with your next message.
- Esc Esc puts the undone message and its images back in the prompt at once, and in a Claude Code session the next message goes through after an undo instead of failing with "did not apply the earlier undo".
- Computer Use keeps working on an app with no open or focused window (a menu-bar app, or one whose windows were closed): it lists the app's windows, menu bar and status items instead of failing, and menu-bar apps appear in the app list.
- A long Computer Use task no longer stops at a screenshot limit: older cached captures are removed as new ones arrive.
- With a sub-agent's thread open, ← and → change sub-agent even while the left list shows; Alt+← enters the list there.
- The Bots section of the left list appears as fast as the ordinary chats: the list of other apps' bots (Hermes) no longer holds it back, and the home screen no longer asks for the bots a second time.
- A pull request review warning (GitHub refusing the commit status) no longer prints over the chat input when the terminal runs the daemon itself; it goes to the daemon's log.
- A crash screen raised while the chat is closing no longer opens the alternate screen over the shell.

## v0.0.18 - 2026-11-16

Experimental bots (`experimental.bots`) come to stable: bots with a face and a page, memory and a recent-activity digest, notes, skills and schedules of their own, every session in reach, Hermes Agent bots on this machine, and the bots at work on the home screen. The left list gets a search, keeps projects in place, folds old sessions, fills its height, marks what each session waits for, shows the projects you typed in and lets you hide one; Enter on a project starts a chat there. The terminal starts lighter.

### Upgrade notes

- Same code as v0.0.18-beta.4.

## v0.0.18-beta.4 - 2026-11-16

A bot's chat names the bot's model from the start and keeps its first message where you wrote it, a plain new chat no longer inherits a bot, the home screen's Bots block reads like the Agent View, and pasting reaches the left list's search and the bot form. The wheel scrolls the left list; a bot's chat opens as fast as any other.

### New

- The mouse wheel or trackpad over the left session list scrolls the list instead of the chat.

### Changed

- The home screen's Bots block reads like the Agent View's sections: a `Bots` title, then one row per state with the bots on the left and the state on the right, in the Agent View's column (also when there are no sessions).

### Fixed

- A chat with a bot names the bot's model under the prompt after its first message too, and when Enter on the bot reuses the blank chat already open, instead of the session's default.
- An external bot that its app reports busy stays busy when one of its MendCode chats goes idle.
- `/new` and a project's row in the left list start a plain chat even when the blank chat they reuse was opened from a bot: the first message no longer gives it the bot.
- A message sent as the first one of a bot's chat stays in that chat when you open another chat while the bot is being assigned.
- Pasting into the new bot form fills the field it is on, and never answers the delete confirmation: a pasted `y` or `m` does nothing there.
- Pasting while the left list's search is open goes into the search instead of the prompt.
- `/new` on the blank chat a bot opened also drops the bot's name, color and agent from the chat, not only its model.
- A chat with a bot keeps the bot's variant in the status row.
- The home screen's Bots block stays current when the left list is hidden or the terminal is too narrow to draw it.
- Clicking and hovering the home screen's bots works when the project's root or a session title holds the word "Bots".
- The home screen's Bots rows that show icons alone stay within the block's width.
- Opening a bot's chat from the left list draws it as fast as any other chat: looking up the bot's model no longer holds the chat's first frame.

## v0.0.18-beta.3 - 2026-11-16

Experimental bots learn on their own (notes, skills of their own, schedules), see every session and reach Hermes Agent bots on this machine. The left list keeps projects in place, shows only recent sessions, fills its height, marks what each session waits for, lists the projects you typed in and hides the ones you choose. This beta also fixes what review found in the betas before it.

### New

- Experimental bots: with a Hermes Agent running (on its own or inside a desktop app), its profiles show in the sidebar's Bots section with their model; Enter starts a chat with one, `o` opens its page, and the replies come from the real bot.
- In the session list, a working row shows how long its turn has run, a session waiting for your answer or a plan review has its own mark next to the approval one, and a PR shows its state (`#812 merged`). The selected row also names its branch and worktree.
- The Settled shelf shows 10 sessions and `+ N more` adds 25 each time; a session whose PR is merged or closed settles by itself and comes back on new activity.
- The left list shows only sessions from the last 7 days, with the open, working, waiting and pinned ones always there; a `+ N older` row opens the rest. `/customize` › Top & side › Recent days sets the window (0 lists every age).
- The left list fills its height with projects instead of stopping at six; `Projects shown` still caps it when you set a number.
- MendCode now records who created each session and who sent each message: you in the terminal or web UI, the command line, another agent, or the daemon itself (loops, workflows, the PR reviewer). Sessions show it as `origin` and `lastHumanAt` in `session.list`.
- The all-projects list shows the projects you typed in by default; folders where only tools worked wait behind `+ N more projects`. `/customize` › Top & side › Projects from switches it to `all`.
- `x` on a project's row in the left list hides it, and `/customize` › Top & side › Hidden projects brings it back.
- `/customize` → Sidebar & panel has a "Panel at start" row: remember (as before), shown or hidden decides whether new terminals and new chats open with the right panel; `/panel` still toggles it.
- Experimental bots learn on their own: a bot can keep a note (`bot_note`), save a skill after a task that worked (`bot_skill`, kept in its own folder, offered only to it, you are asked the first time per skill) and schedule its own work when you say "every day at 9" or "every Monday" (`bot_schedule`, you are asked every time). Each shows in the chat as a short card: Learned, New skill, Scheduled.
- Loops and bot schedules can wake on chosen weekdays: `weekly mon 09:00` or `weekly mon,thu 09:00 Europe/Madrid`.
- `bot.list` reports each bot's schedules, so its page can show them.
- The left list has a search: `/` in the list (or `ctrl+x <` from the chat) finds sessions, projects and bots by name as you type, with the matched letters marked; Enter opens a session, starts a new chat in a project or with a bot, and Esc puts the list back as it was.
- Experimental bots: the home screen's Agent View lists the bots that are working, waiting for you or in trouble, one row per state with their icons and names and a `+ N more` when they do not all fit; Enter or a click on one opens its latest chat, or its page when it has none. Idle bots are not shown.

### Changed

- In the left list, Enter on a project starts a new chat in that folder and Enter on a bot's `chats` row starts a chat with the bot. Space folds or opens any header; `←` folds an open header and `→` opens a folded one; a click on the ▸/▾ arrow folds, a click on the name does what Enter does.
- Bots of another app (Hermes) list under one foldable row per app (`▸ hermes · 23`), folded unless a bot works or has a chat from the last day. Their chats are listed under the bot like a MendCode bot's, in the left list and on the bot's page.
- A chat with a bot wears the bot's colour on the prompt's rules and lead glyph, and the footer leads with the bot's glyph and name.
- The terminal starts lighter: the vim layer, headless runs, pane integration, export and support output load only when used.
- Enter on a bot opens a blank chat with that bot selected; it is listed, with its title, only once the first message is sent.
- With experimental bots on, a bot sees every session: it lists, searches and reads any of them without the per-session prompt, and its prompt names the sessions running right now in every folder. Plain sessions keep the prompt. A bot's prompt now goes: who it is, personality, skills, memory, recent activity, what is running now, then how to look deeper and learn.

### Fixed

- With experimental bots, the home's Bots block follows the chats of other apps' bots too and asks again when its first list failed; bot chats stay under Projects when bots are turned off, and projects past the first six in the left list fold with Space and the arrows.
- Opening a chat from another folder in the left list now moves the terminal to that folder: the footer, the code graph, the branch, the project's lists and the folder a new chat starts in follow it.
- A chat's age in the list and its place in the ranking move only with real conversation (a message or a turn), not with background bookkeeping; chats bumped before get their real age back.
- A bot shows as a problem only for ten minutes after one of its chats fails, or until it has newer activity that went well; before, one failed chat kept it red for good.
- A PR review whose fetch fails because the network or DNS is down now waits for the network instead of spending its attempts, and its notice says what git reported.
- Opening a chat in another project no longer moves the project groups in the left list: they rank by their latest message activity, and a streaming turn does not shuffle them.
- A bot set to a Claude Code model (or another engine's) now runs its chats there instead of failing on MendCode's own engine, and a new chat with a bot shows the bot's model under the prompt from the start.

- Opening `/add-dir` or changing a run limit in a sub-agent that runs without tool limits no longer stops its next turn on Claude Code or Codex.
- Cancelling a turn now revokes the sub-agent bridge access that turn held, and the access an earlier turn kept for background agents is hidden from output like the current one.
- Workflow work agents given the same `cwd` now take turns instead of editing one worktree together, and an agent can no longer be sent to the directory its own run started in.
- A command that moved to the background no longer shows a secret in its end-of-turn report, a custom command's `!` expansion always waits for the command's full output, and a turn that ends on its last step, a structured answer or the step limit still waits for such a command.
- Opening a sub-agent from the strip while older history loads no longer opens something in the session you switched to meanwhile.
- The reviews page keeps every running and waiting review when the list is too long for one reply: it drops older finished reviews first, then the decision logs of live ones.
- Esc Esc on a message the model has not answered keeps running sub-agents instead of taking it back with them, the third Esc stays with the session you interrupted, and sub-agents that would not stop are reported instead of counted as stopped.
- A Claude Code background agent that is still working keeps its thread when many later turns start short agents.
- A remote client can no longer start pi or an ACP agent by choosing an agent whose model is one of them; those engines stay local only.
- With a sub-agent waiting for your answer or a plan review, the plain arrows keep moving between sub-agents (Alt+arrow enters the list), as they do for one waiting to be approved.
- Opening the last page of the Settled list in the sessions sidebar selects the first session it shows instead of dropping the selection.
- In the all-projects sidebar the arrow keys now stop on every project the list draws when the project count is automatic, a folder used in the last day stays listed when the height cuts the list, and the expanded list keeps its projects in activity order.
- The PR reviewer reads an SSH connection or DNS failure of a git fetch as the network outage it is and waits, instead of counting it as a failed attempt.
- Experimental bots: duplicating a bot always renames it, a save too large for the agent loader is refused instead of hiding the bot, saves at the same time no longer clash, editing a bot keeps its permission rules and replaces a frontmatter prompt, deleting with its memory keeps the bot if the memory cannot be removed, and `docs commands` lists `/bot` when bots are on.
- The sidebar's bot states no longer go back to an older state when the bot list answers after a newer push, a custom sessions sidebar view keeps its full width when bots are on, and a bot's picture with a second PNG header is refused.
- A new chat with a bot shows under the bot's chats from the first message instead of under Projects until a refresh, and starting a chat opens the bot's chats.
- In the left list, `+ N more projects` and a project's `+ N more` / `+ N older` rows reveal one page of eight per press instead of everything, keep their count for the rest, and put the cursor on the first row that appeared.

## v0.0.18-beta.2 - 2026-11-15

Experimental bots arrive behind `/experimental bots on`: agents with a name, a face, their own memory and a sidebar section, that you send to work in any folder. The sidebar can list every project, and the sub-agent arrows move only between sub-agents still working.

### New

- Bots in the sidebar: Enter or a click on a bot starts a new chat with it in the folder you opened, `o` (or `/bot open`) opens its page, which now looks and scrolls like the other pages, bots come first by default, a bot's chats fold under it instead of mixing into the project lists, the icon has one space after it, a folder you used today stays listed, and the list follows other terminals live without polling.
- The left list can show every project as folding groups (`/customize` › Sidebar projects), and with experimental bots on it also lists the bots with their state, marks a bot's sessions with its icon, opens a bot's page (new session in a folder, edit, memory) and takes a starting layout (projects first, bots first, icons only, from scratch) with sections you order and hide.
- Experimental bots (`/experimental bots on`): an agent with a name, a look and its own memory that you send to work in any folder. `/bot new`, `/bot list`, `/bot edit` and `/bot duplicate` make and manage them, and `/bot memory` teaches one.
- Experimental bots share one growing memory: a new chat with a bot starts knowing, in a short summary, what it did in the last day in every folder, keeps notes from its finished sessions, and can search its own past chats and notes on its own (plain chats stay from scratch).
- Experimental bots have a form: `/bot new`, `/bot edit` and Edit on a bot's page open name, color, shape, face, personality, model and permission with a live face, and nothing is written until Create or Save. `/bot new -d <description>` has the model draft it into the same form to confirm.
- Experimental bots can be deleted with `/bot delete <name>`, the Delete action (`d`) on a bot's page or the form's Delete button. It asks first (lowercase `y`), removes the agent file, keeps the bot's memory unless you choose to remove it too, and never deletes its sessions.
- With experimental bots on, a bot's page shows its face beside its details, moving only while the page is open, and where the terminal draws images the left list shows each bot's picture in place of its icon.
- Experimental bots have a face made from their name (same shape and color every time) that shows whether the bot is sleeping, listening, thinking, talking, waiting or has a problem: a real picture where the terminal shows images (a bot's own `avatar` when it has one), else text, else plain ASCII.

### Changed

- The all-projects left list shows projects (git work trees and the folder you opened, not the home, hidden or temp folders), ranked by use: the opened one, those with work in progress, then the latest up to `/customize` › Projects shown (6), the rest behind `+ N more projects`; every group starts open, other projects preview three sessions, and the whole list is driven from the keyboard (`←` focuses it, `↑` `↓` `Enter` move and act, `→` or `Esc` go back; `Alt+←` while a sub-agent is working).
- With experimental bots on the left list shows every project by default (`/customize` › Sidebar projects is now `auto`, `folder` and `all` keep their meaning), and the sidebar rows in `/customize` stay available when the sidebar mode is hidden.
- The left list with every project (or with bots on) shows only the latest 5 sessions of each project, plus the open one and any that work or wait, with a `+ N more` row that opens the rest and a `show less` row that folds it again; `/customize` › Sessions per project sets how many (1 to 50). Chats nobody used no longer fill it; `/sessions` still lists them.
- The `/btw` side chat shows how to start a new chat and open earlier ones: type `/new` or `/history` in it (or `/btw new`, `/btw history`), named in its header and in an empty chat.
- The advisor is no longer consulted on its own at the end of a turn. The agent asks it only when you or the project's instructions say so, before the work rather than after; `advisor.checkpoints` turns the automatic consultations back on.
- The `/btw` side chat reads more easily: your questions stand out, each exchange has room around it, and the panel no longer repeats its name above the box.

### Fixed

- In the left list, `Tab` and `Shift+Tab` jump to the first row of the next and the previous section (Projects, Bots), `b` jumps to the first bot, and `↑` on the first row and `↓` on the last wrap around; the list's header shows `tab section`.
- A session started with a bot now runs as that bot: the model chip and footer show the bot's model, the bot's turn opens with who it is (its name and description) before its personality and memory, and an image check or engine choice uses the bot's model instead of the session's.
- The bot form's preview shows the bot's real picture (or its own image) on terminals that draw images, and it changes as you pick a shape or color; and the text face is now a small pixel-art character in the bot's color instead of line drawings, with the plain ASCII face kept for the ASCII glyph setting.
- A bot's face is a picture only on terminals known to draw images; elsewhere, including terminals that only list sixel support, the page shows the text face instead of an empty area.
- The left and right arrows between sub-agent chats move only between the sub-agents that are still working, not through the finished ones.
- A Claude sub-agent started before a daemon restart and woken by a message shows its work in its own thread again; before, what it did was not shown or kept, so neither the session nor `/btw` could see it.
- Restarting or stopping the daemon ends every Claude Code process it ran; one with a background agent could stay alive and keep working beside the new process for the same session.

## v0.0.18-beta.1 - 2026-11-14

Long commands no longer block a turn, Esc Esc spares running sub-agents, Claude Code sub-agents show everything they are told and do, and workflow agents can work side by side in their own worktrees.

### New

- Workflow scripts can run an agent in a git worktree they made themselves (`agent(prompt, { cwd })`); such agents work in parallel without holding the project directory.

### Changed

- `mendcode usage` now lists each day's input, output and cache tokens, and each engine's sub-agents, so these no longer need `--json`.
- Esc Esc now stops only the turn: sub-agents keep running, also Claude Code's background agents. A third Esc right after stops them too.
- A command the model runs that is still going after 15 seconds moves to the background with its output so far: the model gets control back and can keep working, wait for it or stop it. The turn still waits for it before answering, and it still stops at its timeout or when you cancel.
- In full access, a workflow script of an installed package started by its name starts without an approval card; a script the model writes, or one saved in the project or the user's folder, still asks in every mode.
- Editing a steering message the model already took now says it reads it when the running tool ends and to send a correction instead, rather than "that message already started".
- A sub-agent that runs while the session goes on is marked `async` instead of `bg` in the agents list and its thread, so it no longer reads as a background command; an engine's own agent listed with the commands reads `agent`.

### Fixed

- A message the session sends to one of its Claude Code sub-agents now shows in that sub-agent's thread, so you can see what it was told and that it is waiting for its next step.
- Pasting a path that is no file (to talk about it) keeps it as text without leaving a "not a file or directory" error above the prompt.
- A long build or install the model runs, once it moves to the background, may run up to 30 minutes instead of being cut at 10.
- MendCode no longer closes with an error when the daemon is slow to answer as it opens (a computer short on memory, after an update): it says so and keeps trying.
- A Claude Code sub-agent that is sent a message after it finished shows its new work in its thread again, instead of staying marked done with nothing more.
- A sub-agent's thread no longer ends with an empty bullet when its final report repeats its last message.
- A sub-agent detached with `b` in `/tasks` keeps running when its parent's turn is interrupted, as detaching promises.
- A Claude Code or Codex session asked to tell another session something now finds it among your MendCode sessions by its title and sends the message there, instead of looking only at Claude Code's own processes and giving up.
- The reviews page keeps refreshing once many pull requests have been reviewed: the oldest finished reviews are left out of the list instead of the refresh failing and the page staying on an old list.
- Clicking an agent that Claude Code runs in the background, or opening it with ctrl+x ↓, opens its sub-agent thread even when the call that started it is far back in a long session, instead of the background commands card.
- A workflow whose work agents each run in their own worktree no longer keeps other workflows from starting in the same directory.
- Commands such as `mendcode workflow list --json` and `mendcode export` no longer cut their output short when it goes to a pipe (`| jq`, a script).
- `mendcode run --offline`, `--tools` and `--exclude-tools` also turn off the provider's own web search and image generation, so a ChatGPT model no longer searches the web in a run that excluded it.
- `mendcode run` with `--tools`, `--exclude-tools` or `--offline` on a model another engine runs (Claude Code, Codex, pi, an ACP agent) now fails before calling the model instead of running with every tool, since those engines cannot be held to the limits.
- A Claude Code or Codex session runs the workflows it starts through MendCode, so they show in `/workflows`; it no longer starts Claude Code's own hidden workflow and tells you to watch `/workflows`.
- A Claude Code session whose background sub-agents are still running can launch sessions on other models in its next turn; it no longer fails with an Authorization error and a request to run `/mcp`.
- The list of sub-agents and background commands above the prompt shares its rows: when one list is short the other shows more, and the sub-agent you are reading always keeps its row.
- The assistant can remove an ACP agent you ask it to remove (it proposes the change for your approval) instead of failing and sending you to `/acp`; it also knows API-key providers are removed in `/providers`.

## v0.0.17 - 2026-11-13

The `/btw` side chat can be selected and copied like the transcript, and the workflows page opens however many workflows there are.

### Upgrade notes

- Same code as v0.0.17-beta.1.

## v0.0.17-beta.1 - 2026-11-13

The `/btw` side chat can be selected and copied like the transcript, and the workflows page opens however many workflows there are.

### New

- The `/btw` side chat can be copied from: drag to select and copy, double or triple click for a word or a line, a `copy` button under each answer, and the transcript's `copy` buttons on code blocks.

### Fixed

- The workflows page opens with many workflows across projects: it lists the newest and says how many older ones are not shown, instead of failing with a frame-limit error.

## v0.0.16 - 2026-11-12

Remote control comes to Discord, with a thread per session, and Telegram gives each session its own topic with formatted answers; with Claude Code, a message queued while a tool runs is read right after it.

### Upgrade notes

- Same code as v0.0.16-beta.1.

## v0.0.16-beta.1 - 2026-11-12

Remote control comes to Discord, with a thread per session, and Telegram gives each session its own topic with formatted answers; with Claude Code, a message queued while a tool runs is read right after it.

### New

- Remote control on Discord: pair a channel of your server with `/remote-control discord pair`; every session runs in its own thread, a message in the channel starts a new one, and only you can drive it.
- An install guide your coding agent can follow: paste "Fetch https://raw.githubusercontent.com/MendCode/MendCode/main/install.md and follow it." into any agent.
- Telegram remote control follows several sessions and projects at once from one bot: with topics on in @BotFather, each session has its own topic, opened by pairing from another project, `/new` or `/sessions`.
- Answers in Telegram arrive formatted: bold, code, lists, links and quotes, with code blocks and tables in monospace.
- `--fast` turns on a session's fast mode from the command line, as `/fast` does: on `mendcode run`, the terminal, `session create` and `session send`; a model it does not reach is refused with the reason.

### Fixed

- With Claude Code, a message you queue while a tool runs is read right after that tool, not one step later; until then it stays in the queue as steering instead of showing as already sent.
- With Claude Code, a turn that compacts in a resumed session no longer counts the whole session's tokens as its own, in the activity line and in usage.

## v0.0.15 - 2026-11-11

Remote control shares the session you paired it from with your Telegram chat, the pair code is copied for you, pictures show in tool cards, and idle compaction on ChatGPT no longer runs after every turn.

### Upgrade notes

- Same code as v0.0.15-beta.4.

## v0.0.15-beta.4 - 2026-11-11

Building the code graph handles a helper process that cannot start without an error escaping.

### Fixed

- When the code graph's scan process cannot start, the graph is built in MendCode's own process without a broken-pipe error escaping.

## v0.0.15-beta.3 - 2026-11-11

Remote control never folds a phone message into a turn from the computer, and a second chat that joins a running session gets the whole turn.

### Fixed

- A message from Telegram always runs as a turn of its own, even when a turn from the computer starts as it is sent, and a chat that joins a session another chat follows gets the running turn from its start.

## v0.0.15-beta.2 - 2026-11-11

Remote control waits for a turn from the computer before running one from the phone, and a chat that joins a session never misses a turn that just started.

### Fixed

- A message sent from Telegram while a turn from the computer runs is answered with a note to wait or `/stop`, instead of leaving the chat unable to send more, and a chat that joins a session as a turn starts follows that turn.

## v0.0.15-beta.1 - 2026-11-11

Remote control shares the session you paired it from with your Telegram chat, the pair code is copied for you, pictures show in tool cards, and idle compaction on ChatGPT no longer runs after every turn.

### Changed

- Remote control joins the Telegram chat to the session you paired it from: its last turns arrive, turns typed in the terminal show in the chat, and a single message shows live progress. `/sessions` switches session from the phone and `/history` shows more turns.

### Fixed

- A picture the model reads shows in its tool card in terminals that draw images, also in Claude Code sessions, instead of `[image]`.
- `/remote-control pair` copies `/pair CODE` to the clipboard and keeps the code readable on screen until it expires.
- Idle compaction on ChatGPT and the OpenAI API no longer runs a couple of minutes after every turn: occasional cache misses no longer count as an expiry, and GPT-5.6 and later use OpenAI's 30-minute cache.
- A bare sub-agent no longer receives instruction files through a file mentioned in its prompt, and extensions no longer rewrite its prompt or messages.

## v0.0.14 - 2026-11-10

Computer Use no longer slows the app it worked in and sends browsers to the MendCode extension, which is on in the full tier; every tool call keeps its own row in the transcript; Claude Code sessions keep your language after compacting; and sub-agents can start bare.

### Upgrade notes

- Same code as v0.0.14-beta.1.

## v0.0.14-beta.1 - 2026-11-10

Computer Use no longer slows the app it worked in and sends browsers to the MendCode extension, which is on in the full tier; every tool call keeps its own row in the transcript; Claude Code sessions keep your language after compacting; and sub-agents can start bare.

### New

- Sub-agents can start bare: with none of your or the project's instructions, memories or skills, only the question, for a second opinion your conventions do not steer. Turn it on with `/tier task_bare on` and ask for a clean agent.
- A bare sub-agent on Claude Code also runs none of your Claude Code hooks.

### Changed

- Computer Use sends Chrome, Brave, Edge, Arc and Chromium to the MendCode browser extension, and tells you how to install it.
- The browser extension is on in the full tier: ask the model to use your browser and it offers to install it. Elsewhere `/tier browser_extension on` turns it on.
- Claude Code sessions compact at 200K tokens even when `compactAtTokens` is set higher for long-window models; a per-model `compactAt` still raises it.
- The whole memory graph groups each category with a dotted line in its color, so memories without links no longer sit apart in a list.

### Fixed

- Computer Use no longer leaves an app slowed after it ends: a session that goes quiet ends on its own and turns the app's accessibility mode off again.
- The Computer Use cursor stays where it last went, dimmed, instead of vanishing between steps.
- Every tool call keeps its own row in the transcript: reads, searches and commands no longer fold into `Read 5 files` or `N tools more`.
- Waiting for something on screen in Computer Use checks less often the longer it waits, so the app stays responsive.
- A PR review no longer picks up the `AGENTS.md` of a folder when it reads a file there.
- The code graph now covers a project's own git repository inside a folder that ignores it (a workspace holding the app's repo), so graph searches find that code instead of answering that nothing matches.
- Dream, `/btw` and memory extraction now wait out a busy or rate-limited provider and try again, instead of failing on the first overload.
- Usage counts now include the tokens Claude Code spends on compacting a conversation.
- Claude Code's own automatic compaction writes its summary in your language, so a long session no longer drifts into English after it.

## v0.0.13 - 2026-11-09

Image generation with a ChatGPT login works again, the default theme is called MendCode, profiles can start from a clean look, and diagrams read better in a narrow terminal.

### Upgrade notes

- Same code as v0.0.13-beta.1.

## v0.0.13-beta.1 - 2026-11-09

Image generation with a ChatGPT login works again, the default theme is called MendCode, profiles can start from a clean look, and diagrams read better in a narrow terminal.

### New

- `mendcode profile new <name> --clean` makes a profile that starts from MendCode's clean look: while it is on, your own look settings and UI modules are set aside, and disabling it brings them back.

### Changed

- The name `mendcode-next` is gone: `--json` lines carry `"schema": "mendcode.cli"`, the migration report `mendcode.migrate`, `mendcode upgrade` keeps its binary as `<data dir>/bin/mendcode`, and the development wrapper is `mendcode` (`MENDCODE_BIN_DIR`).
- The default theme is now called MendCode (`mendcode`, formerly Ink: mendcode.dev's black and white); like before it keeps the terminal's own background, so transparency and blur show through. The green Mend theme is gone: a saved `ink` or `mend` opens MendCode, and v1's orange theme is `mendcode-v1`.
- graft's tally line no longer ends the answer; the turn's closing line shows it as `graft ~70k`.

### Fixed

- An install whose executables were still called `mendcode-next` moves them to the new name on its next upgrade and keeps its rollback; uninstall removes them too.
- A sequence diagram's messages from the last participant to itself get the room beside it, so they no longer break one word per line; none of their words is cut.
- A generated picture's path shows your home folder as `~`; copy path still copies the full path.
- Dream no longer stays on "running…" while a session waits for your approval, even one you archived; background work only waits for sessions that are really working.
- Mermaid diagrams read better in a narrow transcript: a sequence gives its spare room to its long messages instead of splitting them, and a state diagram writes a state's transition to itself beside its box and never lets two labels land on the same row.
- Image generation with a ChatGPT login works again: when the image model refuses the reasoning effort, the request is sent again at once without it, quietly and in the same image card.
- A look change saved while a profile is on (for example the theme, from chat) keeps only that change; the profile's other keys stay the profile's.
- The home's Completed list no longer shows sessions that were never written in, and an untitled session reads "Untitled session" instead of its id.

## v0.0.12 - 2026-11-08

Computer use is much faster and smarter, with its own cursor, and a profile can give a clean look by switching off your own terminal modules.

### Upgrade notes

- Same code as v0.0.12-beta.1.

## v0.0.12-beta.1 - 2026-11-08

Computer use is much faster and smarter, with its own cursor, and a profile can give a clean look by switching off your own terminal modules.

### Changed

- Computer use is much faster: a batch of actions no longer waits for the cursor, and a single action no longer waits for its animation. A task like 12 + 34 in Calculator runs in a fraction of a second, and the model is taught to do a task in one call.
- Computer use tools are smarter: steps can name the button instead of its ID, an action waits for the app to settle and returns what changed, a session starts by the app's name (also in your language), an app that is still opening is waited for, and an argument past its limit is brought to the limit instead of failing.
- The computer use cursor has its own look, a coloured dot with a black action tag. Each MendCode picks its colour when it starts, and two running at once never share one. The cursor stays with the controlled app: a window covering the app covers the cursor too.
- A profile can switch off your own terminal modules and views while it is on (for a clean demo look without your footer extensions), together with your footer, mascot and panel; turning it off brings everything back exactly as you had it.

## v0.0.11 - 2026-11-08

Replies stay in your language after background tasks and compactions, and the sidebar counts read more clearly.

### Upgrade notes

- Same code as v0.0.11-beta.1.

## v0.0.11-beta.1 - 2026-11-08

Replies stay in your language after background tasks and compactions, and the sidebar counts read more clearly.

### Fixed

- Replies stay in your language in turns a background task starts and after a compaction. Claude Code sessions also get a standing language rule and write their compaction summary in your language, and MendCode's own notices no longer move the reply language to English.
- The sidebar's running and approval counts have a space between the mark and the number.

## v0.0.10 - 2026-11-08

An undo in a Claude Code session no longer gets stuck waiting, so idle compaction keeps working.

### Upgrade notes

- Same code as v0.0.10-beta.1.

## v0.0.10-beta.1 - 2026-11-08

An undo in a Claude Code session no longer gets stuck waiting, so idle compaction keeps working.

### Fixed

- In a Claude Code session, an undo now reaches Claude Code in turns that run with their own MCP servers too. An old undo no
  longer stays waiting, so idle compaction can't fail on it or cut the conversation back to that point.

## v0.0.9 - 2026-11-08

Agents ask for Claude models by name and keep going on long tasks, Claude Code sessions compact while idle, PR watch waits
for MendCode's own review, the reviews page can be cleaned up, and replies stay in your language.

### Upgrade notes

- Same code as v0.0.9-beta.2.

## v0.0.9-beta.2 - 2026-11-08

Agents ask for Claude models by name and keep going on long tasks, Claude Code sessions compact while idle, PR watch waits
for MendCode's own review, the reviews page can be cleaned up, and replies stay in your language.

### New

- `/customize` → Home → Logo size picks large, medium or small for any logo kind, and Home position puts the home's block in the middle or at the top.

### Fixed

- Creating thousands of items in the same instant no longer fails with an id error.
- `mendcode doctor` tells warnings (a skill another layer overrides, a field an agent file cannot use) apart from real problems, checks the binary, PATH and login, lists Claude Code, Codex and Rex when installed, and ends with one line saying whether MendCode works.
- The installer runs the binary it installed and says whether its folder is on PATH, with the exact line to add for your shell.
- The home's logo keeps its size and place while the slash menu is open.
- Logo kind `both` draws the same letters as the wordmark instead of another font.
- The big title sits a row further from the mark where the screen has room.
- Replies stay in your language after a background task or Monitor ends in Claude Code, and after a short or mixed message; a Spanish message with English words is no longer answered in French.
- `mendcode workflow list` shows the newest 50 runs (`--limit N` up to 500); with hundreds of runs `--all` failed.
- A workflow step no longer reads the files an earlier, finished step of the same run wrote as another session's work, and no longer stops to leave them alone.
- Asking for a sub-agent by a Claude family name ("opus", "sonnet") runs it on your Claude Code model the first time, without naming the engine; when a call still cannot run, one error says everything to change. Agents with tool or path rules are marked "native models only" in the task tool.
- Reviews page: `d` removes a finished review (failed, cancelled, done) from the list; cancelling or removing keeps the selection where it was; ↓ on the last row goes back to the first, and ↑ on the first to the last.
- Shift with ↑ or ↓ moves five rows at a time on every page with a list or text.
- PR watch no longer says "all checks passed" on a new commit while MendCode's own review of it has not reported yet; it waits for that review (up to 20 minutes).
- `mendcode daemon run --listen HOST:PORT` starts a daemon other machines can connect to; before, only a source checkout could. `--connect` to an address with no daemon prints a short error.
- An agent that sends a message to another session and waits is told at once when that session needs your approval, instead of waiting ten minutes without saying so.
- An agent asked to change MendCode's own source code no longer refuses it as if it were a settings file.
- GPT-6.1 Terra carries long tasks through in one turn instead of stopping at a plan or a first step.
- Claude Code sessions compact while idle, just before Claude Code's one-hour prompt cache expires, as the native engine does (full tier, `idle_compact`).

## v0.0.8 - 2026-11-07

Workflow scripts say why they stopped and cheap models follow their steps more reliably, and test tokens are no longer
hidden from the model as secrets.

### Upgrade notes

- Same code as v0.0.8-beta.1.

## v0.0.8-beta.1 - 2026-11-07

Workflow scripts say why they stopped and cheap models follow their steps more reliably, and test tokens are no longer
hidden from the model as secrets.

### Fixed

- Workflow agents asked for JSON get the schema as the shape of their answer, and an answer that repeated the schema first is still read.
- A workflow agent is told that finishing its own task is `done`, so a step no longer reports blocked because later steps are still to do.
- Test values such as `test-…`, `mock-…` or `fixture-…` tokens are no longer hidden from the model as secrets, so it can edit the tests that use them.
- `mendcode workflow show` prints a script's last log lines and what it returned, so a script that stopped early says why.

## v0.0.7 - 2026-11-07

`/today` gathers what needs you in one page, memory works by itself in balanced and in every engine, Claude Code
sessions load less of your own setup and keep their background agents on a model change, held-space dictation no
longer stops after a minute, the token count moves while a model thinks, and the PR reviewer spends less.

### Upgrade notes

- Same code as v0.0.7-beta.1.

## v0.0.7-beta.1 - 2026-11-07

`/today` gathers what needs you in one page, memory works by itself in balanced and in every engine, Claude Code
sessions load less of your own setup and keep their background agents on a model change, held-space dictation no
longer stops after a minute, the token count moves while a model thinks, and the PR reviewer spends less.

### New

- Claude Code sessions load less of your own Claude Code setup by default: `/settings` → `claude context` picks lean (no own MCP servers or auto memory), full or isolated (none of your setup); permissions never change.
- `/today` lists what needs you, the sessions to pick up and Dream's memory proposals in one read-only page.
- On `/today`, each tab says what it holds (Attention: blocked until you answer; Pick up: left half-done) and each row says what Enter does.
- `/today` `m` pins rows into a Today group at the top until midnight.
- `/today` `t` asks a cheap model once to group the rows and propose one action per group; nothing happens until you accept a group, and approvals and memory decisions stay yours.
- In /memory Pending, `A` and `X` approve or reject every proposal the list shows, after one confirmation.
- Pending proposals nobody decides are archived after a while (`memoryPendingDays`; 0 keeps them).
- Claude Code and Codex sessions receive the same memory block as native ones.
- Memories record the session and engine they came from.
- Balanced now remembers by itself: saved facts reach prompts and new ones are proposed to Pending; minimalist stays off until you turn it on.
- Memory is reviewed once per session at checkpoints (after several turns, when a session goes idle, before compaction) instead of after every turn, with a daily call limit; temporary folders, worktrees and child sessions are skipped.
- pi and ACP agent sessions receive the same memory block as native, Claude Code and Codex ones.
- Unused code graph caches, and those of folders that no longer exist, are cleaned up automatically.

### Changed

- The PR reviewer spends less of your model quota: a push with nothing new to review (an empty or reworded commit, only ignored files) calls no model, and a diff just over one review call is no longer split into a second call.
- A retried PR review verification no longer asks the readers again, and a measured cost rise is settled by the next measurement instead of a model.
- When GitHub cannot be reached, the PR review watch now says it is waiting and has not stopped; it keeps retrying and resumes by itself.
- `/today` shows each pull request once, from its newest head, and leaves out merged or closed ones and reviews with no blocking finding left; reviews nobody touched for a week fold under one line.
- `/today` can dismiss a row with `x`, or every old review with `X` after one confirmation; `d` lists what you dismissed and brings it back.
- The PR reviewer blocks a MendCode pull request for cost only when a total rises (memory, CPU or disk per session); a rise inside alone is a note.
- The start screen's infinity mark has the website logo's wide shape, with MendCode in big letters under it when the terminal has room.

### Fixed

- Choosing a panel preset in a session no longer hides your own version of it: `/panel galaxy` shows your custom galaxy, `/panel galaxy default` the built-in one, and the `/panel` menu says which is which. Sessions that already showed the built-in copy get yours back.
- A PR review verifier answer with text after its JSON, or the JSON written twice, is no longer refused and retried.
- The activity line shows the tokens received while a long model call or a long think is still running, marked `~` until the exact figure arrives.
- A light theme in a dark terminal (or a dark one in a light terminal) paints its own background, so its text stays readable; the terminal's colours come back on exit.
- Dictating with a held space no longer stops and starts again after a minute: it listens until you let go.
- A file pasted in the middle of a sentence no longer splits it: the model gets the whole sentence, then the file, and the transcript shows the file folded to its name.
- The built-in pets drop the old green: MendGirl and her robot are in Ink's black and white, and MendAscii takes every theme's own primary color (the Mend theme keeps the mint robot).
- Changing a Claude Code session's model no longer ends its background agents: the model switches live, and a new effort waits until they finish.
- Page tabs draw their shortcut number dim and apart, so it no longer reads as the tab's count; `/today` shows each count once.
- The PR reviewer measures MendCode's own pull requests again from a checkout without installed dependencies, and a failed measurement names its error instead of bun's version.
- On a small diff the reviewer says the review pass reads the code itself, instead of calling the readers' share spent.
- A workflow started from a plan or smart session keeps that mode instead of falling back to ask.
- Dream by itself only runs inside full git checkouts: never the home folder, hidden folders such as `~/.ssh`, `~/Library`, secrets folders or tool clone folders (`*-wt`, `worktrees`); a tick lists what it left out and why.
- Dream's run report names the model that answered and the cached prompt tokens.
- The memory tools refuse a category they do not know and name the valid ones; a near miss is stored as the category it means.
- Memory review keeps its progress across daemon restarts: unreviewed turns are still reviewed and reviewed ones are not sent again.
- Titles, summaries and Dream with no model of their own or `small` run on the main model's cheaper peer (Luna for Sol), also for Claude Code, Codex and pi sessions.
- First-run setup no longer opens on the Model row while it is still checking; the Model row appears only once something can run.
- Dream no longer runs on temporary folders, missing folders or worktrees, and skips projects with nothing new.
- Dream recovers every interrupted project, not only the most recent runs.
- A memory you rejected or archived is not proposed again, and repeats are matched ignoring case and punctuation.
- Memory extraction skips greetings and no longer counts failed calls in usage.

## v0.0.6 - 2026-11-06

Workflows run with the permission you choose and no longer stall on their own package files, approving from the
terminal never hangs, `/workflows` navigation is fixed, and release reviews stop re-reading reviewed code.

### Upgrade notes

- Same code as v0.0.6-beta.1.

## v0.0.6-beta.1 - 2026-11-06

Workflows run with the permission you choose and no longer stall on their own package files, approving from the
terminal never hangs, `/workflows` navigation is fixed, and release reviews stop re-reading reviewed code.

### Fixed

- Returning from a workflow task with ↑ goes back to the workflows list.
- Package workflow agents can read their own package files without an external-directory prompt.
- Workflow previews and runs honor the user's chosen permission instead of silently lowering it to the script default.
- Headless runs explain when a session is waiting for an earlier approval instead of hanging.
- The workflows page shows runs from other projects without requiring a scope switch.
- Release reviews reuse completed stacked and incremental reviews without skipping unreviewed changes.

## v0.0.5 - 2026-11-06

A setup that finds your tools and sign-ins, a redone Marketplace and `/sessions` with search, replies that stay in your
language, restarts that never interrupt or leave sessions held, prompt history that comes back, and an Apache 2.0 license.

### Upgrade notes

- Same code as v0.0.5-beta.1.

## v0.0.5-beta.1 - 2026-11-06

A setup that finds your tools and sign-ins, a redone Marketplace and `/sessions` with search, replies that stay in your
language, restarts that never interrupt or leave sessions held, prompt history that comes back, and an Apache 2.0 license.

### New

- MendGirl, with neko ears and her little robot, ships as a built-in pet beside MendAscii: choose her in `/pet` or as the start screen's mascot with `/mascot mendgirl`.
- Workflow scripts can pass text to a check's standard input with `check(command, { stdin })`.
- With session recall on, an agent can find the session where something was done: `session_search` with `scope: "project"` looks through the titles and messages of this project's other sessions, newest first, and `session_read` can then open the ones it found.
- Ask the agent to take you to a session it found and your terminal switches to it when its reply ends, as if you had chosen it in `/sessions`; elsewhere it gives you the `mendcode attach` command with the session's full id.
- Replies stay in your language: each message you send restates it to the model, so a long stretch of tool output in another language no longer switches the answers. By default it follows the language of your latest message; `/language Español` (or the Reply language row of `/customize`, Chat) holds one language. Works with the native engine, Claude Code, Codex and pi.

### Changed

- The PR reviewer has cheap readers read all the changed code first and sends your main model their summaries and the risky hunks instead of the whole diff, so reviews use far fewer main-model tokens; `readers: { code: overflow }` in `.mendcode/review.yaml` brings back the old behaviour, and `/reviews` shows what the readers used.
- MendCode's license is now Apache 2.0: still open source, and copies and forks must keep the notice that credits MendCode and its author. Earlier versions keep their MIT license. The MendCode name and logo are not licensed to forks.
- MendAscii takes the theme's colors: under the default Ink theme it is a black and white robot with pink cheeks; the Mend theme and the others keep the mint and teal one.
- Every notice is now one short row in words with the same look and place: a severity mark, the message and what to do next, with `F4 details` for the full text (`/tier` says the tier, its prompt and how many features are on, instead of a list of flag ids); errors stay until your next prompt or command.
- `/profiles` → `o` groups what a profile overrides with plain names and before → after values, shows the selected one in a detail and tags the ones you kept `yours`; `k` there keeps your value, and the list's header shows a few keys with `?` for the rest.
- `/sessions` has a search row on top ("Search sessions, folders or ids"): typing still searches at once and now also finds sessions by folder path and by id (full or short), including older sessions past the ones the page loads. Tab picks a folder to show only its sessions, the scope shows as a small this folder / all projects toggle, the header keeps a few keys with `?` for the rest, PgUp/PgDn and Home/End move through long lists, and Esc clears the search before it goes back.
- `/marketplace` is redone: a search row on top, kind filters on Tab, one row per profile with its kind, author or source, a short description and an on, off or update badge, and a detail that shows what installing it takes over (before → after, read from the profile before anything installs) and where it comes from. Enter previews, then installs, updates or installs again after you confirm; `d` removes; each ends with one short notice. Empty, offline and failed catalogs say so in words. `/profiles` and `/marketplace` share three tabs, What it takes over | Installed | Marketplace, on `1` `2` `3`.
- `/reviews` has a quieter header: a few keys with `?` for the rest, and only what needs attention (running, queued, waiting, failed) next to the tabs; the 24-hour totals stay in the Watches tab.
- `@mendcode review` on a head that was already reviewed now replies with that review's result (its findings, the earlier ones now fixed and those still open) and suggests `@mendcode review full`, instead of a bare "skipped" with a terminal command.

### Fixed

- Forced service restarts validate the service before draining and no longer stall on a disconnected daemon; explicitly paused queues and disabled restart resumption stay held.
- `/rename` targets the current session across projects, and message search refreshes when the session scope changes.
- Compaction preserves percentage thresholds, validates model overrides, and reports reserve-derived thresholds correctly.
- Marketplace removal cancels on Enter, filtered previews stay accurate, and the selected source remains visible.
- Standalone Codex sessions follow the reply-language setting.
- Workflow checks mark discarded output as truncated even when the captured output ends in whitespace.
- ↑ in the prompt and `/prompt-history` show what you typed before again in projects with a long history (long pasted messages left the list empty); ↑ pressed while the daemon restarts no longer leaves it empty either.
- A workflow script's `check()` that passes now gets the command's output in `detail`, as a failing one already did, instead of just "pass". It gets the whole output, so a script can read a JSON file or a long report through a check; very large output is cut and marked `truncated` instead of being shortened silently.
- The first-run setup shows each tool and login it found (Codex, Claude Code, ChatGPT, API keys, pi) as a row you can act on: use Codex as its own harness, sign MendCode in with your ChatGPT account and come back with your choices kept, use Claude Code, or add a key. Using Codex this way works in every tier and leaves your tier as it is (`/tier codex_engine on|off`). With nothing that can answer yet, it no longer offers to start chatting with a model that does not exist; it offers to skip for now instead.
- A compaction threshold written as a fraction (such as 0.8 for 80%) now compacts at that share of the context window instead of right away on an almost empty session; the threshold is a percent of the window, and a new value above 100 or not above 0 is refused with a message saying so.
- The agent gives a session's full id (`ses_…`), which `mendcode attach` takes, instead of a short code, and `/sessions` finds a session by its full id or the short end of it.
- In `/sessions`, typing `/` no longer adds a slash to the search (which made "/glass" find nothing), and the selection no longer jumps to another session while other sessions are working, so scrolling down a long list stays where you are.
- `mendcode daemon restart --force` no longer kills a command, background task, monitor or agent a session is running: it waits a bounded time for that work (`--grace`) and says which sessions it waits on, then the daemon really restarts; anything it still has to stop is listed by command line to that session when the daemon starts again. A restart command that goes away during the wait leaves the sessions unpaused and interrupts nothing.
- A forced restart no longer waits on a session that only waits for your approval or answer: it lists it as waiting for you, and its turn resumes after the restart. After the restart, messages queued during the wait are sent in order instead of staying held until you resumed each session; a session you paused yourself stays held.
- Started in your home folder, `/sessions`, the home's Agent View and its Completed list no longer show every project under it: like any folder, they show the sessions started there. `/sessions` now opens on this folder's sessions with each child session nested under its parent; Ctrl+L still shows all projects.

## v0.0.4-beta.5 - 2026-11-06

Ink, black and white like the website, is the new default theme; the sessions sidebar fits one session per line with a
state symbol; `/usage` counts every harness and call once with cache; `/reviews` shows each pull request's state.

### New

- PR reviews set a `MendCode review` commit status on the head, so a branch can require that its latest commit was reviewed and has nothing blocking.

### Changed

- Ink, the website's black and white, is the new default theme: if you never picked a theme you get Ink, and `/theme mend` brings the old look back.
- The sessions sidebar shows one row per session with a state symbol (waiting for you, running, failed, unread reply, queued, idle), the age, child sessions and PR on the right, groups for pinned, today and earlier, and settled sessions folded into one row; only running and approval rows move.
- Diagrams and charts no longer show art/copy labels; tables and code blocks keep copy.
- `/reviews` follows the running or newest review until you pick one, and running reviews show a live spinner with their phase, step and time.
- `/reviews` shows each pull request's GitHub state (merged, closed, draft, ready, failing checks or conflicts), and `f` can filter to ready, needs work or closed.
- `/usage` totals count every call once (every harness, ACP agents, sub-agents, calls outside your turns, imported usage) with cache read and write, reasoning no longer counted twice (also in the sidebar, the footer and each turn's output figure), and show today, 7 and 30 days, a by-harness table and cache columns with hit rate per model; an unpriced cost says unknown.

### Fixed

- `mendcode profile check` fails a workflow script too large to run, instead of letting it install and fail later.
- Selecting text in a message drawn with its own background colour shows the highlight on that text again.

## v0.0.4-beta.4 - 2026-11-06

Large pull requests get reviewed through cheap readers instead of failing, merged pull requests count as reviewed only after
a full review, and a child session's approvals no longer fill your queue.

### Changed

- Large code pull requests keep reviewing with cheap readers fetching overflow files in pieces, with unread files clearly listed.

### Fixed

- PR reviews retain deferred files' changed lines, withhold full coverage for unread files, and keep small diffs batched.
- Release reviews reuse only proven full reviews, work with GitHub Actions tokens, and read commit trees together instead of separately.
- A session whose child waits for approval gets one notice that disappears once answered and stays out of your queue, and answering a card that just changed no longer shows "request is not pending".

## v0.0.4 - 2026-11-05

Profiles and areas, threads and side chats, turns that resume after a restart, a PR reviewer that describes, scores and
shows its progress, and a terminal that starts lighter by loading what a session does not use only when it is needed.

### Upgrade notes

- Same code as v0.0.4-beta.3.

## v0.0.4-beta.3 - 2026-11-05

Send now keeps going with your message, a running PR review takes one line, and release PRs review only what merged pull
requests did not.

### New

- PR reviews reuse changes already reviewed in merged pull requests, reviewing only the remainder of release PRs and calling no model when nothing else changed.

### Changed

- A running PR review shows one live line above the prompt with its phase, current step and time, instead of a row per step.

### Fixed

- Send now continues with the promoted message exactly once after interrupting a running tool.
- After a daemon restart with watched pull requests, resumed turns no longer fail because they started before the reviewer was ready.
- Live answers of `mendcode docs` wait for a busy daemon as long as `mendcode usage --quota` does.

## v0.0.4-beta.2 - 2026-11-05

The terminal starts lighter: the parts a session does not use load only when they are needed, so the idle prompt uses less
memory. `--no-context-files` also leaves out prompt files, and a busy daemon is no longer reported as stopped.

### Changed

- The terminal loads the web server, GitHub and PR review, engines and providers you do not use, MCP, LSP, loops, Dream and the code graph only when needed, so the idle prompt uses less memory.

- An idle terminal keeps fewer prepared database statements in memory, creating them only when needed.
- The terminal leaves command-only pages and help text unloaded until needed, keeping the idle prompt lighter without changing the start screen.
- The terminal loads computer and browser controls and other optional daemon helpers only when needed, keeping the idle prompt lighter.
- The "What fits you" prompt on a release page sits right under Install, and it updates an older MendCode first with that channel's command.

### Fixed

- Quota and live documentation no longer report an unresponsive daemon as stopped.
- `session send` without `--approve` leaves pending tool approvals for the terminal owner instead of silently denying them, including in child sessions.
- `mendcode --help` says `--no-context-files` leaves instruction files out while skills stay; `--exclude-tools skill` hides them.
- `--no-context-files` also leaves out `SYSTEM.md` and `APPEND_SYSTEM.md`, including the ones an installed package brings.

## v0.0.4-beta.1 - 2026-11-05

Packages become profiles and areas, sessions gain threads, side chats and resumable turns after a restart, the PR reviewer
describes, scores and shows its progress live, smart permissions cover more cases with every engine, `/whatsnew` shows what fits
how you work, and the daemon holds less memory while it runs commands.

### New

- The PR reviewer's `@mendcode describe` (and `/pr describe`) writes a summary into the pull request's description from its review, in a marked section that never touches what a person wrote; the title changes only with `commands.describe_title`, and a label is added only if the repository has one. `@mendcode resolve` closes the threads of findings the last review marked fixed, and `@mendcode approve` (off unless `commands.approve` is on) approves a head whose last review confirmed nothing. See [PR review](docs/pr-review.md#commands-in-a-pull-request).
- PR reviewer: the verify pass scores each finding from 0 to 10, shown small on the comment; `min_score` in `.mendcode/review.yaml` hides the lower ones and the higher scores come first before `cap` cuts. See [PR reviewer](docs/pr-review.md).
- PR reviewer: `fallback_models` names models a review moves to when its own model fails or is not available (never for a quota); the review says which model reviewed.
- PR reviewer: hunks that only delete lines are sent as one line, and a diff too large for one call keeps the repository's main language longest, so reviews read fewer tokens.
- A PR review at work shows in the session that watches the repository: its steps as tool rows and the activity status with the PR, its phase and its time, gone with the final note. Other sessions name it in the footer (`reviewing shop-api#25`). See [PR reviewer](docs/pr-review.md#seeing-a-review-run).
- `/reviews` lists one row per pull request with its earlier runs in the detail, so Failed holds only PRs whose last run failed; running rows show their live phase and time, done ones what they found, and this daemon's own jobs say `this device`.

- With an Anthropic API key, the native engine keeps each conversation in a Claude message thread (beta) and sends only the new messages on each call: the same price, a shorter wait for the first token in long conversations. Turn it off with `/tier message_threads off`; set `zeroDataRetention: true` if your organization requires zero data retention. See [message threads](docs/message-threads.md).
- The card that approves a child above its launcher's mode also offers Approve in full access: the child asks nothing. Only you pick it on the card; a session still cannot ask for full. See [permissions](docs/permissions.md#what-a-session-cannot-do-from-its-own-shell).
- In smart mode, reading the skills and instruction files MendCode loaded for the session no longer asks for external directory access, also through symlinks. Edits there and secrets files still ask. See [permissions](docs/permissions.md#skills-and-instructions).

- `mendcode worktrees list|size|gc`: every worktree with its size, state and why it is kept, including worktrees git lists that MendCode did not make. `gc` previews and `--yes` removes; `gc --artifacts` clears `dist`, `target`, `.next` and `bun build` leftovers of idle worktrees without removing them. See [storage](docs/storage.md#what-changed).
- `/whatsnew` shows what changed since your last look and which changes fit what you usually do, each with an action you confirm before it applies; `/whatsnew all` lists every change with no model call. `/changelog` reads the changelog packed into the build, and every release page ends with a prompt to paste into any session. See [what's new](docs/whats-new.md).
- `worktreeCapGb` warns on `/storage` when MendCode's worktrees pass a size you choose and frees only safe ones to get under it.
- A daemon restart no longer leaves your turns interrupted for good: sessions it stopped, including `run --bg` children, continue when it starts again, and a `run --bg` child keeps its launching session across the restart. A session that cannot continue tells its launcher. `daemon restart` says which turns are running when it refuses, and what `--force` interrupted. Turn it off with `resumeAfterRestart: false`. See [automation](docs/automation.md#background-sessions-b17).
- Sessions started with `run --bg` that wait for approval are announced: the launching session is told once (it cannot approve), and your terminal gets one card, drawn like any approval, with Allow all, Reject all or One by one. Your other terminals say who waits (`/approvals` goes to the card). `session status` and `logs` name what a session waits on.
- `mendcode dev start|restart|stop|status|tui|run`: a second daemon on its own data directory that runs the current checkout, marked DEV and restarted without touching the daemon your sessions use, so MendCode can be programmed from MendCode. See [dev mode](docs/dev-mode.md).
- `mendcode usage --quota [--json]` prints the quota windows the footer shows, read from the running daemon; nothing is sent to a provider. See [usage](docs/usage.md#quota-from-the-command-line).
- A session that runs `mendcode run --permission smart` above its own mode now asks you on one card (model, folder, mode, title, prompt) when your terminal has it open; approving starts that child with that prompt only. Without you there it is still refused, and the error gives the command to run yourself. See [permissions](docs/permissions.md#what-a-session-cannot-do-from-its-own-shell).
- `/customize` is regrouped: the common sections first (Look, Home, Prompt & footer, Chat, Activity), Extensions, Views, the slash menu and terminal internals under Advanced. A row that depends on one switched off is hidden with it. See [customize](docs/customize.md).
- `/` in `/customize` and `/settings` filters the rows by name, section or what they change.
- Reviews, memory, history, marketplace and connect search with the same `/` box as `/customize` and `/settings`: same keys, same match count, same hint row; `esc` clears the box before it leaves the page. The wheel now also scrolls history, keymap, prompt mode and compaction. See [pages](docs/layout.md#pages-one-set-of-keys).
- Home > Input position puts the chat input at the bottom, centered under the logo or at the top of the start screen.
- Logo fonts rounded, double, shade and braille.
- Footer packs: the footer's whole look in one data file, chosen with `/footer pack NAME` or Footer pack in `/customize`. Built in: `clean` (the new default: folder and branch, then model, effort and context), `powerline`, `minimal`, `badges`, `bars` and `plain`, each with a words-only form. Parts like changes, running shells, cost or a low quota show only when they matter, and the context changes colour at 70% and 90%. A footer you made yourself is never covered; `footerPack: off` brings back the previous footer. Profiles can ship packs. See [customize](docs/customize.md#footer-packs).
- With the status line in the prompt's border, the activity takes the place of `READY` there instead of a row of its own, and the footer no longer repeats the model, effort, context or branch.
- With `MENDCODE_BROWSER_EXTENSION=1` the model can work in your own Chrome, Arc, Brave or Edge, in a "MendCode" tab group and background tabs, on sites you allow. It asks before installing the extension. See [browser](docs/browser.md#your-own-browser-extension).
- The PR reviewer measures MendCode's own pull requests (start-up, memory, size) and puts the table in the review; a rise above the noise is a critical finding. `prReview.perfAttrib: false` turns it off. See [PR review](docs/pr-review.md#performance-of-mendcodes-own-pull-requests).
- `/reviews open <job id>` opens a PR review's reviewer session, and a running review shows its phase in `/reviews`. See [PR review](docs/pr-review.md).
- `@mendcode review full` reviews the whole PR; plain `@mendcode review` reviews only what is new since the last full review. See [PR review](docs/pr-review.md).
- The PR reviewer sends data, results and generated files to readers on a cheap model (or a local summary) instead of reading them whole; `readers` in `.mendcode/review.yaml` sets how many read at once. See [PR review](docs/pr-review.md#data-files-and-readers).
- The PR reviewer's own tokens show in `/usage` as the `prReview` role. See [usage](docs/usage.md#auxiliary-calls).
- `budget.tokens_per_diff_token` scales a review's token cap with its diff. See [PR review](docs/pr-review.md).
- `threads` and `sessions` ask for up to 100 sessions (10 by default) and take `query`, `state` and `project` filters. See [peers](docs/peers.md#sessions).
- `/loop` understands phrases in Spanish and English (`/loop cada 5 minutos ve diciéndome`, `/loop daily at 9am check the issues`) and asks for one line of confirmation before it starts; with no interval it paces itself (`adaptive`), and a schedule it cannot read is converted by the small model. The strict form (`/loop every 30m …`) is unchanged. See [loops](docs/loops.md#natural-language).
- A loop starts with the permission mode of the session that created it (never more): from full access it asks nothing, and a report-only loop reads any path like its creator. From a session that asks, it reads what that session could read and asks about the rest; the footer shows `needs input` and `/loops` shows the request and answers it with `a`, `o` or `x`. A run nobody answers ends with a clear message. See [loops](docs/loops.md#permissions-and-approvals).
- Every loop run leaves a short notice in the session that created the loop, with a link to the loop's session; it starts no model turn and the model reads it with your next message (`/loop open <id>`); `notify: none` turns it off. See [loops](docs/loops.md#notices-in-the-creator-session).
- Accepted and applied plans are saved as Markdown files per project (outside your repository unless `plan_files_location` is `repo`). After a compaction the agent is told where its plan is, other sessions list and read plans with `sessions plans=true`, and the `todo` list keeps the plan's steps up to date. Balanced and full; Claude Code's own plan file is used as is.
- Sessions can list, message and open sessions in other projects, like Claude Code's ListAgents and SendMessage: `sessions scope=all`, `tell` and `threads message` to any session, and `threads start` for a new session in another folder with a first message. Each of those asks you every time, the receiver gets the message marked as an agent's from another project, and nothing is ever above the sender's permission. See [peers](docs/peers.md#other-projects).
- Approving a plan (Enter, or comment then apply) now runs it with full access, as Claude Code does when it leaves plan mode; `m` on the plan page picks auto edits or ask before edits instead, and the page and the "Plan mode off" notice name the access. See [plan review](docs/plan-review.md).
- The assistant is told what the terminal draws according to the tier: full gets the Markdown, Mermaid and callout syntax and when to use each, balanced one short line, minimalist nothing.
- `/btw history` lists the side chats you cleared and opens one to read. The row under the side chat's name says how much of the session it sees and how much of its prompt came from the cache. See [/btw](docs/btw.md).
- Full tier: memory works by itself. Saved facts reach prompts, decisions and the state of the work are proposed after turns, and the nightly Dream saves what passes its checks. See [memory by tier](docs/memory.md#memory-by-tier).
- Full tier: a new chat opens with a short note of what your latest sessions, in this project and others, were doing.
- Dream picks up where it stopped when the daemon was stopped mid-run.
- `/cd`, `/add-dir` and `/attach` complete paths as you type: Tab walks into the highlighted directory.
- The assistant replies in the language of your latest message (English when unclear) and no longer switches language on its own.
- `mendcode usage recover` adds the token usage of a Claude Code, Codex or Pi session log to Usage, with a preview first and
  an undo. See [usage recovery](docs/usage-recovery.md).
- The advisor sees the images attached to your request and can answer with a short code snippet or ASCII sketch. See
  [advisor](docs/advisor.md#what-the-advisor-sees).
- `/pr setup` checks prerequisites and configures repository reviews and publishing with one confirmation; a headless setup command is also available.
- `/voice setup` guides dictation readiness and explicitly confirms audio uploads before enabling an API provider.
- `/graph setup` enables and builds the project's code graph with one confirmation, without changing global defaults.
- Tool design (`toolDesign` in `/customize`): one choice that changes the whole look of the tool cards. Besides the default, `branch` (a bullet per call and a branch under it) and `terse` (no rule, plain diff signs); a profile can bring its own as `tool-designs/<name>.json`. See [customize](docs/customize.md#scrolling).
- Each turn ends with a dim line under the answer: how long it took, when it ended and which shells or sub-agents still run. `timestamps` is now `bottom` (that line), `top` (the time over each message) or `off`. See [customize](docs/customize.md).
- Three or more shell commands in a row fold into one `Ran 6 shell commands` row that opens on click, like reading calls.
- The `defaultContextWindow` setting gives one context window to every model that has none of its own; a model's `modelContext` window and `/context-window` still win. The assistant now finds how to change a context window, a model, a theme or a title from `mendcode docs change` without reading MendCode's files.

### Changed

- GitHub releases read short: a line of summary, "What's new" (up to eight highlights, so put the main items first in each section), short Fixes and Changes, and the rest folded. Titles are `MendCode v0.0.4`, `MendCode v0.0.4 Beta 1` and `MendCode Nightly`. See [releases](docs/release.md#release-titles-and-notes).
- Nightlies are one release, "MendCode Nightly", that each build replaces, instead of a release per build; `mendcode upgrade --channel nightly` and the installers work as before, but only the latest nightly can be installed by its exact tag. See [releases](docs/release.md#channels).
- Unused worktrees are cleaned by default: clean, merged ones idle for 14 days go in the daily pass (`worktreeGcDays: 0` turns it off). Worktrees of workflows, merges, compound runs and loops are included, and a compound run that changed nothing removes its worktree when it ends.
- `mendcode worktrees list` answers at once and `size` shows its progress, however many large worktrees there are; sizes are measured with `du`, scans stop when the client leaves, and identical scans are shared.
- The blobs scan skips loose files such as `.DS_Store` instead of failing to prune snapshots.
- `bun run build` deletes the leftover `.bun-build` temp files from its output folder.
- Image generation uses GPT Image 2.6 (2.5 if your account lacks it), and `image_gen` can make transparent PNGs. See [tools](docs/tools-web.md).
- Inside a sub-agent the chat says so everywhere: one line under the top edge with its name, state, parent session and the keys back (also with the top bar off, and alone in the `minimal` tier), its row in the Agents strip filled, and the prompt in its colour with a hint of whom a message goes to.
- The compaction card keeps its frame and shows no spinner of its own while the activity line shows one, so only one loader runs.
- A PR review that reaches its token cap now posts a partial review of what it verified and lists what it did not review, and the next `/pr review` continues with the rest. See [PR review](docs/pr-review.md#a-review-that-reaches-the-cap).
- `/pr review` (and `@mendcode review`) of a head already reviewed with the same config answers at once and runs nothing; `/pr review <n> full` reviews it again. See [PR review](docs/pr-review.md).
- The `/customize` preview draws what the picked row changes: the home with the pet, a sample chat with the top bar, the prompt with its status line and your real footer, the activity, the diff.
- Numbers in `/customize` edit with Enter and step with the arrows.
- With your own footer rows `/customize` says so and hides the one-row footer parts, and the model edits your rows instead of replacing them.
- Folder profiles are now called areas: `mendcode area add|list|remove` and the `areas` setting (the old `profiles` setting is still read), and `mendcode profile restore` is `mendcode customize restore`. See [areas](docs/areas.md).
- Packages are now called profiles: `mendcode profile ...`, `/profiles`, the `profiles` tool and `mendcode-profile.json`. The old names (`mendcode package`, `/packages`, `/pkg`, `mendcode-package.json`, `disabledPackages`) still work. See [profiles](docs/profiles.md).
- The notice for an installed update now reads `New build installed · /restart to switch`, and the message that resumes work after a usage limit lifts is worded in MendCode's own voice.
- `/context`, the footer and the sidebar show the same used / compaction point for a session, before and after the first message; `/context` uses the provider's count of the last call (images are estimated at 1,500 tokens each) and says whether the figure is measured or estimated. With Claude Code the point is the one its process was given, the model window is listed apart, and a changed `claude_compact` point restarts the process at the next turn. See [Claude Code](docs/claude-code.md).
- The session lists of `threads` and `sessions` (and the plan list, and other programs' chats) are shorter: one header, rows grouped by project, short ids that every tool accepts, ages like `3m`, and the state only when a session is busy.
- A wide flowchart is drawn in the chat instead of shown as source: long labels wrap (`<br/>` still breaks a line), spacing tightens, and a left-to-right flow turns top-down when it still does not fit. The note says what was tried when nothing fits.
- Full tier: the Git page's push, publish and pull request are on by default (`/experimental git_actions off` turns them off); each one still shows its command on a card and waits for Enter. Balanced keeps them behind the switch. See [git](docs/git.md#the-switch).
- A session with a `/goal` now has the goal tools in its request in every tier, so the agent can mark the goal complete or blocked without searching for the tool first; sessions without a goal are unchanged.
- The computer-use cursor is now the size of your own pointer, about half of what it was, and follows the Accessibility cursor size.
- The balanced tier's prompt is about 240 tokens lighter: its description of the terminal's drawing is one sentence instead of the full block.
- The tools a `/btw` answer runs look like the transcript's tool rows. The side chat is read-only in every permission mode: only read-only commands run, never `touch`, `mv` or a redirection into a file; set its model with `models.aside`.
- The activity line reads like Claude Code's: `⠋ Running command… (2m 53s · ↓ 88.6k tokens)`. `activityStyle` brings back the older look (`classic`) and `activityTokens` adds the sent and cached token figures. Token counts are the provider's exact usage, with no `~`.
- The full view's footer without a pack is one row (directory, model, effort, cache, quota, code graph) without repeating the context; `/footer preset rows` gives the five rows.
- Each running sub-agent task in the Agents strip says how full its context is (not Claude Code's own sub-agents). Opening a sub-agent draws a full border around its view and keeps the Agents strip, with the open one marked.
- Commands the assistant leaves running in the background or in a terminal no longer stop after a few hours or when left untouched; they run until they end, you stop them or the chat is deleted. The `processLimits` setting (`lifetimeMinutes`, `idleMinutes`) adds a cap if you want one.
- Compaction while idle follows the prompt-cache lifetime the provider's responses show, not a fixed five minutes, so ChatGPT and OpenAI sessions are compacted less often when their cache lasts longer. See [prompt cache](docs/prompt-cache.md#observed-lifetime).
- After a compaction the assistant still knows which commands are running and can read their output.
- Edit, write and patch cards no longer draw a vertical rule beside their body (`toolRail` brings it back for any tool), show three unchanged lines around each change (`diffContext`) and cap a very long line at a few rows (`diffLineRows`). A Write through Claude Code shows its code as added lines.
- A running shell call names its command in the activity row from the start.
- Images you pasted and never sent are deleted from disk after a week.
- With chat encryption on, MendCode starts faster, uses much less memory, and no longer rewrites the encrypted database when nothing changed.
- MendCode uses less memory right after it starts.
- Answering a message takes much less memory, most of all the first one of a session.
- A terminal that runs MendCode in one process holds less memory, and building a project's code graph is no slower for it.
- Short messages and short turns take less disk.
- Finished turns are stored compressed in the background, so sessions take much less disk, and search, stats and session
  recall run faster.
- MendCode keeps its data in `~/.mendcode`. The first start moves `~/.mendcode-v2` there and leaves a link with the old name,
  so sessions, settings and sign-ins carry over. `MENDCODE_DIR` names another folder; `MENDCODE_V2_DIR` still works.
- A terminal that hosts the daemon, and a separate daemon, hold less memory at the prompt.
- The current-task row above the prompt is gone; the dock's Jobs panel is opt-in and Todos wrap with more room.
- Long command replies open a readable page (F4 shows the full text of a cut notice), and `/pr repos` lists repository
  watches in a page where they can be stopped and restarted.
- Completed streaming output uses less session storage while preserving historical cuts and reconnect replay.
- Session history takes less disk: each event stores its session, number, time and type once, and existing history is
  converted in the background while the daemon is idle. Forked sessions also store less. Short sessions now take less disk
  than a Pi session file.
- A finished short session stores fewer rows: settled state snapshots, empty file snapshots and request profiles take less room.
- New session, turn and item ids are shorter, so every stored row takes less room; existing ids keep working.
- Opening a session and starting a turn read the transcript and model history faster.
- The terminal uses less CPU while a reply streams in.
- `--help` says which `--process` mode uses less memory.
- Compaction uses the session's own model by default, so it reuses the prompt cache; the built-in recipes no longer set a
  `compaction` role, and `/models` notes when a separate compaction model gives that up.
- The working row's token count shows new input and the context read from the provider's prompt cache separately.
- The code graph autopilot refreshes the graph when a lot of code has changed, not after a number of edited files. See
  [code graph](docs/code-graph.md#autopilot).
- The full view's footer is the `clean` pack by default; `footerPack: off` brings back the one-row `line` footer, and `/footer preset rows` the five-row layout. Balanced and minimalist are unchanged. See [layout](docs/layout.md#footer-by-tier).
- The advisor no longer signs off small turns, such as a config value or a one-line fix; the agent can still ask it. See
  [advisor](docs/advisor.md#when-it-is-consulted).

### Fixed

- Exporting a long session keeps how it ends: the oldest turns are left out (and the export says so) instead of the newest.
- Current Claude models on Amazon Bedrock work at every `/effort`: they get adaptive thinking instead of a token budget they reject. Older Claude models are unchanged.
- Shell commands the model runs no longer leave memory behind in the daemon.
- With the Claude Code engine, smart mode lets edits inside the project run without asking, as it does with the native engine.
- Claude Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable and the other current models work with an Anthropic API key at every `/effort`: they get adaptive thinking at that effort instead of a token budget they reject. Older Claude models are unchanged. See [providers](docs/providers.md).
- A turn a daemon restart interrupted resumes even when messages were waiting behind it; they follow the resumed turn instead of staying held.
- A held queue says why: your cancel, the restart or an interruption.
- `mendcode daemon restart` starts the next daemon itself: open terminals wait for it instead of starting one with their own environment. A daemon started from a Rex block no longer carries that block's `REX_SESSION` and `REX_BLOCK`.
- A pull request with a very large diff of data or generated files is reviewed instead of refused for its size: data files are set aside for readers before their content is read, and the size limit applies to the code that is left.
- A push reviews only what changed since the last review of this login on the pull request, also on a device that has no saved state; the summary names that head.
- A review that failed for good is not queued and announced again at every daemon start; `/reviews` still shows it and `r` retries it.
- `/reviews` opens even when a checkout is slow to answer: it shows the jobs and names the checkout it could not read.
- A PR review whose verifier gave an unusable answer is retried, verifying the findings it had without reviewing the diff again, and its error says what the verifier answered.
- A narrow footer row cuts its text segments (the tagline, the directory, the branch) with `…` instead of dropping the tagline whole.
- The jump-to-latest pill no longer covers the last line of text: when that line reaches it, the pill takes a row of its own.
- The summary printed on exit shows prompt tokens apart from cache reads and writes (`↑52K +488K cached ↓2,389`).
- A settings proposal (`mendcode_settings`) waiting on its card from Claude Code answers `Pending` instead of "The operation timed out", and a headless session's proposal is shown on the session that started it.
- Smart mode runs a project binary given by path (`../../node_modules/.bin/tsc`) like the command it names, and an `echo` of `$?` no longer counts as a shell expansion.
- `mendcode --restart-daemon` only stops a process that is a MendCode daemon for that data directory; a stale `mendd.lock` whose pid was reused is reported and left alone (a dead owner's lock is removed), and the command restarts the daemon and exits instead of opening the terminal (#2).
- A turn that shows nothing (an idle compaction with nothing to compact) no longer adds a second "ended" line under the answer.
- `mendcode run` and `session send` accept a long prompt or a long `--file` text (up to 200 KiB each): what does not fit a message goes as a text attachment and the model reads all of it. Over that, the error names the prompt or file, its size and the limit, and "daemon rejected" for a text that is too long now says the same. See [attachments](docs/attachments.md#long-text-from-run-and-session-send).
- A PR review that finishes before you answer `/pr publish` is kept, also across a daemon restart, and `/pr publish on` posts it as found; if the pull request moved on, it says so and posts nothing, and it says when no finished review was waiting.
- `/pr setup` and `mendcode pr setup` on a tier without the PR reviewer now apply once confirmed (they also allow the reviewer with `features.pr_review: true`; the tier is not changed); when something blocks it, the output ends with "Nothing changed". On a development daemon it says the watch is recorded and does not run.
- Smart mode resolves relative paths in a shell command against the directory it runs in (the call's `workdir`, then each `cd`), so `../../node_modules/.bin/tsc` from `packages/widgets` no longer asks as "outside the project". A path that really leaves the project still asks.
- PR review readers on Claude Code are no longer stopped at their token bound after they have already answered: the bound now covers the harness's own prompt and the model's thinking, so the data summaries come from the cheap model instead of a local scan.
- `glob` takes up to 32 patterns per call, and a longer list says so and how to split it.
- PR review readers never run on an ACP harness model (such as an OpenCode one listed under the ChatGPT login): they use the cheap model of the reviewer's own provider.
- A PR review whose data files were summarized by readers is no longer stopped as "could not review" because the model noted it saw summaries or could not run tests: with findings, or a walkthrough, it goes on to verify and publishes with the model's note. The review prompt now says the data arrives summarized and that there is no shell.
- In a Claude Code session, `mendcode run` from its shell is known as that session: `--file` attaches instead of being refused, and `--permission smart` above the session's mode asks you on the approval card.
- `mendcode run --file` from a session's own shell attaches the files instead of being refused.
- PR reviews and report-only loops are no longer told about plans when they try a change (MendCode's own engine and Claude Code), and Claude Code runs them outside its plan mode, so a reviewer never mistakes plan mode for a limit on its review.
- A PR review whose diff does not fit its token budget stops before it spends: it says so up front, or before the next part of a large diff, instead of after. See [PR review](docs/pr-review.md#budgets-quotas-and-accounting).
- The solid logo font draws square letters, and `/customize` rows no longer cut or run together.
- The green and red tint of changed lines in a tool card's diff starts right at the card's rule, with no gap of background before the line number.
- PR review notices link to the pull request (and the review they name) on GitHub, and show a job by a short id with the `/reviews open` hint, so narrow terminals keep the important words. See [PR review](docs/pr-review.md).
- Computer use on apps whose content is a webview (Tauri, WebKit, Electron): the page's content is exposed, a key reaches the app when no node can take focus, and a thin result tells the model to look again before giving up. See [computer use](docs/computer.md).
- The folders MendCode makes in the system temporary directory for Claude Code, Codex and ACP sessions are removed when the daemon stops, and a daemon that died leaves none behind: the next start clears them.
- `--safe-mode` against a daemon not started with it names `--safe-mode` in its refusal, not `--pure`.
- A repeated `/pr review` joins the review already running, and one comment gets one notice however many watches the repository has.
- A review that cannot read the change ends as incomplete without verifying, and no longer says "nothing was posted: no new findings".
- A thread reply such as `Fixed in <head>` no longer counts as a review of that head.
- A message with comments stays a card under your own `message.user` view unless the view declares `handles: ["comments"]`, and the pinned prompt row and the message list show it as `1 comment` instead of its tags.
- `mendcode package check` no longer reports network or file use for a value such as `claude-sonnet` or `magnet`: only imports and requires of those modules count.
- PR reviews, report-only loops, read-only workflow tasks and side chats on Codex, Pi, ACP and Claude Code are no longer told to present a plan.
- Esc Esc on a message nobody answered yet brings it back into the prompt at once with its images, even with a draft or a queued message behind it; when it cannot, the notice says the model already answered.
- A report-only loop run no longer waits on "Review plan": it is not offered the plan tools or the plan mode note, and writes its report as the answer.
- Applying a plan on Claude Code or an ACP agent lifts the plan agent's read-only limit at once, so the next write in the same turn is allowed, and the session moves to the plan's destination agent.
- Leaving plan mode with Shift+Tab or `/plan` returns to the mode the session had before it.
- A plan review that ends with no decision (the daemon restarted, the request was cancelled) tells the model it was interrupted, not that you rejected the plan.
- Plan mode on Claude Code, Codex, pi and ACP agents names the model that really plans (the session's), and those engines are reminded on every plan turn that the session is read-only and the plan is for your review.
- The Plan review page draws the plan like the chat does (diagrams, callouts, tables), scrolls with the wheel and trackpad, and holds its drawing while you scroll.
- Applying a plan against a daemon older than the access choice works: it is applied once without the choice and the page says to run `/daemon restart`.
- The activity line of a Claude Code or pi session shows the tokens received while the turn runs, not only when it ends.
- The footer says plan mode once instead of `Plan · plan mode`.
- A shell card shows a command's output as it printed it: indentation and blank lines stay.
- `/plan <text>` enters plan mode and sends the text as your message.
- Approving a patch shows the files it touches over the diff, without the raw patch JSON.
- Computer use works once Accessibility is on: the helper is now "MendCode Computer Use.app" with a fixed name and path, macOS lists it by itself and System Settings opens on the right pane when a tool needs it. No path to paste. Old "mendcode-computer" entries in Accessibility can be removed with `-`; see [computer](docs/computer.md#setup).
- Memories no longer pile up in Pending when Dream runs on schedule or from `/dream`: the full tier consolidates them, and a Dream run stopped by a restart no longer blocks its project.
- Dream uses your `small` model when no `dream` model is set, instead of the main one.
- A value pasted in `/env` is always masked: pasting on the list opens the add form, and the name field only takes name characters.
- With Caps Lock on, the letter shortcuts of settings and of the pages work as without it; capitals with a meaning of their own, like `G` or `J`, keep it.
- `mendcode session attach ID` opens the session like `mendcode attach ID`.
- `mendcode --help` is one grouped list of every command, and the help of every command fits 80 columns with one usage line.
- The code graph's "tokens saved" compares each lookup with what you would have used instead (a grep, a line range, reading the file) rather than with whole files. The project map shows none. See [code graph](docs/code-graph.md#how-the-saving-is-estimated).
- graft's own "tokens saved" line is no longer added to `/usage`, the footer or the map card.
- The "tokens saved" of command output filters no longer counts output beyond what the model would have been shown.
- A Claude Code turn after a cancelled one whose background command still ran no longer fails with "`claude` was not
  found"; a Claude Code that refuses to start shows its own reason.
- Claude Code's reports about background tasks of an earlier or ended process no longer arrive as messages for the model.
- Switching between two MendCode models after a failed or cancelled turn no longer says the conversation came from
  Claude Code, and no longer adds that turn to the history twice.
- Sub-agents on every engine no longer get the advisor, workflows or sub-agents of their own; `subagentDepth` above 1
  still lets them delegate.
- While the advisor runs, the working row says "Consulting advisor..." instead of "Patching..." or "Running command...".
- The advisor no longer takes an image read during the turn for your request, and sees the turn's edits and the checks it
  ran, so it stops asking for evidence the turn already has.
- Esc in a page opened from another (Settings, then Disk usage) goes back to that page instead of leaving to the chat.
- The mouse wheel and trackpad scroll every page with rows or text, including Usage.
- Enter or space turns the pet off from `/pet`, trusts a project in `/tools` and `/hooks`, and switches the IDE bridge on or off.
- Closing MendCode quickly, or with Ctrl+C or a termination signal, no longer leaves part of the screen painted.
- With Claude Code, a background sub-agent's commands stay in its own thread: they no longer show as a message of the main agent, change the working row or hold queued messages back.
- A queued message with comments comes back to edit as your text and its comment chips, and goes out again with them; the queue never shows their markup.
- A Claude Code sub-agent's thread has its own prompt and queue: the conversation's draft and queued messages wait untouched until you return.
- An automatic PR review checks that it may post, and that no other reviewer already has, before it spends any tokens.
- The advisor sees a short summary of the session (earlier edits apart from this turn's, this turn's checks) and the untracked files, and the executor can pass it files with a line range and images; the extra evidence is capped and says what was cut.
- `@MendCode review` gets no extra reply when this reviewer's own review of the head was posted after the comment.
- `@mendcode review` no longer counts the empty review GitHub records when someone replies in a review thread as a review of
  the head.
- Session titles name what you asked; a model no longer answers your message in the title (such as saying it cannot see an
  image).
- Asking to rename the title renames the session, not a part of the screen.
- Ask any model to change the default model, tier or permissions and it proposes the change for you to approve, instead of
  telling you to do it by hand.
- OpenCode Go answers again: every request carries the session it belongs to, as Go now requires. OpenCode Zen gets it too.
- Preserve terminal preferences and settings across versions, keep recovery history, and guard against accidental downgrades.
- Changes to a file saved twice in quick succession are no longer missed by model lists, config files, the file viewer or code graph
  excerpts.

### Upgrade notes

- `timestamps: true` in your profile reads as `bottom`: the time moves from over each message to the line that closes each turn. `/timestamps top` brings back the old look.
- A `~/.mendcode` left by MendCode v1 is renamed to `~/.mendcode-v1`, nothing deleted, and OpenCode's folders that pointed
  into it follow. A terminal of the earlier version still open keeps the move for the next start.
- Earlier versions cannot read session history written or converted by this one. Keep a copy of the data directory before
  upgrading if you may need to go back.

## v0.0.3 - 2026-11-02

`/memory` follows the same page standard as `/changes` with a graph drawn in braille links, `mendcode --version` names its channel,
and the code graph autopilot can be turned on in the full tier.

### Upgrade notes

- Same code as v0.0.3-beta.1. The code graph autopilot is off in beta and stable; `/tier graph_autopilot on` turns it on in the
  full tier.

## v0.0.3-beta.1 - 2026-11-02

`/memory` follows the same page standard as `/changes` with a graph drawn in braille links, `mendcode --version` names its channel,
and the full tier gains a code graph autopilot (on by default only in nightly builds).

### New

- **Code graph autopilot (nightly only by default).** In the full tier, MendCode builds and refreshes the code graph of a real
  project by itself, in the background, so the model finds code through the graph without having to remember to build it. It never
  builds in the home folder, system folders or very large projects, and `/graph on|off` still decides. The footer's graph segment
  shows the progress. It is on by default only in nightly, dev and local builds; in beta and stable turn it on with
  `/tier graph_autopilot on`. Minimalist and balanced are unchanged. See [code graph](docs/code-graph.md#autopilot).

### Changed

- `mendcode --version` says which channel the binary is from: stable, beta, nightly, or a local build.
- `/memory` follows the same page standard as `/changes`: every tab has the same header with the keys and counts, and the History,
  Loops and Memory sub-pages are titled like the other pages. The Graph tab shows a **Graph** box beside a **Memory** box for the
  selected memory, with links drawn between memories, colors by category and a legend.
- The README screenshots are full-screen renders of the real views.

## v0.0.2 - 2026-11-01

The second stable release: everything in the v0.0.2 betas, from MendCode's own ChatGPT login and an advisor model to a visible
plan, plan mode as in v1, voice dictation, credentials pasted into `/env` and fewer prompt-cache misses.

### Upgrade notes

- Stable installs move from v0.0.1 with `mendcode upgrade`; beta and nightly installs already have this code from
  v0.0.2-beta.4 and the nightly of the same day.

## v0.0.2-beta.4 - 2026-11-01

MendCode signs in to ChatGPT for itself with Sign in with ChatGPT and keeps its own list of the models your account can use, and
Claude models on a new install run in the Claude Code you already have signed in. A second model can advise the first (`/advisor`),
the agent's task list stays visible above the prompt, plan mode works as in v1, credentials can be pasted into `/env`, and fewer
requests miss the prompt cache.

### New

- Advisor: `/advisor <model>[#effort]` names a second model that the main model consults through an `advisor` tool and that is also
  consulted before a plan is shown, after the same call fails twice and before a turn that edited files closes. It is available in
  balanced and full and off until you pick a model; `/advisor off` turns it off and `/advisor` shows its status. A Claude Code model
  (`/advisor claude-opus`) can also advise a native session on your Claude subscription. `/model` has an advisor row and the AI
  config page shows the status ([advisor](docs/advisor.md)).
- A visible plan (balanced and full, `/tier visible_plan off` hides it): while the agent's task list has open items, one muted row
  above the prompt shows the item in progress and how far the list is (`▸ Fix the parser · 3/7`). Ctrl+t opens the whole plan. Claude
  Code, Codex and ACP agent plans show in the same row. Minimalist has no plan row.
- Plan mode works as it did in v1: Shift+Tab or `/plan` enters it read-only, the footer names the plan model, and the plan opens a
  review where Enter switches to the build agent and its model and continues. Claude Code's `ExitPlanMode` opens the same review.
- Paste credentials into `/env`: paste one `NAME=value` or a whole `.env` and MendCode lists the variables it found (names only,
  with their status); choose all or a subset with space, `a` and Enter, and they are saved encrypted for the project (Ctrl+S for
  session or global). The pasted text stays in memory until you save or press Esc.
- Sessions know what MendCode can do: the model is told which tools it can load (image generation, computer use, memory, web,
  workflows and others) and what this terminal can draw, so it uses them instead of saying it cannot. Codex, pi and ACP agents get
  the same information and the `mendcode docs` pointer.
- Codex sessions get MendCode's own tools (code graph, image generation, computer use, memory and the rest) through the same bridge
  as Claude Code, with one approval: MendCode's. Gated like Claude Code by `harness_tools` (balanced and full).
- Sign in with ChatGPT: `/connect chatgpt` (or `control-plane auth login --provider chatgpt --method browser --execute`) shows a
  link; you sign in in the browser, allow MendCode to use your ChatGPT plan, and MendCode keeps a login of its own, which you can
  limit or revoke in ChatGPT → Settings → Usage. The link stays open 15 minutes. Requests on that login go to `api.openai.com` and
  count against your plan.
- On new installs MendCode's engine signs in to ChatGPT only with `/connect chatgpt` and does not read the Codex CLI's login file
  (`ownLogins`). Installs set up before keep it as a fallback.
- PR review: `.mendcode/review.yaml` can start from a preset (`preset: balanced | quiet | strict | on-request | autofix`); the
  file's own keys go over it, and no preset turns posting on, adds checks, widens who may post or pushes.
- PR review: `budget.tokens_per_pr: null` means no internal cap, and `budget.context_tokens` bounds what one call carries,
  apart from the PR's total.
- PR review: `/reviews` (or `/pr dashboard`) opens a page of review jobs, reviewers and watches. From it you can pause, resume,
  cancel or retry a job, take a job over and release it, and show a job's config.
- PR review platform:
  - A review stopped by its token budget, a quota or a rate limit keeps what it found and resumes on retry, or after the quota
    reset with `on_quota: wait`.
  - `mode` and `filters` decide which PRs are reviewed; `/pr list` shows the reason for each PR not taken.
  - `.mendcode/reviewers.yaml` routes PRs to the global reviewer and to personal reviewers. A personal reviewer whose MendCode runs
    elsewhere waits, and its own daemon reviews the PR when it starts. Device claims on a PR are best-effort.
  - Personal profiles can only narrow the repository's config, and the config actions and the `review_config` tool always need a
    scope.
  - Review memory follows the reviewer's scope.
  - `fix.mode` `fix-once` and `fix-loop` push only with `fix.push` and `/pr publish on`; otherwise the fix is kept on a local ref.
  - A stacked PR is reviewed on its own commits, and token use is counted per PR head.
  - An audit of the whole checkout stays in the session; it is a `pr.review` action, with no slash command.
  - GitLab (through `glab`) and Gitea / Forgejo (`GITEA_TOKEN`) are supported: the daemon watches, posts reviews, answers
    `@mendcode` and pushes fixes. They have no check follow-ups and no hosted runner, and Gitea has no thread resolution
    ([providers](docs/pr-review.md#providers)).
  - `template.language` (default English, set by the repository only) is the language of every review, verify, fix and
    `@mendcode explain` reply. With `auto`, a PR is reviewed in its author's language; a short, mixed or unclear text is English.
  - When a watch starts, after a daemon restart and after a pause or outage, open PRs whose head has no review yet are reviewed,
    newest first: at most `backlog.max_prs` (10), updated within `backlog.window_days` (30). `/pr watch-repo` lists what it queued
    and what it skipped, and `max_prs: 0` turns this off.
  - Set up PR review with your session: `review_config` `setup` reports what exists, what is missing and the questions to ask. It is
    read-only.
  - The `pr_review` tool reviews a PR now from a session (`review` asks your approval outside full access, and `status` lists the
    jobs). It posts only as `/pr publish` allows.
  - `.mendcode/reviewers.yaml` capabilities `review`, `fix` and `publish` are enforced, and a reviewer without the list has all
    three. A `requested` watch also takes PRs that area or label routing gives its login's personal reviewer.
  - Logins in `reviewers.yaml` and in `review.yaml`'s `reviewers` and `publishers` follow the checkout's forge, so GitLab and Gitea
    usernames with `_` or `.` can be listed.
  - A diff too large for one call is reviewed in parts.
  - A team setup guide covers the hosted workflow, an always-on server with personal reviewers on laptops, and troubleshooting
    ([team setup](docs/pr-review-setup.md)).
- `grep` takes `context` (0 to 5) to return the lines around each match, so one search can replace the read that would follow it.
- `edit` takes `edits: [{oldString, newString}]` (up to 50) to make several replacements in one file in one write. If one does not
  match, nothing is written and the call says which.
- Mermaid flowcharts with `subgraph` are laid out in layers, each subgraph drawn as a titled frame and nested subgraphs as nested
  frames. A left-to-right diagram too wide for the chat is drawn top-down.
- PR review: `prReview.concurrency` (1 to 4, default 2) sets how many reviews this device runs at once, across every watched
  repository. It is a per-device setting, and `/pr watch-repo list`, the status and `/reviews` show it
  ([concurrency](docs/pr-review.md#concurrency)).
- PR review: an opt-in offline fallback (`routing.offline_fallback` in `.mendcode/reviewers.yaml`) lets a global reviewer take a
  PR a personal reviewer has not claimed or reviewed within the set minutes. Without the key nothing changes.
- Setup: sign in from the page. Up from the Model row reaches the ChatGPT login and API keys; Enter runs `/connect chatgpt` or
  opens `/connect`, and closing it comes back to setup with the new models on the Model row. Ready groups MendCode's own engine
  (ChatGPT login, API keys) apart from the external harnesses that keep their own login (Claude Code, Codex, pi).
- Setup: Space on the Model row lists every model found, grouped by who runs it: MendCode's own engine, then the Claude Code, Codex,
  pi and ACP harnesses. Enter picks one; the list also holds `Sign in to ChatGPT` and `Add an API-key provider`. The Model row names
  who runs the model (`Opus · Claude Code`).
- The model can read another session's conversation in one call: `sessions read=<session id>` returns its messages, oldest first,
  one line per tool call, in pages. An exact id may name a session of any project of this MendCode
  ([peers](docs/peers.md#read-one-sessions-conversation)).
- `/usage` shows the model calls MendCode makes outside your turns: session titles and summaries, `/recap`, memory extraction,
  the Memory assistant, Dream, the permission reviewer, `prompt` hooks, generated agents and the setup helper. The Models tab has an
  "Auxiliary calls" panel, and `mendcode usage`, `mendcode stats` and `--json` (`auxiliary`) list them too. They stay out of the
  turn totals ([usage](docs/usage.md#auxiliary-calls)).

### Changed

- The start screen's title is MendCode's infinity logo, drawn in half blocks (plain ASCII under `glyphs ascii`) with the name
  under it. A logo text or font of your own still draws those letters; a small terminal shows the name.
- Setup uses the whole terminal: the preview takes the rest of the width and the full height with its prompt at the foot, as in the
  chat. The Tier row says what its value gives even unfocused, and lists the tiers when focused.
- Computer use: `tools.batch({revision, steps})` in `computer_code` runs up to 16 actions on one observation in one call. Every step
  is checked before the first is sent, the first failing step stops the batch, and each step reports its outcome, delivery and
  whether a retry is safe ([batches](docs/computer.md#batches)).
- Computer use shows a new cursor: a white dart with a pill naming the action, a click ripple, an outline around the element acted
  on and a trail for drags. It moves like a hand, faster than before, and rests when idle.
- Computer use observes windows faster.
- Computer use: a failed action says whether its input can have reached the app, ending with "not delivered" or "delivery unknown".
- The row under the prompt reads left to right in groups: `Build · GPT-6-Luna · high · fast · native │ ↻ 1 loop │ ~12 turns to
  compact`. Balanced names the reasoning effort and `/fast` beside the model; the full view adds a second row with the code graph,
  the session's cache share and the quota windows. Minimalist has no such row. Narrow terminals shorten the row, keeping the agent
  and any permission that acts without asking. Screen-reader mode uses plain words and ASCII chrome a plain `|`. Every footer
  segment declares where it shows by view ([layout](docs/layout.md#footer-by-tier)); `/footer reset` returns to the view's own
  list.
- Reasoning effort is on by default in the footer (`showEffort`), and `/tier balanced|full` turns it on. A terminal profile saved
  before keeps its value: Customize > Prompt & footer > Reasoning effort, or `/tier balanced` again, shows it.
- Release titles name the channel and version ("MendCode v0.0.2 Beta 4", "MendCode Nightly — 2026-10-29 · Build 2"), and the notes
  list what changed since the previous release of the same channel, with install and verify steps and the full changelog folded
  away. Tags, assets and the updater are unchanged.
- PR review: reviews are durable jobs. A daemon restart finds the queued and running reviews and runs each once; a push during a
  review marks it stale and it is not posted; a failed review is retried with backoff.
- PR review: the default `budget.tokens_per_pr` is 1,000,000, and the review context is bounded by `budget.context_tokens`. A review
  stopped at the cap says it is incomplete.
- PR review: every posted review carries a reviewer marker, and a post that timed out is looked up on the PR before anything is
  sent again, so a slow GitHub answer no longer risks a second review.
- PR review: review children load no memory or instruction files of their own, and treat the checkout as untrusted, so a PR's own
  `.claude/` or `.codex/` settings, hooks and rules never load. Your user memories never reach a repository's reviewer. Only your
  own `~/.codex/AGENTS.md` still reaches a Codex review child.
- PR review: the reviewer's notices to the watching session are recorded without starting a model turn
  (`experimental.pr_review_prompts` brings the old behaviour back).
- PR review: a review, verify or fix turn has no fixed time limit. It is stopped as stalled after 10 minutes with no event from the
  model (a fix session waiting for your approval does not count), with a 2-hour cap. The job keeps its work and retries with
  backoff. Failure and stop notices name the repository, the PR, the head, the reason, the next retry time and the attempts left.
- PR review: a maintainer's `@mendcode review` on a head that was already reviewed is kept. The reply says the next push will be
  reviewed, and that head is reviewed even with `triggers.synchronize` off. A comment from the daemon's own login runs like
  `/pr review`, and what it is refused is said in the session only.
- PR watch: one watched PR ends only when it is gone or inaccessible for 15 awake minutes. A network outage or sleep never ends
  it.
- The daemon drops the Claude Code session variables it inherits when an agent starts it from a Claude Code shell, so a `claude`
  it starts no longer takes itself for that session's child. `ANTHROPIC_*` and your other Claude Code settings are kept
  ([Claude Code](docs/claude-code.md#started-from-claude-code)).
- `apply_patch` also places a hunk whose lines differ from the file only in spaces, and only `-` and `+` lines change the file. A
  hunk that does not match shows the file around its closest line, with `>` on the first line that differs.
- The tool definitions every request carries are as small as before these additions.

### Fixed

- Fewer requests miss the prompt cache: repeated `tool_search` calls on the ChatGPT backend, pruning of old tool results and the
  memory chosen for the system prompt no longer change the start of the request in the middle of a turn.
  `MENDCODE_DEBUG_PROMPT_PREFIX=1` makes the daemon log hashes of each provider request's parts, without content, to find what
  changed ([prompt cache](docs/prompt-cache.md)).
- `mendcode attach <session id>` opens that session in the terminal again; an HTTP URL still attaches to a server.
- On-device dictation with no language set listens in the first two languages of Language & Region at once (English and Spanish
  on a bilingual Mac). `/voice language` lists every language the on-device model hears by name, and takes one
  (`/voice language es`) or two to hear at once (`/voice language es en`).
- While dictating on this Mac the words appear as you speak, not only at a pause, and the row shows the language actually spoken.
- Dictation says when to start talking: holding space shows `starting… wait to speak` until the microphone listens. If the
  transcript does not come back, the words already heard stay in the prompt as a draft.
- Setup's Model row steps through every model found, including those of the Codex harness (also with `ownLogins`), and ACP agents'
  models are no longer listed as the ChatGPT subscription's.
- The pixel wordmark's N is drawn in full.
- A Claude Code session can run a sub-agent on another model (GPT-6.1 Terra, a Codex model). With the thread bridge on (full tier,
  `/tier thread_mcp on claude`), the model is told which models `delegate_task` runs, and Codex gets the same; without the bridge,
  MendCode's tools say how to turn it on.
- Model references as `mendcode models` prints them (`chatgpt/gpt-6.1-terra`, `claude/claude-opus`, `codex/codex:gpt-6-sol`)
  work wherever a model is named: a role, `/model`, `--model`, a sub-agent (`task`, `delegate_task`), `session create --model` and
  `run --model`. The assistant's `mendcode_settings` refuses a model role no catalog lists, as `/model` does, and says that a new
  main model is for new sessions.
- A sub-agent Claude Code starts on another model shows that model on its Agents strip row and thread header from the start.
- A finished turn no longer makes a hidden model call for a session summary. The summary is written only when something asks to
  show it: `/fanout compare` and `mendcode session inspect ID --summary` (`session_meta` tier, local only). Minimalist never writes
  one, and `agent.summary` keeps its prompt, model and `disable`.
- Session titles and summaries go through the budget like every other daemon helper: a reached `stopUsd` blocks them, an expensive
  model needing confirmation is not called unattended, and their spend counts in the ledger.
- Changing the default model while a session runs no longer breaks that session: the running turn finishes on its model, a session
  that already ran keeps its engine, and new sessions start on the new default. `/model` to another engine mid-turn applies from the
  next turn, and a model that another engine runs is never sent to a provider; the turn fails at once, saying where the model runs.
- A daemon started by a terminal in a tuios pane no longer carries that pane's identity, so sessions' commands do not speak to
  tuios as that pane. A terminal that hosts the daemon in its own process keeps it.
- `mendcode daemon status` says `not answering · process N holds the data directory` when a daemon holds the data directory but does
  not answer, and `daemon start`, `stop` and `restart` name that process at once.
- Claude Code, Codex and ACP sessions receive MendCode's notices (such as a PR review's summary) with their line breaks.
- `/reviews` words the age of an update correctly.
- Zod is updated to 4.6.6, which fixes a memory-exhaustion issue in 4.6.5 (GHSA-mrhx-c7xc-m3w5).
- PR review: `@mendcode review` on a head with nothing new names the head, says no new review was posted, and lists the earlier
  findings it resolved and the ones still open. Asking again after a fix closes the threads of the fixed findings; where GitHub
  does not let the account resolve a thread, one reply says `Fixed in <head>`.
- A notice a Claude Code or other external session did not see (a PR review's result) reaches its next turn whole.
- PR review: the `pr_review` tool no longer asks for approval in a full-access session, and its prompt reads "Review a pull
  request".
- A nightly run no longer fails when its run number is already taken by a nightly tag of the same day.
- Claude Code sessions: a background sub-agent stopped by esc stays in the Agents strip as `stopped by you · /relaunch`, and
  `/relaunch` asks Claude to start it again with the same prompt, told how far it got.
- Claude Code sessions: an agent Claude Code sends to the background on its own is shown and followed as a background agent.
- Claude Code sessions: the first message after esc stopped background agents is answered.
- The daemon finds `gh`, `git`, `claude` and `codex` installed with Homebrew however it was started, so a daemon restarted with a
  short `PATH` (launchd, systemd) no longer pauses PR review watches.
- PR review: a watch paused because `gh` is missing or logged out tries again every 5 minutes and resumes by itself with a notice,
  handling the PRs, pushes and `@mendcode` comments of the pause.
- PR review: `@mendcode` comments are read page by page, so none is dropped when many arrive between polls.
- PR review: a sleeping laptop or a network outage no longer ends a repo watch; only a permanent error (a repository gone, access
  revoked) does, and a job that fails on the network spends none of its attempts. A detached daemon with a repo watch no longer
  stops itself when idle.
- PR review: a fix pushed by `fix.mode` is reviewed once the forge reports the new head, and a fix round counts a finding resolved
  only when that re-check closed it.
- PR review: releasing a taken-over fix job pushes the kept fix and no longer ends the job as `failed`.
- PR review: a released claim wakes the other device's waiting job at its next poll.
- PR review: fix commits name their source (the automatic fix mode, or the commenter and the comment of `@mendcode fix`).
- Setup: a first launch with no usable model is not marked done. Esc or Enter leaves it open for the next launch, and the minimalist
  preset opens the page instead of a prompt no model answers. Upgrades and reinstalls keep their finished setup.
- Setup: Claude Code is shown as installed, signed in and with its plan only when `claude auth status` reports it. Each model says
  who runs it and whose login pays.
- Claude Code turns that fail on "Not logged in" give the official login command of the profile in use.
- ChatGPT models: MendCode asks the subscription backend which models your account can use, with its own login, and keeps the list
  refreshed in the background; if the answer fails, the last list is kept. Nothing of the Codex CLI is read or written.
- Claude models on a new install run in the Claude Code installed on the machine, with its own login, as on an install set up
  before. Only ChatGPT uses MendCode's own login.
- `/connect chatgpt` on new installs uses Sign in with ChatGPT, which needs no OAuth client id. A new install's daemon no longer
  lists ChatGPT models with the Codex CLI's login before its first setup.
- Claude Code sessions know that MendCode's slash commands and features are read with `mendcode docs --search`. Asked to keep
  reviewing pull requests, they are told that `pr_watch` only wakes them on one PR and that MendCode's own reviewer
  (`/pr review`, `/pr watch-repo`) reviews every new PR and push from the daemon.
- Claude Code sessions: a ToolSearch that loaded tools says which tools it loaded.
- `edit` shows its full diff up to the limits the daemon allows.
- The context report counts every file a `read` with `paths` named.
- The built-in search (no ripgrep installed) no longer reports an empty line after a file's final newline.
- PR review: the verification line of a "No findings" review says what happened: no candidates and no separate pass, or candidates
  checked again and none confirmed.
- PR review: a `requested` watch takes an `@mendcode` comment addressed to no one on a PR that area or label routing gives its
  login's personal reviewer.
- PR review: `/pr review` (and your own `@mendcode review`) on an `all` watch reviews as the repository's default global reviewer
  from `.mendcode/reviewers.yaml`, so a head the watch already reviewed is not posted twice.
- PR review: a review that posts nothing says so in its notice and that the pull request keeps the earlier review.
- PR review: a fix session waiting for your approval is no longer stopped as stalled; the wait lasts until the approval is answered.
- PR review: a review whose Claude Code child does not start is retried with backoff instead of failing until someone retries it
  from `/reviews`.
- PR review: the model spend of a call that failed, was stopped or was cut off by a killed daemon is accounted.

### Known limitations

- PR review: a Codex review child still reads your own `~/.codex/AGENTS.md`; MendCode never moves or copies `~/.codex`. A Claude
  Code turn killed with the daemon reports no usage, so its spend stays unknown.
- Sign in with ChatGPT has no device code: sign in on the machine that runs the daemon. On that login there is no native
  compaction (MendCode's own summary is used), no hosted image generation and no `/fast` priority. Device code remains for a
  Codex-style client id you set yourself (`MENDCODE_OPENAI_OAUTH_CLIENT_ID`).
- Mermaid subgraphs are told apart by title: two subgraphs with the same title are drawn as one frame. In a left-to-right
  flowchart, a connection back to an earlier box shares the last stretch of the arrow going into it.

## v0.0.2-nightly.20261029.2 - 2026-10-29

Goals stop when they stop making progress, and the pull request reviewer no longer loses or repeats requests.

### Fixed

- Goals: a goal stalls instead of looping when three turns make no progress or after 100 unattended goal turns; the steering says
  the objective beats an earlier stop rule.
- PR review: a notice that arrives while the session is busy is held and shown when it goes idle.
- PR review: an `@mendcode` command that cannot be answered yet (no `/pr publish on`, or `publishers` does not allow this login) is
  kept and answered once that changes, exactly once, also across restarts.
- PR review: `/pr publish on|off` holds for the repository.
- PR review: a kept `@mendcode review` whose head already has a review by your login or a publisher is answered by that review
  instead of reviewing again.
- PR review: `enabled`, `publishers` and `reviewers` are read from the base branch's current tip, so a pull request opened before
  `.mendcode/review.yaml` was added follows it.
- PR review: review sessions get no shell, skills or instruction files, and a refused read says which files may be read.

### New

- PR review: `reviewers` in `.mendcode/review.yaml` takes a list of logins, the team whose `@mendcode` comments are answered.
  It grants no write access and no publishing; `all` and `requested` keep their meaning.

## v0.0.2-beta.3 - 2026-10-29

Pull request reviews no longer fail on large pull requests or on several reviews of one repository at once.

### Fixed

- PR review: reviews of one repository run their checkouts one at a time.
- PR review: a review prompt longer than a message may be (a large pull request) goes whole into a text attachment.

## v0.0.2-beta.2 - 2026-10-29

The first beta of 0.0.2: pull request reviews explain the change and its merge risk, several reviewers can share one repository,
and headless JSON runs end cleanly.

### Fixed

- `mendcode run --format json` ends on the turn's result.

## v0.0.2-beta.1 - 2026-10-29

Not released: its release smoke test failed on the headless JSON run that v0.0.2-beta.2 fixes, so its changes first shipped in
v0.0.2-beta.2.

### New

- PR review: a walkthrough of the changes by layer with a sequence diagram, the change type, the merge risk with its reason, and
  pre-merge checks of the title, description and linked issues.
- Many reviewers on one repository: `publishers` in `.mendcode/review.yaml` decides who may post; a reviewer stands down when
  another already reviewed the head or answered the comment; `@mendcode <command> @login` addresses one developer's reviewer.

### Changed

- PR review: the token budget no longer counts the provider's cache reads.
- Channels: `beta` also takes a newer stable release, and `nightly` a newer beta or stable one.

## v0.0.1 - 2026-10-29

The first public release of MendCode, a coding agent for the terminal.

### New

- One daemon keeps your sessions, and any number of terminals attach to them.
- A native engine with the models you connect, or Claude Code, Codex, ACP agents and pi behind the same screen.
- A code graph so the model reads less, and long conversations packed instead of forgotten.
- Pull request reviews.
- Installers for macOS, Linux and Windows that check the SHA256 and, with cosign installed, the release signature; stable, beta
  and nightly channels; `mendcode upgrade` to update, switch channel or roll back.
- Docs: what each prompt mode sends for the model's provider family, how auto picks it and how to force one.
