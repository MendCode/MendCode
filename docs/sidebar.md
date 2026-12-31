# Session panel

Use the right panel to follow your session's work, context and quota in cards. Run `/panel` to open the default `pulse` cards; run it again to close them. The panel starts hidden.

Its fixed header names the current preset and `/panel`, including in the narrow sheet (`panelNarrow: sheet`). `Ctrl+X, Shift+B` also toggles it (`panel.toggle`, rebindable in `/keymap`).

`/sidebar` only controls the left session list. While it is open it stays beside every page you open (`/settings`, `/usage`, `/reviews`, help and the rest), the page is drawn in the width that is left, and a click on a chat in it opens that chat. The first-run setup and the tutorial draw the whole screen.

## The left list: every project, and bots

`sidebarProjects` (`/customize` › Top & side › Sidebar projects) picks whose sessions the left list shows. The default, `auto`, shows every project while bots show (one exists and they are not hidden) and the sessions of the folder you opened otherwise; `folder` always shows the opened folder and `all` always shows every project. These rows stay in `/customize` even when `sidebar` is `hidden`, because the toggle key still shows the list. Every project means projects, not every folder a session ever ran in. A folder is a project when it is the root of a git work tree (it holds `.git`, a folder or the file of a linked worktree) or it is the folder you opened. The home folder, any folder with a hidden part in its path (`.ssh`, `.config/...`) and anything under a temp folder (`/tmp`, `/var/folders`, the system temp dir) are never projects; their sessions stay in `/sessions`. Each folder is asked once per run (one `stat`, off the draw path), so a folder shows up a moment after the list first draws. A linked worktree is listed under its main repo's name, with its sessions among the repo's. A folder with a session used in the last 24 hours is also a project, git root or not (home, hidden and temp folders still never are), and it shows past the cap as a busy project does, so a new folder you used stays after you switch to a session elsewhere.

Whose projects: `sidebarProjectsFrom` (`/customize` › Top & side › Projects from) is `you` by default. A project then lists only when a session in it has a message you typed in the terminal or the web UI (`lastHumanAt`, [sessions.md](sessions.md)), or has no recorded origin (made before origins were kept, so nothing is hidden the day this lands), or when a session there works or waits now, or it is the open folder. A folder used today only by tools (a bridged Claude Code session, `mendcode session send` from a script, the PR reviewer, loops, workflows) waits behind `+ N more projects` like any other cut project, in the same ranking. `all` lists every project as before. The list follows a `session.list` refresh, so a project you just typed in shows within a minute unless it is open or working.

To hide a project by hand, put the list in focus, pick its group row (the header then reads `↵ fold n new x hide`) and press `x`. The folder is saved in `sidebarHiddenProjects` (the canonical folder, at most 200, the oldest dropping out) and a notice says `hid <name> · /customize to bring it back`. A hidden project is never listed, not even behind `+ N more projects`, unless it is the open folder (`x` on that one says so and does nothing). `/customize` › Top & side › Hidden projects lists them: `←` `→` pick one, Enter brings it back.

The list starts from the last message you sent in each session (`lastHumanAt`, or creation time for a new chat). Opening a chat, reading it, writing a draft or queuing a message keeps its position. When the AI starts a turn, the sidebar ranks the chat by that start time. Later tool calls and replies do not move it again. A project already ranked keeps its place until that time moves by a minute or more. The opened project and the projects with a session that works or waits always show, wherever they rank. By default (`sidebarProjectCount` 0, `/customize` › Top & side › Projects shown, auto) the list fills the sidebar's height, at least six projects; a number from 1 to 30 caps it instead (the opened and busy projects count toward it). In the automatic list a project you wrote in always stays, whatever its age (only within `sidebarRecentDays` when you set that number of days), git repository or not, however many there are: the list scrolls. Only a fixed number, or hiding it by hand, takes it away. The rest sit behind one row, `+ N more projects`; Enter or a click on it reveals the next eight in the same ranking (the cursor moves to the first one that appeared and the row keeps counting the rest), and once every project shows the row reads `show fewer` and folds them away again. Every shown group starts open; Space, Enter or a click anywhere on its row folds or opens it (kept in memory only) and does nothing else. A folded group shows how many of its sessions work or wait, and carries the open session's bar when it holds it.

### The look: quiet or classic

`sidebarStyle` (`/customize` › Sidebar & panel › Sidebar look) picks how this list draws. The default, `quiet`:

- Project names are bold while their sessions show; section labels (`Bots`, `Projects`) and the `N more`/`N older` rows stay muted. Session titles read in the body color, their ages and the projects' counts end in one muted column on the right.
- A title is cut after its last whole word when one ends near the cut, a long project name keeps both ends (`telemetry-ind…standard`).
- An idle session has no mark; only a state worth seeing (working, waiting for you, unread, failed) takes the cell before its title.
- A project whose chats run on a sync hub shows one `@` before its count instead of the hub's name (a cloud with Nerd Font glyphs, `/customize` › glyphs or a terminal that ships them); its rows carry the `@` only when the project mixes local and hub chats. The hub's name is in the top bar once the chat is open.
- Every project and every bot you can chat with has a muted `+`, even without keyboard focus. Click it or press `n` on the row. A project starts a chat in that folder. A bot asks you to pick a folder.
- The open session's row is filled while the keyboard is elsewhere; while the list has the keyboard only the selected row is filled.
- A project starts folded unless it is the opened folder, holds the open session, has a session working or waiting, was used in the last 24 hours, or you wrote in it in the last three days (fewer when **Recent days** is shorter); a fold or open by hand wins. The chats you wrote in during the last 24 hours show past the preview number until eight of them do. With the automatic count, past six folded projects the ones you have not written in lately wait behind `N more projects`. Groups follow each other with no blank row between them; only the section labels (`Bots`, `Projects`) have one above.

`classic` keeps the earlier look: every group open, a `+` on every project and bot, the hub's name on each row. The one-folder list (bots off, `sidebarProjects: folder`) and the icons column draw the same in both.

### New chat

Nothing starts a chat by accident: a header only folds. A chat starts from a `+`.

- The default row has **All** (grouped chats), **Recent** (the open chat, working or waiting chats, unread replies and the chats you wrote in or visited in the last 24 hours, across projects and bots; the ones you wrote in are still there after a restart) and **Search**. Recent also keeps chats you wrote in during those 24 hours in your home folder, even though **All** doesn't list home as a project. The daily chat appears as `Today`. A message still counts if its timestamp is up to five seconds ahead. Click a tab, or press `Tab`, in the list or on an empty prompt, to go to the next one and around again; held down, it changes about twice a second. In Search, `Tab` goes back to All and Escape closes it. Use `+` beside a project or bot to start a chat, or `N` anywhere in the list to open [Go to](#go-to). Custom [buttons](#the-button-row), an explicit New chat label or row, the Active filter and extension views retain their own controls. Press `w` in the list to toggle Active.
- The sidebar remembers the last tab you chose, **All** or **Recent**, between starts. It never saves **Search**. If the saved choice is missing or invalid, the sidebar opens on **All**.
- While the list has the keyboard its key hint (`→ prompt`, `x tuck l later u undo → prompt`, `↵ fold n new x hide`…) takes the list's last row, so focusing moves nothing above it.
- A project's row ends in `+`. A click on it, or `n` on the row or on any of its sessions, starts a new chat in that folder at once (a blank chat is reused) and the folder becomes this terminal's.
- A bot's row ends in `+` too. A click on it, or `n` on the bot or one of its chats, opens the window as `Chat with <bot>`; the open folder is on top, so `n` and Enter is a chat with the bot right here.

`/new` (and its leader chord) opens the same window, so there is one way to start a chat. In the minimalist tier `/new` makes the blank chat at once.

### Go to

Press `ctrl+k`, type part of a name, then press Enter. Use `ctrl+n` instead to start a fresh chat at the selected destination. This is different from `ctrl+x k`, which opens message actions.

| Key | While Go to is open |
|---|---|
| `ctrl+u` | Clear the search or path. |
| `ctrl+w` | Remove the last word or path component. |
| `PgUp` / `PgDn` | Move ten rows. |
| `Esc` or `ctrl+c` | Cancel a pending folder creation, otherwise close the window. |

The default `ctrl+k` shortcut waits for an empty prompt outside shell mode, with no pending question or approval. To assign a separate shortcut in `/keymap`, look for `goto.open`, not `queue.drop`.

One window over everything: the chats of every project, the bots (MendCode's and those of other apps you can chat with), the folders to start a chat in, and the devices. `ctrl+k` opens it with the prompt empty and nothing queued (with a queue it still drops the last entry, with text it still cuts to the end of the line). On a Mac `⌘K` opens it too, whatever is in the prompt, once your terminal hands that key over: most keep it to clear the screen, and `/terminal-setup` changes it ([⌘K on a Mac](editor.md#k-on-a-mac)). The help names the key that works in your terminal.

```text
 Go to                                                             esc
 › land▌                                                             3
 ─────────────────────────────────────────────────────────────────────
  All   Chats   Bots   Projects   Devices                          tab

 CHATS                                                               2
 › ⠋  Landing page copy      site                     working     2m
   ·  Landing tests   Calm   app                                  3h
 PROJECTS                                                            1
   ▪  landing                ~/code/landing                       2d

 ↵ open   ctrl+n new chat here   tab section   ↑↓ ctrl+k move
```

- With nothing typed, All previews recent chats across bots, local projects and connected hubs, then bots, projects and devices. Chats keeps the longer list by activity. The keyboard selection can skip the open chat without moving its row. Type to rank matches by relevance. A chat that works or waits for you says so on its row.
- `Tab` and `Shift+Tab` change the section, the key that opened it, `↑` `↓`, `PgUp` `PgDn` and the wheel move, Enter or a click opens, `Esc` closes. Typing filters every section at once; under All the section with the best match comes first. A chat is found by its title or its folder (`orbit ops` finds `orbit-ops`), among all the chats kept on this computer and the copies of the hub's, not only the ones listed: the older ones join a moment after you stop typing.
- Enter opens a chat; on a bot its last chat (a new one when it has none); on a project a new chat in that folder; on a device its projects. `Ctrl+N` starts a **new** chat where the row is: a chat's folder (with the same bot, or on the hub that owns it), a bot, a project or a device.
- `/new`, `+ New chat…` and `N` open it on Projects with the open folder first, so `/new` and Enter is the blank chat right here. Then `Browse folders…` (the folder most of your projects share, such as `~/Code/`) and every folder with a session, the one you wrote in last first. Once you type, the other folders beside your projects are offered too, with a chat in them or not. Folders that are gone from this machine and projects you hid are not offered. A bot's `+` opens it as `Chat with <bot>`, with folders only.
- The devices are this computer and the sync hub when this machine has one (known from the chats it owns, or from `sync status`). Enter on one shows only its projects (Backspace on the empty field shows all again); on the hub the same typing, `→` and `←` walk the hub's disk. A chat started on the hub uses the model of the chat you have open. It needs a token made with `--run` ([Start on the hub](sync.md#start-on-the-hub)).
- Text that starts like a path (`~`, `/`, `./`, `../`, or any text with a slash) browses the disk instead, so a folder that has no session yet can be chosen. The list shows the subfolders of what is typed up to the last slash, filtered by the name after it (names that start with it first, then names that hold it, then letters in order). Hidden folders show only when the name starts with a dot; a git repository is marked `git`. The first row is the typed folder itself when it exists, so Enter starts right there.
  - `→` enters the picked folder, `←` goes to the parent folder (from `~/` to the folder above home), and Backspace at the end of a folder takes its last name away. While a path is typed `Tab` completes it: one match is completed and entered, several complete to their common prefix.
  - A path that does not exist offers `create folder <name>`, after the names that start like what was typed (first when none does). Enter on it asks once more (`↵ again makes the folder`; any other key cancels); the second Enter makes the folder with its parents and starts the chat in it. Nothing is made before that.
  - Each folder is read once when the path first names it, at most 500 subfolders (looking at no more than 5000 entries), on the key press and never while drawing; the readings are dropped when the window closes. A terminal attached to another machine does not browse its disk: type an absolute path.
  - The hub lists a folder through `session.dirs` (names only, at most 500 per folder, only inside the folders it already works in).
- It loads with its first use and keeps no timer. It opens at once on what the terminal holds; what is missing (the chats of other projects, at most 200, and the bots) is asked of the daemon once, when it opens, and nothing while you type. A wide terminal shows the picked row in full beside the list. The inline screen has no such window: `/new` makes the blank chat and `ctrl+k` opens the sessions.

### A list that holds still

While the list has the keyboard or the pointer is over it, and for two seconds after, every row keeps its line: no session or project joins, leaves or changes place. What a row says still moves (its mark, title, age and counts), and a row whose session went away is dimmed where it was. The list catches up by itself when the hold ends, and `r` in the list catches up at once (it also asks the daemon for the lists again). Folding, a `more` row, hiding a project or starting a chat are your own changes and take the list as it is now. A pointer that rests on the list without moving stops holding it after a minute.

A click is also checked against the row under it: when the row on that line became another one less than a quarter of a second ago, by something other than your own key, click or wheel, the click is dropped, so it never lands on a row that slid under the pointer.

The list follows other terminals live and cheaply. Every `session.activity` push is applied in place to the list of the other folders and to the bots' states, with no request. Only a session no list holds (a possible new chat of a bot) asks for the bot list again, once per second at most for any number of pushes, after a random 0 to 1.5 s so many terminals do not ask together. The full lists (`session.list`, `bot.list`) are asked on the first show, on the first show after pushes came while the list was hidden, after a reconnect, and every 60 s (jittered) only while the list shows; a hidden list does nothing but note that pushes came and has no timer. A list that fails to arrive never empties what is drawn: the projects and bots it had stay (a bot whose app did not answer too), its heading reads `stale`, and it is asked again after about 5 s, then twice as long after each failure up to a minute; the first good answer replaces it, a held list included.

On first show the list asks immediately, even while you type or move the mouse. Later refreshes wait for 400 ms of quiet. Until each answer arrives you see the last known chats, with no working or waiting marks, or `loading` if there is no usable copy. A failed request keeps those rows through the retry; a good answer replaces them even while the pointer holds the list still.

The local terminal keeps up to 200 rows and 64 KiB in `<dataDir>/tui/sidebar-copy.json` (mode `0600`). Only titles, grouping and ordering details are kept, not messages or drafts. A complete refresh replaces the file only if the list changed. Remote connections neither read nor write it.

### Which chats appear

An open project shows its first `sidebarPreviewCount` sessions (`/customize` › Top & side › Sessions per project, 1 to 50, default 3), the same number for every project and for a bot's chats. Pinned project sessions come first.

An open session outside the preview replaces the last preview session of its age group (written in during the last 24 hours or not), and the list keeps its order. Where every preview session was written in during the last 24 hours, an older open one adds a row if they are eight or fewer, else it replaces the last. Sessions working or waiting out of sight count in the header (`2 active 9`) instead of adding rows.

The project that holds the current chat always shows, also past a fixed number of projects. The opened folder does too while it has chats of its own: a chat that another folder's chat opened stands under that one.

- **Recent days** (`sidebarRecentDays` in Top & side) accepts 0 to 365. The default, 0, lists every age: under **All** nothing leaves for being old, and **Recent** is the short list. With a number, older chats wait behind `+ N older`. Open, working, waiting and pinned sessions show at any age.
- **Older chats:** a project with no recent chats keeps its place with a header and `+ N older`. The preview ends with `+ N more` or `+ N older` when only old chats are hidden.
- **Show more:** Enter or a click reveals the next eight sessions and selects the first new one. Once all are visible, `show less` folds the group back. Restarting restores the previews.
- **Unused chats:** a chat with no title, draft or queue and only its first events does not count or appear unless it is open or this terminal opened it in the last day and it has taken part since. `/sessions` still lists it.

The classic one-folder list (`sidebarProjects: folder` with no bots showing) has no preview.

### Bot chats

The Bots section appears once a bot exists. Hide it without disabling `/bot` by leaving `bots` out of `sidebarSections`. An older `experimental.bots: false` also hides the section, but turns every bot command off. See [bots](agents.md#bots).

Bot chats from every folder appear under their bot, not in project lists or counts. This also applies in Active. A project with only bot chats disappears from Projects. `/sessions` still lists everything.

| On a bot row | What happens |
|---|---|
| Space, Enter or click the name | Fold or open the chats. Starting a chat does not unfold the row. A bar marks a folded row containing the open chat. With no chats to show, Enter or a click opens the bot page. |
| `+` or `n` | [Start a chat](#new-chat) with that bot in a folder you choose. |
| `o` | Open the bot page: identity, model, permissions and chats by folder, newest first. From chat, use `/bot open [name]`. Omit the name for the current bot. |

On the bot page, use `n` for a new chat in a folder, `e` to edit, `m` for memory and `d` to delete. It uses the shared header, summary line, panels, wheel and Esc to go back.

MendCode bots start open. Bots from another app start open when working or used in the last day, regardless of which chat is open. Click the app label to fold its group. Cloud and local bots have separate groups.

Bots of one [team](agents.md#teams-of-bots) share a foldable row below the bots without one. It says how many work, or `waiting` when one waits for you.

The fold arrow, icon, name, origin, state and chat count line up with project rows. The icon uses the bot's theme color (`()` `[]` `<>` `/\` `{}` in ASCII), with one space after it, even for a two-cell picture.

States are `● working`, `◌ idle`, `… waiting`, `! problem` and `◌ offline` when the app does not answer. In tight spaces the state shortens to a symbol and the origin can disappear to avoid cutting a name inside a word.

Chat rows use the same marks, titles, times, preview count and `+ N more` or `show less` controls as projects. A muted project name appears before the time only if it and the title both fit whole.

Choose the layout in `/customize` › Top & side:

| Key | Values |
|---|---|
| `sidebarLayout` | `bots-first` (the default; a profile that never chose a layout gets it, a saved choice is kept), `projects-first`, `icons-only` (a narrow column of icons; the picked row's name shows under it) and `scratch` (no section until you add them) |
| `sidebarSections` | the sections shown and their order, a comma list of `projects`, `bots`, `sessions` (the opened folder's sessions with no bot, shown when `projects` is not) and `sidebar:<id>` (a section an extension draws, see [views](views.md#sidebarid)); `none` hides all; empty takes the layout's own, followed by the sections extensions added. Choosing a layout clears it |
| `sidebarButtons` | the buttons on the top row, in order: `newChat`, `active`, `ext:<id>` (an extension's) or any key action; `none` hides the row; default `newChat,active` (see [The button row](#the-button-row)) |
| `sidebarActiveOnly` | remember the Active filter between runs (off by default) |
| `sidebarTabStyle` | `/customize` → Sidebar & panel → Sidebar tabs: `lines` (default), `slashes`, `segments`, `open`, `powerline` or `brackets`. Nerd Fonts add icons; other fonts keep the labels. |
| `sidebarNewChatLabel` | the words on the New chat button or row; empty keeps `New chat` (at most 24 characters) |
| `sidebarStyle` | `quiet` (the default) or `classic`: see [The look](#the-look-quiet-or-classic) |
| `sidebarNextChat` | whether tucking the open chat away, or leaving it for later, opens the next one (on by default): see [Tuck away and Later](#tuck-away-and-later) |
| `sidebarWorking` | show the number of working and waiting sessions on Active; off hides it and tells an extension's `sidebar.top` row zero |

### The button row

The top row is a list of buttons, `sidebarButtons` (`/customize` › Top & side › List buttons): comma-separated, in order, at most 6. Every button is an icon, an optional label and an optional number, drawn in one style; the first sits at the left edge and the others at the right edge. When the row is too narrow, labels go first (from the last button), then the last buttons.

| Token | Button |
|---|---|
| `newChat` | New chat: opens the folder picker |
| `active` | Active keeps the current chat, the chats that work, wait for an answer or have unread messages, and their bots. It also keeps a chat you wrote in for one hour after its last visit or activity. Its number counts only work and waits. |
| `ext:<id>` | A button an extension registered with `api.sidebarButton` (see [extensions](extensions-tui.md#add-a-sidebar-button)); left out while that extension is not loaded |
| any key action | `usage`, `sessions`, `sidebar.search`, `command:<name>`, `page:<id>`, `modal:<id>`, `action:<id>`: a press runs what the key would (the names `keybindings.json` takes, see [extensions](extensions-tui.md#keys)) |

Each entry may end in `|icon|label`, either part empty: `usage|dot|Usage`, `newChat|+|Chat`, `sessions||All`. An icon is the name of a glyph of the set in use (`dot`, `ask`, `play`, `pick`, `running`, `tool`… so an ASCII terminal draws its own variant) or a short literal (at most 8 characters; a literal beyond ASCII becomes the set's dot in ASCII mode). A label is at most 16 characters. Entries are separated by commas, so neither part may hold `,` or `|`. Examples:

```json
{ "sidebarButtons": "newChat" }
{ "sidebarButtons": "newChat|+|Chat,sidebar.search|pick|Find" }
{ "sidebarButtons": "newChat,ext:deploy" }
{ "sidebarButtons": "none" }
```

Each button is a stop of the keyboard (up and down walk them like rows; Enter runs it; a click on its cells does the same). `sidebarNewChat: row` draws every button as plain text instead of a fill. Press `w` with the list focused to switch Active on or off. Search still finds idle chats, and Later and Tucked away keep their contents.

### Families

The all-project list asks for `session.list` with `includePr: true`. A linked PR or saved watch supplies the number and state. A folded family without its own link uses the first linked descendant. A missing badge means unknown. `checkedAt` is the last successful read, not the list time. Active repository reviews may refresh their shared cache on demand; no list refresh timer runs.

Siblings stay in creation order, newest first. When a launched chat has no human message, its completion does not ring or notify while its launcher works or waits. Failures, questions and approvals keep the usual notification settings.

A chat that another chat started (with `mendcode run` or `mendcode bot send` from its shell, or through a bot) has one row, under the chat that started it and indented, and none in its project. What that one started stands one step further in, and the steps stop there.

- A chat one of your bots works on stands under that bot, not under the chat of another bot that started it.
- The child's folder shows muted when it is not its parent's. A fork is a chat of its own and stays in its project, and so does a chat whose parent the list does not draw.
- Under a chat its first three children show, and up to eight you wrote in during the last 24 hours (the open one takes the last place), then `+ N more` (Enter or a click opens the rest, `show less` folds them). `←` on the parent folds the family and `→` opens it.
- A waiting child keeps its row. A folded family shows its most urgent mark, and how many share it when it is more than one: waiting, failed, working, then unread. The child count still shows the family size.
- `Alt+I` (`attention.open` in `/keymap`) or `/needs-you` opens pending approvals, questions, plans and local agent notices. Type to filter and press Enter to open the chat. Opening a request does not answer it; opening an agent notice dismisses it, and says it whole with its link; `F4` shows that again. What a sub-agent asks is listed too. Reopen to refresh.
- A bot with its own key cannot say which chat started one, so its chats list as any other.

### Tuck away and Later

Two ways to take a chat out of the way without deleting anything. Both groups stand at the end of the list, folded, with their number, and show only when they hold something.

| | From the chat | In the focused list | Command | Comes back |
|---|---|---|---|---|
| Tucked away | `alt+t` (`⌥T` on a Mac) | `x` | `/tuck [reason]` (`/archive` and `/settle` do the same) | when you bring it back, write in it, or someone in its family needs an answer |
| Later | `alt+v` (`⌥V` on a Mac) | `l` | `/snooze 2h`, `/snooze tomorrow`, `/snooze monday 9:00`, `/snooze 17:30`, `/snooze someday` | at that time, and for the same reasons as a tucked one |
| Undo | `alt+g` (`⌥G` on a Mac) | `u` or `alt+g` | `/tuck undo` | |

- On a Mac whose terminal types a character for Option (`†` for `⌥T`), the three keys still work on an empty prompt; with text in it they need [Option as Alt](editor.md#option-as-alt-on-a-mac). `⌘⇧S` and `⌘⇧L`, the app's own keys, do the same in a terminal that hands them over, as Ghostty outside tmux.
- Later from a key, or `/snooze` alone, asks until when with the first choice marked: `Enter` takes it, a number takes that one, and the last row is for writing another time. A day without an hour is 9:00 in the morning; `someday` has no hour. `/snooze off` brings the chat back. The time is kept by the daemon, so it holds through a restart; one that passed while the machine was off comes back at the next start.
- The keys are `session.tuck`, `session.snooze` and `session.tuck-undo` in [`keybindings.json`](extensions-tui.md). In the list `x` on a chat of either group brings it back, and on a project it hides the project, as before.
- The whole family goes with the chat, except what was already put away on its own. What is working goes on working, and the notice says how many went, how many still work and whether a question is still open. A child that finishes does not bring the family back; one that asks something new does.
- **Undo** takes the last one back, every chat to where it was, and opens the chat you did it from. Several put in the same place while the notice shows are one undo, and the notice counts them. `alt+g` does it at any time. While the notice is new `ctrl+z` does it too, also with text in the prompt, until you press another key or paste; after that it is the suspend key again, which asks for a second press, and a click on the notice still undoes. `⌘Z` does the same where the terminal hands it over (Ghostty keeps it for itself). A sweep rule you set with `/tuck rules` stays on.
- **Next chat**: Tuck opens the chat right under it in the list, as the list stands on the screen, also when that chat is working or belongs to another bot or folder. From the last row it opens the one above. When its row is folded away it opens the chat before it in the same bot (or external agent) or folder, and with none left a new one there. Later still puts waiting answers, unread messages and recent visits first. If you already changed chats or turned `sidebarNextChat` off, your selection stays.
- Both are the same for every terminal of the daemon. A tucked chat is the archived one of `/sessions` and the sync hub knows it; Later stays on this machine.
- A closed group holds no chats: the list knows only its number. Opened, it asks for 25 at a time.

### Row marks

A session row starts with a symbol: a spinner while it works, `?` while it waits for you to approve a tool, `◎` while it asks you a question, `◈` when a plan waits for your review, `✗` after a failed turn, `●` for a reply you have not read, `…` when messages are queued. The header counts every kind that waits for you. A daemon that does not say what it waits on shows `?`. A chat that runs on a hub shows the same marks. When a chat other than the open one starts to wait for you, here or on a hub, a notice names it and what it wants; Enter on an empty prompt, or a click, opens it.

On the right, a working row shows how long its turn has run (`42s`, `2m14s`, `12m`, `1h05m`), counting on the same tick that moves its spinner and only while it works; every other row shows its age. While the session
compacts its conversation the time reads `compacting`. A session whose sub-agents work shows how many after it, `↳2` in the working
colour (ASCII `^2`), and spins even while it rests itself; the count covers its child sessions in a turn and an engine's own agent
calls (Claude Code's `Agent`, background ones until their end is reported), and the selected row's detail line says
`2 sub-agents working`. With none working, the one-folder list keeps the dim count of its listed child sessions. A bot whose chat
rests while its sub-agents work stays working. The daemon sends both in `session.activity` and `session.list` (`agents`,
`compacting`). Every working row of the list spins, whichever project or bot it belongs to, while the open chat rests.

A workflow's own sessions are not chats in the list. The daemon titles them `workflow · <name>` (the run) and
`workflow · <name> · <task>` (each task). While a run works or waits, its row reads `◇ <name>`, with the footer's workflow mark,
and its tasks stay under it. A finished run leaves the list: it is on `/workflows`, and in `/sessions`. Enter or a click on a
run's row opens `/workflows` on that run, with its tasks, instead of the empty chat that holds them. A task's session still
opens as a chat. A workflow session you renamed is a session like any other. The open session always shows.

A linked PR shows its number and state, `#812 open`, `#812 merged` or `#812 closed`, in the state's colour. A long title gives way first, and when it would keep under ten cells the number goes and the state stays.

The selected row's detail line adds the PR's branch (or, for the open session, the folder's branch) and, in a linked worktree, `worktree <name>`. Other rows never show them.

In the classic one-folder list one `Tucked away` row holds the chats tucked away and those left for later, and no families are drawn. A session whose PR is merged or closed goes there by itself, unless it is the open session, pinned, working, waiting or has queued messages, and unless it had activity after the PR was last checked; a new message brings it back. Opened, it lists 10, and its `+ N more` row (Enter or a click) adds 25 each time; the count is kept in memory only.

### Keyboard

With the prompt empty, `←` focuses the list (`→` when the list is on the right); the header then reads `→ prompt`. In the list `↑` and `↓` move over every row: group rows, session rows, `+ N more` and `show less` rows, the `+ N more projects` row and bot rows, and the selected row is marked with `›` and a fill. `Enter` opens a session, reveals a page on a `more` row, opens [Go to](#go-to) on `+ New chat…`, and folds or opens any header, as `Space` does (a project, a bot, an origin's bots, Later, Tucked away). `x`, `l` and `u` (or `ctrl+z`) on a chat are [tuck away, later and undo](#tuck-away-and-later); after `x` or `l` the next chat is selected, past any header, and the list keeps the keyboard, so `x` `x` `x` puts three away. `n` starts a new chat where the row is (a project or one of its sessions: in that folder; a bot or one of its chats: the folders for that bot), `N` opens Go to from any row, and `r` brings the list up to date ([A list that holds still](#a-list-that-holds-still)). On a header, `←` folds it when it is open and `→` opens it when it is folded (swapped when the list is on the right); otherwise `→` or `Esc` returns to the prompt as before. A click on a header folds it, and a click on the `+` that ends a project's or a bot's row starts the chat. The header reads `↵ fold n new x hide` on a project, `↵ fold n chat o page` on a bot (`o` opens its page) and `↵ pick where` on `+ New chat…`. A bot's chat wears the bot's colour on the prompt's rules and lead glyph, and the footer row leads with the bot's glyph and name. `↑` on the first row wraps to the last row and `↓` on the last wraps to the first. In the sections list (all projects, or bots on) `]` jumps to the first row of the next section (Projects, Bots, Sessions), `[` or `Shift+Tab` to the first row of the current section and then of the previous ones, all wrapping, and `b` jumps to the first bot. On a chat it reads `x tuck l later u undo → prompt` (`x back` on one already put away). `Tab` goes through the All, Recent and Search tabs; in a list without them it jumps to the next section, as `]` does. It does nothing to the list while the prompt has focus. The mouse works as before. A terminal in application-cursor mode (arrows sent as `ESC O A..D`) is read the same.

`←` and `→` are also the keys between sub-agent chats. When the open session has a sub-agent (its own, or a sibling's) that is still working or waiting, the plain arrows stay sub-agent navigation and `Alt+←` (`Alt+→` for a list on the right) focuses the list instead; otherwise `←` focuses the list. A finished sub-agent does not hold the arrows. On a fresh session the home screen's list does not take `↓` while the sidebar has focus.

### Wheel

The mouse wheel or a trackpad over the list's columns moves the list's window by `wheelLines` rows (`/customize` › Input & keys › Wheel lines), in the projects and bots list and in the classic list, on either side; the chat does not move. The picked row stays where it is and may leave the view; the next arrow key, or opening another session, brings the window back to the picked row. A list that fits needs no scrolling and ignores the wheel. While the search is open the wheel does nothing over the list. Over the chat the wheel scrolls the chat as before.

A sideways swipe or wheel does nothing on the chat page; the list opens and closes with `/sidebar`.

### Search

`/` in the focused list, or `ctrl+x <` from the chat (`sidebar.search` in `keybindings.json`), opens a search field at the top of the list. It finds sessions by title, projects by folder name or path, and bots by name, and draws them in place of the list:

```text
 / side▌                          4 │
   ↑↓ move ↵ open tab all esc back  │
                                    │
 › · Fix the sidebar search      2m │
   ▸ sidebar-lane           project │
   ⬢ sidekick                ◌ idle │
   · Notes on side effects       3d │
                                    │
   app · 2m                         │
```

- Typing filters at once. Capitals and accents make no difference.
- The order: the start of the name, then the start of a word in it (a camelCase hump counts), then the letters together anywhere, then several words in any order. Only when nothing holds what you typed, the letters in order with gaps (`fsb` finds `Fix the sidebar`). A project's path matches below its name. The most recent activity breaks ties. The matched letters are underlined in the accent colour.
- `↑` `↓` move, `Enter` or a click opens the match: a session opens, a project starts a new chat in its folder, a bot opens the folder picker for a chat with it, as `n` on its row does. The last row says where the picked match is.
- `Esc` (or Backspace on an empty field) closes the search and gives back the list as it was, with the same row picked; opened from the chat, the prompt gets the keyboard back. `Tab` closes it too, shows All and gives the keyboard back to where you were, the list or the prompt. `ctrl+u` clears the field, `ctrl+w` deletes a word.
- The search runs over what the terminal already holds, with no request per key. When the typing stops for a moment, one `session.list` with `find` (50 at most) adds the sessions it does not hold, whose title or folder holds the text as typed. The list shows the best 64 matches and counts the rest.
- Nothing of it loads until the first `/`; closed, it keeps no timer. It needs the list on screen: where the list does not show (a narrow terminal, the home screen, `/sidebar hidden`), `ctrl+x <` says so.

With bots visible and a terminal from 70 to 109 columns, the list is the icons column. Below 70 it does not show. With no bots showing and `sidebarProjects` set to `auto` or `folder`, you get the one-folder list.

## Panel commands

- `/panel <preset>` switches to a curated list; `/panel next` cycles the available presets (skips galaxy outside full tier). `/panel off` hides the panel and retains its list. When your saved panel is a preset with your own changes (see [Your version of a preset](#your-version-of-a-preset)), `/panel <preset>` shows yours; `/panel <preset> default` shows the built-in one.
- `/panel profile` drops this session's choice and shows your saved panel again.
- `/panel edit` opens the widget editor; its keys are below.
- `/panel reset` empties the effective spec and hides it. The next `/panel` starts with pulse again.
- `/panel width 32..80|auto` sets the bar's cells (`sidebarWidth`; automatic is 48, 56 from 150 columns).
- `/panel widget <id>` adds the built-in card of that name (`/panel widget atom`), or else a registered extension panel (8 rows maximum). Registration alone never opens the bar or renders a hidden panel; remove it with `/panel edit`. With the galaxy first in the bar, the cards after it are drawn under its own Focus, Recent and Top cards.
- `Alt+}` focuses the bar; PgUp/PgDn or arrows scroll it, Esc returns to the prompt. Mouse wheel over the bar also scrolls.
- The left session list keeps its existing `/sidebar auto|always|hidden` commands.

### Edit widgets

| Key | Does |
|---|---|
| `a` | Add |
| Arrows | Select a type or widget |
| Enter | Confirm |
| `d` | Remove |
| `J/K` | Move |
| `e` | Edit a widget's JSON |
| Esc | Return |
| Ctrl+U | Clear the JSON editor's draft |

Text and extension widgets open the JSON editor.

### One session, one screen

These commands affect the session where you type them, not every terminal:

- `/panel`: a preset, `next`, an added card, the width. Showing or hiding the panel is yours everywhere: it holds in every session and is saved in `tui/profile.json` (`rightSidebar`).
- `/sidebar`, `/timestamps`, `/thinking`, `/scrollbar` and the keys bound to them.

Another terminal, or another session in the same terminal, keeps its own screen.

The session's choices are kept in `<dataDir>/tui/session-look.json` for the newest 200 sessions. It shows them again after `/restart` or in any terminal that opens it. A preset chosen in a session is kept as its name only (`"panelPreset": "galaxy"`, or `"galaxy:default"` for the built-in one), never as a copy of its cards, so it always shows the current version of your panel. A session that an older build left holding a built-in preset's cards is read as that preset's name.

The defaults every terminal starts from are the config files: `/customize`, `tui/profile.json` and the panel's spec. `/panel edit` and `/panel reset` edit that spec, reaching every session that has no cards of its own.

When the spec changes (an agent built a panel), every terminal takes the new cards unless its session chose its own. The bar opens only in a terminal whose session has a turn running.

## Spec and model tool

Context distinguishes the auto-compaction budget from the model window. The footer's threshold percentage is labelled `compact`.

Quota cards show observation age. Readings older than 15 minutes show one muted row, `codex · quota stale · 11h ago`, and do not raise pressure alerts. Missing readings stay unavailable, never zero usage.

A card with nothing to show is one muted line (`No timed turns yet`, `Nothing queued`). Cards keep their height while a turn starts and ends; todos list every item, up to six.

### Your version of a preset

A saved panel that starts with a preset's cards is your version of that preset: the galaxy followed by your own cards is your galaxy. Choosing that preset in any session shows your version, and editing the saved panel changes it there too.

The `/panel` menu says which one you get: `Show galaxy · custom (profile)` for yours, `Show pulse · default` for a built-in one. Typing a space after a preset offers `default`, the built-in list. The line after a choice names it as well (`panel: galaxy (4 cards) · custom (profile) · this session`).

If a session shows the built-in one where you expected yours, run `/panel galaxy` or `/panel profile` in it. If the saved panel itself lost your cards, `/customize restore` brings back an earlier copy of the profile.

### Preset identity and refusals

The header names the preset whenever the spec has the same cards in the same order; priorities and key order do not matter. `custom` means an edited list.

`/panel next` continues from the current preset, or from the preset your version is built on. Any other custom or empty spec starts at `pulse`; it skips `galaxy` outside the full tier.

A refused preset changes nothing and says why in one line:

- Minimalist refuses every verb that would show the panel.
- Balanced refuses galaxy: `Galaxy needs full tier (/tier full) · try /panel crew`.

`/panel off` and `/panel reset` always work.

### Choose the effective spec

`sidebarWidgets` is an ordered list in `<dataDir>/tui/profile.json`. `rightSidebar` is whether the panel shows, in every session; a session's own cards and width go in `session-look.json`.
`panelStart` (`/customize` → Sidebar & panel → Panel at start) decides how a new terminal and a new chat open: `remember` (the default) uses `rightSidebar` as saved, `shown` always opens the panel, `hidden` never does. `/panel` still toggles it in the chat, and a chat keeps its own choice.
`<project>/.mendcode/tui/profile.json` can override `sidebarWidgets`; even an empty project list overrides the user list.
The manual editor and `/panel reset` edit the effective spec: the project override when present, otherwise the user profile. An empty project override stays empty; edit or remove that override explicitly to inherit the user spec again. Existing right-panel subcommands under `/sidebar` remain hidden compatibility aliases; completion and help only advertise `/panel`.

```json
{
  "sidebarWidgets": [
    { "type": "context", "options": {} },
    { "type": "usage", "title": "Quota", "options": {} },
    { "type": "text", "title": "Review", "options": { "text": "Run local checks before delivery." } },
    { "type": "sidechat", "options": {} }
  ],
  "rightSidebar": true
}
```

### Model tool

The native model tool `sidebar` uses zero-based indices.

| Action | Arguments |
|---|---|
| `get` | Read the spec |
| `set` | `widgets` |
| `add` | `widget` and optional `index` |
| `remove` | Remove a widget |
| `move` | `index` and `to` |
| `clear` | Clear the spec |

`scope` is `user` by default or `project`. Changes pass through ordinary write permissions; smart mode classifies this validated UI change as low risk. Sub-agents cannot change the bar.

The daemon preserves unrelated profile fields and notifies connected terminals after a change.

### Widget options and types

| Option | Accepted values |
|---|---|
| `title` | Every widget accepts it |
| `options.maxRows` | 1–100 |
| `options.priority` | `high`, `normal`, `low` |
| `options.text` | Only `text`; markdown. Use a fenced code block for ASCII to preserve its spacing. |
There are at most 32 widgets. Unsupported types, fields, options and out-of-range actions are rejected before writing.

| Type | Data |
|---|---|
| `pace` | Output + reasoning tokens/min of recent timed calls, turns-to-compaction forecast, token-rate and time-per-turn sparklines; unavailable when timing or growth is unknown |
| `savings` | Persisted session-wide estimated tokens saved by graph and output filters, including earlier event pages; local-only `session.savings`, not a provider call |
| `queue` | Current queued and steering message counts with bounded previews; `/queue` holds the complete list |
| `lineage` | Compact fork/sub-agent tree, bounded to five descendants; `/tree` for the full family |
| `files` | Files touched by declared tool metadata or retained session snapshots, most recent first, with snapshot +/- counts when available; read-only files have no invented diff counts. Shell coverage depends on snapshot scope |
| `limits` | Fresh subscription windows and reset countdowns (missing or stale readings remain explicit) |
| `models` | Token breakdown per provider/model in loaded history, including compaction; balanced/full |
| `rent` | Top five tools by estimated schema tokens, with observed use counts; fetched through the existing context query |
| `orbit` | The galaxy: full-tier opt-in interactive disc of the session's code graph (files and symbols it used, lit as they are used); see below. The card keeps its first name |
| `focus`, `recent`, `top` | The galaxy's own cards, placeable on their own (full tier, like `orbit`): the selected node with its connections, the latest uses of a link, and the busiest nodes, from the same graph. In no preset; add them with `/panel widget focus`. In the galaxy's code mode `recent` has nothing to list |
| `context` | Current context tokens and compaction limit, with a bar that turns warning at 75% and error at 90%, the model's window when known and a cache-miss hint while `Cache notices` is on |
| `usage` | Provider quota windows and known reset times; `Limited · resets 2:10 AM (in 3h 12m)` first while a turn is paused by a usage limit ([usage-limit](usage-limit.md)) |
| `todos` | Latest todo tool result |
| `changes` | Working-tree files and added/removed line totals |
| `jobs` | This session's background shell tasks |
| `atom` | What is running now, drawn as an atom: the nucleus is the session and each orbit carries one kind of work (tool calls, sub-agents, background jobs) with one electron per running item, at most eight per orbit. Under it, the counts and up to three names. It moves only while something runs and stands still under reduced motion; in no preset, add it with `/panel widget atom` |
| `backlog` | The [project backlog](#project-backlog): the count of open items, then one row per item with its number, open ones first; past six rows finished items leave first and a last line says how many are not shown. In no preset, add it with `/panel widget backlog` |
| `loops` | Project loops and their current states |
| `workflows` | Project workflows and their current states |
| `agents` | The sub-agents and forks below the open session as a tree: state glyph, agent · model · state, result line of a finished sub-agent, running count (`maxRows` / 3 nodes, then `+N more`); falls back to the `task:` tool cards until the daemon answers (see [sessions](sessions.md#lineage-tree)) |
| `mcp` | Enabled servers, state and tool counts |
| `git` | Local branch, upstream ahead/behind and dirty count; no fetch |
| `session` | Title, model, creation time and number of loaded turns |
| `clock` | Local time, updated once per second while visible |
| `agent` | State (`Limited · resets 2:10 AM` while a usage limit pauses the turn), model, provider, effort, billing (`Subscription` unless the budget mode is `api-usage`) and permission mode |
| `activity` | Run time of this or the last turn, first-token time and output speed (exact from the last call's timing, `~` estimated while streaming) and the latest turn's tools with state, time and a done/failed count |
| `workspace` | Repo, branch, Clean/Modified/Conflicts, remote divergence, changed files with `+/-`, untracked count, turns loaded and session storage when `/status` already fetched a report that lists it |
| `tokens` | Input, output, cache read, cache hit and estimated cost (`(sub)` on a subscription); nothing is guessed when no call was priced |
| `tools` | `Enabled n / m` for the active agent (the local `agent.debug` listing, no provider call); names in two columns when `maxRows` is set |
| `alerts` | Connection trouble, the footer notice, context from 75%, quota windows from 70%, failed MCP servers and failed background jobs |
| `text` | User-written static markdown or ASCII |
| `sidechat` | The persistent `/btw` conversation |
| `extension:<id>` | The terminal slot `sidebar:<id>` |

Missing data says unavailable; empty lists say what is empty. Custom widgets belong in a terminal extension, not an invented built-in type. See [terminal extensions](extensions-tui.md).

## Presets and short terminals

Cards use open rules with a live value at the right, a one-cell state rail, compact facts and block sparklines. Colors use the current theme. Presets are editable specs and the native `sidebar` tool keeps working.

| Preset | Cards |
|---|---|
| `pulse` (default) | agent, context, pace, workspace, tokens, limits |
| `crew` | agents, lineage, queue, jobs, loops |
| `ledger` | tokens, savings, limits, models, rent (top 5) |
| `focus` | context, todos, files |
| `full` | Every data card, reachable by scrolling; user text, side chat and the galaxy remain explicit choices |
| `galaxy` | Interactive session graph only |

Presets need balanced/full; minimalist keeps them off. `panel` and `panel_models` declare the balanced tier and `panel_orbit` the full tier; none opens itself.

The galaxy also checks the tier when added through the editor or model tool. `usage` remains a compatibility alias for quota windows; ledger and full show only `limits`.

### Model and pace cards

`models` groups tokens by provider/model: input, output including reasoning, cache read/write, including compaction calls in the loaded history.

It shows the five largest groups plus an omitted total. Storage is capped at 64 named groups and an exact overflow bucket.

Pace stretches recent samples across the card width with a zero baseline and observed min/max labels. Interpolated cells are visual guides, not extra observations.

## The slot also shows a file

1. Click a file path to open it in this same slot ([file viewer](file-viewer.md)).
2. Press `Alt+{` to switch between the file and the panel. The first row says which is showing.
3. Close the file to restore the panel with its preset and focus exactly as it was. With no panel, the slot hides again.

A narrow terminal shows the file as a page instead.

## Galaxy

The galaxy draws the session's code graph as a disc with two spiral arms. It is built from what the tools declared, never from shell text or tool output.

1. Choose `/panel galaxy`. `/panel orbit`, the old name, still works.
2. Press `Alt+}` to focus.
3. Use the keys below to explore.

### Nodes and activity

Nodes are the files the session read or changed and the symbols its graph lookups returned: at most 96, the most recent first. Links join a symbol to its file and a caller to what it calls: at most 256.

A file lies along the arms at a place fixed by its id, with its symbols clustered around it. Nothing moves when nodes are added, sorted or filtered.

When a tool uses a node or a link, it fires:

1. A spark runs along the link (0.6 s).
2. The link and node glow in the firing colour (1.5 s).
3. They stay warm in their own colour, then rest after six seconds.

The galaxy moves only while something is that fresh, while a turn runs or while it is focused. Under reduced motion nothing fires.

The panel asks the terminal for its cell size once, when the galaxy first opens, and sizes the rows by it so the disc is round, not stretched. A terminal that does not answer is taken as a cell twice as tall as wide.

### Galaxy keys and status

| Key | Does |
|---|---|
| Arrows/hjkl | Rotate immediately with decaying inertia |
| `+`/`-` | Zoom (65–135%) |
| `f` | Cycle all/files/symbols |
| Tab | Select the next visible node |
| Enter | Open a file in `/changes session` or a symbol in the [file viewer](file-viewer.md) at its line |
| `m` | Switch to the code of the project ([code mode](#code-mode)) |

Files without a retained diff show an explicit notice.

One status row sits under the disc. At rest it counts `▣ 4 files · ◆ 9 symbols · 14 links`, with shorter forms on a narrow card.

Focused, it names the selected node and keys (`renderToolCard · hjkl · tab · enter · f type · m code`). It adds `[symbol]` ahead while a type filter is on.

### Focus, Recent and Top

On a tall bar the galaxy takes the bar's width, centred, at most 80 cells. Three cards about the same graph fill the rest, dropping from the bottom as the bar gets shorter and never overflowing.

| Card | Shows |
|---|---|
| `Focus` | Selected node with its type, a symbol's `file:line`, its uses, last activity and connections, most recent first |
| `Recent` | Latest uses, one per tool and node, as `edit → panel.ts · 12s ago` or `graph_callers → cardRows · now` |
| `Top` | Busiest nodes: label, a bar and the count |

Bars start at one column and are as wide on every row. Counts are right-aligned in a column as wide as the widest; the label is cut to what is left.

A bar fills in eighths of a cell over a `░` track, so 4 and 5 hits differ and it reads with no colour. `MENDCODE_GLYPHS=ascii` draws `#` over `-` in the same columns.

A `Recent` row keeps its age by cutting the label. `[` and `]` step through `Recent`, select the node it touched and light that link on the galaxy.

Tab and Enter work as before. The selection shows in all three lists.

### Code mode

Press `m` in the focused panel to switch between the session and the code. The focused status row names where the key goes (`m code`, `m session`); the header says `galaxy · code`.

Code mode draws the project's most connected files: 24, by the files they import, the files that import them and the calls that cross them. Links are `a → b` when `a` imports `b` or calls into it.

Files with no links fill the rest, the ones with the most symbols first. A project whose files never import each other still has a galaxy.

The card's value is `24 of 2790 files`; the status row at rest is `▣ 24 files · 51 links +2766`.

| Control | In code mode |
|---|---|
| Rotation, zoom and Tab | Same as the session; Tab walks files from the most connected |
| Enter | Opens the selected file in the [file viewer](file-viewer.md); a project file has no session diff |
| `f`, `[`, `]` | Do nothing: one kind of node, no events |

Under the galaxy, `Focus` shows the file, `41 imports · 3 imported by · 180 calls` and its most connected imports and importers (`imports · top 4 of 41`).

`Top` ranks files with the same bars as the session's. `Recent` has no code counterpart and gives its rows to the other two. A short sheet degrades as in session mode.

#### Load or refresh the graph

Pressing `m` is the explicit request the [code graph](code-graph.md) waits for.

A session that has touched no code yet, whose galaxy would be empty, also asks once while the panel shows, where the graph is on and the folder is not skipped.

The canvas turns to the project's code only when that answer is ready to draw. A build or failure leaves the empty session view.

Its first touched file brings the session view back. Pressing `m` makes the choice the user's for the rest of the session.

| State | Canvas |
|---|---|
| First build running | One muted line, `Building code graph`; the keyboard is not held |
| Home folder or above it | `Code graph is off here · not a project`; nothing is indexed |
| Graph switched off (`MENDCODE_CODEGRAPH=0`, or the `codegraph` feature off) | Says so the same way |
| Failed build | `Code graph failed · <reason>` |

Pressing `m` again from the session asks again and refreshes changed files only. The graph already shown stays until the answer arrives.

The mode lasts for the session on screen and is not saved. Another session starts in session mode.

#### Graph data limits

The data is one daemon command, `codegraph.overview {directory, limit?}` (1–30 files, default 24).

| Reply field | Limit |
|---|---|
| Files | At most 30 |
| Links | 256 |
| Imports and importers | 5 imports and 5 importers per file |
| Project-relative paths | At most 240 characters; a longer path is left out, never cut |
| Reason | At most 200 |

The terminal re-bounds the reply before drawing it and reads no graph file itself. A read-only remote peer may not send the command.

### Rendering and accessibility

Node IDs select stable positions on a fixed Fibonacci lattice. Insertion, reordering and filtering keep those positions.

Perspective enlarges near nodes; far nodes are smaller and dim. Typed glyphs/colors, a faint braille latitude/longitude grid, and dim back edges make the volume legible.

The nearest six labels that fit reserve node and label space. The focused node has priority and lights its edges.

| Edge | Source |
|---|---|
| Tool→file | Declared metadata; briefly lights for 800 ms on live touches |
| Session→file | Observed touches |
| Parent→child | Daemon's lineage |
| MCP→tool | Declared `mcp__server__tool` names |

Unknown sub-agent file relationships are never inferred. Fewer than three nodes show a quiet explanation of what will appear.

The graph is capped at 96 nodes/256 edges, with an omitted count in the legend. No frame walks disk, spawns a process, reaches a service or asks a provider.

Rotation ticks at 10 fps only while focused or the session is busy. It freezes otherwise and stops off-page.

Reduced motion and accessible mode disable automatic rotation, inertia and pulses; manual rotation remains immediate. `ascii-box`, `TERM=dumb` or `MENDCODE_GLYPHS=ascii` use ASCII marks/rules.

Projection, collision and render tests cover determinism and the warmed maximum canvas (80×32), ≤4 ms per frame.

Frame dumps use the actual TUI renderer with local fake session events, including three rotation angles and focused nodes. They are not live-provider evidence.

### Fit cards to the terminal

When the bar is shorter than its cards, `low` cards are hidden first (last first), then `normal` ones, but only while a `high` card is there to keep; `high` cards are never hidden. The first row says how many are hidden. With no priorities set nothing is hidden and the bar scrolls as before.

Rows are coloured per span (state, pressure, `✓`/`✗` per tool) and use the theme glyph set, so the plain and Nerd Font sets both draw. Alongside the cards, the footer segments `ttft`, `tps` and `spend` and the prompt status line (`/customize` > Prompt & footer > Status line) show the same facts compactly; see [customization](customize.md).

| Terminal width | Right bar |
|---|---|
| From 110 columns | 48 cells |
| From 150 columns | 56 cells |
| With `sidebarWidth` set | That width; needs that width plus 62 columns for the chat |
| Below 110 | Hides; chat keeps the whole width. Returns on its own when the terminal widens. |

A bar that gave way for lack of room comes back only 8 columns above its threshold, so a terminal on the edge does not flicker. Widgets keep their order; overflow scrolls inside the bar.

`panelNarrow: sheet` (`/customize` > Top & side > Sidebar & panel > Panel when narrow) instead shows a full-width sheet above the prompt.

The sheet reserves rows instead of covering the latest output. It shrinks around approvals, limit notices and the editor while keeping six transcript rows when space permits.

`/btw` shows in the panel only with a `sidechat` entry, at its position; without one, or where the panel does not fit, it is the [card in the prompt's place](btw.md).

## Project backlog

The backlog is your own list of pending things for a project. It survives sessions and daemon restarts; the model can read it and cannot change it.

Feature `backlog` is full tier, off in the others and with no tier. Use `/tier backlog on|off` to change it.

| Feature | Purpose |
|---|---|
| Backlog | What you still mean to do in this project |
| `todos` card | Model's working checklist for one session, its `todo` tool |
| `/scratch` | Free note that never reaches a model |
| `/tasks` | Sub-agent sessions |
| Memories | Facts the model is given in its prompt |

### Add and manage items

```text
/backlog                                   the list, open items first
/backlog add [--file PATH] [--commit SHA] <text>
/backlog done <id> · reopen <id> · remove <id>
/backlog open <id>                         switch to the session it was added in and open its file
/backlog clear                             remove the finished items
```

| Item field | Meaning |
|---|---|
| Number | `#3`; never given twice in a project |
| Text | One line, 300 characters at most |
| State | Open or done |
| Time | When it was added |
| Origin | Session `/backlog add` was typed in, plus file and commit when you name them |

A project holds 200 items. Past that an add is refused until finished ones are cleared or some are removed.

### Panel card

The panel card (`/panel widget backlog`; no preset includes it, so a saved `full` list keeps matching its preset):

```text
2 open · 1 done
□ #1 fix the flaky store test
□ #3 write the migration notes for the new settings key
✓ #2 rename the --dir flag
```

Empty it reads `Nothing pending · /backlog add <text>`; with the feature off, `Backlog is off · /tier backlog on`.

Rows are cut to the card's width with `…` and keep their number. The card is read again when a turn starts or ends and after every `/backlog` change in this terminal.

### Headless commands

Headless, for the directory the command runs in ([automation](automation.md)):

```bash
mendcode backlog list [--json]
mendcode backlog add [--file PATH] [--commit SHA] [--session ID] "text"
mendcode backlog done|reopen|remove <id>
mendcode backlog clear
```

```text
2 open · 1 done
#1 [ ] fix the flaky store test  (packages/store/src/store.ts · a1b2c3d · session ses_a1)
#3 [ ] write the migration notes for the new settings key
#2 [x] rename the --dir flag
```

`--json` prints `{ directory, items: [{ id, text, done, createdAt, doneAt?, origin?: { sessionId?, path?, commit? } }] }`; an
`add` also carries `added`, the new number.

### Storage

One JSON file per project lives in the daemon data directory, `backlogs/<sha256 of the canonical project
directory>.json`, beside the scratchpads and keyed the same way. It is written whole and renamed into place, mode 600.

A file edited by hand is read item by item; what does not fit the shape is left out.

### Model access

The list is in no prompt, no tool definition and no session event. Changing it never touches the provider's [prompt cache](prompt-cache.md).

A model reads it on request with `mendcode backlog list --json` from its shell. The answer arrives as an ordinary tool result at the end of the conversation.

Every write (`backlog.change`) is refused to a session's own shell, by the command and by the daemon ([permissions](permissions.md)).

A model that leaves something undone says so in plain text, `Left undone: <text>`. You add it with `/backlog add`; nothing is added on its behalf.

A read-only remote token does not get the list either.
