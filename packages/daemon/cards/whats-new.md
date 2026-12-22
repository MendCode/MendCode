---
summary: what changed in a version and which changes fit you
docs: whats-new, release, tiers, today
aliases: whatsnew, changelog, release-notes, new-version, what-changed, update-notes, today, daily-brief
---
For: "MendCode vX.Y.Z is installed ... tell me which of these changes I should use" (the prompt on every release page), "what is new in MendCode", "what changed in this version".

That pasted prompt is read only. Answer it:
  1. The changes: the release page it names (fetch it when a web tool is available), else ask the user to open /changelog (balanced, full) and paste the part they care about. Never invent changes.
  2. What the user does: their memories (memory tool, list), their recent sessions (sessions tools: titles and summaries), their settings (mendcode_settings get).
  3. At most five changes that fit what they do, one or two short sentences each, in the user's language. Name the command or setting each one uses. Change nothing: if they want a setting, they ask, and mendcode_settings propose shows it for their Apply.

The user types: /whatsnew (highlights of this version picked for their setup, with an example and buttons, and every change with / to search; no model call) · /whatsnew all (every change) · /changelog (highlights per version, new since the last look marked). In /whatsnew, p asks a model for suggestions, after its cost and a second p. Feature whats_new: balanced and full; /tier whats_new on|off. Minimalist has only the release page's prompt.

What p in /whatsnew sends: this project's saved memories, the settings in effect with secrets hidden and recent session titles, only to the provider of the model the call runs on (the aside role, else the session's model). Local terminals only. Counted in /usage as the whatsNew role.

The model's answer is saved in whats-new-cache.json of the data directory under the version and the newest changelog section's hash: p again calls no model until either changes. Which highlights were seen, tried or put away ("not for me") is kept in tui/whats-new.json; "not for me" hides one for good.

Not possible: a changelog of a version newer than the running build (it is packed into the build), applying a pick without its preview and confirmation, or changing settings from the pasted prompt alone.

Starting the day or coming back after time away: /today (the user types it) opens one chat per day with a brief of what was done since yesterday per project, what waits for them and pending memories as groups. In that chat they ask to accept or decline memories, to decide a project's or a kind's memories from now on, and to report or check something in every Today; only that chat has the today tool that does it, and those requests are kept in today.json of the data directory (Today chats older than 14 days are listed in today-past.json, so lists keep them under Today). Local terminals only; the brief runs on the main model.
