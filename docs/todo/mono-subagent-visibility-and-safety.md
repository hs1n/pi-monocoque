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

Two agents started the work on local branches. These branches were not pushed:
- `wip/subagent-visibility` (items 1–3)
- `wip/worker-safety` (items 4–5)

## Next steps

1. Review each branch.
2. Cherry-pick the branches onto `main`. Expect conflicts in `index.ts`, the CHANGELOG and the README. Keep both sides.
3. Run `npm run check`, the `check:*` scripts, `versions:check` and the full tests.
4. Do a smoke test in real Pi 1.8.0 for scout, worker confirmation, and a blocked `git push`.
5. Push to `main`.

## Handover: wip/subagent-visibility (commit d3215fb7, not pushed)

Done:
- `tool-summary.ts`: one line per call, at most 80 characters. For bash, only the first line of the command. For edit and write, only the path.
- `details.ts`: `recentCalls` (the last 5, oldest first). `recentTools` stays.
- `runner.ts`: `onToolStart(name, summary)` and `onUsage` with the running tokens and cost. The usage comes from each `message.usage`, because `getSessionStats()` is one message late.
- `index.ts`: the first running update has `transcriptPath`. Live tokens and cost go out on each update.

Not done:
- `render.ts`: the running view does not show the calls, the transcript path or the tokens yet.
- The overview widget does not show the latest call or the batch total.
- No new tests. The README, the CHANGELOG and `subagents.md` are not updated.

Tests: 188 mono-subagent tests passed. tsc passed. The pre-commit hook passed.

## Handover: wip/worker-safety (commit 98dc2e4f, not pushed, tests not run)

Done:
- `worker-guard.ts` has its own tokenizer. It blocks:
  - `git push`, also after global options such as `-C x`, and `git -c alias.*`
  - `git reset --hard`, and `git clean -f` or `--force`
  - `git checkout` or `git restore` of `.`, `:/` or `*`
  - `sudo` and `doas`
  - `rm -r` of `..`, of the root, of a path outside the root, or of a path it cannot resolve
  - a pipe into a shell or `eval`, and a shell with `<(…)`
  - redirects and `tee` to a path outside the root (`/dev/null` is allowed)
  - `xargs` with `rm`, `git` or `sudo`

  It checks `$(…)`, backticks and `sh -c` strings as commands. If it cannot parse a command, it blocks the command. It keeps track of `cd`. It resolves edit and write paths with realpath.
- `profiles.ts`: the new `workerGuard` field. `runner.ts`: the guard pass-through lines.
- `config.ts`: it parses `workerGuard`, and `confirmWorker` (`ask`, `allow` or `deny`; an unknown value becomes `ask`).

Not done:
- The confirm step in `index.ts`. Use `ctx.ui.confirm(title, message, opts?)` from pi-coding-agent `dist/core/extensions/types.d.ts:92`. `opts.signal` is at lines 40–42.
- The rpiv-pi schema keys. `ModelsConfigSchema` has `additionalProperties: false`. `subagentTranscripts` is also missing from it, so that is a bug that exists now.
- No tests. Write `worker-guard.test.ts`. For the `rm -rf ..` test, use a nested temporary cwd.
- The docs, and the CHANGELOG with the BREAKING note.
