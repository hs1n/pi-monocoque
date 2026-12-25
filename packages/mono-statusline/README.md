# @hs1n/mono-statusline

A single-line status line for [Pi Agent](https://github.com/badlogic/pi-mono), drawn as a widget
just below the editor. It shows the current Git branch, working-tree changes, live turn progress,
the last turn's summary and the session turn count. It leaves the model, context, working
directory and the `mono-desk` signal to Pi's built-in footer.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

After the reload, a widget appears below the editor showing `● Ready` with Git status when the
working directory is inside a Git repository (`● main ±2 ↑1 ↓1 · Ready · 0 turns`).
Start a turn and it shows `Processing…`; while a tool runs it names the tool and how many tools
the turn has started so far (`Running read ×1`). When the turn ends it shows the result, the last turn summary and the session
turn count: `✓ main ±2 ↑1 ↓1 · Done · 2 tools · 1 err · 5.3s · 4 turns`.

## What you get

- **Git status at a glance**: branch, changed-file count and upstream ahead/behind counts when
  the working directory is a Git repository. Detached HEADs and empty repositories render a
  readable branch label.
- **Live turn progress**: `Processing…` at turn start, `Running <tool> ×N` while a tool
  executes, and a return to `Processing…` when the tools finish.
- **Turn summary**: result mark (`✓ Done`; `✗ Error` after a tool or provider error; `✗ Stopped`
  after Esc), elapsed time in seconds or minutes (`5.3s`, `3m31s`), tool count
  and errors.
- **Session turn count**: the number of completed turns (one prompt and the agent's whole answer to
  it, however many model calls and tools that took), shown beside the last-turn summary. It starts
  at 0 again after `/resume` or `/reload`.
- **No footer duplication**: cwd, model, context usage, tokens, cost and the desk signal stay in
  Pi's built-in footer.
- **Fail-soft Git queries**: Git runs asynchronously with a short timeout, and a turn never
  waits for it: the line updates when Git answers. A non-Git directory or a failed query only
  hides the Git part.
- **Theme aware and width aware**: colors come from the active Pi theme (warning for changes,
  error for errors, dim for timings and separators); narrow terminals drop the session turn
  count, then the turn summary, and never wrap to a second line. Plain-text fallback when no
  theme is available.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/docs/architecture.md) —
  module map, lifecycle hooks and the Git snapshot contract.

## Requirements

- Pi Agent `>=1.8.0`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/LICENSE).
