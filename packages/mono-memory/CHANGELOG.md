# Changelog

All notable changes to `@hs1n/mono-memory` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** The `memory` tool over `@hs1n/mono-memory-store`: `save` writes a verified finding, gotcha, one-line command or test outcome, or pointer with the session as source, `get` reads one unexpired entry, `list` filters by kind, workstream or tag, `search` filters by kind, and `forget` removes only entries this session saved. Stored text is cleaned and treated as data, session ids are hidden as `this session` or `another Pi session`, results declare `outputSchema` with matching `structuredContent`, and the shared connection closes on `session_shutdown`.
