# @hs1n/mono-sidecall

Side-call plumbing shared by the extensions in `pi-monocoque`. This package is internal to the
repo: it is not a Pi extension and it is never installed by itself.

## What it provides

- `resolveSideCall(modelRegistry)` — returns the host runtime facade's bound `completeSimple`, or
  `undefined` when the runtime-private slot is missing or malformed. Fail-soft: a throwing getter
  reads as "no facade".
- `recordSideCallUsage(host, { kind, provider, model, usage, note? })` — records one side call's
  usage with `pi.appendUsage`. Callers apply their own provider/model fallback chain and pass the
  final strings. The recorder skips an incomplete record and never fails a run when the host has no
  `appendUsage` or it throws.
- `loadPromptText(url)` — reads a prompt text asset given a URL built from the caller's
  `import.meta.url`, and trims trailing whitespace. Each consumer keeps its own `prompts/` files.
- `costSince(entries, after)` and `entryCost(entry)` — the spend of the session entries after an
  ISO time. They add the four sources that Pi's footer adds, and never `details.usage` or
  `details.cost`. `costSince` also returns the newest entry time, for the next cutoff.

## Used by

- [`rpiv-advisor`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-advisor) — runtime
  facade lookup, usage recording and system-prompt loading.
- [`mono-goal`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-goal) — runtime facade
  lookup, usage recording, judge-prompt loading and the goal's cost sum.
- [`mono-subagent`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-subagent) — child
  usage recording and profile-prompt loading.
- [`mono-autoname`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-autoname) — runtime
  facade lookup, usage recording and title-prompt loading.

- [`mono-loop`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-loop) — the spend
  limit of a loop.

## Conventions

- No `pi` field and no root `pi` manifest entry: this is a library, not a sibling.
- No side-call semantics beyond the shared mechanics: model selection, request context, prompt
  files and error wording stay with each consumer.
- The `streamSimple` probe in `mono-subagent/pi-compat.ts` stays separate (ADR-0002).
