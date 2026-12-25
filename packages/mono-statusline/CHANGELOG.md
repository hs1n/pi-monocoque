# Changelog

All notable changes to `@hs1n/mono-statusline` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A `tool_execution_start` while the turn is idle no longer draws `Running <name> ×0` over the previous status line.

### Added

- **Session-cumulative tokens and cost on the line.** `session-usage.ts` sums the session entries like Pi's footer does (message usage, `type: "usage"` entries from `pi.appendUsage`, compaction and branch-summary usage), and the session totals gain `↑<input> · ↓<output> · $<cost>` once the session has spent something. The sum follows the session file: a resumed or reloaded session keeps it, `/new` starts from zero, and `/fork` or `/clone` start from the entries they copied. Subagent, advisor and goal usage entries count.

- **First release.** Ported from the standalone `pi-statusline` repository. The extension shows
  Git branch and change counts, live turn progress, and per-turn tool and timing statistics in
  the `statusline` UI element.
- **Session totals.** `turn-accounting` accumulates turns, tool calls, errors and summed turn time
  for the session; `resetSession()` clears them on `session_start`.
- **Colored segments.** Git status change counts (`warning`), ahead/behind and timings (`dim`),
  error counts (`error`) and separators (`dim`) use the active theme; the branch, tool counts and
  session totals stay muted. Plain text when no theme is available.
- **Width-adaptive single line.** Each render picks the widest form that fits: full line, then
  core plus turn summary (drops the session totals), then core alone, then truncated core with
  `…`. The widget stays one line at every width.

### Changed

- **One state model with pure rendering.** `state.ts` now owns the head view, last-turn snapshot, turn accounting, session usage snapshot and cache key, Git status and the event transitions. `index.ts` is a thin Pi event and widget adapter. Rendering reads a snapshot and never refreshes session usage; usage refreshes on state transitions instead.

- **Single-line widget below the editor.** The extension no longer writes a footer status. It
  registers a factory widget at `setWidget("statusline", …, { placement: "belowEditor" })` that
  puts the present state, the last turn summary and the session totals on one line. The line is
  truncated to the render width with `…`.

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
