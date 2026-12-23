# Changelog

All notable changes to `@hs1n/mono-edit-guard` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The pure edit/edit-size checks and config parser now live in `@hs1n/mono-guard-rules`; `guard.ts` re-exports the checks and `config.ts` uses the shared `parseEditGuardLimits`. The `worker` child guard in `mono-subagent` uses the same checks and reads the same config limits, so the guard now applies in a `worker` child as well as the main session.

### Added

- **First release.** The extension adds the current limits to the system prompt, so the model splits a large change before it writes. It also blocks an `edit` or `write` call that carries more than a set number of lines, or that has a run of repeated identical lines. The block reason asks the model to split the change into smaller calls.
