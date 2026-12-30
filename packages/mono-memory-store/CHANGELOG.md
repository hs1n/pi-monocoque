# Changelog

All notable changes to `@hs1n/mono-memory-store` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **One row with unreadable tags no longer breaks search.** A row whose `tags` is not JSON (written outside the API) made every `searchEntries` and tag-filtered `listEntries` throw; such a row now just matches no tag.
- **A huge tag list fails fast.** `cleanTags` stops at the cap instead of doing quadratic work over the whole list first, which could freeze the TUI.
- **Docs:** search and the tag filter are case-insensitive for ASCII letters only (SQLite `lower()`).

### Added

- **A migration keeps the old memory file.** Before a migration, `openMemory` copies an existing store to `<file>.v<old>.bak` (0600), through `mono-store-kit`. The 2 newest backups stay. A failed backup fails the open. A backup keeps the entries that it had. A later `prune`, `forgetEntry`, `deleteEntry` or `clear` does not change it.
- **First release.** A local SQLite store (Node's built-in `node:sqlite`, no third-party dependency) for short-lived working memory shared by Pi sessions and local agents at `$XDG_DATA_HOME/mono-memory/memory.db` (else `~/.local/share/mono-memory/memory.db`). Entries expire after 48 hours by default, may request up to 7 days, and the store holds at most 1000 entries, pruning expired and excess rows. Validation is strict and bounded, `forgetEntry` is source-scoped, and schema changes are migrations.
- **User-facing `deleteEntry` and `clear`.** `deleteEntry(id)` deletes one entry regardless of source or expiry and throws `MemoryError` when no row matched; `clear()` deletes every entry and returns the count. Both checkpoint the WAL when they delete rows, and the agent-facing `forgetEntry` stays source-scoped.

### Changed

- **Delete authority is a capability seam.** `forAgent()` exposes only `save`, `getEntry`, `listEntries`, `searchEntries` and source-scoped `forgetEntry`; it has no unrestricted delete. `forUser()` exposes `getEntry`, `listEntries`, `now`, `deleteEntry` and `clear`. Both surfaces share the opened `MemoryStore` connection, whose handle keeps `path`, `prune`, `now`, `dataVersion` and `close`.
- **Shared SQLite bootstrap moved to `@hs1n/mono-store-kit`.** `loadSqlite`, `clean`, path construction and the open/migration/permission mechanics now come from the shared library; `openMemory` keeps its WAL busy-retry loop through the shared helper's `journalRetry` option. Every public export and the `SQLITE_UNAVAILABLE` message naming `mono-memory-store` are unchanged.
