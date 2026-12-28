# File reads and attachments

Read project files or attach text, images, PDFs and directories to a message. Attachments stay where you place them in the prompt so the model reads them in order.

## Read a file or directory

Use `read { path, offset?, limit? }` for text, directories, PNG/JPEG/GIF/WebP images and PDFs.

| Input | Limits and output |
|---|---|
| Text | 1-based line numbers; long lines stop at 2,000 characters. |
| Directories | Sorted entries, with `/` after directory names; offset/limit page the entries. |
| Text or directories | Default 2,000 lines/entries, bounded output and a continuation offset. |
| Inline images/PDFs | Sniffed by bytes; 5 MiB per file. |
| Binary or special files | Rejected. |

### Read several files at once

Use `paths` instead of `path` for up to 64 files or directories. Each entry has its own line range:

```json
{ "paths": [{ "path": "src/main.ts", "offset": 20, "limit": 30 }, { "path": "README.md" }] }
```

Results come back in order, with errors under the affected paths. Once the call has returned 120,000 bytes of text or collected 80 MiB of media, it lists the paths left to read in another call.

For images and PDFs, request at most **two per call**. The native engine forwards only the first two media attachments, even if `read` collected more.

### Nearby instructions

Nearby `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, or legacy `CONTEXT.md` below the session directory accompany file reads as a system reminder:

- First match per directory, outermost first.
- `@include` lines followed.
- At most 16 KB.

This uses the system prompt's loader ([instruction files](resources-config.md#instruction-files)), so file precedence, includes, limits and the fallback and root-marker settings agree. Root/global instructions are in the system prompt.

Native history remembers each loaded file and its version: path, inode, size, mtime and ctime. Re-reading does not repeat unchanged instructions; an edited file is injected again, and compaction can make them eligible again.

## Take a screenshot on macOS

Ask the model to capture your screen with `screenshot`. This is an `execute` tool, separate from [Computer](computer.md) and the [browser viewport](browser.md#actions). It needs Screen Recording permission, not an app control session.

| Request | Captures |
|---|---|
| `{ "target": "screen", "display": 1 }` | Main display (the default). Display numbers start at 1. |
| `{ "target": "window" }` | Frontmost window. **If the window cannot be identified, the tool captures the screen instead.** |
| `{ "region": { "x": 20, "y": 40, "width": 640, "height": 480 } }` | A rectangle in screen points. Overrides `target` and `display`. |

Choose a region if the rest of your desktop is private. The tool tries to shrink the long edge to 1,600 pixels and converts a PNG over 5 MiB to JPEG. If that is still too large, select a smaller region.

To make a new picture or edit one instead, see [`image_gen`](tools-web.md#image_gen-permission-write).

## Attach or paste a path

Use `/attach <path>`, or drop/paste a path. All use the daemon.

| Input | What happens |
|---|---|
| Project file/directory | Inserts `@path`, quoted for spaces. |
| External text file | Reads up to 200 KiB. |
| External directory | Inserts a bounded sorted listing. |
| Pasted image (PNG, JPEG, GIF, WebP) | Attached as an image; existing 20 MiB limit remains. |
| Pasted PDF | Attached as a PDF; 5 MiB limit. |
| SVG up to 200 KiB | Its text, like any small text file. |
| Any other file (big text, an `.excalidraw`, an SVG over 200 KiB, a binary, an image or PDF over its limit) | A file attachment: `[File: name · 19.3 MB]`. The model gets a note with name, size, type and the file's path, never its bytes. |

Successfully attached pasted paths become attachments, not raw escaped prompt text.

### File attachments

A file attachment sends no bytes. When the message is sent the model reads, where the token is:

```
[attached file: board.excalidraw · 19.3 MB · application/json]
path: /Users/me/Downloads/board.excalidraw
```

In a chat of this machine the path is the file where it is. In a chat a [sync hub](sync.md#attachments-to-a-hub-chat) owns, the file is first copied to the hub's `uploads/<chat id>/` folder (at most 100 MB; above that the message is not sent and says so) and the note names that path. A big text file is never put into the prompt. `attachment.paste` answers `{ kind: "file", path, name, size, type }` for them, and `attachment.upload` (`sessionId`, `path`; local clients only) makes the file readable where the chat runs: `{ path, size, copied }`.

SVG is not turned into a picture: no model provider takes SVG as an image, and MendCode carries no rasterizer, so a small one is read as text and a large one is a file.

Bracketed text pastes remain literal across stdin reads. Empty paste events do nothing; only the explicit clipboard action probes images and reports a missing image.

## Long pastes

Up to 64 KB of text travels inside the message. Longer prompts are sent too: press Enter and what does not fit goes as text attachments, which the model reads whole.

1. The largest pastes become text attachments until the rest fits: `text/plain`, up to 4 MiB each, sent with `attachment.put` in pieces of 140 KB.
2. Each keeps its `[Pasted Content N chars]` label in the message. The transcript shows that label and a `txt` chip.
3. The model reads the whole text where the label stands, in that turn and every later one.

The native engine reads the attachment in both the ordered parts and the plain text, so every provider gets it. Claude Code, Codex, pi and ACP agents get it put back into the message text, including messages joining a running turn.

Text typed by hand works the same way: the chat keeps its first 2,000 characters and a `[Rest of the message · N chars]` label, and the model reads the rest there. An attached text file never takes room from the message: when both do not fit, the file goes as an attachment under its token.

One text over 4 MiB is not sent: the prompt stays as it was and says its size and the limit. A shell line, the answer to a question, a built-in command and an edited goal, note or memory hold 64 KB, because they carry no attachments. How much text a model can read at once is its own context window.

## Long text from `run` and `session send`

A message is at most 64 KiB (65,536 characters) of text, less room the daemon keeps for what it adds.

A positional prompt, piped stdin or a `--file` text that would pass this limit is sent once as a `text/plain` attachment: `prompt.txt`, or the file's name with `.txt`.

The message keeps only its `[name]` label. The model reads the whole text where the label stands, in that turn and the next ones.

The largest piece moves first, so a short prompt next to one big file stays as typed. Nothing is stored twice: text that fits stays in the message; text that does not is stored only as the attachment.

### Size refusals

Each prompt or text file is limited to 4 MiB (4,194,304 bytes). Over that, the command stops before sending and names the input, its size and the limit:

- `the prompt is 5,000,021 bytes; the limit is 4,194,304`
- `huge.md ... larger than 4 MB (5,000,021 bytes; the limit is 4,194,304)`

A command the daemon still refuses for length names the field, the size sent and the limit: `daemon rejected user.submit · text is 65,537 characters; the limit is 65,536`.

## Inline tokens

An attachment that is not a project mention enters the prompt as a token at the cursor, where it will be read:

| Attachment | Token |
|---|---|
| Image | `[Image #1]`; numbered on from images the session already sent, so after three the next is `[Image #4]`. |
| PDF | `[PDF design-spec.pdf]` |
| External text file | `[notes.txt]` |
| Folder | `[codeconfig/]` |

This holds for a paste, a drop, `/attach` and the clipboard key. Several dropped paths land in drop order, one space apart.

A space is added only where needed. In the middle of a word, the token is set off by spaces; after a space, no second space is added.

### Edit attachment tokens

The token is one character for the editor ([docs/editor.md](editor.md#attachment-tokens)). The cursor never rests inside it; a delete, cut, word motion or selection takes it whole.

Deleting the token removes its attachment; undo brings both back. Image numbers go up and are not reused while their token can come back.

- A name with brackets, line breaks or more than 28 cells is made safe and shortened, keeping its extension.
- A second `[PDF a.pdf]` is `[PDF a.pdf #2]`.
- A refusal (not a file, over the limit, an unsupported type) is one line and inserts nothing, token or path.

### Preview a pasted image

A pasted image shows in a card right over the prompt: its number, format, dimensions and size, and the picture itself where the
terminal draws images. The card floats over the transcript, so nothing moves.

- After a paste it closes when you type or move the cursor, or after 8 seconds.
- Put the cursor or the mouse on `[Image #1]` to see it again.
- In a terminal without image support, inside tmux, or with `transcriptImages` off, the card has the one line of details.

`imagePreview` (`/customize`, "Image preview", default on) turns it off.

### Choose where attachments appear

The setting `attachmentChips` (`/customize`, "Attachments") chooses where an attachment shows while the message is
written:

| value | prompt text | chip row over the prompt |
|---|---|---|
| `inline` (default) | the token | only attachments with no token (an older draft) |
| `above` | no token; the attachment goes after the text, as before tokens existed | every attachment, with name and size |
| `both` | the token | every attachment |

In the transcript the sent message draws a token as a chip in the colour of its kind (image accent, PDF primary, text
and folders secondary) inside the sentence, kept on one row when it wraps. The `■ name` list under a message names
only the attachments the sentence does not show.

### What the model receives

The terminal sends the text with the tokens in it. Each image or PDF ref carries two additive fields: `label` (the token,
at most 80 characters) and `at` (the offset in the sent text right after the token). `user.submit` refuses an `at`
without a `label`, past the end of the text, before the end of its label, or on a token another ref already holds.
A text file or folder is not a ref: its fenced block (`[attached file: name]`) is placed at the end of the line its token
is on, so a sentence around a pasted file reaches the model whole, and the next line resumes on a fresh paragraph. The
transcript folds each block to its name and line count; ctrl+o shows it whole. Refs without `label` and `at` (the `above` setting,
an old client, an old draft or queue entry) are sent after the text exactly as before; a request for a message without
attachments is byte for byte unchanged.

The label is the anchor, `at` only a hint: the daemon rewrites text (secret masking, `@thread`, hooks, IDE context), so
the ref is placed where its label stands, preferring the offset when the label is there, then the first free occurrence
of the label. An attachment whose label is no longer in the text goes at the end, in its own order.

| engine | content sent |
|---|---|
| native, OpenAI Responses | `input_text`, `input_image` / `input_file`, `input_text`, in token order |
| native, Chat Completions | `text`, `image_url` / `file`, `text` parts |
| native, Anthropic Messages | `text`, `image` / `document`, `text` blocks (a text block of only spaces between two tokens is left out; the API refuses it) |
| native, Gemini | `text` and `inlineData` parts |
| Claude (stream-json), ACP | text up to and including each token, then its image block; an ACP agent that takes no images gets the text marker `[attachment name · mime · not sent]` at that place |
| pi | cannot interleave: the text keeps its tokens and the images follow in the order of the tokens |
| codex | text only; the tokens stay in it and attachments are not sent, as before |

The history keeps the refs with their `label` and `at` and no bytes; the interleaved request shape is built when the
request is sent, so compaction, recall, export and a model switch (a model without vision drops the images and keeps the
text and its tokens) work from the stored message. Drafts, the prompt stash, queued prompts, undo and edit-and-resend
carry the refs with their tokens; data written before tokens (refs with no label) still loads and is sent after the
text. The prompt history (up-arrow) keeps text only, as it always has: a recalled `[Image #1]` is plain text that no
attachment stands behind.

## Mention project files

Native `@path` mentions resolve files and directories within the project, including quoted names. Use `@file?start=10&end=20` to read an inclusive line range.

| Resource | Limit |
|---|---|
| Text | 100 KiB per file / 300 KiB per message. |
| Directories | At most 200 entries; share the text byte budget. |
| Distinct paths | At most 32. |
| Inline media | Four files / 20 MiB total, 5 MiB each. |

- Symlinks escaping the root are omitted.
- Missing files remain literal mentions.
- Skipped binary or over-limit files get a reason.
- Nearby instructions load once for mentions too.

Text content passes through the session secret masker before persistence.

## How media is stored and read

The native engine stores media as session-owned blobs and resolves bytes only for model requests.
Tool results allow at most two media attachments / 5 MiB each. PDF uses `input_file` in Responses,
`document` in Anthropic, and `file` in Chat Completions; an endpoint/model must support that file input.
These wire formats follow the [OpenAI file-input contract](https://developers.openai.com/api/docs/guides/file-inputs)
and [Anthropic PDF contract](https://platform.claude.com/docs/en/build-with-claude/pdf-support).
No provider service is contacted to classify or store files. External engine file handling is independent.

`attachment.paste` has an additive `document` result carrying `BlobRef` and name. The client helper is
`pasteAttachment(path, directory?)`. Attachment commands remain unavailable to read-only peers.

`attachment.read` takes `sessionId`, `sha256` and an optional byte `offset`, never a path. For [transcript images](layout.md) it returns `{ sha256, mime, bytes, offset, data, done }`. Each chunk holds up to 96 KiB before base64 encoding.

- Local clients and [remote clients with a full or run token](remote.md) can read blobs referenced by a session they can access. Read-only peers get `forbidden`.
- Before sending, a local terminal can also preview attachments it added on this connection and those in the session's saved draft.
- An unknown hash returns `target_mismatch`. An offset past the end returns `invalid_command`.
