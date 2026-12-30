# Changelog

All notable changes to `@hs1n/mono-sidecall` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **The session spend after a cutoff.** `costSince(entries, after)` and `entryCost(entry)` move here
  from `mono-goal/cost.ts`, with the same behaviour and tests. `mono-goal` and `mono-loop` import them.
- **First release.** The side-call plumbing shared by `rpiv-advisor`, `mono-goal` and
  `mono-subagent` moves into one library package: `resolveSideCall(modelRegistry)` (the host
  runtime facade's bound `completeSimple`, or `undefined`), `recordSideCallUsage(host, record)` (a
  best-effort `pi.appendUsage` wrapper) and `loadPromptText(url)` (the ESM-safe prompt file
  loader). Each consumer keeps its own provider/model fallback chain, prompt files and error
  messages.
