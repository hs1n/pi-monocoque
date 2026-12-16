# Changelog

All notable changes to `@hs1n/mono-guard-rules` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** The pure command and path checks moved out of `mono-subagent/worker-guard.ts` into a library package, so `mono-subagent` and `mono-bash-guard` share one rule set. A subagent child guard and the main-session guard now block with the same rules.
