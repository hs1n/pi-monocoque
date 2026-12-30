# Shared family behaviour lives in library packages, not cross-sibling imports

> **Update 2026-12-30.** Two library packages differ from the text below. The repo accepts both:
>
> - `mono-memory-store` has one sibling consumer, `mono-memory`, so it does not obey the "more
>   than one real consumer" rule. The reason is the store/UI split. The store owns storage only,
>   with no Pi import, no UI and no network. External local agents use the same API without Pi.
> - `rpiv-config` obeys the consumer rule, but it has duties beyond config I/O. The rejected
>   option "Deepen an existing library package" warns against that. The key-spec grammar in
>   `keyspec.ts` has two consumers, `rpiv-todo` and `rpiv-ask-user-question`. Its header gives
>   the reason: both need the same strict check of a key spec. `modelKey()` and
>   `parseModelKey()` have one consumer, `rpiv-advisor`.
>
> **Update 2026-12-25.** The side-call plumbing is now one library package,
> `@hs1n/mono-sidecall` (`packages/mono-sidecall`). The shared surface grew past the ten-line
> estimate in the 2026-12-15 note: the runtime facade lookup is identical in two consumers
> (`rpiv-advisor` and `mono-goal`), the best-effort `pi.appendUsage` recorder was copied in three
> (`rpiv-advisor`, `mono-goal` and `mono-subagent`), and the prompt-file loader was copied in all
> three. Those mechanics now live in the library; `stripToolDeclarations` stays with `rpiv-advisor`
> in `advisor/context.ts`, each consumer keeps its own provider/model fallback chain and prompt
> files, and `mono-subagent/pi-compat.ts` keeps its separate `streamSimple` probe
> ([ADR-0002](./0002-rpiv-core-registry-probe-stays-separate.md)). The 2026-12-15 update below is
> kept as history.
>
> **Update 2026-12-15.** The three copies became `rpiv-sidecall`. That package is gone: it was
> folded into `rpiv-advisor` in `b25663e2`, and `rpiv-advisor` was deleted in `0ae85b19`. With
> `rpiv-advisor` restored ([ADR-0010](./0010-the-advisor-is-back-for-a-trial.md)), two files probe
> the runtime slot again, and they stay separate because they share only about ten lines
> ([ADR-0002](./0002-rpiv-core-registry-probe-stays-separate.md)). `mono-goal` is a third
> consumer with its own `sidecall.ts` copy, kept separate for the same reason. The rule here still holds: shared
> behaviour goes into a library package. `siblings.ts` also went with `rpiv-pi`
> ([ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md)).

Siblings in this monorepo must be loadable independently, which the zero-cross-imports
contract enforces by forbidding runtime imports between them. The cost surfaced as three
near-identical `pi-compat.ts` files — 213 lines of host-version-tolerant code, two of them
byte-identical, each carrying a comment explaining that it is duplicated *because* siblings
never import each other. The decision: when behaviour is genuinely shared, it moves into a
non-extension **library package** that consumers declare in `dependencies` — the shape
`rpiv-config` (and `test-utils`) already established — rather than being re-implemented per
package.

The contract's purpose is that no extension depends on another extension being installed. A
library package satisfies it while giving the shared contract one home, so the extraction is
compatible with the rule rather than an exception to it.

## Considered Options

- **Keep duplicating per package** — rejected: the copies are already 213 lines and one of the
  three has deliberately diverged (a two-code resolution-failure set where the others match
  three), so drift is not hypothetical.
- **Import across siblings** — rejected: breaks the contract; a sibling must not need another
  sibling present to load.
- **Deepen an existing library package instead of adding one** — rejected: it gives that module
  a second, unrelated reason to change. `rpiv-config` is the shared config I/O module; host
  compatibility varies with the Pi version, config I/O with the config format.

## Consequences

Each extraction pays a package's boilerplate — `package.json`, `CHANGELOG.md`, a guidance
`architecture.md`, and a lockstep version — so it earns its keep only when the shared surface
has a name of its own and more than one real consumer. A library package is never a sibling: no
`pi` field, no `siblings.ts` entry, and no line in the root `pi` manifest.
