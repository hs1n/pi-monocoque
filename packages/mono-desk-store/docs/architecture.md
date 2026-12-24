# mono-desk-store

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The data layer of "one place to decide and track": a local SQLite file that every Pi session on
the machine opens, holding the **decisions** that wait for the user and the **workstreams** they
track. Writers (Pi sessions through `mono-desk`, the `desk` CLI, other local agents) and views
(`desk status`, `desk triage`, `desk list --watch`) all go through this API. It owns storage only: no Pi import, no UI,
no network.

## Module map
```
index.ts   — barrel: openDesk, DeskStore, DeskError, LIMITS, BUSY_TIMEOUT_MS, the record types,
             defaultDeskPath, DESK_DIR_NAME, DESK_FILE_NAME, loadSqlite, SQLITE_UNAVAILABLE, clean
store.ts   — schema MIGRATIONS (PRAGMA user_version), openDesk (WAL, busy timeout, 0700 folder),
             DeskStore: addDecision / getDecision / listDecisions / answerDecision /
             withdrawDecision, upsertWorkstream / getWorkstream / listWorkstreams,
             registerSession / updateSession / getSession / sessionForSource / removeSession /
             listSessions (live = heartbeat within SESSION_STALE_MS), claimNotifications, prune, setMark / getMark, dataVersion,
             close
paths.ts   — defaultDeskPath: $XDG_DATA_HOME/mono-desk/desk.db, else ~/.local/share/mono-desk/desk.db
cli.ts     — the `desk` CLI: status (status-line badges, --notify) / list [--watch] / triage /
             sessions / jump / open / wrap / brief / prune / add / ws / setup;
             prints every string through clean()
setup.ts   — desk setup: planSetup / describeSetup / applySetup, planRemove / applyRemove,
             tmuxConfPath, splitBlock (the managed block between BLOCK_BEGIN and BLOCK_END), reloadTmux
style.ts   — makeStyle (ANSI bold/dim/colors, a no-op when off), wantsColor (TTY, NO_COLOR,
             FORCE_COLOR), padVisible
text.ts    — clean(): controls become spaces; format characters (zero-width, bidi, tags) and
             variation selectors are removed
bin/desk.mjs — launcher: runs cli.ts from source (Node type stripping + a ".js"→".ts" resolve hook)
sqlite.ts  — loadSqlite: on-demand import of node:sqlite, SQLITE_UNAVAILABLE on old Node, and
             the one ExperimentalWarning dropped while it loads
```

## Rules
- **Node built-ins only.** `node:sqlite` is the database; do not add a driver. It exists unflagged
  from Node 22.13, and its busy `timeout` and `isOpen` from 22.16, while the repo allows `>=22.0.0`, so it is imported on demand and a
  missing module is one `SQLITE_UNAVAILABLE` error, never a failed load.
- **The warning filter is narrow.** `loadSqlite` swaps `process.emitWarning` only for the duration
  of the import and drops only an `ExperimentalWarning` that names SQLite: a stray stderr line can
  break Pi's TUI. Every other warning passes through, and the original is restored in `finally`.
- **Writes are race-safe.** `answerDecision` and `withdrawDecision` update only an open row and
  throw when none matched, so neither overwrites an answer another process just gave.
  `upsertWorkstream` inserts with `INSERT OR IGNORE`, so two first writers of one name do not hit
  the UNIQUE constraint. A migration re-reads `user_version` under `BEGIN IMMEDIATE`, so processes
  opening a new desk together do not run it twice.
- **Marks are points in time.** Migration 4 adds `marks (name, at)`; `wrap` is the only name.
  `desk wrap` and `/desk wrap` set it; each session's watcher compares it with the newest request
  it handled (starting at its own start time) and asks its agent once. `desk brief` reads from it.
- **The desk forgets resolved decisions and done workstreams.** `prune(days)` deletes
  resolved decisions and done workstreams whose `updated_at` is older than `days` (default `RETENTION_DAYS`, 30);
  `registerSession` runs it, so it happens once per Pi session start. Connections set
  `secure_delete`, and a prune that deleted rows runs `wal_checkpoint(TRUNCATE)`, best effort.
- **Each notice is claimed once.** Migration 3 adds `notified_at` and `overdue_notified_at` to
  `decisions`, and marks rows already there as announced. `claimNotifications` sets a column
  with `UPDATE … WHERE <column> IS NULL AND status = 'open'` and hands out only the rows it
  changed, so concurrent status lines never announce one decision twice. `desk status --notify`
  claims only inside tmux, and a failed notice never stops the counts.
- **Sessions are presence, not history.** Migration 2 adds `sessions`: one row per running Pi
  session (role, working/idle, tmux pane, pid, heartbeat). `listSessions` shows rows whose
  heartbeat is within `SESSION_STALE_MS` (30 s); `registerSession` deletes rows gone for a day.
  Roles match `ROLE_PATTERN` and panes `%<n>`, because both land in pane titles and tmux
  commands. `jump` runs tmux through `execFile`, never a shell.
- **Color is the CLI's own.** `style.ts` wraps text that `clean()` already passed, so the only
  escapes on screen are its SGR codes; it is off for pipes and tests unless `FORCE_COLOR`.
- **Input is bounded and strict.** `LIMITS` caps every text field and the option count; `dueAt`
  must be ISO-8601 (free text that `Date.parse` accepts is refused) and is stored as UTC.
- **Many processes, one file.** WAL mode plus `BUSY_TIMEOUT_MS` let Pi sessions and an agent write
  at the same time. A reader does not see another process's writes pushed to it: a view polls
  (`PRAGMA data_version` is the cheap check) — that belongs to the view, not here.
- **Schema changes are migrations.** Append to `MIGRATIONS`; never edit an applied one. A database
  whose `user_version` is newer than the code is refused, not downgraded.
- **Text is data.** Questions, options and notes are written by agents and, through them, by other
  people. Every statement binds values (the one dynamic `UPDATE` builds its column list from a
  fixed set); callers sanitize before a terminal shows anything and never act on stored text.
- **Who answered or withdrew is recorded.** `answerDecision(id, answer, answeredBy)` and
  `withdrawDecision(id, withdrawnBy)` take `"user"` or `"agent"`, so a view can tell an answer
  or withdrawal recorded by an agent from the user's own.
- **Company data stays local.** The default path is in the user's data folder. Every open sets the
  folder to `0700` and the database and its WAL/SHM files to `0600`, also when they existed with
  wider modes.
  Do not move it into a repo or a hosted service without the owner's say.
- **The CLI prints only cleaned text.** Every desk string goes through `clean()`; `status`
  prints numbers only, because tmux parses `#[...]` and `#(...)` in a status command's output.
  `status` never creates the file and never writes to stderr: it runs every few seconds.
- **Setup asks, then edits only its own block.** `planSetup` reads only; callers show
  `describeSetup` and ask before `applySetup`. The block is replaced in place on a rerun, a `.bak`
  is written first, and the file keeps its mode. Lines the user set themselves (`status-right`,
  `status-interval`, a prefix binding on the chosen key) are left out of the block and reported.
  Key names must match `[CMS]-…<letter|digit>`, and a home path with characters other than
  `[A-Za-z0-9_./-]` is refused, because the path lands inside a tmux string and then a shell
  command. A foreign `~/.local/bin/desk` is never replaced, and remove deletes only a link to
  this desk.
- **No build step.** `bin/desk.mjs` imports `cli.ts` directly. Keep the package's sources free of
  syntax Node's type stripping rejects (enums, namespaces, parameter properties).
- **No module state besides the loader memo.** `loadSqlite` caches the import promise (cleared on
  failure); stores hold their own connection. Tests open temp files or `":memory:"`, and
  `test/setup.ts` unsets `XDG_DATA_HOME`.
