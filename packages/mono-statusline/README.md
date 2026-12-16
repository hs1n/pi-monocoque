# @hs1n/mono-statusline

A compact status line for [Pi Agent](https://github.com/badlogic/pi-mono). It shows the current
Git branch and working-tree changes, then live turn progress and a per-turn summary of elapsed
time and tool execution. It leaves the model, context and working directory to Pi's built-in
footer.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), an 11-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

After the reload, the `statusline` UI element shows `● Ready` with Git status when the working
directory is inside a Git repository. Start a turn and it shows `Processing...`. While a tool
runs it names the tool and its call count (`Running read (x1)`). When the turn ends it shows the
result, elapsed time, tool count, error count and tool time.

## What you get

- **Git status at a glance**: branch, changed-file count and upstream ahead/behind counts when
  the working directory is a Git repository.
- **Live turn progress**: `Processing...` at turn start and `Running <tool> (xN)` while a tool
  executes.
- **Turn summary**: result mark, elapsed time, tool count, errors and total tool execution time.
- **No footer duplication**: cwd, model and token usage stay in Pi's built-in footer, so the
  status line stays compact.
- **Fail-soft Git queries**: Git runs asynchronously with a short timeout; a non-Git directory
  or a failed query never blocks the turn.
- **Theme aware**: uses the active Pi theme colors, with a plain-text fallback when no theme is
  available.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/docs/architecture.md) —
  module map, lifecycle hooks and the Git snapshot contract.

## Requirements

- Pi Agent `>=1.8.0`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-statusline/LICENSE).
