# @hs1n/mono-goal

A goal checker for [Pi Agent](https://github.com/badlogic/pi-mono). Set a goal with `/goal`. After
each settled run, a separate judge model reads the run's tool calls and results. It gives each
criterion `pass`, `fail` or `unknown`. Until all pass, a follow-up names the open criteria, up to 3
continuations by default.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a monorepo of Pi
extensions. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

First set a judge model in `~/.config/mono-goal/config.json`, for example
`{"judgeModel": "<provider>/<model-id>"}`. It must differ from your session model.

Run `/goal finish the migration and make the tests pass`. Work as usual. When the agent's run
settles, the judge checks the evidence of the run. If a criterion is not `pass`, it shows
`Goal not met (1/3): c1 (fail): …` and sends the agent back to work. When the goal is met it shows
`Goal achieved: …`. `/goal off` clears the goal (`clear` and `none` are accepted too), and `/goal`
alone shows its status.

The goal is saved in the desk file of `mono-desk-store`, under a desk workstream. `/reload` and a
resumed session load it again. A new session does not take it by itself. Run
`/goal resume <workstream>` there. The old session then stops its checks. `--workstream <name>`
names the workstream. By default a ticket under `.scratch/<feature>/issues/NN-*.md` gives
`<feature>/NN`, and an inline goal gives a slug of its title. A goal title cannot start with the
word `resume`.

A goal can have criteria. Put each one after a `|`, for example
`` /goal ship X | tests pass check: `npm test` | the README names it ``. The first part is the title. A criterion that ends in `` check: `<cmd>` `` is a
command criterion. Command criteria do not run yet, so they stay `unknown`. The judge decides the others. A `|` inside backticks does not split, so put a literal `|` inside backticks.

`/goal --ticket <path>` reads a ticket file inside the project. Each `- [ ]` line is a criterion,
and the `# NN: title` heading is the title. `- [x]` lines are skipped.

## What you get

- **Evidence, not claims**: the judge reads the run's tool calls and results, then the final
  text. A claim without tool evidence does not pass. Missing or cut evidence gives `unknown`.
- **One verdict per criterion**: the goal is achieved only when every criterion is `pass`.
  Command criteria do not run yet, so they stay `unknown`.
- **Verdicts carry over**: the judge sees the last verdicts. When a run shows nothing new about a
  criterion, its last verdict stays. A pass that now fails shows as `c1 (regression): …`.
- **Automatic continuation**: an unmet goal sends a follow-up that names each criterion the agent
  can fix, with its reason, up to the continuation limit.
- **Blocked, not looping**: sometimes only you can fix what is open. Examples are no judge model,
  or a command criterion that is not run. Then the goal is `blocked`. No follow-up is sent and the
  budget is not used. `/goal` shows the reasons. Set the goal again after the fix. The desk
  workstream shows `blocked`, and `done` when the goal is achieved.
- **Bounded loop**: the default limit is 3 continuations (`/goal --max N <text>` overrides it for
  one goal). After that the goal is marked exhausted and the loop stops.
- **Fail-soft check**: an aborted, failed or timed-out judge call shows a notice and stops that
  check. A missing judge model blocks the goal with one notice.
- **No extra UI**: it only uses notices and `/goal`; there is no widget, footer entry or tool.
- **Judge usage counted in your session**: each judge call records what it spent with `pi.appendUsage` (`kind: "goal"`), so the footer cost, the session totals and `/session` count it.

## Configuration

The config file is `~/.config/mono-goal/config.json` (or `$XDG_CONFIG_HOME/mono-goal/config.json`).
It is read fresh on each `/goal <text>` and on each check.

| Setting | Effect | Default |
| --- | --- | --- |
| `maxTurns` | Maximum automatic continuations for an unmet goal, a positive integer | `3` |
| `judgeModel` | The judge model as `provider/id`. It must differ from the session model | not set |

Breaking change: the judge no longer uses the session model. Without `judgeModel`, a one-sentence
goal is blocked at its first check and is never achieved.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/architecture.md) —
  module map, judge contract and lifecycle.

## Requirements

- Pi Agent `>=1.8.0`, for the host model runtime facade used by the side call.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/LICENSE).
