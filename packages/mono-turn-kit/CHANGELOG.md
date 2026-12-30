# Changelog

All notable changes to `@hs1n/mono-turn-kit` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** `turnScheduler(pi, ctx)` gives one queue of automatic turns for each session
  (ADR-0025). It sends only when the session is idle and no message is pending, at most one
  automatic turn for each settled run, in the order `desk` > `bash-guard` > `goal` > `todo` >
  `loop`. A request with the same source and key replaces the waiting one, and a stale request is
  dropped. At most `maxAutoTurns` (default 50) automatic turns go in a row with no user prompt; a
  `bash-guard` resume does not count. No consumer uses it yet.
