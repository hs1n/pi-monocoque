# mono-store-kit

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The SQLite bootstrap and text-validation mechanics shared by `mono-desk-store` and
`mono-memory-store`: loading `node:sqlite`, default data paths, opening a database with WAL, busy
timeout, `secure_delete`, private permissions and ordered migrations, and the common bounded-text
helpers. It owns no store schema, retention rule or domain record; each consumer keeps its own
migrations and semantics. The extraction follows ADR 0001: genuinely shared behaviour lives in a
library package rather than duplicate copies.

## Module map
```
index.ts    — barrel: defaultStorePath, loadSqlite, sqliteUnavailableMessage, openStore,
              BUSY_TIMEOUT_MS, backupPath, KEPT_BACKUPS, schemaTooNew, createTextValidators,
              rowText, clean and their types
sqlite.ts   — loadSqlite(packageName): on-demand import of node:sqlite, a package-named
              unavailable error, the narrow ExperimentalWarning filter and the test reset hook
paths.ts    — defaultStorePath: absolute $XDG_DATA_HOME override, else ~/.local/share
store.ts    — openStore (folder 0700, database/WAL/SHM 0600, WAL with optional busy retry,
              busy timeout, foreign keys, secure_delete, backup, migrations), StoreConnection,
              schemaTooNew, schemaVersion/backupStore/migrate/restrictPermissions/dataVersion/
              checkpoint/close helpers
validate.ts — createTextValidators: withinLimit/required/optional throwing the consumer's error;
              rowText for SQLite row values
text.ts     — clean(): controls become spaces; format characters and variation selectors are
              removed; whitespace runs collapse to one space
```

## Rules
- **Node built-ins only.** `node:sqlite` is loaded on demand so a missing module becomes one clear
  error naming the consumer package, never a failed module load.
- **The warning filter is narrow.** `loadSqlite` swaps `process.emitWarning` only for the duration
  of the import and drops only an `ExperimentalWarning` that names SQLite. Every other warning
  passes through, and the original is restored in `finally`.
- **A store another user could have prepared is refused.** Before it opens the file, `openStore`
  calls `assertOwnStore`: a database owned by another user, or a folder owned by another user that
  others can write and that is not sticky (as `/tmp` is), throws through the consumer's `error`.
  POSIX only; without `process.getuid` (Windows) nothing is checked. The folder mode is set to
  `0700` only when `openStore` created the folder or it holds nothing but this store's files
  (the database, `<file>-*` such as WAL and SHM, and the backups `<file>.v<N>.bak`).
- **The open sequence lives once.** `openStore` creates the folder with mode `0700`, sets WAL and
  the busy timeout, sets `foreign_keys` and `secure_delete`, applies migrations one transaction each
  and re-reads `user_version` under `BEGIN IMMEDIATE`, backs up an existing file before its first
  migration, sets the folder and database/WAL/SHM files to
  `0700`/`0600`, and closes the database if any step throws.
- **Schema checks use the caller's error.** `openStore` takes an error factory and a subject so each
  store keeps its own error type and wording (`the desk database is schema ...`). The too-new
  error ends with one fixed hint for every store, `update the extension and reload Pi (/reload)`:
  each store here is opened by a Pi extension.
- **A migration keeps the old file (ADR-0019).** When a file store at schema above 0 needs a
  migration, `migrate` copies it to `<file>.v<old>.bak` under the first migration's write lock,
  before the migration runs. `VACUUM INTO` runs on a second, read-only connection, into a temp
  file created first with mode 0600, then renamed. The copy includes rows still in the WAL. Only
  the `KEPT_BACKUPS` (2) newest backups by time stay, and the new one always stays. A failed
  backup removes the temp file. Then it throws the consumer's error inside the transaction, so
  nothing migrates. Migrations go forward only, and the backup is the way back. A new, current
  or `:memory:` store gets no backup. When the version under the lock is not the one read first,
  another process migrates the file, so this open makes no backup. A backup is outside each
  store's retention and `secure_delete`.
- **A too-new error is typed.** It carries a non-enumerable `schemaTooNew` property,
  `{ version, known, backup? }`; `schemaTooNew(error)` reads it. `backup` is the newest
  `<file>.v<N>.bak` by time with `N` at most `known`. The message does not name it. A restore
  needs more steps, and the error can reach a model through a tool. A caller tells a too-new
  file from a locked one by this property, not by the message.
- **Per-store drift stays explicit.** `journalRetry` is false by default and true for
  `mono-desk-store` and `mono-memory-store`, preserving the retry around switching a new database to
  WAL.
- **No store semantics.** This package must not know desk or memory tables, record shapes, limits
  or retention rules. Those stay with each consumer.
- **No module state besides the loader memo.** The too-new details live on the error object. `loadSqlite` caches the import promise (cleared on
  failure); `__resetSqliteLoader` clears it for tests and `test/setup.ts` calls it in `beforeEach`.
  Each open store holds its own connection.
