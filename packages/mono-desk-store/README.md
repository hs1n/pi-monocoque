# @hs1n/mono-desk-store

A local SQLite store for the decisions that wait for you and the workstreams you track, shared by
every [Pi Agent](https://github.com/badlogic/pi-mono) session on your machine. It is internal to
[`pi-monocoque`](https://github.com/hs1n/pi-monocoque): a library for the extensions in this repo
and for local agents, not a Pi extension; it registers no tool or command.

## What it provides

One SQLite file at `$XDG_DATA_HOME/mono-desk/desk.db` (else
`~/.local/share/mono-desk/desk.db`), with WAL mode, a busy timeout and `0700`/`0600` permissions.
It holds decisions (question, options, source, requester, context, due date, workstream; decided
or withdrawn by `user` or `agent`) and workstreams (owner, status, next step, blocked on, the
session that tracks it, the user's question to that session and its reply, and a log of their
changes with who made each), plus session presence and marks. It also holds the goals of
`mono-goal`: one open goal per workstream, the session that owns it, and the verdict of each
check. Answers reach the asking session once, and the user can take one
back for 10 seconds first (`reopenDecision`). Resolved decisions, done
workstreams, and achieved or cleared goals are securely deleted after 30 days. `openDesk()` returns a `DeskStore` handle. `inspectDesk()` reads the file read-only for a health report and changes nothing.

```ts
import { openDesk } from "@hs1n/mono-desk-store";

const desk = await openDesk();
const d = desk.addDecision({ question: "Postgres or SQLite?", source: "a2a:alice" });
desk.answerDecision(d.id, "Postgres", "user");
desk.close();
```

## Used by

- [`mono-desk`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk) — the `desk`
  tool, `/desk` and the answer watcher.
- External local agents through the same TypeScript API.

## Conventions

- Node built-ins only: `node:sqlite` is loaded on demand and a missing module becomes
  `SQLITE_UNAVAILABLE` naming this package.
- Schema changes are migrations (`PRAGMA user_version`); never edit an applied migration.
- `clean()`, `loadSqlite`, path building and the SQLite open sequence come from
  `@hs1n/mono-store-kit`; this store keeps its own schema, migration and error type.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
