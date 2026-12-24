# mono-desk

Pi extension in `pi-monocoque`. Lockstep version with the rest of the family. Storage is
`@hs1n/mono-desk-store`; this package owns the `desk` tool and the answer watcher.

## Module map
```
index.ts   — extension entry: registerDeskTool, registerDeskCommand, session_start → startWatcher,
             session_shutdown → stop + close
presence.ts — the foreground session on the desk: startPresence, presenceTick (register,
             heartbeat every HEARTBEAT_MS, title refresh every TITLE_REFRESH_MS), setPresenceStatus
             (agent_start/agent_end), setPresenceRole (/desk role), stopPresence; formatTitle,
             normalizeRole, resolveRole
command.ts — `/desk` (the desk and its sessions), `/desk role <name>`, `/desk setup` and
             `/desk setup remove`: the store's
             planSetup/applySetup behind a ui.confirm that shows the exact change
desk.ts    — getDesk/closeDesk (one connection per process), runDesk (the six actions),
             the watcher (startWatcher, checkAnswers, formatAnswers), PROMPT_GUIDELINES, __resetDesk
schema.ts  — TOOL_NAME "desk", ANSWER_MESSAGE_TYPE "mono-desk-answer", DeskParamsSchema
```

## Actions

| Action | Needs | Does |
| --- | --- | --- |
| `ask` | `question` | Adds an open decision, `source: pi:<sessionId>`, and watches it |
| `answer` | `id`, `answer` | Decides it with `answeredBy: "agent"`; refused unless this session raised it — the user answered in this chat |
| `withdraw` | `id` | Withdraws it with `withdrawnBy: "agent"`; refused unless this session raised it |
| `get` | `id` | One decision |
| `list` | — | Open decisions and live workstreams, at most `LIST_LIMIT` (30) of each, then "… and N more" |
| `track` | `name` | Creates or patches a workstream; `""` clears `next`, `blockedOn`, `owner` |

A store error (`DeskError`) or a missing field throws, which Pi reports as a failed call.

## `/desk setup`

The logic is `@hs1n/mono-desk-store`'s `setup.ts`; the command only shows `describeSetup(plan)` in
`ctx.ui.confirm` and applies on yes. It resolves the CLI from the store package itself
(`import.meta.url`), so the user never looks for the checkout. Without a UI it does nothing.

## Presence

`session_start` starts presence for a session with an id; the watcher tick registers it and then
heartbeats. `agent_start` / `agent_end` set working / idle at once; `session_shutdown` removes the
row. The title, `pi:<role> · <status>[ · ! <n> to decide]`, goes through `ctx.ui.setTitle` (OSC 0,
which tmux shows as the pane title); Pi resets the title on some session events, so it is set
again every `TITLE_REFRESH_MS`. The role is `/desk role` (kept for the process, across `/new`),
then `$PI_DESK_ROLE`, the session name, the directory name — an empty value counts as unset —
normalized to `ROLE_PATTERN`. Subagent children do not load this extension, so only the
foreground session reports. Every presence call swallows desk errors: presence never fails a turn.

## Wrap-up

`/desk wrap` confirms, then sets the desk's `wrap` mark. The watcher tick (`checkWrap`) sends a
`desk-wrap` message (`wrapPrompt`: track the workstream named after the role, note uncommitted
changes, list open decisions) with `triggerTurn` and `followUp` when the mark is newer than the
last one this watcher handled, which starts at the watcher's start: one request reaches every
running session once, and none started later.

## Rules
- **One connection per process.** `getDesk()` memoizes the open; a failed open is not cached, so
  the tool reports the error (for example `SQLITE_UNAVAILABLE`) on each call instead of once.
- **The watcher follows the foreground session.** `session_start` replaces it; a session without
  an id has none. Every `WATCH_INTERVAL_MS` it fetches the connection through `getDesk()` — so a
  desk that could not be opened at start, or one reopened after `/new`, is picked up — loads once
  the open decisions whose `source` is this session (decisions raised before a restart are
  covered), and checks `PRAGMA data_version`. When a watched decision is no longer open, it sends
  one `mono-desk-answer` message with `triggerTurn: true, deliverAs: "followUp"` for all of them
  and stops watching them.
- **Own writes do not wake the session.** `data_version` ignores this connection's commits, so
  `ask`, `answer` and `withdraw` set `dirty` to force the next check, and `answer` / `withdraw`
  drop the id right after the write: the agent already knows.
- **No session settles another's question.** `answer` and `withdraw` are refused for a decision
  another session raised: an injected agent could otherwise answer it and start a turn there with
  no user present. The user answers those with `desk triage`. The model never sees session ids
  (`from: this session` / `the "api" session` / `another Pi session`), so it cannot claim one.
- **Text is data.** Every desk string goes through `clean()` before the model sees it; `get`,
  `list` and the follow-up carry `DATA_NOTE`, and the follow-up quotes questions and answers as
  JSON strings, so a `"` in one cannot pose as another entry. The guidelines tell the model never to answer for the user.
- **Tests** call `__resetDesk(path)` for a temp file; `test/setup.ts` resets it before each test
  and removes the default desk folder under the test HOME.

## Limits
- `source` is free text for other store writers (the `desk` CLI writes `cli`). A local process that
  writes the store directly with `source: "pi:<id>"` could place a decision on that session's
  watcher; it needs the id, which nothing shows to a model, and write access to your desk file.
- A decision another in-process session resolves through the store directly (not through this
  tool) is seen only on the next own write, because it shares the connection. Pi's subagents use
  the tool, so this does not arise today.
- Only the foreground session is watched. A detached or child session's decisions are reported to
  the foreground session only if they share its session id.
