# Client contract

The part of the opt-in [HTTP adapter](remote.md#http-adapter-b34) a third-party terminal, app or script may build on. It is
versioned, and its OpenAPI 3.1 document is generated from the daemon's own routes.

- **Version:** `1` (`x-mendcode-client-contract` in the document, `MENDCODE_CLIENT_CONTRACT` in the environment of a [custom terminal](build-your-own-tui.md)).
- **Document:** [`client-contract.openapi.json`](client-contract.openapi.json), or `mendcode generate --httpapi --contract` for the one your build serves. A test keeps the file equal to what the code generates.
- **Stable means:** a route listed here keeps its path, method, request fields and response fields while the version stays. A new optional field or a new event type does not raise the version, so a client ignores what it does not know. Anything else changes the version and is named in the [CHANGELOG](../CHANGELOG.md). Routes not listed here (workflows, PTY, files, console, config) can change in any release.

## Connect

HTTP is off until you start it: `mendcode serve --dir DATA --cwd PROJECT` after `mendcode remote token create --dir DATA --name my-client`.
Send the token as `Authorization: Bearer TOKEN`. Use a **full token** for the routes below except health. A read-only token can check health, but cannot list sessions through REST or follow global SSE.

For another machine use an SSH tunnel ([remote](remote.md#http-adapter-b34)). A local app can also [identify itself to the daemon](remote.md#http-adapter-b34) with `x-mendcode-local`; this does not replace the token. That app can also mark the messages a person typed, with `x-mendcode-author: person` ([when it counts](remote.md#messages-you-type-in-your-own-app)); while a turn runs, their short answer arrives in `GET /global/event` as `quick.reply` (`sessionId`, `queueId`, `message`, `sentAt`, `text`).

## Routes

| Job | Route |
|---|---|
| Is it there, which build | `GET /global/health` |
| Follow everything live (SSE) | `GET /global/event` |
| List, create, read, rename, delete a session | `GET` `POST /session`, `GET` `PATCH` `DELETE /session/{sessionID}`, `GET /session/status` |
| Read the conversation | `GET /session/{sessionID}/message` (`limit` selects the newest messages, oldest first unless `order=desc`), `GET .../message/{messageID}` |
| Submit a message | `POST /session/{sessionID}/prompt_async` (returns 204 once admitted; the answer arrives as events), or `POST .../message` to wait for the reply |
| Stop a turn | `POST /session/{sessionID}/abort`, `POST .../cancel-turn` |
| Fork, todo list, changes | `POST .../fork`, `GET .../todo`, `GET .../diff` |
| Answer an approval | `GET /permission`, `POST /permission/{requestID}/reply` with `{"reply": "once" \| "always" \| "reject"}` |
| Answer an approval in one session | `POST /session/{sessionID}/permissions/{permissionID}` with `{"response":"once"}`. Use `always` for a session grant or `reject` to deny. |
| Answer a question | `GET /question`, `POST /question/{requestID}/reply` with `{"answers": [["choice"]]}`, `POST .../reject` |
| What to offer in a picker | `GET /agent`, `GET /provider`, `GET /command` |

Submit body: `{"parts": [{"type": "text", "text": "..."}], "model"?: {...}, "agent"?: "build"}` ([session REST](session-rest.md)).
Pass `directory=PROJECT` (query) or `x-mendcode-workspace` to choose the project.

## Events

`GET /global/event` is Server-Sent Events. Each message is `event: message` with a JSON `data`:

```json
{"directory": "/work/project", "payload": {"id": "ses_x:41", "type": "item.delta", "properties": {"sessionId": "ses_x", "itemId": "itm_y", "text": "Hel"}}}
```

- First `server.connected`, then `server.heartbeat` every 10 seconds. A stream that stalls or ends is reopened by the client; read the session's messages again to catch up.
- `payload.type` is the daemon's event name; `properties` is the event without its `type`. The ones a terminal needs: `turn.started`, `turn.completed`, `turn.failed`, `turn.cancelled`, `item.started`, `item.delta` (a piece of text), `item.completed` (the finished item: message, reasoning, tool call), `server.request` (an approval or a question: `kind`, `title`, `detail`, `options`), `server.request.resolved`, `queue.changed`, `session.created`, `session.removed`, `usage.recorded`.
- The full list and field shapes are the socket protocol's: `mendcode generate` prints the schema, and unknown types are ignored.
- Pass `directory=PROJECT` to get one project's events (plus global ones).

## Example

[`examples/minimal-client/client.ts`](../examples/minimal-client/client.ts) is a complete client in about 80 lines: it follows the
event stream, submits a prompt and answers approvals from the keyboard. Run it with
`MENDCODE_URL=http://127.0.0.1:4096 MENDCODE_TOKEN=... bun examples/minimal-client/client.ts "explain this repo"`.

See also: [build your own terminal](build-your-own-tui.md), [embedding](embedding.md) (the stdio JSON-RPC `app-server`, for programs that start MendCode themselves).
