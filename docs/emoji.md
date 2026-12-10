# Emoji

## Shortcodes

Typing `:fire:` in the prompt turns it into 🔥, and `:thumbsup:` into 👍, as in Discord. The names are the Discord and GitHub ones. Typing `:` and two letters opens a list of matching names; Tab or Enter picks one. Code spans, fenced code blocks, URLs, paths (`C:\`) and times (`12:30`) are never changed. The `emojiShortcodes` setting (Customize, Input & keys; default on) turns it off. The details are in [the prompt editor](editor.md#emoji-shortcodes).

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

### Rules

- A name is 2 to 32 characters of `a-z`, `0-9` and `_`. A name that is a built-in emoji or already added is refused and reported; nothing is overwritten (remove the old one first).
- A picture is at most 1 MB, a pack zip at most 16 MB. A URL must be https on a public host; redirects are followed only to other https URLs, the content type and the file's own bytes must be a picture (or a zip for a pack).
- Pictures are shrunk into a 40 by 40 square on a transparent background. A GIF or animated WebP keeps up to 60 frames.
- A pack folder or zip may hold a `pack.json`: `{ "name": "my-pack", "emojis": [{ "name": "party", "file": "party.gif" }] }`. Without one, each picture's file name is its emoji name. `--name PACK` sets the pack name. Pack names use `a-z`, `0-9`, `-` and `_`.

### Where they show

In a terminal with pictures (kitty, Ghostty, WezTerm, iTerm2) a message that holds `:party:` shows the picture in two cells in the transcript. Elsewhere it stays as `:party:` in a muted color. In the prompt the text is as typed, and `:` plus two letters also lists your emoji (marked custom). An animated emoji moves at about 8 frames a second, only while it is on screen, and at most 8 at once; the others show their first frame. With none on screen nothing runs.

Nothing is loaded until an emoji exists: the terminal looks at the folder once every few seconds and the drawing code loads only then.

### Asking MendCode

Say "add this emoji to MendCode" with a file or a link, or "import this emoji pack", and the agent runs these commands for you. They write only MendCode's own data folder.

The shortcode names come from [gemoji](https://github.com/wooorm/gemoji) (MIT, see `THIRD_PARTY.md`).
