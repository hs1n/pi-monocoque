# @hs1n/mono-statusline

A single-line status line for [Pi Agent](https://github.com/badlogic/pi-mono), drawn as a widget
just below the editor. It shows the current Git branch, working-tree changes, live turn progress,
the last turn's summary and running session totals. It leaves the model, context, working
directory and the `mono-desk` signal to Pi's built-in footer.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 17-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

After the reload, a widget appears below the editor showing `● Ready` with Git status when the
working directory is inside a Git repository (`● main ±2 ↑1 ↓1 · Ready · Σ 0 turns · 0 tools · 0.00s`).
Start a turn and it shows `Processing…`; while a tool runs it names the tool and its call count
(`Running read ×1`). When the turn ends it shows the result, the last turn summary and the session
totals: `✓ main ±2 ↑1 ↓1 · Done · 3 tools · 1 err · 2.40s (tools 1.20s) · Σ 12 turns · 34 tools · 1 err · 28.40s`.

## What you get

- **Git status at a glance**: branch, changed-file count and upstream ahead/behind counts when
  the working directory is a Git repository. Detached HEADs and empty repositories render a
  readable branch label.
- **Live turn progress**: `Processing…` at turn start, `Running <tool> ×N` while a tool
  executes, and a return to `Processing…` when the tools finish.
- **Turn summary**: result mark, elapsed time, tool count, errors and total tool execution time.
- **Session totals**: turns, tool calls, errors and summed turn time for the session, shown
  beside the last turn summary, plus the session-cumulative tokens and cost (`↑` input, `↓` output,
  `$` cost) once the session has spent something. The usage total is summed from the session
  entries the same way Pi's footer does, so `subagent`, `advisor` and `goal` usage entries count,
  and a resumed or forked session keeps what its entries hold.
- **No footer duplication, except the cumulative usage**: cwd, model, context usage and the desk
  signal stay in Pi's built-in footer. Only the cumulative tokens and cost are repeated, because
  that total includes the usage of extension side calls and children.
- **Fail-soft Git queries**: Git runs asynchronously with a short timeout; a non-Git directory
  or a failed query never blocks the turn.
- **Theme aware and width aware**: colors come from the active Pi theme (warning for changes,
  error for errors, dim for timings and separators); narrow terminals drop the session totals,
  then the turn summary, and never wrap to a second line. Plain-text fallback when no theme is
  available.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/docs/architecture.md) —
  module map, lifecycle hooks and the Git snapshot contract.

## Requirements

- Pi Agent `>=1.8.0`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/LICENSE).
