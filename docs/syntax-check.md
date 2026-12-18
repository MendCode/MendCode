# Syntax check after an edit

After `edit`, `write`, `apply_patch` or `notebook_edit` changes a file, MendCode parses that file. A file that parses adds
nothing to the tool result. A file that does not gets a short section at the end of the result, so the model can fix the error
on its next step instead of finding it later through a failed build:

```
Syntax errors (the change was written; fix them):
src/app.ts:42:3 Expected ")" but found "}"
```

Feature `syntax_check`, on in every tier and with no tier. `/tier syntax_check off` (or `features.syntax_check: false`) turns it
off; `/tier syntax_check on` turns it back on. No tool, no prompt text: a clean edit costs no tokens.

## What is checked

Only parsers the runtime already carries are used. No compiler or other program starts, nothing is installed or downloaded, and
code in the file never runs (Bun macros are turned off for the check).

| Files | Parser | Reports |
|---|---|---|
| `.ts` `.mts` `.cts` `.tsx` | Bun's transpiler | `file:line:col` and the message |
| `.js` `.mjs` `.cjs` `.jsx` | Bun's transpiler, with JSX allowed | `file:line:col` and the message; files marked `@flow` are skipped |
| `.json` `.jsonc` `.ipynb` | Bun's JSONC parser: comments and trailing commas pass, as in `tsconfig.json` | `file:line:col` and the message; an empty file passes |
| `.yaml` `.yml` | Bun's YAML parser | `file` and the message (the parser gives no position) |
| `.toml` | Bun's TOML parser; dates and times are accepted | `file:line:col` and the message |

Any other file type, Python, Go and Rust included, is skipped without a word: no bundled parser covers them.

Syntax only: type errors and unresolved imports are the language server's job ([diagnostics after a write](lsp.md#diagnostics-after-a-write)).
When a running language server already reported errors for a file in the same result, the syntax check does not repeat them.

## Limits

- Files over 256 KiB are skipped. Parsing is synchronous, so the size bounds its time (about 2 ms at that size), and the parser
  keeps the memory of the largest file it parsed (about 5 MB at that size).
- A call stops checking once it has spent 250 ms; the files left are not checked.
- At most 5 files per call, 3 errors per file and 10 lines in total; each message is cut at 160 characters.
- The check runs after formatting ([formatters](formatters.md)), so it sees the file as it was left on disk.
- A failed or cancelled call, and a deleted file, are not checked.

## Cost

The checker is a small module of its own. It is not part of what MendCode loads at start; it loads with the first write while
the feature is on, and each language's parser is created with the first file of that language. A clean edit adds no tokens and
no lines to the result. Code: `packages/tools/src/syntax-check.ts`, called from `packages/engine-native/src/engine.ts`.
