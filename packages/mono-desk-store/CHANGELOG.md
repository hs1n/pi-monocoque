# Changelog

All notable changes to `@hs1n/mono-desk-store` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **`createGoal` withdraws the decision of the goal it clears**, or marks a resolved one delivered, in the same transaction.
- **`prune` keeps a decision that an open goal holds**, so an answer that is not acted on yet is not lost.

### Added

- **A goal's judge model and regression rule.** Migration 18 adds `judge_model` (NULL: none) and `stop_on_regression` (default 1) to `goals`: `judgeModel` and `stopOnRegression` on `NewGoal` and `Goal`, and `judgeModel` on `GoalPatch` (`null` clears it). `LIMITS.judgeModel` (500) caps it. A goal row from migration 17 gets no judge model and stops on a regression.
- **A goal's desk decision.** `openGoalDecision(goalId, ownerSession, input)` adds a decision and stores its id on the goal in one transaction, with the owner guard; it returns `undefined` and writes nothing when the goal moved or closed. `listGoalDecisionIds()` gives the decision ids that goals hold.
- **Goal limits.** Migration 17 adds the autonomy limits of a goal and their counters: `maxAttempts`, `maxStaleRuns` (default 2) and `maxCostUsd` (absent: no cost limit) on `NewGoal` and `Goal`; `attempts`, `staleRuns`, `lastFailed` and `costCheckedAt` on `Goal` and `GoalPatch`. `LIMITS.maxAttempts`, `LIMITS.maxStaleRuns` and `LIMITS.maxCostUsd` cap them. A goal row from migration 16 keeps its data and gets the defaults. `claimGoal` by a new owner moves `costCheckedAt` to now.
- **Goals.** Migration 16 adds `goals` and `goal_verdicts` for `mono-goal`. `createGoal` (one open goal per workstream), `getGoal`, `listGoalsByOwner`, `updateGoal` (open goals only, optionally only for their owner), `claimGoal`, `recordVerdicts`, `saveCheck`, `lastVerdicts` and `listVerdicts`. `createGoal` clears an open goal of the same owner only; for another owner it throws `GoalOwnedError` and writes nothing. `saveCheck` writes the verdicts and the goal update of one check in one transaction, with the owner guard, and returns `false` when the goal moved or closed. `claimGoal` refuses a goal whose stored criteria are not readable. `LIMITS.maxTurns` (1000) caps `maxTurns` and `continuations`. `Goal.acceptedCommands` (`AcceptedCommands`) is `{ cwd, commands }`: the folder and the accepted command texts by criterion id; `LIMITS.cwd` (4096) caps the folder. `updateGoal` refuses another shape, and a stored row of another shape reads as none accepted. `prune` deletes achieved, cleared and exhausted goals with their verdicts; `PruneResult` gains `goals`.
- **`listDoneSince(since)`**: the workstreams that are done and were moved to done at or after `since`, read from the change log (a later reply or edit moves `updated_at`, not the done time).
- **`Decision.revisionNote`.** A migration adds `decisions.revision_note`; `reviseDecision` records what the revisions changed, merged across them so a later one cannot wipe an earlier move (the delivered question answered, the recommendation as raised and now, whether the question, context or options changed, and the context as raised: `context changed (was "CI is red")`).
- **Workstream source and change log.** A migration adds `workstreams.source` and `tracked_at` (the session that last tracked it, and when) and `workstream_events`; `trackedBy(source)` and `countWorkstreamEvents(since)` read them. An upsert runs in one transaction and writes only the fields that change; `PruneResult` gains `events`. Another migration adds the user's question to a workstream's session and how far that session was told of the user's edits: `askWorkstream`, `markWorkstreamAskDelivered`, `workstreamNews`, `markEditsDelivered`, `withdrawWorkstreamAsk`. A third adds the tracking session's reply (`WorkstreamPatch.reply`, `Workstream.reply`/`repliedAt`, `WorkstreamEvent.reply`; at most 300 characters). A fourth adds `workstream_events.asked` and `role` (the live session's role at an agent's write, `WorkstreamEvent.role`): `askWorkstream` logs the question (`WorkstreamEvent.asked`), which `workstreamNews` does not count as an edit; `withdrawWorkstreamAsk` logs `asked = ""`. `upsertWorkstream` takes a third argument, the writer (`{ by: "agent", source }` or `{ by: "user" }`), and logs each change to the status, next step or blocker; `listWorkstreamEvents(since, limit)` reads them; `prune` drops old ones.
- **Dialog copies.** A migration adds `dialog_call` and `dialog_index`. `NewDecision.dialog` / `Decision.dialog` (`{ call, index }`) mark a copy of one question of a question dialog; `listDialogDecisions(source, call)` lists a dialog's copies in question order and `dropDialogDecisions(source, call)` deletes the ones never delivered.

### Fixed

- `reviseDecision` keeps a question back the asker has not got yet (it still gets delivered), and reads and writes in one transaction.
- `snoozeDecision` and `claimBell` refuse a time that has the stored shape but is not a real UTC time (`2026-99-99T…`); `claimBell` replaces a stored bell mark of another shape instead of comparing with it, which could silence the bell for good.
- **Asking back and revising.** A migration adds `asked_back`, `asked_back_at`, `asked_back_delivered_at` and `revised_at`. `askBack(id, text)` stores the user's question about an open decision; `listAskedBack(source)` and `markAskedBackDelivered(id, at)` deliver it once (matched on `asked_back_at`, so a newer question is not marked by an older delivery). `reviseDecision(id, patch)` lets the asker change the question, context, options or recommendation; it clears a question back that the asker already got and sets `revised_at`, and drops a recommendation that is no longer offered.
- **Recommended option and snooze.** A migration adds `recommended` (the index of the option the asker would pick; `NewDecision.recommended` takes the option's text and is matched after the options are cleaned, so a dropped duplicate cannot shift it) and `snoozed_until`. `snoozeDecision(id, until | undefined)` puts an open decision off or brings it back; it stays open and answerable.
- **Undo.** `UNDO_MS` (10 s), `isUndoable(decision, now)` and `reopenDecision(id)`: the user's answer or withdrawal can be taken back while the asking session was not told. The check is repeated inside the `UPDATE`, so a delivery that wins the race keeps the answer.
- **`listResolvedSince(iso)`**, newest first, for a "decided today" view.
- **Marks `quiet` and `bell`, `clearMark` and `claimBell(upTo)`**: a desk-wide bell switch, and a claim that lets exactly one session ring for a new decision.

- **First release.** A local SQLite store (Node's built-in `node:sqlite`, no third-party dependency) for two lists that every Pi session on the machine shares: decisions that wait for the user (question, options, source, requester, context, due date, workstream; answered by `user` or `agent`, or withdrawn) and workstreams (unique name, owner, status, next step, blocked on). `openDesk()` creates or migrates `~/.local/share/mono-desk/desk.db` (or `$XDG_DATA_HOME/mono-desk/desk.db`) in WAL mode with a busy timeout, so several processes can write at once.
- **Hardening.** Answer and withdraw update only an open decision and fail if another process closed it first; creating a workstream and migrating a new desk are safe when several processes do it at once. Text fields and the option count are capped (`LIMITS`), due dates must be ISO-8601 and are stored as UTC, and every open sets the folder to `0700` and the database files to `0600`. `clean()` also removes zero-width, bidi-mark and tag characters.
- **Sessions.** Migration 2 adds a `sessions` table (role, status, heartbeat): `new` until the first turn ends, then `working`, `idle`, or `waiting` while a question dialog is open. `listSessions` gives the live ones; `sessionForSource` names the live asking session by role.
- **Delivery.** `delivered_at` records when the asking session got the news on a resolved decision. An agent's own answer or withdrawal counts as delivered at once; `listUndelivered` and `markDelivered` let a session that did not run get a missed answer once. Rows resolved before the upgrade count as delivered.
- **Retention.** `prune(days)` deletes decided and withdrawn decisions and done workstreams unchanged for 30 days; it runs on each Pi session start. Connections set `secure_delete`, and a prune checkpoints the WAL.
- **Marks.** Migration 4 adds `marks`. `/desk wrap` sets the `wrap` mark, which every running Pi session answers.
- **Who withdrew.** Migration 5 records whether the user or an agent withdrew a decision.
- **Schema 6.** Adds `delivered_at`, lets a session be `waiting`, and drops the columns only the removed `desk` CLI used (`notified_at`, `overdue_notified_at`, `pane`).

### Changed

- **Shared SQLite bootstrap moved to `@hs1n/mono-store-kit`.** `loadSqlite`, `clean`, path construction and the open/migration/permission mechanics now come from the shared library; `defaultDeskPath`, `loadSqlite`, `SQLITE_UNAVAILABLE` and `clean` remain exported with the same names and messages naming `mono-desk-store`.
- **One live-session freshness rule.** `sessionForSource` now applies the same `SESSION_STALE_MS` heartbeat filter as `listSessions`, so a stale or crashed session never resolves as a live asker.

### Fixed

- **Date-only due dates.** `2026-01-31` means the end of that local day, not UTC midnight, so it no longer turns overdue the evening before west of UTC; a date that does not exist (`2026-02-31`) is refused instead of rolled over.
- **Open decisions are capped** at 20 per source and 200 in all (`OPEN_LIMITS`).
- **Values read back are checked.** A role that fails `ROLE_PATTERN` reads as `unknown`, and a stored time not in `toISOString` form reads as absent, so a write around the store cannot reach titles or the footer.
- **Concurrent first open retries WAL setup.** `openDesk` enables `journalRetry`, so two processes creating a new desk at once no longer fail with `SQLITE_BUSY` while switching the new file to WAL mode.
