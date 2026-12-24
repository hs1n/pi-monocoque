# mono-desk

Pi extension in `pi-monocoque`. Lockstep version with the rest of the family. Storage is
`@hs1n/mono-desk-store`; this package owns the `desk` tool and the answer watcher.

## Module map
```
index.ts   — extension entry: registerDeskTool, session_start → startWatcher, session_shutdown → stop + close
desk.ts    — getDesk/closeDesk (one connection per process), runDesk (the six actions),
             the watcher (startWatcher, checkAnswers, formatAnswers), PROMPT_GUIDELINES, __resetDesk
schema.ts  — TOOL_NAME "desk", ANSWER_MESSAGE_TYPE "mono-desk-answer", DeskParamsSchema
```

## Actions

| Action | Needs | Does |
| --- | --- | --- |
| `ask` | `question` | Adds an open decision, `source: pi:<sessionId>`, and watches it |
| `answer` | `id`, `answer` | Decides it with `answeredBy: "agent"` — only for an answer the user gave in the conversation |
| `withdraw` | `id` | Withdraws it; refused unless this session raised it |
| `get` | `id` | One decision |
| `list` | — | Open decisions and live workstreams |
| `track` | `name` | Creates or patches a workstream; `""` clears `next`, `blockedOn`, `owner` |

A store error (`DeskError`) or a missing field throws, which Pi reports as a failed call.

## Rules
- **One connection per process.** `getDesk()` memoizes the open; a failed open is not cached, so
  the tool reports the error (for example `SQLITE_UNAVAILABLE`) on each call instead of once.
- **The watcher follows the foreground session.** `session_start` replaces it. It loads the open
  decisions whose `source` is this session — so decisions raised before a restart are covered — and
  every `WATCH_INTERVAL_MS` checks `PRAGMA data_version`. When a watched decision is no longer
  open, it sends one `mono-desk-answer` message with `triggerTurn: true, deliverAs: "followUp"`
  for all of them and stops watching them.
- **Own writes do not wake the session.** `data_version` ignores this connection's commits, so a
  write through the tool sets `dirty` to force the next check, and `answer` / `withdraw` drop the
  id first: the agent already knows.
- **Text is data.** Every desk string goes through `clean()` before the model sees it, and `get` /
  `list` start with `DATA_NOTE`. The guidelines tell the model never to answer for the user.
- **Tests** call `__resetDesk(path)` for a temp file; `test/setup.ts` resets it before each test
  and removes the default desk folder under the test HOME.

## Limits
- A decision another in-process session resolves through the store directly (not through this
  tool) is seen only on the next own write, because it shares the connection. Pi's subagents use
  the tool, so this does not arise today.
- Only the foreground session is watched. A detached or child session's decisions are reported to
  the foreground session only if they share its session id.
