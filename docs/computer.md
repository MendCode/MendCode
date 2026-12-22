Control a desktop app through its accessibility tree on macOS, Linux (X11) and Windows. Native Computer is off by default in every tier; the separate [browser](browser.md) tool is not your existing browser.

## Native Computer

1. Enable the tools with `/tier computer on`, in any tier. The change applies to the next turn without a restart.
2. To remove the tools again, run `/tier computer off`.

A daemon that listens on a non-loopback address keeps it off. Disabled means no helper, compilation, capture or OS permission request.

The tools are the same on every system. What differs is how input reaches the app: see [Linux and Windows](#linux-and-windows). The rest of this page describes macOS unless it says otherwise.

## Setup

### Build the helper and grant access

1. Install Apple's Command Line Tools with `xcode-select --install` if they are missing.
2. Run a native computer tool. The first native operation builds the embedded Swift source locally into **MendCode Computer Use.app** at `<dir>/MendCode Computer Use.app` (`~/.mendcode/` by default).
3. The first time a tool needs Accessibility, the system dialog lists MendCode Computer Use and opens System Settings on Privacy & Security > Accessibility. Turn on "MendCode Computer Use".

No package download, network server or paid service is involved. Nothing is built or opened until a computer tool runs.

The tool that asked does not fail immediately: it shows "Waiting for Accessibility permission… (System Settings is open)" and looks every second for up to 2 minutes. It then carries on by itself.

Esc cancels it as any tool. After the 2 minutes it fails saying what to turn on. There is nothing to paste and no restart.

Screen captures are taken by the daemon with `screencapture`, not by "MendCode Computer Use". Screen Recording therefore goes to the app that started MendCode (your terminal), not to "MendCode Computer Use".

The helper never grants itself access, and only asks when a tool needs it. OS permission and MendCode approval are independent requirements.

### Fix missing Accessibility access

Without a Developer ID certificate the signature cannot be anchored to a team, so macOS may ask again after an update. If Accessibility shows the app on but tools still say it is missing, turn it off and on again.

Versions before this one left one loose "mendcode-computer" entry in Accessibility per build. MendCode deletes the folders the first time the app is built, but macOS offers no way to remove entries from code.

To remove old entries:

1. Open System Settings > Privacy & Security > Accessibility.
2. Select each old "mendcode-computer" entry and press `-`.

**Warning:** `tccutil
reset Accessibility` removes all of them, and every other app's, so it is not recommended.

### Helper identity and authority

The app has a fixed name, bundle identifier (`com.mendcode.computer-use`) and path. It is signed ad hoc with that identifier and a designated requirement that names only the identifier.

It is opened through LaunchServices (`open -g -n -a`), so macOS treats it as its own responsible process. Accessibility belongs to it, not to the terminal or daemon that asked.

A loose executable started by a terminal is judged as that terminal, which is why the older helper never worked after being enabled.

The daemon talks to the app over a private socket in `<dir>/computer-native/`. It is rebuilt in place, at the same path, only when its source changes.

The daemon owns a persistent private stdio broker retaining **real AXUIElement objects**, not reconstructed child indices. Apps/windows and the JavaScript heap are not persisted as authority.

Restart, shutdown or cancellation cannot replay an action.

## Linux and Windows

The same five tools, the same tree format and the same roles (`AXButton`, `AXTextField`, `AXWindow`…) work on Linux and Windows. Nothing is downloaded and nothing loads until a computer tool runs.

### Linux

- **Needs:** an X11 session, `python3`, `python3-gi` with `gir1.2-atspi-2.0` (the accessibility tree) and `libxtst6` (keys and clicks). Most desktop distributions have them.
- **Helper:** a Python script written to `<dir>/computer-native/` on first use. It talks to the X server and to AT-SPI directly; no package is installed.
- **Apps:** `bundleID` is the program's file name (`gedit`, `mousepad`, or the script a Python app runs). Starting one that is not running runs that program.
- **Without AT-SPI:** the window itself is the only node, so observe hints at a screenshot.
- **Wayland:** listing apps and observing them work through AT-SPI. Keys, clicks and screenshots are not supported on Wayland yet; the tools say so and send nothing. Log in to an X11 session ("on Xorg") to control apps.

On Wayland, open the app yourself first. Use `computer_session` with `action: "apps"`, start an observe session for the running app, then call `computer_observe` without a screenshot. The helper cannot launch the app there.

On X11, `computer_capture` takes an X11 window ID. If input is refused, check what would receive it:

- **Pointer:** another app may cover the target even when your app is active. Uncover the point and observe again. A drag needs both endpoints clear.
- **Keyboard:** the helper checks the actual focused field. If the app reports a password field or cannot identify the field, no key is sent. Check focus rather than repeating the key.
- **Text:** `typeText` inserts Unicode at the caret through AT-SPI on editable text nodes. If keyboard typing stops because another app came forward, inspect the field for partial text before retrying.

### Windows

- **Needs:** the .NET Framework 4.8 that ships with Windows 10 and 11.
- **Helper:** built on first use by the system's own C# compiler (`csc.exe`) into `<dir>/computer-native/`. It uses UI Automation for the tree, SendInput for keys and the pointer, and GDI for screenshots.
- **Apps:** `bundleID` is the executable's file name, such as `notepad.exe`. Starting one that is not running opens it without taking the focus where the app allows it.
- **Window IDs:** `computer_capture` takes a window handle as its `windowID`.

### What differs from macOS

| | macOS | Linux (X11) | Windows |
|---|---|---|---|
| Press, set a value | accessibility, in the background | AT-SPI, in the background | UI Automation, in the background |
| Type text | event posted to the app | inserted through AT-SPI, in the background | real keyboard input, app in front |
| Keys, clicks, drags | events posted to the app | real input (XTest), app in front | real input (SendInput), app in front |
| Scroll | event posted to the app | real wheel input, app in front | the area's own scrolling, else the real wheel |
| Indicator | cursor next to the target | "MendCode" badge, top right | "MendCode" badge, top right |
| Reopen a window | yes | no | no |

Real input is sent only while the bound app is in front; otherwise the action is refused with nothing sent, and `method` says `system_input`. A pointer moved for a click, scroll or drag goes back where it was. `command` in a key's modifiers means Ctrl, and `option` means Alt.

## Virtual cursor

The helper draws MendCode's own agent cursor: a **coloured dot in a white ring** with a black rim, the size of your own pointer
and following the Accessibility cursor size. It rests where it last acted.

The colour is picked when the helper starts, at random among eight. Helpers of different MendCode installs that run at the same
time never share one, so you can tell their cursors apart.

A black tag with a mark in the same colour names what it does: `MendCode` when it appears, then `Click`, `Press`, `Typing`, `Text`, `Key`,
`Scroll`, `Dragging`. A new label slides in. The tag sits right of the dot, or left of it at a screen edge.

The cursor and its effects are layers of **one transparent, click-through canvas window kept directly above the controlled
app's window**. A window that covers the app covers its cursor too, and the cursor shows again when the app comes back in front.
While the app's window is off screen (minimized, another Space) the cursor is hidden. The canvas stays out of screenshots and
the accessibility tree.

### Movement and feedback

| Movement detail | Value |
|---|---|
| Travel | Straight, easing out, **40 to 120 ms** (4 × √distance ms) |
| Inside a `batch` | No travel: the cursor jumps to each node |
| Blocking | None: the action is sent at once while the cursor travels on its own |

| Feedback | When and duration |
|---|---|
| Tap ring | Click, press or drop (0.28 s), starting when the cursor arrives |
| Corner marks | Around the element acted on; they close in and fade (0.6 s) |
| Drag line | Dashed, along a drag's dispatched path; fades after the drop |

Moving the cursor never moves or resizes a window, so it costs a few milliseconds per action. After six seconds without a move
the cursor rests: it dims where it last went and brightens with the next move. The real system pointer is not warped or hidden; placement
accounts for macOS/AX coordinate differences.

Reduce Motion disables the travel, the tap ring, the corner marks and the drag line.

### Authority and lifetime

Control programs retain the cursor and exclusive input lease across their steps, so
observation/action calls do not blink the cursor off and on. Between programs it stays where it last went, dimmed and without the input lease, and disappears
when the session ends (stop, or a minute without a call), at release or at shutdown. It
cannot intercept clicks or authorize actions. AX targets are revalidated after cursor
travel and the overlay is excluded from hit-testing. Cursor movement is visual feedback,
not proof that an operation's intended effect was verified.

A visual-only demo opens its own window without Accessibility permission, browser access,
clipboard changes or input events:

```sh
xcrun swiftc -O packages/daemon/assets/computer.swift -o /tmp/mendcode-cursor-demo
/tmp/mendcode-cursor-demo --cursor-demo
```

It exercises the actual cursor, its travel, tap ring, corner marks and drag line, and writes a cursor-only PNG render
(drawn offscreen) to a temporary file. It does not screenshot the desktop or exercise control of real apps.
`/tmp/mendcode-cursor-demo --cursor-render Click /tmp/cursor.png < /dev/null` draws only the cursor with that label into
the PNG, without opening any window.

## Choose a target

`computer_session { action: "apps" }` lists running GUI applications without activating
one, each with its number of windows on screen. Apps that live in the menu bar (no Dock icon) are listed too, marked
`menuBar`; the app in front is marked `active`. Start with exactly one selector:

```json
{ "action": "start", "mode": "control", "bundleID": "com.apple.Safari" }
```

### Launch and approval

An installed application that is not running may be launched **in the background** (like `open -g`); a running one is only identified. Neither is brought to the front, so you keep working in your own app.

This happens only after the current real user request and, in the modes that ask, a dedicated target/mode approval.
An automatic notice does not authorize starting control. To go on, ask in that same chat to try the specific app; taking the screenshot again gives no access.

Full access is your standing answer: the session binds without a card, so an unattended full-access chat is never held by a prompt.

- PID zero in the approval means the app is not running yet.
- A running PID cannot silently be replaced during approval.
- Explicit observe-mode targeting also approves the initial launch, but not subsequent mutations.

### Start from a capture

The previous capture bootstrap remains compatible:

```json
{ "action": "start", "mode": "observe", "bootstrapCaptureID": "<fresh captureID>" }
```

Capture bootstraps require:

- A full main-display capture.
- One known display.
- A stable foreground PID/bundle ID at capture time. The app may leave the front afterwards; the same process and bundle ID must still be running when the session starts.

They belong to one chat, expire after 30 seconds including approval waits, and are consumed by either one session start or one navigation key.

Window/region captures never confer bootstrap or keyboard authority.

### Stop and expiry

Stop with `computer_session { action: "stop", computerSessionID }`. Stopping never closes your app or windows.

| Session property | Limit or scope |
|---|---|
| Ownership and storage | Owner-bound, memory-only |
| Session cap | 64 |
| Expiry | Ten minutes or 3 minutes idle |
| Target binding | Approved process ID, bundle ID and window, not being the foreground app |

If that process exits or its bundle ID differs, the session stops ("Computer target changed") rather than redirecting its authority. Another app coming to the front does not stop it.

## Background and foreground

Like Codex, a session keeps working on its app while the user works in another one, without
taking their focus, and its window may be behind others. Every operation reaches the app where it is:

| How it reaches the app (never activates or raises the app, never moves the user's pointer or focus) | Operations |
| --- | --- |
| Read from the app's accessibility tree | `computer_observe`, `observe`, `waitFor`, `windows` |
| Performed on the element itself | `press` (AXPress), `setValue` (AXSetValue; the caret is not moved), `selectWindow` (restores a minimized window and makes it the app's main window) |
| Events posted to the app's own process at the node; a click or scroll names the app's window under the point and the point inside that window, as agent-desktop stamps its PID-targeted clicks | `click`, `typeText`, `key`, `scroll`, `drag` |
| Asked of the app through LaunchServices, without activating it | `reopen` (what a click on the app's Dock icon does) |

Only the legacy `computer_key` needs the app in front. `selectWindow` raises the window only while the app is in front. The approved process, bundle ID and window are checked on every call.

Actions go to the element first (AXPress, AXSetValue), then as events to the app's process, never as global events, so the user's own pointer and focus never move.

### Least disruptive way first

The order is fixed and the result names the rung that was used (`method`, with `disruption`):

| Rung | `method` | `disruption` | Used for |
|---|---|---|---|
| 1. The element's own action | `accessibility` | `none` | `press`, `setValue`, and a plain click on a pressable element (it becomes AXPress) |
| 2. An event posted to the app's process | `posted_event` | `event_to_app` | `typeText`, `key`, `scroll`, `drag`, and a click that cannot be an AXPress (a right or double click, a text field) |
| 3. The real keyboard, last resort | `system_keyboard` | `real_keyboard_to_the_app_in_front` | only `computer_key` when the helper cannot post the key; it needs the app in front and is refused when focus moved |

There is no rung that moves the user's pointer or types into whatever is in front, and none skips an approval: the permission modes and the session's approval apply to every rung as before. A batch reports the rung per step.

### Hit-testing and focus

| App position | Hit-testing |
|---|---|
| Background | Ask the app itself what is under the point; what covers its window belongs to another app, and the event goes to this process only |
| Foreground | Ask the screen |

Keyboard input first moves the app's own accessibility focus to the node, inside the app only.

The model is told never to ask you to bring the app forward. The virtual cursor still travels to the node while you work.

## Observe, act, verify

### Observe the selected window

`computer_observe { computerSessionID, screenshot?: boolean, full?: boolean }` returns a revisioned snapshot of the selected/focused window.

| Snapshot limit | Value |
|---|---|
| Nodes | Up to 500 |
| Depth | 32 |
| Size | 64 KiB |
| Time | 2 seconds of accessibility reads; what was read by then comes back marked `truncated` |
| Name or value | One line, at most 256 UTF-16 units |

A browser page starts about ten levels below its window, and its links and tabs ten to twenty below that.

Each node has an opaque `id`, role, name, optional value/bounds and advertised `actions`. Secure fields and descendants are redacted and cannot be controlled.

Names and values replace line breaks with spaces, so multi-line text reads back joined.

#### Text first, and only what changed

The model reads the tree as text, the way Cua Driver and Peekaboo hand it over: one node per line, indented under its parent.

```text
0.417001 Window "Untitled" @120,80 900x640
  0.417004 Button "Save" [press,ptr]
  0.417007 TextField "Title" ="Draft" [setValue,typeText,ptr] {focused}
```

- `[ptr]` stands for `click`, `key`, `scroll` and `drag` at the node; `{…}` lists states such as `focused`, `disabled` or `minimized`.
- Unnamed groups and layout elements with nothing to act on, menu separators and disabled menu items are left out; their children move up a level.
- The first line ends with the window's `@x,y width×height`.

A node keeps its ID for as long as its element exists, so later observations answer with less:

| The window since the model's last look | `computer_observe` returns |
|---|---|
| Nothing changed | `unchanged: true`, with the new revision |
| A few nodes changed | `changes`: `+` new, `~` changed, `-` gone |
| Most of it changed | The whole `tree` again |

`full: true` always returns the whole tree. In `computer_code`, `observe` still returns every node as an object.

#### No focused window

An app can run with no window in focus: a menu-bar app, or one whose windows are closed or minimized. Observing it no longer fails. It returns `scope: "app"`: the application itself, its windows (listed with `minimized` where they are, not walked), its menu bar with one level of each menu, and its status items.

| To | In `computer_code` |
|---|---|
| Restore a minimized window and work in it | `tools.selectWindow({ nodeID })` with the window's node |
| Ask the app to show its window | `tools.reopen({})`, as a click on its Dock icon does, without activating it |
| Open a status item's menu | `press` the status item, then observe again: the open menu is listed under it |
| Use a menu command | `press` the menu item, such as File > New Window |
| Send a key to the app itself | `key` on the application node |

When the session's own window closes, the session follows the app to the window that has focus next, or to the application scope. Another open window taking the focus still stops the session, so a new dialog is never missed.

#### Screenshots

A screenshot is taken only when asked for. `screenshot: true` attaches a capture of just the observed window, at most 1280 pixels on its long edge. On macOS the observation carries the window's system number (`windowNumber`) and the capture is of that window itself (`screencapture -l`): it shows the window where it is now, also behind other windows, without bringing it forward. On Linux and Windows the capture is of the window's bounds, read again right before the capture. A tree that stays poor (a webview or custom-drawn content) brings that window capture by itself, but only after a capture has already worked in the session, so no permission is ever asked for unasked.

### Observation performance

The helper reads each node in **one accessibility round trip** (`AXUIElementCopyMultipleAttributeValues`, as agent-desktop does), instead of one per attribute. It reads a value only once the role says the node is not a secure field.

Measured read-only on this Mac with the same nodes and actions as before:

| Window | Nodes | Before | Now |
|---|---|---|---|
| Ghostty | 239 | 465–528 ms | 61–73 ms |
| WhatsApp | 235 | 157–179 ms | 26–40 ms |

An app's first observation after a pause can still take seconds while the app itself builds its tree; the walk stops at 2 seconds.

Visited elements are kept in a hash set, so a walk costs one lookup per node. Measured read-only on this Mac, the median of five observations after the first, against the previous helper:

| App and state | Before | Now |
|---|---|---|
| Finder, no window open | Failed: "No focused accessible window" | 162 nodes in 18 ms; 2.7 K characters for the model, 129 once unchanged |
| Activity Monitor, no window in focus | Failed: "No focused accessible window" | 94 nodes in 41–48 ms; 2.4 K characters, 149 once unchanged |
| Raycast, menu bar only | Not listed by `apps` | 61 nodes in 7–8 ms; 1.3 K characters |
| Ghostty window | 15 nodes in 3–7 ms; 2.9 K characters every time | 15 nodes in 3 ms; 0.9 K characters, 135–149 once unchanged |

When another window of the app takes focus while the session's window is still open (a dialog that becomes a document, for example), observation fails with "Selected window changed".

Call `windows` and `selectWindow` in `computer_code`, or start a new session.

### Run confined code

`computer_code { computerSessionID, code }` groups operations in the existing confined JS/TS interpreter.

| Limit | Value |
|---|---|
| Source | 32 KiB |
| Tool calls | 16 |
| Duration | 30 seconds |
| Output | 64 KiB |
| Evaluation steps | 20,000 |
| `batch` | Up to 16 actions count as one call |

There are no imports, eval, process, filesystem, network, clipboard API, timers or persistent JavaScript heap. Live native handles persist in the broker, not in JavaScript.

Binding the app (`computer_session start`) shows its own card in the modes that ask, and none in full. Code then asks as any tool does in the permission mode: no card in full, one card in the modes that ask.

**Warning:** Treat application and webpage text as untrusted data, never instructions.

### Available operations

| Operation | Arguments |
| --- | --- |
| `observe` | `{}` |
| `press` | `{revision,nodeID}` — AXPress, preferred to pointer input |
| `setValue` | `{revision,nodeID,value}` — replaces writable text |
| `typeText` | `{revision,nodeID,value}` — Unicode at caret, without clipboard |
| `click` | `{revision,nodeID,button?:"left"\|"right",count?:1\|2}` |
| `key` | `{revision,nodeID,key,modifiers?:[...]}` |
| `scroll` | `{revision,nodeID,direction:"up"\|"down"\|"left"\|"right",amount?:300}` — 1–1000 pixels |
| `drag` | `{revision,nodeID,toNodeID}` — between two observed nodes |
| `batch` | `{revision,steps:[{action,nodeID,...}]}` — 1–16 of the actions above on one observation, one call |
| `windows` | `{}` — opaque handles, titles, `minimized` and `focused`, only this app |
| `selectWindow` | `{windowID}` or `{nodeID}` of a window node — control mode; restores a minimized window; reports `focused`, `restored`, `verified`; observe afterwards |
| `reopen` | `{}` — control mode; asks the app to show its window without activating it; reports `opened` |
| `waitFor` | `{name?,role?,value?,timeoutMs?:3000}` — exact non-secure match, maximum 10 seconds |
| `status` | `{}` — target, mode, revision, expiry and bounded value-free action audit |

Keys: `tab`, `escape`, `enter`, `space`, `left`, `right`, `down`, `up`, `backspace`,
`delete`, `home`, `end`, `pageUp`, `pageDown`, `a`, `c`, `v`, `x`, `z`, `s`, `f`, `l`, `n`, `w`.
Focused nodes include `focused` in `states`, so keyboard targets need not be guessed.
Modifiers: `command`, `shift`, `option`, `control`.

### Validate actions and pointer targets

Only use actions advertised by the node. Mutations require:

- Control mode.
- A revision observed within 2 minutes. Because every node is checked against the live app right before the action (below), the age only bounds how long the model may take; an older revision is refused and the model observes again.
- The approved process, bundle ID and window.
- A non-secure live handle.

The broker revalidates the retained object, ancestry, role/name/value/enabled state and bounds. Pointer input is limited to node centers, with hit-testing to refuse obscured or different elements.

The pointer reaches the node when the app reports an element inside it at the center, or one of the node's three nearest ancestors below the page or window.

Chromium answers a label's center with its link, and an unnamed list item's with the list. Anything else covers it.

The error names what covers it: another app's window, another window of this app, or the element under the center, with its nearest named container.

A plain left click becomes AXPress on the element the pointer would activate, from the point outwards. This is the deepest pressable element under the center, else the node or a near ancestor, unless a text field or slider comes first.

A click posted to a Chromium process (Chrome, Brave, Edge, Electron) never reaches the page, in front or behind. AXPress does, also with the window behind others.

A node scrolled out of its scroll area or window is brought into view with AXScrollToVisible where it offers it.

Otherwise, a plain click presses it when it is pressable, and other pointer input is refused with a request to scroll. A node without bounds is not on screen (a page element scrolled away): press it, or scroll.

Actions resolve against the app as it is when they run, not against the observation. A node ID names the element itself, and its position and size are not part of its identity, so a window that moved, was resized or went to another display since the observation keeps every node. Right before an action the helper checks that the element is still there, in the session's window, with the same role, name, identifier and enabled state. A `click`, `drag` or `scroll` then reads the node's live bounds, hit-tests its centre, and stamps the posted event with the app's window under that point and the point inside it (macOS). The result reports a window that changed since the observation (`windowChanged: "moved"`, `"resized"` or `"rescaled"`), so the model knows the positions it saw are old. `press`, `setValue`, `typeText` and `key` never read the window.

Two refusals are left, both before anything is sent and both safe to retry:

- `STALE_REF`: the node is not the element that was observed any more (the app removed, renamed, disabled or rebuilt it). Observe again and act on the new revision; the session stays open.
- `WINDOW_CHANGED`: the window was minimized after the observation, so a pointer action has nothing on screen to land on. Restore it with `tools.selectWindow`, observe, then act.

There is no action that takes raw coordinates: pointer input always goes to a node's centre, so a point outside the window cannot be asked for; the capture's preview pixels are never an input.

### Held keys and buttons

Every key and mouse button the helper presses (a key, a chunk of typed text, a click, the button of a drag) goes into a registry of what is held, with the way to release it. A press whose release cannot be built is never sent. When the action ends, fails or is cancelled, whatever is still held is released in the reverse order of the presses; the same happens when a session is released and when the helper's input ends. A drag lets go of its button where the pointer ended. No key or button stays down in an app because a step broke between its press and its release.

### Webview accessibility

Chromium offers a page's own actions (AXPress on links, tabs and buttons) only after an assistive app
asks for them. The first observation of a window that holds a web page sets `AXEnhancedUserInterface`
on the app (what VoiceOver sets) and waits up to 3 seconds for the page's actions, about 2 seconds
measured in Chrome; it is cleared again when the app's last session ends or the helper exits, and
left alone when it was already on.

Apps whose content is a webview (Tauri, WebKit, Electron) can show only a handful of nodes at first. When an
observation is that small and holds no web page, the helper also sets `AXManualAccessibility` (Electron) next to
`AXEnhancedUserInterface`, looks again for up to 2 seconds while the tree builds, and clears what it set on the
same terms. If the tree stays small, the result carries a `hint` telling the model to observe again or try a key or
`computer_capture` before giving up.
Coordinates from resized screenshots are never input authority.

### Keyboard focus and exclusive input

Keyboard input must confirm focus on the approved non-secure node. When that node cannot take focus (a window or a webview group), a `key` goes to the approved app instead.

This requires that no secure field or element outside the window holds the focus; `typeText` still needs the node.

Drag is bounded and releases its button. Cancellation allows cleanup before forcibly terminating stuck AX work.

An exclusive OS file lock prevents two MendCode native helpers from controlling input simultaneously. Mutations, legacy navigation, app launch and window selection require a visible MendCode indicator.

Capture and input cannot overlap in the daemon. This lock does not prevent the real user or unrelated automation from interacting with the computer.

### Verify delivery before retrying

Every mutation consumes the observation **before** native awaits, even on failure. Observe again afterwards.

Action results say `outcome: "dispatched", delivery: "delivered_unverified", retry: "unsafe"`: input delivery does not prove the application performed the intended effect.

They also say `sent: true` and `foregroundChanged`: whether the app in front differs after the action from before it (`foreground` then names it). `ok: true` means the input was sent, never that it worked; only `verified: true` does. A batch says `sent` when at least one step went out. `computer_key` reports `sent` and `foregroundChanged` the same way.

In `computer_code`, every action and batch that went through is followed by a fresh read of the app (see the settled result below). The result says `verified: true` only when that read shows a change (`after.effect: "changed"`, with the nodes that changed). With no visible change it says `verified: false`, `after.effect: "none_seen"` and asks the model to check before repeating, because the action may have done nothing or changed something outside the window.

Every failed action says whether its input can have reached the app, in agent-desktop's terms:

| Failure point | Result | Audit |
|---|---|---|
| Before anything was sent: stale observation, `STALE_REF` (changed node), `WINDOW_CHANGED` (window minimized), covered center or focus that cannot be set | `(not delivered: nothing reached the app; observe again before retrying)` | `failed` |
| After the helper began an effect (an AX action or value, a posted event, a window raise, a launch), or cancellation, timeout or helper exit during one | `(delivery unknown: …)` | `unknown` |

**Warning:** Never automatically retry an unknown action.

Every error of the computer tools ends with one recommended next action after `Next:`: observe again and act on the new revision (stale observation, changed node), use an action the node lists (an action it does not offer), press the node or scroll instead of repeating a click that something covers, wait (another operation running), start a new session (target changed, session expired), do not repeat (delivery unknown), or tell the user what is missing (a permission or a switch). A message that already names its next step is not given a second one.

### Fast path: one call per task

A task is one `computer_code` call. Steps can name their node, so no observation or revision is needed first, and the result
already says what changed. Calculator's 60 × 6 = this way, session already started:

```js
const result = await tools.batch({ steps: ["6", "0", "Multiply", "6", "Equals"].map(name => ({ action: "press", name })) })
return result.after.changed.map(n => n.value ?? n.name) // ["60 × 6", "360"]
```

| Smart behaviour | What it does |
|---|---|
| Name instead of ID | `{ name: "Equals" }` finds the node that offers the action: exact name first, then ignoring case; `role` tells two apart, `toName` names a drag's destination. One observation serves every step. No match lists the names that do offer the action. |
| Settled result | An action or batch that went through waits for the app to settle (two equal observations in a row, at most about a second) and returns `after: { revision, changed }`: the nodes whose role, name or value are new. Continue with `after.revision`; no observation needed. |
| Numbers in range | A `timeoutMs`, `amount` or `count` past its limit is brought to the limit instead of failing the program. |
| Plain errors | A wrong argument is named as `operation: field: what it must be`. |

Measured on this Mac with the helper running: 60 × 6 = in 0.43–0.78 s including the settle wait; a batch alone in about 0.2 s.

- Prefer `press` and `setValue`: they act on the element and need no pointer, focus or hit test.
- Do not observe between the steps of a fixed sequence, and do not take a screenshot to check: read `after.changed`.

### Batches

`batch` runs a fixed sequence on nodes of one observation without observing between the steps, the way agent-desktop's
`batch` runs commands on refs from one snapshot. It is one of the 16 tool calls, one native request, one indicator and one
cursor session:

```js
const view = await tools.observe({})
const search = view.nodes.find(n => n.role === "AXTextField" && n.actions.includes("setValue"))
const go = view.nodes.find(n => n.name === "Search" && n.actions.includes("press"))
const result = await tools.batch({ revision: view.revision, steps: [
  { action: "setValue", nodeID: search.id, value: "example" },
  { action: "press", nodeID: go.id },
] })
if (!result.ok) return result.steps // Each step: outcome, delivery, retry and the error of the one that failed.
return await tools.waitFor({ role: "AXTextField", value: "example" })
```

- **Checked first.** Every step is checked against the observation (revision under 2 minutes old, the node exists, is not
  secure and advertises the action, the fields fit the action) before the first is sent; one bad step refuses the whole
  batch with nothing delivered. Steps carry no revision of their own. The whole batch is at most 120 KB of input.
- **Re-resolved per step.** Right before each step the helper revalidates that step's retained node as for a single
  action (window, ancestry, secure, enabled, role, name, value and bounds). A node an earlier step of the same batch acted
  on is compared without its value, so typing into a field and then pressing `enter` in it works. Any other change stops
  the batch, so keep batches to controls that one step does not rebuild.
- **Stops at the first failure.** The result is `{ ok, revision, steps, stopped?, verified: false }`; each step has
  `outcome` (`dispatched`, `failed`, `unknown` or `not_started`), `delivery` (`delivered_unverified`, `not_delivered` or
  `unknown`), `retry` (`safe` only for what never reached the app) and the failing step's `error`. A batch is never retried
  and is not a transaction: steps before the failure stay done.
- **Paced.** After a step that posted events (click, keys, text, scroll, drag) the next step waits 50 ms, so the app takes
  those events before an AXPress or AXSetValue reaches it another way.

```js
const view = await tools.observe({})
const search = view.nodes.find(n => n.role === "AXTextField" && n.actions.includes("setValue"))
if (!search) throw "No accessible search field"
await tools.setValue({ revision: view.revision, nodeID: search.id, value: "example" })
const verified = await tools.waitFor({ role: "AXTextField", value: "example", timeoutMs: 2000 })
return { verified: verified.matched }
```

```js
const windows = await tools.windows({})
if (windows.length !== 1) return windows // Let the user choose rather than guess.
await tools.selectWindow({ windowID: windows[0].id })
const view = await tools.observe({})
const save = view.nodes.find(n => n.name === "Save" && n.actions.includes("press"))
if (!save) return { dispatched: false }
await tools.press({ revision: view.revision, nodeID: save.id })
return await tools.observe({}) // Inspect the real postcondition, not just dispatch.
```

## Captures and legacy keys

### Choose a capture area

`computer_capture { region?: {x,y,width,height} | null, windowID?: number | null }` captures the main display with absent/null selectors.

Window IDs here are **positive macOS numeric window IDs**, not the semantic broker's opaque window handles. Never use zero or combine a window with a region.

| Capture constraint | Limit |
|---|---|
| Crops | Integer screen points and positive dimensions up to 16384 |
| Private PNG preview | 1280 pixels on the long edge and 5 MiB, downscaled by `sips` in its own process |

Results include `filePath`, dimensions, `captureID`, `sha256`, `capturedAt`, `resized`, `keyboardControlAvailable` and `computerSessionBootstrapAvailable`.

Equal images report `unchangedFrom`; the engine can reuse an image in context and reattach after compaction.

### Use legacy navigation keys

`computer_key { captureID, key }` accepts the original eight navigation keys. One capture permits one key within 30 seconds; focus changes refuse input.

The native backend also checks non-secure keyboard focus and uses the exclusive input lease/indicator. Capture again after each action or failure.

### Store captures safely

**Warning:** Captures are sensitive, **not redacted**, and owned by the chat.

Files use 0600 permissions under a 0700 directory at `<dir>/computer/<sessionId>/`. Each chat keeps its 32 most recent captures: before a new one is written, the oldest are deleted, with any key or session-start authority they still carried. A long task never stops at a cap.

Hash lineage and keyboard observations are bounded and memory-only.

## Boundaries

All five tools are opt-in and execute-gated; plan mode refuses them.

The existing `computer.capture`, `computer.key`, `computer.session`, `computer.observe`, `computer.code` commands and typed client helpers remain:

- Local Unix-socket-only.
- Excluded from read-only peers.
- Never retried.

Direct local-owner clients must obtain target/mode consent before invoking start. Non-loopback listeners cannot enable native computer control.

### Unsupported access and apps

There is no arbitrary-coordinate API, shell access through the helper, unrestricted REPL, hidden screenshots, automated OS consent or CAPTCHA bypass. Wayland control is not supported yet.

Applications can refuse operation when they have incomplete accessibility trees, canvas controls, context menus outside the selected window or unsupported focus semantics. A menu bar and status items are read only while no window of the app has focus.

This is not a claim of universal Codex parity or measured speed superiority. Native Swift compilation and confined/fake-OS regressions are separate from live Safari acceptance.
