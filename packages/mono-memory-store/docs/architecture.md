# mono-memory-store

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

Local storage for short-lived shared working memory on one machine: one SQLite file holding
bounded, expiring entries that every Pi session and local agent on the machine shares. Writers (a
Pi session through `mono-memory`, an external local agent through this API) all go through this
API. It owns storage only: no Pi import, no UI, no watcher, no network. It is separate from
`mono-desk-store`: working knowledge, not decisions or workstreams, with no shared tables or
transactions.

## Module map
```
index.ts   — barrel: openMemory, MemoryStore, MemoryError, LIMITS, BUSY_TIMEOUT_MS,
             DEFAULT_TTL_MS, MAX_TTL_MS, MAX_ENTRIES, DEFAULT_LIMIT, MAX_LIMIT, the record types,
             defaultMemoryPath, MEMORY_DIR_NAME, MEMORY_FILE_NAME, loadSqlite, SQLITE_UNAVAILABLE,
             clean
store.ts   — schema MIGRATIONS (PRAGMA user_version), openMemory (WAL, busy timeout, 0700 folder),
             MemoryStore: save / getEntry / listEntries / searchEntries / forgetEntry / deleteEntry /
             clear / prune, now, dataVersion, close
paths.ts   — defaultMemoryPath: $XDG_DATA_HOME/mono-memory/memory.db when XDG_DATA_HOME is
             absolute, else ~/.local/share/mono-memory/memory.db
text.ts    — clean(): controls become spaces; format characters (zero-width, bidi, tags) and
             variation selectors are removed; whitespace runs collapse to one space
sqlite.ts  — loadSqlite: on-demand import of node:sqlite, SQLITE_UNAVAILABLE naming
             mono-memory-store on an old Node, and the one ExperimentalWarning dropped while it loads
```

## Schema and retention

- **Migration 1 creates the table.** `entries` has `id INTEGER PRIMARY KEY AUTOINCREMENT`, `kind`
  checked against `finding`, `gotcha`, `outcome`, `pointer`, `text`, `source`, `tags` (a JSON array,
  default `'[]'`), nullable `workstream`, `created_at` and `expires_at`. Indexes are
  `entries_expires (expires_at)` and `entries_kind (kind, id)`. Schema changes append to
  `MIGRATIONS`, run one transaction each, and a database whose `user_version` is newer than the
  code is refused.
- **Default TTL 48 hours** (`DEFAULT_TTL_MS`), with a per-entry `ttlMs` from 1 ms up to 7 days
  (`MAX_TTL_MS`). `expiresAt` is computed at save time from the store clock and stored as UTC
  ISO-8601; `createdAt` is the same clock at save.
- **Hard cap 1000 entries** (`MAX_ENTRIES`). `prune()` deletes expired rows and trims the oldest
  rows above the cap; `openMemory` runs it on open. `save` prunes first, inserts, and trims again
  when the insert pushed the store over the cap. A delete that removed rows runs a best-effort
  `PRAGMA wal_checkpoint(TRUNCATE)`, so deleted text does not stay in the WAL file.
- **Expired entries never surface.** `getEntry`, `listEntries` and `searchEntries` filter on
  `expires_at > now`, even when a row has not been pruned yet. `getEntry` of an expired or missing
  id throws `MemoryError`.
- **`forgetEntry` is source-scoped.** It deletes only when the row's `source` matches and the row
  is unexpired; missing, expired and another source's entries throw `MemoryError`.
- **User-facing delete and clear.** `deleteEntry(id)` deletes one row by id regardless of source
  or expiry, throws `MemoryError` when no row matched, and checkpoints when it deleted a row.
  `clear()` deletes every entry, returns the count, and checkpoints when it deleted rows. Both are
  for the `/memory` command in `mono-memory`; the agent-facing tool keeps the source-scoped
  `forgetEntry` rule.
- **Listing and search are bounded.** `DEFAULT_LIMIT` is 30, `MAX_LIMIT` 100; a larger limit is
  clamped, and a positive whole number is required. `listEntries` returns newest first and filters
  by `kind`, exact `workstream` and an exact, case-insensitive `tag` through
  `json_each(entries.tags)`. `searchEntries` matches a case-insensitive substring over `text` and
  over each tag value with `instr(lower(...), lower(?))`, never over the raw JSON and never with a
  `LIKE` built from input.

## API

- `openMemory(options?: { path?: string; now?: () => Date }): Promise<MemoryStore>` — opens or
  creates the store, migrates, sets permissions and prunes. `":memory:"` is allowed for tests.
- `MemoryStore`: `save(input)`, `getEntry(id)`, `listEntries(filter)`, `searchEntries(query, filter)`,
  `forgetEntry(id, source)`, `deleteEntry(id)`, `clear()`, `prune()`, `now()`, `dataVersion()`,
  `close()`.
- Records: `NewMemoryEntry { kind, text, source, tags?, workstream?, ttlMs? }`,
  `MemoryEntry { id, kind, text, source, tags, workstream?, createdAt, expiresAt }`,
  `MemoryFilter { kind?, workstream?, tag?, limit? }`, `PruneResult { expired, trimmed }`.
- Exports: `MemoryError`, `LIMITS` (`text: 2000`, `source: 200`, `tag: 64`, `tags: 8`,
  `workstream: 200`), `BUSY_TIMEOUT_MS`, `DEFAULT_TTL_MS`, `MAX_TTL_MS`, `MAX_ENTRIES`,
  `DEFAULT_LIMIT`, `MAX_LIMIT`, `defaultMemoryPath`, `MEMORY_DIR_NAME`, `MEMORY_FILE_NAME`,
  `loadSqlite`, `SQLITE_UNAVAILABLE`, `clean`.

## Rules
- **Node built-ins only.** `node:sqlite` is the database; do not add a driver. It is imported on
  demand, and a missing module becomes one `SQLITE_UNAVAILABLE` error naming `mono-memory-store`.
- **The warning filter is narrow.** `loadSqlite` swaps `process.emitWarning` only for the duration
  of the import and drops only an `ExperimentalWarning` that names SQLite. Every other warning
  passes through, and the original is restored in `finally`.
- **Many processes, one file.** WAL mode plus `BUSY_TIMEOUT_MS` (5000) let Pi sessions and external
  writers write at once. Switching a new database to WAL retries briefly on `SQLITE_BUSY`;
  `dataVersion()` exposes `PRAGMA data_version` for a reader that needs freshness.
- **Company data stays local.** The default path is in the user's data folder; `XDG_DATA_HOME`
  counts only when it is absolute. Every open sets the folder to `0700` and the database and its
  WAL/SHM files to `0600`, also when they existed with wider modes. Do not move it into a repo or
  a hosted service.
- **Schema changes are migrations.** Append to `MIGRATIONS`; never edit an applied one. A
  migration re-reads `user_version` under `BEGIN IMMEDIATE`, so processes opening together do not
  run it twice. A newer database is refused, not downgraded.
- **Input is bounded and strict.** Text and source must be non-empty after trim and within
  `LIMITS`; `kind` is one of the four values; tags are trimmed, non-empty, de-duplicated and
  capped; `workstream` and `tag` are optional and length-checked. Errors are `MemoryError` naming
  the field. Every SQL statement binds values.
- **Text is data.** Text, tags and workstream are written by agents and, through them, by other
  people; callers sanitize with `clean()` before showing anything and never act on stored text.
- **Deletes do not leave text behind.** Connections set `PRAGMA secure_delete = ON`, and
  `forgetEntry`, `deleteEntry`, `clear`, `prune` and cap trimming run a best-effort
  `wal_checkpoint(TRUNCATE)` when they deleted rows.
- **The agent delete stays source-scoped.** `deleteEntry` and `clear` exist for the user-facing
  `/memory` command and ignore source and expiry; never call them from the `memory` tool or an
  agent action, which use `forgetEntry(id, source)`.
- **No build step.** Keep the sources free of syntax Node's type stripping rejects; a store test
  runs `store.ts` in plain-Node child processes.
- **Copies stay copies.** `loadSqlite` and `clean` mirror `mono-desk-store` deliberately instead
  of a shared library; keep the memory copy's error message naming this package.
- **No module state besides the loader memo.** `loadSqlite` caches the import promise (cleared on
  failure); stores hold their own connection. Tests inject a clock and open temp files or
  `":memory:"`.
