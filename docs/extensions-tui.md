Write TypeScript modules to draw in the terminal, add `/commands`, pages, modals and named actions, bind keys, and reshape tool cards and assistant text. Start by saving a module in one of the extension folders below.

## Terminal extensions and keybindings

This is the terminal half of the extension contract (`packages/extension-api`). The daemon half, for hooks and tools, is separate.

A module can export both halves. Each process calls only its own: `tui(api)` here, never `daemon`.

## Where modules live

Per layer, `extensions/*.ts|js` and `extensions/<name>/index.ts|js`:

| Layer | Path |
|---|---|
| user profiles | `<data dir>/packages/<name>/extensions` |
| user | `<data dir>/extensions` |
| project profiles | `<project>/.mendcode/packages/<name>/extensions` |
| project | `<project>/.mendcode/extensions` |

`<data dir>` is the CLI's `--dir`, else `MENDCODE_DIR`, else `~/.mendcode`.

### Load order and conflicts

Modules load in the table's order, matching the daemon's layer order: user profiles, your own folder, project profiles, the project's folder. A later module wins a name, key or slot; within a layer, modules load by file name.

Versions before the precedence report loaded your own folder first. `/profiles` then `p` and `/doctor` list every name more than one module registers and which one is in force ([profiles](packages.md#one-precedence-report)).

- Profiles disabled in the daemon's settings (`disabledProfiles`, `user:name` / `project:name`) are skipped.
- Files starting with `.` and `.d.ts` files are ignored.

### Create a module

A module is loaded with a dynamic `import()` only when at least one file exists: a terminal without extensions never parses the runtime (`apps/cli/test/extensions-loader.test.ts` checks this in a fresh process), and draws no extra work per frame.

```ts
// <data dir>/extensions/clock.ts — no import needed; a plain object is enough.
export default {
  name: "clock",
  tui(api) {
    api.slot("footer.right", ({ now }) => [[{ text: new Date(now).toTimeString().slice(0, 5), fg: "muted" }]])
  },
}
```

`import { defineExtension } from "@mendcode/extension-api"` only resolves where the workspace package does; outside it use a plain object (and `import type` for types, which is erased).

## Project trust

Project extensions (`.mendcode/extensions`, `.mendcode/packages/*/extensions`) are code from the repository, so they load only when the directory is trusted, the same trust as project custom tools.

1. The daemon pushes its settings to every terminal; `trustedToolDirs` (realpath of trusted roots) is the flag `tools.list` itself is computed from. The terminal checks its directory against it (no query needed).
2. If the list does not say trusted and project extension files exist, the terminal asks `tools.list` for the directory and treats the project as trusted when it has project tools and all of them are trusted. (The report has no directory-level flag of its own.)
3. Otherwise project modules are not loaded. `/help` shows `N extensions not loaded: directory not trusted`. When trust is granted later (`settings.changed`), they load without a restart.

Limit: `/tools` → `t` only acts when the project has custom tools, so a project with extensions and no tools cannot be trusted from that page today (the daemon's `tools.trust` command works for any directory).

Disabling a profile that is already loaded reloads the terminal half. `/customize` → Extensions can disable individual terminal modules by name, independently of their daemon half.

## Live reload and agent customization

1. Edit or add a `.ts`/`.js` file under `<data dir>/extensions`.
2. The daemon watches this directory, invalidates its extension cache and broadcasts `extensions.changed`.
3. Connected terminals build a candidate runtime beside the running one and import the modules again, including local helpers.

There is no CLI file watcher. `/extensions reload` explicitly performs the same reload, including trusted project/package modules; it does not grant project trust.

### Candidate validation and lifecycle

The candidate's settings requests wait until it is swapped in. If a previously loaded module now fails (syntax error, missing import, `tui()` throws), the candidate is disposed and its own disposers run once.

The running extensions stay on screen. The failure appears in `/extensions` and is reported to the daemon.

When the candidate is at least as good, it takes over and the previous runtime is disposed once. An `api.onDispose` promise is awaited, up to 2 s, before the new copy runs its `api.onStart` callbacks.

**Warning:** Start processes, sockets and timers in `api.onStart`, not in `tui()`. The old copy is still live during `tui()`, so a helper started there runs twice during reload: two captures of one device or two servers on one port.

A broken candidate never starts. Closing the terminal awaits the disposers the same way.

An `api.onStart` callback that throws or returns a rejected promise stops that extension for the session: what it registered is removed, the defaults come back and a notice names it. The same holds for a promise it started without awaiting, or a timer of its own that throws, when the error's stack points into its file; errors from MendCode itself still show the crash screen.

Deleting an extension file removes its registrations. Register timer/listener cleanup with `api.onDispose(cleanup)`; it runs on reload, failed setup and terminal exit.

```ts
// Seconds since this copy went live, redrawn every second. The timer starts in onStart, so a reload never runs two.
export default {
  name: "uptime",
  tui(api) {
    let since = Date.now()
    let timer: ReturnType<typeof setInterval> | undefined
    api.onStart(() => { since = Date.now(); timer = setInterval(() => api.redraw(), 1000) })
    api.onDispose(() => clearInterval(timer))
    api.slot("footer.right", ({ now }) => [[{ text: `up ${Math.floor((now - since) / 1000)}s`, fg: "muted" }]])
  },
}
```

The writing tool `customize_ui` uses the normal tool permission gate: plan mode cannot write, and approval/denial follows the active permission policy. The model is shown a short description and one flat schema; `keys` returns the customize keys with their values, and the terminal contract is in `mendcode docs extensions`. Actions:

- `{action: "settings", values: {userIcon: "◆", messageMeta: "off"}}` applies a validated `/customize` patch and reloads.
- `{action: "write", file: "look.ts", content: "export default ..."}` writes a complete user module.
- `{action: "edit", file: "look.ts", old: "exact unique text", new: "replacement"}` patches one literal occurrence.
- `{action: "reload"}` retries validation without changing a file.

### Check a customization result

Results contain `revision`, `errors`, `terminalValidation` (`complete` when all connected local terminals acknowledge, otherwise `pending`) and `file` for file writes.

A load error makes the tool result an error; the model can repair it with `edit`. Without a connected terminal, importing the daemon half is not proof of terminal rendering.

Render-time failures remain visible in `/customize` and `/help`; validation acknowledges setup, not every future renderer invocation.

### File safety

Only flat alphanumeric/underscore/hyphen `.ts`/`.js` filenames are accepted, at most 64 KiB of UTF-8. No paths, traversal, dotfiles, project destinations, symlinked extension directories/targets, dangling links or hardlinked targets.

Edits use `O_NOFOLLOW` and writes use an exclusive mode-0600 temporary file followed by rename. Settings storage also rejects links.

**Warning:** These checks confine the **tool's file operations**, not executed extension code: an approved module is arbitrary code with the user's privileges, not an OS sandbox. Parent-directory races against a hostile local process are not a sandbox guarantee.

### Toggle modules or export your look

`/customize` → Extensions lists UI modules, on/off state and errors.

| Key | Does |
|---|---|
| Left/right | Select a module |
| Enter/space | Toggle |
| Down | Select Export look |
| Enter on Export look | Export |

Export look writes the current complete profile as a new `look-<uuid>.ts` user module and reloads it. It does not export other modules' source, timers or arbitrary renderers.

Both actions persist without restarting.

## Errors

Each problem is kept per extension and listed first in `/help`. Startup shows one toast: `N extension problems · /help`, or the message itself when there is one.

Reported problems include:

- A module that fails to import.
- A default export that is not `{ name, tui? }`, or a missing or duplicate `name`.
- A `tui()` that throws, rejects or takes longer than `HOOK_TIMEOUT_MS`.
- An unknown slot, an invalid key or a command that shadows a built-in.
- Invalid `keybindings.json` entries.

A `tui()` that fails has its earlier registrations removed.

At run time every call into extension code is guarded.

| Failure | Result |
|---|---|
| Slot renderer, tool renderer, markdown transform or page throws or returns the wrong shape | Disabled for the session; reported once through a toast and `/help` |
| Command or key throws | Reported; stays registered |

Nothing an extension does can fail a frame.

## Slots

`api.slot(name, (ctx) => Line[] | undefined)`. `undefined` keeps the default. `*.replace` slots take the place of what MendCode draws (the last extension that answers wins); the others add to it (all extensions, in load order). `[]` from a `*.replace` slot replaces with nothing.

| Slot | Drawn in | What it does |
|---|---|---|
| `header.replace` | `ui/app.ts` `chatRows` (top bar), `view/topbar.ts` `renderHeaderSlot` | Replaces the top bar: up to 3 rows, in every view (also on the home screen; the minimal view, which has no top bar, draws it too). |
| `footer.replace` | `app/extensions.ts`, `app/chrome.ts` | Replaces the footer, up to 12 rows (a quarter of the terminal height), outside the prompt frame. |
| `footer.left` / `footer.right` | same | Up to 12 rows per side, combined row by row; each side gets about half the row's width. A multi-row footer made of MendCode's own segments needs no slot: set `footerRows` or `/footer preset rows` ([customize.md](customize.md#footer-rows)); a slot is for data MendCode does not have. |
| `welcome.replace` | `ui/app.ts` `emptyState`, `view/home.ts` `renderWelcomeReplacement` | Replaces the whole home screen (from the top; you lay it out, `ctx.width/height` are the rows available). |
| `welcome.below` | `view/home.ts` `renderHome` (`below`) | Rows under the home's centered block (at most 8). |
| `prompt.above` / `prompt.below` | `ui/app.ts` `chatRows` (`promptSlotRows`), `view/prompt-chrome.ts` `slotRows` | Up to 3 rows directly above / below the prompt box (1 row under 20 screen rows, none under 14). |
| `prompt.replace` | `app/chat-rows.ts` | Replaces the input's rendered rows; use `api.prompt.replace` to supply an explicit cursor too. |
| `sidebar:<id>` | Right sidebar `extension:<id>` widget; the left list when `sidebarSections` names it | Renders one custom widget at its available width. Add it with the `sidebar` tool or `/sidebar edit`; an unregistered slot shows unavailable. To add a section to the left list use `api.view("sidebar:<id>", render)` ([views](views.md#sidebarid)); the left list draws a slot of that name only where `sidebarSections` lists it. |
| `working.after` | `app/chat-rows.ts` working row | Adds the first row of each extension to the end of the working row (spinner, phase, elapsed), in the room left; nothing is added when there is none. |
| `working.replace` | `ui/app.ts` `workingRow`, `view/working-row.ts` `renderWorkingReplacement` | Replaces the spinner row whenever it would show (first line only; the `[esc again to interrupt]` hint is kept). |

Balanced and full use one footer under the prompt (agent · model · effort/provider), also used on pages. `footer.*`
slots replace or extend that same row. `minimal` has none of its own; it shows the footer when `footerRows` is set or an extension
draws in a `footer.*` slot. Shell mode keeps its own row.

### Read the slot context

`SlotContext` is a frozen snapshot per call:

| Field | Meaning |
|---|---|
| `width`, `height` | Cells and rows available to that slot |
| `breakpoint` | The whole terminal's width class from `ui/breakpoints.ts`, not the slot's |
| `screen` | `{ width, height }` of the terminal |
| `sessionId`, `title`, `directory`, `branch`, `model`, `effort` | Session information |
| `state` | `idle`, `working`, `waiting` for approval or a held queue, `offline` |
| `context` | 0–1 of the compaction threshold |
| `now` | Current time |

| Breakpoint | Terminal columns |
|---|---|
| `compact` | Under 70 |
| `normal` | 70 to 109 |
| `wide` | 110 to 149 |
| `xl` | 150 and up |

Output is cut to the slot's width (replace-style slots are padded to it), at most 200 rows are read, and text is reduced to printable cells: escape sequences and control characters are dropped, newlines and tabs become spaces.

### Colors and styles

`fg`/`bg` are theme roles: `primary text body muted border heading code link success warning error accent secondary info borderActive panel element promptBg diffAddedBg diffRemovedBg background synComment synKeyword synString synNumber synFunction synType`.

An unknown `fg` falls back to `text`; an unknown `bg` is ignored. `#rgb` / `#rrggbb` also work.

`bold`, `dim`, `italic` apply; `underline` is accepted and ignored because the terminal layer has no underline.

## Tool cards, markdown

`api.renderTool(tool, ({ tool, detail, args, final, output, status, width, expanded }) => Line[] | undefined)` is consulted for every tool card before the default body, built-in tools included (`shell`, `edit`, `custom__x`, `mcp__s__t`…). The body is drawn inside the card's indent; `width` is what is left. `status` is `running`, `ok` or `error` (cancelled and interrupted count as `error`).

### Read arguments

`detail` is the text after the tool name in the title: a command or a path.

| Call state | Arguments |
|---|---|
| Finished | `args` holds every argument, including `detail`; `final` is `true` |
| Running, or long arguments cut by the daemon | `args` is `{ detail }`; `final` is `false`. The daemon keeps 4000 characters, secrets redacted |

Everything is read-only: `args` and every object and list in it are frozen; assigning throws in module code.

| Argument limit | Value |
|---|---|
| Strings | Over 2000 characters end in `…` |
| Lists | Keep 100 items |
| Nesting | Stops at 6 levels |

### Choose the renderer

`tool` is a name or a pattern ending in `*`: `mcp__github__*`, `mcp__*`, `*`. A `*` anywhere else is refused at load.

For each call, renderers are asked in this order:

1. Exact name.
2. Longest matching prefix.
3. `*`.

Among equals the later registration wins: a later profile, or a later call in the same file. Returning `undefined` passes the call to the next renderer; after the last comes the default card.

```ts
// Every GitHub MCP call as one line with its repository; other MCP tools keep the default card.
api.renderTool("mcp__github__*", ({ tool, args, final, status }) => final
  ? [[{ text: `${tool.slice("mcp__github__".length)} `, fg: "accent" }, { text: String(args.repo ?? args.detail), fg: status === "error" ? "error" : "muted" }]]
  : undefined)
```

Renderers apply in `balanced` and `full` (`minimal` draws one-line rows); cards are cached once finished, so keep a renderer a pure function of its input.

A complete profile with two renderers is `examples/profiles/tool-renderers/`: `shell` as `$ command` with its folder, background flag and the last lines of output, and every `mcp__github__*` call as action, `owner/repo #number` and title, each passing the call on when its arguments are missing.

### Transform markdown

`api.markdown((text) => string)` remains the assistant-only shorthand. `api.markdown(role, (text, ctx) => string)` selects `user`, `assistant`, `tool` or `meta` (reasoning/status/notices).

Transforms chain in load order and only alter display text; they never mutate transcript data or model context. User transformed markdown renders as markdown, rather than the default plain tinted message.

```ts
// TODO in an answer stands out; a message that starts with a path shows it as code. Only the screen changes.
api.markdown((text) => text.replace(/\bTODO\b/g, "**TODO**"))
api.markdown("user", (text) => text.replace(/^(\S+\/\S+)/, "`$1`"))
```

## Role renderers, prompt, widgets and settings

### Render a message body

`api.renderMessage(role, ({message, width, theme}) => Line[] | undefined)` overrides the entire message body before the default markdown/tool/meta renderer.

The last answering registration wins; `undefined` preserves the default, `[]` hides the body.

`message` contains `role`, `text`, optional `itemId`, `turnId`, `title`, `at`, `status`, and `meta` (agent/model/tokens/time when available).

The message, nested metadata and theme are frozen snapshots. `theme` has `name` and `colors`.

Output is at most 200 rows, sanitized and clipped to cell width. Throwing or invalid renderers/transforms are disabled and reported once, like slots; other modules keep drawing.

```ts
// The user's messages as quoted lines; every other role keeps the default body.
api.renderMessage("user", ({ message }) => message.text.split("\n").filter(Boolean).map((line) => [{ text: `> ${line}`, fg: "muted" }]))
```

### Draw the prompt

`api.prompt.chrome({lead?, border?, preset?})` merges overrides in load order.

- Border: `auto|single|rounded|double|ascii`.
- Preset: `box|top-bottom|minimal|ascii-box`.

`api.prompt.replace(ctx => ({lines, cursor: {row, col}}) | undefined)` draws up to 8 input rows inside that chrome. Cursor coordinates are zero-based cells within those rows.

`ctx` extends `SlotContext` with `text`, visual `lines`, `cursor` and frozen `theme`. Input editing/submission stays in MendCode.

Invalid coordinates disable the renderer; above/below slots and the footer remain outside the input frame.

```ts
// A "λ" lead on the first input row; every row moves two cells right and the cursor with them.
api.prompt.chrome({ preset: "minimal" })
api.prompt.replace(({ lines, cursor }) => ({
  lines: lines.map((line, row) => [{ text: row === 0 ? "λ " : "  ", fg: "primary" }, { text: line }]),
  cursor: { row: cursor.row, col: cursor.col + 2 },
}))
```

### Add a widget

`api.widget("tray" | "sidebar", id, {title, render: ctx => Line[] | undefined})` registers a named panel.

1. Press Ctrl+T to show tray widgets.
2. For a sidebar panel, explicitly add `/sidebar widget <id>` or an `extension:<id>` sidebar spec entry. Until then it stays hidden and unrendered; registration never opens a surface or takes focus.

Rendering receives available `width`/`height`, is sanitized and bounded to 8 rows. The tray shows two panels, two content rows each; right-sidebar overflow scrolls.

Compact terminals hide side panels; short terminals omit tray panels to preserve the input and footer.

IDs use letters, digits, `_` or `-`. A failing widget is disabled and reported once. The existing `api.page` and `sidebar:<id>` slots remain supported.

```ts
// Branch and model in the tray (ctrl+t), and the same panel for the right sidebar once `/sidebar widget where` adds it.
const where = { title: "Where", render: ({ branch, model }) => [[{ text: branch ?? "no branch", fg: "primary" }], [{ text: model ?? "no model", fg: "muted" }]] }
api.widget("tray", "where", where)
api.widget("sidebar", "where", where)
```

### Apply runtime settings

| API | Does |
|---|---|
| `api.settings.get(key)` | Reads a `/customize` profile value |
| `get()` | Returns the full profile |
| `api.settings.set(key, value)` or `set({...})` | Validates a patch like `/customize`, applies it immediately and refreshes cached messages |

The extension adds a layer over your profile while loaded:

- Nothing is written to stored terminal settings.
- A value you choose yourself in `/customize` wins.
- Unloading restores your stored value.

Keys/defaults are in `view/tui-profile.ts` and the additive wire validator in `packages/protocol/src/tui-data.ts`; unknown keys/invalid values throw.

Setup changes are staged and committed only if `tui()` succeeds. Failed/timed-out setup removes its registrations and staged settings.

Styles, slots and profile changes from `api.settings` are all runtime-only. `disabledUiExtensions` stores terminal module names. API version remains 1; all new methods are additive.

```ts
// Side-by-side diffs while this module is loaded, unless you chose a diff view in /customize yourself.
if (api.settings.get("diffView") === "unified") api.settings.set("diffView", "auto")
```

Usage widgets use the same settings API, for example
`api.settings.set({usageWidgets: ["token-mix", "clock"], usageWeatherEnabled: false})`.
IDs: `token-mix`, `response-load`, `subscription-usage`, `peak-pressure`, `clock`, `weather`,
`status`, `outcome-signals`, `tools`, `agents-models`. Default selection is empty.
Weather also requires `usageWeatherEnabled: true`, a nonempty `usageWeatherRegion` and an explicit
daemon service adapter; selecting its widget alone never starts a query. See [Usage](usage.md).

## Usage and provider quota

`api.usage()` and `SlotContext.usage` give `UsageSnapshot`, with types in `@mendcode/extension-api`. Reading it is free and read-only; nothing is sent to the daemon.

| Field | Contains |
|---|---|
| `context?` | `usedPercent`, `tokens`, `limit`, measured against the compaction threshold |
| `tokens` | `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite` |
| `costMicros?` | Optional cost |
| `quota` | A list of `QuotaReading` |

Each reading contains `provider`, `window` such as `7d` or `5h`, `usedPercent`, `leftPercent`, `resetsAt?`, `observedAt`, `ageMs`, `stale`.

### Quota sources and freshness

Quota comes from what each provider reports: the ChatGPT backend's response headers on the native engine, and the Codex and Claude Code engines' rate-limit events.

It is remembered per provider. A session on one provider leaves another's last reading in place, with its age. Extensions never read another program's files for this.

| Reading | Display |
|---|---|
| Window never reported | Not listed: unknown, never 0 % or 100 % |
| After 15 minutes or once the window resets | `stale` is true |
| Reset window | `n/a` |
| Stale reading in a live window | Dimmed with a compact age such as `~2d` |

A `statusline.json` script gets the same list in `MENDCODE_USAGE_JSON` (`{ now, quota }`). `mendcode docs usage` has a two-row quota footer tested against this contract.

```ts
// The fullest quota window on the left of the footer ("7d 82%"): amber from 80 %, dim when the reading is stale.
api.slot("footer.left", () => {
  const fullest = [...api.usage().quota].sort((a, b) => b.usedPercent - a.usedPercent)[0]
  if (!fullest) return undefined
  const fg = fullest.stale ? "muted" : fullest.usedPercent >= 80 ? "warning" : "text"
  return [[{ text: `${fullest.window} ${Math.round(fullest.usedPercent)}%`, fg }]]
})
```

## Session stats

| API | What it gives |
|---|---|
| `api.stats()` | The current `SessionStats`: a frozen snapshot, never null, free to call from a renderer or a handler. The same object comes back until a figure moves, so `===` tells whether anything changed |
| `api.onStats(listener)` | Calls `listener(stats)` after a model call, a compaction or a change of model, effort or context window moved a figure: at most once per change, after the current frame or event (a microtask), never on a timer. Returns the function that stops it; reload and disable stop it too. A listener that throws is skipped and reported like any renderer |
| `SlotContext.stats` | The same snapshot, inside every slot renderer |

Read-only: nothing here changes the session or asks the daemon for anything. Optional fields are absent until there is something behind them.

The table under [Session stats](customize.md#session-stats) describes these fields:

- `calls`, `input`, `cacheRead`, `cacheWrite`, `output`, `reasoning`.
- `cachePercent`, `lastPrompt`, `lastCacheRead`, `lastCachePercent`.
- `contextTokens`, `contextLimit`, `contextPercent`, `contextApprox`.
- `costMicros`, `tokensPerSecond`, `firstTokenMs`, `forecastTurns`, `model`, `effort`.

`examples/extensions/cache-ctx.ts` draws `cache 99% · ctx 21%` in the footer's right side and redraws when the figures move:

```ts
export default {
  name: "cache-ctx",
  tui(api) {
    const text = () => {
      const stats = api.stats()
      const parts = []
      if (stats.cachePercent !== undefined) parts.push("cache " + stats.cachePercent + "%")
      if (stats.contextPercent !== undefined) parts.push("ctx " + stats.contextPercent + "%")
      return parts.join(" · ")
    }
    api.slot("footer.right", () => {
      const line = text()
      return line ? [[{ text: line, fg: "muted" }]] : undefined
    })
    const stop = api.onStats(() => api.redraw())
    api.onDispose(stop)
  },
}
```

Tests: `apps/cli/test/extensions-stats.test.ts` (the example in the real app, identity, one call per change, disposal, a throwing listener),
`session-stats.test.ts` (the source, the hub, the parts and their thresholds) and `stats-surfaces.test.ts` (top bar, activity status, sidebar
card, footer). Frames at 80 and 120 columns, dark and light: `bun scripts/render-session-stats-frames.ts <directory>`.

## Keys

### `keybindings.json`

Save bindings in `<data dir>/keybindings.json` as `{ "<key>": "<action>" | null }`.

1. Choose a key and action from the references below.
2. Set the action, or use `null` to unbind that key. For example, `"ctrl+o": "dock"` replaces ctrl+o's default meaning: a key set here leaves every default table.
3. Save the file. The daemon's watcher sends `extensions.changed`, whether you or the agent wrote it, so every open terminal applies it without a restart.

The file is also read at startup and whenever [`/keymap`](editor.md#keymap-editor) changes it. Invalid entries are reported once and skipped; the rest apply. With no file the defaults are unchanged.

Keys (case-insensitive): `ctrl+<letter>`, `ctrl+space`, `ctrl+\`, `ctrl+]`, `ctrl+^`, `ctrl+_`, `alt+<char>` (`opt+<char>` and `option+<char>` are the same key, for a Mac keyboard; hints name it by the platform, the file's name is `alt`), `f1`…`f12`, `up down left right home end pgup pgdn insert delete`, `shift+tab`, `leader+<char>` (the chord after `ctrl+x`), `cmd+<letter>` and `cmd+shift+<letter>` (only where the terminal hands them over; not `cmd+v`), or a raw sequence such as `"\u0007"`. Reserved (refused): `ctrl+c` (quit/clear), `ctrl+x` (leader), `enter`, `esc`, `tab`, `backspace`, `ctrl+j`, `ctrl+m`, `ctrl+i`, `ctrl+h`.

Actions:

| Action | Default key |
|---|---|
| `new`, `sessions`, `model`, `theme`, `compact`, `quit`, `agents`, `usage`, `changes` | `ctrl+x n l m t c q a U d` |
| `help` | none (`/help`) |
| `dock` | `ctrl+t` |
| `model.next`, `effort.next` | `f2`, `f3` (`alt+.` or `ctrl+x .` also steps effort up) |
| `effort.previous` | `alt+,` / `ctrl+x ,` |
| `history.search` | `alt+r` / `ctrl+x ?` (search earlier prompts; see `editor.md`) |
| `history.previous` / `history.next` | `alt+p` / `alt+n`, or `ctrl+x [` / `ctrl+x ]` (walk the prompt history from any row; `ctrl+p` stays the palette) |
| `queue.edit` | `alt+up` / `ctrl+x ^` (pull the newest queued prompt back into the prompt) |
| `selection.comment` / `comment.list` | `ctrl+g` or `alt+q` / `alt+l`, or `ctrl+x w` / `ctrl+x W` (comments on an answer; see `editor.md`) |
| `panel.focus` | `ctrl+\` / `alt+}` / `ctrl+x }` (the right panel, or the open file, takes the keyboard; esc gives it back) |
| `file.switch` | `alt+{` / `ctrl+x {` (the right slot shows the open file or the panel; see [file viewer](file-viewer.md)) |
| `file.open` / `file.close` | `alt+o` / `ctrl+x ;`, `alt+x` / `ctrl+x -` (open the first file path of the selection or the item in view, a list when there are several; close the open file) |
| `backtrack.open` / `shortcuts.toggle` | none (`esc esc` on an idle empty prompt and `?` are built in; same as `/backtrack` and `/shortcuts`) |
| `edit.yank` / `edit.yank-pop` | `alt+y` / `alt+shift+y`, or `ctrl+x '` / `ctrl+x "` (kill ring) |
| `edit.jump-forward` / `edit.jump-backward` | `alt+j` / `alt+shift+j`, or `ctrl+x j` / `ctrl+x J` (jump to a character) |
| `palette` | `ctrl+p` |
| `tools.expand` | `ctrl+o` |
| `permission.next` | `shift+tab` |
| `queue.send` | `ctrl+s` |
| `queue.drop` | `ctrl+k` (with nothing queued and an empty prompt it opens Go to) |
| `goto.open` | `cmd+k`, where the terminal hands it over ([Go to](sidebar.md#go-to): chats, bots, projects and devices) |
| `queue.flip` | `ctrl+shift+enter` (send this one message the other way: steer a running turn, or queue it when the policy steers; `ctrl+enter` stays a newline) |
| `image.paste` | `ctrl+v` |
| `scroll.top` / `scroll.bottom` | `home` / `end` |
| `scroll.up` / `scroll.down` | `pgup` / `pgdn` |
| `edit.undo` / `edit.redo` | `ctrl+_` (also `ctrl+/` in most terminals, and `cmd+z` where the terminal hands it over) / `ctrl+y` |
| `editor.open` | `ctrl+x e` (edit the prompt in `$EDITOR`) |
| `message.copy` | `ctrl+x y` (copy the last answer) |
| `drafts.restore` | `ctrl+r` (bring back the newest unsent draft of an earlier session) |
| `transcript.find` | `ctrl+f` / `ctrl+x /` (find in the transcript; see `layout.md`) |
| `stash.push` / `stash.pop` | `ctrl+x p` / `ctrl+x o` (park the prompt, restore the last one) |
| `message.undo` / `message.redo` | `ctrl+x u` (`z` alias) / `ctrl+x r` |
| `session.timeline` | `ctrl+x g` |
| `session.export` | `ctrl+x x` |
| `sidebar.toggle` | `ctrl+x b` (same as `/sidebar`) |
| `sidebar.search` | `ctrl+x <` (search the left list's sessions, projects and bots; `/` in the focused list does the same; see `sidebar.md`) |
| `session.tuck` / `session.snooze` | `alt+t` / `alt+v`, and `cmd+shift+s` / `cmd+shift+l` where the terminal hands them over (tuck the open chat away, or ask until when it waits in Later; see `sidebar.md`) |
| `session.tuck-undo` | `alt+g` (takes the last one back at any time; while its notice is new the keys of `terminal.suspend` and `edit.undo` do it) |
| `sidebar.active` | none (the Active view is gone; a file that still binds it loads, and the key says so) |
| `scratch.edit` | `ctrl+x s` (the dock's scratch note) |
| `diagram.open` | `ctrl+x i` (the last Mermaid diagram of the session, full screen; same as `/diagram`) |
| `messages.open` | `ctrl+x k` (Message Actions: copy, revert or fork a message; same as `/messages`; a plain click on the transcript never opens it) |
| `voice.toggle` | `ctrl+x v` (start or stop dictation; same as `/voice`, see `voice.md`) |
| `details.toggle` | `ctrl+x f` (fold or open the `<details>` block nearest the middle of the screen; a click on a block's `▸`/`▾` summary row does the same for that block, and `ctrl+o` still opens every block) |
| `block.copy` | `ctrl+x Y` (copy the code block, table, list, quote or diagram nearest the middle of the screen; a click on a visible `copy` (a code header, a table border) does the same; lists, quotes and diagrams have no visible hint, only this key; see [markdown rendering](design/markdown-parity.md)) |
| `command:<name>` | a slash command, built-in or terminal extension (`"f4": "command:usage"`) |
| `page:<id>` | an extension page; with no extension page of that id, the built-in page its slash command opens (`page:git` is `/git`) |
| `modal:<id>` | an extension modal (`api.modal`) |
| `action:<id>` | an extension's named action (`api.action`) |

Keys act in the chat. The keymap is bypassed while a slash/mention popup or an approval/question owns the keys.

The prompt's own defaults (`palette` to `scroll.down`) keep their conditions on default keys: an empty prompt, a queued message, no pending approval…. On a key you bound they act whenever the keymap is live.

Not rebindable: enter, esc, tab, `ctrl+c`, `ctrl+x`, editing keys, `a`/`s`/`d` and `1`–`3` on approvals, `!`, arrows in the prompt.

### Contexts and the mouse

Two more entries of `keybindings.json` change what a key or a gesture does only where you are. Both are read once at start and on a keymap change, and cost nothing when the file has neither. What owns the keyboard on its own (an extension modal, the command palette, the prompt search, the scratch pad, the compaction arcade) is in no context: a `chat` mapping never takes its keys.

```json
{
  "contexts": {
    "chat": { "f7": "command:review", "y": "key:z", "x": null },
    "changes": { "w": "key:q" },
    "file": { "j": "key:down" },
    "vim": { "ctrl+n": "key:j" },
    "page:board": { "n": "action:board.new" }
  },
  "mouse": { "wheel-right": "agent.next", "wheel-left": "agent.previous", "middle-click": "palette" }
}
```

- **Contexts:** `chat` (the chat page), `file` (the open file has the keyboard, or the file page), `vim` (vim's normal mode, in the chat), `changes` (the Changes page: its keys are those of `view/changes-keys.ts`) and `page:<id>` (an extension page). Inside a context a key may be a plain character (`j`, `[`), `enter`, `esc`, `tab`, `space`, `backspace` or any name above, and may take keys the global map reserves.
- **Value:** an action (the same names as above, `command:`, `page:`, `modal:`, `action:`), `"key:<name>"` (the key acts as if you had typed that one, so a page's own key can be moved) or `null` (the key does nothing there). A context key wins over the global key in that context. In the chat, `vim` and `file` are looked at before `chat`.
- **Mouse gestures:** `right-click`, `middle-click`, `wheel-left`, `wheel-right`, `click:topbar` (a left press on the first row) and `click:footer` (on the last row). A bound gesture runs its action instead of its default (a bound `right-click` replaces `rightClickPaste`); it never acts under a modal, the palette or the keymap editor. Gestures need the terminal's mouse reporting, which is on by default.
- Unknown contexts, gestures, keys and actions are reported as `keybindings.json` problems (`/extensions`) and skipped; the rest applies.

### `api.key(key, run)`

Use the same key names, or a raw sequence. `run(actions)` gets `TuiActions`. An invalid key is reported and ignored.

Extension keys override `keybindings.json` and defaults; later extensions win. Nothing is replaced silently:

- `/keymap` marks both rows: "ctrl+o replaced <action>" and "ctrl+o is taken by extension x".
- `/extensions` lists the key under that extension.
- Two extensions on one key produce a problem naming the loser. The same applies to a terminal command or page id registered by two extensions.

Press `d` on `/extensions` to turn the selected extension off by name: terminal half through `disabledUiExtensions`, daemon half through `extensions.disable`.

`/help` lists the effective bindings (file and extensions included).

## Commands, pages, actions

`api.command(name, description, (args, actions) => void)`: `/name args` runs in the terminal with no daemon round trip. A last argument `{ argumentHint: "<version>" }` tells the prompt what to say after the name ([arguments](commands.md#arguments)). It appears in the slash suggestions (marked `:ext`) and the palette; picking it inserts `/name ` so arguments can follow. A name that is a built-in command or alias is refused. Extension commands run before `.mendcode/commands` of the same name.

### Open a full-screen page

`api.page(id, { title, render, onKey? })` uses the page standard (`view/page.ts`: title, rule, your body, `esc back`). Open it with `actions.openPage(id)` from a command or key, or the `page:<id>` action.

`render(ctx)` returns the body and runs every frame, so a resize lays it out anew:

| Context field | Meaning |
|---|---|
| `ctx.width` | Page width − 2 |
| `ctx.height` | Rows available |
| `ctx.breakpoint` | Terminal's width class |

`onKey(key, { close, redraw })` gets every key first and returns `true` when handled. Names match keybindings: `x`, `up`, `ctrl+o`, `alt+x`, `pgup`, `enter`…; typed-ahead text arrives one character at a time.

An unhandled `esc` closes the page. Mouse events are not forwarded. A page that throws while drawing closes and is disabled.

```ts
// `/note text` keeps a note; `/note` alone opens them on a page, where x clears them and esc goes back.
const notes: string[] = []
api.command("note", "Keep a note, or show them", (args, actions) => {
  if (!args.trim()) return actions.openPage("notes")
  notes.push(args.trim())
  actions.toast(`${notes.length} notes`)
})
api.page("notes", {
  title: "Notes",
  render: ({ height }) => notes.length
    ? notes.slice(-height).map((note) => [{ text: `• ${note}` }])
    : [[{ text: "No notes yet: /note <text>", fg: "muted" }]],
  onKey: (key, { redraw }) => {
    if (key !== "x") return false
    notes.length = 0
    redraw()
    return true
  },
})
```

### Open a modal

`api.modal(id, { title, render, onKey?, width? })` draws a card over the chat or open page. Open it with `actions.openModal(id)` or `modal:<id>`; `actions.closeModal()` closes it.

The card uses the palette's chrome (`view/modal-card.ts`, shared with `view/palette.ts`):

- Centered on the `panel` fill, with three columns of padding.
- A title row with `esc` on the right.
- Padding rows on a screen of 24 rows or more.

The transcript stays drawn around it. `render(ctx)` returns the body with a fresh context every frame, so resizing needs no listener.

| Context field | Meaning |
|---|---|
| `ctx.width` | Card's inner width |
| `ctx.height` | Rows it may take |
| `ctx.breakpoint`, `ctx.screen` | Terminal description |

Set `width` as columns (above 1), a terminal share (0 to 1), or `({ width, height, breakpoint }) => number`, asked every frame. A function that throws or returns anything but a positive number disables the modal.

Without `width`, the card matches the palette: 72 % of the terminal, 96 to 148 columns. It never exceeds terminal width less two columns; a terminal too small for a 16-column card closes it.

`onKey(key, actions)` receives the terminal's `TuiActions` (insert, submit, toast, open a page…) plus `close()` and `redraw()`. Return `true` when handled.

While open, the modal takes every key, named as for pages; typed-ahead and pasted text arrive one character at a time. Nothing reaches the prompt behind it.

| Event | Result |
|---|---|
| Unhandled `esc` | Close |
| `ctrl+c` | Always close; never quit from a modal |
| Mouse events | Dropped |
| Opening a page | Close the modal |
| Drawing or `onKey` throws | Close and disable for the session, like a page |

### Register a named action

`api.action(id, run, { title?, description? })` names an action. It appears as `action:<id>` in `keybindings.json` and `/keymap`, and under **Actions** in the palette (ctrl+p).

The palette shows `title`, or the id when absent, and `description`. `run(actions)` gets `TuiActions`, as a key does; a throw is reported and the action stays registered.

An id uses letters, digits, `_`, `.`, `:` or `-`. A later module's action with the same id wins, with the conflict listed in `/extensions`.

An id no loaded extension has produces a toast: `unknown action: <id>`.

### Add a sidebar button

`api.sidebarButton(id, render)` puts a button on the left list's top row, beside New chat. Name it in the profile's `sidebarButtons` as `ext:<id>` (the row is `newChat` by default, so nothing appears until you add it). `render()` runs only while the row is drawn and returns what the button shows now, or `undefined` to leave it out:

| Field | Meaning |
|---|---|
| `action` | Required. What a click or Enter runs: any key action of `keybindings.json` (`command:<name>`, `page:<id>`, `modal:<id>`, `action:<id>` for one you registered with `api.action`, or a built-in name such as `sidebar.search`) |
| `icon` | A glyph name of the set in use (`dot`, `ask`, `play`…, so ASCII gets its own variant) or a short literal, at most 8 characters |
| `label`, `count` | The words (at most 16 characters) and a number after them |
| `lit` | The button is on: underlined, and in ASCII between brackets |

The id uses lower case letters, digits, `-` and `_` (at most 32); a later extension's button with the same id wins, listed in `/extensions`. A throw turns the button off and reports it, like any renderer. The profile entry may override the icon and label: `ext:deploy|dot|Ship`. A widget extension registers its button next to its widget (`api.widget`, `api.view("sidebar:<id>")`) and points `action` at the page or modal that shows more.

```ts
// <data dir>/extensions/deploy.ts
export default {
  name: "deploy",
  tui(api) {
    let running = 0
    api.action("deploy.run", (actions) => { running++; actions.toast("deploying…") }, { title: "Deploy" })
    api.sidebarButton("deploy", () => ({ icon: running ? "running" : "play", label: "Deploy", count: running || undefined, lit: running > 0, action: "action:deploy.run" }))
  },
}
```

With `"sidebarButtons": "newChat,ext:deploy"` the row reads `+ New chat          ▶ Deploy`. See [sidebar](sidebar.md#the-button-row).

### Add to the built-in lists

Six calls add to or arrange lists MendCode draws itself. Each costs nothing until an extension uses it, and a callback that throws is reported on its extension while the list draws without it.

| Call | Adds | Where |
|---|---|---|
| `api.palette.provider(() => [{ id, title, hint?, keywords?, run(actions) }])` | up to 100 entries under **Actions** | the palette (ctrl+p). The provider is asked each time the palette opens, not on every key; `id` uses letters, digits, `_`, `.`, `:` or `-` and is yours alone |
| `api.help.section({ title, rows })` | a heading and `[key, what]` rows (a list, or a function asked each time the page draws) | the Extensions pane of `/help` |
| `api.settingsRow({ id, label, kind, choices?, maxLength?, section?, get, set })` | a toggle, a choice (2 to 12 `choices`) or a line of text (`kind: "text"`, at most `maxLength` characters, 80 by default, 200 at most) | `/customize` > Advanced > Extension settings: `←→` picks a row, enter turns a toggle over or moves a choice on, through your `set`; for a text row enter starts typing the current value and enter saves it (esc leaves it); you keep the value (in a file, in your own state), `get` says what it is now |
| `api.pageSection(page, { id, title, render })` | a titled block of rows (at most 60) | under any built-in page (`help`, `usage`, `sessions`, `settings`...) |
| `api.homeSection({ id, title, render })` | the same block, on the new-chat home | under what `welcome.below` draws, as many rows as the home has room for |
| `api.pageLayout(page, { hide?, order? })` | nothing: hides sections by id and puts the listed ids first | the built-in panes of the help page (`keys`, `commands`, `extensions`) and every section an extension added; the other built-in pages are lists whose selection belongs to their rows, so they take sections only |

```ts
// <data dir>/extensions/deploy.ts
export default {
  name: "deploy",
  tui(api) {
    let target = "staging"
    let notify = true
    let note = ""
    api.palette.provider(() => [
      { id: "deploy.preview", title: "Deploy preview", hint: target, keywords: "ship", run: (actions) => actions.toast(`deploying to ${target}`) },
    ])
    api.help.section({ title: "Deploy", rows: [["ctrl+x D", "deploy the preview"]] })
    api.settingsRow({ id: "target", label: "Deploy target", kind: "choice", choices: ["staging", "production"], get: () => target, set: (value) => { target = String(value) } })
    api.settingsRow({ id: "notify", label: "Notify when done", kind: "toggle", get: () => notify, set: (value) => { notify = value === true } })
    api.pageSection("help", { id: "deploy.status", title: "Deploy", render: () => [[{ text: `target: ${target}`, fg: "muted" }]] })
    api.homeSection({ id: "deploy.last", title: "Deploys", render: () => [[{ text: "last: friday", fg: "muted" }]] })
    api.settingsRow({ id: "note", label: "Deploy note", kind: "text", maxLength: 60, get: () => note, set: (value) => { note = String(value) } })
    // The help page without its Commands pane, Keys first.
    api.pageLayout("help", { hide: ["commands"], order: ["keys"] })
  },
}
```

A page with sections is drawn in the room they leave, so none of its own rows is cut; the sections take at most a third of the screen and follow the page whichever view draws it.

### Use terminal actions

| `TuiActions` method | Does |
|---|---|
| `submit(text)` | Sends text as the user; a `/command` runs as typed, keeping the prompt's draft |
| `insert(text)` | Inserts into the prompt |
| `openPage(id)` | Opens a page |
| `openModal(id)`, `closeModal()` | Opens or closes a modal |
| `openFile(path, lines?)` | Opens a workspace file in the [file viewer](file-viewer.md), at `{ from, to? }` |
| `toast(text, tone?)` | Shows a toast. `toast(text, { level?, action? })` with `action: { label, command }` or `{ label, run }` makes it actionable: Enter on it, a click, `F6` or Enter in its F4 detail runs it (see [notices](commands.md#notices)); it never runs on its own |
| `comments` | Comment actions below |

For `openFile`, a path outside the workspace, a missing file or a folder is refused with a toast and nothing is read.

### A responsive modal

`examples/extensions/branches.ts` (tested in `apps/cli/test/extensions-ui.test.ts` at 60, 100 and 160 columns): ctrl+x B, "Pick a branch"
in the palette or `"f6": "action:branches.pick"` in `keybindings.json` open it; the body puts a second column beside the names from the
`wide` breakpoint up.

```ts
// <data dir>/extensions/branches.ts
export default {
  name: "branches",
  tui(api) {
    const branches = ["main", "integration/all", "lane/ext-modals", "release/1.4"]
    let selected = 0
    api.modal("branches", {
      title: "Branches",
      // The whole terminal when it is narrow, half of it from 70 columns up (the card always leaves two columns free).
      width: ({ breakpoint }) => (breakpoint === "compact" ? 1 : 0.5),
      // Called every frame with the card's inner size and the terminal's breakpoint: no resize listener needed.
      render: ({ width, height, breakpoint }) => {
        const twoColumns = breakpoint === "wide" || breakpoint === "xl"
        const rows = branches.slice(0, Math.max(1, height - 1)).map((name, i) => {
          const mark = i === selected ? "› " : "  "
          const detail = twoColumns ? name.padEnd(Math.floor(width / 2)) + (i === 0 ? "default" : "") : name
          return [{ text: mark + detail, fg: i === selected ? "primary" : "text" }]
        })
        return [...rows, [{ text: "enter insert · ↑↓ move", fg: "muted" }]]
      },
      onKey: (key, actions) => {
        if (key === "up" || key === "down") { selected = (selected + (key === "up" ? branches.length - 1 : 1)) % branches.length; return true }
        if (key === "enter") { actions.insert(branches[selected]); actions.close(); return true }
        return false
      },
    })
    api.action("branches.pick", (actions) => actions.openModal("branches"), { title: "Pick a branch", description: "insert a branch name into the prompt" })
    api.key("leader+shift+b", (actions) => actions.openModal("branches"))
  },
}
```

### Every tier

Terminal extensions load at every tier. The terminal never asks the tier before discovery or import: `extensions` is a kernel feature ([tiers](tiers.md)).

Only these leave extensions out:

- `--pure` or `--safe-mode`.
- A remote attach.
- `disabledProfiles` or `/customize` → Extensions.

Commands, pages, modals, actions and keys work the same in minimalist, balanced and full. Commands and actions appear in the minimalist slash menu and palette too: they are your own.

The minimal view has no top bar or footer of its own, but draws an extension's `header.replace` and `footer.*` slots.

The view still decides how the transcript looks. Minimal tool cards are one-line rows, so `renderTool` bodies show in balanced and full.

### Comments on an answer

The user's comments on passages of an answer ([editor.md](editor.md#comments-on-an-answer)) are visible to extensions in two ways.

`actions.comments.list()` returns pending comments, each `{ n, quote, text, itemId? }`; `n` is the chip number.

`actions.comments.add({ quote, text })` adds one, for example "comment on this diff hunk". It returns `false` when:

- Comments are off.
- The quote or words are empty.
- Your limit (`commentMax`, at most nine) is reached.

A comment added by code is marked `of="context"` on the wire, never `earlier answer`, and has no passage in the transcript to mark.

`api.comments.beforeSend((message, { comments, note }) => string | undefined)` runs just before a message with comments is sent.

`message` is the complete envelope as built, including your `commentTemplate` and `commentEntry`. Return replacement text, or `undefined` to keep it.

Text before or after the envelope is allowed and shows as such in the transcript. Transforms run in load order and receive frozen data.

A transform that throws, or returns anything but a string or `undefined`, is disabled with a problem in `/doctor`.

The result must stay under 60,000 characters or the send is refused and the prompt keeps everything.

```ts
// <data dir>/extensions/comment-hunk.ts (examples/extensions/comment-hunk.ts)
export default {
  name: "comment-hunk",
  tui(api) {
    api.command("hunk", "Comment on a file's diff hunk", (args, actions) => {
      const [file, ...words] = args.trim().split(/\s+/)
      if (!file || words.length === 0) return actions.toast("usage: /hunk <file> <comment>", "warning")
      actions.comments.add({ quote: `diff of ${file}`, text: words.join(" ") })
    })
    api.comments.beforeSend((message, { comments }) => `${message}\n\nReviewed ${comments.length} ${comments.length === 1 ? "passage" : "passages"}.`)
  },
}
```

`api.redraw()` schedules a render; calls are coalesced with every other frame request.

## Diagram view

Open `/diagram [n]`, the `diagram.open` action or `ctrl+x i` to see the session's Mermaid diagrams full screen. The last diagram opens by default.

The chat draws at chat width and shows source when a diagram does not fit. This view draws at natural size and scrolls.

| Key | Does |
|---|---|
| Arrows or `hjkl` | Pan |
| `H J K L` and shift+arrows | Pan a page |
| `home`/`end` | Jump to corners |
| `+`/`-` | Zoom: overview, 100%, 200%, 300%; horizontal stretch keeps labels whole |
| `0` or `r` | Reset zoom and pan |
| `n`/`p` | Move between diagrams |
| `esc` or `q` | Close |

v1's Mermaid card has fit, zoom and pan but no rotate or flip, so neither exists here. The renderer loads the first time the view opens.

## Tests

`apps/cli/test/extensions-loader.test.ts` (discovery, trust, invalid modules, footprint), `extensions-slots.test.ts` (every slot at 60 and 100 columns, throwing renderers, `renderTool`, markdown), `extensions-ui.test.ts` (commands, pages, modals, named actions, the responsive context, every tier, redraw), `keybindings.test.ts` (parsing, remap, unbind, invalid entries, `api.key`, `action:` and `modal:`). Extension files in the tests are real `.ts` files in temp directories.

### Right sidebar example

```ts
export default {
  name: "project-note",
  tui(api) {
    api.slot("sidebar:project-note", ({ branch }) => [[{ text: branch ?? "No Git branch", fg: "primary" }]])
  },
}
```

Add `{ "type": "extension:project-note", "title": "Project", "options": {} }` to the [sidebar spec](sidebar.md). Sidebar slot ids use letters, digits, `_` or `-`; the same sanitisation, width limits and failure isolation as other slots apply.

## Per-role message chrome

`api.messageStyle("user" | "assistant" | "tool" | "meta", { icon?, lead?, label?, tint?, layout? })` overrides local role chrome.

| Option | Values or behavior |
|---|---|
| `layout` | `quiet` (inline lead) or `classic` (separate header) for user/assistant; tool/meta add a prefix above their default body |
| Icons/leads | Sanitized to four printable characters |
| `label` | Boolean or custom string |
| Tint | Boolean |

Later registrations merge. Existing cached messages refresh after reload. Local profile files are unaffected unless `settings.set` is used.

Completion metadata stays governed by `Message meta: off|compact|full`.

```ts
export default {
  name: "message-chrome",
  tui(api) {
    api.messageStyle("user", { icon: "◆", lead: "", label: true, tint: false })
    api.messageStyle("assistant", { lead: "•", label: false })
  },
}
```

Save the module in `<data dir>/extensions/message-chrome.ts`; the daemon reloads it automatically, or use `/extensions reload`.

## Three complete looks

Plain modules need no imports and can be placed directly under the user extensions directory. These examples are also exercised through the real app harness at 100×30 and 180×50; frames live in `.agents/runs/frames/ui-10/`.

### Pi-style icons, roles and header (`messages.ts`)

```ts
export default {
  name: "matrix-messages",
  tui(api) {
    api.messageStyle("user", { icon: "◆", label: "You", lead: "", tint: false })
    api.messageStyle("assistant", { icon: "◇", label: "Agent", lead: "" })
    api.slot("header.replace", ({ width }) => [[{ text: "MEND · Matrix workspace", fg: "primary", bold: true }], [{ text: "─".repeat(width), fg: "border" }]])
  },
}
```

### Clock and branch, two footer rows (`footer.ts`)

```ts
export default {
  name: "clock-branch",
  tui(api) {
    api.slot("footer.replace", ({ now, branch }) => [
      [{ text: new Date(now).toISOString().slice(11, 19) + " UTC", fg: "primary" }],
      [{ text: branch ? "Branch · " + branch : "No Git branch", fg: "muted" }],
    ])
    const timer = setInterval(() => api.redraw(), 1000)
    api.onDispose(() => clearInterval(timer))
  },
}
```

### Prompt chrome (`prompt.ts`)

```ts
export default {
  name: "prompt-console",
  tui(api) {
    api.prompt.chrome({ lead: "λ", border: "rounded", preset: "ascii-box" })
    api.slot("prompt.above", () => [[{ text: "Console · enter sends · shift-enter newline", fg: "muted" }]])
    api.slot("prompt.below", ({ state }) => [[{ text: "Session · " + state, fg: "secondary" }]])
  },
}
```

## Row SDK adapter (B38)

Opted-in `plugin` declarations also load `{ id, activate }` or `{ id, tui }` modules. Keep separate server/TUI
entrypoints when a server module imports the legacy schema helper. UI callbacks return `Line[]`, never JSX or
Solid/OpenTUI nodes. Native `renderTool`, `renderMessage`, `messageStyle`, prompt, widgets and settings APIs
remain available. `app.version` is the running version; `app.capabilities` lists the supported bridge surfaces.

```ts
import type { RowPluginAPI } from "@mendcode/extension-api/plugin"
export default {
  id: "review",
  activate(api: RowPluginAPI) {
    api.route.register([{ name: "review", title: "Review", render: () => [[{ text: "Local review" }]] }])
    api.command("review", "Open review", (_args, actions) => actions.openPage("review"))
    api.slots.register({ slots: { home_bottom: () => [[{ text: "Review", fg: "accent" }]] } })
  }
}
```

### Register bridge surfaces

| API | Does |
|---|---|
| `command.register(factory)` | Accepts slash names/aliases, keybinds and `onSelect` |
| `route.register` | Returns a disposer |
| `route.navigate` | Opens the registered page |
| `slots.register` | Maps home/session prompt, home bottom, home footer and sidebar slots to native surfaces; returns a disposer |
| `home_logo` | Maps to the whole native welcome replacement |

Registered pages use the shared bordered panel grid (one column under 70) and header hints. Lifecycle disposal aborts its signal and clears registrations.

The bridge supplies footer/widget runtime aliases. UI registration happens during activation, and edits use the existing live reload.

### Store plugin metadata

`metadata.current/get/getCurrent/list/patch` addresses plugin-owned session JSON through the daemon. The default is the visible session.

- `get({ sessionID })` resolves `{ data }`.
- `patch({ sessionID, patch: { status: "review" } })` persists a bounded 32 KB merge; null deletes a key.

Namespaces are separated by module id; cross-project session access is refused. This metadata is separate from the donor Agent View data model.

`/extensions` shows the plugin id, ABI, auth/provider registrations and errors in its selected panel.

Donor component trees, HTTP SDK methods, overlays, workspace adapters and Effect APIs need migration to the
native row/daemon interfaces. The adapter does not import the donor application or framework.

## View slots

`api.view(slot, renderer)` is one contract for every redrawable part of the terminal:

- Messages, tool cards, approval and question boxes.
- Prompt frame, top bar, session list, notices, footer and home.
- Panel widgets, slash menu, compaction card, turn status and tool rows.
- Every full-screen page (`page`), palette and cards (`overlay`), and rows around the prompt (`bar`).

Each slot receives plain data, returns span lines (or `undefined`), and falls back to the built-in after three faults. See [views.md](views.md).

**Warning:** View code is not sandboxed: installing one trusts its author.

```ts
// Read cards as one line with the line count; every other tool keeps the built-in card.
api.view("tool.card", (card) => card.kind === "read"
  ? [[{ text: "  read ", fg: "muted" }, { text: card.detail }, { text: ` · ${card.counts.lines ?? 0} lines`, fg: "muted" }]]
  : undefined)
```

### Open your own slot

The built-in slots are a closed list, but an extension can open a new one: a region of its own that other extensions fill. `api.defineSlot(name, options)` names it (`<extension>:<name>`, lower case, the first extension to define a name keeps it) and `api.drawSlot(name, model, size)` asks the views registered for it, from your page, modal or slot. Views fill it with `api.view(name, render)`, in any load order. The same guarantees apply as for built-in slots: plain data in, span lines out, a time budget, three faults and the view is off, nothing a view returns reaches a frame unchecked. A slot nobody fills returns `undefined`, so you draw your own default.

```ts
// weather:card is a region of this extension; any extension may redraw it with api.view("weather:card", ...).
api.defineSlot("weather:card", { label: "One weather card", maxRows: 3, actions: ["open"] })
api.page("weather", {
  title: "Weather",
  render: (ctx) => api.drawSlot("weather:card", { city: "Lima" }, ctx)?.lines ?? [[{ text: "Lima: sunny" }]],
})
```

`/extensions` lists the slots an extension defines (`defines:weather:card`) and the views that fill them.

### Footer segments, session figures and the quota view

Three more parts of the status area are open (docs/extension-platform.md):

- `api.footerSegment(id, render)` adds a footer segment. Place it in `footerRows` as `ext:<id>` (`/footer row 1 model ext:mood directory`, or `/customize` › Footer). `render(ctx)` gets the [slot context](#slots) (`ctx.width` is the room of the row) and returns one line of spans, a plain string, or `undefined` for nothing. It is asked only while a row names it, ranks and drops like any segment (rank 2), and a throw turns it off with one notice. The `id` is lower case letters, digits, `-` and `_`, at most 32; a later extension takes an id over from an earlier one (reported).
- `api.stat(id, render)` adds a session figure: name it `ext:<id>` in `topbarStats` (`cache,ctx,ext:mood`). `render(stats)` gets the same `SessionStats` as `api.stats()` and returns one line or a string.
- The `footer.quota` view slot draws the footer's quota segment: input `{ provider?, windows }` (the same readings as `api.usage().quota`, filtered to `provider` for `quota:<provider>`). Return one line to draw the segment yourself (`CODEX`, `CLAUDE` bars, a dot per window, a number), `undefined` to keep the built-in bars. The slot is looked up only while one is installed.

```ts
api.footerSegment("mood", (ctx) => [{ text: ctx.state === "working" ? "busy" : "calm", fg: "success" }])
api.stat("calls", (stats) => `${stats.calls} calls`)
api.view("footer.quota", (input) => [[{ text: input.windows.map((w) => `${w.window} ${w.leftPercent}%`).join(" · "), fg: "accent" }]])
```

The galaxy and the pet are open the same way: the `panel.galaxy` view slot draws the right panel's galaxy card from the graph's plain nodes and edges, and the `pet` view slot draws the corner pet from its phase (`idle`, `running`, `waiting`...); both fall back to the built-in drawing when you return `undefined`. The galaxy's Focus, Recent and Top cards are widget types of their own (`/panel widget focus`). See [views](views.md#panelgalaxy).

### Replace a built-in command or page

A name MendCode already has is never taken by accident: `api.command("help", ...)` is refused with a notice. Pass `{ replaces: true }` to take its place on purpose; yours runs instead of the built-in for as long as the extension is loaded, `/extensions` marks it `(replaces the built-in)` and `/doctor` lists it under "Replaced built-ins". Project extensions load only in a trusted folder, so a repository cannot replace a command without your trust.

```ts
// /help now opens this toast instead of the built-in help page.
api.command("help", "My help", (args, actions) => actions.toast("my help"), { replaces: true })
```

For a page, `api.page("usage", page, { replaces: true })` with the id of a built-in page (the name of its slash command) makes `/usage` open yours; an id that is no built-in page is refused.

## Slash command menu view

`api.view("slash.menu", renderer)` replaces the menu (`slashMenu` is its old name and still works) using the enabled catalog, query, selected
item, groups, effective layout and terminal size. It is synchronous and returns span lines;
the terminal keeps key handling, permissions and execution. Returning undefined uses the built-in
view. Three faults disable that renderer until reset or reload and the built-in layout draws with a notice. The runtime sanitizes
and clips output. See [the full contract and complete example](customize.md#replacing-the-slash-menu-view).
