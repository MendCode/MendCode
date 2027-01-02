# Emoji

Type `:fire:` to send 🔥 or `:fi` to pick from a list. Add your own pictures with `mendcode emoji add` and list them in the terminal with `/emoji`.

| Tier | Shortcodes (`emoji_shortcodes`) | Custom emoji (`custom_emoji`) |
|---|---|---|
| minimalist | off | off |
| balanced | on | off |
| full | on | on |
| no tier | on | on |

Both belong to the terminal: neither gives the model a tool or a line in its prompt. `/tier emoji_shortcodes on|off` and `/tier custom_emoji on|off` change one tier's default ([tiers](tiers.md)).

## Shortcodes

Typing `:fire:` in the prompt turns it into 🔥, and `:thumbsup:` into 👍, as in Discord. The names are the Discord and GitHub ones. Typing `:` and two letters opens a list of matching names; Tab or Enter picks one. Code spans, fenced code blocks, URLs, paths (`C:\`) and times (`12:30`) are never changed. The `emojiShortcodes` setting (Customize, Input & keys; default on) turns it off in a tier that has it. The details are in [the prompt editor](editor.md#emoji-shortcodes).

## Custom emoji

You can add your own pictures as `:name:` emoji, still or animated, and share them as packs. The commands work on files in `<data dir>/emojis` and never start a daemon:

```
mendcode emoji add party ./party.gif       a local picture (PNG, JPEG, GIF, WebP)
mendcode emoji add wave https://example.com/wave.png
mendcode emoji list [--json]
mendcode emoji rm party
mendcode emoji pack import ./my-pack       a folder, a .zip, or an https URL of a zip
mendcode emoji pack export my-pack my-pack.zip
mendcode emoji pack rm my-pack             removes the pack and its emoji
```

`/emoji` in the terminal lists what you have added.

Use `--dir D` or `--data-dir D` to manage a different data directory. `remove` works in place of `rm` for both a single emoji and a pack.

### Rules

- A name is 2 to 32 characters of `a-z`, `0-9` and `_`. A name that is a built-in emoji or already added is refused and reported; nothing is overwritten (remove the old one first).
- A picture is at most 1 MB, a pack zip at most 16 MB. A URL must be https on a public host; redirects are followed only to other https URLs, the content type and the file's own bytes must be a picture (or a zip for a pack).
- Pictures are shrunk into a 40 by 40 square on a transparent background. A GIF or animated WebP keeps up to 60 frames.
- A pack folder or zip may hold a `pack.json`: `{ "name": "my-pack", "emojis": [{ "name": "party", "file": "party.gif" }] }`. Without one, each picture's file name is its emoji name. `--name PACK` sets the pack name. Pack names use `a-z`, `0-9`, `-` and `_`.

### Pack and download limits

- Pack names are 2 to 32 characters. `mendcode emoji pack import ./party.zip --name team-party` overrides the name in `pack.json`. An existing pack name stops the import.
- A pack holds at most 600 emoji. A zip can contain up to 600 entries, 1 MiB per file and 48 MiB unpacked. Import reports skipped entries, such as a missing picture or a duplicate name, and keeps the ones it could add.
- Export never replaces an existing file. Removing the last emoji leaves the empty pack listed. Use `mendcode emoji pack rm team-party` to remove the pack itself.
- Downloads have 15 seconds including address lookup and follow at most three redirects. Each destination must be public and use HTTPS.
- A GIF canvas can be at most 4,096 pixels on either side, with a 60 million pixel decoding budget across frames. An animated WebP canvas can be at most 2,048 pixels on either side.

### Where they show

In a terminal with pictures (kitty, Ghostty, WezTerm, iTerm2) a message that holds `:party:` shows the picture in two cells in the transcript. Elsewhere it stays as `:party:` in a muted color. In the prompt the text is as typed, and `:` plus two letters also lists your emoji (marked custom). An animated emoji moves at about 8 frames a second, only while it is on screen, and at most 8 at once; the others show their first frame. With none on screen nothing runs.

Nothing is loaded until an emoji exists: in the full tier the terminal looks at the folder once every few seconds and the drawing code loads only then. Below full it never looks at the folder; `mendcode emoji` still manages the files, and they show once `custom_emoji` is on.

### Asking MendCode

In the full tier, say "add this emoji to MendCode" with a file or a link, or "import this emoji pack", and the agent runs these commands for you. They write only MendCode's own data folder. Below full the agent says how to turn custom emoji on and runs nothing.

The shortcode names come from [gemoji](https://github.com/wooorm/gemoji) (MIT, see `THIRD_PARTY.md`).
