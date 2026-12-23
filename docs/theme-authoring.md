# Theme authoring

A theme or a look is made of data, not code: a color file, a terminal profile, a keymap, and when data is not enough a small extension. This page lists what each one controls so you know where to start. The index of everything extensible is [extension-platform.md](extension-platform.md); to share a look as one package see [profiles](profiles.md).

## Colors

`themes/<name>.json` holds the colors of the theme roles (`primary`, `muted`, `text`, `success`, `warning`, `error`, `info`, `border`, `accent`...). Everything MendCode draws, and every view and extension, asks for a role, so a theme recolors it all at once. Choose it with `theme` in the profile or `/theme`. Extensions that need a fixed color pass a hex value; one that follows the theme passes the role name.

### Background and contrast

In a native theme, set `background` to a hex color and provide `colors`. Set `dark: false` for a light theme. Without `dark`, MendCode assumes a dark theme. The optional `label` is trimmed to 40 characters.

By default MendCode paints the theme background when the terminal reports a different light or dark mode. Set `paintBackground` to `always` to paint even without a report, or `never` to keep the terminal background. See [Theme background](customize.md#theme-background).

## Symbols

`glyphs` (`auto`, `ascii`, `unicode`, `nerd`) is the one symbol set every view draws with. A theme that needs ASCII-safe output sets `glyphs: ascii`; the footer's `footerPackSymbols: text` draws words only. See [choose glyphs](customize.md#choose-glyphs).

## The footer

- `footerRows`: rows of segment names. Besides the built-in segments (`directory`, `model`, `effort`, `context`, `cache`, `tokens`, `quota`, `quota:<provider>`, `codegraph`, `time`, `text:<name>`...), an extension's own segment is `ext:<id>` ([footer segments](extensions-tui.md#footer-segments-session-figures-and-the-quota-view)).
- `footerText`, `footerIcons`, `statusSeparator`, `statusColors`: the look of those rows.
- `quotaView`, `quotaColor`: how the quota windows read. For a different drawing, an extension fills the `footer.quota` view slot.
- Footer packs ([customize](customize.md#footer-packs)) bundle all of it.

## The top bar and notices

- `topbarStats`: session figures at the right of the bar; `ext:<id>` adds a figure an extension registered with `api.stat`.
- `toastSeconds` and `toastPosition`: how long a notice stays (0 keeps it until dismissed) and whether it sits on the row above the prompt or floats in the top right corner.

## Keys

`keybindings.json` rebinds keys; extensions add actions. See [customize keys](customize-keys.md).

## When data is not enough

An extension may redraw a whole part of the terminal with a view slot ([views](views.md)), add a footer segment or a figure, or open a region of its own ([extension platform](extension-platform.md)). A profile ships a theme, settings, keys and extensions together; users see exactly what it changes before they accept it.
