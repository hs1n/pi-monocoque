# The advisor is back for a trial

> **Update 2026-12-30.** The 2026-12-25 note names two users of the shared probe. There are
> three: `rpiv-advisor`, `mono-goal` and `mono-autoname` call `resolveSideCall` from
> `@hs1n/mono-sidecall`. `mono-subagent` uses that library only for usage records and prompt
> files.
>
> **Update 2026-12-25.** The `completeSimple` probe now lives in
> `packages/mono-sidecall/sidecall.ts`, shared by `rpiv-advisor` and `mono-goal`.
> `packages/mono-subagent/pi-compat.ts` still keeps its separate `streamSimple` probe
> ([ADR-0002](./0002-rpiv-core-registry-probe-stays-separate.md)). The text below is kept as
> history.

The fork restored the package `rpiv-advisor`, with the behavior that it had before
[ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md) deleted it. This record reverses only
the advisor part of ADR-0008.

## Reasons

- The session logs showed no advisor calls. But no reviewer model was configured then, and the tool
  is not active without one. Thus the logs do not show that the advisor has no use.
- The owner configured the advisor for the first time on 2026-12-15 and wants to observe it for one
  to two weeks.

## What to measure

- **Does the small model call `advisor`?** Count the calls and the sessions that have one.
- **When does it call?** Before the work, when it is stuck, or before it says that it is done.
- **Does it follow the advice?** For each call, compare the advice with the next actions.

Each call sends the full conversation to the reviewer model, so also look at the cost.

## After the trial

Keep the package if the model calls it and follows the advice. If not, delete it again and record
the numbers.

## Consequences

- Two files probe the private `runtime` slot of Pi again: `rpiv-advisor/advisor/sidecall.ts` and
  `mono-subagent/pi-compat.ts`. They stay separate, for the reasons in
  [ADR-0002](./0002-rpiv-core-registry-probe-stays-separate.md).
- `modelKey()` in `rpiv-config` has a user again.
