---
summary: control desktop apps (macOS, Linux X11, Windows) or a headless browser
docs: computer, browser, tiers
aliases: screen, mouse, click, desktop, gui, chromium, headless-browser, automation-gui, accessibility-api
---
For: "open the Notes app and type something", "click that button", "test my site in a browser", "take a screenshot of the window". Two different things; pick by target.

A real desktop app: the computer tools (feature computer; macOS, Linux X11, Windows). Off until the user runs /tier computer on (no restart); if missing, say so and name that switch, not screenshot. macOS: first use compiles a Swift helper (xcode-select --install) and needs Accessibility for "MendCode Computer Use" (Screen Recording for captures), never granted by MendCode itself. Linux needs python3, python3-gi (AT-SPI), libxtst6; Wayland only observes. On Linux and Windows keys and clicks need the app in front.
  computer_session {action: apps|start|stop, ...}: lists GUI apps (no activation) and opens a session on one. computer_observe {computerSessionID, screenshot?}: a revisioned accessibility tree of the app. computer_code {computerSessionID, code}: a short confined program of operations (click, type, keys) that keeps one input lease; tools.batch sends up to 16 actions in one call. computer_capture {region?, windowID?} and computer_key {captureID, key} for screenshots and navigation keys. Binding an app asks once in the modes that ask; full access binds and acts without a card. In a browser a plain click on a link, tab or label presses it.
  Fast: one computer_code per task: tools.batch({steps:[{action:'press',name:'7'},...]}) finds nodes by name and returns after.changed.
  screenshot (plain macOS tool): the screen, the front window or a region as an image, at most 1600 px.

A web page or your dev server: the browser tool (feature browser, tier full, the user's MENDCODE_BROWSER=1; tools: { browser: false } turns it off per project). It launches the Chrome, Chromium, Edge or Brave already installed (MENDCODE_BROWSER_PATH picks one), headless, with a throwaway profile; it is not the user's own browser and has none of their logins.
  browser {action: navigate|snapshot|click|type|press|scroll|back|wait|screenshot|console|close, plus tabs, open_tab, select_tab, close_tab}: snapshot gives page text and numbered elements ([3] button "Save"); click and type take that ref and go stale after navigation, so snapshot again. Passwords and one-time-code fields are never shown. Downloads are denied; dialogs are dismissed. Limits: 8 tabs per chat, 4 chats with a browser, idle 10 minutes closes it.

Before promising either: read "On this machine now". If it says off, say what is off and the switch (/tier computer on; MENDCODE_BROWSER=1 when the daemon starts, full tier, for the browser); do not substitute osascript or a shell script for a click without telling the user.

Not possible: keys, clicks or screenshots on Wayland; reading the user's browser tabs or logins; typing into password fields of the page.

Approvals for each action: {{program}} docs permissions.

Check: a result says what was sent, not that it worked; observe after each action. Errors end with "Next:" and what to do.
