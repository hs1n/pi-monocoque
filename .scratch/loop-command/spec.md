# Spec: `/loop`, a timer that sends one prompt again and again

**Status:** ready-for-agent

## Problem

A user wants Pi to do one task again and again in this session. Examples: "check CI every
5 minutes", "keep the PR green", "poll the deploy". Today the user must type the prompt each
time. `/goal` does not fit: it judges criteria and stops when they pass. A recurring check has no
end state that a judge can see.

## Decision in one line

A new sibling `mono-loop` holds a timer. When the timer fires and the agent is idle, it sends
the user's prompt as one new turn. It counts turns, time and spend, and it stops at its limits.
It does not judge, plan or dispatch.

## Boundary (ADR to write: ADR-0020 "The loop is a timer, not a workflow")

- ADR-0005 removed the staged workflow runtime. ADR-0018 says the goal loop "does not
  orchestrate" (`docs/adr/0018-…md:26`). `/loop` keeps both: it repeats **one** prompt. It has
  no stages, no gates, no branches and no dispatch.
- The loop does not decide if the work is good. If a `/goal` is active, `mono-goal` checks each
  settled run as it does today, loop runs included. The two siblings do not import each other
  (`docs/architecture.md:58`, ADR-0001).
- State is in memory, for this session only. `desk.db` is not used: ADR-0019 says no other
  package runs DDL there (`0019:16`).

## User interface

| Input | Effect |
|---|---|
| `/loop 5m check CI on main` | Fixed interval. Sends the prompt now, then 5 minutes after each run settles. |
| `/loop check CI on main` | Self-paced. Sends the prompt now. The model picks the next delay with the `loop_next` tool. |
| `/loop` | Shows the loop: prompt, mode, turn count, next fire time, spend, limits. |
| `/loop off` | Stops the loop. The current run continues. |

- Interval units: `s`, `m`, `h`. The minimum is 60 s. The maximum is 24 h.
- One loop per session. A new `/loop` while one runs asks to replace it (`ctx.ui.confirm`). With no
  UI, it refuses.
- The status line shows `loop #3 · next 4m`, through `ctx.ui.setStatus`.

## The `loop_next` tool (self-paced mode only)

The tool is active only while a self-paced loop runs.

```
loop_next({ delaySeconds: number, reason: string, stop?: boolean, noop?: boolean })
```

- `delaySeconds` is clamped to [60, 3600].
- `stop: true` ends the loop and shows `reason` to the user.
- `noop: true` says that nothing changed. Three noop turns in a row double the next delay, up to
  3600 s.
- If a self-paced run settles with no `loop_next` call, the next delay is 1200 s. The loop tells
  the model once, in the next prompt.

## How a turn is sent

- The timer is a Node `setTimeout` with `unref()`. Pi has no scheduler API (scout report).
- When the timer fires:
  - If `ctx.isIdle()` and no messages are pending, the loop sends the prompt with
    `pi.sendMessage({ customType: "mono-loop", content, display: true }, { triggerTurn: true })`.
    This is the same path as `mono-goal` and `mono-desk`.
  - Otherwise it waits for the next `agent_settled` and then sends. Never more than one loop
    turn is queued.
- The next timer starts at `agent_settled` of the loop's own run, not at the send. A slow run
  never overlaps the next one.
- The content is the user's prompt, with one header line: `Loop turn 3 of at most 20. Started by
  /loop at 14:05.` Self-paced mode adds the `loop_next` rule.

## Autonomy limits

Every limit stops the loop with a notice that names the limit and how to start again.

| Limit | Default | Config key |
|---|---|---|
| Turns | 20 | `maxTurns` |
| Wall time | 8 h | `maxDurationHours` |
| Spend since `/loop` | $1 | `maxCostUsd` |
| Failed runs in a row (aborted, or an error result) | 2 | `maxFailures` |

- Config file: `~/.config/mono-loop/config.json`, read with `@hs1n/rpiv-config`, as the other
  siblings do. A file that does not parse uses the defaults and warns once (fail closed: the
  defaults are the strict values).
- Spend uses the sum that `mono-goal` uses: the usage of each session entry after the loop started.
  That code moves from `mono-goal/cost.ts` into the `mono-sidecall` library. Both siblings import it.

## When the user acts

- **The user types a prompt.** The loop keeps going. Its next send waits until that run settles.
  The timer does not reset.
- **The user presses Esc on a loop run** (`agent_settled.aborted`). The loop pauses. It notifies:
  `Loop paused. /loop resume to go on, /loop off to stop.`
- **`/reload`, `/new`, `/resume`, quit** (`session_shutdown`). The loop stops. It is not restored.
- **Compaction.** The loop does not send during compaction. It waits for the next settled run.

## Security

- Each loop turn goes through the same guards as a typed prompt. The loop adds no tool rights.
- The prompt is the user's own text. The loop never builds a prompt from tool output.
- `docs/security.md` § 5 gets a "Loop" row: the turn, time, failure and $1 spend limits.
- `FORK_NOTICE.md` § Data flows: nothing new. The loop sends prompts only to the session model.

## Decisions (the user, 2026-12-30)

1. A default spend limit of **$1** (`maxCostUsd: 1`). A loop runs unattended.
2. `costSince` and `entryCost` move from `mono-goal/cost.ts` into **`mono-sidecall`**. With
   `mono-goal` and `mono-loop` as consumers, this meets ADR-0001.
3. No restore after `/resume` in v1.

## Tickets

0. [x] Move `costSince` and `entryCost` into `mono-sidecall`; `mono-goal` imports them.
1. [x] ADR-0020 and the `mono-loop` package shell: manifest, root `pi` list, `CORE`, README, docs.
2. [x] Parse `/loop` arguments, the status view and `/loop off`; tests.
3. [x] The timer, the idle-or-wait send and the settle-based restart; tests with fake timers.
4. [x] The limits, the pause on Esc and the notices; tests.
5. [x] Self-paced mode and the `loop_next` tool; tests.
6. [x] The $1 spend limit on the moved `costSince`, the `docs/security.md` row; tests.
7. [ ] A smoke run in a real Pi: one fixed loop of two turns with the scripted model.
