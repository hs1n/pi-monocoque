# rpiv-core's runtime-slot probe is deliberately not merged with the side-call loaders

**Status: accepted, in force.** [ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md) superseded it for a time: it deleted the side-call surface, which left one probe. [ADR-0010](./0010-the-advisor-is-back-for-a-trial.md) restored `rpiv-advisor`, so two files probe the slot again and the decision below applies to those two.
The body below is kept as history.

> **Update 2026-12-30.** The status line said "superseded", but the decision is in force. Two
> files probe the slot: `packages/mono-sidecall/sidecall.ts` (`completeSimple`) and
> `packages/mono-subagent/pi-compat.ts` (`streamSimple`). They stay separate. Three packages
> use the `completeSimple` probe through `resolveSideCall`: `rpiv-advisor`, `mono-goal` and
> `mono-autoname`. `mono-subagent` uses the library only for usage records and prompt files.
>
> **Update 2026-12-25.** The `completeSimple` probe now lives in
> `packages/mono-sidecall/sidecall.ts`, shared by `rpiv-advisor` and `mono-goal`.
> `packages/mono-subagent/pi-compat.ts` still keeps its separate `streamSimple` probe. The
> 2026-12-11 update and the body below are kept as history.
>
> **Update 2026-12-11.** The fork deleted `rpiv-btw` and folded `rpiv-side-call` into `rpiv-advisor` (`advisor/sidecall.ts`). Now two files probe the slot: `rpiv-advisor/advisor/sidecall.ts` and `packages/mono-subagent/pi-compat.ts`. The decision below still applies to these two. The text below is the original record.

Three files probe the host's runtime-private slot off `ctx.modelRegistry`: the loaders behind
`rpiv-advisor` and `rpiv-btw`, and `packages/mono-subagent/pi-compat.ts`. All three
describe themselves as mirrors of each other, which reads as an invitation to merge them. They
must not be merged. Across the three, only about ten lines are the same operation — read
`.runtime` off the registry facade, guard the object shapes, fail soft to `undefined` on a
throwing getter. Everything after that differs: the member probed is `completeSimple` for the
two side-call loaders and `streamSimple` for rpiv-core, the return is a bound callable versus
the runtime object itself, and the consumer is a one-off side call versus choosing a
`createAgentSession` option for a child session.

Merging them would need a member-parametrized generic primitive behind an interface whose two
wrappers have nothing in common, and it would drag `@earendil-works/pi-coding-agent` types into
a module whose only other host dependency is `pi-ai`.

## Consequences

When the side-call surface becomes a library package of its own (`rpiv-side-call`, per the
architecture review that produced this record), rpiv-core's copy stays where it is. The three
files stay in sync by hand; their cross-references should point at each other as *related work*
rather than implying a merge. If a future host moves the slot or exposes the runtime publicly,
each is a separate migration point and the three should be revisited together — at that point
the shared primitive may be worth extracting, because two of the three wrappers will have
become dead code.
