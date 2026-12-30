# The loop is a timer, not a workflow

`/loop` sends one prompt again and again in one session. This record sets the boundary of the
new sibling `mono-loop` against ADR-0005 and ADR-0018. The spec is
`.scratch/loop-command/spec.md`.

## The context

A user wants Pi to repeat one task: "check CI every 5 minutes", "keep the PR green", "poll the
deploy". Today the user types the prompt each time. `/goal` does not fit. It judges criteria and
stops when they pass, and a recurring check has no end state that a judge can see.

ADR-0005 removed a typed workflow runtime: stages, gates, contracts and a run journal. ADR-0018
says that the goal loop judges, counts and stops, and does not orchestrate. A command that starts
turns by itself looks like a step back toward that runtime.

## The decision

**`mono-loop` does three things: it waits, it sends and it counts.**

- It holds one timer. When the timer fires and the agent is idle, it sends the user's prompt as
  one new turn. When the agent is busy, it waits for the next settled run.
- The next timer starts when the loop's own run settles. Thus two loop runs never overlap, and at
  most one loop turn waits.
- It counts turns, wall time, failed runs in a row and the session spend after `/loop`. It stops
  at the first limit. The defaults are strict, because a loop runs with no person at the keyboard.

**It repeats one prompt. It does not orchestrate.**

- No stages, no gates and no branches. Each turn has the same prompt, with one header line.
- No dispatch. `mono-loop` never starts a subagent and never chooses what the agent does.
- The prompt is the user's own text. The loop never builds a prompt from tool output.
- In self-paced mode the model picks only the delay before the next turn, or stops the loop,
  with the `loop_next` tool. The model cannot change the prompt or the limits.

**It does not judge.** The loop does not decide if the work is good. When a `/goal` is active,
`mono-goal` checks each settled run as it does today, loop runs included. The two siblings do not
import each other (ADR-0001).

**The state is in memory, for this session only.** `session_shutdown` stops the loop, and no
`/resume` restores it. `desk.db` is not used: ADR-0019 says that no other package runs DDL there.

**The spend sum is shared library code.** `costSince` and `entryCost` move from `mono-goal` into
`mono-sidecall`. `mono-goal` and `mono-loop` both import them, as ADR-0001 says for shared code.

## Consequences

- One loop per session. A second `/loop` asks to replace the first. With no UI, it refuses.
- Each loop turn goes through the same guards as a typed prompt. The loop adds no tool rights.
- `docs/security.md` § 5 lists the loop limits. The spend limit has a default of $1.
- The check runs after a settled run, so one run can go over the spend limit.
- A later request for ordered prompts, conditions between turns or dispatch inside `mono-loop`
  conflicts with this record and with ADR-0005. It needs a new record.
