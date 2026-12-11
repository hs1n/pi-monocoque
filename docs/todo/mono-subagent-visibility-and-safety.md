# mono-subagent: show what children do, and guard the worker

The user cannot see what a `mono-subagent` child does in Pi. A `worker` child can also run commands with no limits. This issue tracks four fixes and one addition.

## Visibility

1. Show a short summary of the tool arguments in the running view and in the overview widget. Examples: `bash: git log -5`, `edit: src/foo.ts`. Keep each summary to approximately 80 characters. For `edit` and `write`, show only the path. Do not show file contents.
2. Send the transcript path in the first running update, so that the user can run `tail -f` on it during the run.
3. Show the token use and the cost of each child, and update them during the run. Show a total for the batch in the widget. Show tokens, cost and duration on the final result line.

## Worker safety

4. Add `worker-guard.ts`. It blocks these operations:
   - `git push`, `git reset --hard`, `git clean -f`, and checkout or restore of the whole tree
   - `sudo`
   - a recursive `rm` of `/`, `~`, `$HOME`, `..`, the project root, or a path outside the project
   - `curl` or `wget` output that goes into a shell
   - redirects to files outside the project
   - `edit` or `write` outside the git root

   If the guard cannot parse a command, it blocks the command. The `models.json` key `workerGuard: false` turns the guard off.
5. Ask the user before a `worker` starts. The new `models.json` key is `confirmWorker: "ask" | "allow" | "deny"`, and the default is `"ask"`. In the TUI, `ctx.ui.confirm` shows the task. **Breaking change:** without a UI (`pi -p`, RPC), `"ask"` returns an error, and the error tells the user how to set `"allow"`.

Also add validation for `workerGuard` and `confirmWorker` to the rpiv-pi models-config check.

## Status

Items 1–5 and the models-config validation are done and merged into `main`. The two
local branches `wip/subagent-visibility` and `wip/worker-safety` were never pushed and were
lost. The work was redone from their handover notes.

- `tool-summary.ts`, `worker-guard.ts` (new), with `tool-summary.test.ts` and
  `worker-guard.test.ts`.
- `runner.ts`: `onToolStart(name, summary)`, `onUsage` (summed from `message_end`) and
  `onSession` (the transcript path once the child exists); it loads the worker guard.
- `index.ts`: `confirmWorker` before the worker limiter; `recentCalls`, live tokens and cost,
  and the transcript path in the running updates.
- `render.ts` and `overview.ts`: the running view and the widget show the calls, the tokens,
  the cost and the batch total.
- rpiv-pi: `models-config-subagent.ts` adds `subagentTranscripts`, `workerGuard` and
  `confirmWorker` to the schema, with a warning for a wrong value.
- The README, both CHANGELOGs (with the BREAKING note), `subagents.md`, `models-config.md` and
  the guidance are updated.

Choices that differ from the first notes:
- A redirect may write to the system temp folder (`os.tmpdir()`), next to `/dev/null`.
- `git checkout -f` is blocked too: it discards work like `checkout .`.
- A pipe into a shell is blocked whatever feeds it, and so is a heredoc or here-string fed to a
  shell when its script breaks a rule.
- `case … esac` and function definitions cannot be parsed, so the guard blocks them.

## Next steps

1. Smoke test in real Pi 1.8.0: a scout run (watch the call summaries, tokens and `tail -f` on
   the transcript), the worker confirm dialog (yes, no, Esc), `pi -p` with a worker (the
   error), and a worker that tries `git push` (blocked).
2. When the smoke test passes, delete this file.
