# Environment credentials and optional chat encryption

Use `/env` to store named credentials and `/privacy` to encrypt local chats. Both pages draw the same in every chat presentation (`minimal`, `balanced` and `full`, the `presentation` setting); that is how the chat looks, not which tier is on.

The **tier** decides whether the commands are offered:

- **Balanced and full** list `/env` and `/privacy` in the slash menu, `/help` and the palette.
- **Minimalist** lists only its 21-command set, which leaves both out. Typed by hand there, either one runs nothing and answers in one row with the tier that has it. Use `/tier balanced`, or list the command in the command editor (`hidden: false` in `slashCommands`).

What is already stored is not tied to the tier: credentials saved with `/env` stay in the vault, and chat encryption stays on or off as you set it. No release, protocol-version or database-schema bump is required.

## `/env`

Run `/env` to open the local credential panel.

Both `/env` and `/privacy` require the local owner. Remote clients and paired devices cannot list or change the host's vault or chat encryption through these commands.

### Add, replace or remove a credential

| Key | Does |
|---|---|
| **a** | adds a name and a hidden value |
| **tab** | switches fields |
| **Enter** | advances/saves |
| **Ctrl+S** | selects project (default), session or global scope |
| **e** | replaces a selected value without revealing the previous one |
| **x**, then **y** | removes a selected credential |
| **r** | reloads |
| **Esc** | cancels an edit or leaves |

Values never appear in rendered frames, prompt history, a chat message or a toast.

### Import a dotenv file

1. Press **i** and choose a dotenv file inside the current project.
2. Press Enter to preview names only.
3. Press **y** to import after confirmation. A content digest prevents importing a file that changed since preview.

The source file is not modified, deleted or encrypted.

### Paste credentials

1. Paste a single `NAME=value` or a whole `.env` anywhere on the page, or into the value field of **a**. MendCode finds every variable and lists the **names only**, each with a checkbox and status.
2. Choose the names to save with the keys below.
3. Press **Enter** to encrypt and save the selected ones. Project scope is the default.

| Status | Meaning |
|---|---|
| `new` | a new name |
| `replaces existing` | replaces an existing value |
| `refused` | cannot be imported; the reason is shown |
| `empty value, skipped` | an empty assignment is skipped |

The count looks like `12 found · 10 new · 1 replaces · 1 refused (PATH)`.

| Key | In the pasted-name list |
|---|---|
| **Space** | toggles the highlighted name |
| **a** | selects all or none |
| **Ctrl+S** | switches to session or global scope and refreshes statuses |
| **Enter** | encrypts and saves selected names |
| **Esc** | drops the pasted text |

A name defined twice is listed once; the last definition wins. Single plain secrets with no `NAME=` start, pasted into the value field, stay one hidden value.

Pasted text stays in memory only until you save or cancel. It is never written to disk unencrypted and never enters prompt history or chat. Daemon replies carry names and statuses, never values.

In a screen-reader or ASCII terminal the list is plain text with `[x]` / `[ ]` boxes.

### Scope and import rules

Project scope means the session's stored project directory. Session overrides project; project overrides global.

Pasted and imported values are literal. Quotes, comments, `export` and multiline quoted values are supported, but there is no shell execution or `${VARIABLE}` expansion.

- Empty imported assignments are skipped.
- Runtime configuration names such as `PATH`, `BASH_ENV`, `NODE_OPTIONS` and `LD_*` are refused.
- Imports are validated and saved atomically.

For `env.import`, send either `path` or pasted `content` without a `digest` to preview. Repeat with the returned `digest` to save. Only pasted `content` accepts a selection of `names`; a file import saves all detected values.

### Use credentials in the native engine

The **native engine** gives the model available names and instructions to use them directly, without asking you again. Built-in `shell` and `shell_session` processes, including background commands, receive the applicable credentials.

They do not require `keepSecrets: true`. Custom/overridden tools do not receive vault injection.

```python
import os
key = os.environ["MY_API_KEY"]
```

The daemon registers configured values with its existing secret masker before tool execution. Exact values and their JSON-escaped forms, including streaming chunks, become `‹env:NAME›` in results. These markers are output masks, not substitution tokens.

Each shell call is a new process, so a credential saved, replaced or removed in `/env` applies from the next command of every open session, without restarting anything. Only a process that was already running when you saved (a background command, an open `shell_session`) keeps the environment it started with. Recently used values remain masked while their session is cached.

`shell_admin` (an elevated command) never receives `/env` credentials: they stay out of the elevated process.

### Use credentials in other engines

**Claude Code, Codex, pi and ACP agents** get the same credentials in the environment of the process MendCode starts for the session. Their own shells inherit them.

| Engine | How it learns the names |
|---|---|
| Claude Code, Codex and pi | system prompt (`--append-system-prompt`, Codex `developerInstructions`) |
| ACP | no system prompt; its agent only finds them in its environment |

Codex normally drops inherited variables named like a key, secret or token. MendCode turns that filter off for credentials while still excluding the daemon's own such variables by name.

A credential added, changed or removed while a session is open reaches it without a restart:

| Engine | When it sees the change |
|---|---|
| Claude Code | its next Bash command, even in the middle of a turn or while its background agents run |
| Codex | the next turn (each turn starts its process) |
| pi and ACP | the next turn (a new process starts between turns) |

For Claude Code, MendCode sets `CLAUDE_ENV_FILE`, which Claude Code runs before each Bash command. After a save, the session's current credentials go to a file private to you (mode 0600 in a 0700 folder in your temporary folder) that it reads. The file exists only while the running process differs from the vault, and is removed when the process ends or the next daemon starts. A `CLAUDE_ENV_FILE` of your own keeps working: it runs first. Between turns, once no background agent runs, Claude Code is still restarted so its model is told the new names.

MendCode **cannot mask** values these engines print through their own tools. To stop sharing credentials with these engines, set `engineEnvironment` to `false` (`settings.set { patch: { engineEnvironment: false } }` or the daemon's settings file; local clients only).

### Use credentials in MCP servers

MCP reads the vault independently of `engineEnvironment`. In your own `mcp.json` or a trusted project's, use `${NAME}` in `env` or `headers`. Project and global credentials work, not session credentials.

After a change, running calls can finish. The next use starts the affected server with the new value. See [MCP credential precedence and exclusions](mcp-oauth.md#use-a-saved-credential).

### Vault storage

The vault is `environment.enc`, an authenticated AES-256-GCM file with its own random 32-byte key in `keys/environment.key`. Credential values are encrypted regardless of chat encryption.

Names/scopes are returned by `env.list`; there is no agent tool to reveal a value.

## `/privacy`

1. Run `/privacy`. It opens the same panel with an encryption confirmation.
2. Press **y** to confirm, or Esc to cancel. From the `/env` list, press **p** first to open this confirmation.
3. If the daemon reports `busy`, wait for active turns and jobs to finish, then retry. It does not queue the change.

Encryption is **off by default**. Turning it off again restores ordinary SQLite/files for local analyzers.

### What encryption covers

When enabled:

- The whole local `mendd.db` is an authenticated, versioned encrypted snapshot, including session titles, events, engine histories, drafts, memories, settings and rewind snapshots.
- SQLite executes in memory. Successful write operations/transactions synchronously save an encrypted snapshot with a fresh nonce through fsync + atomic rename. No decrypted database/temp/WAL file is created.
- Existing and future attachment blobs, compaction transcripts, saved tool outputs and application-owned goal objective files are encrypted too. Built-in native `read` and attachment APIs decrypt them in memory. Ordinary `cat`, external `grep`, and direct SQLite readers cannot read encrypted storage.
- Interrupted file conversion resumes at the next store open. Unreadable or unauthenticated files stay byte-for-byte in place, are listed in privacy status, and produce one warning per file per conversion pass through the daemon log. Other files still convert; reading an affected attachment returns the existing error response. The panel and privacy RPC report incomplete conversion with a pending count and the requested ON/OFF target; `enabled` is true only after every convertible file succeeds. Restore damaged files from backup (or explicitly remove them), then reopen to retry.
- A failed database write stops further database operations until the store is reopened; it is not acknowledged as durable success. File replacement failures leave conversion pending for the next open.
- Disabling restores plaintext storage without losing sessions. Encryption does not depend on the tier and changing a tier does not turn it off.

### Back up keys and inspect storage

The key is `keys/chats.key` (0600, inside a 0700 directory).

**Warning:** Back up `keys/` separately. Missing, invalid or wrong keys fail closed instead of resetting data. This protects a copy of the data **without its keys**, not an attacker who can also read the keys.

Offline SQLite maintenance/inspection requires disabling encryption first.

### Memory and write costs

Encrypted mode holds the database in RAM and serializes it on writes. Large histories cost additional RAM, CPU and disk I/O compared with plain SQLite.

Opening decrypts the file in slices straight into the in-memory database, with no second copy of the ciphertext. A write is encrypted and written in slices too.

A statement that changes nothing, meaning no row, schema, user version or page layout, writes nothing. Each real write still rewrites the whole encrypted file.

Attachments are encrypted as they are: an encrypted blob is its plaintext plus 36 bytes.

### How conversion resumes

Conversion intent is stored as JSON in the existing `mendd.db` table `meta`, key `privacy_conversion`. No schema change, migration or sidecar is needed.

1. Before changing the database or any stored file, conversion records the ON/OFF target using a durable SQLite commit, or the encrypted database's atomic snapshot.
2. An interrupted first pass is repeated with full blob SHA-256 comparisons, even when the target is OFF and a damaged sealed header looks plain.
3. After a full pass, the marker records only pending blob hashes and relative private file names, including unreadable files. Later opens retry that list without reading or hashing healthy files again.
4. Successfully converted or user-removed files leave the list. The marker is cleared only when the completed pass has no pending or unreadable files.

A crash before the first conversion, or after the last conversion but before clearing the marker, safely repeats the work. The panel continues to show INCOMPLETE and the pending count until those files are resolved.

### How file formats are recognized

Conversion recognizes plaintext blobs by their SHA-256 filename, including plaintext starting with `MENDENC1`. Other blob bytes must authenticate as sealed data.

Without a marker, ordinary plaintext blob reads and ordinary opens with encryption off add no full-file reads, hashes or rewrites. Opening retains the existing cheap header checks.

Private files are not content-addressed and still use the magic header. A plaintext private file starting with `MENDENC1` is ambiguous and will be left unreadable if authentication fails.

### Temporary-file cleanup

On open, cleanup removes only `<exact-final-name>.<UUID>.tmp` regular files with one link, after the final file exists and opens in its current format.

- Missing, unreadable or damaged finals keep their temporaries.
- Other `.tmp` names, links and directories are left alone.
- Database authentication errors still prevent opening the database and preserve its temporaries.

## Boundaries

This is encryption **at rest**, not password unlocking, OS Keychain integration, or isolation from other programs running as the same user.

The authenticated local owner can toggle it, read chat APIs and access the key files. A tool with shell/network access can also attempt to exfiltrate credentials. Existing tool approvals and sandbox policy still matter.

These are outside the encryption boundary:

- Explicit exports/shares and previous backups.
- Files in your checkout, including imported `.env`.
- Provider copies and adapter-owned session logs.
- Separately enabled debug traces.

Encryption does not retroactively erase old plaintext copies or promise secure deletion on SSDs. To let another local AI analyze encrypted chats, deliberately export them or disable encryption; protect the exported copy yourself.

Masking shares the existing `docs/secrets.md` limitations: encoded/transformed values, screenshots and unknown credentials are not covered. Do not print secrets or assume a shell process cannot read the values that it needs to use.
