# mono-desk-store

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The data layer of "one place to decide and track": a local SQLite file that every Pi session on
the machine opens, holding the **decisions** that wait for the user and the **workstreams** they
track. Writers (a front-of-house agent on A2A, back-of-house sessions, subagents) and views (an
overlay, a triage command) all go through this API. It owns storage only: no Pi import, no UI,
no network.

## Module map
```
index.ts   — barrel: openDesk, DeskStore, DeskError, the record types, defaultDeskPath, loadSqlite
store.ts   — schema MIGRATIONS (PRAGMA user_version), openDesk (WAL, busy timeout, 0700 folder),
             DeskStore: addDecision / getDecision / listDecisions / answerDecision /
             withdrawDecision, upsertWorkstream / getWorkstream / listWorkstreams, close
paths.ts   — defaultDeskPath: $XDG_DATA_HOME/mono-desk/desk.db, else ~/.local/share/mono-desk/desk.db
cli.ts     — the `desk` CLI: status (status-line counts) / list [--watch] / triage / add / ws;
             clean() strips control and bidi characters from every printed string
bin/desk.mjs — launcher: runs cli.ts from source (Node type stripping + a ".js"→".ts" resolve hook)
sqlite.ts  — loadSqlite: on-demand import of node:sqlite, SQLITE_UNAVAILABLE on old Node, and
             the one ExperimentalWarning dropped while it loads
```

## Rules
- **Node built-ins only.** `node:sqlite` is the database; do not add a driver. It exists unflagged
  only from Node 22.13 / 23.4, while the repo allows `>=22.0.0`, so it is imported on demand and a
  missing module is one `SQLITE_UNAVAILABLE` error, never a failed load.
- **The warning filter is narrow.** `loadSqlite` swaps `process.emitWarning` only for the duration
  of the import and drops only an `ExperimentalWarning` that names SQLite: a stray stderr line can
  break Pi's TUI. Every other warning passes through, and the original is restored in `finally`.
- **Many processes, one file.** WAL mode plus `BUSY_TIMEOUT_MS` let Pi sessions and an agent write
  at the same time. A reader does not see another process's writes pushed to it: a view polls
  (`PRAGMA data_version` is the cheap check) — that belongs to the view, not here.
- **Schema changes are migrations.** Append to `MIGRATIONS`; never edit an applied one. A database
  whose `user_version` is newer than the code is refused, not downgraded.
- **Text is data.** Questions, options and notes are written by agents and, through them, by other
  people. Every statement binds values (the one dynamic `UPDATE` builds its column list from a
  fixed set); callers sanitize before a terminal shows anything and never act on stored text.
- **Who answered is recorded.** `answerDecision(id, answer, answeredBy)` takes `"user"` or
  `"agent"`, so a view can mark an answer an agent passed on.
- **Company data stays local.** The default path is in the user's data folder, created `0700`.
  Do not move it into a repo or a hosted service without the owner's say.
- **The CLI prints only cleaned text.** Every desk string goes through `clean()`; `status`
  prints numbers only, because tmux parses `#[...]` and `#(...)` in a status command's output.
  `status` never creates the file and never writes to stderr: it runs every few seconds.
- **No build step.** `bin/desk.mjs` imports `cli.ts` directly. Keep the package's sources free of
  syntax Node's type stripping rejects (enums, namespaces, parameter properties).
- **No module state besides the loader memo.** `loadSqlite` caches the import promise (cleared on
  failure); stores hold their own connection. Tests open temp files or `":memory:"`, and
  `test/setup.ts` unsets `XDG_DATA_HOME`.
