# @hs1n/mono-turn-kit

One scheduler for the automatic turns of a Pi session: a goal continuation, a desk answer, a todo
nudge, a bash-guard resume and a loop turn. This package is internal to `pi-monocoque`. It is not a
Pi extension, and it is never installed by itself.

## What it provides

- `turnScheduler(pi, ctx)` returns the scheduler of the session of `ctx`, with `request`, `cancel`
  and `pending`.
- It sends only when the session is idle and no message is pending, and at most one automatic turn
  for each settled run.
- The order is `desk` > `bash-guard` > `goal` > `todo` > `loop`. Within one source, first in goes
  first.
- A request with the same source and key replaces the waiting one. A request past `expiresAt` is
  dropped.
- At most `maxAutoTurns` (default 50) automatic turns go in a row with no user prompt. Only a
  `goal` continuation and a `loop` turn count. A `desk` answer, a `todo` triage answer and a
  `bash-guard` resume follow a user decision, so they do not count.
- `stateNote(pi).provide(source, build)` joins the state that a sibling puts back after a
  compaction or a tree jump into one hidden message for the next run: the `goal`, `loop`, `desk`
  and `web` sections, in that order, at most 2400 characters.

## Configuration

`~/.config/mono-turn-kit/config.json`:

```json
{ "maxAutoTurns": 50 }
```

A file that does not parse gives 50, with one warning.

## Reference

- [Architecture](./docs/architecture.md): the rules, the shared state and the module-instance check.
- ADR-0025 in the repo `docs/adr/` folder.

## License

MIT
