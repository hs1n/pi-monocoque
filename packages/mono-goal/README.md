# @hs1n/mono-goal

Keep your [Pi Agent](https://github.com/badlogic/pi-mono) at work until each criterion of a goal
passes on evidence. After each settled run, `/goal` runs your command criteria and asks a separate
judge model about the others. A follow-up names what is open, and limits stop the loop for you to
decide.

## Install

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or `/reload` in a running session.

## Quick start

First set a judge model in `~/.config/mono-goal/config.json`, for example
`{"judgeModel": "<provider>/<model-id>"}`. It must differ from your session model. A goal with
only command criteria does not need it.

Then set a goal. Each criterion follows a `|`, and `` check: `<cmd>` `` makes it a command criterion:

```text
/goal finish the migration | tests pass check: `npm test` | the README names it
```

`/goal` asks you one time to accept `npm test`. Work as usual. When the agent's run settles,
`mono-goal` checks each criterion. If one is not `pass`, it shows `Goal not met (1/3): c1 (fail): …` and sends the agent back to work. When the goal is met it
shows `Goal achieved: …`. `/goal` alone shows the status, and `/goal off` clears the goal.

`/goal --ticket <path>` takes the `- [ ]` lines of a ticket as the criteria. The criteria are a
snapshot taken at `/goal`. An edit of the ticket has no effect until you set the goal again.

The goal survives `/reload` and a resumed session. In a new session, run
`/goal resume <workstream>`. The commands, the stops and the desk decision are in
[docs/usage.md](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/usage.md).

## What you get

- **Evidence, not claims**: a separate judge model reads the tool calls of the run, so a bare claim fails.
- **One verdict per criterion**: each criterion gets `pass`, `fail` or `unknown`, and the goal is achieved only when every criterion is `pass`.
- **Command criteria with your consent**: a command runs only after you accept its exact text, under the bash guard rules.
- **Regressions show**: each check tests every criterion again, so a pass that now fails shows as `c1 (regression): …`.
- **Automatic continuation**: an unmet goal sends a follow-up that names each criterion the agent can fix, with its reason.
- **Bounded loop**: five limits (regression, cost, attempts, no progress and continuations) stop the loop and block the goal.
- **A stop asks you on the desk**: a limit stop opens a desk decision, and only your answer renews the budget. The `Continue with a new budget` choice needs the `mono-desk` extension, which gives `/desk`.

## Configuration

The config file is `~/.config/mono-goal/config.json` (or `$XDG_CONFIG_HOME/mono-goal/config.json`).
You write it by hand. `mono-goal` only reads it, and never writes it or changes its mode. A goal
keeps the settings of the time you set it. A config change has an effect on the next `/goal`. A goal
with no `judgeModel` takes it from the config at `/goal resume <workstream>`.

| Setting | What it does | Default |
| --- | --- | --- |
| `judgeModel` | The judge model, as `provider/id`. It must differ from your session model. | not set |
| `maxTurns` | The maximum automatic continuations for one goal. | `3` |
| `maxAttemptsPerCriterion` | Stop when a criterion still fails after this many continuations that named it. | `2` |
| `stopOnRegression` | Stop at the first criterion that passed before and now fails. | `true` |
| `maxCostUsd` | Stop when the cost of the goal reaches this many US dollars. | not set: no cost limit |

The other settings, the flags for one goal and the limits are in
[docs/configuration.md](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/configuration.md).

## Reference

- [Usage](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/usage.md) — the
  commands, the criteria, blocked goals, the desk decision, resume and the judge eval.
- [Configuration](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/configuration.md) —
  every setting and flag, when each is read, and the five limits.
- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/architecture.md) —
  module map, judge contract and lifecycle.

## Requirements

- Pi Agent `>=1.8.0`, for the host model runtime facade used by the side call.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/LICENSE).
