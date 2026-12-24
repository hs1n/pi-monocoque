# mono-statusline

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It registers six lifecycle hooks
and draws one single-line widget below the editor.

## Module map
```
index.ts          — the extension: session_start, turn_start, tool_execution_start,
                    tool_execution_end, turn_end and session_shutdown; composes the two
                    lines and owns the `statusline` widget
git-snapshot.ts   — createGitSnapshot + parseGitStatus: asynchronous
                    `git status --porcelain=v1 --branch` with a 1 s default timeout; coalesces
                    same-cwd refreshes, lets the latest cwd win, keeps the last snapshot for
                    timeout/transient failures and clears it for a confirmed non-Git directory
turn-accounting.ts — createTurnAccounting: per-turn tool count, active tool records (name and start), error count, tool elapsed time, turn elapsed time, phase transitions and session totals
README.md         — package front page
```

## Rules
- **The widget is the only UI surface.** It calls
  `ctx.ui.setWidget("statusline", factory, { placement: "belowEditor" })` and clears the widget
  with `setWidget("statusline", undefined)` on `session_shutdown`. It writes no footer status;
  cwd, model, token and context usage stay in Pi's built-in footer, and `mono-desk` is the only
  other `setStatus` entry. Reason: [ADR-0016](../../../docs/adr/0016-the-statusline-is-a-below-editor-widget.md).
- **One line.** `<marker> <git status> · <state>` with dim ` · ` between part groups, and a
  plain space when there is no Git snapshot (`● Ready`). After a turn ends, the state group is
  followed by the last-turn summary (tool count, error count, turn time and tool time) and then
  the session totals: `Σ <turns> · <tools> [· <errs>] · <elapsed>`. Before the first turn, only the
  session totals follow the state. Markers: `●` accent while working, `✓` success and `✗` error
  after a turn ends.
- **Theme colors per segment.** Git branch muted, `±changed` warning, ahead/behind dim; state dim
  for `Ready`, accent for progress, success/error for the result; tool counts muted, errors error;
  timings dim; session totals muted; separators dim. Without a theme every part is plain text.
- **Width tiers.** Each render tries the full line, then core plus last-turn summary (drops the
  ambient session totals), then core alone (marker, git status, state), and only truncates the
  core with `…` when even that does not fit. Height stays one line at every width.
- **Factory form, register once.** The component is registered once per context and redrawn with
  `tui.requestRender()`. Re-registering on every event would rebuild the component; array form
  word-wraps long lines and caps the input at 10 entries, so the factory form owns truncation.
- **Width and theme at render time.** `render(width)` truncates each line with `truncateToWidth`
  and the muted ellipsis `…`. Lines are composed from state on every render, so a theme change
  takes effect without an event. Nothing is cached for `invalidate()` to drop.
- **The tool line refreshes at both ends.** `tool_execution_start` shows
  `Running <name> ×<count>` unless the accounting is still idle (a tool event before `turn_start`), in which case it leaves the widget alone. `tool_execution_end` names the most recent still-active tool from
  the snapshot's `activeToolName`, or falls back to `Processing…` when none remain.
- **Git queries fail soft.** `git status` runs asynchronously with a short timeout. A non-Git
  directory clears the snapshot; a timeout or transient failure keeps the last one. A Git failure
  never blocks a turn. `parseGitStatus` labels `HEAD (no branch)` as `detached` and strips the
  `No commits yet on ` prefix from an empty repository.
- **One snapshot request per cwd at a time.** Same-cwd refreshes share the in-flight promise, and
  a newer request ID wins when two cwds overlap, so a slow old refresh cannot overwrite a newer
  snapshot.
- **Session totals are per instance.** `turn-accounting` adds a finished turn to the totals on
  `endTurn` (turns, tools, errors, summed turn elapsed time). `startTurn` keeps the totals;
  `resetSession` clears them and resets the current turn, and `session_start` calls it. Because
  the counters live in the extension closure, `/reload` and `resume` start from zero; carrying
  them over would need session replay.
- **State is per extension instance.** `gitStatus`, the widget handles and the accounting object
  live in the closure of the exported function, not at module level. There is no singleton and no
  `globalThis` cache, so `test/setup.ts` needs no reset for this package.
- **RPC mode has no statusline.** Pi's RPC mode accepts only array-form widgets and ignores a
  factory. This package is TUI-only by design.
- **Two host peers.** The package imports from `@earendil-works/pi-coding-agent` and
  `@earendil-works/pi-tui` only; keep both `peerDependencies` with the `>=1.8.0` floor
  (`check:unused-deps` polices the manifest).
