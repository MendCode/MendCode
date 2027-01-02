# Extension platform

One index for everything an extension or a profile can change in MendCode. Each row says where to read the details.

## What you can build

| You want to | Use | Details |
|---|---|---|
| Redraw a part of the terminal (message, tool card, approval, top bar, footer, home, pages, menus) | `api.view(slot, render)` | [views](views.md), [view slots](extensions-tui.md#view-slots) |
| Open a new region other extensions can redraw | `api.defineSlot(name, options)`, `api.drawSlot(...)` | [open your own slot](extensions-tui.md#open-your-own-slot) |
| Add a footer segment, a top bar figure, or draw the quota windows yourself | `api.footerSegment`, `api.stat`, view `footer.quota` | [footer segments](extensions-tui.md#footer-segments-session-figures-and-the-quota-view) |
| Draw the galaxy card or the corner pet yourself | views `panel.galaxy`, `pet`; widgets `focus`, `recent`, `top` | [views](views.md#panelgalaxy), [panel widgets](sidebar.md) |
| Restyle with a theme: colors, glyphs, notices, footer rows, top bar | profile settings | [theme authoring](theme-authoring.md) |
| Add a command, a full-screen page, an overlay card or a named action | `api.command`, `api.page`, `api.modal`, `api.action` | [commands, pages, actions](extensions-tui.md#commands-pages-actions) |
| Take the place of a built-in command or page | `{ replaces: true }` on `api.command` and `api.page` | [replace a built-in](extensions-tui.md#replace-a-built-in-command-or-page) |
| Bind a key | `api.key`, `keybindings.json` | [keys](extensions-tui.md#keys), [customize keys](customize-keys.md) |
| Add rows to the footer, sidebar, prompt or welcome screen | `api.slot("footer.right" ...)`, `api.widget` | [slots](extensions-tui.md#slots) |
| Add entries to the palette, a section to help, a toggle or choice to `/customize`, a block under a page | `api.palette.provider`, `api.help.section`, `api.settingsRow` (toggle, choice or text), `api.pageSection`, `api.homeSection`, `api.pageLayout` (hide or reorder the help panes and added sections) | [built-in lists](extensions-tui.md#add-to-the-built-in-lists) |
| Add a button to the left list's top row | `api.sidebarButton`, profile key `sidebarButtons` (`ext:<id>`) | [sidebar button](extensions-tui.md#add-a-sidebar-button) |
| Add a section to the left session list, or draw its New chat row | `api.view("sidebar:<id>", render)` placed with `sidebarSections`, view `sidebar.top`, profile key `sidebarNewChatLabel` | [views](views.md#sidebarid), [sidebar](sidebar.md) |
| Restyle the typed text in the prompt | `api.view("prompt.body", render)` | [views](views.md#promptbody) |
| Hide, reorder or put separators between transcript blocks | `api.view("transcript", render)` | [views](views.md#transcript) |
| Restyle the option rows of an approval or a question | `api.view("approval", render, { optionColors })` | [views](views.md#approval) |
| Add a segment to the working row | `api.slot("working.after", ...)` | [slots](extensions-tui.md#slots) |
| Give a tool design its own glyphs, or start one | `glyphs` in `tool-designs/<name>.json`, `mendcode tool-design scaffold <name>` | [tool design](customize.md#tool-design) |
| Restyle tool cards and assistant text | `api.renderTool`, `api.markdown`, `api.messageStyle` | [tool cards](extensions-tui.md#tool-cards-markdown) |
| Add a tool, a hook or a model to the agent | the daemon half, `daemon(api)` | [extensions](extensions.md) |
| Turn a script into a model tool | `tool_define`, `custom__<name>` | [script tools](extensions.md#add-a-script-tool-without-an-extension) |
| Recall relevant memories or propose a learning for review | `api.memory.recall`, `api.memory.contribute` | [extension results](extensions.md#memory), [package commands](memory.md#memory-for-packages) |
| Keep private session entries or notify another extension | `api.appendEntry`, `api.events.on`, `api.events.emit` | [entries and events](extensions.md#session-entries-and-events-between-extensions) |
| Add a server or route requests to a virtual model | `api.registerMcpServer`, `api.registerVirtualModel` | [servers and models](extensions.md#mcp-servers-and-virtual-models) |
| Read what the person typed in a chat (an approval in plain words), never model or agent text | `api.session.userMessages(sessionId, { since, limit })` | [extensions](extensions.md#sessions-model-effort-tools-messages) |
| Package a look, views and extensions to share | profiles | [packages and plugins](profiles.md#packages-and-plugins-are-profiles), [profiles](profiles.md) |
| Replace the whole terminal with your own program | `--tui CMD`, `tuiCommand` | [build your own](build-your-own-tui.md) |
| Build a separate client or app | HTTP and SSE | [client contract](client-contract.md) |

## Two ways to draw, one set of rules

Older extensions use the slot hooks (`api.slot`, `api.renderTool`, `api.renderMessage`, `api.markdown`, `api.messageStyle`), newer ones the view slots. They coexist, and a legacy name is the same part of the screen as a view slot:

| Legacy hook | View slot | Which one draws when both exist |
|---|---|---|
| `slot("header.replace")` | `topbar` | the legacy slot |
| `slot("footer.replace")`, `footer.left`, `footer.right` | `footer` | the legacy slot, inside the built-in footer |
| `slot("welcome.replace")` | `home` | the legacy slot |
| `renderTool(tool, render)` | `tool.card` | the view, then the legacy renderer for the kinds it leaves alone |
| `renderMessage(role, render)` | `message.user`, `message.assistant` | the view, then the legacy renderer for what the view leaves alone |
| `view("slashMenu")` | `slash.menu` | same slot; the old name still works |

Both live in one registry. A legacy hook is registered under an alias name (`@slot:<name>`, `@tool:<name>`, `@message:<role>`), keeps its own rules (a slot or renderer that throws is switched off at the first fault, the last answering extension wins for the replacing slots, tool renderers match by name or prefix), and is listed, owned, switched off and removed with the views of the same extension. The alias table above is the view slot each one stands for.

New work should use the view slots: they have typed input, one circuit breaker and time budget, and `mendcode view list` and `/customize` > Views show them. The slot hooks stay supported.

## Rules that hold everywhere

- **Opt-in and lazy.** A terminal with no extension files never loads the runtime; a view costs nothing until it is called.
- **Faults never reach a frame.** An exception, a promise, bad output or a call over budget is a strike; three strikes and the built-in draws again with one notice.
- **Later wins, and it is reported.** `/profiles` and `/doctor` list every name more than one module registers, and the built-ins an extension replaced.
- **Trust.** Extension code runs with your privileges. Project extensions load only in a trusted folder.
- **Reload.** Saving a module reloads it; see [live reload](extensions-tui.md#live-reload-and-agent-customization).
