# Bridge protocol (v1)

JSON over a WebSocket on `127.0.0.1:<port>`. `GET /health` is the only unauthenticated endpoint.

Authenticate with an `Authorization: Bearer <token>` header, or by sending `hello` with `token` first.
A wrong token gets `{ok:false,error:"unauthorized"}` and close code 4401.

- Request: `{ "id": 1, "type": "<name>", ...params }`
- Reply: `{ "replyTo": 1, "ok": true, "data": {...} }` or `{ "replyTo": 1, "ok": false, "error": "..." }`
- Push: `{ "type": "event", "sessionId": "...", "seq": 12, "event": {...} }`

## Requests

| Type | Params | Notes |
| --- | --- | --- |
| `hello` | `token` | Bridge version, home directory, `agents: {claude, antigravity}` (Antigravity once its CLI is installed) |
| `bridge.status` | `fresh?` | Account, models, commands, Claude Code version. Cached for a minute unless `fresh`, which asks a new Claude Code process. A signed-out account has `tokenSource: "none"` |
| `sessions.list` | `dir?`, `limit?`, `offset?` | Claude's and Antigravity's sessions, newest first. Rows carry `agent` and, when the session is live, `state` |
| `session.open` | `sessionId?`, `agent?`, `cwd?`, `model?`, `mode?`, `effort?`, `afterSeq?`, `epoch?` | Starts or resumes, subscribes, returns `agent`, `epoch`, `history` (when `afterSeq` is 0, events were lost, or the client's numbers belong to another epoch) plus buffered `events` |
| `session.leave` / `session.stop` | `sessionId` | Unsubscribe / end the process |
| `user.message` | `sessionId`, `text`, `attachments[]` | Attachment: `{kind:"image",mediaType,data}` or `{kind:"file",name,data}` (base64) |
| `interrupt` | `sessionId` | |
| `permission.response` | `sessionId`, `requestId`, `decision` | `allow`, `allow_always`, `deny` |
| `set.model` / `set.mode` / `set.effort` | `sessionId`, value | Modes: `default`, `acceptEdits`, `plan`, `bypassPermissions` |
| `context.usage` / `mcp.status` / `commands.list` | `sessionId` | |
| `session.rename` / `session.delete` | `sessionId`, `title?` | Claude only |
| `antigravity.usage` | | Antigravity's limits from `agy -p /usage` (`agy-usage.js`): `{description, groups: [{name, description, buckets: [{id, name, description, window, remainingFraction, resetsAt}]}], credits}`. `window` is `weekly` or `5h`; `resetsAt` is epoch ms, null for an untouched limit; `credits` (from `/credits`) is null if it could not be read. Requests made while a read is running share it |
| `fs.list` / `fs.mkdir` | `path` | Folders only. `fs.list` also returns `storage: {path, accessible}` for the phone's own storage (null off Android); it is not accessible until Termux has the storage permission |

## Events

`sdk` (an Agent SDK message, verbatim, in `message`), `user.echo`, `state`
(`idle` / `running` / `waiting_permission`, plus model, mode, effort), `permission.request`,
`permission.resolved`, `error`, `closed`.

Events are numbered per session, starting again at 1 whenever the bridge starts a new process for
it; the `epoch` from `session.open` says which numbering a client is following. If the `epoch` sent
back differs, or `afterSeq` is past the session's `seq`, the bridge treats `afterSeq` as 0. Streamed deltas are dropped from the replay buffer once the
complete assistant message has arrived.

## Antigravity sessions

`session.open` with `agent: "antigravity"` (or the id of one) runs the session through `agy acp`
(`acp.js`). A new session's id is the one Antigravity picks. Its updates arrive as the same `sdk`
events as Claude's: `stream_event` deltas, `assistant` messages with `text`, `thinking` and `tool_use`
blocks (tool names mapped to Claude's where they match: `Bash`, `Edit`, `Write`, `Read`, `Grep`,
`WebFetch`), `user` messages with `tool_result`, and a `result` per turn. An authentication error is an
`assistant` message with `error: "authentication_failed"`. `set.model`, `set.effort`, `context.usage`
and `mcp.status` are not available; `set.mode` works for modes Antigravity has. Usage limits are not
per session: `antigravity.usage`.

## Gemini writer

Every Claude session gets an in-process MCP server, `gemini`, with one tool, `write` (`gemini.js`):
`prompt_file`, `out_file` (must not exist), optional `model` (`auto`, `hydrogen`, `neon`, `carbon`) and
`thinking` (`low`, `medium`, `high`). It is pre-allowed and returns only a one-line summary; the reply goes
to `out_file`.

The bridge passes each call to the most recently connected app as a push,
`{ "type": "gemini.write", "requestId", "prompt", "model", "thinking", "timeoutSeconds" }`. The app has the
Gemini web app write it (a hidden WebView signed in with the phone's Google account, on its Gemini chat
limits) and answers with the request `gemini.result` `{ requestId, text, words, seconds, label }` or
`{ requestId, error, code }`.
