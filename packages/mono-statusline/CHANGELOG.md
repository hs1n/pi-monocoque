# Changelog

All notable changes to `@hs1n/mono-statusline` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A `tool_execution_start` while the turn is idle no longer draws `Running <name> ×0` over the previous status line.

### Added

- **First release.** Ported from the standalone `pi-statusline` repository. The extension shows
  Git branch and change counts, live turn progress, and per-turn tool and timing statistics in
  the `statusline` UI element.

### Changed

- **Turn accounting owns active tool records.** `startTool` takes the tool name and `TurnSnapshot.activeToolName` names the most recently started active tool; `index.ts` drops its parallel `activeTools` array. Behaviour is unchanged.
- **Compact status line format.** Parts now use ` · ` separators, Git status drops the `git:`
  prefix (`main ±2 ↑1 ↓2`), and turn summaries read `Done · 3 tools · 1 err · 2.40s (tools 1.20s)`.
- **Typed theme colors.** `index.ts` uses the host `ThemeColor` type and removes the `any` cast.
- **Simpler tool accounting.** `TurnSnapshot.activeToolCount` and matched tool-call IDs replace
  the anonymous-tool fallback.

### Fixed

- **Detached HEAD and empty repositories.** `parseGitStatus` labels `HEAD (no branch)` as
  `detached` and strips the `No commits yet on ` prefix.
- **Stale tool line.** `tool_execution_end` now returns the status line to `Processing…`, or
  names the remaining active tool when tools overlap.
