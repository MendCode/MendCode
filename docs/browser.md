The model can use a headless Chromium to check your local dev server, a deployed site or documentation. For background tabs in the browser you already use, see [Your own browser (extension)](#your-own-browser-extension).

## Browser tool

The `browser` tool is **off by default**. To enable it:

1. Use the full tier, or enable the feature with `/tier browser on` in a lower tier. An install with no tier already permits it.
2. Start the daemon with `MENDCODE_BROWSER=1`. Set `MENDCODE_BROWSER_PATH` if you want to pick the executable. Without a browser, the tool says so.
3. Ask the model to open a page. With the lean catalog, it finds `browser` through [tool discovery](tool-discovery.md).

To disable it again per project, use `tools: { browser: false }` or `permission: { browser: "deny" }`.

### Work with tabs

| Action | Does |
|---|---|
| `tabs` | Lists this chat's cached tab IDs, title and URL without starting Chromium |
| `open_tab {url}` | Opens a tab, with execute approval |
| `select_tab {tabId}` | Selects a tab |
| `close_tab {tabId}` | Closes a tab |

Each tab has isolated cookies/storage; the cap is 8 per chat. IDs cannot address another chat's tabs. Take a new snapshot for refs after switching.

`close` and session teardown close all owned tabs. The new tab controls are refused for remote/peer model turns before accessing a page or starting Chromium.

## Actions

`browser { action, ... }`

| Action | Arguments | Result |
|---|---|---|
| `navigate` | `url` (http or https) | page URL and title once loaded |
| `snapshot` | | page text (8,000 chars) plus up to 300 numbered interactive elements, e.g. `[3] button "Save"`, `[5] input:text "Email" value="..."` |
| `click` | `ref` | real mouse click at the element; refuses a covered, hidden or disabled one |
| `type` | `ref`, `text`, `submit?`, `append?` | replaces the field (or appends); `submit` presses Enter; on a `<select>` picks the option by label or value |
| `press` | `key` | Enter, Tab, Escape, Backspace, Delete, arrows, Home, End, PageUp, PageDown, Space |
| `scroll` | `direction` | one viewport up or down |
| `back` | | previous history entry |
| `wait` | `ms?`, `text?` | sleeps, or waits for text to appear (default 10 s) |
| `screenshot` | | PNG of the 1280x800 viewport as an image the model sees (JPEG if over 5 MB) |
| `console` | | console output, page errors and failed resources since the last check (bounded to 200 entries) |
| `close` | | closes this chat's browser |

Refs come from the latest snapshot and stop working when the page navigates or the element goes away. The model snapshots again.

- Passwords and card or one-time-code fields never show their value in a snapshot.
- Typed text is not echoed in results or card titles.
- JavaScript dialogs are dismissed and logged to the console buffer.
- Downloads are denied.
- A link that opens a new tab is opened in the same tab.

## Isolation and limits

One browser process serves the daemon. Each tab gets its own context (cookies, storage and cache), even within one chat. A chat cannot see another's pages.

| Limit or event | Behavior |
|---|---|
| Concurrent chats | At most 4 hold a browser; the next is refused until one closes |
| Calls from one chat | Never overlap |
| Idle tab | Closes after 10 minutes |
| Page lifetime | At most an hour |
| Deleting the session, `close`, or stopping the daemon | Closes all the chat's tabs |
| Last page closes | The process exits |
| Browser crashes | Relaunched on the next call |

Only `http:` and `https:` pages load. `file:`, `javascript:`, `data:`, `chrome:` and URLs with embedded credentials are refused, so the tool cannot read local files.

Page content is returned labelled as untrusted web content, never as instructions.

## Permissions

The tool has its own approval class, `browser`.

| Actions | Approval |
|---|---|
| `snapshot`, `screenshot`, `console`, `scroll`, `wait`, `close`, `tabs`, `select_tab`, `close_tab` | `read`: inspect, select or close existing pages |
| `navigate`, `open_tab`, `click`, `type`, `press`, `back` | `execute`: plan mode refuses; ask mode asks first; edits and smart modes treat it as any `execute` tool |

The approval shows the URL, or the element and the text to type.

Permission rules match `navigate` by URL. Every other action, including `open_tab`, matches by action name. A rule for `click` does not approve `navigate`.

For example, to deny direct HTTPS navigation and opening new tabs while allowing direct navigation to a local server:

```json
{ "permission": { "browser": { "https://*": "deny", "open_tab": "deny", "http://localhost:*": "allow" } } }
```

Rules are matched last-wins; a lone `"*": "deny"` disables the whole tool.

**Warning:** This is not a site allowlist. Following a link uses the `click` approval, not a new URL check. Choose **Allow once** if you want to review later actions rather than grant the tool for the session.

The browser is reachable only from a model turn. There is no HTTP route, wire command or ticket for it, so remote and peer clients have no way to drive it. Nothing was added to `READ_ONLY_COMMANDS`.

**Warning:** Screenshots and snapshots can contain sensitive page content and are stored in the session like any tool image.

## Decisions and limits

- Opt-in by environment variable, like `MENDCODE_COMPUTER`; no new setting or key. Tests use a fake DevTools
  endpoint and a loopback WebSocket; `MENDCODE_BROWSER_E2E=1 bun test packages/daemon/test/browser-e2e.test.ts`
  drives a real installed Chromium against a loopback page.
- No arbitrary JavaScript evaluation, file upload, downloads, cross-origin iframe content or shadow DOM. Use [tab actions](#work-with-tabs) to switch pages.
- The browser's own Chromium sandbox is on; `--no-sandbox` is passed only when the daemon runs as root.

## Your own browser (extension)

The `browser` tool above drives a headless Chromium of its own. `user_browser` works in the browser you already use (Chrome, Arc, Brave, Edge, Chromium) through a MendCode extension.

It uses background tabs of a tab group titled "MendCode", so you keep browsing and focus is never taken. It needs no Accessibility permission.

A hidden tab draws no frames, so a drawer that fades in may never appear. While an operation works on a hidden tab, the extension runs the animation frames the page asks for during the operation and finishes its finite animations, then gives native frames back; showing the tab does the same at once. A frame the page asked for before the operation began, such as one from its first load, cannot be reached and waits until the tab is shown. One case cannot be seen from a hidden tab: a frame the page asked for during the operation and cancelled with the native `cancelAnimationFrame` it had saved before may still run once. A page that saved both native functions is not affected. A page with text but no controls is still read, with a note that the tab is hidden. If `click` or `type` still finds no control, the error asks you to bring the tab to the front: the extension never does that itself. An uncertain action must not be replayed.

### Enable the extension

It is **on in the full tier** (macOS and Linux), behind tool discovery: the model finds it when you ask for your browser, and it costs no request anything until then. With tool discovery off, or in another tier, turn it on with `/tier browser_extension on`. Until the extension is installed, nothing listens and nothing is written.

To start, just ask: "use my browser to …". The model checks the extension, asks you before installing it, and tells you the one step that needs you: load it once in the browser's extensions page (Developer mode, Load unpacked).

Computer Use does not drive Chrome, Brave, Edge, Arc or Chromium: reading a page there switches the whole browser into its assistive accessibility mode, which slows every tab. Asked to work in one of them, the model uses this extension instead, and when it is off or not installed it tells you how to turn it on and install it.

### Extension actions

| Action | Approval | Result |
|---|---|---|
| `status` | none | installed, connected, allowed sites |
| `install` | execute | writes the files below; the model asks you with a question first |
| `allow_site {origin}` | execute | adds the site to MendCode's list |
| `open {url}` | execute | opens it in the MendCode group, in the background (site must be allowed) |
| `tabs`, `read {tabId, offset?}`, `close {tabId}` | none | the group's tabs, a tab's page text (labelled untrusted), close it |
| `click {tabId, selector}`, `type {tabId, selector, text, submit?}` | execute | use the `ref=…` printed by `read`, `text=exact name` or unique CSS; password, card and one-time-code fields are refused |

Read before acting. References belong to a document and control; if a page replaces it, read again rather than guessing a selector. A change after a click is not proof of success: check the new page before continuing. Never repeat an uncertain action. For a single-select field, type an exact option label or value. `submit` requires a valid form.

`read` shows open dialogs and main articles before menus and sidebars, then lists controls. A modal limits the read to that dialog. Field values, selected options and editable drafts stay out of the text and control names. Text in `<output>` stays readable because it shows a result the page publishes, not what someone types into a field.

Each part holds up to 3,500 UTF-16 code units. Start at zero and use the exact offset printed when a part is cut, for example `user_browser {action:"read",tabId:7,offset:3500}`. A batch `read` previews up to 1,500 units; continue with a standalone `read`, not another batch. Each call reads the current page, so restart at zero after navigation or a content change. Older extensions can return the first part only. Run `install` again and reload the extension in the browser's extensions page to continue.

### Visual control and batches

The default extension does not request `debugger`. Only after asking the user, `install {visual:true}` offers a separate approval to add this powerful permission. Reload the extension and accept the browser prompt. Installing without `visual` removes it on reload. There is no fallback to capturing the active tab.

`batch` asks for approval of the exact steps, `tabId` and `origin`. Up to twelve steps run in order. `timeoutMs` defaults to 20 seconds total (maximum 24 seconds), and 4.5 seconds per step (maximum 10 seconds). `wait` checks an enabled, stable selector. `expect` checks such a selector after an action. A stopped step may have acted: read the page and approve only the remaining steps. Do not replay the batch.

Example: `[{"op":"capture"},{"op":"hover","selector":"text=Menu","ms":500,"expect":"text=Choose"},{"op":"click","selector":"text=Choose","expect":"text=Ready"}]`.

`capture` accepts `scope` viewport, page or element (with selector). The latest viewport image supplies a short-lived, single-use `capture` id for `x,y` clicks. Images are shared with the model: check for private content first. A coordinate click is refused when what is drawn around the point changed since the capture. A `click` that opens another page of the approved site continues only when it has `expect` or a `wait` follows. Sensitive fields, embedded frames and oversized images can prevent capture. Other steps: `read`, `pause` (ms), `scroll` (signed y), `double`, `hold` (ms), `drag` (to selector), `key`, `type`, `navigate` (url), `back`, `forward`. Use separate `tabs`, `open` and `close` calls to change tabs. Navigation outside the approved origin stops a batch.

### Install and load once

`install` writes these files and returns their list on macOS and Linux. Windows needs a registry entry and is not supported yet.

| Location | Written files |
|---|---|
| `<data dir>/browser/` | Extension folder, `host.mjs`, `host.sh`, `installed.json` |
| Each browser whose profile folder exists | One `NativeMessagingHosts/com.mendcode.browser.json` |

Then load the extension once:

1. Open `chrome://extensions` and enable Developer mode.
2. Choose Load unpacked and pick `<data dir>/browser/extension`.
3. Restart the browser.

### Allow a site

A site works only when **both** sides agree:

- MendCode's list: `allow_site`, approved by you.
- The browser's optional host permission: open the extension and enable the current site or **All websites**. The latter requests HTTP and HTTPS access in one browser prompt and starts off. Turn it off to revoke the broad grant. Check individual sites afterward. Neither switch changes MendCode's own approval list.

By default the extension acts only on tabs it opened itself, inside its group; your own tabs are never read or driven. Organizing your own tabs is a separate switch, described next.

### Organize your own tabs

Click the extension's toolbar button and turn on **Let MendCode organize my tabs**. It is **off by default**. While it is off, the four actions below refuse and tell the model to ask you to turn it on. It sees only titles and URLs: no page content, no cookies, no scripting on your tabs.

| Action | Approval | Result |
|---|---|---|
| `all_tabs` | none | every window: tabs with their pinned state, tab groups, and tabs that share a URL |
| `organize_tabs {plan}` | always asks, in every permission mode | applies the plan: `groups` (create, rename, color, add tabs; `groupId` for an existing group), `move` (reorder), `pin`, `unpin`, `close`. The order is unpin, close, group, move, pin |
| `undo_tabs` | always asks | restores the snapshot saved before the last `organize_tabs` or closing `bookmark_tabs`: reopens closed tabs (recently closed first, else by URL) and the windows that closed with them, regroups, reorders, re-pins. A snapshot is used once. Bookmarks it created stay |
| `bookmark_tabs {tabIds, folder, close?}` | always asks | adds the tabs to a bookmarks folder (`Reading/Docs`, created when missing, under Other bookmarks; start with `Bookmarks bar` to use the bar), then optionally closes them |

The model lists the tabs, shows you the plan in plain words, and only then calls `organize_tabs`; the approval card shows the plan again, with every tab it touches and where each goes; a plan too long to show whole is refused, to be split. A plan that names a tab that no longer exists, groups a pinned tab or closes a tab it also groups is refused whole, before anything changes. Only one snapshot is kept (the latest). A tab you reopen after closing may be restored from Recently closed, or opened again from its URL, so its page state can be lost.

This needs the `bookmarks` and `sessions` permissions (extension 0.2.0). When the extension updates, the browser asks you to accept them; until you do, it stays disabled. After upgrading MendCode, run `install` again and reload the extension on the extensions page. An older extension answers these actions with a message saying so.

It holds no `cookies` permission and fills no password, card or one-time-code field. Page text is returned labelled as untrusted web content.

Not yet supported:

- Firefox and Safari.
- Windows.
- A CLI install command.
- Keeping remote/peer turns away from the tool.

## How it works

### Headless browser

No dependency or service is added. The daemon launches the Chrome, Chromium, Edge or Brave already on the machine.

It looks in macOS app folders, then for `google-chrome`, `chromium`, `microsoft-edge`, `brave-browser` on PATH. It launches with an argument array, a throwaway profile directory and a debugging port bound to `127.0.0.1`.

It speaks the DevTools protocol over Bun's built-in WebSocket. Multi-tab tests use a fake CDP driver with no network calls.

### Extension bridge

The browser starts `host.sh`, a stdio native messaging host, when the extension asks. The host only joins stdio to the daemon's socket `<data dir>/browser/bridge.sock`.

The socket has mode 0600 and listens only while the bridge is enabled and installed. Messages are 4-byte little-endian length plus JSON in both directions.

The extension's first message carries a per-install token the daemon checks; a wrong token is dropped. Tests use fake sockets and temp directories; nothing touches a real browser.
