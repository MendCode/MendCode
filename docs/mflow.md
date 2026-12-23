`/mflow` opens the room manager, where you configure a room and explicitly start coordination. Named file tools use leases to coordinate access; file synchronization is not enabled implicitly.

## Mflow coordination (B73)

1. Type `/mflow`. Tab completes the slash text without executing it.
2. Open Configure to edit the room, relay, private token-file path and priority directly in the page.
3. Press Enter to save, then choose Start explicitly.

| Key | In the room manager |
|---|---|
| Arrows | Select |
| Enter | Run |
| Tab | Open details |
| `r` | Refresh |
| Esc | Return |
| `y` | Confirm Remove |

Remove moves configuration into `<dir>/trash`, preserving project files and the relay. Panels use the shared grid; below 70 columns the manager and details occupy one column.

## Run commands

```sh
mendcode control-plane mflow status
mendcode control-plane mflow setup --room team/source
mendcode control-plane mflow activate --room team/source --priority 0
mendcode control-plane mflow start
mendcode control-plane mflow stop
mendcode control-plane mflow deactivate
mendcode control-plane mflow remove
mendcode control-plane mflow scan
mendcode control-plane mflow relay-guide
mendcode control-plane mflow plan
mendcode control-plane mflow doctor
mendcode control-plane mflow legacy-status
```

Standalone `mflow` accepts the same operations, `--json`, `--dir DATA` and `--project PATH`. Headless setup uses flags and conservative local defaults; `/mflow setup` edits them interactively.

Only `setup` and `activate` accept room options. Use `--room NAME`, `--priority 0` through `--priority 9` and `--url URL` (alias `--signaling`). The only supported relay is `--relay local`.

**Note:** The CLI reads `--token-file` as an attach option before Mflow sees it. For an authenticated relay, enter the private token-file path in `/mflow setup` instead. Do not use the relay token to attach to a daemon.

### Activation and checks

Activation is opt-in and saves configuration only. It starts disabled in a new data directory; after a daemon restart saved enabled rooms require Start again.

No project scaffold, installation, file synchronization or network listener is enabled implicitly.

| Operation | Result |
|---|---|
| Plan | Saves a dry run under the data directory |
| Doctor | Checks token/URL readiness, plan presence and coordination availability |
| Legacy status | Explicitly reports live sync unavailable rather than guessing installed profile state |

## Coordinate file access

The default relay is `embedded`: peers in this daemon use one serialized coordinator.

- Rooms isolate file paths.
- Write leases exclude other reads/writes; reads can coexist.
- Multi-file acquisition is atomic.

Peer and file leases expire (35 seconds by default, at most 120 seconds). Lease renewal and release require the creating owner; expired leases cannot be renewed.

Records are private (0600) and persist across restart until TTL. They contain relative paths and opaque owner IDs, and carry no file contents.

### Tool hooks and waiting

Native `read`, `write`, `edit`, `multiedit` and `apply_patch` hooks resolve canonical paths (including patch moves), await conflicts up to 90 seconds and block when enabled coordination is unavailable.

Running tools renew their leases, release them on tool completion or turn end, and cancel when renewal fails.

The live footer shows the waiting file and remaining timeout. It clears at acquisition, cancellation and session switching.

**Warning:** These guarantees cover named file tools; shell, custom tools and external Codex/Claude engines can write outside these hooks. Outside-project paths fail closed while Mflow is enabled.

## Authenticated loopback relay

1. Provision an existing v2 remote token with `remote token create --dir RELAY_DATA --name mflow`.
2. Keep its value in a private regular file (0600, not a symlink, at most 4,096 bytes). Mflow reports never return it.
3. Enable the optional daemon listener, which is off by default:

```sh
bun packages/daemon/src/main.ts --dir RELAY_DATA --cwd PROJECT --engine faux --mflow-listen 127.0.0.1:8787
```

4. In the client project, open `/mflow setup`. Enter the room (for example `team/source`), `http://127.0.0.1:8787`, the private token-file path and the priority. Press Enter to save.
5. Choose Start or run `mendcode mflow start --dir DATA` in that project. Stop Mflow before changing the room or relay.

### Origins and authentication

The coordinator protocol is `mendcode-v2-mflow`; only literal loopback HTTP/WS origins are accepted. WebSocket spellings normalize to HTTP; this is an HTTP Request protocol, not legacy WebSocket signaling.

Redirects are refused. Use a user-managed SSH tunnel for a relay on another machine, and separate tokens for independent trust domains.

- Tokens are authenticated for every request.
- Revoked tokens fail immediately.
- Read-only tokens cannot use Mflow.
- Failed authentication is rate limited.

## Protocol and implementation

### Audit endpoints

The six audit endpoints are:

| Endpoint | Alternative |
|---|---|
| `GET /mflow/` | Also `/mflow/status` |
| `POST /mflow/activate` | |
| `GET /mflow/scan` | |
| `GET /mflow/relay-guide` | |
| `POST /mflow/deactivate` | |
| `POST /mflow/remove` | |

JSON activation accepts `room`, `relayMode: "local"`, `signaling`, `tokenFile`, `hookPriority`; raw secret inputs are refused.

`GET /mflow/health` returns the protocol and coordinator counts. `GET /mflow/room?room=NAME` returns peers and locks. Room names must be 1 to 200 characters without control characters.

`POST /mflow/lease` takes `{room, owner, lease}`. Use 64 lowercase hex digits for `owner`. The coordinator binds it to the token name. Lease actions are `join`, `leave`, `acquire`, `renew` and `release`. Bodies are bounded to 32 KiB.

Scanning lists the actual listener and probes only an explicitly configured authenticated loopback relay; it does not scan LANs.

Native protocol commands are `mflow.query`, `mflow.change`, `mflow.lease`, with typed client helpers. None is classified as read-only.

### Limits and evidence

External `mflow-cli` relay compatibility and file sync remain blocked on a real service/protocol adapter.

Remote agent-command authority remains off; this batch shares lease metadata, never session content or remote pause/stop commands. No external service is exercised by tests.

Frames: `bun scripts/render-frames.ts .agents-frames/B73 --b73 100x30 180x50` (temporary app harness).
