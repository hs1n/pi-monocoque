# Tool integration polish

_Spec for the cross-package tool-integration audit and its fixes. Vocabulary follows
`CONTEXT.md`; a sibling is one Pi extension package in this repo._

**Status:** done

## Problem Statement

A read-only audit of every `pi.registerTool` surface in the repo found drift between the tool
packages, despite each package passing its own tests.

- **Error results had two shapes.** `rpiv-advisor`, `rpiv-todo` and `rpiv-ask-user-question`
  returned failures as normal results without `isError`, while `mono-subagent` set `isError: true`
  and `rpiv-web-tools` threw. The host documents throwing and `isError: true` as the error
  contract; a success-shaped envelope hides failures from the host.
- **Renderers ignored errors.** `web_search`, `web_fetch` and `todo` renderers drew success lines
  for error results, and `advisor` and `ask_user_question` had no custom renderers at all.
- **`guidance.description` was asymmetric.** The shared `GuidanceFields` schema accepted it, but
  only `ask_user_question` honored it.
- **`Agent` lacked prompt metadata and output limits.** It had no `promptGuidelines`, no `guidance`
  override path and no truncation/spill for large child output.
- **Worker children skipped the edit guard.** A `worker` child loaded only `worker-guard.ts`, so
  `mono-edit-guard`'s line and repeated-line checks did not apply there.
- **Smaller drifts accumulated:** docs claimed `web_search` clamps out-of-range `max_results`
  (the schema rejects it first), an event channel name was wrong, the advisor docs counted six
  guidelines where the code had seven, `todo.includeDeleted` lacked a schema default, and
  test-utils' mock did not mirror the host's active-tool rule.
- **Cleanup and metadata gaps:** spill temp directories were never pruned; read-only tools declared
  no host annotations; `rpiv-config` had an exported-but-unbarrelled helper; the statusline could
  draw `Running <name> ×0` while idle.

## Solution

Make the tool surfaces follow one documented error contract, make every renderer show failures,
and close the remaining consistency gaps across the siblings. Keep each sibling loadable alone
and put genuinely shared rules in a library package per ADR-0001.

The durable record of the work is this spec plus
[ADR-0015](../../docs/adr/0015-web-tools-errors-stay-thrown.md); the original audit note stays in
the gitignored `.artifacts/research/` only as scratch.

## Implementation Decisions

- **Error contract.** In-band error results set `isError: true` and carry a typed `details.error`
  string; `advisor`, `todo` and `ask_user_question` prefix their error `content` with `Error: `.
  A user decline from `ask_user_question` is not an error. Success envelopes stay byte-identical.
  `rpiv-advisor` renamed `details.errorMessage` to `details.error` (recorded as BREAKING in its
  CHANGELOG).
- **`rpiv-web-tools` keeps throwing.** Provider clients throw and the tool boundary lets the
  error escape; the host converts it to `isError: true` with empty `details`, and the renderers
  read the error state from `context.isError` / `result.isError`. Locked in
  [ADR-0015](../../docs/adr/0015-web-tools-errors-stay-thrown.md).
- **Renderers handle errors and asymmetric gaps are filled.** `web_search`, `web_fetch` and
  `todo` show `✗ <message>`; `advisor` and `ask_user_question` gained minimal call/result
  renderers; `web_fetch`'s preview names `details.fullOutputPath` when spilled.
- **`guidance.description` applies everywhere** the shared schema accepts it: `web_search`,
  `web_fetch`, `advisor`, `todo` and `Agent`. `Agent` also gained `promptGuidelines` and
  `guidance` overrides read from `models.json` at registration.
- **`Agent` output is bounded and spilled.** Final child text runs through the host `truncateHead`
  with the default budget; overflow spills to `$TMPDIR/mono-subagent-*/result.txt`, recorded in
  `details.truncation` and `details.fullOutputPath`. Progress updates never carry those fields.
- **Spill retention is 24 hours for both features.** `rpiv-web-tools` and `mono-subagent` prune
  their own `$TMPDIR` spill directories at `session_start`; the constants and docs cross-reference
  each other.
- **Edit-guard rules and limits have one home.** The pure checks moved to
  `@hs1n/mono-guard-rules/edit-guard.ts`, including the pure `parseEditGuardLimits`; each package
  owns only the JSON file load. `mono-edit-guard` re-exports the checks, and
  `mono-subagent`'s `worker-guard.ts` enforces the same limits in `worker` children plus the
  current-limit guideline in the child prompt.
- **Annotations are limited to static truths.** `web_search` / `web_fetch` / `advisor`:
  `{ readOnlyHint: true, openWorldHint: true }`; `ask_user_question`:
  `{ readOnlyHint: true, openWorldHint: false }`; `todo`:
  `{ readOnlyHint: false, destructiveHint: true, openWorldHint: false }`; `Agent`:
  `{ openWorldHint: true }` only, because read-only/destructive behavior depends on the profile.
- **Smaller consistency fixes:** `web_search` validates its key before the progress update;
  `todo.includeDeleted` has `default: false`; `mono-bash-guard` and `worker-guard` narrow tool
  names with `isToolCallEventType`; `mono-statusline` skips tool-start rendering while idle;
  `mono-subagent`'s overlay uses the shared `hasInteractiveUI`; `rpiv-config` exports
  `configReadCandidates`; `test-utils`' `registerTool` mimics the host active-tool rule and
  `createMockCtx` fills the host context members.
- **All six tools declare `outputSchema` and return `structuredContent`.** The structured value
  mirrors the JSON shape of `details` (absent optional keys omitted) and is present on in-band
  error results too; `web_search` / `web_fetch`'s thrown failures remain without
  `structuredContent` per ADR-0015. `advisor` reuses `Usage`/`StopReason`/effort shapes; `Agent`
  final results carry it while progress updates omit it.
- **Docs and conventions updated** where they drifted: `web_search` clamp wording, `web_fetch`
  header example, `ask_user_question` event names, the advisor guideline count, host-provided
  peer ranges, `mono-subagent`'s path-based coupling to `rpiv-web-tools`, and the JSONL
  transcript coupling.

## Testing Decisions

- Each package's tests assert the new error envelopes (`isError: true`, `details.error`) and keep
  success snapshots byte-identical; renderer tests cover error lines, decline state and previews.
- `output-limit.test.ts` covers truncation/spill and `pruneSpillDirs`; `worker-guard.test.ts`
  covers shared edit checks, path checks, config limits and the before-agent guideline;
  `packages/mono-guard-rules/edit-guard.test.ts` covers the shared parser.
- `test-utils/pi.test.ts` pins the mock active-tool rule and the new context members.
- Full verification at the time of writing: `npm run check`, `npm run check:decision-codes`,
  `npm run versions:check` and `npx vitest run` all passed (110 test files, 2191 tests).

## Out of Scope

- A manual real-Pi/TUI smoke run of the renderers, annotations, and the worker edit guard in a
  real child session. Unit tests use the mock host; a real-host pass was deferred by request.
- Changing the `rpiv-web-tools` throw boundary (see ADR-0015).
- Merging the two spill retention constants into a shared module; they are documented as one
  policy instead of adding a new package for one constant.
- Version bumps or releases; lockstep versions stay unchanged.

## Further Notes

- The audit note lives at `.artifacts/research/` (gitignored); this spec and ADR-0015 are the
  durable record of what was fixed, what was decided, and what was deferred.
- The edit-guard parity gap was the only safety asymmetry between the main session and a
  `worker` child; the remaining profile limits are documented in `mono-subagent`'s
  `worker-safety.md`.
