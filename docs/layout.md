# Terminal layout: breakpoints, sidebar, dock, long transcripts

Use this guide to choose how the chat, images, sidebars and dock fit your terminal, and to navigate long transcripts. Open `/customize` to change the layout controls described below.

## Inline images

1. Open `/customize` → `images`.
2. Press left/right or enter to cycle `auto` (default), `kitty`, `iterm2`, `sixel`, `off`. Changes apply immediately.

The terminal-local `images` field is saved in `<dataDir>/tui/profile.json`.

| Terminal / evidence in `auto` | Backend |
|---|---|
| Kitty (`KITTY_WINDOW_ID`, `TERM` containing `kitty`, or `TERM_PROGRAM=kitty`), Ghostty | Kitty graphics |
| iTerm2 (`TERM_PROGRAM=iTerm.app`), WezTerm | iTerm2 inline PNG |
| An already available primary device-attributes reply with attribute `4` | Sixel |
| Unknown terminal, tmux/screen/tuios, SSH | Half-block pet fallback |

### Protocol overrides and multiplexers

Sixel requires an explicit selection in the CLI unless a host supplies an existing DA1 reply through `imageAnswers`. Forced protocols bypass environment detection, SSH and color-depth guards.

tmux, screen and tuios (`TERM_PROGRAM=TUIOS` or `TUIOS_ENV`) stay disabled for every protocol, even an explicit profile mode. Only an explicit mode shows `images disabled in tmux` (or `screen`, `tuios`) once; on `auto` the fallback is silent.

A multiplexer did not draw the picture, so a forced mode left a blank band of reserved rows under a message with an image.

| Override | Effect |
|---|---|
| `MENDCODE_PET_IMAGES=0` | Vetoes auto images |
| `=1` | Forces auto to Kitty, or keeps the profile's explicit mode, even inside tmux, screen, tuios or over SSH |
| Otherwise | The profile's explicit mode wins, except inside a multiplexer |

Kitty keeps its existing truecolor guard in auto mode. iTerm2 and sixel do not require truecolor text support.

### Animation and sizing

Kitty pets remain animated. iTerm2 and sixel use the first frame of each state (idle, working, waiting, review, etc.) to avoid repeated full-image transfers.

Unchanged images are not resent; text writes under an inline image redraw it. Moving, resizing, replacing or removing an inline image overwrites its old rows and restores their text before placement.

Encoded payloads are cached by content and cell size, up to 64 unused/active cached frames, like Kitty.

Sixel uses a fixed RGB332 palette (up to 256 colors); alpha below 128 is transparent. All backends share integer nearest-neighbour sizing and transparent letterboxing. The native atlas cell is retained across states, so a greeting cannot change the source canvas dimensions.

- If 1× fits, only integer enlargement is allowed.
- Otherwise the smallest common integer divisor that fits both dimensions is used, with no color averaging.
- A frame with no exact fit has no raster preview.
- Half blocks use one pixel per column and two per row, with exact RGB colors.

Chat reserves 16×8 graphics cells, or 24×13 half-block cells. It hides a pet when that box cannot fit above the prompt.

Otherwise the pet stays put while the transcript scrolls. A row reaching its cells ends in an ellipsis before it, and the jump pill stops to its left.

### Cell geometry and formats

Before the first graphic placement, a real TTY requests CSI 16/14/18 t. A direct cell report wins over window pixels divided by text-area cells. Replies are consumed before key parsing, including split replies.

After 150 ms, a terminal without a valid reply uses the documented 8×16 default. Geometry is frozen for the graphics session, so a delayed reply cannot produce an intermediate resize.

Host-provided `imageAnswers.cellPixels` (including ioctl-derived values) or `MENDCODE_CELL_PIXELS=10x20` bypass queries. Non-TTY harnesses use the default immediately.

Kitty uploads are transmit-only and the first placement already names the final cell box. iTerm2 receives a pre-sized PNG, and sixel the same raster.

Formats: [Kitty graphics](https://sw.kovidgoyal.net/kitty/graphics-protocol/),
[iTerm2 OSC 1337](https://iterm2.com/documentation-images.html) and
[xterm sixel / DA1](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-Sixel-Graphics).

Currently only pets produce graphical placements. Generated-image cards still show the image count and saved path;
pasted images remain attachment labels. `off` disables graphics and keeps the half-block pet fallback.

## Images in the transcript

With a graphics protocol active (above), the session's images are drawn in the transcript. These include pasted or attached images in your messages and images tools return: a read image, screenshot or generated image.

The card keeps its `■ N images` line. The picture takes rows under it, at most 72 columns by 16 rows, keeping its shape and never enlarged past its pixels.

A generated image takes the box its wait canvas held instead ([web and image tools](tools-web.md#while-an-image-is-generated)). `transcriptImages` (`/customize` > Chat > Transcript images, default on) turns transcript pictures off.

`images off` and remote clients never draw them either. Inline mode (`--no-alt-screen`) keeps the text cards. No picture is drawn while a palette, card or toast covers the chat.

### Loading and clipping

The client requests images for on-screen blocks with `attachment.read`: a session, hash and offset, in chunks of 96 KB. It reads only blobs that session's events reference, never a path. This is local clients only and not in the read-only set. The daemon keeps a blob between its chunks (up to three being read at once), so a picture is read from disk once.

A picture's size comes from its header in the first chunk, so its rows are reserved at once. Only a picture placed on screen is decoded, and only at the pixels of its cells. That work runs in a helper process (`__image-host`, the binary itself) with every JIT tier on, beside the terminal, so keys and frames never wait for it; it starts with the first picture and stops after 5 idle seconds. If it cannot run, the terminal decodes in its own process, in slices.

| Decode limit | Value |
|---|---|
| Per image | Up to 8 MB |
| Formats | PNG, WebP, JPEG (baseline), GIF (first frame) |
| Longest side retained | At most 1280 px, before scaling to the cells |
| Pictures kept at their cells' size | 32 |

A progressive JPEG, oversized or broken file, or failed read leaves the text card unchanged; one found broken only when it is decoded gives its rows back.

A picture partly scrolled out of view keeps its on-screen rows, cut at the edge. Rows under the pet or a label at the screen's edge are cut the same way.

## Links

Ctrl or cmd click opens transcript URLs and file paths in terminals that support OSC 8 hyperlinks. Other terminals show the text. `hyperlinks` defaults on; `MENDCODE_HYPERLINKS=0` or `TERM=dumb|linux` never send them.

A URL in message markdown (`[label](url)`, `<url>`, a bare address) links to `http`/`https` only. When layout cuts a URL across rows, both rows point at the whole address.

Paths such as `src/config/load.ts:42:7`, `./README.md`, `~/notes/todo.md` or `/etc/hosts` are linked by appearance, without touching the disk. The editor opens the path or reports it missing. A word without a slash, a date or `and/or` is not a path.

### Choose a file opener

Set `fileOpener` in `/customize` > Input & keys > File opener:

| Value | Target |
|---|---|
| `file` (default) | System handler, no line number |
| `vscode`, `vscode-insiders`, `cursor`, `windsurf`, `zed` | `scheme://file/abs/path:line:col` |
| `idea` | `idea://open?file=…&line=…` |
| `none` | Addresses only |

Targets are printable ASCII, at most 2048 characters, with a fixed list of schemes. Message text never carries escape sequences; only the span's own link is written.

### Links to this machine's own ports

A link to `localhost`, `127.0.0.1`, `[::1]` or `0.0.0.0` with a port, in a chat that runs on this machine, is checked once when it is on screen: a connection to that port that nothing answers within 300 ms shows the link muted, with "(not responding)" after it when its row has room. The answer is kept for about 10 seconds; the link is checked again only when it is drawn after that, never in the background, and nothing is checked while no such link is on screen. Clicking it still opens it. In a chat that runs on another machine the same links are that machine's ports and are not checked here; see [ports of a hub chat](sync.md#ports-of-a-hub-chat).

### Plain clicks and dragging

While MendCode reads the mouse, the terminal never sees a click. MendCode opens a plain-clicked web address in the default browser itself; dragging over it still selects.

`url.open` is http/https only and local clients only. It uses macOS `open`, Windows `explorer.exe` or Linux `xdg-open`.

With the [file viewer](file-viewer.md) (`pathClick`, on from balanced), a plain click on a path opens MendCode's own right slot instead. `pathClick: editor` keeps the editor-opening behaviour. Ctrl or cmd click always reaches the terminal's link.

## Breakpoints

The terminal uses these shared width classes:

| Class | Columns | Used for |
|---|---|---|
| compact | under 70 | the footer drops the quota bar and its reset |
| normal | 70 to 109 | pages stack their detail under the list |
| wide | 110 to 149 | pages put detail beside the list; chat shows left project sessions (`auto`) |
| xl | 150 and up | larger grids; chat keeps the left session list |

Sessions, setup, changes, loops, workflows, memory, profiles, MCP servers, tools and help use the wide breakpoint. They used to switch at 120 columns; workflows used 120 inner columns, or 122 terminal columns.

The spec says 110, so terminals of 110 to 119 columns now get side-by-side layout. Three places keep their own non-spec thresholds: status and memory-graph pages switch at 100, and the pet needs 80 (`PET_MIN_WIDTH`, kept in the same module).

### Shared breakpoint API

`apps/cli/src/ui/breakpoints.ts` is the shared module. Pages ask `isWide(width)` (or `isCompact`, `isXl`) instead of carrying their own `WIDE_WIDTH`.

Terminal extensions get the same class as `ctx.breakpoint` and the terminal's size as `ctx.screen` in every slot, page and modal renderer ([extensions](extensions-tui.md#slots)).

## Panel dashboards

Below 70 terminal columns, grid panels stack as title + rule. Medium grids reflow to two columns. Right-sidebar widgets use the same dense border-title panels, without blank spacer rows between widgets.

Usage uses the dashboard described in [usage.md](usage.md). Context, storage, agents, status, extensions, providers, connect, secrets, timeline, model and settings use panel grids on wide terminals.

Compact flows and page actions remain the same. Existing master/detail pages and the full-screen diagram canvas retain their established layouts.

`view/deck.ts` owns `boxPanel` and the weighted `panelGrid`: accent titles on single-line borders, no extra vertical padding, independently windowed bodies and exact cell widths.

## Sidebar

The session list sits on the left by default; choose the right in `/customize`. It uses 38 columns plus a one-column gap, from the top row to the bottom of chat. A 160-column terminal gives chat 121 columns.

The declarative [right sidebar](sidebar.md) is empty and hidden by default. It takes 48 cells from 110 columns and 56 from 150. When open, it hides the left list below 150 so medium terminals keep one side column.

Below 110, the right sidebar hides, or becomes a bottom sheet above the prompt with `panelNarrow: sheet`. `/btw` is a card in the prompt's place at any width.

### Show or hide the session list

| Mode | Shows when |
|---|---|
| `auto` (default) | width of 110 or more (chat keeps at least 71 columns) |
| `always` (legacy) | same as `auto` |
| `hidden` | never |

The minimal view and an empty session (the home screen) never show the list. Its terminal setting is `sidebar` in `<dataDir>/tui/profile.json`, like the rest of `/customize`.

| Command or key | Does |
|---|---|
| `/sidebar auto|always|hidden` | Set the mode |
| `/sidebar`, `ctrl+x b` (bindable as `sidebar.toggle`) | Hide a visible list; bring a hidden one back as `auto` |

Under 110 columns, toggling says there is no room and changes nothing. Existing `auto` profiles now mean left sessions on wide terminals, with no file rewrite.

### Read session state

Sessions are filtered to the current project, newest first, one row each: a state symbol, the title (cut with `…`), then
on the right edge its age (`now`, `4m`, `3h`, `2d`), `↳N` for N child sessions and `#412` for a linked PR (green open,
primary merged, muted closed). The symbols, most urgent first:

| Symbol | Colour role | Means |
|---|---|---|
| `?` | warning | waiting for your approval (blinks while the activity tick runs) |
| spinner | primary | running: generating, a tool, compacting |
| `✗` | error | the last turn failed |
| `●` | success | unread: a reply finished since this terminal last showed the session |
| `…` | muted | queued or paused (`~` with ASCII glyphs) |
| `·` | muted | idle (`.` with ASCII glyphs) |
| `◇` | muted | tucked away |

Only running and approval rows move. While the open chat works they move on its tick (8 a second); while only other sessions work they move on a slower one (2 a second), since each tick redraws the screen. A list with nothing working draws no frames by itself. The header counts what works and what waits (`Sessions ⠹2 ?1`).

Unread is kept in memory only. A session counts as seen when the list first draws it and while it is open, so a fresh start has nothing unread and nothing is written.

### Navigate the list

Groups are Pinned, Today and Earlier, with dim headings and a blank row between them. One `◇ Tucked away · N` row folds the sessions [tucked away or left for later](sidebar.md#tuck-away-and-later) and shows their most urgent symbol. `▌` in the margin marks the current session.

| Key or click | Does |
|---|---|
| Left from an empty prompt; Right for a right list | Focus the list |
| Up/Down | Select; the row gets selection fill, a `›` mark and one muted detail line: tool in flight, queue, draft, children, PR |
| Enter | Switch session |
| Enter or arrow away from the prompt on Tucked away | Fold or unfold those sessions |
| `x`, `l`, `u` | Tuck the session away (or bring it back), leave it for later, undo the last one |
| Arrow toward the prompt or Esc | Return to the prompt |
| Click a session | Switch immediately |
| Click Tucked away | Fold it |

Long lists keep the selection visible and count omitted rows (`↓ 5 more`). Live `session.activity` updates the list even while chat is open. Prompts, popups, pets and toasts stay in the chat column.

## Chat chrome

Messages default to a quiet `›` user row on a subtle tint and a `•` assistant marker. Preview role icons, labels, leads and user tint in `/customize`; `classic` restores the previous headers.

Completion metadata is off by default; `compact` or `full` shows it once per turn. One blank row separates turns, including those containing tools.

### Footer placement

Balanced and full share one footer outside the prompt, read left to right in groups (see [Footer by tier](#footer-by-tier)):
who answers and how, what runs, then the placed segments. Quota and today are opt-in in `/customize` for balanced. Script status
and extension `footer.*` slots share that row. `footerRows` (or `/footer preset rows`) make it any number of rows, up to 12 and a quarter of the terminal
height ([customize.md](customize.md#footer-rows)). Explicit script `rows` expand it up to four rows, reserving height outside every prompt preset;
left/right rows align independently and clip by cell width. Legacy output stays one row. See [customize.md](customize.md).
Legacy footer context is ignored: Context bar (`top|off`, `bar|percent|both`) is the only context control.

### Comments beside the prompt

Pending comments on an answer ([editor.md](editor.md#comments-on-an-answer)) add rows beside the prompt. The reply bar and chip row (or list) sit directly above it; `commentChips: below` puts chips under it.

A comment being typed tints the prompt's top rule and adds one row under it. Margin marks (`1┃`) occupy the transcript's first two columns on rows of a commented passage.

With no comments, none of this takes a row or costs a frame. Transcript rows are drawn over, never changed; mouse selection still reads the text as laid out.

### Context and forecast

Hover over the topbar's context bar to replace it in place with `used / limit`, as in v1. Clicking keeps that inline detail; `/context` opens the full page.

`/context` also shows what the tool definitions cost: every tool schema the request carries (chars / 4, grouped by owner: built-in, `mcp:<server>`, `extension:<name>`) against the calls since the last compaction. Owners never called are marked, with a hint when a big one was never called.

A tool a tier turned off is not offered, costs nothing and is not listed.
The `forecast` footer segment (`~9 turns to compact`, from the context at the end of the last turns; shown after three turns of
growth and hidden when the context is flat, was just compacted or is over 99 turns away) follows the tier: on in balanced and
full, off in minimalist and with no tier; `/footer +forecast` places it anywhere and `/tier forecast off` removes it.
### Mouse and command navigation

The terminal enables mouse motion reports unless `MENDCODE_MOUSE=0`; one that reports only presses or drags (Termux on a phone) sends those. Tab on a slash suggestion only completes its text, with a trailing space for commands accepting arguments. Enter runs the command.

Command notices clear on navigation. `/diagram` with no diagram uses a transient toast.

### Frame evidence

`bun scripts/render-frames.ts <directory> [100x30 180x50 ...]` writes plain-text home, chat, chat-wide and chat-btw-tab
frames through the fake app harness, using temporary data directories and no provider. UI-1 evidence is in
`.agents/runs/frames/ui-1/`. Add `--ui-3` to render pet/mascot frames at the same sizes and write Greenie RGBA PNG probes,
`pixels.json` sizing metadata and `fonts.txt`. It reads Greenie from `UI3_PET_ROOT` or `~/.codex/pets`, copying sources
to a temporary directory; caches and profiles never touch real data. Standalone probes:
`bun scripts/pet-probes.ts <output-dir> <greenie-dir>`.

### Footer by tier

The row under the prompt follows the view the tier sets (`/tier`); `/footer` replaces the segment list, `/footer reset` returns to the
view's own. Every footer segment declares where it shows (`FOOTER_SEGMENT_TIER` in `packages/protocol/src/constants.ts`): drawn by the
row itself under its own switch, placed from balanced, placed from full, opt-in, or never there because another part of the screen
shows it (the state in the working row, the context in the top bar, notices over the prompt).

| View | Row under the prompt |
|---|---|
| minimal | none; the blank last row says plan mode or an agent you chose, and nothing in the normal state (`footerRows` or an extension slot still draw their own rows) |
| balanced and full, by default | the `clean` footer pack: `~/Code/app · main` then `GPT-6-Luna · high · ◔ 24%` on the right, the rest only when it matters ([customize.md](customize.md#footer-packs)); a footer you made is drawn as written instead |
| balanced, `footerPack: off` | `GPT-6-Luna · high · fast · native │ ↻ 1 loop │ ~12 turns to compact`: plan mode or an agent you chose by name (`Plan`), a permission other than ask, model, reasoning effort (`showEffort`), `fast` (`fast n/a` when `/fast` never reaches the model), engine; then the goal, loops and workflows; then each placed segment (`forecast` by default) |
| full, `footerPack: off` | the `line` preset, while you never chose rows or a `/footer` list: one row, `~/Code/app · GPT-6-Luna · high:JEV · cache 85% · codex 7d ███████░ 92% left resets 5d9h · claude 7d ███░░░░░ 39% left resets 1d23h · GRAPH 2,594 files · indexed` (the context is the top bar's; `/footer preset rows` is the five-row layout, see below) |

- Groups are split by a muted ` │ ` (` | ` in ASCII chrome); the items of a group by the separator (`statusSeparator`, ` · `). Only
  explicit right-hand content keeps the right edge: hints, `statusRight`, script and extension right slots, connection trouble.
- When a row does not fit, a segment with a narrower form takes it first (quota windows without bars and reset, the graph's files
  alone), the lowest-ranked first; then parts give way in rank order: segments, extension and script items, profile and PR, the
  engine, the effort, fast, the loops, the goal, the model. Plan mode or the agent's name and a permission that acts without asking
  never give way (at worst they are cut with `…`). A compacted segment gets its whole form back when it fits again.
- Full's default is the `line` preset (`FOOTER_PRESETS.line`, one row) with its quota look (`quotaView: left`, `quotaColor: accent`,
  unless the profile already holds another value). It applies only in the full view and only while `footerRows` is empty, `/footer`
  placed no list and `footerDefaultRows` is on; `footerRows`, a `/footer` list, `/footer preset classic` (also `/footer rows 0`, and the
  `classic` stop of the `/customize` preset row) or `/footer reset` back to the default decide otherwise.

  An item with nothing to say is
  not drawn: a provider with no quota reading (no Codex or no Claude login), the code graph before the daemon pushed this folder's
  status (it never asks for the saved tokens, which a placed `codegraph` asks once per model call), and the cache share until the
  second call (the first is always cold). The row does not repeat the context, which the top bar's Context bar shows.

  When it does
  not fit, the quota windows give up their bars first, then the code graph, the effort, the cache share and the quotas give way in
  that order.

  Your own rows are drawn as written, cut to a quarter of the terminal's height from the bottom. Pages (`/usage`,
  `/profiles`) do not carry the rows.

  `/footer preset rows` is the earlier default, five rows (directory and tagline, model and
  context, the Codex quota, the Claude quota, the code graph); `/footer preset classic` the balanced row with agent, `fast`, loops
  and the forecast, plus a second row of graph, cache and quota.
- Screen-reader mode: one separator everywhere, counts as words (`1 loop`, not `↻ 1 loop`) and quota figures without bars. ASCII
  glyphs: `|` between groups and no marks before counts. Nothing in the footer moves, so reduced motion changes nothing here.
- `showEffort` is on by default and `/tier balanced|full` turns it on; a profile saved before keeps its own value (Customize > Prompt &
  footer > Reasoning effort).

### Cache countdown

Place `warm` with `/footer +warm` or a `footerRows` row to see how long the prompt cache of the session's last call has left. Feature `cache_countdown` belongs to full tier and is off until placed.

| Display | Meaning |
|---|---|
| `cache 12m` | Time left; amber under two minutes |
| `· packs in 11m` | [compaction while idle](compaction.md) is scheduled first |
| `cache cold · next sends 161K` | Cache expired |

The lifetime is the one idle compaction uses: `cacheLifetimeMinutes`, otherwise the documented one, including the call's own `1h`. Nobody states ChatGPT's lifetime, so it reads `~12m`.

Nothing shows for a provider with no stated lifetime, context under 20K tokens, a running turn or a session another engine packs (Claude Code, Codex, ACP).

It asks the daemon once per call, after the turn (`context.recent`), and redraws every 15 seconds only while visible. Outside full, it draws nothing unless `/tier cache_countdown on`.

See the Waste tab of `/usage` for where expiry costs ([usage](usage.md#waste)).

## The dock (`ctrl+t`)

Press `ctrl+t` for ten bordered rows above the working row, with padding inside and a blank row above the prompt. The dock belongs to balanced/full; minimalist gains no chrome.

| Panel | Visibility |
|---|---|
| Todos | Can give way when empty |
| Questions | Only with pending approvals or questions, marked `!` and `?` |
| Subagents | Only while nonempty |
| Jobs | Nonempty and `dockJobs: true` (Top & side > Dock jobs in `/customize`); off by default in every tier |
| Scratchpad | Can be focused even when empty |
| Info | Stays unless focused Scratchpad needs the whole width |

When width cannot hold the panels, an empty Todos panel gives way first, then Scratchpad, Jobs, Subagents, Todos and Questions. On short terminals, a multiline prompt scrolls around its cursor to reserve the tray and footer.

### Todos and jobs

- **Todos** wraps task text with a hanging indent under its marker, using the extra width left by hidden panels. Current tasks come first, then pending, then completed/cancelled; completed text is muted. The five body rows stay capped, with `+N more` counting items not fully shown (including an oversized first item's remaining text). Full text remains in the transcript and sidebar Todos card.
- **Jobs** shows the session's background shell tasks (`background.list`, asked at startup, when the dock opens, on session
  activity and after turns): running ones first with their elapsed time, finished ones with `exit N` or `killed`.
  The footer counts running jobs across sessions. Use `/ps` to inspect or stop background work even with the dock panel off.
### Edit the scratchpad

The Scratchpad is a per-project note excluded from model history. It is persisted by `scratchpad.get/set` in the daemon's data directory: `scratchpads/<sha256 canonical project path>.txt`, at most 8,000 characters.

1. Use `/scratch`, `ctrl+x s` or click the Scratchpad panel to focus its own prompt-editor instance inside the tray. Editing needs balanced/full view and at least 18 rows.
2. Edit with arrows, Home/End, word motion, selection, undo and multiline paste. Enter inserts a newline. Changes autosave after 500 ms.
3. Press Esc to return to the unchanged prompt and flush pending changes.

A long note scrolls around the real cursor with a mini scrollbar. Ctrl+T opens padded bordered widgets with a blank row above the prompt.

**Left out.** Extension-provided dock widgets: extensions stay on their slots (`prompt.above` and the others); the dock
has no slot of its own.

## The visible plan

Feature `visible_plan` controls the tool's listing and guidance, not a progress row. It is on in balanced and full, and without a tier; `/tier visible_plan off` turns it off.

No current-task row is drawn above working status in any tier or density. The Todos dock (`ctrl+t`), transcript todo card and sidebar Todos card retain the list. `/activity` controls working status, not tasks.

### Guidance to the model

What the model is told: `todo` is listed in every request of balanced and full (feature `plan_tools` still keeps the goal
tools behind `tool_search`), its description says the user follows the list in the transcript and Todos dock, when to use it (three or
more steps, several requests, before the first edit) and not to repeat it in the answer, and focus, guide and full carry
one line saying the same while `todo` is listed. Minimalist has no `todo` tool at all (the tool declares the balanced
tier), so neither its schema nor a line about it is sent, and `tool_search` cannot find it.

### Lists from each engine

Every engine's list is drawn the same way. Native `todo` writes a card titled `todo d/n`: done over items not cancelled, with one `[x]`, `[~]`, `[ ]` or `[-]` line per item.

| Engine input | Display behavior |
|---|---|
| Claude Code's `TodoWrite` | In-progress item reads as its `activeForm` |
| `TaskCreate`/`TaskUpdate` | Tasks kept per Claude Code process; `deleted` removes one |
| Codex's `update_plan` (`turn/plan/updated`) | Turned into the same card |
| ACP agent's `plan` | Turned into the same card |

The dock and right panel's Todos card show these lists too. A sub-agent's own TodoWrite stays in its thread. Codex's `plan` item is plan mode's prose proposal, not a list, and stays an artifact.

With `visible_plan` on, Claude Code, Codex and ACP agents get one line after their own prompt saying where the list is shown. pi has no list tool and gets no such line.

## Long transcripts

Mermaid fences in the full renderer support 30 terminal diagram families, including the
v1 inventory and class/state/ER/Gantt/pie/mindmap/git/quadrant/requirement/kanban.
`/diagram [n]` retains pan/zoom and can lay out canvases up to 1,600 columns.
See [Mermaid diagrams](mermaid.md) for syntax, resource limits and UI-9 frame generation.

### Load earlier history

Opening or switching sessions reads only the newest `session.events` window (200 events by default), then subscribes
from its raw `lastSeq` for replay of newer events and live output. PageUp, wheel-up and the existing scroll-up bindings
fetch `loadBefore(firstSeq)` a screen before they reach the oldest loaded line, so scrolling up simply goes on into
earlier history; no command is needed.

`Home` (and `gg` in vim normal mode, both with an empty prompt) goes to the start of the chat: the loaded part shows at
once, then the earlier pages are read one after another with the rows on screen held in place, and the reader lands on the
first message. A scroll down or `End` on the way stops it where the reader is. One `Home` reads at most 400 pages
(80,000 events); a longer chat lands on the oldest page read and `Home` again goes on. `End` (`G`) and the jump-to-latest
pill go back to the newest output.

The top row's right end says what is above it, in the same words wherever it comes from: `↑ earlier` while more is
there, `loading earlier…` while a page is on its way (for the whole of a `Home`), `start of session` once history is
exhausted. Only one earlier read runs at a time. `start of session` appears only at the scrolled top of an overflowing
session after an earlier page was loaded; home and sessions fitting in one viewport never show it.

Prepending keeps the same item row on screen, including live output or scrolling during the read. Raw cursors advance even through empty pages of undone turns; loaded pages are kept and never fetched again.

Switching resets paging and ignores late replies from the session left behind. Failed reads preserve the transcript
and cursor; another scroll up retries an earlier read.

The model keeps only requested history plus live events, compacting streamed deltas per item. Layout remains bounded
to the newest 400 blocks (`WINDOW_BLOCKS`) until scrolling lays out another 200 (`WINDOW_STEP`). `Home` lays out all
loaded blocks; `/timeline` jumps can widen layout to a loaded message. A reader scrolled up stays pinned
while new output arrives. Back within a screen of the bottom, the history far above is let go again (`RELEASE_KEEP`),
so a visit to the start does not stay in memory.

A sub-agent's thread moves the same way: `Home` reads the session back until the thread's brief is loaded and lands on
it, `End` and the pill return to its newest row.

### Scroll controls

| To | Use |
|---|---|
| Follow the newest output | Click **↓ latest** or press End with an empty prompt. A count means new messages and tool calls, not lines. |
| Move or hide the button | `/jump left`, `/jump center`, `/jump right` (default) or `/jump off`. `/jump` opens [Jump to latest](customize.md#jump-to-latest). |
| Show a [scrollbar](customize.md#scrollbar) | `/scrollbar auto` while reading back, `/scrollbar always` whenever the transcript overflows, `/scrollbar off` by default. Drag the thumb or click the track to page. |
| Move the working status | `/activity above`, `/activity inside`, `/activity transcript` (default) or `/activity off`. |

The transcript's own scroll chrome is drawn inside the chat column, never over a sidebar. The jump-to-latest pill sits on
the row just above the prompt's top rule whenever the view is off the bottom, on a row of its own when the transcript's last line would reach it; the optional scrollbar is a one-cell column
at the column's right edge, reserved for as long as `scrollbar` is `auto` or `always` so showing it moves no text. With the
activity status at `above` it is laid over the prompt's top rule, and at `inside` over the right of its first row: neither
takes a row, so a turn starting or ending never moves the transcript. All of it is configured in
[customize.md](customize.md#activity-status) and measured by `bun scripts/render-activity-scroll-frames.ts <directory> [before|after]`.

### Short transcripts and notices

A transcript shorter than the body is top-anchored. It starts under the top bar after one blank row; free rows sit between its last message and the prompt. Once it overflows, the view follows the bottom as above.

A short toast lies over the prompt's top rule and takes no row, so nothing moves when it comes or goes. Only minimal view, which has no rule, gives it a row above the prompt.

A command's own report (`/daemon`, `/footer`, a usage line) uses the same slot for 8 seconds. Notices have one place; the footer holds state only.

Success is silent when the result is already on screen:

- Text copied by selecting.
- A draft saved or restored.
- A quote or queued prompt put back in the prompt.
- Comments parked or back.
- A goal set.

Only failures or new information are announced. `confirmNotices` (Customize > Confirmations) brings those confirmations back.

For a long notice, press F4 to read the full text. To put [notices](commands.md#notices) in the top right instead, set `toastPosition` to `corner`.

Mouse selection, find highlights, images and the pet use the same rows as drawn.

## Inline mode (no alternate screen)

`mendcode --no-alt-screen` (or `MENDCODE_ALT_SCREEN=0`, or `altScreen` off in `/customize` Terminal, which applies on the
next launch; `--alt-screen` forces the default for one run) keeps the chat on the terminal's normal screen, like Codex
and pi. The window then has two parts:

- **Scrollback.** Once a transcript block is final it is written above the prompt exactly once and scrolls into the
  terminal's own scrollback: native scroll, search and selection work on it, and it is never repainted. A block is final
  when it is finished, another block follows it (or the turn is over) and it is not part of a run of tool rows that is
  still growing. A title line (product, version, project) is written when the chat starts. A session that opens with
  history writes the loaded window once.
- **Live region.** The unfinished blocks (a streaming answer, running tools), requests, the working row, the prompt and
  the footer are redrawn in place at the bottom. A streaming answer taller than the room shows its tail and lands in the
  scrollback whole when it ends. There is no top bar, pet, scrollbar, sidebar or mouse reporting; a toast is one row
  above the prompt.

Pages and overlays (`/customize`, `/usage`, the palette, cards, plan review, the find bar) borrow the alternate screen
while they are open and give it back, so the scrollback is untouched. On exit the live region is erased and the history
stays above the shell prompt. `/raw` toggles plain, copy-friendly output (raw presentation) in either mode.

## Find in the transcript

1. Press `ctrl+f` (also `ctrl+x /` and `/find [text]`, alias `/search`) to open a find bar above the prompt.
2. Type to highlight every hit. Smart case makes a query with a capital case-sensitive. The current hit uses the warning colour; others are muted. The bar shows `3/17`, with the newest hit current first.
3. Navigate with the keys below. The viewport centres on the current hit and widens layout to reach older blocks.

| Key | Does |
|---|---|
| `enter`, `down` | Next hit, wrapping |
| `shift+enter`, `up` | Previous hit |
| `tab` | Limit search to your prompts; with an empty query, step from prompt to prompt |
| Paging keys, wheel | Keep scrolling |
| `backspace` | Edit |
| `ctrl+u` | Clear |
| `esc` | Close and stay where you landed |

Typing in the bar never reaches the prompt. Under 70 columns, key hints disappear and the count stays.

In inline mode the bar opens on the alternate screen over the whole transcript, including scrollback. The action is `transcript.find` in `keybindings.json`.

## Selecting text and `<details>` blocks

### Select and copy

Dragging the mouse over the transcript selects its text (releasing copies it, or `ctrl+c` with `copyOnSelect` off). Drag past
the top or bottom edge of the transcript and it scrolls toward the pointer (one to three rows every 50 ms, faster the farther
the pointer is), also while the mouse is held still; the selection stays on its text and the copy includes the rows that
scrolled off screen.

Moving back inside, releasing, any key or the wheel stops it. The selection is kept in transcript rows, so
history that loads in while you drag (paging from the store) can shift it by the rows added.

A double click selects the word under the pointer (letters, digits and `_`, plus `- . / : @ ~` between them, so a path or `src/a.ts:12` stays whole)
and a triple click the whole wrapped line, in the transcript or the prompt; like a drag, releasing copies it (`copyOnSelect`) or keeps it for
`ctrl+c`. Two presses count as a double click when they land on the same cell within 450 ms.

The other boxes you write in select and copy the same way: the [Scratchpad](editor.md#scratchpad-editor), the side chat, the note for a
compaction, a plan and its comments, a commit message, the pull request and publish fields, your own answer to a question, the memory
assistant and the export's file name. `ctrl+c` copies what is selected there, with the mouse or with Shift and the arrows.

### Mouse scrolling and paste

While you are scrolled up, the
`↓ new output · End` label at the bottom right is a button: pressing it follows the newest output again. The wheel scrolls
`wheelLines` rows a notch (default 3, 1..20, `/customize` > Input & keys > Wheel lines).

Right click is off by default; with
`rightClickPaste` on it pastes the clipboard into the prompt like `ctrl+v` (text, or an image as an attachment). That reads the
daemon machine's clipboard, so it is local only and refused for a remote client.

### Open a details block

A `<details>` block in an assistant message shows as a `▸ Summary` row. A click on that row opens or folds that block only;
`ctrl+x f` (`details.toggle`) does the same for the block nearest the middle of the screen (it says so when none is in view).
`ctrl+o` opens every block together with the tool output and resets the blocks toggled one by one; a block can still be folded
on its own while `ctrl+o` has everything open.

### Tool cards

Tool results are display only: the model gets the whole result, and `/copy`, `/export` and the session log keep it.

What a
card shows follows the `view` setting (`/view`, or Tab on an empty prompt while the session list shows no tabs: minimal → balanced → full; a menu or text in the prompt keeps Tab for completion, and `view.next` rebinds it in `keybindings.json`); no view prints a whole file or listing. `minimal` is unchanged (one line for a run of
tools).

`balanced` and `full` share one frame, drawn by `view/tool-card.ts` from `tool-frame.ts` (header, rule, grid),
`tool-kinds.ts` (a card per kind), `tool-bodies.ts` (the bodies) and `tool-data.ts` (parsers); the rationale is in
`docs/design/tool-cards.md`.

Frame: a glyph per kind coloured by status (running primary, ok success, awaiting approval warning), the
target in bold, facts muted after it, the duration right-aligned from 1 s (a running call keeps it inline, so the pet's corner
stays clear), and a thin `│` rule under the header holding the body. `MENDCODE_GLYPHS=ascii` swaps every mark.

#### Failed calls

A failed call says so with its marker, a word and its rule, and nothing else on the card is painted with it: the marker is `✗`
(`x` in ASCII) in the error role instead of the kind's glyph, the header carries `exit 2` (a shell), `HTTP 404` (a fetch) or
`failed` / `interrupted` in the error role, and the rule at the left is the error role. The command or target keeps its normal
colour.

The output under the rule is the muted output role, like a passing call's; a short error (one or two lines, such as
`[PROFILES]: Profile tree exceeds approval budget`) is the normal text colour so it reads at once. A shell's output is stdout and
stderr merged, so its lines cannot be told apart and none is tinted.

A long error shows its first 3 lines (a shell its last 12,
or 4 in the `calm` and `standard` densities) and `… +N lines`, which opens the card. Without colour the state is still the `✗`
and the word.

#### Previews by tool

| Tool | `balanced` (default) | `full` |
|---|---|---|
| `read` | header only: `Read README.md  123 lines`, or `L40–88` / `L1–2 of 2,000` when partial | the first 6 rows, muted line-number gutter, highlighted, then `… N more lines` |
| `ls` | `List .  25 entries (18 dirs)` and an `ls`-style grid of at most 3 rows: directories first with `/` in the accent, dotfiles muted, then `… +N` | the same, 6 rows |
| `glob` | the same grid, grouped by common directory | 6 rows |
| `grep` | `Grep "foo"  12 matches in 4 files`, at most 3 files with their match counts and one matching line each (match emphasised, line number), then `… +N more matches` | 6 files, 2 lines each |
| `shell` | `$ command` (cut in the middle; wrapped under the rail in `full`) and `exit N` only when non-zero; a passing test run or type check is summarised in the header (`241 pass · 0 fail`) and has no body; else the last 6 rows on the rule; a failure its last 12 | the last 10 rows |
| `edit`, `apply_patch` | `Edit path  +A −D`, one line-number column as Claude Code draws it (a removed line's old number, the others' new one), no `@@` header (a later hunk is a muted `⋯`), what changed inside a line in bold, the first 40 rows, then the `Show N more lines` strip (only minimal keeps it to its row, which opens with a click). `apply_patch` tells the model only the file list (`M path`) and gives the card its diff, one block per file | the whole diff, up to 500 rows (`diffLength`) |
| `write` | `Write path  created  4.2 KB  +N` over the first 40 lines the call put in the file and the same strip (only minimal keeps it to its row). A call without its content shows what the tool appended (formatter output, diagnostics) on the rule, 3 rows | what the call put in the file as added lines with their numbers, all the session kept of them; when it kept only the start of a large file the strip says so and opens the file; without its content, 6 rows of what the tool appended |
| `webfetch`, `web_search` | title, host and size; the query and result count | the first lines of text; the result titles |
| `task` | one row: agent, model, calls, status, duration; running, its last activity | the result on the rule |
| graph and codegraph cards | the visual and one muted summary row (`7 dirs · 2,360 files · hubs: ids 559 · …`) | plus a compact table of at most 6 rows (not on the `graph_map` card, which is the ASCII map alone at every level) |
| MCP and unknown tools | `server · tool  target` and the shape of the result (`object · 14 keys`, `text · 2.1 KB`) | plus at most 6 rows |

#### Open and fold cards

An opened card (click, `ctrl+x f`, `ctrl+o`) shows the whole body, a page of 40 rows at a time, and the full lists of a
graph card (`detail` nodes of a render spec with `at: "open"`; `at: "preview"` is the `full` view's table), except the project map of `graph_map`, whose card never draws the lists ([code graph](code-graph.md)). The engine's own code map starts open in the `full` view and as one row in `balanced` (`codeMapCard` in `/customize`); a click on the card opens or folds that one.

- While a tool runs, its live tail is at most 4 rows; the card keeps its header when the call finishes. Failed calls are never
  folded away or hidden in any view and show their message on an error rule.
- The `full` view's tool density is described below.
- In `balanced` and `full` every tool call keeps at least its own row, in every density: calls are never folded into a count,
  so what ran (a read of an image, a search, a command) always shows in the transcript.
- A click (press and release without a drag) on any row of a card, its head or a body row, or `ctrl+x f` at it, opens that card on
  its own; the same click on an opened card closes it, from wherever it lands, also when the head has scrolled off screen. A
  drag over the rows still selects text, and the second press of a double click on a body row selects the word and does not
  toggle the card back. An opened card shows one page of 40 lines; its footer row,
  `lines 1-40 of 312`, turns to the next page, and on the last page closes the card. `ctrl+o` opens every card at once and resets the ones opened by hand. A card always opens on its first page (closing it forgets its page),
  and opening, closing or turning a page keeps its head row on the screen row it was on (a head that was off screen goes to
  the second row), or moves it up when the card no longer fits under it; this holds while a turn streams, which no longer moves
  a reader scrolled up. A second click within 0.6 s of the one that opened a card is ignored when it lands on the footer (a
  card at the bottom of the view has its footer where the head was).
- A diff (an edit, a patch, a write) has no pages. Its strip, a row as wide as the chat that lights up under the pointer, opens all
  of it; past 500 rows each click adds the next 500 below, where the strip was. While you read an open diff whose head has
  scrolled off, its file name stays on the row under the top bar, in the pinned prompt's place, and a click there closes it. In `minimal` each
  change keeps a row of its own between the runs of other calls, and a click on it opens the diff.
- A row is never cut without saying so. A shell command (or a call whose engine title is the whole command, as the Claude Code
  engine sends) wraps onto continuation rows under the card's rail, aligned with the command, in the `full` view and in an
  opened card (the facts and the duration follow its last word; past eight rows the eighth ends in `…`); in `balanced`
  it is one row that ends in `…`. Long paths and patterns in other headers, queued prompts, diff hunks, the `Thought:` title
  and call arguments end in `…` too. `test/transcript-fit.test.ts` renders a long session at 60, 80, 120 and 200 columns in
  each view and fails on a row wider than the screen or a long text that stops without `…`.
- `/find` opens the runs and cards whose hidden text holds the query while the bar is up (a card at the page of its first
  hit) and puts them back when it closes. `toolOutput` in `/customize`: `collapsed` keeps one line in every view, `expanded`
  shows the capped bodies in `balanced` too.

#### Tool density in the full view

The table's `full` column is the `dense` density. A long session of it is a wall: every call prints its preview and the assistant's sentences get lost.

`toolDensity` (`/customize` > Chat > Tool density; `calm` by default) chooses how much of each card the `full` view prints. Balanced and minimal views ignore it.

`toolOutput: collapsed` and `expanded` and `ctrl+o` win over density. A card opened by hand stays open in every density. Nothing the model receives, no export and no history changes: only the rows drawn.

| | `calm` (default) | `standard` | `dense` |
|---|---|---|---|
| finished call | one row: kind, target, result count, duration (`$ wc -l docs/*.md  82 lines`) | a short preview, capped by kind | the whole `full` preview (the table above) |
| latest, running, failed call | the short preview | the short preview | the whole `full` preview |
| runs of looking calls | three or more in a row fold into one row, counts spelled: `Read 4 files · Grep 3 patterns` (click to open) | as they are | as they are |
| a target in a one-row call | muted, not bold | | |

The short preview is capped by kind:

| Kind | Preview |
|---|---|
| `read` | 3 lines then `… N more lines` |
| `grep` | 3 matching lines |
| `shell` | Last 3 lines, 4 for a failure |
| `shell` running only `git` | [Git cards](#git-cards) show files by state, commits, changed lines or refs. The header gives the branch and counts when available. |
| `ls`, `glob` | 2 rows |
| `web_search` | 3 titles |
| Diff | 8 rows |
| Unknown tool | 3 rows |

A result that is one JSON
value is its shape in the header and no rows: `object · 4 keys`, `array · 20 items`, `json · 1,155 lines`. The code map card, the
thought blocks, to-do lists, questions and plans are not part of it and draw as they always do.

Heights stay put while a session streams. A call never changes its own height when it finishes (running, its live tail; finished,
its preview). In `calm` an earlier call folds to its row when the next call is added, and the assistant's answer arriving moves nothing above it. A click on a one-row call opens it like any card.

#### Git cards

In the full view, click a Git card to read the original output, including hints and transfer progress omitted from its preview. This changes only what you see, not what the command ran.

| Command | What to look for in the preview |
|---|---|
| `git status` | Branch, counts and a status letter beside each path |
| `git log`, `git show` | Short commit IDs, refs and subjects |
| `git diff` | Changed files, additions and deletions |
| `git branch`, `git push`, `git fetch` | Branches or remote refs |

Long previews show the first 10 rows and a count of the rest. If just one more row would fit in place of the count, it shows that row instead.

Running or failed commands keep their usual shell output. So do unrecognized results, output over 4,000 lines and commands that mix Git with other work, such as `git status && bun test`.

## Context report (UI-8)

`/context` answers three questions: how full the context is, what fills it, and what to do about it.

The bar runs from empty to the point where the session compacts, one color per part. Below it, each part with its size and share:
system prompt, built-in tools, MCP servers, agents, memory files, skills, messages and what is free. The parts add up to exactly what is used.
The model's window is only mentioned when it differs from the compaction point.

The total is the provider's count of the last call. Sizes marked `≈` are estimates (chars / 4), scaled down when they come to more than
that count. What cannot be known is left out instead of shown as unavailable.

From 110 columns the lists (memory files, MCP servers, skills, agents, extensions, tool definitions) stand beside the parts; below that they follow them.

| Key | Does |
|---|---|
| `tab`, Shift+Tab, `1`/`2`/`3` | Overview, Largest, Files |
| `r` | Refresh |
| Esc/`q` | Return |
| PageUp/PageDown | Scroll |

"Worth a look" appears only for recorded large tool results, successful repeated file reads, big tool owners never called or actual pressure at the compaction point.

### Report fields

`context.query` adds optional `sessionId`, `contextWindow`, disjoint `categories`, `mcpTools` and
`repeatedReads`; existing `sections` remain intact. MCP and agent-catalog estimates are moved out of
tool totals, never counted twice. Resource counts describe entries included in the prompt/catalog,
not every installed file. Unknown counts in older reports stay unavailable.

### Scratchpad wrapping and evidence

The scratchpad's focused and unfocused layouts now wrap at word boundaries, hard-breaking only
words wider than the editor. Grapheme offsets, whitespace, selections, autosave and stored text are
preserved across resizing; visual Home/End follows the same rows used to draw the cursor.

`bun scripts/render-ui8-frames.ts .agents/runs/frames/ui-8/` generates isolated app-harness evidence
at 60×20, 100×30, 180×50 and 220×60, plus a real-screen ANSI capture of the terminal-themed home.

## Shared view helpers

Shared cell measurement and end/tail-biased truncation live in `apps/cli/src/view/wrap.ts`;
`deck`, `panel-box` and `session-list` retain their helper exports for compatibility.

Time helpers live in `view/time.ts`: agent/loop clocks share padded remainders while loop
durations still show `<1s` below one second. Other clock styles keep their existing rounding.

## Question batches and TODO lists (B57)

The native `question` tool accepts `questions[]` with `question`, a short `header`, `options`,
optional `multiple`, and `custom` (defaults to true). Claude Code's AskUserQuestion arrives the
same way ([Claude Code](claude-code.md)).

### Answer a question

**The question card takes the prompt's place** while a question waits: one card with the header,
the question, the numbered options with their descriptions wrapped in full (never cut), a last
"Type your own answer" row, and one line of keys. A batch adds a row of tabs.

There is no second input under it, no
"waiting" header, no working row repeating that the turn waits, and the running call that asked
(`AskUserQuestion`, `question`) draws no row until it is answered.

- Up/Down select (the highlighted answer has a `›` and is where the terminal cursor sits, so a
  screen reader reads it); digits pick; Enter confirms. Esc or ctrl+c dismiss the question.
- A single choice sends at once (in a batch it moves to the next tab). A multiple choice ticks with
  space or a digit; with one question Enter sends what is ticked (the highlighted option when
  nothing is), in a batch Enter toggles. Ticked answers keep the options' order. On your own answer, once ticked, Enter goes on:
  it sends one question and moves a batch to the next tab. Space takes its tick off or puts it back.
- **Type your own answer**: choosing that row (its digit, Enter, a click, or simply typing in the
  list) turns it into a text field inside the card. The caret is there and the text wraps there;
  Enter saves it (one question: sends it), Esc goes back to the list without it, ↑ from an empty
  field steps back into the list, and in a batch Tab keeps the text and moves to the next tab.
  A question with no options opens with its field ready. Saved text replaces the row's label.
- **Images** go in your own answer as in the prompt: paste one (Ctrl+V) in the field or on the list, or drop the file. The answer
  keeps its token (`[Image #1]`), and the agent that asked gets the path of a private copy to open. Delete the token to leave it
  out. Up to 16 per answer; not in chats that run on another machine, nor while chats are stored encrypted.
- Tab/Shift+Tab or Left/Right switch the tabs of a batch. The Confirm tab reviews the answers in
  order, unanswered ones included; going back to an answered single choice highlights its answer. Enter there sends `request.resolve` with
  `decision.answers: string[][]` (labels containing commas stay intact).
- Whatever the prompt held when the question came stays aside and comes back once it is gone.
- A question that arrives while the prompt has text and a key was typed in the last 1.8 s is held: the prompt keeps the keys,
  the top rule says "question waiting", and the card shows after the pause. Enter in that time shows the card instead of sending.

### Limits and client helper

The client helper is `answerQuestions(sessionId, requestId, answers)`. A single question (`title`,
`detail`, `options`) is drawn as a batch of one and still answers with plain text (labels joined
with ", ").

| Batch limit | Value |
|---|---|
| Questions | 32 |
| Options per question | 9 |
| Custom answer | 4,000 chars |

On a short
terminal the question text gives way first, then the answers scroll to keep the highlighted one
(or the caret) in view.

### TODO lists and async questions

The native `todo` tool replaces the latest session list with `items`; `[]` clears it.
Each item has `text`, `status` (`pending`, `in_progress`, `done`, `completed`, `cancelled`) and
optional `priority` (`high`, `medium`, `low`). Tool cards, the dock and an opt-in TODO sidebar
show priorities and cancellation; cancelled and finished items are excluded from the open count.

The progress row above the prompt is [the visible plan](#the-visible-plan); a call still running or one that failed
leaves the list before it in place.
Lists and clears survive event replay. Below 70 columns the dock shows one panel.

[Async tools and questions](async-tools.md) also use these panels. Ctrl+T includes persisted
read-job states; a posted async question remains answerable after its originating turn ends.

`bun scripts/render-frames.ts .agents-frames/B57 --b57 100x30 180x50` renders batch selection,
custom editing, Review, scrolling, TODO cards, the dock, clearing and an opt-in sidebar through
the app harness, with temporary data and no provider.

## Pages: one set of keys

Switch chats with a page open, then return. Pages such as `/settings`, `/usage` and `/changes` reopen where you left them, including the selected tab, row or filter. Close the page before switching if you want to return to the chat instead.

The terminal remembers pages for up to 16 chats. The oldest one drops out first. Pages with session data refresh on return. A revealed secret does not come back: `/secrets` reopens the list.

Every page with a list behaves the same way (a test, `apps/cli/test/page-standard.test.ts`, holds each page to it):

| Key | What it does |
|---|---|
| `/` | Opens the search box above the rows; typed text (including `q`, `j`, `k`) filters them and the row shows the match count. Backspace deletes. |
| `↑` `↓` | Move among the rows that match. The mouse wheel and the trackpad send the same keys. |
| `Enter` | Closes the box. In `/settings` and `/customize` the cursor stays on the picked row with every row listed again; in lists (reviews, memory, history, marketplace) the filter stays. In `/connect` it connects the match. |
| `Esc` | Clears the box first; then goes back to the page it was opened from (to the chat when it was opened from there). |
| `Enter` or `Space`, `←` `→` | Open or toggle the selected row; change a value. |

Pages with a `/` box: settings, customize, reviews, memory, history, marketplace, connect, whatsnew, and model (`/` opens its model search). Pickers that filter as you type (skills, models, agents, themes, sessions) need no `/`; /sessions draws its search row at all times and `/` there only focuses it. /marketplace also draws its search row at all times; `/` puts the cursor in it.

The hint row names keys the same way on each page (`/ search`, `esc back`). While the box is open it reads `type to filter · ↑↓ row · enter go · esc clear`.

With Caps Lock on, a page of letter shortcuts reads a capital as its lowercase key. A page that gives shift+letter a meaning of its own keeps the capital for it.

## Layout references

This guide describes how `apps/cli` adapts to terminal size. Spec: `specs/master-plan.md` sections 52 (responsive TUI), 54 and 55 (sidebar, project panel). The v1 references are its session sidebar and widgets dock (`ctrl+t`).
