# @hs1n/mono-goal

A goal checker for [Pi Agent](https://github.com/badlogic/pi-mono). Set a goal with `/goal`. After
each settled run, a separate judge model reads the run's tool calls and results. It gives each
criterion `pass`, `fail` or `unknown`. Until all pass, a follow-up names the open criteria. Limits
stop the loop: by default 2 continuations per criterion, 3 in all, and the first regression.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a monorepo of Pi
extensions. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

First set a judge model in `~/.config/mono-goal/config.json`, for example
`{"judgeModel": "<provider>/<model-id>"}`. It must differ from your session model. A goal with
only command criteria does not need it.

Run `/goal finish the migration and make the tests pass`. Work as usual. When the agent's run
settles, the judge checks the evidence of the run. If a criterion is not `pass`, it shows
`Goal not met (1/3): c1 (fail): …` and sends the agent back to work. When the goal is met it shows
`Goal achieved: …`. `/goal off` clears the goal (`clear` and `none` are accepted too), and `/goal`
alone shows its status.

The goal is saved in the desk file of `mono-desk-store`, under a desk workstream. The accepted
commands are saved there too, so a program that can write the desk file can change what runs.
`/reload` and a resumed session load it again. A new session does not take it by itself. Run
`/goal resume <workstream>` there. The old session then stops its checks. `--workstream <name>`
names the workstream. The default name starts with the project folder name. A ticket under
`.scratch/<feature>/issues/NN-*.md` gives `<project>/<feature>/NN`, and an inline goal gives
`<project>/<slug of its title>`. When another session owns the open goal of a workstream,
`/goal` on it is refused: resume it, or name another workstream. A goal title cannot start with
the word `resume`.

A goal can have criteria. Put each one after a `|`, for example
`` /goal ship X | tests pass check: `npm test` | the README names it ``. The first part is the title. A criterion that ends in `` check: `<cmd>` `` is a
command criterion. `mono-goal` runs that command after each settled run. Exit code 0 is a pass. The judge decides the others. A `|` inside backticks does not split, so put a literal `|` inside backticks.

`/goal --ticket <path>` reads a ticket file inside the project. Each `- [ ]` line is a criterion,
and the `# NN: title` heading is the title. `- [x]` lines are skipped.

## What you get

- **Evidence, not claims**: the judge reads the run's tool calls and results, then the final
  text. A claim without tool evidence does not pass. Missing or cut evidence gives `unknown`.
- **One verdict per criterion**: the goal is achieved only when every criterion is `pass`.
- **Command criteria run, with your consent**: `/goal` lists every command and asks you once.
  The accepted text is saved with the goal, for the project folder. A command you did not accept,
  or whose text changed, does not run. A goal resumed in another folder asks again. Without an
  interactive UI nothing is asked, and such a command does not run.
  Each command runs in the project directory with a time limit, with your Pi `shellPath` and
  `shellCommandPrefix`. A timeout is a fail. The bash guard rules always apply, also when
  `mono-bash-guard` is off. A status line shows the running command. Escape stops the check. A
  failed command's output tail goes into the follow-up.
- **Verdicts carry over**: the judge sees the last verdicts. When a run shows nothing new about a
  criterion, its last verdict stays. A pass that now fails shows as `c1 (regression): …`.
- **Automatic continuation**: an unmet goal sends a follow-up that names each criterion the agent
  can fix, with its reason, up to the continuation limit.
- **Blocked, not looping**: sometimes only you can fix what is open. Examples are no judge model,
  a command you did not accept, or a command the guard blocks. Then the goal is `blocked`. No follow-up is sent and the
  budget is not used. `/goal` shows the reasons. After the fix, run `/goal resume <workstream>`
  or set the goal again. The next check blocks it again if the cause is still there. The desk
  workstream shows `blocked`, and `done` when the goal is achieved or when you end a blocked goal
  (`/goal off` or `Stop the goal`).
- **Bounded loop**: five limits stop the loop and block the goal: a regression, the cost, 2
  continuations per criterion, no progress for 2 checks and 3 continuations in all. `/goal` shows
  the counters, and says `no cost limit set` when no cost limit applies.
- **A stop asks you on the desk**: a limit stop opens one desk decision with three choices:
  continue with a new budget, change the criteria, or stop the goal. The owner session acts on
  your answer after the 10 s undo window. Only your own answer acts: an answer that an agent
  recorded does not, and the desk tool refuses it. `/goal` shows
  `waiting on desk decision #<id>`. `/goal off` and `/goal resume` withdraw the decision; a later
  stop opens a new one. A question back on it with `/desk` reaches no session.
- **Cost after a resume**: a resume in a new session does not count the cost that the old session
  spent after its last check. The new session cannot read the old session's entries.
- **Fail-soft check**: an aborted, failed or timed-out judge call shows a notice and stops that
  check. A missing judge model blocks the goal with one notice.
- **Little extra UI**: it uses notices, `/goal`, one dialog to accept the commands and a status
  line while commands run; there is no widget or tool.
- **Judge usage counted in your session**: each judge call records what it spent with `pi.appendUsage` (`kind: "goal"`), so the footer cost, the session totals and `/session` count it.

## Configuration

The config file is `~/.config/mono-goal/config.json` (or `$XDG_CONFIG_HOME/mono-goal/config.json`).
It is read fresh on each `/goal <text>`. A goal keeps the `judgeModel` and `stopOnRegression` of
that time, so a config change during a goal has no effect on it. A goal set with no `judgeModel`
takes it from the config at `/goal resume <workstream>`. A goal keeps a wrong `judgeModel` key also
after a resume: after you correct it, set the goal again with `/goal`. `commandTimeoutSec` is read
at each check.

| Setting | Effect | Default |
| --- | --- | --- |
| `maxTurns` | Maximum automatic continuations for an unmet goal, a positive integer | `3` |
| `judgeModel` | The judge model as `provider/id`. It must differ from the session model | not set |
| `commandTimeoutSec` | The time limit of one command criterion, in seconds | `120` |
| `maxAttemptsPerCriterion` | Stop when a criterion still fails after this many continuations that named it | `2` |
| `maxStaleRuns` | Stop when the failed criteria did not get fewer for this many checks | `2` |
| `stopOnRegression` | Stop at the first criterion that passed before and now fails | `true` |
| `maxCostUsd` | Stop when the goal's cost reaches this many US dollars. Another value gives a warning at `/goal` | not set: no cost limit |

The flags `--max N`, `--max-attempts N`, `--max-stale N` and `--max-cost <usd>` set a limit for
one goal. `--no-stop-on-regression` turns off the regression stop for one goal. The flags come
before the goal text.

Breaking change: the judge no longer uses the session model. Without `judgeModel`, a one-sentence
goal is blocked at its first check and is never achieved.

Before you choose a new `judgeModel`, run the judge eval from a checkout of this repo:
`npm run eval:goal-judge -- --model provider/id`. It calls the model on 20 labelled cases and
fails on any false pass. `--dry-run` calls no model. The rules are in the architecture doc.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/architecture.md) —
  module map, judge contract and lifecycle.

## Requirements

- Pi Agent `>=1.8.0`, for the host model runtime facade used by the side call.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/LICENSE).
