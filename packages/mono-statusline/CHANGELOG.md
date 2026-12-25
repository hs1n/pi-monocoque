# Changelog

All notable changes to `@hs1n/mono-statusline` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **The summary covers the whole answer, not its last model call.** Pi's `turn_start` / `turn_end` mark one model response, so a run that ran a tool and then answered in text showed only the answer: no tools, no errors, a green `✓ Done`, and a `Done` flash between model calls. The summary now sums the run from `agent_start` to `agent_end`, and a tool error or abort in any part of it shows.
- **An error or abort no longer shows `✓ Done`.** A provider error (`turn_end` `outcome: "error"`) shows `✗ Error`, and Esc shows `✗ Stopped`, even when no tool failed.
- **A turn_end with no turn_start is not counted twice.** Pi emits one when a run fails between turns; it used to add the previous turn's tools and errors to the session again.
- **Git no longer holds every turn.** `turn_start` and `turn_end` awaited `git status` (up to its 1 s timeout each); the line now updates at once and again when Git answers, unless the session has ended by then.
- **Tool names are cleaned.** A model-sent tool name with escape sequences or a line break could retitle the terminal or break the one-line widget.
- **Docs:** `×N` counts every tool the turn started, not the calls of one name.
- A `tool_execution_start` while the turn is idle no longer draws `Running <name> ×0` over the previous status line.

### Added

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

- **One state model with pure rendering.** `state.ts` owns the head view, last-turn snapshot, turn accounting, turn count, Git status and the event transitions. `index.ts` is a thin Pi event and widget adapter. Rendering reads a snapshot and mutates no state.

- **Simpler status line.** The last-turn summary shows tools, errors and a readable time
  (`5.3s`, `3m31s`) with no nested tool-time parenthetical. The session part shows only the
  completed turn count (`4 turns`); the `Σ` prefix and the session tools, errors and elapsed
  time are gone. Tokens and cost stay in Pi's footer.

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
