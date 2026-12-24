# Development

## Tests

The package's unit tests run under the repo-wide Vitest config:

```sh
npx vitest run packages/mono-subagent
```

## Smoke test

`npm run smoke:subagent` runs the package in the real Pi CLI (`pi -p`) with a scripted faux model
(`smoke/provider.ts`): no API key, no network. Each scenario gets a fresh HOME, a git project and a
bare remote in a temp folder.

It checks the text and the files: the default starts every profile without a question, an explicit
`"confirm": { "worker": "ask" }` refuses a worker without a UI, `"deny"` refuses it, the
push/alias guard scenarios leave the remote empty, the `rm` scenario leaves the
project intact, the outside-write scenario leaves the escape file absent, the control run with
`workerGuard: false` reaches the remote, the scout JSON scenario checks `recentCalls` and
`transcriptPath`, and the reviewer scenario confirms the read-only profile runs without a
question.

Add `-- --keep` to keep the temp folders; set `SMOKE_VERBOSE=1` to print the output of a failed
scenario.

## Manual TUI checklist

The TUI parts need a terminal. Run Pi in tmux with the provider, and send the prompt
`SMOKE worker-slow`:

```bash
pi --no-extensions -e packages/mono-subagent/smoke/provider.ts \
   -e packages/mono-subagent/index.ts --model smoke/m
```

Check: the confirm dialog shows the task (Yes runs, No and Esc decline), the prompt
`SMOKE worker-ok-x2` opens two dialogs and "Yes, for this session" in one starts both, a later
worker in the session does not ask and `/new` asks again, the running row shows
`→ bash: sleep 6 && echo slow-done`, the tokens and the transcript path, the widget shows the same
rows (without the transcript path), and Esc during the run aborts. With a dispatch running, run
`/subagents`: the overlay lists it, the live status updates, the transcript tail grows, up/down
switches between dispatches and Esc closes the overlay. After the turn ends, `/subagents` still
lists the dispatch. The overview widget and `Agent` rows have no mouse handler; `/subagents` is
the only way to open the overlay.
