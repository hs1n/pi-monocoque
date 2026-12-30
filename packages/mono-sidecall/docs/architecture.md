# mono-sidecall

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The side-call mechanics shared by `rpiv-advisor`, `mono-goal`, `mono-subagent` and `mono-autoname`:
the host runtime facade lookup for `completeSimple`, the best-effort `pi.appendUsage` recorder and
the ESM-safe prompt text loader, and the session spend sum after a cutoff
(`costSince`, used by `mono-goal` and `mono-loop`). The extraction follows ADR 0001: the shared surface grew to
identical `completeSimple` probes, several usage consumers and prompt loaders. It owns no model
selection, request context, prompt asset or error wording; each consumer keeps those.

## Module map
```
index.ts     — barrel: resolveSideCall, CompleteSimpleFn, recordSideCallUsage, SideCallUsage,
               SideCallUsageEntry, UsageHost, loadPromptText, costSince, CostSince, entryCost
sidecall.ts  — resolveSideCall(modelRegistry): read the runtime-private slot off the extension
               ModelRegistry, guarantee the bound completeSimple, fail soft to undefined
usage.ts     — recordSideCallUsage(host, record): skip incomplete records, call appendUsage inside
               try/catch, tolerate a host without appendUsage
prompt.ts    — loadPromptText(url): read a URL built from the caller's import.meta.url and trimEnd
cost.ts      — costSince(entries, after) and entryCost(entry): the spend of the session entries after a cutoff
```

## Rules
- **The lookup tolerates host shapes.** `resolveSideCall` checks the registry object, the
  runtime-private `runtime` slot and the `completeSimple` function structurally. A malformed shape
  or a throwing getter returns `undefined`; the returned method is bound to the runtime because
  `ModelRuntime.completeSimple()` calls other runtime methods through `this`.
- **Usage fallbacks stay with the caller.** `recordSideCallUsage` receives the final `provider`
  and `model` strings. Each consumer keeps its own fallback chain (`response.provider || fallback`,
  `response.responseModel || response.model || fallback.id`, or the child-run `??` chain), so
  extraction does not change which name is recorded.
- **Usage recording is best effort.** Missing usage, provider or model skips the record. A host
  without `appendUsage`, or one whose `appendUsage` throws, never fails the call.
- **Prompts stay owned by each consumer.** `loadPromptText` takes a URL from the caller's
  `import.meta.url`, so `rpiv-advisor`, `mono-goal`, `mono-subagent` and `mono-autoname` each keep
  their own `prompts/` files and only share the read-and-trim step.
- **The `streamSimple` probe stays separate.** `mono-subagent/pi-compat.ts` hands the runtime to a
  child session and keeps its own probe (ADR-0002); it is not part of this package.
- **The spend sum counts each cost once.** `entryCost` adds `usage.cost.total` of assistant and
  `toolResult` messages, `usage` entries, and `compaction` and `branch_summary` entries. It never
  adds `details.usage` or `details.cost`: they copy a `usage` entry. `costSince` adds only entries
  whose `timestamp` is after the cutoff. Its `newest` is the time of the newest entry read, not the
  clock, so an entry at the cutoff time is never added two times.
- **Stateless.** No module-level cache, singleton or reset needed.
