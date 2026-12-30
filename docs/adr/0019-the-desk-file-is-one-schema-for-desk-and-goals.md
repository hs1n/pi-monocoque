# The desk file is one schema for the desk and the goals, and a migration keeps a backup

ADR-0018 put the goal state into `mono-desk-store`, in its own tables. This record states what
that means for the schema of `desk.db`. It also sets the version-skew rule and the way back.

## The context

`desk.db` holds two domains: the desk (decisions, workstreams, sessions, marks) and the goals.
SQLite records one schema version per file, in `PRAGMA user_version`. `mono-store-kit` refuses a
file whose version is newer than the code. Before this record, a migration had no way back. A
too-new desk also stopped the footer and answer delivery of `mono-desk` with no message.

## The decision

**`mono-desk-store` owns the whole schema.** Its `MIGRATIONS` list creates and changes every
table, the goal tables too. No other package runs DDL on `desk.db`.

**Each table has known writers.** All writes go through the `DeskStore` API.

| Tables | Written by |
|---|---|
| `decisions`, `workstreams`, `workstream_events` | `mono-desk` (the `desk` tool, `/desk`, the watcher) and `mono-goal` (a goal's decision, its workstream) |
| `sessions`, `marks` | `mono-desk` (presence, `/desk wrap`, the bell) |
| `goals`, `goal_verdicts` | `mono-goal` only; `prune`, through the `registerSession` call of `mono-desk`, deletes old final goals |

**One schema version serves both domains.** A goal migration moves `user_version` for the whole
file. Thus an older `mono-desk` refuses the whole desk at its next open, not only the goals.

**Migrations go forward only.** A migration is appended, never edited. The code never
downgrades a file.

**A migration keeps a backup.** Before the first migration of an existing file (schema above 0),
`openStore` in `mono-store-kit` copies it to `<file>.v<old>.bak`, mode 0600. It copies under the
migration's write lock, with `VACUUM INTO`, so rows still in the WAL are in the copy. It keeps the
two newest backups by time. The same rule applies to the memory store.

**A failed backup fails the open.** The open throws a clear error, and nothing migrates. The
store already fails closed on a wrong owner and on a newer schema. Without the backup, a
forward-only migration has no way back. A warning is not possible either: `mono-store-kit` has
no UI, and stderr breaks the TUI.

**The version-skew rule.** All sessions on one machine must run one version of the extensions.
The version check runs only when a process opens the file. Another session can migrate the file
while a session has it open. That session keeps its connection until it opens the file again.
An older session that opens a newer file gets an error. `mono-desk` then shows one warning per
process. The warning names the newest backup that this code can open, when one exists.

**The rollback procedure.**

1. Quit every Pi session and every other process that has the desk open.
2. Install the older version of the extensions.
3. Delete `desk.db-wal` and `desk.db-shm`. A WAL of the newer file can damage the restored file.
4. Copy the backup `desk.db.v<N>.bak` over `desk.db`. Keep the backup file.

All writes after the backup are lost. When newer code opens the file again, it migrates the file
again and makes a new backup.

## Consequences

- A goal change to the schema also forces a `mono-desk` update. Release them together.
- A backup keeps rows that `prune` or a delete removes later. `secure_delete` and the retention
  rules apply to the live file only. The desk keeps rows 30 days. A memory entry has a TTL of
  48 hours, 7 days at most. A backup stays until two newer backups exist, or a backup of the same
  version replaces it. With no later migration, it stays.
- A full disk or a folder that cannot be written now stops the open before a migration. Only the
  too-new case has a notice in `mono-desk`: a failed backup is silent there, as a locked file is.

## What is not decided

- A schema version for each domain, or a separate file for the goals.
- An automatic rollback or a `desk restore` command.
- A backup when no migration is due, or a backup age limit.
- A notice in `mono-desk` for a failed backup or for other open errors.
