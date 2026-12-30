# Work that runs unattended has default limits, a $1 spend limit included

## The context

Three siblings make the agent go on with no new prompt from the user. `mono-goal` continues a
goal. `mono-loop` repeats a prompt. `mono-subagent` runs a child to its end. Before
2026-12-30 they had different bounds. A goal had turn, attempt and stale-run limits, but no
default spend limit. A child had no turn, time or spend limit, so a hung child could hold a
slot forever. `docs/security.md` § 5 said that no budget covers the whole project.

## The decision

**Each surface that runs with no user prompt has default limits that stop it.** A limit stop
tells the user which limit it hit and how to go on.

| Surface | Default limits |
|---|---|
| `/goal` | `maxTurns` 3, `maxAttempts` 2, `maxStaleRuns` 2, stop on regression, **`maxCostUsd` 1** |
| `/loop` | `maxTurns` 20, `maxDurationHours` 8, `maxFailures` 2, **`maxCostUsd` 1** |
| A subagent child | 50 turns, 15 minutes for `scout` and `reviewer`, 30 minutes for `worker` |

- **The spend limit is $1 by default** for `/goal` and `/loop`. The user can raise it in the
  config file, or set it per goal (`/goal --max-cost <usd>`). A limit applies to the spend since
  the goal or loop started.
- A goal keeps the spend limit it was set with. A config change applies to later goals only. A
  goal stored with no spend limit before this record keeps none.
- The stop notice of a goal's spend stop says how to go on: answer the desk decision with
  `Continue with a new budget`, which starts the spend at 0 with the same limit, or set the goal
  again with `--max-cost <usd>`. It also says to raise `maxCostUsd` in the config for later goals.
- The spend sum is one function in `mono-sidecall` (`costSince`). It counts every usage entry of
  the session after the start. The user's own turns, and subagent and advisor spend, count too.
- A child has no spend limit of its own. Its spend counts toward a goal or a loop in the same
  session.
- A bad config file gives these defaults (ADR-0021).

## Consequences

- A goal or a loop stops after about $1 of spend. For long work the user must raise the limit,
  or answer the desk decision with a new budget.
- The check runs after a run settles. One run can go over the limit before the stop.
- No budget covers the whole machine or several sessions. The advisor still has no call limit
  outside a goal or a loop.

## What is not decided

- A per-session or per-day budget across all siblings.
- A spend limit for one child.
