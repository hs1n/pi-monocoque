# Changelog

All notable changes to `@hs1n/mono-store-kit` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** The SQLite bootstrap shared by `mono-desk-store` and `mono-memory-store` moves
  into one library package: `loadSqlite(packageName)`, `sqliteUnavailableMessage(packageName)`,
  `openStore`, `defaultStorePath`, `createTextValidators`, `rowText`, `clean` and the shared
  permission, migration, `dataVersion`, checkpoint and close helpers. Each store keeps its own
  migrations, validation rules and error type.
