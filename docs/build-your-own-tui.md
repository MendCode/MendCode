# Build your own terminal or client

Every part of the terminal is meant to be changed, replaced or rebuilt. Three levels, from the smallest to the largest:

1. **Change a part:** [customize](customize.md), [themes and tool designs](customize.md), keys ([customize-keys](customize-keys.md)).
2. **Add or replace a part:** [extensions](extensions-tui.md) (views, slots, pages, commands, `replaces:`).
3. **Replace the whole terminal** with your own program, on the same daemon: this page.

## Run your own program instead of the built-in terminal

Opt in with any one of these (the first present wins):

| Where | Example |
|---|---|
| Flag, one run | `mendcode --tui "bun ~/my-tui/main.ts"` |
| Environment | `MENDCODE_TUI="bun ~/my-tui/main.ts"` |
| Setting | `"tuiCommand": "bun ~/my-tui/main.ts"` in `<data dir>/tui/profile.json` |

`--tui builtin` (or `MENDCODE_TUI=builtin`) opens the built-in terminal for that run. Only these three, which are yours, can set
it: a project's files never replace your terminal. `/doctor` in the built-in terminal says whether one is set. `--safe-mode` and
`--pure` leave the saved `tuiCommand` and `MENDCODE_TUI` out, so a broken program is always one flag away from the built-in terminal.

An explicit `--tui` still works with either flag. The replacement runs only for a local interactive start, not a remote attach. Quote the command for `cmd /c` on Windows or `/bin/sh -c` elsewhere.

MendCode starts the daemon if none runs, then runs your command line in the same terminal (stdin, stdout and stderr are yours),
in the project folder, and exits with its exit code. It tells the program through the environment:

| Variable | Meaning |
|---|---|
| `MENDCODE_CLIENT_CONTRACT` | the [client contract](client-contract.md) version the daemon speaks |
| `MENDCODE_DATA_DIR` | the data directory of the daemon |
| `MENDCODE_PROJECT` | the project folder |
| `MENDCODE_TRANSPORT` | `unix` or `tcp` |
| `MENDCODE_SOCKET` | (unix) the daemon's socket, framed JSON lines: use `createClient` from `@mendcode/client` |
| `MENDCODE_ENDPOINT_FILE` | (tcp) the file holding the loopback port and token |
| `MENDCODE_SESSION` | the session from `--session`, when one was given |

A program that prefers HTTP and SSE starts the adapter itself (`mendcode serve --dir "$MENDCODE_DATA_DIR"` with a token from
`mendcode remote token create`) and follows the [client contract](client-contract.md). `--prompt` and `--initial-message` open the
built-in terminal, since they are its options.

## Which interface to use

| You are building | Use |
|---|---|
| A terminal or app that talks to a running daemon | [HTTP and SSE client contract](client-contract.md) |
| A program that starts MendCode as a child process | [`app-server`](embedding.md) (stdio JSON-RPC) |
| A TypeScript client on the local socket | `createClient` from `@mendcode/client` (the socket protocol; `mendcode generate` prints its schema) |

The smallest working client is [`examples/minimal-client/client.ts`](../examples/minimal-client/client.ts).
