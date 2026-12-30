# mono-desk-store

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The data layer of "one place to decide and track": a local SQLite file that every Pi session on
the machine opens, holding the **decisions** that wait for the user and the **workstreams** they
track. Writers (Pi sessions through `mono-desk`, other local agents) and the one view (`/desk`
and the footer in `mono-desk`) all go through this API. It owns storage only: no Pi import, no UI,
no network. Bootstrap mechanics (SQLite loading, path resolution, open/migrate/permissions and
bounded-text helpers) come from the shared `mono-store-kit` library.

## Module map
```
index.ts   — barrel: openDesk, DeskStore, DeskError, GoalOwnedError, LIMITS, OPEN_LIMITS, BUSY_TIMEOUT_MS, the record and
             input types (also Goal, NewGoal, GoalPatch, GoalVerdict, GoalVerdictRecord), and
             input types, isUndoable, UNDO_MS, ROLE_PATTERN, SESSION_STALE_MS, defaultDeskPath,
             DESK_DIR_NAME, DESK_FILE_NAME, loadSqlite, SQLITE_UNAVAILABLE, clean,
             schemaTooNew and SchemaTooNew (from mono-store-kit)
store.ts   — schema MIGRATIONS (PRAGMA user_version), openDesk via mono-store-kit openStore
             (WAL, busy timeout, 0700 folder), DeskStore: addDecision / getDecision / listDecisions /
             answerDecision / withdrawDecision, reopenDecision (undo), askBack / listAskedBack /
             markAskedBackDelivered, reviseDecision, snoozeDecision, listResolvedSince,
             listUndelivered / markDelivered, listDialogDecisions / dropDialogDecisions,
             upsertWorkstream / getWorkstream / listWorkstreams, trackedBy, askWorkstream /
             withdrawWorkstreamAsk / markWorkstreamAskDelivered, workstreamNews /
             markEditsDelivered, countWorkstreamEvents / listWorkstreamEvents, listDoneSince, registerSession /
             updateSession / getSession / sessionForSource (live only, same freshness as
             listSessions) / removeSession / listSessions (live = heartbeat within
             SESSION_STALE_MS), createGoal / getGoal / listGoalsByOwner / updateGoal / claimGoal /
             recordVerdicts / saveCheck / openGoalDecision / listGoalDecisionIds / lastVerdicts / listVerdicts, prune, setMark / getMark / clearMark, claimBell, now, dataVersion,
             close; isUndoable and UNDO_MS; RETENTION_DAYS; defaultDeskPath and DESK_* constants
             over defaultStorePath; DESK_SCHEMA_VERSION (MIGRATIONS.length) and inspectDesk:
             a read-only open (no create, migration, prune or WAL switch) that gives the sizes,
             user_version, the .v<N>.bak backups, the open counts and every session row
```

## Rules
- **Node built-ins only.** `node:sqlite` is the database; do not add a driver. It exists unflagged
  from Node 22.13, and its busy `timeout` and `isOpen` from 22.16, while the repo allows `>=22.0.0`, so it is loaded on demand through
  `mono-store-kit`'s `loadSqlite` and a missing module is one `SQLITE_UNAVAILABLE` error naming
  `mono-desk-store`, never a failed load.
- **The warning filter is narrow.** `mono-store-kit`'s `loadSqlite` swaps `process.emitWarning` only
  for the duration of the import and drops only an `ExperimentalWarning` that names SQLite: a stray
  stderr line can break Pi's TUI. Every other warning passes through, and the original is restored
  in `finally`.
- **Writes are race-safe.** `answerDecision` and `withdrawDecision` update only an open row and
  throw when none matched, so neither overwrites an answer another process just gave.
  `upsertWorkstream` inserts with `INSERT OR IGNORE`, so two first writers of one name do not hit
  the UNIQUE constraint. A migration re-reads `user_version` under `BEGIN IMMEDIATE`, so processes
  opening a new desk together do not run it twice.
- **Marks are points in time.** Migration 4 adds `marks (name, at)`. The names are fixed
  (`DeskMark`), so no schema change was needed for the later ones:
  - `wrap`: `/desk wrap` sets it; each session's watcher compares it with the newest request it
    handled (starting at its own start time) and asks its agent once.
  - `quiet`: set by `/desk bell off`, removed by `clearMark` on `/desk bell on`; while it exists no
    session rings.
  - `bell`: the creation time of the newest decision some session rang for. `claimBell(upTo)` is
    one upsert that moves it only forward, so of the sessions that see a new decision exactly one
    gets `true` and rings.
- **A dialog copy is an ordinary decision with a link.** `dialog_call` and `dialog_index` tie it
  to one question of a question dialog in the asking session. `dropDialogDecisions` deletes only
  copies never delivered: those the dialog was answered from stay as a record.
- **A question back is one pending text, not a thread.** `askBack` replaces any earlier one and
  resets its delivery; `markAskedBackDelivered` matches `asked_back_at`, so a question asked
  while an older one was in flight still gets delivered. `reviseDecision` is the asker's reply:
  it rewrites the open row, clears a question back that was delivered (one not delivered yet
  stays, so the asker still gets it) and stamps `revised_at`. A recommendation
  survives a new option list only if that option is still offered. A later migration adds
  `revision_note`: JSON the store merges across the revisions of an open decision (the latest
  delivered question answered, the recommendation and the context it was raised with, which of
  question, context and options changed), so a later revision cannot wipe a move the user has
  not seen. `Decision.revisionNote` is its text, `recommendation "A" → "B"` against the options
  now (60 characters each), and last, as the longest, `context changed (was "…")` (one line,
  40 characters; not shown once the context is back to the one it was raised with).
- **Recommended and snoozed are hints, not states.** A migration adds `recommended`
  (an option index, checked against the options again on read) and `snoozed_until`. A snoozed
  decision is still `open`: answering, withdrawing and listing are unchanged, and
  `snoozeDecision` does not touch `updated_at`, so undo windows and Today are unaffected. Only
  the desk UI reads them.
- **A user's resolution can be taken back for `UNDO_MS` (10 s).** `isUndoable` holds while the
  user (never the agent) resolved it, it is not delivered, and the window has not passed.
  `reopenDecision` checks the same in its `UPDATE`, so a delivery that wins the race leaves the
  answer and the call throws. A reopened decision is open as before, with no answer and no
  resolver; it is not checked against `OPEN_LIMITS`, since it was open moments ago. The watcher
  holds delivery for the same window, so an undo never reaches the asking agent.
- **A workstream knows who tracks it, and keeps a change log.** A migration adds
  `workstreams.source`, `workstreams.tracked_at` and `workstream_events`.
  `upsertWorkstream(name, patch, writer)` runs in one write transaction. It sets `source` and
  `tracked_at` on an agent's write (also when nothing else changed), never on the user's; it
  writes only the fields whose value differs, so `updated_at` moves only on a real change; and it
  logs one event per write that changes the status, the next step or what it is blocked on, with
  who made it. `trackedBy(source)` is the workstream a session tracked last, unless done. A later
  migration adds `asked`, `asked_at`, `asked_delivered_at` (the user's question to the tracking
  session, cleared by that session's next track once delivered, as `reviseDecision` does for a
  decision) and `edits_delivered_id` (the last user event that session was told of);
  `workstreamNews(source)` reads both. Only the tracking session's own track clears the question.
  A session that takes a workstream over is set to its latest event (the user's earlier edits are
  not news to it, its track result shows the state) and gets an unanswered question again;
  `withdrawWorkstreamAsk` lets the user take one back, and logs a user event with `asked = ""`. One more migration adds `reply` and
  `replied_at` to workstreams and `reply` to `workstream_events`: an agent's `{ reply }` patch
  (refused from a user, and with no session) records both and counts as an update; the same reply
  again is not logged, unless that track answers a question it just cleared. `askWorkstream` logs
  the question as a user event with `asked` (a later migration), left out of `workstreamNews`'
  edits since `asked` itself carries it. The same migration adds `role`: an agent's event keeps
  the role its live session had, so the log still names it after the session ends; `""` in an event's `next`/`blocked_on` records a cleared field. `listWorkstreamEvents(since)`
  reads them oldest first, keeping the newest `limit`.
- **Goals have their own tables.** Migration 16 adds `goals` and `goal_verdicts` for `mono-goal`
  (ADR-0018). A goal names its workstream by name, as a decision does; it adds no workstream
  column. `owner_session` is the Pi session id that runs the checks. The workstream `owner` and
  `source` do not identify it. The status is `active`, `blocked`, `exhausted`, `achieved` or
  `cleared`. The first three are open. A partial UNIQUE index allows one open goal per workstream
  (case-insensitive). `createGoal` clears the open goal of that workstream in the same write
  transaction, only when it has the same owner. An open goal of another owner is never cleared
  there: `createGoal` throws `GoalOwnedError` (a `DeskError` with `workstream` and `status`), and
  writes nothing. The desk decision of a goal that `createGoal` clears is withdrawn as the agent
  (with `delivered_at`) in the same transaction, or marked delivered when it is resolved. `maxTurns` and `continuations` are at most `LIMITS.maxTurns` (1000). `achieved` and `cleared` are final: `updateGoal` never changes such a row. With
  an owner argument it changes only a row that this owner still owns, so a session that lost a
  goal cannot overwrite it. `claimGoal` gives the active or blocked goal of a workstream to a new
  owner and keeps its status; an exhausted goal is not claimed, and nor is one whose stored
  criteria are not readable. The criteria JSON is stored as given, not cleaned: a command must stay exact.
  `accepted_commands` is `{ "cwd": <path>, "commands": { <criterion id>: <command> } }`: the
  folder (a real path, at most `LIMITS.cwd` characters) and the exact command texts the user
  accepted for it. `updateGoal` refuses another shape. A stored row of another shape, such as the
  old flat object, reads as no accepted commands. No migration converts it.
  `recordVerdicts` writes one check (`check_no` from 1 per goal) in one transaction.
  `saveCheck(goalId, owner, verdicts, patch)` writes the verdicts (none is allowed) and the patch
  in one transaction, with the owner guard. It returns `false` and writes nothing when the goal
  is closed, missing or owned by another session. It throws only on bad input or a store error.
  `lastVerdicts` gives the latest row of each criterion, not only the rows of the last check.
- **Goals carry their autonomy limits.** Migration 17 adds to `goals` the limits `max_attempts`
  and `max_stale` (default 2) and `max_cost` (NULL: no cost limit), and the counters `attempts`
  (JSON: criterion id to the continuations that named it), `stale_runs`, `last_failed` (JSON: the
  failed ids of the last full check) and `cost_checked_at` (the newest session entry time already
  in `cost_used`). `createGoal` takes `maxAttempts`, `maxStaleRuns` and `maxCostUsd`;
  `LIMITS.maxAttempts`, `LIMITS.maxStaleRuns` (1000) and `LIMITS.maxCostUsd` (1 000 000) cap them.
  A stored value of another shape reads as the default or as none. `claimGoal` by a new owner
  sets `cost_checked_at` to now, so that session's earlier cost is not added. No check of
  `mono-goal` writes `exhausted` now; an old exhausted row keeps its rules.
- **Goals keep their judge model and regression rule.** Migration 18 adds to `goals`
  `judge_model` (TEXT, NULL: no model was set, or a row from before) and `stop_on_regression`
  (INTEGER, NOT NULL, default 1). `createGoal` takes `judgeModel` (trimmed, at most
  `LIMITS.judgeModel`, 500) and `stopOnRegression` (default true). `GoalPatch.judgeModel` sets or
  clears the model, so `mono-goal` can store the one it reads for a goal with none. A row from
  migration 17 reads as no judge model and `stopOnRegression: true`.
- **A goal holds one desk decision.** `decision_id` on a goal row is the decision that
  `mono-goal` opened at a stop. `openGoalDecision(goalId, owner, input)` adds the decision and
  stores its id in one write transaction, with the owner guard and the `OPEN_LIMITS` caps. It
  returns `undefined` and writes nothing when the goal is closed, missing or owned by another
  session. `listGoalDecisionIds()` gives every id that a goal holds; the desk watcher leaves
  those out, and the desk tool refuses an agent's `answer`, `revise` and `withdraw` of them. The id
  is the duplicate check: the store has no check by workstream and source.
- **The desk forgets resolved decisions and done workstreams.** `prune(days)` deletes
  resolved decisions and done workstreams whose `updated_at` is older than `days` (default `RETENTION_DAYS`, 30),
  except a decision that an active, blocked or exhausted goal holds,
  achieved, cleared and exhausted goals of that age with their verdicts, and workstream events older than that;
  `registerSession` runs it, so it happens once per Pi session that registers; a headless run
  (`pi -p`) does not register and does not prune. Connections set
  `secure_delete`, and a prune that deleted rows runs `wal_checkpoint(TRUNCATE)`, best effort.
- **Each answer is delivered once.** Migration 6 adds `delivered_at` to `decisions` and sets it on
  every row resolved before, so an upgrade replays nothing. An agent's answer or withdrawal sets
  it in the same `UPDATE`: the asking agent wrote it. A user's leaves it NULL until the asking
  session's follow-up calls `markDelivered`. `listUndelivered(source)` gives a session, at start,
  what it missed while it did not run.
- **Sessions are presence, not history.** Migration 2 adds `sessions`: one row per running Pi
  session (role, status, pid, heartbeat). The status is `new` (no turn yet), `working`, `idle` or
  `waiting` (a question dialog is open). Migration 6 rebuilds the table to allow `waiting`, and
  migration 7 to allow `new`, because SQLite cannot change a CHECK. Both keep the rows. `listSessions` shows rows whose heartbeat is within
  `SESSION_STALE_MS` (30 s); `sessionForSource` applies the same freshness rule, so a stale or
  crashed session never resolves as a live asker. `registerSession` deletes rows gone for a day. Roles match
  `ROLE_PATTERN`, because they land in terminal titles and the footer.
- **The old CLI's columns are gone.** Migration 3 added `notified_at` / `overdue_notified_at` for
  the `desk` CLI's notices, and migration 2 a tmux `pane`; migration 6 drops all three.
- **Input is bounded and strict.** `LIMITS` caps every text field and the option count;
  `OPEN_LIMITS` caps open decisions at 20 per source and 200 in all, so a looping agent cannot
  bury the user. `dueAt` must be ISO-8601 (free text that `Date.parse` accepts is refused) and is
  stored as UTC. A calendar date that does not exist (`2026-02-31`) is refused, not rolled over,
  and a date with no time means the end of that day in local time: `Date.parse` reads it as UTC
  midnight, which west of UTC is the evening before, so it would turn overdue a day early.
- **Read back with suspicion.** Another process can write the file around the store, so a role
  that fails `ROLE_PATTERN` reads as `unknown` and a time not in the store's own `toISOString`
  form reads as absent.
- **Many processes, one file.** WAL mode plus `BUSY_TIMEOUT_MS` let Pi sessions and an agent write
  at the same time, through `openStore` with `journalRetry`: switching a new file to WAL can return
  `SQLITE_BUSY` before the busy handler runs, so two sessions that create it at once both retry.
  A reader does not see another process's writes pushed to it: a view polls (`PRAGMA data_version`
  is the cheap check) — that belongs to the view, not here.
- **Schema changes are migrations.** Append to `MIGRATIONS`; never edit an applied one. A database
  whose `user_version` is newer than the code is refused, not downgraded.
- **One schema for the desk and goals (ADR-0019).** This package owns every table, the goal tables
  too: `user_version` is one number for both. A goal migration makes an older `mono-desk` refuse
  the whole desk at its next open, not only the goals. Migrations go forward only. Before one,
  `mono-store-kit` copies the file to `desk.db.v<old>.bak` (0600, the 2 newest kept), and a failed
  backup fails the open. The way back is to restore that backup (ADR-0019 has the steps). A
  too-new error carries `schemaTooNew` (re-exported). It names the newest backup that this code
  can open.
- **A backup is outside retention.** `prune` and `secure_delete` act on the live file only. A
  backup keeps the rows that it had. It stays until two newer backups exist, or a backup of the
  same version replaces it. With no later migration, it stays.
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
- **No build step.** Pi loads the sources as they are. Keep them free of syntax Node's type
  stripping rejects (enums, namespaces, parameter properties): a store test runs `store.ts` in
  child processes with plain Node.
- **Shared bootstrap lives in `mono-store-kit`.** `loadSqlite`, `clean`, path resolution and the
  open/migration/permission/checkpoint/close mechanics come from `@hs1n/mono-store-kit`; this
  package keeps only desk's schema, retention and validation rules. Its `SQLITE_UNAVAILABLE`
  message still names `mono-desk-store`.
- **No module state.** The loader memo lives in `mono-store-kit`; stores hold their own connection.
  Tests open temp files or `":memory:"`, and `test/setup.ts` unsets `XDG_DATA_HOME`.
