# Changelog

All notable changes to `@hs1n/mono-memory` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **External sources cannot pose as this session.** A non-`pi:` source reads `external "<source>"`; `createdAt` and `expiresAt` are cleaned like every other model-facing string.

### Added

- **First release.** The `memory` tool over `@hs1n/mono-memory-store`: `save` writes a verified finding, gotcha, one-line command or test outcome, or pointer with the session as source, `get` reads one unexpired entry, `list` filters by kind, workstream or tag, `search` filters by kind, and `forget` removes only entries this session saved. Stored text is cleaned and treated as data, session ids are hidden as `this session` or `another Pi session`, results declare `outputSchema` with matching `structuredContent`, and the shared connection closes on `session_shutdown`.
- **`/memory` command.** Lists up to 30 unexpired entries newest first with cleaned text and described sources; opening one shows its text, tags, workstream and expiry, offers the full text when cut, and can delete it after confirming. `/memory clear` confirms and deletes every entry, including entries from other sources. Errors notify `memory: <message>`, bad arguments show the usage line, completions offer `clear`, and no session id or control character appears in a displayed string.

### Changed

- **Delete authority is a capability seam.** The `memory` tool now receives only the store's agent capability (`forAgent()`), which has source-scoped `forgetEntry` and no `deleteEntry` or `clear`; `/memory` uses only the user capability (`forUser()`). The tool's source-scoped forget behaviour is unchanged.
