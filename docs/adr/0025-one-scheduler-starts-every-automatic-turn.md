# One scheduler starts every automatic turn

**Status: accepted (2026-12-30).** The user accepted the priority order and the budget of 50.
The spec is `.scratch/turn-scheduler/spec.md`. `mono-loop` v1 ships first
with its own send, and moves to the scheduler later.

## The context

Some siblings start a turn with no prompt from the user. Each one calls `pi.sendMessage` with
`triggerTurn: true` on its own, and checks on its own that the agent is idle:

| Source | Where | Options |
|---|---|---|
| A goal continuation | `mono-goal/continuation.ts`, sent from `agent_settled` | `triggerTurn`, `deliverAs: "followUp"` |
| A desk answer | `mono-desk/watcher.ts` (a 3 s poll) | `triggerTurn`, `deliverAs: "followUp"` |
| A todo nudge | `rpiv-todo/todo.ts` | `triggerTurn`, `deliverAs: "followUp"` |
| A resume after a bash-guard wait | `mono-bash-guard/index.ts` (a 200 ms poll) | `triggerTurn` |
| A loop turn | `mono-loop` (new) | `triggerTurn` |

No part of the code sees all of them. Two sources can each start a turn after one settled run.
One answer can start two turns. No source knows that another one is waiting. ADR-0024 sets a
limit for each surface, but no limit covers all automatic turns of a session.

## The decision

**A library, `mono-turn-kit`, owns the start of each automatic turn.** A sibling asks the
scheduler for a turn. It does not call `sendMessage` with `triggerTurn` itself.

- **One request, one turn at most.** A request has a source, a key, a priority and the message.
  A second request with the same source and key replaces the first one while it waits.
- **The scheduler sends only when the agent is idle and no message is pending.** It sends at
  most one automatic turn for each settled run. It sends on `agent_settled`, or on its own
  timer if the session is idle.
- **Priority:** a desk answer first, then a bash-guard resume, a goal continuation, a todo
  nudge, and a loop turn last. A user prompt always goes before all of them.
- **A user prompt clears nothing.** The waiting requests stay. Each source decides on `input`
  what to drop, as today.
- **A session budget.** At most `maxAutoTurns` automatic turns (default 50) in a row with no user
  prompt. At the limit the scheduler stops and notifies once. This is in addition to the limits
  of ADR-0024. Only a goal continuation and a loop turn count. A desk
  answer, a todo triage answer and a bash-guard resume follow a decision of the user, so they do
  not count.
- **State is in memory, for each session.** It is in one `globalThis[Symbol.for(...)]` slot with
  a version number. Thus two copies of the library in one process share one queue.

## Consequences

- Five packages change how they send a turn. Each change needs its own tests.
- A sibling that uses the scheduler needs `mono-turn-kit`. A sibling without it still works, but
  its turns are not counted. Until all five move, the budget is not complete.
- The order of turns becomes a rule that tests can check. Today it depends on poll timing.
- One more global slot, with a reset for `test/setup.ts`.

## Considered options

- **Keep the sources apart, and document the order.** Rejected: the problem is in the code, not
  in the docs. No test can check an order that no code owns.
- **Put the scheduler in `mono-desk`.** Rejected: a sibling must not need another sibling to load
  (ADR-0001). The bash guard and todo must not depend on the desk.
- **One extension that owns all automatic behaviour.** Rejected: it joins five features into one
  package, against ADR-0005 and ADR-0018.

## What is not decided

- Whether two loaded copies of one library share a module instance in Pi. The spec must check
  this. The global slot works either way.

## Notes

- 2026-12-30: The library also carries the state note (`stateNote`). After a compaction or a tree
  jump, the goal, loop, desk and web sections go in one hidden message, not one message each.
