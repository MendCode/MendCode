# What's new for you

Use the release notes, `/changelog` or `/whatsnew` to find changes you can use or configure. Every MendCode version lists its changes in [CHANGELOG.md](../CHANGELOG.md).

Choose where to read them:

| Where | What it shows | Model call | Tier |
|---|---|---|---|
| The GitHub release page (beta, stable, the Nightly) | the notes, then a prompt to copy into any session | none | every tier |
| `/changelog` | each version's highlights, what is new since your last look marked, the same prompt at the end | none | balanced, full (no tier: listed) |
| `/whatsnew` | what is worth trying first, each with an example and its command, and every change | only with `p`, after its cost | balanced, full (`whats_new`) |
| `/whatsnew all` | every change of the bundled changelog, searchable | none | balanced, full (`whats_new`) |

The changelog is packed into the build: nothing is fetched to show it.

Minimalist has no `/whatsnew`; use the prompt on the release page to get the same answer.

## Latest versions

- **v0.0.23** (2026-12-22): `ctrl+k` opens [Go to](sidebar.md#go-to) for chats, bots, projects and devices. `/new` opens it on Projects. Try [command hints](commands.md#arguments), [Git cards](layout.md#git-cards) and the examples in `/whatsnew`. See [the v0.0.23 notes](../CHANGELOG.md#v0023---2026-12-22).
- **v0.0.22** (2026-12-19): `/ports` forwards a hub port, `/btw` adds buttons and tool output, and [custom emoji](emoji.md) can be shared in packs. `/restart` switches to an installed build when you choose. See [the v0.0.22 notes](../CHANGELOG.md#v0022---2026-12-19).
- **v0.0.21** (2026-11-27): long prompts scroll inside their box, hub chats stream as they run, `sync follow on|off` keeps a hub level in step and `sync parity` shows what differs. See [the v0.0.21 notes](../CHANGELOG.md#v0021---2026-11-27) and [sync](sync.md).
- **v0.0.20** (2026-11-24): saved remotes and `remote setup` for a Linux VPS, session sync with a VPS, domain mode for several people, ACP models in `/model`, `mendcode upgrade` on Windows, and goals that wait for background commands. See [the v0.0.20 notes](../CHANGELOG.md#v0020---2026-11-24) and [VPS setup](vps.md).
- **v0.0.19** (2026-11-21): bots with their own page, memory and schedules, `+` on a project row for a new chat in that folder, `/today`, and Mermaid diagrams. See [the v0.0.19 notes](../CHANGELOG.md#v0019---2026-11-21) and [today](today.md).

Each version's full list is in [CHANGELOG.md](../CHANGELOG.md); the page above is the place for what you can use now.

## The copyable prompt

1. Find the short English request right under Install on a release page, before the folded details, or at the end of `/changelog`.
2. Copy it into any MendCode session. On a release page it also updates an older build first, with that channel's command:

```text
MendCode v0.0.3 is out. The changes are on https://github.com/MendCode/MendCode/releases/tag/v0.0.3.
If the MendCode I run is older (`mendcode --version`), update it first with `mendcode upgrade --channel stable`.
From my memories, my past sessions and my MendCode settings, tell me which of these changes I should use, know about or configure, given what I usually do.
Read only: do not change any setting unless I ask. Be brief.
Answer in my language.
```

The session answers in your language and changes nothing unless you ask it to afterwards. A settings change still goes through `mendcode_settings`, which shows it and waits for your Apply.

The release notes add the block themselves, so CHANGELOG.md carries no copy of it per version.

## `/whatsnew`

Run `/whatsnew` to see what is worth trying in this version. Nothing is sent to a model when you open it.

The header names the running version on the left and counts its changes by kind on the right. A version's changes are its own, its betas' and the unreleased ones; "more" counts those the changelog lists without a kind. Earlier versions are not counted there: they come after them in **Everything**.

| In the list | What it is |
|---|---|
| **For you** | Up to four highlights, the most striking first. |
| **Fixed for you** | Up to three fixes, with a green check. A fix of something you do not have is left out. |
| **Everything** | Every change: this version's by New, Fixed and Changed, then the earlier versions. `/` searches them all. |

From 100 columns the list is on the left and what you picked on the right: its example as you would see it on screen and its buttons, or the changes when you pick **Everything**. A narrower terminal shows the list first; Enter opens the detail and Esc goes back.

A dot marks what you have not seen and a hollow grey one what you have. The last row counts them: `● ● ● ○  3 of 4 seen`.

"Why you see this" appears only for something the terminal can count: your chats on a hub, the folders with a chat, your chats or your bots. A highlight about something you do not have goes after the others, and a command you tried from here goes last.

Press `p` to ask the model for suggestions from your setup. The keys' row shows the model and the estimated tokens first; `p` again sends the request and Esc cancels it. The suggestions then appear at the top of the list, with the tokens counted and the price when known. The rest of the page stays if the request fails.

The call is counted in `/usage` under the `whatsNew` role. It runs on the `aside` role when one is set (`/model roles`), else on the session's model, on the native engine.

### Buttons

Tab moves between the buttons of a highlight, Enter runs the filled one, and a click runs any of them.

| Button | What it does |
|---|---|
| **try it now** | Puts the command in the prompt without running it. A `mendcode` command opens the prompt's shell mode. |
| **read more** | Opens the whole item of the changelog. |
| **not for me** | Hides this highlight for good. |

A suggestion of the model that changes a setting shows the change and asks with a second Enter before it applies. One that is not valid, would change nothing, or touches spend limits (`budgets`) has no action and keeps its text.

### Keys

The page follows the standard [pages](layout.md#pages-one-set-of-keys) keys:

| Key | Does |
|---|---|
| `↑`, `↓` | Move in the list, or in the changes. |
| Enter | Run the filled button, or open a change whole. In a narrow terminal, open the detail first. |
| Tab | Choose a button. |
| `/` | Search every change of every version. |
| `p` | Show the cost of the suggestions; press it again to ask. |
| `m` | Mark everything seen. |
| `PgUp`, `PgDn` | Scroll a detail taller than the screen. |
| `g`, `G` | Go to the ends. |
| Esc | Clear the search, then go back. |

## What is read and where it goes

Only explicit model personalization reads these sources on this machine:

| Source | What is read |
|---|---|
| Project memory | The project's saved memories; none when memory is off for the project. |
| Settings | The settings in effect with secrets hidden, as `mendcode_settings get` shows them. |
| Recent sessions | The titles of the project's recent sessions. |

The terminal includes at most the first 80 changelog entries, cut to 16,000 characters in total. This limit does not shorten the local **Everything** list.

Those sources, the copyable prompt and the list of changes go to the provider of the model the call runs on, and nowhere else. Only the model's answer is stored (see above); the sources are not.

A remote terminal cannot ask; `/whatsnew all` still works there.

## New since your last look

The terminal keeps `<data dir>/tui/changelog-seen`: the newest version it showed and short ids of the `Unreleased` items it showed. A nightly's changes have no version of their own.

`/changelog` updates that marker. `/whatsnew` keeps what you have seen, hidden and tried in `tui/whats-new.json`. Opening the page marks nothing: a highlight is seen once you move through it or open its detail, a change once you open it, and `m` marks them all. The notice `Updated to the new build` names `/whatsnew` where the tier has it.

## Turning it off

Use `/tier whats_new off` (or `features.whats_new: false`) to remove `/whatsnew` and its mention.

Without a tier it is on, as the other features that existed before tiers.

## How it works

The changes come from `packages/protocol/src/changelog.ts`, also used by `scripts/release-notes.ts`. Highlights are written by hand in `apps/cli/src/whats-new-highlights/`, one JSON file each: adding a file adds a highlight. They are packed into the build and loaded only by this page.

| Field | What it holds |
|---|---|
| `id` | What is remembered as seen or hidden. |
| `title` | The row of the list, at most 30 characters. |
| `headline`, `text` | The detail's first line and one or two sentences. |
| `example` | Up to six lines, as the screen shows them. |
| `command` | What **try it now** puts in the prompt. |
| `audience` | Who it is for. |
| `change` | Words of its changelog item, which **read more** opens. |
| `rank` | 1 leads the list. |
| `for` | `hub`, `bots`, `folders` or `chats`: what you need to have for it to say why you see it. |
| `fixed` | `true` for a fix. |
