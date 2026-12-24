# 01: Local SQLite store for short-lived shared memory

**What to build:** A `@hs1n/mono-memory-store` library package that stores short-lived working
knowledge in one local SQLite file and exposes it through an API any local writer can use. The four
kinds are `finding`, `gotcha`, `outcome` and `pointer`. Each entry has bounded text, a source tag,
optional tags and workstream label, `createdAt`, and `expiresAt` (default 48 hours, per-entry override
up to 7 days). The store holds at most 1000 entries, prunes expired and over-cap rows, never surfaces
expired entries, and lets a writer forget only its own entries.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `packages/mono-memory-store/package.json` exists with name `@hs1n/mono-memory-store`, the root version, exports `".": "./index.ts"`, a `test` script, no `pi` field and no dependencies.
- [x] `packages/mono-memory-store/vitest.config.ts` re-exports the root config, like `mono-desk-store`.
- [x] `paths.ts` resolves `$XDG_DATA_HOME/mono-memory/memory.db` only when `XDG_DATA_HOME` is absolute, else `~/.local/share/mono-memory/memory.db`, with exported `MEMORY_DIR_NAME`, `MEMORY_FILE_NAME` and `defaultMemoryPath()`.
- [x] `sqlite.ts` loads `node:sqlite` on demand, filters only the SQLite `ExperimentalWarning`, and exports `loadSqlite` and `SQLITE_UNAVAILABLE` whose message names `mono-memory-store` (never `mono-desk-store`).
- [x] `text.ts` exports `clean()` with the same control-character and format-character rules as `mono-desk-store/text.ts`.
- [x] `store.ts` defines schema migration 1 with the `entries` table and its indexes, `PRAGMA user_version` migration handling, and refuses a database newer than the code.
- [x] `openMemory` applies WAL mode, `BUSY_TIMEOUT_MS = 5000`, `secure_delete = ON`, creates the folder `0700`, and sets the database and WAL/SHM files to `0600`.
- [x] `MemoryStore` exposes `save`, `getEntry`, `listEntries`, `searchEntries`, `forgetEntry`, `prune`, `now`, `dataVersion` and `close`, with the input/record/filter types from the spec.
- [x] `save` validates kind, non-empty bounded text, bounded source, tags and workstream; rejects invalid `ttlMs`; defaults `expiresAt` to 48 hours after the store clock; accepts an override up to 7 days; rejects a longer one.
- [x] `save` runs `prune()` first, inserts the entry, and trims the oldest rows if the insert pushed the store above 1000 entries.
- [x] `prune()` deletes expired rows and trims the oldest rows above 1000 entries; `openMemory` runs it on open. Any delete that removed rows runs a best-effort `PRAGMA wal_checkpoint(TRUNCATE)`.
- [x] `getEntry`, `listEntries` and `searchEntries` filter out expired rows; `getEntry` throws `MemoryError` for a missing or expired id.
- [x] `listEntries` returns newest first with default limit 30 and maximum 100; `kind`, `workstream` and `tag` filters use bound parameters, and `tag` is an exact case-insensitive element match through `json_each(entries.tags)`.
- [x] `searchEntries` matches the query case-insensitively as a substring of `text` or of each tag value through `json_each(entries.tags)` (never the raw JSON), with bound parameters, the same limit and kind filter, and rejects an empty query.
- [x] `forgetEntry(id, source)` deletes only when the row's source matches and throws `MemoryError` on a missing row or mismatched source.
- [x] `store.test.ts` covers validation limits, TTL default/override/cap, expiry filtering, cap trimming (including open on an over-cap file), source-scoped forget, exact tag filtering (`api` does not match `rapid`), search boundary cases (quotes and commas), `defaultMemoryPath` with absolute and relative `XDG_DATA_HOME`, migrations, deleted text absent from the database and WAL files, temp-file and `:memory:` use, and a plain-Node child process importing `store.ts`.
- [x] `npm run check` and the store tests pass.

## Comments

**Outcome.** Implemented in `packages/mono-memory-store/`. Verified with `npx vitest run packages/mono-memory-store/store.test.ts` (20 tests passed), `npm run check`, `npm run versions:check` and `npm test` (123 files / 2474 tests).
