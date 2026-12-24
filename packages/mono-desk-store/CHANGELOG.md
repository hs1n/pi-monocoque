# Changelog

All notable changes to `@hs1n/mono-desk-store` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** A local SQLite store (Node's built-in `node:sqlite`, no third-party dependency) for two lists that every Pi session on the machine shares: decisions that wait for the user (question, options, source, requester, context, due date, workstream; answered by `user` or `agent`, or withdrawn) and workstreams (unique name, owner, status, next step, blocked on). `openDesk()` creates or migrates `~/.local/share/mono-desk/desk.db` (or `$XDG_DATA_HOME/mono-desk/desk.db`) in WAL mode with a busy timeout, so several processes can write at once.
