# The goal loop is a verification contract, not an orchestration layer

> **Update 2026-12-30.** The spend sum (`costSince`) moved to `mono-sidecall`, which `mono-loop`
> also uses. A goal now has a default spend limit of $1 (ADR-0024). A run that `/loop` starts is
> a settled run too, so an active goal checks it. `/loop` itself judges nothing (ADR-0020).

`mono-goal` grows from one sentence and one boolean verdict. A goal now has criteria, a verdict
for each criterion and limits, and a stop opens a desk decision. This record sets the boundary of that
growth against ADR-0005. It also fixes where the goal state lives. The spec is
`.scratch/goal-verification-loop/spec.md`.

## The context

ADR-0005 removed a typed workflow runtime: stages, gates, contracts and a run journal. Its
reason was that the agent orchestrates multi-stage work by hand with the `Agent` tool. A goal loop
that can re-run work and stop by itself looks like a step back toward that runtime.

The old loop has four defects. The goal is in memory only. The judge reads only the agent's own
summary, on the session model. The verdict does not say which part failed. The only limit is a
turn count.

## The decision

**`mono-goal` does three things: it judges, it counts and it stops.**

- It judges each criterion of the goal after each settled run, and checks all criteria each time.
- It counts the budget: attempts per criterion, runs with no progress, continuations, cost.
- It stops the loop when a limit occurs, and opens a desk decision for the user.

**It does not orchestrate.** These parts of the removed runtime stay removed:

- No stages and no gates. A goal is a flat list of criteria, not an ordered plan.
- No run journal. The verdict history is a record of checks, not a log of work steps.
- No dispatch. `mono-goal` never starts a subagent and never chooses how to fix a criterion. Its
  continuation names the failed criteria. The agent decides what to do.

**A verdict comes from evidence.**

- A `command` criterion: `mono-goal` runs the command and reads its exit code. No model is used.
- A `judgment` criterion: a side call reads the tool calls and tool results of the run, not only
  the final text. The verdict is `pass`, `fail` or `unknown`. `unknown` is not a pass.
- The judge model must be set in the config and must differ from the session model. When it is
  missing or the same, each judgment criterion is `unknown`. There is no silent fallback.

**The state lives in `mono-desk-store`, in its own tables.**

- `mono-goal` depends on the `@hs1n/mono-desk-store` library (ADR-0001). It does not import the
  `mono-desk` extension.
- The goal data goes into two new tables, `goals` and `goal_verdicts`. A goal names its desk
  workstream by name, as a decision does.
- The goal data does not go into new columns on the workstream. Any agent can rewrite a
  workstream with `desk track`, and a user can edit it. Only `mono-goal` writes a goal, and a goal
  has its own life: `active`, `blocked`, `achieved`, `cleared`.
- A goal has its own `ownerSession` field. The workstream `owner` and `source` fields do not
  identify the session that drives a goal.

## Consequences

- A goal survives `/reload`, a resume and a new session. A new session takes a goal only with an
  explicit `/goal resume <workstream>`.
- `mono-desk-store` gets a schema migration. `mono-goal/package.json` declares the library.
- The judge needs a second model in the config before a judgment criterion can pass. A goal with
  only command criteria needs no judge model.
- The judge must be measured: a labelled eval set reports its false pass rate. A change to the
  judge prompt or model needs an eval run.
- A later request for ordered steps, gates or dispatch inside `mono-goal` conflicts with this
  record and with ADR-0005. It needs a new record.
