# @hs1n/mono-store-kit

Shared SQLite bootstrap, path, text and validation helpers for the local store packages. This
package is internal to `pi-monocoque`: it is not a Pi extension and it is never installed by itself.

## What it provides

- `loadSqlite(packageName)` — loads `node:sqlite` once per process, drops only the SQLite
  `ExperimentalWarning`, and rejects with a message naming the consumer package when Node lacks it.
  `sqliteUnavailableMessage(packageName)` returns that message for a store's `SQLITE_UNAVAILABLE`.
- `openStore({ path, migrations, packageName, error, subject, now?, journalRetry? })` — creates the
  folder and database with private permissions, sets WAL, the busy timeout, foreign keys and
  `secure_delete`, applies the supplied migrations, and returns the open connection plus shared
  `now`, `dataVersion`, `checkpoint` and `close` operations.
- `defaultStorePath({ dirName, fileName, env? })` — resolves an absolute `XDG_DATA_HOME` override,
  else `~/.local/share/<dirName>/<fileName>`.
- `createTextValidators(fail)` — `withinLimit`, `required` and `optional` field helpers that throw
  the consumer store's own error type. `rowText(value)` extracts a string SQLite row value.
- `clean(value)` — makes one line of untrusted text safe to print or hand to a model.

## Used by

- [`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store)
- [`mono-memory-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-memory-store)

## Conventions

- No `pi` field and no root `pi` manifest entry: this is a library, not a sibling.
- No store semantics: it never knows what a decision, workstream or memory entry is.
- `openStore` accepts no package-specific SQLite options beyond the retry toggle; callers pass their
  own migrations, error factory and schema subject.
