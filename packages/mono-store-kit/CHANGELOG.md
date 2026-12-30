# Changelog

All notable changes to `@hs1n/mono-store-kit` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **A folder with backups is still the store's.** The 0700 folder rule counts `<file>.v<N>.bak` as a file of the store. Thus a backup does not stop the repair of a wider folder mode.
- **A too-new database says what to do.** The `schema N, newer than this code knows` error ends with `update the extension and reload Pi (/reload)`: a newer copy of the extension migrated the store, and this process runs the old one.
- **A store another user could have prepared is refused.** `openStore` throws when the database file belongs to another user, or its folder belongs to another user and others can write to it (a sticky folder such as `/tmp` is allowed).
- **A caller's folder keeps its mode.** `openStore` sets the folder to 0700 only when it created it or the folder holds nothing but this store's files, so a path in a project folder or the cwd no longer changes that folder's mode. The database and its WAL/SHM files are still 0600.

### Added

- **A backup before each migration.** An existing store (schema above 0) that needs a migration is copied first. `openStore` writes `<file>.v<old>.bak` with mode 0600. The copy runs with `VACUUM INTO` under the migration's write lock, so rows still in the WAL are in it. The 2 newest backups by time stay (`KEPT_BACKUPS`), and the new one always stays. A failed backup fails the open, and nothing migrates. `backupPath(path, version)` gives the name. ADR-0019 has the rollback steps.
- **`schemaTooNew(error)`.** A too-new error carries `{ version, known, backup? }`. A caller can thus tell it from a locked or broken file without the message. `backup` is the newest backup by time with a schema this code knows. The message does not name it: a restore needs more steps than one copy.
- **Test hook.** `__resetSqliteLoader` clears the cached `node:sqlite` import; `test/setup.ts` calls it before each test. The loader tests cover the ExperimentalWarning filter, the unavailable-module error and the memo.
- **First release.** The SQLite bootstrap shared by `mono-desk-store` and `mono-memory-store` moves
  into one library package: `loadSqlite(packageName)`, `sqliteUnavailableMessage(packageName)`,
  `openStore`, `defaultStorePath`, `createTextValidators`, `rowText`, `clean` and the shared
  permission, migration, `dataVersion`, checkpoint and close helpers. Each store keeps its own
  migrations, validation rules and error type.
