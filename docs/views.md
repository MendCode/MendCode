Replace how named parts of the terminal are drawn with a user file or profile. Views cover messages, tool cards, the approval box, the prompt frame, bars, the home screen and more.

## View slots

Start with a view file or profile using the installation steps below. Views are off until installed, work in every tier and cost nothing when absent: a terminal without extensions never loads the machinery.

Every slot follows one contract. The built-in look uses the same contract, so a custom view receives exactly what the default receives.

Types for authors live in `@mendcode/extension-api/views`: types and one small constant table, no zod and nothing that grows the terminal's startup.

```ts
import type { ViewRenderer } from "@mendcode/extension-api/views"
```

## The contract in three lines

1. A slot has a typed, serialisable **input**: the plain data the built-in renderer receives, plus `width`, `height`,
   `theme` (`{ name, colors }`), `ascii` (plain glyphs wanted) and `now`. Never app internals, never functions.
2. A renderer is a pure, synchronous function `input -> lines | undefined`. A line is an array of spans
   `{ text, fg?, bg?, bold?, dim?, italic?, underline?, action?, arg? }`; `fg`/`bg` are theme roles (`primary`, `muted`,
   `success`, `error`... see `input.theme.colors`) or `#rrggbb`. `undefined` falls through to the built-in.
   (`prompt.frame` returns `{ top, bottom, left?, right? }`, `transcript` a plan `{ hide?, order?, before? }`.)
3. The terminal keeps all input handling. A span with `action` (an id from the slot's closed set, with `arg`) only asks
   the terminal to run that action when clicked; keys, answers and permissions are never decided by a view.

```ts
export default {
  name: "my-views",
  tui(api) {
    api.view("footer", (input) => [[{ text: ` ${input.agent ?? ""} ${input.model ?? ""}`, fg: "muted" }]])
  },
}
```

`api.view("slashMenu", ...)` still works as the old name of `slash.menu`. The last view registered for a slot wins.

## Installing, finding and managing views

### Create a user view

1. Run `mendcode view list` to print every slot.
2. Run `mendcode view scaffold <slot>`, or choose `/customize` > Views > New view file. It writes a commented starter, `view-<slot>.ts`, under `<data dir>/extensions/<name>.ts`.
3. Edit the starter. The daemon's existing watcher (`extensions.changed`) picks up edits, and finished transcript rows are laid out again.

Both commands work on files only and never start a daemon. Scaffolding never overwrites a file unless you use `--force`.

A session's own model may write the starter too: it is MendCode's template in a new file. `--force`, which replaces a view you already have, is refused from a session. The code it then writes goes through `customize_ui`, which asks you.

### Use a profile or project view

| Source | Loading rules |
|---|---|
| Profile | Uses the profile's `extensions/` folder, like any terminal extension |
| Profile that owns the look | Lists views in `activate.views` (slot to module); they load only while it owns the look |
| Project files | Load only where the project is trusted, like every project extension |
| Remote or pure (`--safe-mode`) terminal | Never loads extensions; a peer or remote session cannot install a view in another terminal |

See [profiles](profiles.md#make-your-own-mendcode-in-10-minutes). `mendcode profile new` writes two views to start from; `examples/profiles/retro/` is a full reskin.

**Warning:** A view that never returns cannot be interrupted from inside the process. The 4 ms budget and three strikes bound a view across frames, not inside one call. Use `--safe-mode` to start without it.

### Manage views

`/customize` > Views states above its rows that views are not sandboxed. It lists slots with a custom view, and the one you are on, with the owner, number of faults, last error and average time per call.

Owners appear as `user <name>`, `project <name>`, `profile <name>`, or built-in.

| Key or row | Does |
|---|---|
| Left/right | Pick a slot |
| Enter | Turn its custom view off or on (`disabledViews` in the profile) |
| `r` | Reset it: clear faults and the off switch |
| Next row | Write a starter for the picked slot |

## How custom code is isolated

**Warning:** View code runs in this process with your permissions. It is **not sandboxed**. Installing a view is trusting its author, exactly as installing an extension is. `/customize` > Views says the same above its rows.

A view is ordinary extension code, imported into the terminal process with the user's privileges. There is **no operating-system sandbox**; it can do whatever any extension can do.

That is why project views need project trust and remote or pure terminals do not load extensions at all. The contract limits how a faulty view can hurt the screen, not what a hostile one can do.

### Fault handling

The contract keeps a view's faults from reaching the screen:

- The input is a structured clone, deep-frozen. A view cannot mutate the app's data, cannot reach a function, a
  session or the daemon through it.
- Every call is wrapped: a throw, a returned promise (views are synchronous), a malformed result or a call slower than
  **4 ms** counts as a strike and that frame is drawn by the built-in. The first call of a view is not timed (it pays
  for compiling). The budget is measured after the call returns: a loop cannot be interrupted while it runs, so the
  budget bounds a view across frames, not inside one.
- **Three strikes** open the circuit breaker: the view is not called again until it is reset (`/customize` > Views, `r`)
  or the file is reloaded, the built-in draws instead, and one notice tells the user.
- Output is validated and then clipped: at most `height` rows (and the slot's row cap), each cut to `width` with the
  terminal's own width helpers, with control characters and escape sequences removed. An unknown `action`, an `arg`
  that names nothing real (an option index out of range, a session that is not listed), a click region on a slot that
  has none, or spans that are not objects are invalid output (a strike).

## Safety rules for approvals and questions

A custom `approval` or `question` view restyles; it cannot change what a decision means.

- **The terminal owns the options.** Keys, option order, what each option does, and the rows that list them (number,
  label, key, and the click on each) are drawn by the terminal's built-in renderer in a block of its own, whatever the
  view returns. A view restyles everything around the block and chooses where it goes: a row that holds only the text
  `{options}` (exported as `HOST_OPTIONS_ROW`) is replaced by the block; without one the block goes under the view's
  rows. The input's `optionRows` says how many rows the block takes, so a view can plan its layout.
- A view **cannot make a click region for a permission**: `approval` and `question` have no actions, so a span with an
  `action` there is invalid output (a strike) and the built-in draws. It cannot draw on the block's rows either, and
  it cannot make "Reject" look like "Allow": text it writes outside the block is just text, and only the block's rows
  answer a click (a click calls the same code path as the built-in one). When the screen is short the view's rows are
  cut, never the block's.
- The text being approved (`approval.subject`: the shell command, or the file and change) must be visible. If the
  output does not contain that exact text (whitespace may differ, a view may wrap or indent it), the terminal puts the
  built-in's warning line with the full text (up to 400 characters, with a count of the rest) above the view. Click
  regions of every other slot follow their rows when the terminal inserts rows like this one.
- The same holds for `question`: the question text stays visible and the answers are the terminal's block. A **batch**
  of questions is one interactive panel (tabs, answers, review): the terminal draws all of it as the block, and a
  view may add rows around it.
- Other slots with actions (`sessions.sidebar` and `home` open a listed session, `slash.menu` selects an item,
  `tool.card` folds, `notice` resumes, schedules, snoozes, cancels or dismisses a limit pause and sends a queued
  message) are the view's own and do not grant a permission; their `arg` must still name something real.

## Performance

- Transcript slots (`message.*`, `tool.card`) are drawn once per finished item and layout: the transcript's own row cache
  holds them, and the registry also remembers a finished item's result on its whole input. A streaming item is not
  remembered. A view that depends on `now` in a transcript slot will not see it update on finished items.
- Chrome slots are memoised on their input (the same input within the same clock tick is one call).
- With no custom view the built-in table is called directly: the frame cost is the same as before views existed.

## Slot reference

`maxRows` caps the output; the input's `height` is never larger. Hit regions: `action` (and `arg`) on a span.

### message.user, message.assistant, message.reasoning

Drawn once per finished item. Actions: none.

| `message.user` input | Meaning or shape |
|---|---|
| `itemId`, `turnId`, `text`, `at?` | Item and turn data |
| `time` | Formatted, or `""` when timestamps are off; a `!command` always has it |
| `mode` | `minimal | balanced | full` |
| `style` | `layout`, `icon`, `lead`, `label`, `tint` |
| `variant` | `message | shell | notice` |
| `local?`, `attachments?`, `images`, `username`, `expanded` | Message presentation data |
| `command?` | The message starts with a slash command that exists: how many characters its word has |
| `comments?` | Sent comments on an answer (docs/editor.md): `comments` (`n`, `of`, `quote`, `cut`, `text`), `note`, `head?`, `tail?`, with the `layout?` and `collapse?` settings the built-in draws them by |

The terminal draws a set of comments, including the typed message and card, even when a `message.user` view is installed.

A view takes them over only by declaring `api.view("message.user", render, { handles: ["comments"] })`. It then receives `comments` and draws them. `builtin` is unchanged.

| Other message slot | Input |
|---|---|
| `message.assistant` | Adds `renderer`, `details`, `detailsAll` and `body`: the message as rows, Markdown as the renderer allows, no lead or time |
| `message.reasoning` | `text`, `running`, `ms?`, `rows`, `oneLine`, `hidden`, `label` (`running` and `done`: the words that head the block, from the `reasoningLabel` setting) |

The assistant's `body` is laid out 4 cells narrower than `width`, so a rail or an indent fits.

A custom view of `message.user` or `message.assistant` (and of `turn.status`) also gets `builtin`: the built-in's own rows of
that item. Return `[...input.builtin, footer]` to add your own text under a message (or above it) and keep everything else as
it is; the example [message-footer](#example-your-own-text-under-each-answer) does that.

### tool.card

A tool call card. Return `undefined` for kinds you do not draw; the built-in card, with the legacy `renderTool` hook, draws them.

To keep [Git previews](layout.md#git-cards), let the built-in card handle the relevant `shell` calls in `full` mode. Git is not a separate `kind`. The built-in view reads the command and its output, and opening the card shows the original output.

| Input | Meaning or shape |
|---|---|
| `kind` | `read`, `shell`, `edit`, `grep`, `mcp__server__tool`... |
| `detail` | Path, command, pattern |
| `status` | `running | ok | error | cancelled | interrupted | unknown` |
| `output` | Non-empty lines, at most 400 |
| `level` | `summary | preview | full` |
| `counts` | `lines`, `entries`, `matches` |
| `density?` | The full view's `toolDensity` for this call: `line` keeps a finished call to its header row; `brief` gives a short preview capped by kind; absent, the level decides |
| `frame` | Spinner |
| `data?` | What the tool reported, typed per kind (below); absent for other kinds |
| Other fields | `title?`, `text`, `summary?`, `expanded`, `page`, `pattern?`, `elapsedMs?`, `exitCode?`, `toolCalls?`, `agent?`, `model?`, `awaiting?`, `compact?`, `meta?`, `tailLines`, `mode`, `render?` |

`meta` is the raw bag each tool fills. `data` is the same facts parsed, with a `kind` to switch on and only the fields the tool reported:

| `data.kind` | Tools | Fields |
|---|---|---|
| `read` | `read` | `path?`, `lines?` (a file), `entries?` and `total?` (a folder), `mime?`, `bytes?`, `files?` and `failed?` (a batch) |
| `glob`, `grep` | `glob`, `grep` | `pattern?`, `matches`; glob also `partial?` and `entries?` |
| `edit`, `write` | `edit`, `write` | `path?`, `replacements?` and `edits?`; `bytes?` and `created?` |
| `shell` | `shell` | `exitCode?`, `durationMs?`, `timedOut?`, `cancelled?`, `background?` |
| `web`, `search` | `webfetch`, `web_search` | `status?`, `contentType?`, `bytes?`, `finalUrl?`; `provider?`, `results?` |

| Action | Does |
|---|---|
| `toggle` | Fold or open the card, as clicking its fold row does |
| `page` | Next page of a `full` card |

A running card is not remembered between frames. The minimal view draws one-line tool rows instead of cards, so this slot is not called there. Saved-memory notes and submitted plans are not cards.

### approval

The box above the prompt while a request waits. Actions: none. The options are the terminal's block, placed with a `{options}` row; the safety rules above apply.

The block's look can be changed without drawing it: `api.view("approval", render, { optionColors: { element: "primary", muted: "#8892a4" } })` maps a theme role the block uses (`element`, `panel`, `muted`, `primary`, `text`) to another role or a `#hex` (at most 16). Rows, keys and clicks stay the terminal's, and a span whose new text colour would equal its background is left as drawn. The same option works on `question`.

| Input | Meaning or shape |
|---|---|
| `requestId`, `title`, `tool?`, `permission?`, `hint`, `plan` | Request data |
| `variant` | `panel`, or `inline` in the minimal view |
| `subject` | Text being approved |
| `detail` | Built-in rows, already wrapped: head, diff, reviewer verdict |
| `explain?` | Rows of `?` |
| `options` | `{ label, key, choice }` in order |
| `choice` | Highlighted index |
| `optionRows` | Rows of the terminal's option block |

### question

The built-in card stands where the prompt is; see [layout](layout.md#question-batches-and-todo-lists-b57). Actions: none.

| Input | Meaning or shape |
|---|---|
| `requestId`, `title`, `detail`, `multiple`, `choice`, `picked`, `optionRows` | Question data |
| `variant` | `single | batch` |
| `options` | `{ label, description? }` |
| `typing` | The reader is typing in the card's "Type your own answer" field |
| `questions` | `header`, `question`, `context?`, `options`, `multiple?`, `custom?`; a single question is a batch of one |
| `draft` | `tab`, `choice`, `answers`, `custom`, `editing`, `scroll` |

The answers and that field, plus the tabs for a batch, are the terminal's block. Place it with a `{options}` row. The terminal puts its cursor in the field.

### prompt.frame

The rules or box around the input. Input: `preset` (`box | top-bottom | minimal | ascii-box`), `border`, `lead`, `borders`. Actions: none.

Return `{ top, bottom, left?, right? }`:

- At most 3 rows above and below.
- Cells before and after each input row, at most a quarter of the width each.

The input row itself, its cursor and the status-in-border line stay the terminal's. This slot is not called in the minimal view's bare mode.

### prompt.body

The typed text in the input, read only. Input: `rows` (`{ text }` per row on screen, as the terminal wrapped them), `first` and `total` (where those rows are among all of them), `cursor` (`row` of `rows`, `col` in cells), `shell`. Actions: none.

Return one line per row whose text is exactly that row's text: a view restyles (colour a `/command`, mark a `@file`, dim a comment), it cannot change, drop or add a character; anything else is invalid output (a strike) and the built-in draws. Editing, the cursor, selection and the placeholder stay the terminal's: while text is selected or the prompt is empty the built-in draws.

### transcript

The transcript as a list of blocks. Input: `items`, the newest 400 blocks as `{ itemId, turnId, kind, status?, at?, title? }` (no text; `kind` is `user`, `assistant`, `reasoning`, `tool`, `compaction`, `status` or `artifact`). Actions: none.

Return a plan, `{ hide?, order?, before? }`:

- `hide`: item ids to leave out.
- `order`: item ids in the order to show them; ids it leaves out follow in their own order.
- `before`: item id to up to 3 rows of your own (a separator, a group heading) above that block, at most 100.

A block that is still running is never hidden or moved. What a block draws is not changed here; use its own slot. The plan is made again when a block joins or changes state, not on every streamed word.

### topbar

The session bar (one row). Input: `path`, `home?`, `branch?`, `hideProject`, `files?`, `title`, `diff?`, `context?`
(`tokens`, `limit`), `tick?`, `contextHover`, `contextStyle`, `navigation?`. The legacy `header.replace` slot keeps priority
for the whole header. Actions: none.

### sessions.sidebar

The left session list, `height` rows by 38 cells. Action: `open` with `arg` = a listed `sessionId`, switching to it like a click.

| Input | Meaning or shape |
|---|---|
| `sessions` | `sessionId`, `title`, `state`, `queued`, `updatedAt`, `archivedAt?`, `lifecycle?`, `parentId?`, `tool?`, `paused?`, `draft?` |
| `draft?` | `preview`, `chars`, `attachments`, `images`, `updatedAt` of the unsent draft; an untitled session with one reads `Draft · preview` |
| `current`, `selected?`, `focused`, `settledOpen?` | List state |
| `unread?` | Session ids with a reply finished since this terminal last showed them |
| `spinner?`, `blink?` | Activity tick's frame and on/off, present only while it runs |

### sidebar.top

The left list's top row of buttons (New chat, or the ones `sidebarButtons` lists): returning lines replaces the whole row. Input: `label` (its words, `sidebarNewChatLabel` or `New chat`), `style` (`button` or `row`, the profile's `sidebarNewChat`), `working` and `waiting` (the sessions that work, and that wait for you), `spinner`, `selected` (the keyboard is on the row) and `showWorking` (the profile keeps the live count), `active` (the sessions working or waiting) and `activeOnly` (whether the Active filter is on). One line of `width` cells. The whole row opens [Go to](sidebar.md#go-to); a span with the action `working` (no `arg`) marks the count and does the same. To add a button beside the built-in ones instead of drawing the row, use [`api.sidebarButton`](extensions-tui.md#add-a-sidebar-button). Return `undefined` to keep the built-in row. Only the list that holds the New chat row asks for it: the full list (all projects, bots, or an extension's sections).

### sidebar:&lt;id&gt;

A section an extension adds to the left list. Any `sidebar:<id>` (letters, digits, `_` and `-`, at most 32) is a slot: `api.view("sidebar:notes", render)`. Input: `sessionId` and `directory` of the open chat, `focused` (the list has the keyboard), `sessions` (the newest 50: `sessionId`, `title`, `state`, `updatedAt`) and the usual `width`, `height`, `theme`, `ascii`, `now`. Return lines (at most 40, fitted to the list's width) or `undefined` for no section. Its rows are plain text: they cannot be picked or clicked. Where it sits comes from `sidebarSections`: name it in the list (`projects,sidebar:notes`) to place and order it; while the list is empty a view's section follows the layout's own, and a layout of `scratch` shows none you did not name. A section named in the list is drawn only by the full list, which then takes the place of the classic one. The older `api.slot("sidebar:<id>")` (the right panel's `extension:<id>` widget) draws on the left too, but only where `sidebarSections` names it.

### notice

Three kinds share one slot. Return `undefined` for kinds you do not draw.

| Kind | Input and output |
|---|---|
| `kind: "toast"` | `variant`, `title?`, `message`; return equal-width rows that float at the top right |
| `kind: "limit"` | `view` (`state`, `provider?`, `message`, `resetsAt?`) and `chips` (`action`, `label`) |
| `kind: "queue"` | `previews`, `delivery`, `held`, `heldBy?` (`cancel`, `restart` or `interrupt`: what ended the last turn), `paused`, `mode?`, `shell`, `replies?` (`at`, `text`: the short answer to a waiting message) |

| Action | Does |
|---|---|
| `send` | Queue: send the queued message now |
| `resume`, `schedule`, `cancel`, `snooze`, `dismiss` | Limit bar: actions of `chips` |

For `kind: "toast"`, `inline: true` asks for the one-row form the inline live region uses: the message in the variant's color, `width` cells. A floating box does not fit there.

### footer

The row or rows under the prompt, at most 4. Actions: none.

| Input | Meaning or shape |
|---|---|
| `fast?` | `{ mark, applies }`; `model` no longer carries the mark |
| `segments?`, `detail?` | Placed footer segments of the first row and the full view's second row, each `{ id, spans, rank, compact? }` |
| Other fields | `leftItems?`, `rightItems?`, `separator?`, `agent?`, `agentColor?`, `model?`, `effort?`, `provider?`, `counters?`, `divider?`, `plainMarks?`, `permission?`, `permissionLabel?`, `profile?`, `pr?`, `loops`, `goal?`, `workflows?`, `notice?`, `connection?`, `shell?`, script segments, `extraRows` |

The legacy `footer.*` slots add to or replace the built-in row inside the built-in only.

### footer.quota

The `quota` segment of a footer row (`quota`, or `quota:<provider>` for one provider): the CODEX / CLAUDE windows. Input: `provider?` (set for `quota:<provider>`) and `windows` (`provider`, `window`, `usedPercent`, `leftPercent`, `resetsAt?`, `observedAt`, `ageMs`, `stale`). One row, no actions. Return a line to draw the segment, or `undefined` to keep the built-in bars; the segment still ranks, drops and takes its icon and colour like the built-in.

### home

The new-chat screen. The home's keyboard selection stays the terminal's; the legacy `welcome.replace` slot takes priority.

| Input | Meaning or shape |
|---|---|
| `sessions` | `id?`, `title`, `state`, `updatedAt`, `startedAt?`, `detail?` |
| `look` | The `/customize` home profile |
| Other fields | `screenHeight?`, `version?`, `root`, `bare`, `selectedId?`, `spinner`, `tip?`, `footer?` |

Action: `open` with `arg` = the `id` of a listed session. It switches to it like a click on the built-in Agent View row. An `arg` that names no listed session is invalid output.

### panel.galaxy

The galaxy card of the right panel (`orbit` widget, full tier). Input: `mode` (`session`, or `code` for the project's most connected files), `nodes` (`id`, `kind`, `label`, `target`, `activity`, `at?`, `parent?`, `line?`; at most 96), `edges` (pairs of node ids), `touches` (`from`, `to`, `at`, `tool?`), `selected` (index into `nodes`), `filter?`, `running`, `focused`. Return lines to draw the galaxy yourself (a list, a tree, a counter); `undefined` keeps the sphere. The card keeps its title and frame; the graph is copied only while a view of this slot is installed. The keys of the galaxy (`hjkl`, `tab`, `m`) stay the terminal's.

### pet

The pet in the corner above the prompt: Mend, or the sprite pack the user chose. Input: `phase` (`idle`, `running`, `thinking`, `waiting`, `failed`, `compacting`, `agents`, `review`, `sleeping`, `waving`, `jumping`), `state` (the foreground state), `working`, `kind` (`mend` or `sprite`: what draws when you return nothing) and `reduced` (reduced motion). The box is `width` 24 by `height` 12 at most. Return text lines to draw the pet yourself; `undefined` keeps Mend or the sprite pack, which keep working. A pet the user turned off stays off.

### panel.widget

One widget body of the right panel (`/panel`). Input: `widget` (the widget id: `agent`, `context`, `text`...), `options`,
`body` (the built-in's rows). Restyle `body` or draw your own; the panel keeps the title, frame and `maxRows`. Actions:
none.

### file.viewer

The [file viewer](file-viewer.md) shows the open file in the right slot (`variant: slot`) or as a full page on a narrow terminal (`page`). The terminal keeps the keyboard, reads and selection; the view only draws.

| Input | Meaning or shape |
|---|---|
| `path`, `name`, `language`, `size`, `lines`, `mime?`, `top` | File data |
| `kind` | `text`, `binary`, `special`, `large`, `directory`, `missing`, `loading`, `error` |
| `note?` | The one line a file that is not text gets |
| `rows` | Visible lines: `line`, `text`, highlighted `spans`, `mark?` = `added` / `modified` / `deleted` from Git, `selected`, `hit`, `pending?` |
| `selection?`, `search?`, `focused`, `notice?`, `redacted` | Viewer state |
| `panel` | The right panel exists in the same slot |
| `options` | `lineNumbers`, `wrap` as resolved for this file, `left`, `prose?` for Markdown and text, which wrap at spaces |
| `openLink?` | Editor link for the file; the built-in header does not attach it to `o open`, which would let a terminal underline the hint |
| `keys?` | `focus`, `switch`, `close`: hint keys as the user has them bound and labelled, `opt+}` or `ctrl+x }` |
| For a `directory` | `entries` (`name`, `kind` = `up` / `dir` / `file` / `link` / `other`, `size?`), `cursor`, `entriesTotal` |

A key that is not bound is absent. Leave its hint out; never write a key by hand.

| Action | Argument and behavior |
|---|---|
| `close`, `open`, `ask`, `copy` | No `arg` |
| `switch` | No `arg`; only while `panel` |
| `line` | `arg` = a line number among `rows`; a press selects it, a drag extends |
| `entry` | `arg` = an index of `entries`; a press enters the folder or opens the file |

### slash.menu

The slash command menu. Input: `catalog`, `query`, `selection`, `group`, `groups`, `suggested?`, `items`, `layout`. See
[the menu contract](customize.md#replacing-the-slash-menu-view). Actions: `select` with `arg` = index in `items`. Keyboard
navigation always works.

### tool.row, compaction.card, turn.status

The transcript rows that are not message or tool cards. All three are blocks: they are laid out once when they finish and
cached, and have no clickable regions (actions: none). Return `undefined` for a variant you do not draw.

#### Tool rows

`tool.row` is a tool call drawn as a row, not a card.

| `variant` | Input and meaning |
|---|---|
| `minimal` | Minimal view's one-line row: `title`, `status`, `run` = how many successful tools this row stands for, `folded` = a later row already stands for it, `reason` = last line of a failure |
| `memory` | Saved-memory note: `text`, `hint` = muted `/memory undo` at the row's right edge, `detail` = whole memory text, `open` = reader opened it |
| `orientation` | Engine's injected code map folded to one row: `text`, `hint`; open, it draws as a `tool.card`, which `codeMapCard` makes the default in the full view |
| `plan` | Submitted plan; `text` is Markdown |
| `images` | Image line under a tool that made pictures: `images`, `where` |

#### Compaction cards

`compaction.card` is the card of a turn that packed the conversation.

| Input | Meaning or shape |
|---|---|
| `idle?` | Ran while idle, before the prompt cache expired |
| `cachedPrefix?` | Summary request repeated the session's last request |
| `expanded` | Reader opened it |
| `shift?` | `before` and `after` context tokens and the `limit?` the session packs at; absent until both are known |
| `summaryRows` | Summary already rendered as Markdown rows |
| Other fields | `state`, `reason`, `summary`, `followUp`, `method?`, `tailTurns?`, `tailTokens?`, `fallbackReason?`, resolved `style`/`presentation`, `progress`, `scratchpad` |

#### Turn status

`turn.status` draws the rows between turns.

| `variant` | Input and meaning |
|---|---|
| `end` | Outcome with `end { outcome, input, output, reasoning?, ms?, reason?, error? }`, drawn as the status line or error box |
| `goal` | `goal` |
| `limit` | `limit` |
| `note` | `note`, a cache note |
| `undone` | `undone` = messages removed by a rewind |
| `checkpoint` | Checkpoint |

`meta` is the profile's message-meta level; `mode` is the presentation mode. `at` is when the row was made, or when the turn ended for a turn end.

`time` is that time formatted, or `""` while `timestamps` is `off`. With timestamps on, the built-in ends the meta line with `done 5:25 PM`.

An `end` also has:

| Input | Meaning |
|---|---|
| `timestamps` | `bottom`, `top` or `off` |
| `textColumn` | Where the answer's text starts |
| `running { shells, agents }` | On the latest turn while `timestamps` is `bottom` |

With `meta: off`, the built-in draws its closing line (`took 2m 14s · ended 2:04 PM · 1 shell still running`) from these. A message's own `time` is set only with `timestamps: top`.

### page, overlay, bar (the envelope slots)

These three wrap everything on screen that is not a transcript block or one of the slots above. The model is only built while a custom view exists.

The terminal draws the built-in first and hands its rows to the view: `body` for a page, `rows` for the others. Return them restyled, reordered, framed or replaced, or `undefined` to keep them.

#### Full-screen pages

Every full-screen page goes through the one `page` shape.

| Input | Meaning or shape |
|---|---|
| `page` | ID: `settings`, `customize`, `usage`, `sessions`, `agents`, `memory`, `model`, `mcps`, `permissions`, `workflows`, `loops`, `changes`, `help`, `intro`, `setup`, `theme`... all terminal pages; see `PAGE_TITLES` in `apps/cli/src/view/page-views.ts` |
| `title` | Page title |
| `hints?` | Built-in's `esc ...` hint line |
| `selected?` | Row the built-in highlighted, read from what it drew |
| `scroll?` | Scroll offset for pages that keep one: `help` |
| `body` | Built-in page rows, at most `height` |
| `status` | Status rows the terminal appends under every page |

Selection, scroll, typing and every key stay the terminal's. The view only draws, so it cannot trap the user.

A page always shows how to leave it. If returned rows contain no `esc` hint, the terminal adds `esc back`, replacing the last row only when the page is full.

Actions: none. Pages have no mouse regions; the terminal ignores the mouse on pages.

The shape does **not** give you a per-page typed model, such as settings rows as `{label, value}` or usage tabs as a list. The page modules own their layout.

`body` carries the drawn rows; `selected`/`hints` are read from them. To get a page's data, a view can match on `page` and parse `body`.

A typed model per page needs that page's state split from its renderer and is not done. `/status` has one (`page.status`, below): its view draws the body, then `page` wraps it.

#### Overlays

`overlay` covers:

- The command palette.
- Theme and model pickers opened as palettes.
- Floating cards: fetch, rewind, goal and return prompts, and the quick model switch `/model` opens over the chat (`variant: "card"` with `title: "Model"`).

Input: `variant` (`palette`, `picker` or `card`), `title`, `query`, `selected`, `matches` and the built-in card as `rows`.

A custom palette is drawn from the top left. Typing, selection and running an item stay the terminal's. Cards keep their place.

#### Bars

`bar` covers rows around the prompt that are not a card:

| `variant` | Row |
|---|---|
| `working` | Working row |
| `find`, `search`, `attachments`, `ide`, `voice`, `vim`, `daemon`, `shortcuts` | Corresponding prompt rows |
| `mention` | The `@` popup |
| `agents` | Live sub-agents strip |

A bar is drawn only while the terminal shows it. The view restyles its rows; it cannot make one appear.

#### Setup and tutorial pages

The first-run screen and `/tutorial` are pages like the rest. Their rows reach a custom `page` view as `body`; see [setup](setup.md).

| Page or part | Implementation |
|---|---|
| First-run `setup` | `onboarding-page.ts` |
| Import picker inside it | `onboarding-import.ts` |
| Previews | `onboarding-sample.ts` |
| `tutorial` | `tutorial-page.ts` |

Their previews are not mock-ups:

- The chat preview replays a transcript through the real `createTranscript`.
- The approval preview uses the real `renderApprovalPanel`.
- The tutorial's practice chat is the real terminal app drawing into the page's rectangle.

Inside the practice chat no extension or custom view is loaded, so it shows the built-in look.

### Typed page models (`page` slot)

The `page` slot's input carries `data` for the pages that have a typed model: `sessions` (items with id, title, directory, state, current and
selected), `loops`, `workflows` (runs and saved names), `changes` (files with status and line counts), `model-picker` (models, favorites),
`customize` and `settings` (every group, part and row by id) and `help` (the keys and commands sections). Switch on `data.kind`. A list is cut
to 200 entries and `omitted` counts the rest; selection, scroll and keys stay the terminal's. The model is built only while a `page` view exists.

### page.status (pages)

A page slot returns the whole page body (`height` rows). `page.status` is wired: the `/status` page draws through it
(`connected`, `session`, `info`, `models`, `mcps`, `extensions`, `storage`, `scroll`...); its keys (scroll, refresh,
back) stay the terminal's.

## What is not a slot, and why

Everything that draws in `apps/cli/src/view` is either a slot above or listed here. `test/views-coverage.test.ts` scans
that folder for draw entry points (`render*`, `*Row(s)`, `*Line(s)`, `draw*`) and **fails** when a file is neither
registered against a slot nor on the allowlist with a reason, so new UI cannot bypass the contract. Not slots:

- **The prompt editor** (`editor.ts`) and the **tasks and scratchpad dock** (`dock.ts`), and the **live compaction panel**
  (`compaction-live.ts`) hold editable text with a cursor and click geometry the terminal measures from the rows it draws.
  Their chrome is `prompt.frame`, `bar` and `compaction.card`; the text areas themselves are not replaceable.
- **Mermaid and diagrams**: a diagram inside an answer is part of the `message.assistant` body (`body` has its rows); the
  diagram viewer page (`/diagram`) is a `page`.
- **Helpers with no pixels of their own**: box drawing, row layout, hyperlink post-processing and overlay compositing.
- **Headless output**: the `/loop` monitor of the automation mode prints to stdout.
- **Unused**: the old slash and `@` suggestion renderers; the menu and popup draw through `slash.menu` and `bar`.
- **Typed per-page models** (see `page` above) are not provided.

## Example: a compact `read` card

Draws `read` calls as one line; every other tool keeps the built-in card. Save as `<data dir>/extensions/compact-read.ts`.

<!-- example: compact-read -->
```ts
export default {
  name: "compact-read",
  tui(api) {
    api.view("tool.card", (card) => {
      if (card.kind !== "read") return undefined
      const lines = card.counts.lines ?? card.output?.length ?? 0
      const mark = card.ascii ? "-" : "◇"
      return [[
        { text: `  ${mark} read `, fg: card.status === "error" ? "error" : "muted" },
        { text: card.detail, fg: "text" },
        { text: ` · ${lines} line${lines === 1 ? "" : "s"}`, fg: "muted", dim: true },
        ...(card.status === "running" ? [{ text: " ...", fg: "warning" }] : []),
      ]]
    })
  },
}
```

## Example: a restyled assistant message

Keeps the built-in Markdown (code blocks, lists, links) and puts it behind a rail with a small header. `body` is already
laid out 4 cells narrower than `width`, so the rail fits. Save as `<data dir>/extensions/rail-assistant.ts`.

<!-- example: rail-assistant -->
```ts
export default {
  name: "rail-assistant",
  tui(api) {
    api.view("message.assistant", (message) => {
      const rail = { text: message.ascii ? "| " : "┃ ", fg: "primary" }
      return [
        [{ ...rail, text: `${rail.text}assistant`, bold: true }, ...(message.time ? [{ text: `  ${message.time}`, fg: "muted" }] : [])],
        ...message.body.map((row) => [rail, ...row]),
      ]
    })
  },
}
```

## Example: your own text under each answer

Adds a muted line under every answer with when it was sent and how long it is, and leaves the built-in message as it was:
`builtin` holds its rows. `at` is known even while timestamps are off, so this line does not depend on that setting. Save as
`<data dir>/extensions/message-footer.ts`.

<!-- example: message-footer -->
```ts
export default {
  name: "message-footer",
  tui(api) {
    api.view("message.assistant", (message) => {
      if (!message.builtin) return undefined
      const sent = message.at ? new Date(message.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "now"
      const words = message.text.split(/\s+/).filter(Boolean).length
      return [...message.builtin, [{ text: `  sent ${sent} · ${words} words`, fg: "muted", dim: true }]]
    })
  },
}
```

## Where the pieces are

| File | Holds |
|---|---|
| `packages/extension-api/src/views.ts` | Input and output types, `VIEW_SLOTS` (every slot with its action set and row cap), budget and strike limit |
| `apps/cli/src/view/views.ts`, `view-builtins.ts` | Host and built-in table |
| `apps/cli/src/extensions/views.ts` | Registry: breaker, budget, validation, memo |
| `apps/cli/src/view/view-safety.ts` | Safety rules |

| Test | Checks |
|---|---|
| `apps/cli/test/views-golden.test.ts` | Default look is unchanged through the contract |
| `views-custom.test.ts` | Custom views |
| `views-manage.test.ts` | View management |
| `views-docs.test.ts` | The two examples above run as written |
