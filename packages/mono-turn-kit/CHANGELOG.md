# Changelog

All notable changes to `@hs1n/mono-turn-kit` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **The state note** (`stateNote(pi).provide(source, build)`). After a compaction or a tree jump, the next run gets one hidden message (`mono-state-note`, `display: false`) with the due sections of `goal`, `loop`, `desk` and `web`, in that order, at most 2400 code points. A long section loses its middle, so its first and last lines stay. A build that returns `KEEP_DUE`, or that throws, keeps only its own section due for the next run. The first registrant that sees the run sends the note; the others send nothing. A sibling calls `start(ctx)` and `end(ctx)` from its own `session_start` and `session_shutdown` handlers. The state is in `globalThis[Symbol.for("mono-turn-kit.state-note.v1")]`; `__resetStateNote()` drops it.

### Added

- **First release.** `turnScheduler(pi, ctx)` gives one queue of automatic turns for each session
  (ADR-0025). It sends only when the session is idle and no message is pending, at most one
  automatic turn for each settled run, in the order `desk` > `bash-guard` > `goal` > `todo` >
  `loop`. A request with the same source and key replaces the waiting one, and a stale request is
  dropped. At most `maxAutoTurns` (default 50) automatic turns go in a row with no user prompt. Only
  `goal` and `loop` sends count; `desk`, `todo` and `bash-guard` sends follow a user decision and
  do not count.
