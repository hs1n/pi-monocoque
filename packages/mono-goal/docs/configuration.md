# Configuration

This file is the full option reference of `mono-goal`. The README has only the settings that most
people change.

## The config file

The file is `~/.config/mono-goal/config.json`. If you set `$XDG_CONFIG_HOME`, it is
`$XDG_CONFIG_HOME/mono-goal/config.json`. You write this file by hand. `mono-goal` only reads it.
It never creates the file, writes it or changes its mode.

```json
{
  "judgeModel": "<provider>/<model-id>",
  "maxTurns": 3,
  "maxAttemptsPerCriterion": 2,
  "maxStaleRuns": 2,
  "stopOnRegression": true,
  "commandTimeoutSec": 120
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `judgeModel` | The judge model, as `provider/id`. It must differ from your session model. | not set |
| `maxTurns` | The maximum automatic continuations for one goal. A positive integer, at most 1000. | `3` |
| `maxAttemptsPerCriterion` | Stop when a criterion still fails after this many continuations that named it. | `2` |
| `maxStaleRuns` | Stop when the failed criteria did not get fewer for this many checks in a row. | `2` |
| `stopOnRegression` | Stop at the first criterion that passed before and now fails. | `true` |
| `maxCostUsd` | Stop when the cost of the goal reaches this many US dollars. | `1` |
| `commandTimeoutSec` | The time limit of one command criterion, in seconds. A timeout is a fail. | `120` |

A missing file, a malformed file or an invalid value gives the default. A `maxCostUsd` that is set
but is not a number above 0 gives the default of $1. Then `/goal` shows a warning that names the value.
A goal that was stored with no cost limit, before the default came, keeps no limit.

## When a setting is read

- `/goal <text>` reads the file again each time. Thus a hand edit applies to the next goal, with
  no `/reload`.
- A goal keeps its limits, its `judgeModel` and its `stopOnRegression` from the time you set it.
  A config change during a goal has no effect on that goal. A resume keeps them too.
- A goal with no `judgeModel` takes it from the config one time, when the goal loads or at
  `/goal resume <workstream>`. Thus after a missing model blocks a goal, fix the config and
  resume it.
- A goal keeps a wrong `judgeModel` key, also after a resume. After you correct it, set the goal
  again with `/goal`.
- `commandTimeoutSec` is read at each check.

## Flags for one goal

The flags come before the goal text. A flag overrides the config for that goal only.

| Flag | What it does |
| --- | --- |
| `--max N` | The continuation limit, 1 to 1000. |
| `--max-attempts N` | The attempt limit per criterion, 1 to 1000. |
| `--max-stale N` | The no-progress limit, in checks, 1 to 1000. |
| `--max-cost <usd>` | The cost limit in US dollars, a plain decimal above 0. |
| `--no-stop-on-regression` | A regression does not stop the loop. It still shows as `c1 (regression): …`. |
| `--workstream <name>` | The desk workstream of the goal. The name is one token. |

## The limits

Five limits stop the loop and block the goal. When several hold at one check, the notice names the
first in this order. It lists the others in brackets.

| Order | Limit | It holds when |
| --- | --- | --- |
| 1 | regression | A criterion that passed before now fails. |
| 2 | cost | The cost of the goal reached `maxCostUsd`. |
| 3 | attempts | A criterion still fails after `maxAttemptsPerCriterion` continuations that named it. |
| 4 | no progress | The failed criteria did not get fewer for `maxStaleRuns` checks in a row. |
| 5 | continuations | The goal used `maxTurns` continuations. |

With the defaults, one criterion that keeps failing stops the loop at the third check, on
attempts. A goal where every criterion passes is achieved, also over its cost limit.

The cost of a goal is the sum of the session entries after its last check. It includes the main
run and the judge calls. It is saved with the goal, so it survives a reload. A resume in a new session cannot
read the entries of the old session. Thus the cost that the old session spent after its last check
is not counted.

## Other files

- The goal, its verdicts and the accepted commands are in the desk file of
  [`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store),
  `~/.local/share/mono-desk/desk.db`. The store sets the folder to mode `0700` and the database
  files to mode `0600`.
- The command criteria use the push rules of `~/.config/mono-bash-guard/config.json`
  (`allowBranchPush`, `protectedBranches`). Its `enabled` key has no effect here: the guard rules
  always apply to a goal command. Sometimes that file is not valid JSON, or not a JSON object.
  Then every push is blocked until you fix it. mono-goal prints one warning that names the file.
