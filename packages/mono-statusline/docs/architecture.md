# mono-statusline

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It registers five lifecycle hooks
and writes one string to the `statusline` UI element.

## Module map
```
index.ts          — the extension: session_start, turn_start, tool_execution_start,
                    tool_execution_end and turn_end; formats the status line and calls
                    ctx.ui.setStatus("statusline", …)
git-snapshot.ts   — createGitSnapshot + parseGitStatus: asynchronous
                    `git status --porcelain=v1 --branch` with a 1 s default timeout; coalesces
                    same-cwd refreshes, lets the latest cwd win, keeps the last snapshot for
                    timeout/transient failures and clears it for a confirmed non-Git directory
turn-accounting.ts — createTurnAccounting: per-turn tool count, active tool records (name and start), error count, tool elapsed time, turn elapsed time and phase transitions
README.md         — package front page
```

## Rules
- **The status line is the only UI surface.** It writes `ctx.ui.setStatus("statusline", label)`
  and nothing else. Cwd, model and token usage stay out, because Pi's built-in footer owns them.
- **One render shape.** A line is `<marker> <muted git status> · <state parts>`, with ` · `
  between state parts. Without a Git snapshot the marker meets the state with a plain space
  (`● Ready`). Git status is `branch ±changed ↑ahead ↓behind`, with zero counts omitted.
- **The tool line refreshes at both ends.** `tool_execution_start` shows
  `Running <name> ×<count>` unless the accounting is still idle (a tool event before `turn_start`), in which case it leaves the status line alone. `tool_execution_end` names the most recent still-active tool from
  the snapshot's `activeToolName`, or falls back to `Processing…` when none remain.
- **Git queries fail soft.** `git status` runs asynchronously with a short timeout. A non-Git
  directory clears the snapshot; a timeout or transient failure keeps the last one. A Git failure
  never blocks a turn. `parseGitStatus` labels `HEAD (no branch)` as `detached` and strips the
  `No commits yet on ` prefix from an empty repository.
- **One snapshot request per cwd at a time.** Same-cwd refreshes share the in-flight promise, and
  a newer request ID wins when two cwds overlap, so a slow old refresh cannot overwrite a newer
  snapshot.
- **State is per extension instance.** `gitStatus` and the accounting object live in the closure
  of the exported function, not at module level. There is no singleton and no `globalThis` cache,
  so `test/setup.ts` needs no reset for this package.
- **Only one host peer.** The package imports types from `@earendil-works/pi-coding-agent` only;
  keep its `peerDependencies` to that package with the `>=1.8.0` floor (`check:unused-deps`
  polices the manifest).
